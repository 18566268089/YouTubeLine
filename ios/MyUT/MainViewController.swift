import UIKit
import WebKit

final class MainViewController: UIViewController, WKScriptMessageHandler, WKNavigationDelegate {
    private var webView: WKWebView!
    private var playback: PlaybackController!
    private let store = StateStore()
    private let downloads = DownloadManager()
    private let netQueue = DispatchQueue(label: "app.myut.net", attributes: .concurrent)
    private var fullscreenMode = false

    override var preferredStatusBarStyle: UIStatusBarStyle { .lightContent }
    override var prefersStatusBarHidden: Bool { fullscreenMode }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = UIColor(red: 15/255, green: 16/255, blue: 20/255, alpha: 1)

        playback = PlaybackController(hostView: view) { [weak self] event, data in
            self?.emitEvent(event, data: data)
        }
        playback.onFullscreenChanged = { [weak self] enabled in
            guard let self = self else { return }
            self.fullscreenMode = enabled
            self.setNeedsStatusBarAppearanceUpdate()
            if #available(iOS 16.0, *), let scene = self.view.window?.windowScene {
                let prefs = UIWindowScene.GeometryPreferences.iOS(
                    interfaceOrientations: enabled ? .landscapeRight : .portrait
                )
                scene.requestGeometryUpdate(prefs) { _ in }
            }
        }

        let cfg = WKWebViewConfiguration()
        cfg.allowsInlineMediaPlayback = true
        cfg.mediaTypesRequiringUserActionForPlayback = []
        cfg.allowsPictureInPictureMediaPlayback = true
        cfg.userContentController.add(self, name: "myut")

        webView = WKWebView(frame: view.bounds, configuration: cfg)
        webView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        webView.isOpaque = false
        webView.backgroundColor = .clear
        webView.scrollView.backgroundColor = .clear
        webView.navigationDelegate = self
        view.addSubview(webView)

        if let url = Bundle.main.url(forResource: "index", withExtension: "html"),
           let html = try? String(contentsOf: url, encoding: .utf8) {
            webView.loadHTMLString(html, baseURL: URL(string: "https://myut.invalid/"))
        }

        NotificationCenter.default.addObserver(self, selector: #selector(didEnterBg), name: UIApplication.didEnterBackgroundNotification, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(willEnterFg), name: UIApplication.willEnterForegroundNotification, object: nil)
    }

    @objc private func didEnterBg() { playback.onEnterBackground() }
    @objc private func willEnterFg() { playback.onEnterForeground() }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.name == "myut",
              let raw = message.body as? String,
              let data = raw.data(using: .utf8),
              let req = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let id = req["id"] as? Int,
              let op = req["op"] as? String else { return }
        let args = req["args"] as? [String: Any] ?? [:]

        netQueue.async { [weak self] in
            guard let self = self else { return }
            let result = self.dispatch(op: op, args: args)
            self.sendReply(id: id, result: result)
        }
    }

    private func dispatch(op: String, args: [String: Any]) -> [String: Any] {
        switch op {
        case "feed":
            return YouTubeApi.shared.handleFeed(args: args)
        case "playback":
            return playback.handleCommand(args: args)
        case "download":
            return downloads.handle(args: args)
        case "read":
            return store.read()
        case "save":
            return store.save(expectedRev: args["revision"] as? String ?? "0", body: args["body"] as? String ?? "{}")
        case "setProxy":
            ProxyConfig.shared.update(
                mode: args["mode"] as? String ?? "system",
                type: args["type"] as? String ?? "http",
                host: args["host"] as? String ?? "127.0.0.1",
                port: args["port"] as? Int ?? 7890
            )
            netQueue.async { YouTubeApi.shared.warmup() }
            return ["ok": true]
        case "proxyTest":
            return YouTubeApi.shared.proxyTest()
        case "update":
            return AppUpdater.shared.handle(args: args)
        case "clearCovers":
            DispatchQueue.main.async {
                WKWebsiteDataStore.default().removeData(ofTypes: [WKWebsiteDataTypeDiskCache, WKWebsiteDataTypeMemoryCache], modifiedSince: .distantPast) {}
            }
            return ["ok": true]
        case "copyText":
            if let text = args["text"] as? String {
                DispatchQueue.main.async { UIPasteboard.general.string = text }
            }
            return ["ok": true]
        case "openExternal":
            if let urlStr = args["url"] as? String, urlStr.hasPrefix("https://"), let u = URL(string: urlStr) {
                DispatchQueue.main.async { UIApplication.shared.open(u) }
            }
            return ["ok": true]
        case "minimizeApp":
            return ["ok": true]
        default:
            return ["error": "unknown_op"]
        }
    }

    private func sanitizeForJS(_ json: String) -> String {
        json.replacingOccurrences(of: "\u{2028}", with: "\\u2028")
            .replacingOccurrences(of: "\u{2029}", with: "\\u2029")
    }

    private func sendReply(id: Int, result: [String: Any]) {
        let payload: [String: Any] = ["id": id, "result": result]
        guard let data = try? JSONSerialization.data(withJSONObject: payload),
              let raw = String(data: data, encoding: .utf8) else { return }
        let json = sanitizeForJS(raw)
        DispatchQueue.main.async {
            self.webView.evaluateJavaScript("window.__myutReply && window.__myutReply(\(json))", completionHandler: nil)
        }
    }

    private func emitEvent(_ event: String, data: [String: Any]) {
        guard let d = try? JSONSerialization.data(withJSONObject: data),
              let raw = String(data: d, encoding: .utf8) else { return }
        let json = sanitizeForJS(raw)
        DispatchQueue.main.async {
            self.webView.evaluateJavaScript("window.__myutEvent && window.__myutEvent('\(event)', \(json))", completionHandler: nil)
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = navigationAction.request.url else { decisionHandler(.allow); return }
        let host = url.host?.lowercased() ?? ""
        if host == "myut.invalid" || host.hasSuffix("youtube-nocookie.com") || url.scheme == "about" {
            decisionHandler(.allow)
            return
        }
        if navigationAction.navigationType == .linkActivated {
            UIApplication.shared.open(url)
            decisionHandler(.cancel)
            return
        }
        decisionHandler(.allow)
    }

    deinit {
        NotificationCenter.default.removeObserver(self)
    }
}
