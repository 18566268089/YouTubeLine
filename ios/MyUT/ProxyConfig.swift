import Foundation

struct ProxySpec {
    var mode: String = "system" // "system" | "manual" | "direct"
    var type: String = "http"   // "http" | "socks5"
    var host: String = "127.0.0.1"
    var port: Int = 7890
}

final class ProxyConfig {
    static let shared = ProxyConfig()
    private let lock = NSLock()
    private var current = ProxySpec()
    private var cachedSession: URLSession

    private init() {
        cachedSession = ProxyConfig.buildSession(for: ProxySpec())
    }

    func update(mode: String, type: String, host: String, port: Int) {
        let spec = ProxySpec(
            mode: ["system", "manual", "direct"].contains(mode) ? mode : "system",
            type: type == "socks5" ? "socks5" : "http",
            host: host.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? "127.0.0.1" : host.trimmingCharacters(in: .whitespacesAndNewlines),
            port: min(max(port, 1), 65535)
        )
        lock.lock()
        current = spec
        cachedSession.invalidateAndCancel()
        cachedSession = ProxyConfig.buildSession(for: spec)
        lock.unlock()
    }

    var session: URLSession {
        lock.lock()
        defer { lock.unlock() }
        return cachedSession
    }

    private static func buildSession(for spec: ProxySpec) -> URLSession {
        let cfg = URLSessionConfiguration.ephemeral
        cfg.timeoutIntervalForRequest = 20
        cfg.timeoutIntervalForResource = 60
        cfg.requestCachePolicy = .reloadIgnoringLocalCacheData

        if spec.mode == "direct" {
            cfg.connectionProxyDictionary = [:]
        } else if spec.mode == "manual" {
            if spec.type == "socks5" {
                cfg.connectionProxyDictionary = [
                    "SOCKSEnable": 1,
                    "SOCKSProxy": spec.host,
                    "SOCKSPort": spec.port
                ]
            } else {
                cfg.connectionProxyDictionary = [
                    "HTTPEnable": 1,
                    "HTTPProxy": spec.host,
                    "HTTPPort": spec.port,
                    "HTTPSEnable": 1,
                    "HTTPSProxy": spec.host,
                    "HTTPSPort": spec.port
                ]
            }
        }
        return URLSession(configuration: cfg)
    }

    func requestData(
        url: URL,
        method: String = "GET",
        headers: [String: String] = [:],
        body: Data? = nil,
        timeout: TimeInterval = 20
    ) throws -> (Int, Data) {
        var req = URLRequest(url: url, timeoutInterval: timeout)
        req.httpMethod = method
        req.httpBody = body
        for (k, v) in headers { req.setValue(v, forHTTPHeaderField: k) }

        let sem = DispatchSemaphore(value: 0)
        var statusCode = 0
        var outData = Data()
        var outErr: Error?

        let task = session.dataTask(with: req) { data, resp, err in
            if let http = resp as? HTTPURLResponse { statusCode = http.statusCode }
            if let d = data { outData = d }
            outErr = err
            sem.signal()
        }
        task.resume()
        if sem.wait(timeout: .now() + timeout + 2) == .timedOut {
            task.cancel()
            throw NSError(domain: "MyUT.Proxy", code: -1001, userInfo: [NSLocalizedDescriptionKey: "请求超时"])
        }
        if let err = outErr { throw err }
        return (statusCode, outData)
    }
}
