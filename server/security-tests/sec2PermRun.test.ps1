$ErrorActionPreference = 'Stop'
$Path = Join-Path $PSScriptRoot 'sec2PermRun.ps1'
$Source = Get-Content -LiteralPath $Path -Raw
$Tokens = $null
$ParseErrors = $null
$Ast = [System.Management.Automation.Language.Parser]::ParseFile($Path, [ref]$Tokens, [ref]$ParseErrors)
if ($ParseErrors.Count) { throw "sec2PermRun.ps1 parse failed: $($ParseErrors[0].Message)" }
$AssertionCount = 0

function Assert-True([bool]$Condition, [string]$Description) {
    $script:AssertionCount += 1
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

foreach ($Name in @('New-SanitizedResult', 'Assert-Properties', 'Assert-FinalReport', 'Assert-SupervisionResult', 'ConvertTo-ValidatedNodeReport', 'Get-SafePrimaryError', 'Set-NodeInitializationEvidence', 'Invoke-ShutdownOnce')) {
    $FunctionAst = $Ast.FindAll({ param($Node) $Node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $Node.Name -ceq $Name }, $true)
    Assert-True ($FunctionAst.Count -eq 1) "Expected one $Name function"
    Invoke-Expression $FunctionAst[0].Extent.Text
}

$StageSinkAssignment = $Ast.FindAll({
    param($Node)
    $Node -is [System.Management.Automation.Language.AssignmentStatementAst] -and
        $Node.Left.Extent.Text -ceq '$StageSinkTypeDefinition'
}, $true)
Assert-True ($StageSinkAssignment.Count -eq 1) 'Expected one stage-sink type definition'
Invoke-Expression $StageSinkAssignment[0].Extent.Text
Add-Type -TypeDefinition $StageSinkTypeDefinition -Language CSharp
$StageSink = [Sec2PermStageSink]::new()
$MarkerBytes = [Text.Encoding]::UTF8.GetBytes("SEC2_STAGE:NODE_INITIALIZATION`n")
$StageSink.Write($MarkerBytes, 0, $MarkerBytes.Length)
Assert-True ($StageSink.NodeInitializationMarkerReceived -and $StageSink.Stage -ceq 'NODE_INITIALIZATION') 'valid initialization marker was not captured'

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
    target = [pscustomobject]@{ host = '127.0.0.1'; port = 55432; database = 'cosmic_beauty_test' }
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

$Sanitized = New-SanitizedResult 'SUPERVISOR_RESULT_PROCESSING_FAILED' 'The Permissions supervisor could not validate the child result' 'Live'
Assert-FinalReport $Sanitized
Assert-True ((Get-SafePrimaryError $Sanitized).code -ceq 'SUPERVISOR_RESULT_PROCESSING_FAILED') 'supervisor result validation masked its controlled failure'

$RunnerUri = [uri]::new((Resolve-Path (Join-Path $PSScriptRoot 'sec2PermRunner.js')).Path).AbsoluteUri
$RealResultJson = & 'C:\Program Files\nodejs\node.exe' --input-type=module --eval "import { createSanitizedAbortResult } from '$RunnerUri'; console.log(JSON.stringify(createSanitizedAbortResult()));"
Assert-True ($LASTEXITCODE -eq 0) 'real Permissions result constructor failed'
$RealResult = $RealResultJson | ConvertFrom-Json
$RealValidated = ConvertTo-ValidatedNodeReport $RealResult 29
Assert-True ($RealValidated.lifecycle.stageElapsedMs -eq 29) 'real Permissions result shape was rejected'
$RealValidated = ConvertTo-ValidatedNodeReport $RealValidated 30
Assert-True ($RealValidated.lifecycle.stageElapsedMs -eq 30) 'supervisor timing field caused Node schema rejection'
$RealValidated = Set-NodeInitializationEvidence $RealValidated $true
Assert-FinalReport $RealValidated
Assert-True ($RealValidated.lifecycle.nodeInitializationMarkerReceived) 'valid marker and result did not proceed beyond validation'

$MissingMarker = $ValidReport | ConvertTo-Json -Depth 8 | ConvertFrom-Json
$MissingMarker.outcome = 'PASS'
$MissingMarker.errors.primary = $null
$MissingMarker = ConvertTo-ValidatedNodeReport $MissingMarker 31
$MissingMarker = Set-NodeInitializationEvidence $MissingMarker $false
Assert-True ($MissingMarker.outcome -ceq 'INCONCLUSIVE' -and $MissingMarker.errors.primary.code -ceq 'NODE_INITIALIZATION_MARKER_MISSING') 'missing initialization marker did not fail closed'

try {
    $null = '{' | ConvertFrom-Json -ErrorAction Stop
    throw 'Expected malformed JSON rejection'
}
catch {
    if ($_.Exception.Message -eq 'Expected malformed JSON rejection') { throw }
    $MalformedJsonReport = New-SanitizedResult 'SUPERVISOR_RESULT_PROCESSING_FAILED' 'The Permissions supervisor could not validate the child result' 'Live'
}
$MalformedJsonReport = Set-NodeInitializationEvidence $MalformedJsonReport $true
Assert-FinalReport $MalformedJsonReport
Assert-True ($MalformedJsonReport.lifecycle.nodeInitializationMarkerReceived -and $MalformedJsonReport.errors.primary.code -ceq 'SUPERVISOR_RESULT_PROCESSING_FAILED') 'malformed JSON lost marker evidence'

try {
    $null = ConvertTo-ValidatedNodeReport ([pscustomobject]@{ outcome = 'PASS' }) 1
    throw 'Expected malformed result rejection'
}
catch {
    if ($_.Exception.Message -eq 'Expected malformed result rejection') { throw }
    $MalformedShapeReport = New-SanitizedResult 'SUPERVISOR_RESULT_PROCESSING_FAILED' 'The Permissions supervisor could not validate the child result' 'Live'
}
$MalformedShapeReport = Set-NodeInitializationEvidence $MalformedShapeReport $true
Assert-FinalReport $MalformedShapeReport
Assert-True ($MalformedShapeReport.lifecycle.nodeInitializationMarkerReceived -and $MalformedShapeReport.errors.primary.code -ceq 'SUPERVISOR_RESULT_PROCESSING_FAILED') 'malformed result lost marker evidence'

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
Assert-Match '\$InputObject = ConvertTo-Json -Compress @\{' 'owned stdin JSON payload'
Assert-Match 'Invoke-NodeChild "`"\$LauncherPath`" \$NodeMode \$Authorization" \(\[ref\]\$InputObject\)' 'secret-bearing payload passed only by stdin'
Assert-NoMatch 'Invoke-NodeChild[^\r\n]*(\$MigratorPassword|\$ConfigText|SECURITY_TEST_DB_PASSWORD)' 'secret in Node argv'
Assert-Match 'Text\.UTF8Encoding.+\$false' 'UTF-8 no-BOM encoding'
Assert-Match 'ReadToEndAsync\(\)' 'concurrent stdout draining'
Assert-Match 'StandardError\.BaseStream\.CopyToAsync' 'concurrent stderr draining'
Assert-Match 'SESSION_ESTABLISHMENT\s*=\s*30000' 'session stage budget'
Assert-Match 'StopArguments = "stop -D `"\$ClusterData`" -m fast -w -t' 'pg_ctl isolated-data shutdown'
Assert-True ($Source.IndexOf('$ShutdownAttempt = Invoke-ShutdownOnce') -lt $Source.IndexOf('Assert-FinalReport $Report')) 'result validation occurs before shutdown protection'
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

Write-Output "SEC2 Permissions PowerShell checks: PASS ($AssertionCount assertions)"
