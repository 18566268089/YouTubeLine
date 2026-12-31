param(
  [string]$Notes = '',
  [string]$NotesFile = '',
  [switch]$Prerelease,
  [switch]$SkipBuild,
  [switch]$DryRun,
  [string]$Repo = '18566268089/YouTubeLine',
  [string]$Token = $env:GITHUB_TOKEN
)
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
. .\bundle.ps1

$version = [regex]::Match((Get-Content build.gradle -Raw), "versionName '([0-9.]+)'").Groups[1].Value
if (!$version) { throw 'Failed to read versionName from build.gradle' }
$tag = "v$version"
$dist = Get-MyUTDistDirectory

if (!$SkipBuild) {
  & .\build-android.ps1
}

$apk = Join-Path $dist "MyUT-v$version.apk"
if (!(Test-Path -LiteralPath $apk)) { throw "Missing release APK: $apk" }

if (!$Notes -and $NotesFile -and (Test-Path -LiteralPath $NotesFile)) {
  $Notes = Get-Content -LiteralPath $NotesFile -Raw -Encoding UTF8
}
if (!$Notes) {
  $Notes = "MyUT $tag 移动端发布（Android ARM64 APK + iOS ARM64 IPA）。"
}

$apkItem = Get-Item -LiteralPath $apk
$apkSha = (Get-FileHash -LiteralPath $apk -Algorithm SHA256).Hash.ToLowerInvariant()

$sumsPath = Join-Path $dist 'SHA256SUMS.txt'
[IO.File]::WriteAllText($sumsPath, "$apkSha  $($apkItem.Name)`n", [Text.UTF8Encoding]::new($false))

$baseDownload = "https://github.com/$Repo/releases/download/$tag"
$publishedAt = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')
$ipaName = "MyUT-v$version.ipa"
$meta = [ordered]@{
  version = $version
  tag = $tag
  name = "MyUT $tag"
  prerelease = [bool]$Prerelease
  publishedAt = $publishedAt
  htmlUrl = "https://github.com/$Repo/releases/tag/$tag"
  notes = $Notes.Trim()
  android = [ordered]@{
    name = $apkItem.Name
    size = $apkItem.Length
    sha256 = $apkSha
    url = "$baseDownload/$($apkItem.Name)"
  }
  ios = [ordered]@{
    name = $ipaName
    size = 0
    sha256 = ''
    url = "$baseDownload/$ipaName"
  }
}
$latestPath = Join-Path $dist 'latest.json'
[IO.File]::WriteAllText($latestPath, ($meta | ConvertTo-Json -Depth 6), [Text.UTF8Encoding]::new($false))

$assets = @($apk, $sumsPath, $latestPath)
Write-Host "Prepared release metadata in $dist for $tag :"
Write-Host "  - $($apkItem.Name) ($apkSha)"
Write-Host "  - SHA256SUMS.txt, latest.json"

if ($DryRun) {
  Write-Host "DryRun completed."
  return
}

$ghCmd = Get-Command gh -ErrorAction SilentlyContinue
$gh = if ($ghCmd) { $ghCmd.Source } else {
  $parent = Split-Path $PSScriptRoot -Parent
  @("$parent\BiliVideo\.tools\gh\bin\gh.exe", "$parent\BookReader\.tools\gh.exe") |
    Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
}
if (!$gh) { throw 'gh.exe not found' }
if ($Token) { $env:GH_TOKEN = $Token }

$notesTmp = Join-Path $dist 'release-notes.tmp.txt'
[IO.File]::WriteAllText($notesTmp, $Notes.Trim() + "`n", [Text.UTF8Encoding]::new($false))
try {
  $prevErr = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  $null = & $gh release view $tag --repo $Repo 2>&1
  $existsCode = $LASTEXITCODE
  $ErrorActionPreference = $prevErr
  if ($existsCode -eq 0) {
    & $gh release edit $tag --repo $Repo --title "MyUT $tag" --notes-file $notesTmp
    if ($LASTEXITCODE) { throw 'gh release edit failed' }
    & $gh release upload $tag @assets --repo $Repo --clobber
    if ($LASTEXITCODE) { throw 'gh release upload failed' }
  } else {
    $createArgs = @('release', 'create', $tag) + $assets + @('--repo', $Repo, '--title', "MyUT $tag", '--notes-file', $notesTmp)
    if ($Prerelease) { $createArgs += '--prerelease' }
    & $gh @createArgs
    if ($LASTEXITCODE) { throw 'gh release create failed' }
  }
  Write-Host "Published GitHub Release: https://github.com/$Repo/releases/tag/$tag"
} finally {
  if (Test-Path -LiteralPath $notesTmp) { Remove-Item -LiteralPath $notesTmp -Force -ErrorAction SilentlyContinue }
}
