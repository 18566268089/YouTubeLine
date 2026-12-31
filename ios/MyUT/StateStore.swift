import Foundation
import CryptoKit

final class StateStore {
    private let fileURL: URL
    private let queue = DispatchQueue(label: "app.myut.statestore")

    init() {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first!
        let dir = base.appendingPathComponent("MyUT", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        fileURL = dir.appendingPathComponent("state.json")
    }

    private func revisionOf(_ data: Data) -> String {
        guard !data.isEmpty else { return "0" }
        let digest = SHA256.hash(data: data)
        return digest.prefix(8).map { String(format: "%02x", $0) }.joined()
    }

    func read() -> [String: Any] {
        queue.sync {
            let data = (try? Data(contentsOf: fileURL)) ?? Data()
            let rev = revisionOf(data)
            let obj = (try? JSONSerialization.jsonObject(with: data) as? [String: Any]) ?? [:]
            return ["revision": rev, "data": obj]
        }
    }

    func save(expectedRev: String, body: String) -> [String: Any] {
        queue.sync {
            let current = (try? Data(contentsOf: fileURL)) ?? Data()
            let curRev = revisionOf(current)
            if !expectedRev.isEmpty && expectedRev != "0" && curRev != "0" && expectedRev != curRev {
                let obj = (try? JSONSerialization.jsonObject(with: current) as? [String: Any]) ?? [:]
                return ["conflict": true, "revision": curRev, "data": obj]
            }
            let bytes = Data(body.utf8)
            try? bytes.write(to: fileURL, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
            return ["revision": revisionOf(bytes)]
        }
    }
}
