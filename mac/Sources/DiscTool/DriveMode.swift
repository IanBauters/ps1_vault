// How redumper reads the connected drive: its own settings, known settings for a model, or generic.
import Foundation

/// Settings for one drive model, as redumper's list gives them.
struct DriveSettings: Equatable, Codable {
    var type: String
    var offset: Int
    var c2Shift: Int
    var pregapStart: Int
    var readMethod: String
    var sectorOrder: String

    var arguments: [String] {
        ["--drive-type=\(type)", "--drive-read-offset=\(offset)", "--drive-c2-shift=\(c2Shift)",
         "--drive-pregap-start=\(pregapStart)", "--drive-read-method=\(readMethod)", "--drive-sector-order=\(sectorOrder)"]
    }
}

struct DriveMode: Equatable, Codable {
    enum Kind: String, Codable { case database, knownModel, generic }

    var kind: Kind
    /// Extra redumper arguments for the rip ("disc" and "refine").
    var arguments: [String]
    /// What redumper must report after the rip. nil: not checked.
    var expected: DriveSettings?
    /// The read offset of the model. Checked in every mode where it is known.
    var expectedOffset: Int?

    /// One line for the window, under the drive name.
    var label: String {
        switch kind {
        case .database: return "redumper's own settings for this drive"
        case .knownModel: return "settings for this model, offset \(expectedOffset.map(DriveMode.signed) ?? "?")"
        case .generic: return "generic: sector order found at each rip"
        }
    }

    static func signed(_ v: Int) -> String { v >= 0 ? "+\(v)" : "\(v)" }

    /// Settings for models whose firmware can be missing from redumper's list.
    /// The values are those of redumper's entry for the same model.
    static let knownModels: [String: DriveSettings] = [
        // PX-S88T: redumper lists firmware 1.06 (generic) and G106 (patched, Plextor mode)
        "PLEXTOR|CD-R PX-S88T": DriveSettings(type: "GENERIC", offset: 98, c2Shift: 294, pregapStart: -75, readMethod: "D8", sectorOrder: "DATA_SUB"),
    ]

    static let genericArguments = ["--drive-type=GENERIC", "--auto-detect"]

    /// The mode for a drive. `list` is redumper's drive list (vendor, product, firmware).
    static func choose(for d: DriveInfo, list: [DriveListEntry]) -> DriveMode {
        let model = knownModels[key(d.vendor, d.product)]
        if list.contains(where: { $0.matches(d) }) {
            return DriveMode(kind: .database, arguments: [], expected: nil, expectedOffset: model?.offset)
        }
        if let model {
            return DriveMode(kind: .knownModel, arguments: model.arguments, expected: model, expectedOffset: model.offset)
        }
        return DriveMode(kind: .generic, arguments: genericArguments, expected: nil, expectedOffset: nil)
    }

    static func key(_ vendor: String, _ product: String) -> String {
        "\(norm(vendor))|\(norm(product))"
    }

    /// As redumper does: one space between words. Also upper case, because drutil and redumper can differ.
    static func norm(_ s: String) -> String {
        s.split(whereSeparator: { $0 == " " || $0 == "\t" }).joined(separator: " ").uppercased()
    }
}

/// One line of `redumper --list-all-drives`: "PLEXTOR - CD-R PX-S88T (revision level: 1.06, vendor specific: <empty>)".
struct DriveListEntry: Equatable {
    var vendor: String
    var product: String
    var revision: String

    func matches(_ d: DriveInfo) -> Bool {
        DriveMode.norm(vendor) == DriveMode.norm(d.vendor)
            && DriveMode.norm(product) == DriveMode.norm(d.product)
            && (revision.isEmpty || DriveMode.norm(revision) == DriveMode.norm(d.revision))
    }

    static func parse(_ text: String) -> [DriveListEntry] {
        let re = try! NSRegularExpression(pattern: #"^(.*?) - (.*) \(revision level: (.*?), vendor specific: .*\)\s*$"#)
        return text.split(separator: "\n").compactMap { sub in
            let line = String(sub)
            guard let m = re.firstMatch(in: line, range: NSRange(line.startIndex..., in: line)),
                  let v = Range(m.range(at: 1), in: line), let p = Range(m.range(at: 2), in: line), let r = Range(m.range(at: 3), in: line) else { return nil }
            let rev = String(line[r])
            return DriveListEntry(vendor: String(line[v]), product: String(line[p]), revision: rev == "<empty>" ? "" : rev)
        }
    }
}

/// What redumper says it used, from its log.
struct DriveReport: Equatable {
    var inquiry = ""            // "PLEXTOR - CD-R PX-S88T (revision level: 1.06, vendor specific: <empty>)"
    var configuration = ""      // "GENERIC (read offset: +98, C2 shift: 294, …)"
    var settings: DriveSettings?
    var notInList = false       // "warning: drive not found in the database"
    var firmwareNotInList = false // "warning: unsupported drive firmware"
    var detectedOrder: String?  // "auto-detected sector order: DATA_SUB"

    static func parse(_ text: String) -> DriveReport? {
        var r = DriveReport()
        for sub in text.split(separator: "\n") {
            let line = sub.trimmingCharacters(in: .whitespaces)
            if line.hasPrefix("inquiry:") { r.inquiry = String(line.dropFirst("inquiry:".count)).trimmingCharacters(in: .whitespaces) }
            if line.hasPrefix("configuration:") { r.configuration = String(line.dropFirst("configuration:".count)).trimmingCharacters(in: .whitespaces) }
            if line.contains("drive not found in the database") { r.notInList = true }
            if line.contains("unsupported drive firmware") { r.firmwareNotInList = true }
            if line.contains("auto-detected sector order:") { r.detectedOrder = line.components(separatedBy: ":").last?.trimmingCharacters(in: .whitespaces) }
        }
        guard !r.configuration.isEmpty else { return nil }
        let re = try! NSRegularExpression(pattern: #"^(\w+) \(read offset: ([+-]?\d+), C2 shift: (-?\d+), pre-gap start: ([+-]?\d+), read method: (\w+), sector order: (\w+)\)"#)
        let c = r.configuration
        if let m = re.firstMatch(in: c, range: NSRange(c.startIndex..., in: c)) {
            func g(_ i: Int) -> String { Range(m.range(at: i), in: c).map { String(c[$0]) } ?? "" }
            r.settings = DriveSettings(type: g(1), offset: Int(g(2)) ?? 0, c2Shift: Int(g(3)) ?? 0, pregapStart: Int(g(4)) ?? 0, readMethod: g(5), sectorOrder: g(6))
        }
        return r
    }

    /// Problems between what the app asked for and what redumper used. Empty: all good.
    func problems(for mode: DriveMode) -> [String] {
        var out: [String] = []
        guard let s = settings else { return ["redumper's log has no drive settings line"] }
        switch mode.kind {
        case .database:
            if notInList { out.append("redumper didn't find this drive in its list") }
            if firmwareNotInList { out.append("redumper didn't find this firmware in its list") }
        case .knownModel:
            if let e = mode.expected {
                if s.type != e.type { out.append("drive type \(s.type), expected \(e.type)") }
                if s.readMethod != e.readMethod { out.append("read method \(s.readMethod), expected \(e.readMethod)") }
                if s.sectorOrder != e.sectorOrder { out.append("sector order \(s.sectorOrder), expected \(e.sectorOrder)") }
            }
        case .generic:
            break
        }
        if let o = mode.expectedOffset, s.offset != o {
            out.append("read offset \(DriveMode.signed(s.offset)), expected \(DriveMode.signed(o))")
        }
        return out
    }

    /// Short form for the window: "PLEXTOR, offset +98, D8, DATA_SUB".
    var short: String {
        guard let s = settings else { return configuration }
        let mode = s.type == "PLEXTOR" ? "Plextor mode" : s.type.capitalized
        return "\(mode), offset \(DriveMode.signed(s.offset)), \(s.readMethod), \(detectedOrder ?? s.sectorOrder)"
    }
}
