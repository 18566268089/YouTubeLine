# MyUT 0.2.0（Android ARM64 / iOS ARM64）

参考 `D:\zhouh\PGo` 的双端同源架构，MyUT 是一套轻量、免登录、去广告、本地优先的第三方 YouTube 移动端客户端，同时覆盖 **Android APK** 与 **iOS IPA**。

## 总体架构

- **`shared/`（双端共享纯原生前端）**：零外部框架依赖，由 `shared/modules.json` 定义加载顺序，经 `bundle.ps1`（Windows/Android）或 `ios/build-ios.sh`（macOS/iOS）打包为单一 `index.html` 内嵌到 APK / IPA。
  - `shared/platform.js`：统一原生异步 RPC `{id, op, args}`，自动适配 Android `WebMessagePort`（`https://myut.invalid`）与 iOS `WKWebView`（`webkit.messageHandlers.myut`）。
  - `shared/yt/url.js`：规范化 `watch?v=`、`youtu.be`、`shorts/`、`live/`、裸视频 ID、`@handle`、`UC...` 频道 ID 与播放列表链接。
  - `shared/yt/parser.js`：解析 InnerTube JSON（首页/热门/分类/搜索/频道/详情/章节/相关推荐/评论与回复）及 YouTube Atom RSS XML，并显式过滤 `adSlotRenderer` 等广告卡片。
  - `shared/yt/subtitles.js`：支持 `json3` / WebVTT / `timedtext` XML 字幕解析，提供原文字幕 + 中文翻译（`tlang=zh-Hans`）双语同步查询。
  - `shared/library.js`：本机加密个人数据模型（订阅频道、多分组收藏夹、观看历史与断点续播、播放队列、搜索历史、主题与代理偏好），采用 `revision` 乐观锁持久化。
  - `shared/player.js` / `comments.js` / `downloads.js` / `updater.js` / `app.js`：红色主题（`#ff4e45`）移动界面、手势控制（双击 ±10s、长按 2x）、迷你底栏、画质/纯音频/字幕/倍速/全屏/PiP 调度、设置页 GitHub Releases 拉取更新（`18566268089/YouTubeLine`）。

## Android ARM64 原生宿主（`android/`）

- `MainActivity.kt`：透明背景 `WebView` + `WebMessagePort` 消息通道，拦截并经代理加载 YouTube 封面 CDN（`*.ytimg.com` / `*.ggpht.com`）。
- `ProxyConfig.kt`：支持跟随系统代理、手动 HTTP / SOCKS5 代理与直连；内置代理感知 `ProxyHttpDataSource` 供 Media3 ExoPlayer 使用。
- `YouTubeApi.kt`：InnerTube `WEB`（浏览/搜索/频道/详情/评论）+ 并发 Atom RSS 订阅时间线 + 字幕白名单拉取 + 多客户端（`ANDROID_VR` / `IOS`）L1 去广告流解析。
- `PlaybackController.kt` & `MediaPlaybackService.kt`：Media3 ExoPlayer 在 `TextureView` 上渲染硬件解码视频（支持 HLS、`MergingMediaSource` 音视频分离轨合流、纯音频与离线本地播放），提供锁屏通知栏控制、耳机拔出暂停、音频焦点、后台保活与自动画中画（PiP）。
- `Downloads.kt`：纯原生离线下载器，支持 M4A 音频直下、单轨 MP4 直下，以及通过 Android `MediaExtractor` + `MediaMuxer` 原生封装分离的 MP4 视频轨 + M4A 音频轨，无需外部 ffmpeg。
- `StateStore.kt`：Android Keystore AES-256-GCM + `AtomicFile` 加密存储个人数据。
- `Updater.kt`：三级检查 GitHub Releases（`latest.json` → API → 302 跳转），支持镜像前缀与代理、应用内下载 APK、SHA-256 校验并通过 `FileProvider` 拉起系统安装器。

## iOS ARM64 原生宿主（`ios/`）

- `MainViewController.swift` & `AppDelegate.swift`：透明 `WKWebView` + `WKScriptMessageHandler("myut")` 双向通信。
- `ProxyConfig.swift`：基于 `URLSessionConfiguration.connectionProxyDictionary` 实现系统代理 / 手动 HTTP / SOCKS5 / 直连切换。
- `YouTubeApi.swift`：纯 Swift InnerTube 与 RSS 客户端，优先调用 `IOS` 客户端获取原生多清晰度无广告 HLS 清单，以及自适应/合流 MP4、M4A 与字幕列表。
- `PlaybackController.swift`：原生 `AVPlayer` + `AVPlayerLayer` + `AVAudioSession(.playback)` + `MPNowPlayingInfoCenter` 锁屏/耳机控制 + `AVPictureInPictureController` 画中画。
- `DownloadManager.swift`：纯 Swift 离线下载器，支持 M4A 音频与 MP4 视频保存至 `Documents/Downloads/`（开放至系统「文件」App），分离轨通过 `AVMutableComposition` + `AVAssetExportPresetPassthrough` 无损高速封装为 MP4。
- `StateStore.swift`：SHA-256 `revision` 乐观锁 + iOS 文件级加密保护原子写入。
- `Updater.swift`：检查 `18566268089/YouTubeLine` GitHub Releases 与 `latest.json`，展示更新日志并跳转下载新版 `.ipa`。

## 构建与校验

- **共享层离线单测**：`node tests/core.test.cjs`、`node tests/library.test.cjs`
- **Android 本地构建（Windows）**：`powershell -NoProfile -ExecutionPolicy Bypass -File .\build-android.ps1` → 输出 `dist/MyUT-v0.1.0.apk`
- **iOS 构建（macOS 或 GitHub Actions）**：
  - Mac 本地：`bash ios/build-ios.sh` → 输出无签名 `dist/MyUT-v0.1.0.ipa`
  - 无 Mac 云端打包：推送至 GitHub 触发 `.github/workflows/build-ios.yml`（`macos-latest`），在 Actions 页面下载 `MyUT-iOS-IPA` 产物，使用 Sideloadly / AltStore / SideStore / TrollStore 安装。
