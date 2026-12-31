// What the app does: rip a PS1 disc with redumper, burn a bin/cue with cdrdao, and keep a report.
import Foundation
import AppKit
import CryptoKit

struct Track: Identifiable, Equatable {
    let id = UUID()
    let name: String
    let size: Int64
    let sha1: String
}

enum JobKind: String { case rip = "Rip", burn = "Burn", check = "Check", test = "Drive test", upload = "Upload", fetch = "Download" }

@MainActor
final class Model: ObservableObject {
    @Published var drive: DriveInfo?
    @Published var log: [String] = []
    @Published var progress = ""          // the last progress line from the tool
    @Published var running: JobKind?
    @Published var outcome: String?       // one line: what came out of it
    @Published var outcomeGood = true
    @Published var tracks: [Track] = []
    @Published var findings: [String] = [] // offset, errors, protection: the lines that matter

    // rip settings
    @Published var ripName = ""   // empty: named after the game once the disc is read
    @Published var ripFolder: URL = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0].appendingPathComponent("PS1 Rips")

    // burn settings
    @Published var cueFile: URL?
    @Published var speed = 8
    @Published var simulate = false
    @Published var checkAfter = true

    // how redumper reads the drive (refer to DriveMode.swift)
    @Published var driveMode: DriveMode?
    @Published var driveReport: DriveReport?   // what redumper said it used, last rip
    private var driveList: [DriveListEntry] = []
    private var ripMode: DriveMode?

    private var run: ToolRun?
    private var sectorErrors = 0
    private var timer: Timer?
    private var burnedFrom: [Track] = []

    init() {
        refreshDrive()
        loadDriveList()
        checkVault()
        timer = Timer.scheduledTimer(withTimeInterval: 2, repeats: true) { [weak self] _ in
            Task { @MainActor in self?.refreshDrive() }
        }
    }

    func refreshDrive() {
        guard running == nil else { return }
        let d = DriveInfo.current()
        if d != drive { drive = d; chooseMode() }
    }

    /// redumper's own list of drives and firmware, read once at start.
    private func loadDriveList() {
        guard let redumper = Tools.url("redumper") else { return }
        Task.detached { [weak self] in
            let text = Tools.capture(redumper.path, ["--list-all-drives"])
            let list = DriveListEntry.parse(text)
            await MainActor.run {
                self?.driveList = list
                self?.chooseMode()
            }
        }
    }

    private func chooseMode() {
        guard let d = drive, !d.vendor.isEmpty else { driveMode = nil; return }
        driveMode = DriveMode.choose(for: d, list: driveList)
    }

    /// What redumper used for this drive at its last rip, kept between launches.
    var lastSeenSettings: String? {
        guard let d = drive else { return nil }
        return UserDefaults.standard.string(forKey: "driveSettings." + DriveMode.key(d.vendor, d.product) + "|" + d.revision)
    }

    /// One line for the window: the firmware, and how redumper reads this drive.
    var driveModeLine: String? {
        guard let d = drive, !d.vendor.isEmpty else { return nil }
        var parts = ["Firmware \(d.revision.isEmpty ? "?" : d.revision)"]
        if let m = driveMode { parts.append(m.label) }
        if let seen = lastSeenSettings { parts.append("last rip: \(seen)") }
        return parts.joined(separator: " · ")
    }

    private func say(_ line: String) {
        // redumper redraws its progress on one line: keep that apart from the log
        if line.contains("%") && (line.contains("LBA") || line.contains("progress") || line.contains("/")) && line.count < 160 {
            progress = line.trimmingCharacters(in: .whitespaces)
            return
        }
        // one line per failed sector would bury everything else: keep the first few, count the rest
        if line.contains("] SCSI error") || line.contains("] C2 error") {
            sectorErrors += 1
            if sectorErrors > 20 {
                if sectorErrors % 5000 == 0 { log.append("… \(sectorErrors) sector errors so far") }
                return
            }
        }
        log.append(line)
        if log.count > 5000 { log.removeFirst(log.count - 5000) }
    }

    // MARK: rip

    var canRip: Bool { running == nil && drive?.bsdName != nil && !(drive?.blank ?? true) }

    func rip() {
        guard let disk = drive?.bsdName, Tools.url("redumper") != nil else {
            fail("redumper is missing from the app")
            return
        }
        start(.rip)
        say(Tools.capture("/usr/sbin/diskutil", ["unmountDisk", disk]).trimmingCharacters(in: .whitespacesAndNewlines))
        fullRip(disk: disk)
    }

    private func fullRip(disk: String) {
        guard let redumper = Tools.url("redumper") else { return }
        sectorErrors = 0
        let custom = !ripName.trimmingCharacters(in: .whitespaces).isEmpty
        let name = custom ? safeName(ripName) : "Rip \(Self.stamp())"
        let dir = ripFolder.appendingPathComponent(name)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        say("Ripping \(drive?.name ?? "") \(disk) to \(dir.path)")
        // a drive in redumper's list: its own settings. A known model with other firmware: that model's
        // settings. Any other drive (like the Pioneer): generic, and redumper works out the sector order.
        chooseMode()
        let mode = driveMode ?? DriveMode(kind: .generic, arguments: DriveMode.genericArguments, expected: nil, expectedOffset: nil)
        ripMode = mode
        say("Drive mode: \(mode.label)")
        let args = ["disc", "--drive=\(disk)", "--image-path=\(dir.path)", "--image-name=\(name)"] + mode.arguments + ["--retries=20", "--overwrite", "--verbose"]
        say("redumper " + args.joined(separator: " "))
        launch(redumper, args) { [weak self] code in
            guard let self else { return }
            self.readRedumperLog(dir.appendingPathComponent("\(name).log"))
            let order = self.log.reversed().first { $0.contains("auto-detected sector order:") }?
                .components(separatedBy: ":").last?.trimmingCharacters(in: .whitespaces) ?? "DATA_SUB"
            if self.sectorErrors > 1000 {
                self.finish(false, "The drive refused to read \(self.sectorErrors) sectors: this rip is not usable. The report has the details.")
            } else if code != 0 && self.log.suffix(30).contains(where: { $0.contains("data errors detected") }) {
                // a few sectors couldn't be read: everything else is saved, so only those need another try
                self.unfinished = UnfinishedRip(folder: dir.path, name: name, order: order, custom: custom, mode: mode)
                self.finish(false, "\(self.badSectorsLeft() ?? 0) sector\(self.badSectorsLeft() == 1 ? "" : "s") couldn't be read. Clean the disc, then press Retry bad sectors.")
            } else if code == 0 {
                self.unfinished = nil
                self.completeRip(folder: dir, name: name, custom: custom, verifiedCopy: true)
            } else {
                self.finish(false, "redumper stopped with code \(code). The report has the details.")
            }
        }
    }

    // MARK: a finished rip: name it, tidy up, send it to the vault

    static func stamp() -> String {
        let f = DateFormatter()
        f.dateFormat = "yyyy-MM-dd HH.mm.ss"
        return f.string(from: Date())
    }

    /// The serial redumper read from the disc ("serial: SLES-03098").
    private func serialFromLog() -> String? {
        log.reversed().first { $0.trimmingCharacters(in: .whitespaces).hasPrefix("serial:") }?
            .components(separatedBy: ":").last?.trimmingCharacters(in: .whitespaces)
    }

    private func completeRip(folder: URL, name: String, custom: Bool, verifiedCopy: Bool) {
        Task { @MainActor in
            // did redumper read the drive the way the app asked? If not, keep the rip here and say so.
            let mode = ripMode
            let problems = mode.flatMap { m in driveReport.map { $0.problems(for: m) } } ?? []
            var dir = folder
            var final = name
            // redumper's working files: only needed while sectors still have to be read
            let fm = FileManager.default
            for ext in ["scram", "state", "subcode", "toc", "fulltoc", "cdtext", "skeleton", "physical", "manufacturer", "pma", "atip"] {
                try? fm.removeItem(at: folder.appendingPathComponent("\(name).\(ext)"))
            }
            if !custom, let serial = serialFromLog() {
                let title = vaultLinked ? await vault.title(forSerial: serial) : nil
                final = safeName(title.map { "\($0) (\(serial))" } ?? serial)
                if let renamed = rename(folder: folder, from: name, to: final) { dir = renamed } else { final = name }
            }
            readRedumperLog(dir.appendingPathComponent("\(final).log"))
            lastRipFolder = dir
            let what = "\(final): \(tracks.count) track\(tracks.count == 1 ? "" : "s")"
            if !problems.isEmpty {
                findings.insert(contentsOf: problems.map { "Drive check: " + $0 }, at: 0)
                finish(false, "Ripped \(what), but redumper didn't read the drive as expected (\(problems.joined(separator: "; "))). The rip stays in \(dir.path) and isn't sent to the vault. The report has the details.")
                return
            }
            if vaultLinked && uploadToVault {
                finish(verifiedCopy, "Ripped \(what). Sending it to the vault…")
                await send(folder: dir, name: final)
            } else {
                finish(verifiedCopy, verifiedCopy ? "Ripped \(what), in \(dir.path)" : "Finished with gaps: \(what). The vault will show it as not verified.")
            }
        }
    }

    /// Renames the rip's files and folder after the game, and fixes the .cue to match.
    private func rename(folder: URL, from old: String, to new: String) -> URL? {
        let fm = FileManager.default
        guard old != new, let items = try? fm.contentsOfDirectory(atPath: folder.path) else { return folder }
        for item in items where item.hasPrefix(old) {
            let target = new + item.dropFirst(old.count)
            let src = folder.appendingPathComponent(item), dst = folder.appendingPathComponent(String(target))
            if item.lowercased().hasSuffix(".cue"), let text = try? String(contentsOf: src, encoding: .utf8) {
                try? text.replacingOccurrences(of: "\"\(old)", with: "\"\(new)").write(to: dst, atomically: true, encoding: .utf8)
                if dst != src { try? fm.removeItem(at: src) }
            } else {
                try? fm.moveItem(at: src, to: dst)
            }
        }
        var newFolder = folder.deletingLastPathComponent().appendingPathComponent(new)
        if fm.fileExists(atPath: newFolder.path) { newFolder = folder.deletingLastPathComponent().appendingPathComponent("\(new) \(Self.stamp())") }
        do { try fm.moveItem(at: folder, to: newFolder) } catch { return folder }
        return newFolder
    }

    // MARK: the vault

    let vault = Vault()
    @Published var vaultLinked = false
    @Published var vaultName = ""
    @Published var vaultAddress = UserDefaults.standard.string(forKey: "vaultURL") ?? ""
    @Published var pairCode: String?
    @Published var pairMessage: String?
    @Published var uploadToVault = UserDefaults.standard.object(forKey: "uploadToVault") as? Bool ?? true {
        didSet { UserDefaults.standard.set(uploadToVault, forKey: "uploadToVault") }
    }
    @Published var removeAfterVerified = UserDefaults.standard.object(forKey: "removeAfterVerified") as? Bool ?? true {
        didSet { UserDefaults.standard.set(removeAfterVerified, forKey: "removeAfterVerified") }
    }
    @Published var transfer: Double?        // 0…1 while uploading or downloading
    @Published var openInVault: URL?
    @Published var lastRipFolder: URL?
    @Published var vaultEditions: [VaultEdition] = []
    private var burnTemp: URL?
    private var pairing: Task<Void, Never>?

    func checkVault() {
        guard vault.isLinked else { vaultLinked = false; return }
        Task { @MainActor in
            do {
                vaultName = try await vault.hello()
                vaultLinked = true
            } catch let e as VaultError where e.status == 401 {
                vault.forget()
                vaultLinked = false
                pairMessage = e.message
            } catch {
                vaultLinked = vault.isLinked // offline for now: keep the key
            }
        }
    }

    /// Shows a code to type in the vault (Play → Devices → Add device) and waits for it.
    func startPairing() {
        pairing?.cancel()
        pairMessage = nil
        do { try vault.setAddress(vaultAddress) } catch { pairMessage = error.localizedDescription; return }
        vaultAddress = vault.base?.absoluteString ?? vaultAddress
        pairing = Task { @MainActor in
            while !Task.isCancelled {
                do {
                    let p = try await vault.pairStart(name: Host.current().localizedName ?? "Mac")
                    pairCode = p.code
                    for _ in 0..<200 {
                        try await Task.sleep(nanoseconds: 3_000_000_000)
                        if Task.isCancelled { return }
                        if try await vault.pairPoll(id: p.id, secret: p.secret) != nil {
                            pairCode = nil
                            checkVault()
                            return
                        }
                    }
                } catch let e as VaultError where e.status == 410 || e.status == 403 {
                    continue // a fresh code
                } catch {
                    pairCode = nil
                    pairMessage = error.localizedDescription
                    return
                }
            }
        }
    }

    func cancelPairing() {
        pairing?.cancel()
        pairCode = nil
    }

    func unlinkVault() {
        vault.forget()
        vaultLinked = false
        vaultName = ""
    }

    /// Uploads the .bin/.cue (and .sbi) and waits for the vault's verdict.
    func send(folder: URL, name: String) async {
        let files = ((try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)) ?? [])
            .filter { ["bin", "cue", "sbi"].contains($0.pathExtension.lowercased()) }
            .sorted { $0.lastPathComponent < $1.lastPathComponent }
        guard files.contains(where: { $0.pathExtension.lowercased() == "cue" }) else { return finish(false, "No .cue in \(folder.lastPathComponent) to send") }
        running = .upload
        transfer = 0
        openInVault = nil
        say("Uploading \(files.map(\.lastPathComponent).joined(separator: ", ")) to the vault…")
        do {
            let job = try await vault.upload(files: files, name: name) { [weak self] p in self?.transfer = p }
            transfer = nil
            progress = "The vault is checking it against Redump…"
            let rep = try await vault.waitForJob(job) { [weak self] m in self?.progress = m }
            let discs = rep["discs"] as? [[String: Any]] ?? []
            let verified = !discs.isEmpty && discs.allSatisfy { ($0["verified"] as? Bool) == true || ($0["verified"] as? Int) == 1 }
            let redumpName = discs.first?["title"] as? String
            if let g = rep["gameId"] as? Int { openInVault = vault.gameURL(gameId: g) }
            if verified && removeAfterVerified {
                try? FileManager.default.removeItem(at: folder)
                lastRipFolder = nil
                say("Removed the copy on this Mac: the vault has it, verified.")
            }
            if discs.isEmpty {
                let why = (rep["skipped"] as? [String])?.joined(separator: "; ") ?? ""
                finish(false, "The vault didn't take it\(why.isEmpty ? "" : ": " + why)")
            } else {
                finish(verified, verified ? "Redump verified\(redumpName.map { ": " + $0 } ?? "")" : "In the vault, but not verified\(redumpName.map { " (" + $0 + ")" } ?? ""). The game page shows why.")
            }
        } catch {
            transfer = nil
            finish(false, "Ripped, but the upload failed: \(error.localizedDescription). The rip is in \(folder.path).")
        }
    }

    /// Sends the last rip again (after an upload failed).
    func resend() {
        guard let f = lastRipFolder else { return }
        Task { @MainActor in await send(folder: f, name: f.lastPathComponent) }
    }

    func loadVaultEditions() {
        Task { @MainActor in
            do { vaultEditions = try await vault.collection().filter { $0.owned && ($0.discs ?? 0) > 0 } }
            catch { pairMessage = error.localizedDescription }
        }
    }

    /// Fetches a game from the vault to burn it.
    func fetchForBurning(_ e: VaultEdition) {
        start(.fetch)
        transfer = 0
        say("Downloading \(e.title) from the vault…")
        Task { @MainActor in
            do {
                let zip = try await vault.downloadBinCue(editionId: e.id) { [weak self] p in self?.transfer = p }
                let dir = FileManager.default.temporaryDirectory.appendingPathComponent("burn-\(e.id)-\(UUID().uuidString)")
                try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
                Tools.capture("/usr/bin/ditto", ["-x", "-k", zip.path, dir.path])
                try? FileManager.default.removeItem(at: zip)
                let cue = FileManager.default.enumerator(at: dir, includingPropertiesForKeys: nil)?
                    .compactMap { $0 as? URL }.first { $0.pathExtension.lowercased() == "cue" }
                transfer = nil
                guard let cue else { return finish(false, "The download had no .cue in it") }
                if let old = burnTemp { try? FileManager.default.removeItem(at: old) }
                burnTemp = dir
                cueFile = cue
                finish(true, "\(e.title) is ready to burn.")
            } catch {
                transfer = nil
                finish(false, "Couldn't fetch it: \(error.localizedDescription)")
            }
        }
    }

    // MARK: unfinished rips: retry the bad sectors, or finish anyway

    struct UnfinishedRip: Codable, Equatable {
        var folder: String
        var name: String
        var order: String
        var custom: Bool? = false
        var mode: DriveMode? = nil   // nil: a rip from before 0.2.5, made in generic mode
    }

    /// Kept between launches: you may well quit the app to clean the disc.
    @Published var unfinished: UnfinishedRip? = {
        guard let d = UserDefaults.standard.data(forKey: "unfinishedRip") else { return nil }
        return try? JSONDecoder().decode(UnfinishedRip.self, from: d)
    }() {
        didSet {
            if let u = unfinished, let d = try? JSONEncoder().encode(u) { UserDefaults.standard.set(d, forKey: "unfinishedRip") }
            else { UserDefaults.standard.removeObject(forKey: "unfinishedRip") }
        }
    }

    /// From redumper's last "errors detected … sectors: {SKIP: n" line.
    func badSectorsLeft() -> Int? {
        guard let line = log.reversed().first(where: { $0.contains("errors detected") && $0.contains("SKIP:") }),
              let r = line.range(of: #"SKIP: (\d+)"#, options: .regularExpression) else { return nil }
        return Int(line[r].replacingOccurrences(of: "SKIP: ", with: ""))
    }

    /// Reads only the sectors that failed, slowly and patiently, then makes the .bin/.cue.
    func retryBadSectors() {
        guard let u = unfinished, let disk = drive?.bsdName, let redumper = Tools.url("redumper") else {
            fail("Put the same disc back in the drive first")
            return
        }
        start(.rip)
        say(Tools.capture("/usr/sbin/diskutil", ["unmountDisk", disk]).trimmingCharacters(in: .whitespacesAndNewlines))
        say("Retrying only the sectors that failed, at 4× and up to 100 times each…")
        let place = ["--image-path=\(u.folder)", "--image-name=\(u.name)"]
        // read the sectors again the same way as the first time
        let mode = u.mode ?? DriveMode(kind: .generic, arguments: DriveMode.genericArguments, expected: nil, expectedOffset: nil)
        ripMode = mode
        let driveArgs = mode.kind == .generic ? ["--drive-type=GENERIC", "--drive-sector-order=\(u.order)"] : mode.arguments
        chain(redumper, [
            ["refine", "--drive=\(disk)"] + place + driveArgs + ["--speed=4", "--retries=100", "--verbose"],
            ["split"] + place + ["--overwrite"],
            ["hash"] + place,
            ["info"] + place,
        ]) { [weak self] ok in
            guard let self else { return }
            self.readRedumperLog(URL(fileURLWithPath: u.folder).appendingPathComponent("\(u.name).log"))
            if ok {
                self.unfinished = nil
                self.completeRip(folder: URL(fileURLWithPath: u.folder), name: u.name, custom: u.custom ?? false, verifiedCopy: true)
            } else {
                let left = self.badSectorsLeft()
                self.finish(false, "\(left.map(String.init) ?? "Some") sector\(left == 1 ? "" : "s") still couldn't be read. Clean or polish the disc and retry, or finish anyway.")
            }
        }
    }

    /// Makes the .bin/.cue with the unreadable sectors left empty. Not a verified copy.
    func finishAnyway() {
        guard let u = unfinished, let redumper = Tools.url("redumper") else { return }
        start(.rip)
        ripMode = u.mode
        say("Finishing the rip with the unreadable sectors left empty. This copy can't be Redump verified.")
        let place = ["--image-path=\(u.folder)", "--image-name=\(u.name)"]
        chain(redumper, [
            ["split"] + place + ["--force-split", "--overwrite"],
            ["hash"] + place,
            ["info"] + place,
        ]) { [weak self] ok in
            guard let self else { return }
            self.readRedumperLog(URL(fileURLWithPath: u.folder).appendingPathComponent("\(u.name).log"))
            if ok {
                self.unfinished = nil
                self.completeRip(folder: URL(fileURLWithPath: u.folder), name: u.name, custom: u.custom ?? false, verifiedCopy: false)
            } else {
                self.finish(false, "Couldn't finish the rip. The report has the details.")
            }
        }
    }

    /// Runs redumper steps one after another; stops at the first that fails.
    private func chain(_ tool: URL, _ steps: [[String]], done: @escaping (Bool) -> Void) {
        guard let first = steps.first else { return done(true) }
        say("redumper " + first.joined(separator: " "))
        launch(tool, first) { [weak self] code in
            guard let self else { return }
            if code != 0 || self.running == nil { return done(false) }
            self.chain(tool, Array(steps.dropFirst()), done: done)
        }
    }

    func eject() {
        guard running == nil else { return }
        let out = Tools.capture("/usr/bin/drutil", ["eject"]).trimmingCharacters(in: .whitespacesAndNewlines)
        if !out.isEmpty { say(out) }
        refreshDriveForced()
    }

    /// redumper's own check of an unknown drive: which read commands it accepts.
    func testDrive() {
        guard let disk = drive?.bsdName, let redumper = Tools.url("redumper") else {
            fail("Put a PS1 disc in the drive first")
            return
        }
        start(.test)
        say(Tools.capture("/usr/sbin/diskutil", ["unmountDisk", disk]).trimmingCharacters(in: .whitespacesAndNewlines))
        say(Tools.capture(redumper.path, ["--version"]).trimmingCharacters(in: .whitespacesAndNewlines))
        let args = ["drive::test", "--drive=\(disk)", "--verbose"]
        say("redumper " + args.joined(separator: " "))
        launch(redumper, args) { [weak self] code in
            self?.finish(code == 0, code == 0 ? "Drive test done. Save the report and send it." : "The drive test stopped with code \(code). Save the report and send it.")
        }
    }

    /// The hashes per track and the lines that tell how good the rip is.
    private func readRedumperLog(_ url: URL) {
        guard let text = try? String(contentsOf: url, encoding: .utf8) else {
            say("(no redumper log at \(url.path))")
            return
        }
        tracks = parseRoms(text)
        driveReport = DriveReport.parse(text)
        if let r = driveReport, let d = drive, r.settings != nil {
            UserDefaults.standard.set(r.short, forKey: "driveSettings." + DriveMode.key(d.vendor, d.product) + "|" + d.revision)
        }
        let keys = ["offset", "error", "libcrypt", "protection", "sbi", "c2", "skip", "mismatch", "redump", "audio", "pregap", "warning", "lead-in", "lead-out", "inquiry:", "configuration:"]
        findings = text.split(separator: "\n").map(String.init).filter { l in
            let low = l.lowercased()
            return !l.contains("<rom") && keys.contains { low.contains($0) }
        }
        let uniq = NSOrderedSet(array: findings).array as? [String] ?? findings
        findings = Array(uniq.prefix(60))
    }

    private func parseRoms(_ text: String) -> [Track] {
        // <rom name="Game (Track 1).bin" size="123" crc="…" md5="…" sha1="…" />
        let re = try! NSRegularExpression(pattern: #"<rom name="([^"]+)" size="(\d+)"[^>]*sha1="([0-9a-fA-F]{40})""#)
        var out: [Track] = []
        for m in re.matches(in: text, range: NSRange(text.startIndex..., in: text)) {
            guard let n = Range(m.range(at: 1), in: text), let s = Range(m.range(at: 2), in: text), let h = Range(m.range(at: 3), in: text) else { continue }
            let t = Track(name: String(text[n]), size: Int64(text[s]) ?? 0, sha1: String(text[h]).lowercased())
            if !out.contains(where: { $0.name == t.name && $0.sha1 == t.sha1 }) { out.append(t) }
        }
        return out
    }

    // MARK: burn

    var canBurn: Bool { running == nil && cueFile != nil && (drive?.blank ?? false) }

    func chooseCue() {
        let panel = NSOpenPanel()
        panel.allowedContentTypes = [.init(filenameExtension: "cue")!]
        panel.message = "Choose the .cue file of the game to burn"
        if panel.runModal() == .OK { cueFile = panel.url }
    }

    func chooseRipFolder() {
        let panel = NSOpenPanel()
        panel.canChooseDirectories = true
        panel.canChooseFiles = false
        panel.canCreateDirectories = true
        panel.message = "Where should rips go?"
        if panel.runModal() == .OK, let u = panel.url { ripFolder = u }
    }

    func burn() {
        guard let cue = cueFile, let cdrdao = Tools.url("cdrdao") else {
            fail("cdrdao is missing from the app")
            return
        }
        start(.burn)
        // cdrdao names the drive by its IOKit service on macOS, e.g. IODVDServices
        let scan = Tools.capture(cdrdao.path, ["scanbus"])
        say(scan.trimmingCharacters(in: .whitespacesAndNewlines))
        let device = scan.split(separator: "\n").map(String.init).first(where: { $0.contains("IO") && $0.contains(":") })?
            .split(separator: ":").first.map { $0.trimmingCharacters(in: .whitespaces) } ?? "IODVDServices"
        burnedFrom = hashSourceTracks(cue)
        var args = [simulate ? "simulate" : "write", "--device", device, "--driver", "generic-mmc-raw", "-n", "-v", "2"]
        if speed > 0 { args += ["--speed", String(speed)] }
        if !simulate && !checkAfter { args.append("--eject") }
        args.append(cue.lastPathComponent)
        say("cdrdao " + args.joined(separator: " "))
        launch(cdrdao, args, in: cue.deletingLastPathComponent()) { [weak self] code in
            guard let self else { return }
            if code != 0 { return self.finish(false, "cdrdao stopped with code \(code). The report has the details.") }
            if self.simulate { return self.finish(true, "Test burn went fine. Untick Test only to burn for real.") }
            if self.checkAfter { self.checkBurn() } else { self.finish(true, "Burned.") }
        }
    }

    /// The source tracks' hashes, for comparing with the burned disc (only for one .bin per track).
    private func hashSourceTracks(_ cue: URL) -> [Track] {
        guard let text = try? String(contentsOf: cue, encoding: .utf8) else { return [] }
        let re = try! NSRegularExpression(pattern: #"FILE\s+"([^"]+)"\s+BINARY"#)
        let files = re.matches(in: text, range: NSRange(text.startIndex..., in: text)).compactMap { m -> String? in
            Range(m.range(at: 1), in: text).map { String(text[$0]) }
        }
        return files.compactMap { f in
            let u = cue.deletingLastPathComponent().appendingPathComponent(f)
            guard let h = sha1(of: u) else { return nil }
            let size = (try? FileManager.default.attributesOfItem(atPath: u.path)[.size] as? Int64) ?? 0
            return Track(name: f, size: size, sha1: h)
        }
    }

    /// Reads the fresh CD-R back and compares it with the files it came from.
    private func checkBurn() {
        guard let redumper = Tools.url("redumper") else { return finish(true, "Burned. (No check: redumper missing.)") }
        running = .check
        say("Reading the burned disc back to check it…")
        // give macOS a moment to see the new disc
        Task { @MainActor [self] in
            try? await Task.sleep(nanoseconds: 8_000_000_000)
            refreshDriveForced()
            guard let disk = drive?.bsdName else { return finish(true, "Burned. The check couldn't find the disc; check it by ripping it.") }
            let dir = FileManager.default.temporaryDirectory.appendingPathComponent("disctool-check-\(UUID().uuidString)")
            try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            say(Tools.capture("/usr/sbin/diskutil", ["unmountDisk", disk]).trimmingCharacters(in: .whitespacesAndNewlines))
            launch(redumper, ["disc", "--drive=\(disk)", "--image-path=\(dir.path)", "--image-name=check", "--retries=5", "--overwrite"]) { [weak self] _ in
                guard let self else { return }
                let got = (try? String(contentsOf: dir.appendingPathComponent("check.log"), encoding: .utf8)).map(self.parseRoms) ?? []
                try? FileManager.default.removeItem(at: dir)
                self.tracks = got
                if self.burnedFrom.isEmpty || got.isEmpty {
                    return self.finish(true, "Burned. The check couldn't compare (\(got.count) tracks read). The report has the details.")
                }
                let same = Set(self.burnedFrom.map(\.sha1)) == Set(got.map(\.sha1))
                if same { self.finish(true, "Burned and checked: the disc matches the files exactly.") }
                else {
                    self.findings = ["Source: " + self.burnedFrom.map { "\($0.name) \($0.sha1)" }.joined(separator: " · "),
                                     "Disc: " + got.map { "\($0.name) \($0.sha1)" }.joined(separator: " · ")]
                    self.finish(false, "Burned, but the disc doesn't match the files exactly. The report has both.")
                }
                Tools.capture("/usr/bin/drutil", ["eject"])
            }
        }
    }

    private func refreshDriveForced() {
        drive = DriveInfo.current()
    }

    // MARK: running

    private func start(_ kind: JobKind) {
        running = kind
        outcome = nil
        progress = ""
        tracks = []
        findings = []
        sectorErrors = 0
        log.append("")
        log.append("=== \(kind.rawValue) · \(Date().formatted(date: .abbreviated, time: .standard)) ===")
    }

    private func launch(_ tool: URL, _ args: [String], in dir: URL? = nil, done: @escaping (Int32) -> Void) {
        let r = ToolRun(tool: tool, arguments: args, workingDirectory: dir) { [weak self] line in self?.say(line) }
        run = r
        do { try r.start(done: done) } catch { fail("Couldn't start \(tool.lastPathComponent): \(error.localizedDescription)") }
    }

    func stop() {
        run?.stop()
        say("Stopped by you.")
    }

    private func finish(_ good: Bool, _ text: String) {
        running = nil
        outcome = text
        outcomeGood = good
        progress = ""
        say(text)
    }

    private func fail(_ text: String) {
        running = nil
        outcome = text
        outcomeGood = false
        say(text)
    }

    // MARK: report

    var report: String {
        var r = ["PS1 Disc Tool report, \(Date().formatted(date: .complete, time: .standard))",
                 "App \(Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "?") on macOS \(ProcessInfo.processInfo.operatingSystemVersionString)",
                 "Drive: \(drive.map { "\($0.name) (firmware \($0.revision)), disc: \($0.discType.isEmpty ? "none" : $0.discType)\($0.blank ? ", blank" : "")" } ?? "none found")",
                 "Drive mode: \((ripMode ?? driveMode).map { "\($0.label) (\($0.kind.rawValue))" } ?? "none")",
                 "redumper used: \(driveReport.map { $0.configuration.isEmpty ? "not in the log" : $0.configuration } ?? "no rip yet")",
                 "Drive check: \(driveCheckLine)",
                 "User is admin: \(Tools.capture("/usr/bin/id", ["-Gn"]).split(separator: " ").contains("admin") ? "yes" : "no")",
                 ""]
        if let outcome { r += ["Outcome: \(outcome)", ""] }
        if sectorErrors > 0 { r += ["Sector errors: \(sectorErrors)", ""] }
        if !tracks.isEmpty { r += ["Tracks:"] + tracks.map { "  \($0.name)  \($0.size) bytes  sha1 \($0.sha1)" } + [""] }
        if !findings.isEmpty { r += ["Worth noting:"] + findings.map { "  " + $0 } + [""] }
        r += ["Full log:"] + log
        return r.joined(separator: "\n")
    }

    private var driveCheckLine: String {
        guard let m = ripMode, let r = driveReport else { return "no rip yet" }
        let p = r.problems(for: m)
        return p.isEmpty ? "as expected" : p.joined(separator: "; ")
    }

    func saveReport() {
        let desk = FileManager.default.urls(for: .desktopDirectory, in: .userDomainMask)[0]
        let f = desk.appendingPathComponent("PS1 Disc Tool report.txt")
        try? report.write(to: f, atomically: true, encoding: .utf8)
        NSWorkspace.shared.activateFileViewerSelecting([f])
    }

    func copyReport() {
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(report, forType: .string)
    }

    private func safeName(_ s: String) -> String {
        let cleaned = s.replacingOccurrences(of: "[/:\\\\]", with: "-", options: .regularExpression).trimmingCharacters(in: .whitespaces)
        return cleaned.isEmpty ? "PS1 disc" : cleaned
    }

    private func sha1(of url: URL) -> String? {
        guard let h = try? FileHandle(forReadingFrom: url) else { return nil }
        defer { try? h.close() }
        var hasher = Insecure.SHA1()
        while let chunk = try? h.read(upToCount: 4 << 20), !chunk.isEmpty { hasher.update(data: chunk) }
        return hasher.finalize().map { String(format: "%02x", $0) }.joined()
    }
}
