$ErrorActionPreference = 'Stop'
$taskRoot = Split-Path -Parent $PSScriptRoot
$taskUrl = 'http://127.0.0.1:3210/'
$healthUrl = 'http://127.0.0.1:3210/api/access'
$outputLog = Join-Path $taskRoot 'data\server.log'
$errorLog = Join-Path $taskRoot 'data\server-error.log'

function Test-Roche {
  try {
    Invoke-RestMethod $healthUrl -TimeoutSec 2 | Out-Null
    return $true
  } catch {
    return $false
  }
}

try {
  . (Join-Path $PSScriptRoot 'Resolve-RocheNode.ps1')
  $node = Get-RocheNodeExecutable -Root $taskRoot
  if (-not (Test-Roche)) {
    $entry = Join-Path $taskRoot 'server\start.mjs'
    Start-Process -FilePath $node -WindowStyle Hidden -WorkingDirectory $taskRoot -ArgumentList ('"' + $entry + '" --lan') -RedirectStandardOutput $outputLog -RedirectStandardError $errorLog
    $ready = $false
    for ($attempt = 0; $attempt -lt 30; $attempt++) {
      Start-Sleep -Milliseconds 500
      if (Test-Roche) { $ready = $true; break }
    }
    if (-not $ready) { throw "Roche 没有成功启动。错误记录：$errorLog" }
  }
  Start-Process -FilePath $taskUrl
} catch {
  Add-Type -AssemblyName PresentationFramework
  [System.Windows.MessageBox]::Show($_.Exception.Message, 'Roche 启动失败', 'OK', 'Error') | Out-Null
  exit 1
}
