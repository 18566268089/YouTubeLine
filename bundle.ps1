function Get-MyUTDistDirectory {
  $path = Join-Path $PSScriptRoot 'dist'
  return [IO.Directory]::CreateDirectory($path).FullName
}

function Get-MyUTPage([string]$Platform = 'Android') {
  $modules = Get-Content -LiteralPath "$PSScriptRoot\shared\modules.json" -Raw -Encoding UTF8 | ConvertFrom-Json
  $files = @($modules.platform) + @($modules.yt) + @($modules.core)
  $code = ($files | ForEach-Object {
    Get-Content -Raw -Encoding UTF8 -LiteralPath "$PSScriptRoot\shared\$_.js"
  }) -join "`n"
  $style = Get-Content -Raw -Encoding UTF8 -LiteralPath "$PSScriptRoot\shared\style.css"
  $page = (Get-Content -Raw -Encoding UTF8 -LiteralPath "$PSScriptRoot\shared\index.html")
  $page = $page.Replace('/*STYLE*/', $style).Replace('/*CODE*/', "'use strict';`n" + $code)
  return $page
}
