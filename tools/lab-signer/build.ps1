# Builds PodpisIzjav.exe with the C# compiler that ships with Windows
# (.NET Framework 4.8 — nothing to install) and puts it in docs/lab-signer/,
# where GitHub Pages serves the download (lab app → order → statement).
#
#   powershell -ExecutionPolicy Bypass -File tools/lab-signer/build.ps1
$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$root = Resolve-Path (Join-Path $here '..\..')
$out = Join-Path $root 'docs\lab-signer'
New-Item -ItemType Directory -Force $out | Out-Null

$csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path $csc)) { $csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework\v4.0.30319\csc.exe' }
$fx = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319'

& $csc /nologo /target:winexe /optimize+ /codepage:65001 `
  "/out:$(Join-Path $out 'PodpisIzjav.exe')" `
  /reference:System.dll /reference:System.Core.dll /reference:System.Windows.Forms.dll `
  "/reference:$(Join-Path $fx 'System.Web.Extensions.dll')" `
  "/reference:$(Join-Path $fx 'System.Security.dll')" `
  (Join-Path $here 'PodpisIzjav.cs')
if ($LASTEXITCODE -ne 0) { throw "Build failed ($LASTEXITCODE)" }
Get-Item (Join-Path $out 'PodpisIzjav.exe') | Select-Object Name, Length, LastWriteTime
