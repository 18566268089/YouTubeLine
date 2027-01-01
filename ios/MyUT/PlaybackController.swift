import UIKit
import AVFoundation
import AVKit
import MediaPlayer

final class PlaybackController: NSObject, AVPictureInPictureControllerDelegate {
    private weak var hostView: UIView?
    private let emitEvent: (String, [String: Any]) -> Void
    var onFullscreenChanged: ((Bool) -> Void)?
    private let playerLayer = AVPlayerLayer()
    private var player: AVPlayer?
    private var pipController: AVPictureInPictureController?
    private var timeObserver: Any?
    private var endObserver: NSObjectProtocol?

    private var currentVideoId = ""
    private var currentTitle = ""
    private var currentAuthor = ""
    private var currentQuality = ""
    private var currentEngine = ""
    private var resolved: ResolvedPlayback?
    private var isAudioOnly = false
    private var isFullscreen = false
    private var bgPlayEnabled = true
    private var currentSpeed: Float = 1.0

    init(hostView: UIView, emitEvent: @escaping (String, [String: Any]) -> Void) {
        self.hostView = hostView
        self.emitEvent = emitEvent
        super.init()
        playerLayer.videoGravity = .resizeAspect
        playerLayer.backgroundColor = UIColor.black.cgColor
        playerLayer.isHidden = true
        hostView.layer.insertSublayer(playerLayer, at: 0)
        setupAudioSession()
        setupRemoteCommands()
    }

    private func setupAudioSession() {
        let session = AVAudioSession.sharedInstance()
        try? session.setCategory(.playback, mode: .moviePlayback, options: [.allowAirPlay, .allowBluetoothA2DP])
        try? session.setActive(true)
    }

    private func setupRemoteCommands() {
        let center = MPRemoteCommandCenter.shared()
        center.playCommand.addTarget { [weak self] _ in
            self?.player?.play()
            self?.player?.rate = self?.currentSpeed ?? 1.0
            return .success
        }
        center.pauseCommand.addTarget { [weak self] _ in
            self?.player?.pause()
            return .success
        }
        center.nextTrackCommand.addTarget { [weak self] _ in
            self?.emitEvent("playbackAction", ["action": "next"])
            return .success
        }
        center.previousTrackCommand.addTarget { [weak self] _ in
            self?.emitEvent("playbackAction", ["action": "prev"])
            return .success
        }
    }

    private func updateNowPlaying() {
        var info: [String: Any] = [
            MPMediaItemPropertyTitle: currentTitle,
            MPMediaItemPropertyArtist: currentAuthor,
            MPNowPlayingInfoPropertyPlaybackRate: (player?.rate ?? 0)
        ]
        if let item = player?.currentItem {
            let dur = CMTimeGetSeconds(item.duration)
            if dur.isFinite && dur > 0 { info[MPMediaItemPropertyPlaybackDuration] = dur }
            let cur = CMTimeGetSeconds(item.currentTime())
            if cur.isFinite && cur >= 0 { info[MPNowPlayingInfoPropertyElapsedPlaybackTime] = cur }
        }
        MPNowPlayingInfoCenter.default().nowPlayingInfo = info
    }

    private func playableVideoVariants(_ res: ResolvedPlayback) -> [StreamVariant] {
        // AVPlayer directly plays streams that contain both audio & video (native HLS or muxed progressive MP4).
        res.variants.filter { $0.isHls || $0.audioUrl.isEmpty }
    }

    private func pickVariant(res: ResolvedPlayback, requested: String, audioOnly: Bool) -> StreamVariant? {
        if audioOnly { return res.audioStream ?? playableVideoVariants(res).first ?? res.variants.first }
        let playable = playableVideoVariants(res)
        if let exact = playable.first(where: { $0.label.caseInsensitiveCompare(requested) == .orderedSame }) {
            return exact
        }
        if let hls = playable.first(where: { $0.isHls }) { return hls }
        return playable.first ?? res.audioStream
    }

    private func startAsset(url: URL, userAgent: String?, startSec: Double, speed: Float) {
        cleanupObservers()
        let options: [String: Any] = userAgent != nil ? ["AVURLAssetHTTPHeaderFieldsKey": ["User-Agent": userAgent!]] : [:]
        let asset = AVURLAsset(url: url, options: options)
        let item = AVPlayerItem(asset: asset)

        if player == nil {
            player = AVPlayer(playerItem: item)
            playerLayer.player = player
            if AVPictureInPictureController.isPictureInPictureSupported() {
                pipController = AVPictureInPictureController(playerLayer: playerLayer)
                pipController?.delegate = self
            }
        } else {
            player?.replaceCurrentItem(with: item)
        }

        currentSpeed = min(max(speed, 0.25), 3.0)
        if startSec > 1.0 {
            player?.seek(to: CMTime(seconds: startSec, preferredTimescale: 600))
        }
        player?.play()
        player?.rate = currentSpeed
        playerLayer.isHidden = isAudioOnly

        endObserver = NotificationCenter.default.addObserver(forName: .AVPlayerItemDidPlayToEndTime, object: item, queue: .main) { [weak self] _ in
            guard let self = self else { return }
            self.emitEvent("playback", self.stateDict(ended: true))
        }
        timeObserver = player?.addPeriodicTimeObserver(forInterval: CMTime(seconds: 0.5, preferredTimescale: 600), queue: .main) { [weak self] _ in
            guard let self = self else { return }
            self.updateNowPlaying()
            self.emitEvent("playback", self.stateDict(ended: false))
        }
        updateNowPlaying()
    }

    private func cleanupObservers() {
        if let obs = timeObserver {
            player?.removeTimeObserver(obs)
            timeObserver = nil
        }
        if let end = endObserver {
            NotificationCenter.default.removeObserver(end)
            endObserver = nil
        }
    }

    func handleCommand(args: [String: Any]) -> [String: Any] {
        let action = args["action"] as? String ?? ""
        switch action {
        case "play":
            let videoId = args["videoId"] as? String ?? ""
            let reqQ = args["quality"] as? String ?? "1080"
            let audioOnly = args["audioOnly"] as? Bool ?? false
            let startSec = args["startSec"] as? Double ?? 0
            let speed = Float(args["speed"] as? Double ?? 1.0)
            currentVideoId = videoId
            currentTitle = args["title"] as? String ?? ""
            currentAuthor = args["author"] as? String ?? ""
            bgPlayEnabled = args["bgPlay"] as? Bool ?? true
            isAudioOnly = audioOnly

            guard let res = YouTubeApi.shared.resolvePlayback(videoId: videoId) else {
                return ["ok": false, "error": "未解析到可用流"]
            }
            resolved = res
            currentEngine = res.engine
            if !res.title.isEmpty { currentTitle = res.title }
            if !res.author.isEmpty { currentAuthor = res.author }
            guard let picked = pickVariant(res: res, requested: reqQ, audioOnly: audioOnly) else {
                return ["ok": false, "error": "无兼容流"]
            }
            let targetStr = picked.isAudioOnly ? picked.audioUrl : picked.videoUrl
            guard let url = URL(string: targetStr) else { return ["ok": false, "error": "无效流地址"] }
            currentQuality = picked.label
            DispatchQueue.main.async {
                self.startAsset(url: url, userAgent: picked.userAgent, startSec: startSec, speed: speed)
            }
            let playableLabels = playableVideoVariants(res).map { $0.label }
            return [
                "ok": true,
                "quality": picked.label,
                "qualities": playableLabels.isEmpty ? [picked.label] : playableLabels,
                "engine": res.engine,
                "durationSec": res.durationSec,
                "subtitles": res.subtitles
            ]

        case "playLocal":
            let fileName = (args["file"] as? String ?? "")
            let safeName = URL(fileURLWithPath: fileName).lastPathComponent
            let docs = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first!
            let fileUrl = docs.appendingPathComponent("Downloads").appendingPathComponent(safeName)
            guard FileManager.default.fileExists(atPath: fileUrl.path) else {
                return ["ok": false, "error": "离线文件不存在"]
            }
            currentVideoId = args["videoId"] as? String ?? safeName
            currentTitle = args["title"] as? String ?? safeName
            currentAuthor = args["author"] as? String ?? "离线视频"
            currentEngine = "离线本地"
            isAudioOnly = safeName.lowercased().hasSuffix(".m4a")
            currentQuality = isAudioOnly ? "纯音频" : "本地"
            let speed = Float(args["speed"] as? Double ?? 1.0)
            DispatchQueue.main.async {
                self.startAsset(url: fileUrl, userAgent: nil, startSec: 0, speed: speed)
            }
            return ["ok": true, "quality": currentQuality, "engine": currentEngine]

        case "quality":
            guard let res = resolved else { return ["ok": false] }
            let q = args["quality"] as? String ?? "1080"
            let audioOnly = args["audioOnly"] as? Bool ?? false
            let startSec = args["startSec"] as? Double ?? 0
            isAudioOnly = audioOnly
            guard let picked = pickVariant(res: res, requested: q, audioOnly: audioOnly),
                  let url = URL(string: picked.isAudioOnly ? picked.audioUrl : picked.videoUrl) else {
                return ["ok": false]
            }
            currentQuality = picked.label
            DispatchQueue.main.async {
                self.startAsset(url: url, userAgent: picked.userAgent, startSec: startSec, speed: self.currentSpeed)
            }
            return ["ok": true, "quality": picked.label, "engine": res.engine]

        case "pause":
            DispatchQueue.main.async { self.player?.pause() }
            return ["ok": true, "playing": false]

        case "resume":
            DispatchQueue.main.async {
                self.player?.play()
                self.player?.rate = self.currentSpeed
            }
            return ["ok": true, "playing": true]

        case "seek":
            let sec = max(0, args["sec"] as? Double ?? 0)
            DispatchQueue.main.async {
                self.player?.seek(to: CMTime(seconds: sec, preferredTimescale: 600))
            }
            return ["ok": true]

        case "speed":
            let rate = Float(args["rate"] as? Double ?? 1.0)
            currentSpeed = min(max(rate, 0.25), 3.0)
            DispatchQueue.main.async {
                if (self.player?.timeControlStatus == .playing) { self.player?.rate = self.currentSpeed }
            }
            return ["ok": true]

        case "bounds":
            let visible = (args["visible"] as? Bool ?? false) && !isAudioOnly
            let x = args["x"] as? Double ?? 0
            let y = args["y"] as? Double ?? 0
            let w = max(1, args["w"] as? Double ?? 1)
            let h = max(1, args["h"] as? Double ?? 1)
            DispatchQueue.main.async {
                CATransaction.begin()
                CATransaction.setDisableActions(true)
                self.playerLayer.isHidden = !visible
                if visible {
                    self.playerLayer.frame = CGRect(x: x, y: y, width: w, height: h)
                }
                CATransaction.commit()
            }
            return ["ok": true]

        case "fullscreen":
            let enabled = args["enabled"] as? Bool ?? false
            isFullscreen = enabled
            DispatchQueue.main.async { self.onFullscreenChanged?(enabled) }
            return ["ok": true]

        case "pip":
            DispatchQueue.main.async {
                if let pip = self.pipController, pip.isPictureInPicturePossible {
                    pip.startPictureInPicture()
                }
            }
            return ["ok": true]

        case "stop":
            DispatchQueue.main.async { self.stopInternal() }
            return ["ok": true]

        case "state":
            return stateDict(ended: false)

        default:
            return ["ok": false]
        }
    }

    func onEnterBackground() {
        if bgPlayEnabled {
            // Detach playerLayer in background so audio continues uninterrupted on iOS
            playerLayer.player = nil
        } else {
            player?.pause()
        }
    }

    func onEnterForeground() {
        if playerLayer.player == nil && player != nil {
            playerLayer.player = player
        }
    }

    private func stopInternal() {
        cleanupObservers()
        currentVideoId = ""
        resolved = nullResolved()
        player?.pause()
        player?.replaceCurrentItem(with: nil)
        playerLayer.isHidden = true
        if isFullscreen {
            isFullscreen = false
            onFullscreenChanged?(false)
        }
        MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
    }

    private func nullResolved() -> ResolvedPlayback? { nil }

    private func readPlayerStateOnMain(ended: Bool) -> [String: Any] {
        var pos = 0.0
        var dur = 0.0
        var playing = false
        var buffering = false
        var errMsg = ""
        if let p = player {
            playing = p.timeControlStatus == .playing
            buffering = p.timeControlStatus == .waitingToPlayAtSpecifiedRate
            if let item = p.currentItem {
                if item.status == .failed, let e = item.error { errMsg = e.localizedDescription }
                let c = CMTimeGetSeconds(item.currentTime())
                if c.isFinite && c >= 0 { pos = c }
                let d = CMTimeGetSeconds(item.duration)
                if d.isFinite && d > 0 { dur = d }
            }
        }
        return [
            "videoId": currentVideoId,
            "playing": playing,
            "buffering": buffering,
            "positionSec": pos,
            "durationSec": dur,
            "speed": Double(currentSpeed),
            "quality": currentQuality,
            "engine": currentEngine,
            "fullscreen": isFullscreen,
            "ended": ended,
            "error": errMsg
        ]
    }

    private func stateDict(ended: Bool) -> [String: Any] {
        if Thread.isMainThread { return readPlayerStateOnMain(ended: ended) }
        return DispatchQueue.main.sync { readPlayerStateOnMain(ended: ended) }
    }
}
