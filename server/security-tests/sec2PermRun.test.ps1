$ErrorActionPreference = 'Stop'
$Path = Join-Path $PSScriptRoot 'sec2PermRun.ps1'
$Source = Get-Content -LiteralPath $Path -Raw
$Tokens = $null
$ParseErrors = $null
$Ast = [System.Management.Automation.Language.Parser]::ParseFile($Path, [ref]$Tokens, [ref]$ParseErrors)
if ($ParseErrors.Count) { throw "sec2PermRun.ps1 parse failed: $($ParseErrors[0].Message)" }

function Assert-True([bool]$Condition, [string]$Description) {
    if (-not $Condition) { throw $Description }
}
function Assert-Match([string]$Pattern, [string]$Description) {
    Assert-True ($Source -match $Pattern) "Missing $Description"
}
function Assert-NoMatch([string]$Pattern, [string]$Description) {
    Assert-True ($Source -notmatch $Pattern) "Unexpected $Description"
}
function Assert-Throws([scriptblock]$Action, [string]$Pattern) {
    try { & $Action; throw 'Expected controlled failure' }
    catch {
        if ($_.Exception.Message -eq 'Expected controlled failure') { throw }
        Assert-True ($_.Exception.Message -match $Pattern) "Unexpected failure: $($_.Exception.Message)"
    }
}

foreach ($Name in @('Assert-Properties', 'Assert-SupervisionResult', 'ConvertTo-ValidatedNodeReport', 'Get-SafePrimaryError', 'Invoke-ShutdownOnce')) {
    $FunctionAst = $Ast.FindAll({ param($Node) $Node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $Node.Name -ceq $Name }, $true)
    Assert-True ($FunctionAst.Count -eq 1) "Expected one $Name function"
    Invoke-Expression $FunctionAst[0].Extent.Text
}

$ValidChild = [pscustomobject]@{
    output = '{}'; exitCode = 0; graceUsed = $false; terminated = $false
    containmentUnproven = $false; nodeInitializationMarkerReceived = $true
    supervisionFailure = $null; lastStage = 'SCENARIO_EXECUTION'
    stageTimedOut = $null; stageElapsedMs = 17
}
Assert-SupervisionResult $ValidChild
$TimeoutChild = $ValidChild.PSObject.Copy()
$TimeoutChild.stageTimedOut = 'SCENARIO_EXECUTION'
$TimeoutChild.stageElapsedMs = 180000
Assert-SupervisionResult $TimeoutChild
$MissingTiming = $ValidChild.PSObject.Copy()
$MissingTiming.PSObject.Properties.Remove('stageElapsedMs')
Assert-Throws { Assert-SupervisionResult $MissingTiming } 'missing stageElapsedMs'

$ValidReport = [pscustomobject]@{
    schemaVersion = 'sec2-perm-result-v1'; mode = 'SEC2-PERM'; outcome = 'INCONCLUSIVE'
    deadline = [pscustomobject]@{ expired = $false; containmentGraceUsed = $false }
    scenarios = @()
    lifecycle = [pscustomobject]@{
        poolDrained = $true
        cleanup = [pscustomobject]@{ attempted = $true; state = 'COMMITTED'; baselineRestored = $true }
        freshVerification = 'PASS'; shutdown = 'PENDING'; lastStage = 'FRESH_VERIFICATION'; stageResult = 'PASSED'
    }
    errors = [pscustomobject]@{ primary = [pscustomobject]@{ code = 'PRIMARY'; message = 'primary' }; poolDrain = $null; cleanup = $null; freshVerification = $null; shutdown = $null }
}
$Validated = ConvertTo-ValidatedNodeReport $ValidReport 23
Assert-True ($Validated.lifecycle.stageElapsedMs -eq 23) 'PowerShell stage timing was not authoritative'
Assert-True ((Get-SafePrimaryError $Validated).code -ceq 'PRIMARY') 'Primary failure was not preserved'

$ShutdownCalls = 0
$Success = Invoke-ShutdownOnce $true { $script:ShutdownCalls += 1; 'STOPPED' }
Assert-True ($ShutdownCalls -eq 1 -and $Success.invoked -and $Success.result -ceq 'STOPPED') 'successful path did not shut down exactly once'
Assert-True ((Get-SafePrimaryError $Validated).code -ceq 'PRIMARY' -and $Success.result -ceq 'STOPPED') 'successful shutdown did not preserve the primary failure'

$ShutdownCalls = 0
$MalformedStageShutdown = Invoke-ShutdownOnce $true { $script:ShutdownCalls += 1; 'STOPPED' }
Assert-Throws { Assert-SupervisionResult $MissingTiming } 'missing stageElapsedMs'
Assert-True ($ShutdownCalls -eq 1 -and $MalformedStageShutdown.result -ceq 'STOPPED') 'malformed stage evidence bypassed shutdown'

$ShutdownCalls = 0
$MalformedResultShutdown = Invoke-ShutdownOnce $true { $script:ShutdownCalls += 1; 'STOPPED' }
Assert-Throws { ConvertTo-ValidatedNodeReport ([pscustomobject]@{ outcome = 'PASS' }) 1 } 'Node result is missing'
Assert-True ($ShutdownCalls -eq 1 -and $MalformedResultShutdown.result -ceq 'STOPPED') 'result validation bypassed shutdown'

$ShutdownCalls = 0
$JsonShutdown = Invoke-ShutdownOnce $true { $script:ShutdownCalls += 1; 'STOPPED' }
Assert-Throws { '{' | ConvertFrom-Json -ErrorAction Stop } 'Invalid object|Invalid JSON|Unexpected end'
Assert-True ($ShutdownCalls -eq 1 -and $JsonShutdown.result -ceq 'STOPPED') 'JSON processing bypassed shutdown'

$ShutdownCalls = 0
$ShutdownFailed = Invoke-ShutdownOnce $true { $script:ShutdownCalls += 1; throw 'shutdown failed' }
Assert-True ($ShutdownCalls -eq 1 -and $null -ne $ShutdownFailed.failure) 'shutdown failure was not separately captured'
Assert-True ((Get-SafePrimaryError $Validated).code -ceq 'PRIMARY') 'shutdown failure overwrote the primary failure'
Assert-Match 'if \(\$StartupState -ne ''NOT_STARTED''\) \{ \$Report\.outcome = ''INCONCLUSIVE'' \}' 'shutdown-failure INCONCLUSIVE classification'

$ShutdownCalls = 0
$PreStart = Invoke-ShutdownOnce $false { $script:ShutdownCalls += 1 }
Assert-True ($ShutdownCalls -eq 0 -and -not $PreStart.invoked) 'pre-start rejection invoked shutdown'

Assert-Match 'Read-Host.+-AsSecureString' 'secure password prompt'
Assert-Match 'Text\.UTF8Encoding.+\$false' 'UTF-8 no-BOM encoding'
Assert-Match 'ReadToEndAsync\(\)' 'concurrent stdout draining'
Assert-Match 'StandardError\.BaseStream\.CopyToAsync' 'concurrent stderr draining'
Assert-Match 'SESSION_ESTABLISHMENT\s*=\s*30000' 'session stage budget'
Assert-Match 'StopArguments = "stop -D `"\$ClusterData`" -m fast -w -t' 'pg_ctl isolated-data shutdown'
Assert-True ($Source.IndexOf('$ShutdownAttempt = Invoke-ShutdownOnce') -lt $Source.IndexOf("Assert-Properties `$Report")) 'result validation occurs before shutdown protection'
Assert-NoMatch 'FIXTURE_CREATION_TIMEOUT' 'stale C2B fixture timeout branch'
Assert-NoMatch 'authentication child process' 'stale authentication wording'
Assert-NoMatch '(?im)^\s*(git reset|npm run db:|[^#\r\n]*Invoke-[^\r\n]*(Recovery|Fresh)|[^#\r\n]*-Mode\s+(Recovery|Fresh))' 'retry, reset, Recovery, or Fresh execution'

$InvocationCount = ([regex]::Matches($Source, '\$Child\s*=\s*Invoke-NodeChild')).Count
Assert-True ($InvocationCount -eq 1) "Expected exactly one Node invocation, found $InvocationCount"
$ShutdownInvocationCount = ([regex]::Matches($Source, 'Start-SupervisedProcess \$PgCtlPath \$StopArguments')).Count
Assert-True ($ShutdownInvocationCount -eq 1) "Expected exactly one pg_ctl shutdown invocation, found $ShutdownInvocationCount"

$Output = & powershell -NoProfile -ExecutionPolicy Bypass -File $Path -Mode Offline
Assert-True ($LASTEXITCODE -eq 0) 'Offline Permissions supervisor failed'
$Result = $Output | ConvertFrom-Json
Assert-True ($Result.outcome -ceq 'PASS' -and $Result.mode -ceq 'SEC2-PERM-OFFLINE') 'Offline Permissions result was not PASS'

Write-Output 'SEC2 Permissions PowerShell checks: PASS (35 assertions)'
