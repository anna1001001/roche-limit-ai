function Get-RocheNodeExecutable {
  param(
    [Parameter(Mandatory=$true)][string]$Root,
    [string]$FallbackNode = (Join-Path $env:USERPROFILE '.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe')
  )
  $runtimePath = Join-Path $Root 'data\runtime.json'
  if (Test-Path -LiteralPath $runtimePath) {
    try {
      $runtimeText = Get-Content -LiteralPath $runtimePath -Raw -Encoding UTF8
      if (-not $runtimeText.TrimStart().StartsWith('{')) { throw 'Expected object' }
      $runtime = $runtimeText | ConvertFrom-Json -ErrorAction Stop
    }
    catch { throw 'Roche runtime.json is invalid. Check the local runtime configuration.' }
    if ($null -eq $runtime) { throw 'Roche runtime.json must contain an object.' }
    if ($runtime.PSObject.Properties.Name -contains 'nodeExecutable') {
      $configuredNode = $runtime.nodeExecutable
      if ($configuredNode -isnot [string] -or $configuredNode -notmatch '^(?:[A-Za-z]:[\\/]|\\\\[^\\/]+[\\/][^\\/]+[\\/])') { throw 'Roche Node path must be an absolute path.' }
      if (-not (Test-Path -LiteralPath $configuredNode -PathType Leaf)) { throw 'The configured Roche Node executable is missing.' }
      return $configuredNode
    }
  }
  if (Test-Path -LiteralPath $FallbackNode -PathType Leaf) { return $FallbackNode }
  return (Get-Command node -ErrorAction Stop).Source
}
