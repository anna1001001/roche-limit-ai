param([ValidateSet('A','B')][string]$Account='B')
$ErrorActionPreference='Stop'
function Get-RocheClaudeExecutable([string]$Root) {
  $legacy=Join-Path $env:USERPROFILE '.local\bin\claude.exe'
  $configPath=Join-Path $Root 'data\runtime.json'
  if(-not (Test-Path -LiteralPath $configPath)) { return $legacy }
  $message='Roche data/runtime.json has invalid claudeExecutable. Use an existing absolute file path; no other Claude client was selected.'
  try {
    $raw=Get-Content -LiteralPath $configPath -Raw -Encoding UTF8
    if(-not $raw.TrimStart().StartsWith('{')) { throw $message }
    $config=$raw | ConvertFrom-Json
  } catch { throw $message }
  if($null -eq $config -or $config -isnot [pscustomobject]) { throw $message }
  if($config.PSObject.Properties.Name -notcontains 'claudeExecutable') { return $legacy }
  $executable=$config.claudeExecutable
  if($executable -isnot [string] -or $executable -notmatch '^(?:[a-zA-Z]:[\\/]|\\\\[^\\/]+[\\/][^\\/]+[\\/])' -or $executable -match '[\x00\r\n]' -or -not (Test-Path -LiteralPath $executable -PathType Leaf)) { throw $message }
  return $executable
}
$rocheRoot=Split-Path -Parent $PSScriptRoot
$claudeExecutable=Get-RocheClaudeExecutable -Root $rocheRoot
$env:CLAUDE_CONFIG_DIR=Join-Path $rocheRoot ('data\subscription-profiles\' + $Account)
New-Item -ItemType Directory -Path $env:CLAUDE_CONFIG_DIR -Force | Out-Null
Get-ChildItem Env: | Where-Object { $_.Name -match '^(ANTHROPIC_|AWS_|GOOGLE_|AZURE_|CLAUDE_CODE_USE_|CLAUDE_CODE_OAUTH_TOKEN$)' } | Remove-Item
Write-Host "Sign in to Roche subscription $Account in the official browser page."
$previousUpdates=$env:DISABLE_UPDATES
$previousAutoUpdates=$env:DISABLE_AUTOUPDATER
try {
  $env:DISABLE_UPDATES='1'
  $env:DISABLE_AUTOUPDATER='1'
  & $claudeExecutable --safe-mode --setting-sources= auth login --claudeai
  $claudeExit=$LASTEXITCODE
} finally {
  $env:DISABLE_UPDATES=$previousUpdates
  $env:DISABLE_AUTOUPDATER=$previousAutoUpdates
}
exit $claudeExit
