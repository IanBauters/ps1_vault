// PS1 Disc Tool: rip PS1 discs and burn backups, on a Mac. Test version.
import SwiftUI
import AppKit

@main
struct DiscToolApp: App {
    @StateObject private var model = Model()
    init() {
        // a plain app run from the command line still gets a window and a Dock icon
        NSApplication.shared.setActivationPolicy(.regular)
    }
    var body: some Scene {
        WindowGroup("PS1 Disc Tool") {
            ContentView().environmentObject(model).frame(minWidth: 720, minHeight: 480)
        }
        .windowResizability(.contentMinSize)
        .commands { CommandGroup(replacing: .newItem) {} }
    }
}

enum Mode: String, CaseIterable, Identifiable {
    case rip = "Rip", burn = "Burn"
    var id: String { rawValue }
}

struct ContentView: View {
    @EnvironmentObject var m: Model
    @State private var mode: Mode = .rip

    @State private var showLog = false

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            // The drive, Vault and Eject always stay in view.
            DriveHeader().padding(.horizontal, 20).padding(.top, 16).padding(.bottom, 12)
            Divider()
            // Everything else scrolls as one page, so nothing is ever cut off.
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    Picker("", selection: $mode) {
                        ForEach(Mode.allCases) { Text($0.rawValue).tag($0) }
                    }
                    .pickerStyle(.segmented)
                    .labelsHidden()
                    .frame(width: 220)
                    .disabled(m.running != nil)

                    Group {
                        if mode == .rip { RipPanel() } else { BurnPanel() }
                    }

                    if m.running != nil || m.outcome != nil || m.unfinished != nil { StatusPanel() }

                    DisclosureGroup(isExpanded: $showLog) {
                        LogPanel().frame(height: 260).padding(.top, 6)
                    } label: {
                        Text(showLog ? "Hide log" : "Show log").foregroundStyle(.secondary)
                    }
                }
                .padding(20)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        // A problem opens the log by itself.
        .onChange(of: m.outcome) { _ in if m.outcome != nil && !m.outcomeGood { showLog = true } }
        .onChange(of: m.unfinished != nil) { has in if has { showLog = true } }
    }
}

struct DriveHeader: View {
    @EnvironmentObject var m: Model
    @State private var showVault = false
    var body: some View {
        HStack(spacing: 12) {
            Image(systemName: "opticaldiscdrive")
                .font(.system(size: 26, weight: .light))
                .foregroundStyle(.secondary)
                .frame(width: 34)
            VStack(alignment: .leading, spacing: 2) {
                Text(m.drive?.name.isEmpty == false ? m.drive!.name : "No drive found")
                    .font(.headline)
                Text(discLine).font(.subheadline).foregroundStyle(.secondary)
                if let line = m.driveModeLine {
                    Text(line).font(.caption).foregroundStyle(.secondary).lineLimit(2).textSelection(.enabled)
                }
            }
            Spacer()
            Button { showVault = true } label: {
                Label(m.vaultLinked ? "Vault: \(m.vaultName)" : "Link to vault…", systemImage: m.vaultLinked ? "checkmark.icloud" : "icloud.slash")
            }
            .sheet(isPresented: $showVault) { VaultSheet().environmentObject(m) }
            if m.drive?.discType.isEmpty == false {
                Button { m.eject() } label: { Label("Eject", systemImage: "eject") }
                    .disabled(m.running != nil)
            }
        }
    }
    var discLine: String {
        guard let d = m.drive else { return "Connect the drive by USB" }
        if d.discType.isEmpty { return "No disc in the drive" }
        return d.blank ? "Blank \(d.discType), ready to burn" : "\(d.discType) in the drive\(d.bsdName.map { " (\($0))" } ?? "")"
    }
}

struct RipPanel: View {
    @EnvironmentObject var m: Model
    var body: some View {
        GroupBox {
            VStack(alignment: .leading, spacing: 10) {
                HStack {
                    Text("Name").frame(width: 70, alignment: .leading)
                    TextField("Automatic: named after the game", text: $m.ripName).textFieldStyle(.roundedBorder)
                }
                HStack {
                    Text("Save in").frame(width: 70, alignment: .leading)
                    Text(m.ripFolder.path).lineLimit(1).truncationMode(.middle).foregroundStyle(.secondary)
                    Spacer()
                    Button("Choose…") { m.chooseRipFolder() }
                }
                if m.vaultLinked {
                    Toggle("Send to the vault when done", isOn: $m.uploadToVault)
                    Toggle("Then remove it from this Mac, if the vault verified it", isOn: $m.removeAfterVerified).disabled(!m.uploadToVault)
                }
                HStack {
                    Text("Reads every sector exactly, corrects the drive's offset and keeps the music tracks.")
                        .font(.callout).foregroundStyle(.secondary)
                    Spacer()
                    if m.running == .rip || m.running == .test { Button("Stop") { m.stop() } }
                    else {
                        Button("Test drive") { m.testDrive() }.disabled(!m.canRip)
                        Button("Rip disc") { m.rip() }.keyboardShortcut(.defaultAction).disabled(!m.canRip)
                    }
                }
            }
            .padding(6)
        }
    }
}

struct BurnPanel: View {
    @EnvironmentObject var m: Model
    @State private var pickFromVault = false
    var body: some View {
        GroupBox {
            VStack(alignment: .leading, spacing: 10) {
                HStack {
                    Text("Game").frame(width: 70, alignment: .leading)
                    Text(m.cueFile?.lastPathComponent ?? "No .cue file chosen").lineLimit(1).truncationMode(.middle).foregroundStyle(m.cueFile == nil ? .secondary : .primary)
                    Spacer()
                    if m.vaultLinked { Button("From the vault…") { m.loadVaultEditions(); pickFromVault = true } }
                    Button("Choose file…") { m.chooseCue() }
                }
                .sheet(isPresented: $pickFromVault) { VaultPicker().environmentObject(m) }
                HStack {
                    Text("Speed").frame(width: 70, alignment: .leading)
                    Picker("", selection: $m.speed) {
                        Text("4×").tag(4); Text("8×").tag(8); Text("16×").tag(16); Text("Fastest").tag(0)
                    }
                    .pickerStyle(.segmented).labelsHidden().frame(width: 260)
                    Spacer()
                }
                Toggle("Test only (the drive goes through it without burning)", isOn: $m.simulate)
                Toggle("Read the disc back afterwards and compare it", isOn: $m.checkAfter).disabled(m.simulate)
                HStack {
                    Text("8× is the safe choice for an original PlayStation.").font(.callout).foregroundStyle(.secondary)
                    Spacer()
                    if m.running == .burn || m.running == .check { Button("Stop") { m.stop() } }
                    else { Button(m.simulate ? "Test burn" : "Burn disc") { m.burn() }.keyboardShortcut(.defaultAction).disabled(!m.canBurn) }
                }
                if m.cueFile != nil && !(m.drive?.blank ?? false) {
                    Text("Put a blank CD-R in the drive.").font(.callout).foregroundStyle(.orange)
                }
            }
            .padding(6)
        }
    }
}

struct StatusPanel: View {
    @EnvironmentObject var m: Model
    @State private var confirmFinish = false
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if let kind = m.running {
                HStack(spacing: 10) {
                    ProgressView().controlSize(.small)
                    Text(kind == .upload ? "Sending to the vault…" : kind == .fetch ? "Downloading from the vault…" : kind == .test ? "Testing the drive…" : kind == .rip ? "Ripping…" : kind == .burn ? (m.simulate ? "Test burning…" : "Burning…") : "Checking the burned disc…").font(.headline)
                }
                if let t = m.transfer { ProgressView(value: t).frame(maxWidth: 420) }
                if !m.progress.isEmpty { Text(m.progress).font(.system(.callout, design: .monospaced)).foregroundStyle(.secondary).lineLimit(1) }
            } else if let o = m.outcome {
                Label(o, systemImage: m.outcomeGood ? "checkmark.circle.fill" : "exclamationmark.triangle.fill")
                    .foregroundStyle(m.outcomeGood ? .green : .orange).font(.headline)
            }
            if m.running == nil {
                HStack {
                    if let u = m.openInVault { Button("Open in the vault") { NSWorkspace.shared.open(u) } }
                    if !m.outcomeGood, m.vaultLinked, m.lastRipFolder != nil, m.openInVault == nil, m.unfinished == nil {
                        Button("Send to the vault again") { m.resend() }
                    }
                    if let f = m.lastRipFolder { Button("Show in Finder") { NSWorkspace.shared.activateFileViewerSelecting([f]) } }
                    Spacer()
                    Button("Copy report") { m.copyReport() }
                    Button("Save report to Desktop") { m.saveReport() }
                }
            }
            if !m.tracks.isEmpty {
                let list = VStack(alignment: .leading, spacing: 2) {
                    ForEach(m.tracks) { t in
                        Text("\(t.name)   \(t.sha1)").font(.system(.caption, design: .monospaced)).textSelection(.enabled)
                    }
                }.frame(maxWidth: .infinity, alignment: .leading)
                if m.tracks.count <= 3 { list }
                else {
                    DisclosureGroup("\(m.tracks.count) tracks") {
                        ScrollView { list }.frame(maxHeight: 140)
                    }
                }
            }
            if !m.findings.isEmpty && m.running == nil {
                DisclosureGroup("What redumper noticed (\(m.findings.count))") {
                    ScrollView { Text(m.findings.joined(separator: "\n")).font(.system(.caption, design: .monospaced)).frame(maxWidth: .infinity, alignment: .leading).textSelection(.enabled) }
                        .frame(maxHeight: 120)
                }
            }
            if m.running == nil, let u = m.unfinished {
                VStack(alignment: .leading, spacing: 8) {
                    Text("Unfinished rip: \(u.name)").font(.subheadline.weight(.semibold))
                    Text("Everything else is saved. Clean the disc (straight lines from the centre outwards), put it back, and retry only the sectors that failed. That takes minutes, not hours.")
                        .font(.callout).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                    HStack {
                        Button("Retry bad sectors") { m.retryBadSectors() }.keyboardShortcut(.defaultAction).disabled(m.drive?.bsdName == nil)
                        Button("Finish anyway…") { confirmFinish = true }
                        Spacer()
                        Button("Forget it") { m.unfinished = nil }.buttonStyle(.link)
                    }
                }
                .padding(10)
                .background(RoundedRectangle(cornerRadius: 8).fill(Color.orange.opacity(0.08)))
                .alert("Finish with unreadable sectors?", isPresented: $confirmFinish) {
                    Button("Finish anyway", role: .destructive) { m.finishAnyway() }
                    Button("Cancel", role: .cancel) {}
                } message: {
                    Text("The sectors that couldn't be read are left empty. The game may still play, or it may freeze where they're needed. The vault will show this copy as not verified.")
                }
            }
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: 10).fill(Color(nsColor: .controlBackgroundColor)))
    }
}

struct LogPanel: View {
    @EnvironmentObject var m: Model
    var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 1) {
                    ForEach(Array(m.log.suffix(800).enumerated()), id: \.offset) { i, line in
                        Text(line).font(.system(size: 11, design: .monospaced)).foregroundStyle(.secondary).id(i)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .textSelection(.enabled)
                .padding(8)
            }
            .background(RoundedRectangle(cornerRadius: 8).fill(Color(nsColor: .textBackgroundColor)))
            .onChange(of: m.log.count) { _ in
                proxy.scrollTo(min(m.log.count, 800) - 1, anchor: .bottom)
            }
        }
    }
}

struct VaultSheet: View {
    @EnvironmentObject var m: Model
    @Environment(\.dismiss) private var dismiss
    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text("Your vault").font(.title2.bold())
            if m.vaultLinked {
                Label("Linked to \(m.vault.base?.host ?? "the vault") as \(m.vaultName)", systemImage: "checkmark.circle.fill").foregroundStyle(.green)
                Toggle("Send rips to the vault when done", isOn: $m.uploadToVault)
                Toggle("Then remove them from this Mac, if the vault verified them", isOn: $m.removeAfterVerified).disabled(!m.uploadToVault)
                Text("To unlink, remove this Mac in the vault under Play → Devices, or unlink here.").font(.callout).foregroundStyle(.secondary)
                HStack { Button("Unlink") { m.unlinkVault() }; Spacer(); Button("Done") { dismiss() }.keyboardShortcut(.defaultAction) }
            } else if let code = m.pairCode {
                Text("In the vault, open Play → Devices → Add device, and type:").foregroundStyle(.secondary)
                Text(String(code.prefix(3)) + " " + String(code.suffix(3))).font(.system(size: 54, weight: .bold, design: .rounded)).monospacedDigit()
                    .frame(maxWidth: .infinity, alignment: .center).textSelection(.enabled)
                HStack(spacing: 8) { ProgressView().controlSize(.small); Text("Waiting for the vault… the code changes every 10 minutes.").font(.callout).foregroundStyle(.secondary) }
                HStack { Spacer(); Button("Cancel") { m.cancelPairing() } }
            } else {
                Text("Link this Mac to your vault: rips go there by themselves, and you can burn any game from it.").foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                TextField("Vault address, e.g. 10.0.0.105:8095", text: $m.vaultAddress).textFieldStyle(.roundedBorder)
                if let msg = m.pairMessage { Text(msg).font(.callout).foregroundStyle(.orange) }
                HStack { Button("Cancel") { dismiss() }; Spacer(); Button("Link") { m.startPairing() }.keyboardShortcut(.defaultAction).disabled(m.vaultAddress.isEmpty) }
            }
        }
        .padding(24)
        .frame(width: 460)
    }
}

struct VaultPicker: View {
    @EnvironmentObject var m: Model
    @Environment(\.dismiss) private var dismiss
    @State private var query = ""
    var list: [VaultEdition] {
        let q = query.lowercased()
        return m.vaultEditions.filter { q.isEmpty || $0.title.lowercased().contains(q) || ($0.serial ?? "").lowercased().contains(q) }
    }
    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Burn a game from the vault").font(.title2.bold())
            TextField("Search", text: $query).textFieldStyle(.roundedBorder)
            List(list) { e in
                Button {
                    dismiss()
                    m.fetchForBurning(e)
                } label: {
                    HStack {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(e.title).font(.body.weight(.medium))
                            Text([e.region, e.label, e.serial].compactMap { $0 }.joined(separator: " · ")).font(.caption).foregroundStyle(.secondary)
                        }
                        Spacer()
                        if e.verified == true { Text("Verified").font(.caption.weight(.semibold)).foregroundStyle(.green) }
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            }
            .frame(minHeight: 320)
            if m.vaultEditions.isEmpty { Text("Loading your collection…").font(.callout).foregroundStyle(.secondary) }
            HStack { Spacer(); Button("Cancel") { dismiss() } }
        }
        .padding(20)
        .frame(width: 520, height: 520)
    }
}
