// Runs the bundled tools (redumper for ripping, cdrdao for burning) and finds the drive.
import Foundation

/// A command-line tool inside the app, run with its output streamed line by line.
final class ToolRun {
    private let process = Process()
    private var buffer = Data()
    private let onLine: (String) -> Void

    init(tool: URL, arguments: [String], workingDirectory: URL? = nil, onLine: @escaping (String) -> Void) {
        self.onLine = onLine
        process.executableURL = tool
        process.arguments = arguments
        if let wd = workingDirectory { process.currentDirectoryURL = wd }
        // redumper finds its own libraries next to it
        var env = ProcessInfo.processInfo.environment
        env["DYLD_LIBRARY_PATH"] = tool.deletingLastPathComponent().appendingPathComponent("../lib").standardized.path
        process.environment = env
    }

    var isRunning: Bool { process.isRunning }

    /// Starts the tool; `done` gets the exit code on the main queue.
    func start(done: @escaping (Int32) -> Void) throws {
        let pipe = Pipe()
        process.standardOutput = pipe
        process.standardError = pipe
        pipe.fileHandleForReading.readabilityHandler = { [weak self] h in
            let chunk = h.availableData
            guard let self, !chunk.isEmpty else { return }
            self.feed(chunk)
        }
        process.terminationHandler = { [weak self] p in
            pipe.fileHandleForReading.readabilityHandler = nil
            if let rest = try? pipe.fileHandleForReading.readToEnd(), let self { self.feed(rest) }
            self?.flush()
            DispatchQueue.main.async { done(p.terminationStatus) }
        }
        try process.run()
    }

    func stop() {
        if process.isRunning { process.interrupt() }
    }

    private func feed(_ d: Data) {
        buffer.append(d)
        // progress lines end in \r, log lines in \n: both count as a line here
        while let i = buffer.firstIndex(where: { $0 == 10 || $0 == 13 }) {
            let lineData = buffer[buffer.startIndex..<i]
            buffer.removeSubrange(buffer.startIndex...i)
            let line = String(decoding: lineData, as: UTF8.self)
            if !line.trimmingCharacters(in: .whitespaces).isEmpty {
                DispatchQueue.main.async { self.onLine(line) }
            }
        }
    }

    private func flush() {
        guard !buffer.isEmpty else { return }
        let line = String(decoding: buffer, as: UTF8.self)
        buffer.removeAll()
        DispatchQueue.main.async { self.onLine(line) }
    }
}

enum Tools {
    /// The tools ship inside the app: Contents/Resources/tools/<name>/bin/<name>
    static func url(_ name: String) -> URL? {
        guard let res = Bundle.main.resourceURL else { return nil }
        let u = res.appendingPathComponent("tools/\(name)/bin/\(name)")
        return FileManager.default.isExecutableFile(atPath: u.path) ? u : nil
    }

    /// Runs a short command and returns what it printed.
    @discardableResult
    static func capture(_ path: String, _ args: [String]) -> String {
        let p = Process()
        p.executableURL = URL(fileURLWithPath: path)
        p.arguments = args
        if path.contains("/tools/") {
            // a bundled tool finds its own libraries next to it
            var env = ProcessInfo.processInfo.environment
            env["DYLD_LIBRARY_PATH"] = URL(fileURLWithPath: path).deletingLastPathComponent().appendingPathComponent("../lib").standardized.path
            p.environment = env
        }
        let pipe = Pipe()
        p.standardOutput = pipe
        p.standardError = pipe
        do { try p.run() } catch { return "" }
        let data = pipe.fileHandleForReading.readDataToEndOfFile()
        p.waitUntilExit()
        return String(decoding: data, as: UTF8.self)
    }
}

/// The optical drive and the disc in it, as macOS sees them.
struct DriveInfo: Equatable {
    var vendor = ""
    var product = ""
    var revision = ""
    var discType = ""     // e.g. "CD-ROM", "CD-R", or empty without a disc
    var blank = false
    var bsdName: String?  // e.g. "disk4", only with a disc in

    var name: String { [vendor, product].filter { !$0.isEmpty }.joined(separator: " ") }

    /// From `drutil status`, which works without admin rights. It prints the drive on one line
    /// and then "Type: CD-ROM   Name: /dev/disk4" and similar pairs, two per line.
    static func current() -> DriveInfo? {
        let out = Tools.capture("/usr/bin/drutil", ["status"])
        guard out.contains("Vendor") else { return nil }
        var d = DriveInfo()
        let lines = out.split(separator: "\n").map { String($0) }
        if let i = lines.firstIndex(where: { $0.contains("Vendor") }), i + 1 < lines.count {
            let cols = lines[i + 1].split(separator: " ", omittingEmptySubsequences: true).map(String.init)
            if cols.count >= 2 {
                d.vendor = cols[0]
                d.revision = cols.last ?? ""
                d.product = cols.dropFirst().dropLast().joined(separator: " ")
            }
        }
        d.discType = match(out, #"Type:\s*([A-Za-z0-9+-]+(?: [A-Za-z0-9+-]+)?)"#) ?? ""
        d.bsdName = match(out, #"Name:\s*/dev/(disk\d+)"#)
        let used = match(out, #"Space Used:\s*(\S+)"#) ?? ""
        d.blank = d.discType.contains("-R") && (used == "00:00:00" || out.lowercased().contains("blank"))
        if out.contains("No Media Inserted") { d.discType = ""; d.bsdName = nil; d.blank = false }
        return d
    }

    private static func match(_ text: String, _ pattern: String) -> String? {
        guard let re = try? NSRegularExpression(pattern: pattern),
              let m = re.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)),
              m.numberOfRanges > 1, let r = Range(m.range(at: 1), in: text) else { return nil }
        return String(text[r]).trimmingCharacters(in: .whitespaces)
    }
}
