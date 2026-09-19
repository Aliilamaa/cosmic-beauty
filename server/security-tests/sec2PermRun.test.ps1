$ErrorActionPreference = 'Stop'
$Path = Join-Path $PSScriptRoot 'sec2PermRun.ps1'
$Source = Get-Content -LiteralPath $Path -Raw
$Tokens = $null
$ParseErrors = $null
[void][System.Management.Automation.Language.Parser]::ParseFile($Path, [ref]$Tokens, [ref]$ParseErrors)
if ($ParseErrors.Count) { throw "sec2PermRun.ps1 parse failed: $($ParseErrors[0].Message)" }

function Assert-Match([string]$Pattern, [string]$Description) {
    if ($Source -notmatch $Pattern) { throw "Missing $Description" }
}
function Assert-NoMatch([string]$Pattern, [string]$Description) {
    if ($Source -match $Pattern) { throw "Unexpected $Description" }
}

Assert-Match 'Read-Host.+-AsSecureString' 'secure password prompt'
Assert-Match 'Text\.UTF8Encoding.+\$false' 'UTF-8 no-BOM encoding'
Assert-Match 'ReadToEndAsync\(\)' 'concurrent stdout draining'
Assert-Match 'StandardError\.BaseStream\.CopyToAsync' 'concurrent stderr draining'
Assert-Match 'SESSION_ESTABLISHMENT\s*=\s*30000' 'session stage budget'
Assert-Match 'stageTimedOut' 'stage timeout handling'
Assert-Match 'finally\s*\{' 'startup-failure shutdown finally block'
Assert-Match '\$StartupState -eq ''STOPPED''.+\$Report\.outcome -ceq ''PASS''' 'verified shutdown PASS gate'
Assert-Match "cleanup\.state -ceq 'COMMITTED'" 'Node lifecycle PASS invariant'
Assert-Match 'SEC2_PERM_DEADLINE_EPOCH_MILLISECONDS' 'supervisor-owned deadline'
Assert-NoMatch 'FIXTURE_CREATION_TIMEOUT' 'stale C2B fixture timeout branch'
Assert-NoMatch 'authentication child process' 'stale authentication wording'
Assert-NoMatch '(?im)^\s*(git reset|npm run db:|[^#\r\n]*Invoke-[^\r\n]*Recovery)' 'retry, reset, or Recovery execution'

$InvocationCount = ([regex]::Matches($Source, '\$Child\s*=\s*Invoke-NodeChild')).Count
if ($InvocationCount -ne 1) { throw "Expected exactly one Node invocation, found $InvocationCount" }

$Output = & powershell -NoProfile -ExecutionPolicy Bypass -File $Path -Mode Offline
if ($LASTEXITCODE -ne 0) { throw 'Offline Permissions supervisor failed' }
$Result = $Output | ConvertFrom-Json
if ($Result.outcome -cne 'PASS' -or $Result.mode -cne 'SEC2-PERM-OFFLINE') {
    throw 'Offline Permissions result was not PASS'
}

Write-Output 'SEC2 Permissions PowerShell checks: PASS (15 assertions)'
