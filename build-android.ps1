param(
  [string]$Sdk = $env:MYUT_ANDROID_SDK,
  [string]$Gradle = $env:MYUT_GRADLE,
  [string]$JavaHome = "$env:USERPROFILE\AppData\Local\AndroidTools\jdk-21",
  [switch]$Online,
  [switch]$KeepPrevious
)
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
. .\bundle.ps1

# Run shared offline unit tests first
node tests/core.test.cjs
if ($LASTEXITCODE) { throw 'Shared tests failed' }
node tests/library.test.cjs
if ($LASTEXITCODE) { throw 'Library and project integrity tests failed' }

$dist = Get-MyUTDistDirectory
$tools = Join-Path (Split-Path $PSScriptRoot -Parent) 'BiliVideo\.tools'
if (!$Sdk) { $Sdk = if (Test-Path "$tools\android-sdk\platforms\android-36") { "$tools\android-sdk" } else { $env:ANDROID_HOME } }
$env:JAVA_HOME = $JavaHome
$env:ANDROID_HOME = $env:ANDROID_SDK_ROOT = $Sdk
if (!$Gradle) {
  $Gradle = (Get-Item "$tools\gradle-home\wrapper\dists\gradle-9.5.0-all\*\gradle-9.5.0\bin\gradle.bat" -ErrorAction SilentlyContinue | Select-Object -First 1).FullName
  if (!$Gradle) { $Gradle = 'gradle' }
}
if (Test-Path "$tools\gradle-home\caches\modules-2") { $env:GRADLE_RO_DEP_CACHE = "$tools\gradle-home\caches" }
if (Test-Path 'D:\workspace') {
  $env:GRADLE_USER_HOME = 'D:\workspace\MyUTGradle'
  $env:ANDROID_USER_HOME = 'D:\workspace\MyUTAndroid'
}

$bt = "$Sdk\build-tools\36.0.0"
$java = "$JavaHome\bin\java.exe"

# Generate bundled WebView page
$assets = New-Item -Path "$PSScriptRoot\build\generated\myut" -ItemType Directory -Force
$pageHtml = Get-MyUTPage 'Android'
[IO.File]::WriteAllText("$assets\index.html", $pageHtml, [Text.UTF8Encoding]::new($false))

# Run Gradle assembleRelease
$options = @('--max-workers=4', '-Pandroid.useAndroidX=true', '-Dorg.gradle.jvmargs=-Xmx3g', 'assembleRelease', '-x', 'lintVitalRelease')
if (!$Online) { $options += '--offline' }
& $Gradle @options
if ($LASTEXITCODE) { throw 'Android Gradle build failed' }

$unsigned = "$PSScriptRoot\build\outputs\apk\release\MyUT-release-unsigned.apk"
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = [IO.Compression.ZipFile]::OpenRead($unsigned)
try {
  $reader = [IO.StreamReader]::new($zip.GetEntry('assets/index.html').Open())
  try {
    if ($reader.ReadToEnd() -cne $pageHtml) { throw 'Unexpected WebView assets/index.html' }
  } finally { $reader.Dispose() }

  $classes = foreach ($entry in $zip.Entries) {
    if ($entry.Name -match '^classes\d*\.dex$') {
      $r = [IO.StreamReader]::new($entry.Open(), [Text.Encoding]::ASCII)
      try { $r.ReadToEnd() } finally { $r.Dispose() }
    }
  }
  foreach ($cls in @('app/myut/mobile/MainActivity', 'app/myut/mobile/YouTubeApi', 'app/myut/mobile/PlaybackController', 'app/myut/mobile/DownloadManager', 'app/myut/mobile/MediaPlaybackService', 'app/myut/mobile/AppUpdater', 'androidx/media3/exoplayer/ExoPlayer', 'androidx/media3/exoplayer/hls/HlsMediaSource')) {
    if (!($classes -match "L$cls;")) { throw "Missing class $cls in APK" }
  }
  foreach ($entry in $zip.Entries) {
    if ($entry.FullName -cmatch '^lib/([^/]+)/' -and $Matches[1] -cne 'arm64-v8a') {
      throw "Unexpected ABI in $($entry.FullName). Only arm64-v8a is supported."
    }
  }
} finally { $zip.Dispose() }

$stage = New-Item -ItemType Directory -Path (Join-Path $PSScriptRoot ([guid]::NewGuid().ToString('N')))
$work = $stage.FullName
function Invoke-Tool($exe) {
  & $exe @args
  if ($LASTEXITCODE) { throw "$exe exited with $LASTEXITCODE" }
}
try {
  $key = "$PSScriptRoot\.myut-debug.jks"
  if (!(Test-Path -LiteralPath $key)) {
    Invoke-Tool "$JavaHome\bin\keytool.exe" -genkeypair -keystore $key -storepass android -keypass android -alias androiddebugkey -dname 'CN=MyUT Debug,O=MyUT,C=US' -validity 10000 -keyalg RSA -keysize 2048
  }
  Invoke-Tool $java -jar "$bt\lib\apksigner.jar" sign --ks $key --ks-pass pass:android --out "$work\MyUT.apk" $unsigned
  Invoke-Tool $java -jar "$bt\lib\apksigner.jar" verify --verbose "$work\MyUT.apk"
  $badging = Invoke-Tool "$bt\aapt.exe" dump badging "$work\MyUT.apk"
  $badging | Select-String 'package:|sdkVersion:|launchable-activity:|native-code:'
  $pkgLine = $badging | Where-Object { $_ -like 'package:*' } | Select-Object -First 1
  if (!$pkgLine.StartsWith("package: name='app.myut.mobile' ") -or $pkgLine -notmatch "versionName='(\d+(?:\.\d+)+)'") {
    throw 'Unexpected APK package or version name'
  }
  $apkName = "MyUT-v$($Matches[1]).apk"
  $target = Join-Path $dist $apkName
  if ([IO.File]::Exists($target)) {
    [IO.File]::Replace("$work\MyUT.apk", $target, "$work\prev.apk")
  } else {
    [IO.File]::Move("$work\MyUT.apk", $target)
  }
  if (!$KeepPrevious) {
    Get-ChildItem -LiteralPath $dist -File -Filter 'MyUT-v*.apk' | Where-Object { $_.Name -ne $apkName } | Remove-Item -Force
  }
  Write-Host "APK ready: $target"
} finally {
  if (Test-Path -LiteralPath $work) { Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue }
}
