# One-click build wrapper for Windows PowerShell:
#   .\vscode-extension\scripts\package.ps1
#   .\vscode-extension\scripts\package.ps1 --install
$ErrorActionPreference = 'Stop'
$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
& bun "$ScriptDir\package.ts" @args
exit $LASTEXITCODE
