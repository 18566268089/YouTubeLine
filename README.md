# MyUT — 第三方 YouTube 移动端客户端（Android & iOS）

轻量、免登录、去广告、YouTube 红主题的第三方油管客户端，支持 **Android ARM64 (`.apk`)** 与 **iOS ARM64 (`.ipa`)** 双端。

## 核心功能（v0.2.0）

- **基础浏览**：首页推荐、热门与分区（音乐/游戏/科技/电影/资讯）、搜索与实时联想补全、上传时间/时长/排序筛选、频道主页、相关推荐、粘贴链接直达
- **去广告原生播放**：Android（Media3 ExoPlayer 音视频分离轨合流）/ iOS（AVPlayer 原生 HLS & MP4），支持画质切换、纯音频模式、0.5x–2x 倍速、双击 ±10s / 长按 2x 手势、全屏横屏、迷你底栏、后台播放保活与画中画（PiP）
- **字幕与双语翻译**：支持官方字幕、自动生成字幕（CC）以及原文 + 中文双语同步显示
- **评论区**：主评论加载、分页与楼中楼回复展开
- **订阅与个人资产**：频道订阅 + RSS 订阅动态时间线、多分组收藏夹、观看历史与断点续播、播放队列
- **离线下载**：支持 MP4 视频（自动无损封装音视频轨）与 M4A 纯音频离线下载及本地播放
- **网络代理**：支持跟随系统代理或手动配置 HTTP / SOCKS5 代理，内置一键连通性测试
- **应用内拉取更新**：设置页内置 GitHub Releases（`18566268089/YouTubeLine`）检查与拉取更新（Android 支持应用内下载 + SHA-256 校验 + 拉起系统安装；iOS 支持版本检测与跳转获取新版 IPA；支持镜像前缀与启动自动检测）

## 本地构建

### 1. 运行离线测试
```powershell
node tests/core.test.cjs
node tests/library.test.cjs
```

### 2. 编译 Android APK（Windows 本机直接出包）
```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\build-android.ps1
```
产物位于 `dist/MyUT-v0.2.0.apk`（ARM64 签名包，可直接传至手机安装）。

### 3. 编译 iOS IPA
- **有 Mac 电脑**：安装 `xcodegen`（`brew install xcodegen`）后执行 `bash ios/build-ios.sh`，输出无签名 `dist/MyUT-v0.1.0.ipa`。
- **无 Mac 电脑（GitHub Actions 免费云打包）**：
  1. 将本项目推送至你的 GitHub 仓库（公开或私有均可）。
  2. 打开仓库的 **Actions → Build iOS IPA (Unsigned) → Run workflow**。
  3. 几分钟后下载 Artifact 中的 `MyUT-v0.1.0.ipa`，通过 Windows 端的 **Sideloadly / AltStore / SideStore** 或 iPhone 的 **TrollStore** 安装。
