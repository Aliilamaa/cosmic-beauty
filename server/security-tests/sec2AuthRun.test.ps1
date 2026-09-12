# OFFLINE ONLY. Never dot-source the launcher or evaluate its live try body.
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Assert-Offline([bool]$Condition) {
    if (-not $Condition) { throw 'OFFLINE_ASSERTION_FAILED' }
}

try {
    $Checkpoint = 'PARSE'
    $SourcePath = Join-Path $PSScriptRoot 'sec2AuthRun.ps1'
    $ParseTokens = $null
    $ParseErrors = $null
    $Ast = [Management.Automation.Language.Parser]::ParseFile($SourcePath, [ref]$ParseTokens, [ref]$ParseErrors)
    Assert-Offline ($ParseErrors.Count -eq 0)
    $null = [Management.Automation.Language.Parser]::ParseFile($PSCommandPath, [ref]$ParseTokens, [ref]$ParseErrors)
    Assert-Offline ($ParseErrors.Count -eq 0)

    # Only top-level literal assignments may supply constants; no config/path IO.
    $Checkpoint = 'CONSTANTS'
    $ConstantNames = @('StageSinkTypeDefinition', 'NodeStageBudgets', 'TerminationReserveMilliseconds',
        'OverallLimitMilliseconds', 'ContainmentGraceMilliseconds', 'PostgresShutdownMilliseconds', 'FinalHandoffReserveMilliseconds')
    foreach ($ConstantName in $ConstantNames) {
        $Checkpoint = "CONSTANTS_$ConstantName"
        $Assignment = @($Ast.EndBlock.Statements | Where-Object {
            $_ -is [Management.Automation.Language.AssignmentStatementAst] -and
            $_.Left -is [Management.Automation.Language.VariableExpressionAst] -and
            $_.Left.VariablePath.UserPath -ceq $ConstantName
        })
        Assert-Offline ($Assignment.Count -eq 1)
        $Literal = $Assignment[0].Right.Find({ param($Node)
            $Node -is [Management.Automation.Language.StringConstantExpressionAst] -or
            $Node -is [Management.Automation.Language.ConstantExpressionAst] -or
            $Node -is [Management.Automation.Language.HashtableAst]
        }, $false)
        Assert-Offline ($null -ne $Literal)
        Set-Variable -Name $ConstantName -Value $Literal.SafeGetValue()
    }
    Assert-Offline ($OverallLimitMilliseconds -eq 1440000 -and $ContainmentGraceMilliseconds -eq 35000)
    Assert-Offline ($PostgresShutdownMilliseconds -eq 40000 -and $FinalHandoffReserveMilliseconds -eq 45000)
    $Checkpoint = 'SINK_COMPILE'
    Add-Type -TypeDefinition $StageSinkTypeDefinition

    $Checkpoint = 'FUNCTIONS'
    $FunctionNames = @('New-SanitizedResult', 'Assert-BeforeDeadline', 'Get-RemainingMilliseconds',
        'New-StageException', 'Start-OperationalPhase', 'Complete-OperationalPhase',
        'Wait-BoundedTask', 'Wait-BoundedProcess', 'Complete-SupervisedProcess',
        'Get-PgCtlTimeoutSeconds', 'Release-TerminalStdinState', 'Invoke-NodeChild')
    foreach ($FunctionName in $FunctionNames) {
        $Definition = @($Ast.EndBlock.Statements | Where-Object {
            $_ -is [Management.Automation.Language.FunctionDefinitionAst] -and $_.Name -ceq $FunctionName
        })
        Assert-Offline ($Definition.Count -eq 1)
        . ([scriptblock]::Create($Definition[0].Extent.Text))
    }
    $LiveTry = @($Ast.EndBlock.Statements | Where-Object { $_ -is [Management.Automation.Language.TryStatementAst] })
    Assert-Offline ($LiveTry.Count -eq 1 -and $null -ne $LiveTry[0].Finally)
    $FinallyText = $LiveTry[0].Finally.Extent.Text
    $ShutdownProof = [scriptblock]::Create($FinallyText.Substring(1, $FinallyText.Length - 2))

    $Checkpoint = 'FAKES_COMPILE'
    Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Threading.Tasks;
public sealed class Sec2FakeTask {
    public bool IsCompleted;
    public TaskStatus Status { get { return IsCompleted ? TaskStatus.RanToCompletion : TaskStatus.WaitingForActivation; } }
    public string Result = "{}";
    public int Waits;
    public int Disposals;
    public int Joins;
    public List<int> Bounds = new List<int>();
    public bool Wait(int milliseconds) { Waits++; Bounds.Add(milliseconds); return IsCompleted; }
    public void Dispose() { Disposals++; }
    public void Join() { Joins++; }
}
public sealed class Sec2FakeProcess {
    public bool HasExited;
    public bool ExitOnWait;
    public int ExitCode;
    public int Kills;
    public List<int> Bounds = new List<int>();
    public bool WaitForExit(int milliseconds) { Bounds.Add(milliseconds); if (ExitOnWait) HasExited = true; return HasExited; }
    public void Kill() { Kills++; HasExited = true; }
}
'@
    function Write-StageBytes($Sink, [byte[]]$Bytes) { $Sink.Write($Bytes, 0, $Bytes.Length) }
    function New-FakeChild([string]$OutputMode, [bool]$Exited, [bool]$Drained) {
        $Process = [Sec2FakeProcess]::new()
        $Process.HasExited = $Exited
        $OutputTask = [Sec2FakeTask]::new()
        $ErrorTask = [Sec2FakeTask]::new()
        $OutputTask.IsCompleted = $Drained
        $ErrorTask.IsCompleted = $Drained
        return @{ process = $Process; outputMode = $OutputMode; outputHandlingSafe = $true;
            outputTask = $OutputTask; errorTask = $ErrorTask; stageSink = [Sec2StageSink]::new() }
    }
    [Console]::Out.WriteLine('SEC2 R7 AST isolation and parse: PASS')

    # Compile and exercise the actual sink, including every fragmentation boundary.
    $Checkpoint = 'SINK_TESTS'
    $ExpectedStages = @('NODE_INITIALIZATION', 'APP_CONNECTION', 'APP_IDENTITY', 'MIGRATOR_CONNECTION',
        'MIGRATOR_BOOTSTRAP', 'BASELINE_CONNECTION', 'BASELINE_CAPTURE', 'FIXTURE_CONNECTION',
        'FIXTURE_CREATION', 'APPLICATION_POOL_START', 'SCENARIO_EXECUTION', 'POOL_DRAIN', 'CLEANUP', 'FRESH_VERIFICATION')
    Assert-Offline ($NodeStageBudgets.Count -eq $ExpectedStages.Count)
    foreach ($Stage in $ExpectedStages) {
        Assert-Offline ($NodeStageBudgets.ContainsKey($Stage))
        $Bytes = [Text.Encoding]::ASCII.GetBytes("SEC2_STAGE:$Stage`n")
        for ($Split = 0; $Split -le $Bytes.Length; $Split++) {
            $Sink = [Sec2StageSink]::new()
            $Sink.Write($Bytes, 0, $Split)
            if ($Split -lt $Bytes.Length) { Assert-Offline ($Sink.Stage -ceq '') }
            $Sink.Write($Bytes, $Split, $Bytes.Length - $Split)
            Assert-Offline ($Sink.Stage -ceq $Stage -and $Sink.ReceivedUtcTicks -gt 0)
        }
        $Sink = [Sec2StageSink]::new()
        foreach ($Byte in $Bytes) { Write-StageBytes $Sink ([byte[]]@($Byte)) }
        Assert-Offline ($Sink.Stage -ceq $Stage)
    }
    $Sink = [Sec2StageSink]::new()
    foreach ($Stage in $ExpectedStages) {
        Write-StageBytes $Sink ([Text.Encoding]::ASCII.GetBytes("SEC2_STAGE:$Stage`n"))
        Assert-Offline ($Sink.Stage -ceq $Stage)
    }
    $Receipt = $Sink.ReceivedUtcTicks
    foreach ($Rejected in @("SEC2_STAGE:FRESH_VERIFICATION`n", "SEC2_STAGE:APP_CONNECTION`n",
        "stderr arbitrary`n", "SEC2_STAGE:unknown`n", " SEC2_STAGE:CLEANUP`n",
        "SEC2_STAGE:CLEANUP `n", "SEC2_STAGE:CLEANUP`r`n", ((('x' * 65) + "SEC2_STAGE:CLEANUP`n")))) {
        Write-StageBytes $Sink ([Text.Encoding]::ASCII.GetBytes($Rejected))
        Assert-Offline ($Sink.Stage -ceq 'FRESH_VERIFICATION' -and $Sink.ReceivedUtcTicks -eq $Receipt)
    }
    # Rejection must hold even for a forward valid candidate after malformed bytes.
    foreach ($Rejected in @("SEC2_STAGE:APP_CONNECTION `n", "SEC2_STAGE:APP_CONNECTION`r`n", ('x' * 65 + "`n"), "arbitrary`n")) {
        $Sink = [Sec2StageSink]::new()
        Write-StageBytes $Sink ([Text.Encoding]::ASCII.GetBytes("SEC2_STAGE:NODE_INITIALIZATION`n"))
        $Receipt = $Sink.ReceivedUtcTicks
        Write-StageBytes $Sink ([Text.Encoding]::ASCII.GetBytes($Rejected))
        Assert-Offline ($Sink.Stage -ceq 'NODE_INITIALIZATION' -and $Sink.ReceivedUtcTicks -eq $Receipt)
        Write-StageBytes $Sink ([Text.Encoding]::ASCII.GetBytes("SEC2_STAGE:APP_CONNECTION`n"))
        Assert-Offline ($Sink.Stage -ceq 'APP_CONNECTION')
    }
    $Sink = [Sec2StageSink]::new()
    Write-StageBytes $Sink ([Text.Encoding]::ASCII.GetBytes('x' * 65))
    $PrivateFields = [Reflection.BindingFlags]'Instance,NonPublic'
    $Line = $Sink.GetType().GetField('line', $PrivateFields).GetValue($Sink)
    Assert-Offline ($Line.Length -le 64 -and $Sink.GetType().GetField('dropping', $PrivateFields).GetValue($Sink))
    Write-StageBytes $Sink ([Text.Encoding]::ASCII.GetBytes("SEC2_STAGE:APP_CONNECTION`n"))
    Assert-Offline ($Sink.Stage -ceq '')
    Write-StageBytes $Sink ([Text.Encoding]::ASCII.GetBytes("SEC2_STAGE:APP_CONNECTION`n"))
    Assert-Offline ($Sink.Stage -ceq 'APP_CONNECTION')
    $Sink = [Sec2StageSink]::new()
    Write-StageBytes $Sink ([byte[]]@(255, 83, 69, 67, 50, 95, 83, 84, 65, 71, 69, 58, 65, 80, 80, 95, 67, 79, 78, 78, 69, 67, 84, 73, 79, 78, 10))
    Assert-Offline ($Sink.Stage -ceq '')
    Write-StageBytes $Sink ([Text.Encoding]::ASCII.GetBytes("SEC2_STAGE:APP_CONNECTION`n"))
    Assert-Offline ($Sink.Stage -ceq 'APP_CONNECTION')
    [Console]::Out.WriteLine('SEC2 R7 stage sink: PASS')

    $Checkpoint = 'DRAIN_TESTS'
    $Child = New-FakeChild 'Discard' $true $false
    $Final = [DateTimeOffset]::UtcNow.AddSeconds(2)
    $Status = Complete-SupervisedProcess $Child $Final $Final $false
    Assert-Offline ($Status.exited -and -not $Status.timedOut -and $Status.outputHandlingSafe)
    foreach ($Task in @($Child.outputTask, $Child.errorTask)) {
        Assert-Offline (-not $Task.IsCompleted -and $Task.Waits -eq 0 -and $Task.Disposals -eq 0 -and $Task.Joins -eq 0)
    }
    Assert-Offline ($Child.process.Bounds.Count -eq 0 -and $Child.process.Kills -eq 0)
    foreach ($Drained in @($false, $true)) {
        $Child = New-FakeChild 'Capture' $true $Drained
        $Status = Complete-SupervisedProcess $Child $Final $Final $false
        Assert-Offline ($Status.streamsDrained -eq $Drained -and $Status.timedOut -eq (-not $Drained))
        foreach ($Task in @($Child.outputTask, $Child.errorTask)) {
            foreach ($Bound in $Task.Bounds) { Assert-Offline ($Bound -gt 0 -and $Bound -le 2000) }
        }
    }
    $Child = New-FakeChild 'Capture' $true $false
    $Child.outputTask.IsCompleted = $true
    $Status = Complete-SupervisedProcess $Child $Final $Final $false
    Assert-Offline ($Status.timedOut -and -not $Status.streamsDrained -and $Child.errorTask.Waits -eq 1)
    [Console]::Out.WriteLine('SEC2 R7 discard and protocol supervision: PASS')

    # All launcher startup/IO functions are mocks; no real child is constructed.
    $NodePath = 'offline-fake-node'
    $PgCtlPath = 'offline-fake-pgctl'
    $ClusterData = 'offline-fake-data'
    $StartCalls = [Collections.Generic.List[object]]::new()
    function Start-SupervisedProcess($FileName, $Arguments, $OutputMode, $RedirectInput, $FinalDeadline) {
        Assert-Offline ($FileName -in @($NodePath, $PgCtlPath))
        $StartCalls.Add(@{ file = $FileName; arguments = $Arguments; mode = $OutputMode; deadline = $FinalDeadline })
        return $FakeChild
    }
    function Start-StdinWrite($Child, [byte[]]$Buffer, $LauncherDeadline) {
        $Task = [Sec2FakeTask]::new()
        $Task.IsCompleted = $true
        return @{ writeTask = $Task; buffer = $Buffer; cancellationSource = [Threading.CancellationTokenSource]::new() }
    }
    $Checkpoint = 'NODE_TESTS'
    foreach ($Behavior in @('normal', 'death', 'hang')) {
        $FakeChild = New-FakeChild 'Node' $false $true
        $FakeChild.process.ExitOnWait = $Behavior -ne 'hang'
        $FakeChild.process.ExitCode = $(if ($Behavior -eq 'death') { 1 } else { 0 })
        Write-StageBytes $FakeChild.stageSink ([Text.Encoding]::ASCII.GetBytes("SEC2_STAGE:SCENARIO_EXECUTION`n"))
        $SavedBudget = $NodeStageBudgets.SCENARIO_EXECUTION
        if ($Behavior -eq 'hang') { $NodeStageBudgets.SCENARIO_EXECUTION = 50 }
        $Operational = [DateTimeOffset]::UtcNow.AddSeconds(2)
        $Containment = $Operational.AddSeconds(35)
        $Record = 'offline-fixed-input'
        $Result = Invoke-NodeChild 'offline-fixed-arguments' ([ref]$Record) $Operational $Operational $Containment
        $NodeStageBudgets.SCENARIO_EXECUTION = $SavedBudget
        Assert-Offline ($Result.lastStage -ceq 'SCENARIO_EXECUTION' -and $null -eq $Record)
        Assert-Offline (-not $Result.graceUsed -and -not $Result.containmentUnproven)
        if ($Behavior -eq 'hang') {
            Assert-Offline ($Result.stageTimedOut -ceq 'SCENARIO_EXECUTION' -and $FakeChild.process.Kills -eq 1)
        }
        else {
            Assert-Offline ($null -eq $Result.stageTimedOut -and $FakeChild.process.Kills -eq 0)
            Assert-Offline ($Result.exitCode -eq $FakeChild.process.ExitCode)
        }
        foreach ($Bound in $FakeChild.process.Bounds) { Assert-Offline ($Bound -gt 0 -and $Bound -le 250) }
        Assert-Offline ($StartCalls[$StartCalls.Count - 1].deadline -eq $Containment)
    }
    [Console]::Out.WriteLine('SEC2 R7 Node stage preservation: PASS')

    function Get-IsolatedCandidatePid($Deadline) { return $FakeCandidate }
    function Get-Process($Id, $ErrorAction) { if ($PidPresent) { return [pscustomobject]@{ Id = $Id } } }
    function Test-PidFilePresent($Deadline) { return $PidFilePresentFake }
    function Test-PortAvailable($Deadline) { $Script:ObservedProofDeadline = $Deadline; return -not $PortListening }
    $Checkpoint = 'SHUTDOWN_TESTS'
    foreach ($Failure in @('none', 'wrapper', 'timeout', 'pid', 'pidfile', 'port', 'unsafe-output', 'identity', 'containment')) {
        $StartCalls.Clear()
        $Report = New-SanitizedResult 'NODE_CHILD_FAILED' 'The authentication child process failed'
        $InputObject = $null
        $MigratorPassword = $null
        $ConfigText = $null
        $Config = $null
        $StartupState = 'VERIFIED'
        $CandidatePid = 123
        $FakeCandidate = $(if ($Failure -eq 'identity') { 456 } else { 123 })
        $ForceContainmentUnproven = $false
        $ContainmentGraceUsed = $false
        $CurrentPhaseStarted = $null
        $CurrentPhaseStage = $null
        $CurrentPhaseBudget = 0
        $OperationalDeadline = [DateTimeOffset]::UtcNow.AddSeconds(100)
        if ($Failure -eq 'containment') { $OperationalDeadline = [DateTimeOffset]::UtcNow.AddMilliseconds(-1) }
        $ContainmentDeadline = $OperationalDeadline.AddMilliseconds($ContainmentGraceMilliseconds)
        $FakeChild = New-FakeChild 'Discard' $false $false
        $FakeChild.process.ExitOnWait = $Failure -ne 'timeout'
        $FakeChild.process.ExitCode = $(if ($Failure -eq 'wrapper') { 1 } else { 0 })
        $FakeChild.outputHandlingSafe = $Failure -ne 'unsafe-output'
        $PidPresent = $Failure -eq 'pid'
        $PidFilePresentFake = $Failure -eq 'pidfile'
        $PortListening = $Failure -eq 'port'
        $ObservedProofDeadline = $null
        . $ShutdownProof
        if ($Failure -eq 'identity') { Assert-Offline ($StartCalls.Count -eq 0) }
        else {
            Assert-Offline ($StartCalls.Count -eq 1)
            Assert-Offline ($StartCalls[0].mode -ceq 'Discard' -and $StartCalls[0].arguments -match '^stop .* -m fast -w -t \d+$')
            Assert-Offline ($FakeChild.outputTask.Waits -eq 0 -and $FakeChild.errorTask.Waits -eq 0)
            if ($Failure -eq 'containment') {
                Assert-Offline ($StartCalls[0].deadline -eq $ContainmentDeadline -and $Report.deadline.containmentGraceUsed)
            }
            else {
                Assert-Offline ($StartCalls[0].deadline -eq $StopPhaseDeadline)
                foreach ($Bound in $FakeChild.process.Bounds) { Assert-Offline ($Bound -gt 0 -and $Bound -le 40000) }
                Assert-Offline ($FakeChild.process.Bounds[0] -le 30000)
                Assert-Offline (($StopPhaseDeadline - $StopActionDeadline).TotalMilliseconds -ge 9990)
                if ($Failure -eq 'timeout') { Assert-Offline ($ObservedProofDeadline -eq $ContainmentDeadline) }
            }
        }
        $ExpectedStopped = $Failure -in @('none', 'containment')
        Assert-Offline (($Report.lifecycle.shutdown -ceq 'STOPPED') -eq $ExpectedStopped)
        if (-not $ExpectedStopped) { Assert-Offline ($Report.errors.shutdown.code -ceq 'CONTAINMENT_UNPROVEN') }
    }
    [Console]::Out.WriteLine('SEC2 R7 single-stop shutdown proof: PASS')
    [Console]::Out.WriteLine('SEC2 R7 PowerShell offline behavioral checks: PASS (5 groups)')
    exit 0
}
catch {
    [Console]::Out.WriteLine("SEC2 R7 PowerShell offline behavioral checks: FAIL ($Checkpoint)")
    exit 1
}
