# Copy a portable Tesseract into desktop/vendor/tesseract for the Windows package.
# Tesseract is Apache-2.0 and may be redistributed. Poppler is GPL and is not copied.
$ErrorActionPreference = "Stop"

# Preferred path: download the pinned Tesseract build and copy only what the app needs.
if (Get-Command node -ErrorAction SilentlyContinue) {
  node (Join-Path $PSScriptRoot "bundle-tesseract.cjs")
  if ($LASTEXITCODE -eq 0) { return }
  Write-Host "bundle-tesseract.cjs failed. Falling back to a locally installed Tesseract."
}

function Refresh-Path {
  $machine = [System.Environment]::GetEnvironmentVariable("Path", "Machine")
  $user = [System.Environment]::GetEnvironmentVariable("Path", "User")
  $env:Path = "$machine;$user"
}

function Find-TesseractDir {
  Refresh-Path
  $cmd = Get-Command tesseract.exe -ErrorAction SilentlyContinue
  if ($cmd -and $cmd.Source) { return (Split-Path $cmd.Source) }
  $roots = @(
    "$env:ProgramFiles\Tesseract-OCR",
    "${env:ProgramFiles(x86)}\Tesseract-OCR",
    "$env:LOCALAPPDATA\Programs\Tesseract-OCR"
  )
  foreach ($r in $roots) {
    if (Test-Path (Join-Path $r "tesseract.exe")) { return $r }
  }
  $search = @("C:\Program Files", "C:\Program Files (x86)", "C:\ProgramData\chocolatey")
  foreach ($root in $search) {
    if (-not (Test-Path $root)) { continue }
    $hit = Get-ChildItem -Path $root -Filter tesseract.exe -Recurse -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($hit) { return $hit.Directory.FullName }
  }
  return $null
}

$src = Find-TesseractDir
if (-not $src) {
  foreach ($try in 1..3) {
    Write-Host "choco install tesseract (attempt $try)"
    choco install tesseract -y --no-progress
    if ($LASTEXITCODE -eq 0) { break }
    Start-Sleep -Seconds (5 * $try)
  }
  $src = Find-TesseractDir
}
if (-not $src) {
  Write-Host "Chocolatey did not leave tesseract.exe on PATH. Trying the UB Mannheim winget package."
  winget install --id UB-Mannheim.TesseractOCR -e --accept-source-agreements --accept-package-agreements --disable-interactivity
  $src = Find-TesseractDir
}
if (-not $src) {
  throw "Tesseract was not found. The Windows package bundles the Apache-2.0 build and does not bundle Poppler."
}

$dest = Join-Path (Get-Location) "desktop/vendor/tesseract"
New-Item -ItemType Directory -Force -Path $dest | Out-Null
Copy-Item -Path (Join-Path $src "*") -Destination $dest -Recurse -Force
$exe = Join-Path $dest "tesseract.exe"
if (-not (Test-Path $exe)) { throw "tesseract.exe was not copied into $dest (source was $src)" }
if (-not (Test-Path (Join-Path $dest "tessdata"))) { throw "tessdata was not copied from $src" }
Write-Host "Bundled Tesseract from $src"
