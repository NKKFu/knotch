#!/usr/bin/env bash
# Electron's Windows archive extractor links against VCRUNTIME140.dll.
set -euo pipefail
osmates vm exec knotch-win11 --timeout 600 -- powershell.exe -NoProfile -NonInteractive -Command '
  $ErrorActionPreference = "Stop"
  $ProgressPreference = "SilentlyContinue"
  $exe = Join-Path $env:TEMP "vc_redist.x64.exe"
  Invoke-WebRequest -UseBasicParsing https://aka.ms/vc14/vc_redist.x64.exe -OutFile $exe
  $sig = Get-AuthenticodeSignature $exe
  if ($sig.Status -ne "Valid" -or $sig.SignerCertificate.Subject -notmatch "^CN=Microsoft Corporation,") {
    throw "Expected a valid Microsoft signature"
  }
  $result = Start-Process -FilePath $exe -ArgumentList "/install /quiet /norestart" -Wait -PassThru
  if ($result.ExitCode -notin 0,3010) { exit $result.ExitCode }
  Get-Item C:\Windows\System32\vcruntime140.dll
'
