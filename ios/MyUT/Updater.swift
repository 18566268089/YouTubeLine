import Foundation

final class AppUpdater {
    static let shared = AppUpdater()
    static let repo = "18566268089/YouTubeLine"
    private let userAgent = "MyUT-Updater/0.2.7"

    private var currentVersion: String {
        (Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String) ?? "0.2.0"
    }

    private func isNewer(_ latest: String, than current: String) -> Bool {
        func parts(_ s: String) -> [Int] {
            let trimmed = s.trimmingCharacters(in: .whitespacesAndNewlines)
                .replacingOccurrences(of: "^[vV]", with: "", options: .regularExpression)
                .split(separator: "-").first.map(String.init) ?? "0"
            return trimmed.split(separator: ".").map { Int($0) ?? 0 }
        }
        let a = parts(latest)
        let b = parts(current)
        for i in 0..<max(a.count, b.count) {
            let av = i < a.count ? a[i] : 0
            let bv = i < b.count ? b[i] : 0
            if av != bv { return av > bv }
        }
        return false
    }

    private func applyProxy(_ url: String, proxy: String) -> String {
        let p = proxy.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !p.isEmpty, p.lowercased().hasPrefix("https://") else { return url }
        return p.hasSuffix("/") ? (p + url) : (p + "/" + url)
    }

    private func getText(_ urlStr: String, timeout: TimeInterval = 15) throws -> String {
        guard let url = URL(string: urlStr) else {
            throw NSError(domain: "MyUT.Updater", code: -1, userInfo: [NSLocalizedDescriptionKey: "无效地址"])
        }
        let headers = [
            "User-Agent": userAgent,
            "Accept": "application/vnd.github+json, application/json;q=0.9, text/plain;q=0.5"
        ]
        let (code, data) = try ProxyConfig.shared.requestData(url: url, headers: headers, timeout: timeout)
        guard code == 200 else {
            throw NSError(domain: "MyUT.Updater", code: code, userInfo: [NSLocalizedDescriptionKey: "HTTP \(code)"])
        }
        return String(data: data, encoding: .utf8) ?? ""
    }

    private func parseLatestJson(_ raw: String) -> [String: Any]? {
        guard let data = raw.data(using: .utf8),
              let meta = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return nil }
        let latest = (meta["version"] as? String ?? "")
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .replacingOccurrences(of: "^[vV]", with: "", options: .regularExpression)
        guard !latest.isEmpty else { return nil }
        let iosObj = meta["ios"] as? [String: Any]
        return [
            "ok": true,
            "current": currentVersion,
            "latest": latest,
            "hasUpdate": isNewer(latest, than: currentVersion),
            "prerelease": meta["prerelease"] as? Bool ?? false,
            "name": meta["name"] as? String ?? "v\(latest)",
            "notes": meta["notes"] as? String ?? "",
            "htmlUrl": meta["htmlUrl"] as? String ?? "https://github.com/\(Self.repo)/releases/latest",
            "publishedAt": meta["publishedAt"] as? String ?? "",
            "assetName": iosObj?["name"] as? String ?? "",
            "assetUrl": iosObj?["url"] as? String ?? "",
            "assetSize": iosObj?["size"] as? Int ?? 0,
            "sha256": iosObj?["sha256"] as? String ?? ""
        ]
    }

    private func check(prerelease: Bool, proxy: String) -> [String: Any] {
        let latestJsonUrl = applyProxy("https://github.com/\(Self.repo)/releases/latest/download/latest.json", proxy: proxy)
        if !prerelease, let raw = try? getText(latestJsonUrl), let parsed = parseLatestJson(raw) {
            return parsed
        }
        do {
            let apiUrl = prerelease
                ? "https://api.github.com/repos/\(Self.repo)/releases?per_page=8"
                : "https://api.github.com/repos/\(Self.repo)/releases/latest"
            let text = try getText(apiUrl, timeout: 12)
            let data = Data(text.utf8)
            var release: [String: Any]?
            if prerelease {
                if let arr = try JSONSerialization.jsonObject(with: data) as? [[String: Any]] {
                    release = arr.first { !($0["draft"] as? Bool ?? false) }
                }
            } else {
                release = try JSONSerialization.jsonObject(with: data) as? [String: Any]
            }
            guard let rel = release else { return ["ok": false, "error": "暂无可用发布版本"] }
            let tag = (rel["tag_name"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            let latest = tag.replacingOccurrences(of: "^[vV]", with: "", options: .regularExpression)
            guard !latest.isEmpty else { return ["ok": false, "error": "未识别到版本号"] }

            var ipaName = ""
            var ipaUrl = ""
            var ipaSize = 0
            for asset in (rel["assets"] as? [[String: Any]] ?? []) {
                let name = asset["name"] as? String ?? ""
                if name.lowercased().hasSuffix(".ipa") {
                    ipaName = name
                    ipaUrl = asset["browser_download_url"] as? String ?? ""
                    ipaSize = asset["size"] as? Int ?? 0
                    break
                }
            }
            return [
                "ok": true,
                "current": currentVersion,
                "latest": latest,
                "hasUpdate": isNewer(latest, than: currentVersion),
                "prerelease": rel["prerelease"] as? Bool ?? false,
                "name": rel["name"] as? String ?? tag,
                "notes": rel["body"] as? String ?? "",
                "htmlUrl": rel["html_url"] as? String ?? "https://github.com/\(Self.repo)/releases/latest",
                "publishedAt": rel["published_at"] as? String ?? "",
                "assetName": ipaName,
                "assetUrl": ipaUrl,
                "assetSize": ipaSize,
                "sha256": ""
            ]
        } catch {
            if prerelease, let raw = try? getText(latestJsonUrl), let parsed = parseLatestJson(raw) {
                return parsed
            }
            return ["ok": false, "error": "检查更新失败：\(error.localizedDescription)"]
        }
    }

    func handle(args: [String: Any]) -> [String: Any] {
        let op = args["op"] as? String ?? "status"
        switch op {
        case "check":
            return check(
                prerelease: args["prerelease"] as? Bool ?? false,
                proxy: args["proxy"] as? String ?? ""
            )
        case "status":
            return ["ok": true, "state": "idle"]
        default:
            return ["ok": false, "error": "iOS 请前往发布页下载新版 IPA 安装"]
        }
    }
}
