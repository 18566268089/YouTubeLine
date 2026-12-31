import Foundation

struct StreamVariant {
    let label: String
    let height: Int
    let videoUrl: String
    let audioUrl: String
    let isHls: Bool
    let isAudioOnly: Bool
    let mimeType: String
    let userAgent: String
}

struct ResolvedPlayback {
    let videoId: String
    let title: String
    let author: String
    let durationSec: Int
    let isLive: Bool
    let engine: String
    let variants: [StreamVariant]
    let audioStream: StreamVariant?
    let subtitles: [[String: Any]]
}

final class YouTubeApi {
    static let shared = YouTubeApi()
    static let webUA = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_3 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.3 Mobile/15E148 Safari/604.1"
    static let iosUA = "com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)"
    static let vrUA = "com.google.android.apps.youtube.vr.oculus/1.65.10 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip"
    private let innerTubeBase = "https://www.youtube.com/youtubei/v1"
    private let vdLock = NSLock()
    private var cachedVisitorData = ""
    private var visitorFetchedAt = Date.distantPast

    private func ensureVisitorData(forceRefresh: Bool = false) -> String {
        vdLock.lock()
        let cur = cachedVisitorData
        let fresh = !forceRefresh && !cur.isEmpty && Date().timeIntervalSince(visitorFetchedAt) < 1800
        vdLock.unlock()
        if fresh { return cur }

        let payload: [String: Any] = [
            "context": [
                "client": [
                    "clientName": "ANDROID_VR",
                    "clientVersion": "1.65.10",
                    "hl": "zh-CN",
                    "gl": "US"
                ]
            ]
        ]
        if let url = URL(string: "\(innerTubeBase)/visitor_id?prettyPrint=false"),
           let body = try? JSONSerialization.data(withJSONObject: payload),
           let (code, data) = try? ProxyConfig.shared.requestData(url: url, method: "POST", headers: ["Content-Type": "application/json", "User-Agent": Self.vrUA], body: body, timeout: 12),
           (200...299).contains(code),
           let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
           let rc = obj["responseContext"] as? [String: Any],
           let vd = rc["visitorData"] as? String, !vd.isEmpty {
            vdLock.lock()
            cachedVisitorData = vd
            visitorFetchedAt = Date()
            vdLock.unlock()
            return vd
        }
        return cur
    }

    private func isVideoId(_ id: String) -> Bool {
        id.range(of: "^[A-Za-z0-9_-]{11}$", options: .regularExpression) != nil
    }

    private func isChannelId(_ id: String) -> Bool {
        id.range(of: "^UC[A-Za-z0-9_-]{20,30}$", options: .regularExpression) != nil
    }

    private func webContext() -> [String: Any] {
        [
            "client": [
                "clientName": "WEB",
                "clientVersion": "2.20250401.00.00",
                "hl": "zh-CN",
                "gl": "US",
                "utcOffsetMinutes": 480
            ]
        ]
    }

    private func iosContext(vd: String) -> [String: Any] {
        var client: [String: Any] = [
            "clientName": "IOS",
            "clientVersion": "20.10.4",
            "deviceMake": "Apple",
            "deviceModel": "iPhone16,2",
            "osName": "iPhone",
            "osVersion": "18.3.2.22D82",
            "hl": "zh-CN",
            "gl": "US"
        ]
        if !vd.isEmpty { client["visitorData"] = vd }
        return ["client": client]
    }

    private func vrContext(vd: String) -> [String: Any] {
        var client: [String: Any] = [
            "clientName": "ANDROID_VR",
            "clientVersion": "1.65.10",
            "deviceMake": "Oculus",
            "deviceModel": "Quest 3",
            "androidSdkVersion": 32,
            "osName": "Android",
            "osVersion": "12L",
            "hl": "zh-CN",
            "gl": "US"
        ]
        if !vd.isEmpty { client["visitorData"] = vd }
        return ["client": client]
    }

    private func postInnerTube(
        endpoint: String,
        payload: [String: Any],
        ua: String = YouTubeApi.webUA,
        clientNameHeader: String = "1",
        clientVersionHeader: String = "2.20250401.00.00",
        visitorData: String = ""
    ) -> [String: Any] {
        guard let url = URL(string: "\(innerTubeBase)/\(endpoint)?prettyPrint=false"),
              let body = try? JSONSerialization.data(withJSONObject: payload) else {
            return ["error": "invalid_request"]
        }
        var headers = [
            "Content-Type": "application/json",
            "User-Agent": ua,
            "X-YouTube-Client-Name": clientNameHeader,
            "X-YouTube-Client-Version": clientVersionHeader,
            "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8"
        ]
        if clientNameHeader == "1" {
            headers["Origin"] = "https://www.youtube.com"
            headers["Referer"] = "https://www.youtube.com/"
        }
        if !visitorData.isEmpty {
            headers["X-Goog-Visitor-Id"] = visitorData
        }
        do {
            let (code, data) = try ProxyConfig.shared.requestData(url: url, method: "POST", headers: headers, body: body)
            guard (200...299).contains(code) else { return ["error": "HTTP \(code)"] }
            if let obj = try JSONSerialization.jsonObject(with: data) as? [String: Any] { return obj }
            return ["error": "parse_error"]
        } catch {
            return ["error": error.localizedDescription]
        }
    }

    func handleFeed(args: [String: Any]) -> [String: Any] {
        let kind = args["kind"] as? String ?? ""
        switch kind {
        case "home":
            return fetchHome(category: args["category"] as? String ?? "home", continuation: args["continuation"] as? String ?? "")
        case "search":
            return fetchSearch(
                q: args["q"] as? String ?? "",
                upload: args["upload"] as? String ?? "",
                duration: args["duration"] as? String ?? "",
                sort: args["sort"] as? String ?? "relevance",
                continuation: args["continuation"] as? String ?? ""
            )
        case "suggest":
            return fetchSuggest(q: args["q"] as? String ?? "")
        case "channel":
            return fetchChannel(
                channelId: args["channelId"] as? String ?? "",
                handle: args["handle"] as? String ?? "",
                continuation: args["continuation"] as? String ?? ""
            )
        case "detail":
            return fetchDetail(videoId: args["videoId"] as? String ?? "")
        case "comments":
            return fetchComments(continuation: args["continuation"] as? String ?? "")
        case "rss":
            return fetchRss(channelIdsCsv: args["channelIds"] as? String ?? "")
        case "subtitle":
            return fetchSubtitle(baseUrl: args["url"] as? String ?? "", tlang: args["tlang"] as? String ?? "")
        default:
            return ["error": "unsupported_kind"]
        }
    }

    private func fetchHome(category: String, continuation: String) -> [String: Any] {
        var body: [String: Any] = ["context": webContext()]
        if !continuation.isEmpty {
            body["continuation"] = continuation
            if category == "trending" || category == "tech" {
                return postInnerTube(endpoint: "search", payload: body)
            }
            let res = postInnerTube(endpoint: "browse", payload: body)
            if res["error"] != nil && category == "home" {
                return postInnerTube(endpoint: "search", payload: body)
            }
            return res
        }
        switch category {
        case "trending":
            body["query"] = "trending"
            body["params"] = "EgIIAg=="
            return postInnerTube(endpoint: "search", payload: body)
        case "music": body["browseId"] = "UC-9-kyTW8ZkZNDHQJ6FgpwQ"
        case "gaming": body["browseId"] = "UCOpNcN46UbXVtpKMrmU4Abg"
        case "movies": body["browseId"] = "UClgRkhTL3_hImCAmdLfDE4g"
        case "news": body["browseId"] = "UCYfdidRxbB8Qhf0Nx7ioOYw"
        case "tech":
            body["query"] = "technology review 4K"
            body["params"] = "EgIIAw=="
            return postInnerTube(endpoint: "search", payload: body)
        default:
            body["browseId"] = "FEwhat_to_watch"
        }
        let res = postInnerTube(endpoint: "browse", payload: body)
        let hasVideo: Bool = {
            if res["error"] != nil { return false }
            guard let raw = try? JSONSerialization.data(withJSONObject: res),
                  let str = String(data: raw, encoding: .utf8) else { return false }
            return str.contains("videoId")
        }()
        if category == "home" && !hasVideo {
            return postInnerTube(endpoint: "search", payload: [
                "context": webContext(),
                "query": "popular",
                "params": "EgIIAw=="
            ])
        }
        return res
    }

    private func searchFilterParam(upload: String, duration: String, sort: String) -> String {
        if sort == "date" && upload.isEmpty && duration.isEmpty { return "CAI=" }
        if sort == "views" && upload.isEmpty && duration.isEmpty { return "CAM=" }
        if upload == "today" { return "EgIIAg==" }
        if upload == "week" { return "EgIIAw==" }
        if upload == "month" { return "EgIIBA==" }
        if upload == "year" { return "EgIIBQ==" }
        if duration == "short" { return "EgIYAQ==" }
        if duration == "medium" { return "EgIYAw==" }
        if duration == "long" { return "EgIYAg==" }
        return ""
    }

    private func fetchSearch(q: String, upload: String, duration: String, sort: String, continuation: String) -> [String: Any] {
        var body: [String: Any] = ["context": webContext()]
        if !continuation.isEmpty {
            body["continuation"] = continuation
        } else {
            body["query"] = q
            let sp = searchFilterParam(upload: upload, duration: duration, sort: sort)
            if !sp.isEmpty { body["params"] = sp }
        }
        return postInnerTube(endpoint: "search", payload: body)
    }

    private func fetchSuggest(q: String) -> [String: Any] {
        guard !q.isEmpty,
              let enc = q.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed),
              let url = URL(string: "https://suggestqueries.google.com/complete/search?client=firefox&ds=yt&hl=zh-CN&q=\(enc)") else {
            return ["data": []]
        }
        if let (code, data) = try? ProxyConfig.shared.requestData(url: url, headers: ["User-Agent": Self.webUA]),
           (200...299).contains(code),
           let arr = try? JSONSerialization.jsonObject(with: data) {
            return ["data": arr]
        }
        return ["data": []]
    }

    private func fetchChannel(channelId: String, handle: String, continuation: String) -> [String: Any] {
        var body: [String: Any] = ["context": webContext()]
        if !continuation.isEmpty {
            body["continuation"] = continuation
            return postInnerTube(endpoint: "browse", payload: body)
        }
        var targetId = channelId.trimmingCharacters(in: .whitespacesAndNewlines)
        if !isChannelId(targetId) && !handle.isEmpty {
            let clean = handle.hasPrefix("/") ? handle : "/\(handle)"
            let resolved = postInnerTube(endpoint: "navigation/resolve_url", payload: [
                "context": webContext(),
                "url": "https://www.youtube.com\(clean)"
            ])
            if let ep = resolved["endpoint"] as? [String: Any],
               let be = ep["browseEndpoint"] as? [String: Any],
               let bid = be["browseId"] as? String {
                targetId = bid
            }
        }
        guard isChannelId(targetId) else { return ["error": "无效频道标识"] }
        body["browseId"] = targetId
        body["params"] = "EgZ2aWRlb3PyBgQKAjoA"
        return postInnerTube(endpoint: "browse", payload: body)
    }

    private func fetchDetail(videoId: String) -> [String: Any] {
        guard isVideoId(videoId) else { return ["error": "invalid_video_id"] }
        let vd = ensureVisitorData()
        let nextRes = postInnerTube(endpoint: "next", payload: ["context": webContext(), "videoId": videoId])
        let playerRes = postInnerTube(
            endpoint: "player",
            payload: ["context": iosContext(vd: vd), "videoId": videoId, "contentCheckOk": true, "racyCheckOk": true],
            ua: Self.iosUA,
            clientNameHeader: "5",
            clientVersionHeader: "20.10.4",
            visitorData: vd
        )
        return ["next": nextRes, "player": playerRes]
    }

    private func fetchComments(continuation: String) -> [String: Any] {
        guard !continuation.isEmpty else { return ["error": "empty_continuation"] }
        return postInnerTube(endpoint: "next", payload: ["context": webContext(), "continuation": continuation])
    }

    private func fetchRss(channelIdsCsv: String) -> [String: Any] {
        let ids = Array(Set(channelIdsCsv.split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) }.filter { isChannelId($0) })).prefix(20)
        let group = DispatchGroup()
        let lock = NSLock()
        var feeds: [[String: Any]] = []
        for id in ids {
            group.enter()
            DispatchQueue.global(qos: .userInitiated).async {
                defer { group.leave() }
                var xml = ""
                if let url = URL(string: "https://www.youtube.com/feeds/videos.xml?channel_id=\(id)"),
                   let (code, data) = try? ProxyConfig.shared.requestData(url: url, headers: ["User-Agent": Self.webUA], timeout: 12),
                   (200...299).contains(code) {
                    xml = String(data: data, encoding: .utf8) ?? ""
                }
                lock.lock()
                feeds.append(["channelId": id, "xml": xml])
                lock.unlock()
            }
        }
        group.wait()
        return ["feeds": feeds]
    }

    private func fetchSubtitle(baseUrl: String, tlang: String) -> [String: Any] {
        guard let url = URL(string: baseUrl),
              url.scheme == "https",
              let host = url.host?.lowercased(),
              host == "youtube.com" || host.hasSuffix(".youtube.com") else {
            return ["error": "blocked_subtitle_host"]
        }
        var target = baseUrl
        if target.contains("fmt=") {
            target = target.replacingOccurrences(of: "fmt=[^&]+", with: "fmt=json3", options: .regularExpression)
        } else {
            target += "&fmt=json3"
        }
        if !tlang.isEmpty && tlang.range(of: "^[A-Za-z-]{2,12}$", options: .regularExpression) != nil {
            target += "&tlang=\(tlang)"
        }
        guard let finalUrl = URL(string: target) else { return ["error": "invalid_url"] }
        do {
            let (code, data) = try ProxyConfig.shared.requestData(url: finalUrl, headers: ["User-Agent": Self.webUA])
            guard (200...299).contains(code) else { return ["error": "HTTP \(code)"] }
            return ["body": String(data: data, encoding: .utf8) ?? ""]
        } catch {
            return ["error": error.localizedDescription]
        }
    }

    func proxyTest() -> [String: Any] {
        let start = Date()
        guard let url = URL(string: "https://www.youtube.com/generate_204") else { return ["ok": false] }
        do {
            let (code, _) = try ProxyConfig.shared.requestData(url: url, headers: ["User-Agent": Self.webUA], timeout: 10)
            let ms = Int(Date().timeIntervalSince(start) * 1000)
            if (200...399).contains(code) { return ["ok": true, "latencyMs": ms, "status": code] }
            return ["ok": false, "error": "HTTP \(code)", "latencyMs": ms]
        } catch {
            return ["ok": false, "error": error.localizedDescription]
        }
    }

    /// Pure Swift InnerTube stream resolver: prioritizes IOS native HLS manifest for AVPlayer, plus adaptive/progressive MP4 & M4A.
    func resolvePlayback(videoId: String) -> ResolvedPlayback? {
        guard isVideoId(videoId) else { return nil }
        for round in 0...1 {
            let vd = ensureVisitorData(forceRefresh: round > 0)
            let attempts: [(String, String, String, String, [String: Any])] = [
                ("IOS", Self.iosUA, "5", "20.10.4", iosContext(vd: vd)),
                ("ANDROID_VR", Self.vrUA, "28", "1.65.10", vrContext(vd: vd))
            ]

            for (label, ua, clientId, clientVer, ctx) in attempts {
                let res = postInnerTube(
                    endpoint: "player",
                    payload: ["context": ctx, "videoId": videoId, "contentCheckOk": true, "racyCheckOk": true],
                    ua: ua,
                    clientNameHeader: clientId,
                    clientVersionHeader: clientVer,
                    visitorData: vd
                )
                guard let ps = res["playabilityStatus"] as? [String: Any],
                      (ps["status"] as? String) == "OK",
                      let sd = res["streamingData"] as? [String: Any] else { continue }

                let vdObj = res["videoDetails"] as? [String: Any] ?? [:]
                let title = vdObj["title"] as? String ?? ""
                let author = vdObj["author"] as? String ?? ""
                let durationSec = Int(vdObj["lengthSeconds"] as? String ?? "0") ?? 0
                let isLive = vdObj["isLiveContent"] as? Bool ?? false
                let subtitles = extractSubtitles(res)

                var variants: [StreamVariant] = []
                if let hls = sd["hlsManifestUrl"] as? String, hls.hasPrefix("https://") {
                    variants.append(StreamVariant(label: "自动 (HLS)", height: 1080, videoUrl: hls, audioUrl: "", isHls: true, isAudioOnly: false, mimeType: "application/x-mpegURL", userAgent: ua))
                }

                let adaptive = sd["adaptiveFormats"] as? [[String: Any]] ?? []
                var bestAudioUrl = ""
                var bestAudioScore = -1
                var videoByHeight: [Int: (Int, String, String)] = [:]

                for f in adaptive {
                    guard let url = f["url"] as? String, url.hasPrefix("https://"),
                          let mime = f["mimeType"] as? String else { continue }
                    let bitrate = f["bitrate"] as? Int ?? 0
                    if mime.hasPrefix("audio/") {
                        let score = bitrate + (mime.contains("mp4a") ? 600_000 : 0)
                        if score > bestAudioScore {
                            bestAudioScore = score
                            bestAudioUrl = url
                        }
                    } else if mime.hasPrefix("video/") && mime.contains("mp4") {
                        let h = f["height"] as? Int ?? 0
                        if h <= 0 { continue }
                        let score = bitrate + (mime.contains("avc1") ? 5_000_000 : 0)
                        if let prev = videoByHeight[h], prev.0 >= score { continue }
                        videoByHeight[h] = (score, url, "video/mp4")
                    }
                }

                if !bestAudioUrl.isEmpty {
                    for h in videoByHeight.keys.sorted(by: >) {
                        let entry = videoByHeight[h]!
                        variants.append(StreamVariant(label: "\(h)p", height: h, videoUrl: entry.1, audioUrl: bestAudioUrl, isHls: false, isAudioOnly: false, mimeType: entry.2, userAgent: ua))
                    }
                }

                let formats = sd["formats"] as? [[String: Any]] ?? []
                for f in formats {
                    guard let url = f["url"] as? String, url.hasPrefix("https://") else { continue }
                    let h = f["height"] as? Int ?? 360
                    if !variants.contains(where: { !$0.isHls && $0.height == h }) {
                        variants.append(StreamVariant(label: "\(h)p", height: h, videoUrl: url, audioUrl: "", isHls: false, isAudioOnly: false, mimeType: "video/mp4", userAgent: ua))
                    }
                }

                let audioVariant = bestAudioUrl.isEmpty ? nil : StreamVariant(label: "纯音频", height: 0, videoUrl: "", audioUrl: bestAudioUrl, isHls: false, isAudioOnly: true, mimeType: "audio/mp4", userAgent: ua)

                if !variants.isEmpty || audioVariant != nil {
                    return ResolvedPlayback(
                        videoId: videoId,
                        title: title,
                        author: author,
                        durationSec: durationSec,
                        isLive: isLive,
                        engine: "InnerTube \(label)",
                        variants: variants,
                        audioStream: audioVariant,
                        subtitles: subtitles
                    )
                }
            }
        }
        return nil
    }

    private func extractSubtitles(_ res: [String: Any]) -> [[String: Any]] {
        guard let captions = res["captions"] as? [String: Any],
              let list = captions["playerCaptionsTracklistRenderer"] as? [String: Any],
              let tracks = list["captionTracks"] as? [[String: Any]] else { return [] }
        var out: [[String: Any]] = []
        for t in tracks {
            guard let baseUrl = t["baseUrl"] as? String, baseUrl.hasPrefix("https://") else { continue }
            var name = t["languageCode"] as? String ?? ""
            if let nameObj = t["name"] as? [String: Any] {
                if let s = nameObj["simpleText"] as? String, !s.isEmpty { name = s }
                else if let runs = nameObj["runs"] as? [[String: Any]], let s = runs.first?["text"] as? String { name = s }
            }
            out.append([
                "lang": t["languageCode"] as? String ?? "",
                "name": name,
                "baseUrl": baseUrl,
                "isAuto": (t["kind"] as? String) == "asr",
                "isTranslatable": (t["isTranslatable"] as? Bool) ?? false
            ])
        }
        return out
    }
}
