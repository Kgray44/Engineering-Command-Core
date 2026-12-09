[CmdletBinding()]
param(
  [Parameter(Mandatory)][ValidateSet('aetherwake','voyagewright')][string]$Application,
  [Parameter(Mandatory)][string]$ProfilePath
)
$ErrorActionPreference='Stop'
$profile=(Get-Content -LiteralPath $ProfilePath -Raw | ConvertFrom-Json)
if ($profile.enabled -ne $true -or $profile.application_id -ne $Application) { throw 'Cloud profile is not enabled for this application.' }
$localProfileDir=Join-Path $env:LOCALAPPDATA 'ECC-StagingWorkers'
$localProfile=Get-Content -LiteralPath (Join-Path $localProfileDir "$Application.json") -Raw | ConvertFrom-Json
if (!$localProfile.worker_mcp_url -or $profile.worker_mcp_url -cne $localProfile.worker_mcp_url) {
  throw 'Cloud relay must use the existing application-scoped Site worker endpoint.'
}
$mutex=[Threading.Mutex]::new($false, "Local\ECC-Staging-Cloud-$Application")
$owns=$false
try {
  try { $owns=$mutex.WaitOne(0) } catch [Threading.AbandonedMutexException] { $owns=$true }
  if (!$owns) { exit 0 }
  $credential=Get-Content -LiteralPath (Join-Path $localProfileDir "$Application.credentials.json") -Raw | ConvertFrom-Json
  $executor=ConvertTo-SecureString -String $credential.executor
  $site=ConvertTo-SecureString -String $credential.site
  $startInfo=[Diagnostics.ProcessStartInfo]::new()
  $startInfo.FileName=(Get-Command node.exe -ErrorAction Stop).Source
  $startInfo.UseShellExecute=$false
  $startInfo.CreateNoWindow=$true
  $startInfo.ArgumentList.Add((Join-Path $PSScriptRoot 'ecc-cloud-worker.mjs'))
  $startInfo.ArgumentList.Add((Resolve-Path -LiteralPath $ProfilePath).Path)
  try {
    $startInfo.Environment['AADS_TASK_WORKER_KEY']=[Net.NetworkCredential]::new('worker',$executor).Password
    $startInfo.Environment['COMMAND_CORE_SITE_SERVICE_TOKEN']=[Net.NetworkCredential]::new('site',$site).Password
    [void]$startInfo.Environment.Remove('AADS_INTEGRATION_PUSH_TOKEN')
    $process=[Diagnostics.Process]::Start($startInfo)
  } finally {
    [void]$startInfo.Environment.Remove('AADS_TASK_WORKER_KEY')
    [void]$startInfo.Environment.Remove('COMMAND_CORE_SITE_SERVICE_TOKEN')
    $executor.Dispose()
    $site.Dispose()
  }
  $process.WaitForExit()
  exit $process.ExitCode
} finally {
  if ($owns) { $mutex.ReleaseMutex() }
  $mutex.Dispose()
}
