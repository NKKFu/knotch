#!/usr/bin/env bash
# Match the architecture shipped by Knotch on Windows. Run once after Windows setup.
set -euo pipefail
osmates vm exec knotch-win11 --timeout 600 -- powershell.exe -NoProfile -NonInteractive -Command '
  $ErrorActionPreference = "Stop"
  $ProgressPreference = "SilentlyContinue"
  $file = "node-v22.24.0-win-x64.zip"
  $zip = Join-Path $env:TEMP $file
  Invoke-WebRequest -UseBasicParsing "https://nodejs.org/dist/v22.24.0/$file" -OutFile $zip
  if ((Get-FileHash $zip).Hash -ne "4263b6f719b291ceec663d4416100e745429f3981e76eb97d362409e635e3366") { throw "Invalid Node archive" }
  # Extract here so the signed-in desktop user inherits read and execute access.
  Expand-Archive -Path $zip -DestinationPath "C:\Program Files"
  & "C:\Program Files\node-v22.24.0-win-x64\node.exe" -p "process.version"
  exit $LASTEXITCODE
'
osmates vm stop knotch-win11
