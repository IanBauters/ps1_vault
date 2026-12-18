// The link with your vault: pairing with a code, the key in the Keychain, uploads and downloads.
import Foundation
import Security

enum Keychain {
    private static let service = "be.ianbauters.ps1disctool"

    static func get(_ account: String) -> String? {
        let q: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service,
                                kSecAttrAccount as String: account, kSecReturnData as String: true, kSecMatchLimit as String: kSecMatchLimitOne]
        var out: CFTypeRef?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let d = out as? Data else { return nil }
        return String(data: d, encoding: .utf8)
    }

    static func set(_ account: String, _ value: String?) {
        let base: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: account]
        SecItemDelete(base as CFDictionary)
        guard let value else { return }
        var add = base
        add[kSecValueData as String] = Data(value.utf8)
        add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlock
        SecItemAdd(add as CFDictionary, nil)
    }
}

struct VaultError: LocalizedError {
    let message: String
    var status = 0
    var errorDescription: String? { message }
}

/// One edition from the vault's collection list.
struct VaultEdition: Decodable, Identifiable, Hashable {
    let id: Int
    let game_id: Int
    let title: String
    let label: String?
    let region: String?
    let serial: String?
    let owned: Bool
    let discs: Int?
    let verified: Bool?
}

final class Vault {
    var base: URL?
    var key: String?

    init() {
        if let s = UserDefaults.standard.string(forKey: "vaultURL") { base = URL(string: s) }
        key = Keychain.get("vault-key")
    }

    var isLinked: Bool { base != nil && key != nil }

    func setAddress(_ text: String) throws {
        var t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if !t.hasPrefix("http://") && !t.hasPrefix("https://") { t = "http://" + t }
        while t.hasSuffix("/") { t.removeLast() }
        guard let u = URL(string: t), u.host != nil else { throw VaultError(message: "That doesn't look like an address, e.g. 10.0.0.105:8095") }
        base = u
        UserDefaults.standard.set(t, forKey: "vaultURL")
    }

    func forget() {
        key = nil
        Keychain.set("vault-key", nil)
    }

    private func url(_ path: String) throws -> URL {
        guard let base, let u = URL(string: base.absoluteString + path) else { throw VaultError(message: "Set the vault's address first") }
        return u
    }

    private func request(_ method: String, _ path: String, json: Any? = nil, auth: Bool = true) throws -> URLRequest {
        var r = URLRequest(url: try url(path), timeoutInterval: 30)
        r.httpMethod = method
        if auth, let key { r.setValue("Bearer \(key)", forHTTPHeaderField: "Authorization") }
        if let json {
            r.setValue("application/json", forHTTPHeaderField: "Content-Type")
            r.httpBody = try JSONSerialization.data(withJSONObject: json)
        }
        return r
    }

    private func send(_ r: URLRequest) async throws -> [String: Any] {
        let (data, resp): (Data, URLResponse)
        do { (data, resp) = try await URLSession.shared.data(for: r) }
        catch { throw VaultError(message: "Can't reach the vault. Is this Mac on the same network?") }
        let code = (resp as? HTTPURLResponse)?.statusCode ?? 0
        let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:]
        if code == 401 { throw VaultError(message: obj["code"] as? String == "revoked" ? "This Mac was removed from the vault. Add it again." : "The vault doesn't know this Mac yet.", status: 401) }
        if code >= 400 { throw VaultError(message: obj["error"] as? String ?? "The vault answered \(code)", status: code) }
        return obj
    }

    // MARK: pairing

    func pairStart(name: String) async throws -> (id: String, secret: String, code: String) {
        let o = try await send(try request("POST", "/api/pair/start", json: ["name": name, "kind": "mac"], auth: false))
        guard let id = o["id"] as? String, let secret = o["secret"] as? String, let code = o["code"] as? String else { throw VaultError(message: "Unexpected answer from the vault") }
        return (id, secret, code)
    }

    /// nil while waiting; the key once you've typed the code in the vault.
    func pairPoll(id: String, secret: String) async throws -> String? {
        let s = secret.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? secret
        let o = try await send(try request("GET", "/api/pair/\(id)?secret=\(s)", auth: false))
        switch o["status"] as? String {
        case "done":
            guard let k = o["key"] as? String else { return nil }
            key = k
            Keychain.set("vault-key", k)
            return k
        case "expired": throw VaultError(message: "The code expired", status: 410)
        default: return nil
        }
    }

    func hello() async throws -> String {
        let o = try await send(try request("GET", "/api/app/hello"))
        return o["name"] as? String ?? "this Mac"
    }

    // MARK: names, collection

    /// The game's title for a serial, from your vault or PlayStation DataCenter's list.
    func title(forSerial serial: String) async -> String? {
        guard let s = serial.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed),
              let o = try? await send(try request("GET", "/api/ripper/serial/\(s)")) else { return nil }
        return o["title"] as? String
    }

    func collection() async throws -> [VaultEdition] {
        var r = try request("GET", "/api/collection")
        r.timeoutInterval = 60
        let (data, resp) = try await URLSession.shared.data(for: r)
        if (resp as? HTTPURLResponse)?.statusCode == 401 { throw VaultError(message: "The vault doesn't know this Mac yet.", status: 401) }
        struct List: Decodable { let editions: [VaultEdition] }
        return try JSONDecoder().decode(List.self, from: data).editions
    }

    // MARK: transfers

    /// Uploads files as one set (one edition). Returns the vault's import job.
    func upload(files: [URL], name: String, progress: @escaping (Double) -> Void) async throws -> Int {
        let boundary = "disctool-\(UUID().uuidString)"
        let body = FileManager.default.temporaryDirectory.appendingPathComponent("upload-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: body) }
        // build the multipart body on disk: a .bin is hundreds of MB
        FileManager.default.createFile(atPath: body.path, contents: nil)
        let out = try FileHandle(forWritingTo: body)
        func write(_ s: String) { out.write(Data(s.utf8)) }
        write("--\(boundary)\r\nContent-Disposition: form-data; name=\"name\"\r\n\r\n\(name)\r\n")
        for f in files {
            write("--\(boundary)\r\nContent-Disposition: form-data; name=\"files\"; filename=\"\(f.lastPathComponent.replacingOccurrences(of: "\"", with: "'"))\"\r\nContent-Type: application/octet-stream\r\n\r\n")
            let input = try FileHandle(forReadingFrom: f)
            while let chunk = try input.read(upToCount: 8 << 20), !chunk.isEmpty { out.write(chunk) }
            try input.close()
            write("\r\n")
        }
        write("--\(boundary)--\r\n")
        try out.close()

        var r = try request("POST", "/api/upload")
        r.setValue("multipart/form-data; boundary=\(boundary)", forHTTPHeaderField: "Content-Type")
        r.timeoutInterval = 3600
        let delegate = Progress(progress)
        let (data, resp): (Data, URLResponse)
        do { (data, resp) = try await URLSession.shared.upload(for: r, fromFile: body, delegate: delegate) }
        catch { throw VaultError(message: "The upload stopped: \(error.localizedDescription)") }
        let code = (resp as? HTTPURLResponse)?.statusCode ?? 0
        let o = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:]
        if code >= 400 { throw VaultError(message: o["error"] as? String ?? "The vault answered \(code)", status: code) }
        guard let job = (o["jobs"] as? [Any])?.first as? Int else { throw VaultError(message: "The vault didn't start an import") }
        return job
    }

    /// Waits for an import to finish and returns its report.
    func waitForJob(_ id: Int, step: @escaping (String) -> Void) async throws -> [String: Any] {
        for _ in 0..<1800 {
            let o = try await send(try request("GET", "/api/jobs/\(id)"))
            switch o["status"] as? String {
            case "done": return o["result"] as? [String: Any] ?? [:]
            case "failed", "error": throw VaultError(message: (o["message"] as? String).flatMap { $0.isEmpty ? nil : "The vault couldn't import it: \($0)" } ?? "The import failed")
            default:
                if let m = o["message"] as? String, !m.isEmpty { step(m) }
                try await Task.sleep(nanoseconds: 2_000_000_000)
            }
        }
        throw VaultError(message: "The import is taking very long; check the vault's Import page")
    }

    /// Fetches an edition's BIN/CUE (a zip) for burning.
    func downloadBinCue(editionId: Int, progress: @escaping (Double) -> Void) async throws -> URL {
        var r = try request("GET", "/download/edition/\(editionId)/bincue")
        r.timeoutInterval = 3600
        let (file, resp) = try await URLSession.shared.download(for: r, delegate: Progress(progress))
        let code = (resp as? HTTPURLResponse)?.statusCode ?? 0
        if code >= 400 { throw VaultError(message: "The vault answered \(code)", status: code) }
        let zip = FileManager.default.temporaryDirectory.appendingPathComponent("burn-\(editionId)-\(UUID().uuidString).zip")
        try FileManager.default.moveItem(at: file, to: zip)
        return zip
    }

    func gameURL(gameId: Int) -> URL? {
        guard let base else { return nil }
        return URL(string: base.absoluteString + "/#game/\(gameId)")
    }
}

/// Reports upload and download progress.
final class Progress: NSObject, URLSessionTaskDelegate, URLSessionDownloadDelegate {
    private let report: (Double) -> Void
    init(_ report: @escaping (Double) -> Void) { self.report = report }

    func urlSession(_ session: URLSession, task: URLSessionTask, didSendBodyData bytesSent: Int64, totalBytesSent: Int64, totalBytesExpectedToSend: Int64) {
        guard totalBytesExpectedToSend > 0 else { return }
        let p = Double(totalBytesSent) / Double(totalBytesExpectedToSend)
        DispatchQueue.main.async { self.report(p) }
    }

    func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didWriteData bytesWritten: Int64, totalBytesWritten: Int64, totalBytesExpectedToWrite: Int64) {
        guard totalBytesExpectedToWrite > 0 else { return }
        let p = Double(totalBytesWritten) / Double(totalBytesExpectedToWrite)
        DispatchQueue.main.async { self.report(p) }
    }

    func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didFinishDownloadingTo location: URL) {}
}
