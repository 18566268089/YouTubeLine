import Foundation
import AVFoundation

final class DownloadTaskItem {
    let id: String
    let videoId: String
    let title: String
    let author: String
    let thumb: String
    let quality: String
    let mode: String // "video" | "audio"
    var progress: Double = 0
    var message: String = "等待中"
    var error: String = ""

    init(id: String, videoId: String, title: String, author: String, thumb: String, quality: String, mode: String) {
        self.id = id
        self.videoId = videoId
        self.title = title
        self.author = author
        self.thumb = thumb
        self.quality = quality
        self.mode = mode
    }

    func toDict() -> [String: Any] {
        [
            "id": id,
            "videoId": videoId,
            "title": title,
            "mode": mode,
            "progress": progress,
            "message": message,
            "error": error
        ]
    }
}

/// Pure Swift iOS offline downloader:
/// - Pure Audio (M4A): direct download to Documents/Downloads/
/// - Video (MP4): direct progressive MP4 OR native passthrough muxing via AVMutableComposition + AVAssetExportSession
final class DownloadManager {
    private let dir: URL
    private let indexUrl: URL
    private let worker = DispatchQueue(label: "app.myut.downloads", qos: .utility)
    private let lock = NSLock()
    private var waiting: [DownloadTaskItem] = []
    private var failed: [DownloadTaskItem] = []
    private var active: DownloadTaskItem?
    private var cancelled = false

    init() {
        let docs = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first!
        dir = docs.appendingPathComponent("Downloads", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        indexUrl = docs.appendingPathComponent("downloads-index.json")
    }

    private func readIndex() -> [String: [String: Any]] {
        guard let data = try? Data(contentsOf: indexUrl),
              let obj = try? JSONSerialization.jsonObject(with: data) as? [String: [String: Any]] else {
            return [:]
        }
        return obj
    }

    private func writeIndex(_ idx: [String: [String: Any]]) {
        if let data = try? JSONSerialization.data(withJSONObject: idx) {
            try? data.write(to: indexUrl, options: [.atomic])
        }
    }

    func handle(args: [String: Any]) -> [String: Any] {
        let op = args["op"] as? String ?? "status"
        switch op {
        case "start":
            let vid = args["videoId"] as? String ?? ""
            guard vid.range(of: "^[A-Za-z0-9_-]{11}$", options: .regularExpression) != nil else {
                return ["error": "无效视频 ID"]
            }
            let item = DownloadTaskItem(
                id: "\(vid)_\(Int(Date().timeIntervalSince1970 * 1000))",
                videoId: vid,
                title: args["title"] as? String ?? vid,
                author: args["author"] as? String ?? "",
                thumb: args["thumb"] as? String ?? "",
                quality: args["quality"] as? String ?? "1080",
                mode: (args["mode"] as? String) == "audio" ? "audio" : "video"
            )
            lock.lock()
            waiting.append(item)
            lock.unlock()
            kickNext()
            return statusDict()

        case "cancel":
            let id = args["taskId"] as? String ?? ""
            lock.lock()
            if active?.id == id || id.isEmpty { cancelled = true }
            waiting.removeAll { $0.id == id }
            lock.unlock()
            return statusDict()

        case "retry":
            let id = args["taskId"] as? String ?? ""
            lock.lock()
            if let idx = failed.firstIndex(where: { $0.id == id }) {
                let t = failed.remove(at: idx)
                t.error = ""
                t.progress = 0
                t.message = "等待重试"
                waiting.append(t)
            }
            lock.unlock()
            kickNext()
            return statusDict()

        case "delete":
            let name = URL(fileURLWithPath: args["file"] as? String ?? "").lastPathComponent
            let target = dir.appendingPathComponent(name)
            try? FileManager.default.removeItem(at: target)
            var idx = readIndex()
            idx.removeValue(forKey: name)
            writeIndex(idx)
            return statusDict()

        default:
            return statusDict()
        }
    }

    private func kickNext() {
        lock.lock()
        guard active == nil, !waiting.isEmpty else {
            lock.unlock()
            return
        }
        let next = waiting.removeFirst()
        active = next
        cancelled = false
        lock.unlock()

        worker.async { [weak self] in
            self?.run(task: next)
        }
    }

    private func isCancelled() -> Bool {
        lock.lock()
        defer { lock.unlock() }
        return cancelled
    }

    private func run(task: DownloadTaskItem) {
        defer {
            lock.lock()
            active = nil
            lock.unlock()
            kickNext()
        }

        do {
            task.message = "正在解析媒体流..."
            guard let resolved = YouTubeApi.shared.resolvePlayback(videoId: task.videoId) else {
                throw NSError(domain: "MyUT.DL", code: 1, userInfo: [NSLocalizedDescriptionKey: "无法解析视频流"])
            }
            let ext = task.mode == "audio" ? "m4a" : "mp4"
            let cleanTitle = task.title
                .replacingOccurrences(of: "[\\\\/:*?\"<>|]", with: "_", options: .regularExpression)
                .prefix(48)
            let outName = "\(cleanTitle.isEmpty ? task.videoId : String(cleanTitle))_\(task.videoId).\(ext)"
            let outUrl = dir.appendingPathComponent(outName)

            if task.mode == "audio" {
                guard let audio = resolved.audioStream, let url = URL(string: audio.audioUrl) else {
                    throw NSError(domain: "MyUT.DL", code: 2, userInfo: [NSLocalizedDescriptionKey: "未找到音频流"])
                }
                task.message = "正在下载音频..."
                try downloadFile(url: url, userAgent: audio.userAgent, to: outUrl) { p in task.progress = p }
            } else {
                let targetH = Int(task.quality.replacingOccurrences(of: "p", with: "")) ?? 1080
                let mp4s = resolved.variants.filter { !$0.isHls && $0.mimeType.contains("mp4") }
                let picked = mp4s.filter { $0.height <= targetH }.max(by: { $0.height < $1.height })
                    ?? mp4s.min(by: { abs($0.height - targetH) < abs($1.height - targetH) })
                    ?? resolved.variants.first(where: { !$0.isHls })
                guard let variant = picked, let vUrl = URL(string: variant.videoUrl) else {
                    throw NSError(domain: "MyUT.DL", code: 3, userInfo: [NSLocalizedDescriptionKey: "未找到可下载的 MP4"])
                }
                if variant.audioUrl.isEmpty {
                    task.message = "正在下载 \(variant.label) MP4..."
                    try downloadFile(url: vUrl, userAgent: variant.userAgent, to: outUrl) { p in task.progress = p }
                } else {
                    guard let aUrl = URL(string: variant.audioUrl) else {
                        throw NSError(domain: "MyUT.DL", code: 4, userInfo: [NSLocalizedDescriptionKey: "音频地址无效"])
                    }
                    let tmpV = dir.appendingPathComponent(".\(task.videoId).v.mp4")
                    let tmpA = dir.appendingPathComponent(".\(task.videoId).a.m4a")
                    defer {
                        try? FileManager.default.removeItem(at: tmpV)
                        try? FileManager.default.removeItem(at: tmpA)
                    }
                    task.message = "下载视频轨 (\(variant.label))..."
                    try downloadFile(url: vUrl, userAgent: variant.userAgent, to: tmpV) { p in task.progress = p * 0.72 }
                    task.message = "下载音频轨..."
                    try downloadFile(url: aUrl, userAgent: variant.userAgent, to: tmpA) { p in task.progress = 72 + p * 0.20 }
                    task.message = "封装 MP4..."
                    task.progress = 94
                    try muxMP4(videoUrl: tmpV, audioUrl: tmpA, outputUrl: outUrl)
                    task.progress = 100
                }
            }

            var idx = readIndex()
            idx[outName] = [
                "file": outName,
                "videoId": task.videoId,
                "title": resolved.title.isEmpty ? task.title : resolved.title,
                "author": resolved.author.isEmpty ? task.author : resolved.author,
                "thumb": task.thumb,
                "mode": task.mode,
                "savedAt": Int(Date().timeIntervalSince1970 * 1000)
            ]
            writeIndex(idx)
        } catch {
            if !isCancelled() {
                task.error = error.localizedDescription
                lock.lock()
                failed.insert(task, at: 0)
                lock.unlock()
            }
        }
    }

    private func downloadFile(url: URL, userAgent: String, to dest: URL, onProgress: @escaping (Double) -> Void) throws {
        let part = dest.appendingPathExtension("part")
        try? FileManager.default.removeItem(at: part)
        FileManager.default.createFile(atPath: part.path, contents: nil)
        let fh = try FileHandle(forWritingTo: part)
        defer { try? fh.close() }

        let chunkSize: Int64 = 2 * 1024 * 1024
        var pos: Int64 = 0
        var total: Int64 = -1

        do {
            while true {
                if isCancelled() {
                    throw NSError(domain: "MyUT.DL", code: -999, userInfo: [NSLocalizedDescriptionKey: "已取消"])
                }
                if total > 0 && pos >= total { break }
                let end = total > 0 ? min(pos + chunkSize - 1, total - 1) : (pos + chunkSize - 1)
                let headers = [
                    "User-Agent": userAgent,
                    "Range": "bytes=\(pos)-\(end)"
                ]
                var req = URLRequest(url: url, timeoutInterval: 45)
                for (k, v) in headers { req.setValue(v, forHTTPHeaderField: k) }

                let sem = DispatchSemaphore(value: 0)
                var statusCode = 0
                var chunkData = Data()
                var contentRange: String?
                var reqErr: Error?
                let task = ProxyConfig.shared.session.dataTask(with: req) { data, resp, err in
                    if let http = resp as? HTTPURLResponse {
                        statusCode = http.statusCode
                        contentRange = http.value(forHTTPHeaderField: "Content-Range")
                    }
                    if let d = data { chunkData = d }
                    reqErr = err
                    sem.signal()
                }
                task.resume()
                sem.wait()
                if let err = reqErr { throw err }
                guard (200...299).contains(statusCode) else {
                    throw NSError(domain: "MyUT.DL", code: statusCode, userInfo: [NSLocalizedDescriptionKey: "HTTP \(statusCode)"])
                }
                if let cr = contentRange,
                   let slash = cr.lastIndex(of: "/"),
                   let parsed = Int64(cr[cr.index(after: slash)...]) {
                    total = parsed
                }
                if chunkData.isEmpty { break }
                fh.write(chunkData)
                pos += Int64(chunkData.count)
                if total > 0 { onProgress(Double(pos) * 100.0 / Double(total)) }
                if statusCode == 200 || (total > 0 && pos >= total) { break }
            }
            try? FileManager.default.removeItem(at: dest)
            try FileManager.default.moveItem(at: part, to: dest)
        } catch {
            try? FileManager.default.removeItem(at: part)
            throw error
        }
    }

    private func muxMP4(videoUrl: URL, audioUrl: URL, outputUrl: URL) throws {
        let comp = AVMutableComposition()
        let vAsset = AVURLAsset(url: videoUrl)
        let aAsset = AVURLAsset(url: audioUrl)
        guard let vSrc = vAsset.tracks(withMediaType: .video).first,
              let aSrc = aAsset.tracks(withMediaType: .audio).first,
              let vDst = comp.addMutableTrack(withMediaType: .video, preferredTrackID: kCMPersistentTrackID_Invalid),
              let aDst = comp.addMutableTrack(withMediaType: .audio, preferredTrackID: kCMPersistentTrackID_Invalid) else {
            throw NSError(domain: "MyUT.Mux", code: 1, userInfo: [NSLocalizedDescriptionKey: "音视频轨封装失败"])
        }
        let dur = min(vAsset.duration, aAsset.duration)
        try vDst.insertTimeRange(CMTimeRange(start: .zero, duration: dur), of: vSrc, at: .zero)
        try aDst.insertTimeRange(CMTimeRange(start: .zero, duration: dur), of: aSrc, at: .zero)

        try? FileManager.default.removeItem(at: outputUrl)
        guard let exporter = AVAssetExportSession(asset: comp, presetName: AVAssetExportPresetPassthrough) else {
            throw NSError(domain: "MyUT.Mux", code: 2, userInfo: [NSLocalizedDescriptionKey: "无法创建封装器"])
        }
        exporter.outputURL = outputUrl
        exporter.outputFileType = .mp4
        let sem = DispatchSemaphore(value: 0)
        exporter.exportAsynchronously { sem.signal() }
        sem.wait()
        if exporter.status != .completed {
            throw exporter.error ?? NSError(domain: "MyUT.Mux", code: 3, userInfo: [NSLocalizedDescriptionKey: "MP4 封装失败"])
        }
    }

    private func formatSize(_ bytes: Int64) -> String {
        let mb = Double(bytes) / (1024.0 * 1024.0)
        return mb >= 1024 ? String(format: "%.2f GB", mb / 1024.0) : String(format: "%.1f MB", mb)
    }

    private func statusDict() -> [String: Any] {
        let idx = readIndex()
        let files = (try? FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: [.fileSizeKey, .contentModificationDateKey])) ?? []
        let media = files.filter { ["mp4", "m4a"].contains($0.pathExtension.lowercased()) }
            .sorted { a, b in
                let da = (try? a.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .distantPast
                let db = (try? b.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .distantPast
                return da > db
            }

        var completed: [[String: Any]] = []
        for f in media {
            let name = f.lastPathComponent
            let meta = idx[name] ?? [:]
            let size = Int64((try? f.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0)
            completed.append([
                "file": name,
                "videoId": meta["videoId"] as? String ?? "",
                "title": meta["title"] as? String ?? name,
                "author": meta["author"] as? String ?? "",
                "thumb": meta["thumb"] as? String ?? "",
                "mode": meta["mode"] as? String ?? (f.pathExtension.lowercased() == "m4a" ? "audio" : "video"),
                "sizeText": formatSize(size)
            ])
        }

        lock.lock()
        let act: Any = active?.toDict() ?? NSNull()
        let waitList = waiting.map { $0.toDict() }
        let failList = failed.map { $0.toDict() }
        lock.unlock()

        return [
            "engineReady": true,
            "active": act,
            "waiting": waitList,
            "failed": failList,
            "completed": completed,
            "folder": dir.path
        ]
    }
}
