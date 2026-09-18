# OFFLINE ONLY. Never dot-source the launcher or evaluate its live try body.
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$Script:OfflineAssertionCount = 0

function Assert-Offline([bool]$Condition) {
    $Script:OfflineAssertionCount++
    if (-not $Condition) { throw 'OFFLINE_ASSERTION_FAILED' }
}

try {
    $Checkpoint = 'PARSE'
    $SourcePath = Join-Path $PSScriptRoot 'sec2AuthRun.ps1'
    $SourceText = Get-Content -LiteralPath $SourcePath -Raw
    $ParseTokens = $null
    $ParseErrors = $null
    $Ast = [Management.Automation.Language.Parser]::ParseFile($SourcePath, [ref]$ParseTokens, [ref]$ParseErrors)
    Assert-Offline ($ParseErrors.Count -eq 0)
    $null = [Management.Automation.Language.Parser]::ParseFile($PSCommandPath, [ref]$ParseTokens, [ref]$ParseErrors)
    Assert-Offline ($ParseErrors.Count -eq 0)

    # Only top-level literal assignments may supply constants; no config/path IO.
    $Checkpoint = 'CONSTANTS'
    $ConstantNames = @('StageSinkTypeDefinition', 'NodeStageBudgets', 'TerminationReserveMilliseconds',
        'OverallLimitMilliseconds', 'ContainmentGraceMilliseconds', 'PostgresShutdownMilliseconds',
        'FinalHandoffReserveMilliseconds', 'RecoveryNodeInitializationMilliseconds', 'MaximumConfigBytes',
        'LauncherStdinMilliseconds', 'LivePreflightFailures', 'PowerShellStageFailures')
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
    Assert-Offline ($NodeStageBudgets.NODE_INITIALIZATION -eq 15000 -and $RecoveryNodeInitializationMilliseconds -eq 60000)
    Assert-Offline ($LauncherStdinMilliseconds -eq 10000)
    Assert-Offline ($PowerShellStageFailures.LAUNCHER_STDIN[0] -ceq 'LAUNCHER_STDIN_FAILED' -and
        $PowerShellStageFailures.LAUNCHER_STDIN[1] -ceq 'Launcher input delivery failed')
    $Checkpoint = 'SINK_COMPILE'
    Add-Type -TypeDefinition $StageSinkTypeDefinition

    $Checkpoint = 'FUNCTIONS'
    $FunctionNames = @('New-SanitizedResult', 'Get-NodeInitializationBudget', 'Assert-BeforeDeadline', 'Get-RemainingMilliseconds',
        'New-StageException', 'New-LivePreflightException', 'Start-OperationalPhase', 'Complete-OperationalPhase',
        'Wait-BoundedTask', 'Wait-BoundedProcess', 'Start-SupervisedProcess', 'Complete-SupervisedProcess',
        'Get-PgCtlTimeoutSeconds', 'Invoke-LivePreflight', 'Read-BoundedPrivateConfig',
        'Start-StdinWrite', 'Release-TerminalStdinState', 'Invoke-NodeChild')
    foreach ($FunctionName in $FunctionNames) {
        $Definition = @($Ast.EndBlock.Statements | Where-Object {
            $_ -is [Management.Automation.Language.FunctionDefinitionAst] -and $_.Name -ceq $FunctionName
        })
        Assert-Offline ($Definition.Count -eq 1)
        . ([scriptblock]::Create($Definition[0].Extent.Text))
    }
    Assert-Offline ((Get-NodeInitializationBudget 'Recovery') -eq 60000)
    Assert-Offline ((Get-NodeInitializationBudget 'Live') -eq 15000)
    $RecoveryFallback = New-SanitizedResult 'NODE_CHILD_FAILED' 'The authentication child process failed' 'Recovery'
    $LiveFallback = New-SanitizedResult 'NODE_CHILD_FAILED' 'The authentication child process failed' 'Live'
    Assert-Offline ($RecoveryFallback.mode -ceq 'SEC2-BASELINE-RECOVERY')
    Assert-Offline ($LiveFallback.mode -ceq 'SEC2-C2B')
    Assert-Offline (-not $RecoveryFallback.lifecycle.nodeInitializationMarkerReceived -and
        -not $LiveFallback.lifecycle.nodeInitializationMarkerReceived)
    $RecoveryFallback.lifecycle | Add-Member -NotePropertyName nodeInitializationMarkerReceived -NotePropertyValue $true -Force
    $SerializedFallback = $RecoveryFallback | ConvertTo-Json -Depth 8 | ConvertFrom-Json
    Assert-Offline $SerializedFallback.lifecycle.nodeInitializationMarkerReceived
    Assert-Offline (-not $SourceText.Contains("New-StageException 'LIVE_PREFLIGHT' 'LIVE_PREFLIGHT_DEADLINE_EXPIRED' 'Live preflight exceeded its operational phase budget' 'FAILED'"))
    $LiveTry = @($Ast.EndBlock.Statements | Where-Object { $_ -is [Management.Automation.Language.TryStatementAst] })
    Assert-Offline ($LiveTry.Count -eq 1 -and $null -ne $LiveTry[0].Finally)
    $FinallyText = $LiveTry[0].Finally.Extent.Text
    $ShutdownProof = [scriptblock]::Create($FinallyText.Substring(1, $FinallyText.Length - 2))

    # Mandatory transport-only integration: real Windows redirected pipes, fixed input, no project imports.
    $Checkpoint = 'WINDOWS_LF_PIPE'
    $NodePath = 'C:\Program Files\nodejs\node.exe'
    Assert-Offline (Test-Path -LiteralPath $NodePath -PathType Leaf)
    $PipeHelper = @'
const chunks = [];
let received = false;
process.stdin.on("data", (chunk) => {
  if (received) return;
  chunks.push(Buffer.from(chunk));
  const record = Buffer.concat(chunks);
  const lf = record.indexOf(10);
  if (lf < 0) return;
  received = true;
  if (record.subarray(0, lf).toString("utf8") !== '{"record":true}') process.exit(2);
  process.stderr.write("SEC2_STAGE:NODE_INITIALIZATION\n", () => {
    process.stdout.write('{"transport":"PASS"}\n', () => process.exit(0));
  });
});
process.stdin.on("end", () => { if (!received) process.exit(3); });
'@
    $EncodedPipeHelper = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($PipeHelper))
    $PipeNow = [DateTimeOffset]::UtcNow
    $PipeRecord = '{"record":true}'
    $PipeResult = Invoke-NodeChild "-e `"eval(Buffer.from('$EncodedPipeHelper','base64').toString('utf8'))`"" `
        ([ref]$PipeRecord) 5000 ($PipeNow.AddSeconds(5)) ($PipeNow.AddSeconds(10)) ($PipeNow.AddSeconds(15))
    Assert-Offline ($null -eq $PipeResult.supervisionFailure -and $null -eq $PipeResult.stageTimedOut)
    Assert-Offline ($PipeResult.exitCode -eq 0 -and -not $PipeResult.terminated -and -not $PipeResult.containmentUnproven)
    Assert-Offline ($PipeResult.lastStage -ceq 'NODE_INITIALIZATION' -and $PipeResult.nodeInitializationMarkerReceived)
    Assert-Offline ($null -eq $PipeRecord)
    $PipeOutput = $PipeResult.output | ConvertFrom-Json -ErrorAction Stop
    Assert-Offline ($PipeOutput.transport -ceq 'PASS')
    [Console]::Out.WriteLine('SEC2 R10 Windows LF pipe transport: PASS')

    $Checkpoint = 'FAKES_COMPILE'
    Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Threading;
using System.Threading.Tasks;
public sealed class Sec2FakeTask {
    public bool IsCompleted;
    public TaskStatus CompletionStatus = TaskStatus.RanToCompletion;
    public bool WaitThroughBound;
    public bool CompleteOnSecondWait;
    public bool CompleteAfterBound;
    public bool CancelAfterBound;
    public CancellationTokenSource CancellationSource;
    public TaskStatus Status { get { return IsCompleted ? CompletionStatus : TaskStatus.WaitingForActivation; } }
    public string Result = "{}";
    public int Waits;
    public int Disposals;
    public int Joins;
    public List<int> Bounds = new List<int>();
    public bool Wait(int milliseconds) {
        Waits++;
        Bounds.Add(milliseconds);
        if (!IsCompleted && CompleteOnSecondWait && Waits > 1) { IsCompleted = true; return true; }
        if (!IsCompleted && WaitThroughBound) {
            Thread.Sleep(milliseconds);
            if (CancelAfterBound && CancellationSource != null) CancellationSource.Cancel();
            if (CompleteAfterBound) IsCompleted = true;
        }
        return IsCompleted;
    }
    public void Dispose() { Disposals++; }
    public void Join() { Joins++; }
}
public sealed class Sec2FakeStream {
    public Sec2FakeTask FlushTask;
    public CancellationTokenSource CancellationSource;
    public bool ThrowOnFlush;
    public bool CancelOnFlush;
    public int DelayOnFlushMilliseconds;
    public int Flushes;
    public Sec2FakeTask FlushAsync(CancellationToken token) {
        Flushes++;
        if (DelayOnFlushMilliseconds > 0) Thread.Sleep(DelayOnFlushMilliseconds);
        if (ThrowOnFlush) throw new InvalidOperationException("RAW_FLUSH_SENTINEL");
        if (CancelOnFlush && CancellationSource != null) CancellationSource.Cancel();
        return FlushTask;
    }
}
public sealed class Sec2FakeProcess {
    public bool HasExited;
    public bool ExitOnWait;
    public int ExitCode;
    public int Kills;
    public Sec2FakeTask OutputTask;
    public Sec2FakeTask ErrorTask;
    public List<int> Bounds = new List<int>();
    private void CompleteStreams() {
        if (OutputTask != null && !OutputTask.IsCompleted) OutputTask.IsCompleted = true;
        if (ErrorTask != null && !ErrorTask.IsCompleted) ErrorTask.IsCompleted = true;
    }
    public bool WaitForExit(int milliseconds) {
        Bounds.Add(milliseconds);
        if (ExitOnWait) { HasExited = true; CompleteStreams(); }
        return HasExited;
    }
    public void Kill() { Kills++; HasExited = true; CompleteStreams(); }
}
'@
    function Write-StageBytes($Sink, [byte[]]$Bytes) { $Sink.Write($Bytes, 0, $Bytes.Length) }
    function New-FakeChild([string]$OutputMode, [bool]$Exited, [bool]$Drained) {
        $Process = [Sec2FakeProcess]::new()
        $Process.HasExited = $Exited
        $OutputTask = [Sec2FakeTask]::new()
        $ErrorTask = [Sec2FakeTask]::new()
        $OutputTask.IsCompleted = $Exited -and $Drained
        $ErrorTask.IsCompleted = $Exited -and $Drained
        $Process.OutputTask = $OutputTask
        $Process.ErrorTask = $ErrorTask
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
            Assert-Offline ($Sink.NodeInitializationMarkerReceived -eq ($Stage -ceq 'NODE_INITIALIZATION'))
        }
        $Sink = [Sec2StageSink]::new()
        foreach ($Byte in $Bytes) { Write-StageBytes $Sink ([byte[]]@($Byte)) }
        Assert-Offline ($Sink.Stage -ceq $Stage)
        Assert-Offline ($Sink.NodeInitializationMarkerReceived -eq ($Stage -ceq 'NODE_INITIALIZATION'))
    }
    $Sink = [Sec2StageSink]::new()
    foreach ($Stage in $ExpectedStages) {
        Write-StageBytes $Sink ([Text.Encoding]::ASCII.GetBytes("SEC2_STAGE:$Stage`n"))
        Assert-Offline ($Sink.Stage -ceq $Stage)
        Assert-Offline $Sink.NodeInitializationMarkerReceived
    }
    $Receipt = $Sink.ReceivedUtcTicks
    foreach ($Rejected in @("SEC2_STAGE:FRESH_VERIFICATION`n", "SEC2_STAGE:APP_CONNECTION`n",
        "stderr arbitrary`n", "SEC2_STAGE:unknown`n", " SEC2_STAGE:CLEANUP`n",
        "SEC2_STAGE:CLEANUP `n", "SEC2_STAGE:CLEANUP`r`n", ((('x' * 65) + "SEC2_STAGE:CLEANUP`n")))) {
        Write-StageBytes $Sink ([Text.Encoding]::ASCII.GetBytes($Rejected))
        Assert-Offline ($Sink.Stage -ceq 'FRESH_VERIFICATION' -and $Sink.ReceivedUtcTicks -eq $Receipt)
        Assert-Offline $Sink.NodeInitializationMarkerReceived
    }
    # Rejection must hold even for a forward valid candidate after malformed bytes.
    foreach ($Rejected in @("SEC2_STAGE:APP_CONNECTION `n", "SEC2_STAGE:APP_CONNECTION`r`n", ('x' * 65 + "`n"), "arbitrary`n")) {
        $Sink = [Sec2StageSink]::new()
        Write-StageBytes $Sink ([Text.Encoding]::ASCII.GetBytes("SEC2_STAGE:NODE_INITIALIZATION`n"))
        $Receipt = $Sink.ReceivedUtcTicks
        Write-StageBytes $Sink ([Text.Encoding]::ASCII.GetBytes($Rejected))
        Assert-Offline ($Sink.Stage -ceq 'NODE_INITIALIZATION' -and $Sink.ReceivedUtcTicks -eq $Receipt)
        Assert-Offline $Sink.NodeInitializationMarkerReceived
        Write-StageBytes $Sink ([Text.Encoding]::ASCII.GetBytes("SEC2_STAGE:APP_CONNECTION`n"))
        Assert-Offline ($Sink.Stage -ceq 'APP_CONNECTION' -and $Sink.NodeInitializationMarkerReceived)
    }
    $Sink = [Sec2StageSink]::new()
    Write-StageBytes $Sink ([Text.Encoding]::ASCII.GetBytes('x' * 65))
    $PrivateFields = [Reflection.BindingFlags]'Instance,NonPublic'
    $Line = $Sink.GetType().GetField('line', $PrivateFields).GetValue($Sink)
    Assert-Offline ($Line.Length -le 64 -and $Sink.GetType().GetField('dropping', $PrivateFields).GetValue($Sink))
    Write-StageBytes $Sink ([Text.Encoding]::ASCII.GetBytes("SEC2_STAGE:APP_CONNECTION`n"))
    Assert-Offline ($Sink.Stage -ceq '' -and -not $Sink.NodeInitializationMarkerReceived)
    Write-StageBytes $Sink ([Text.Encoding]::ASCII.GetBytes("SEC2_STAGE:APP_CONNECTION`n"))
    Assert-Offline ($Sink.Stage -ceq 'APP_CONNECTION' -and -not $Sink.NodeInitializationMarkerReceived)
    $Sink = [Sec2StageSink]::new()
    Write-StageBytes $Sink ([byte[]]@(255, 83, 69, 67, 50, 95, 83, 84, 65, 71, 69, 58, 65, 80, 80, 95, 67, 79, 78, 78, 69, 67, 84, 73, 79, 78, 10))
    Assert-Offline ($Sink.Stage -ceq '' -and -not $Sink.NodeInitializationMarkerReceived)
    Write-StageBytes $Sink ([Text.Encoding]::ASCII.GetBytes("SEC2_STAGE:APP_CONNECTION`n"))
    Assert-Offline ($Sink.Stage -ceq 'APP_CONNECTION' -and -not $Sink.NodeInitializationMarkerReceived)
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
    $PowerShellPath = 'offline-fake-powershell'
    $PgCtlPath = 'offline-fake-pgctl'
    $PostgresPath = 'offline-fake-postgres'
    $ConfigPath = 'offline-fake-config'
    $ClusterData = 'offline-fake-data'
    $ExpectedPort = 55432
    $StartCalls = [Collections.Generic.List[object]]::new()
    $StartFailure = $null
    $StdinWriteBehavior = 'success'
    $StdinFlushBehavior = 'success'
    $ObservedStdinState = $null
    $ObservedStdinStream = $null
    function Start-SupervisedProcess($FileName, $Arguments, $OutputMode, $RedirectInput, $FinalDeadline) {
        Assert-Offline ($FileName -in @($NodePath, $PowerShellPath, $PgCtlPath))
        $StartCalls.Add(@{ file = $FileName; arguments = $Arguments; mode = $OutputMode; deadline = $FinalDeadline })
        if ($Script:StartFailure -ceq 'deadline') {
            $Exception = [TimeoutException]::new('RAW_DEADLINE_SENTINEL')
            $Exception.Data['SEC2_DEADLINE_EXPIRED'] = $true
            throw $Exception
        }
        if ($Script:StartFailure -ceq 'raw') { throw 'RAW_SUPERVISOR_SENTINEL' }
        return $FakeChild
    }
    function Start-StdinWrite($Child, [byte[]]$Buffer, $LauncherDeadline) {
        if ($Script:StdinWriteBehavior -ceq 'synchronous-failure') { throw 'RAW_WRITE_SENTINEL' }
        $CancellationSource = [Threading.CancellationTokenSource]::new()
        $WriteTask = [Sec2FakeTask]::new()
        $WriteTask.IsCompleted = $Script:StdinWriteBehavior -notin @('pending', 'pending-deadline', 'deadline-canceled')
        if ($Script:StdinWriteBehavior -in @('faulted', 'faulted-after-deadline')) {
            $WriteTask.CompletionStatus = [Threading.Tasks.TaskStatus]::Faulted
        }
        elseif ($Script:StdinWriteBehavior -in @('canceled', 'requested-canceled', 'deadline-canceled')) {
            $WriteTask.CompletionStatus = [Threading.Tasks.TaskStatus]::Canceled
            if ($Script:StdinWriteBehavior -ceq 'requested-canceled') { $CancellationSource.Cancel() }
            elseif ($Script:StdinWriteBehavior -ceq 'deadline-canceled') {
                $WriteTask.WaitThroughBound = $true
                $WriteTask.CompleteAfterBound = $true
                $WriteTask.CancelAfterBound = $true
                $WriteTask.CancellationSource = $CancellationSource
            }
        }
        elseif ($Script:StdinWriteBehavior -ceq 'pending-deadline') {
            $WriteTask.WaitThroughBound = $true
            $WriteTask.CompleteOnSecondWait = $true
        }

        $FlushTask = [Sec2FakeTask]::new()
        $FlushTask.IsCompleted = $Script:StdinFlushBehavior -notin @('pending', 'pending-deadline', 'deadline-canceled')
        if ($Script:StdinFlushBehavior -in @('faulted', 'faulted-after-deadline')) {
            $FlushTask.CompletionStatus = [Threading.Tasks.TaskStatus]::Faulted
        }
        elseif ($Script:StdinFlushBehavior -in @('canceled', 'requested-canceled', 'deadline-canceled')) {
            $FlushTask.CompletionStatus = [Threading.Tasks.TaskStatus]::Canceled
            if ($Script:StdinFlushBehavior -ceq 'requested-canceled') { $CancellationSource.Cancel() }
            elseif ($Script:StdinFlushBehavior -ceq 'deadline-canceled') {
                $FlushTask.WaitThroughBound = $true
                $FlushTask.CompleteAfterBound = $true
                $FlushTask.CancelAfterBound = $true
                $FlushTask.CancellationSource = $CancellationSource
            }
        }
        elseif ($Script:StdinFlushBehavior -ceq 'pending-deadline') {
            $FlushTask.WaitThroughBound = $true
            $FlushTask.CompleteOnSecondWait = $true
        }
        $Stream = [Sec2FakeStream]::new()
        $Stream.FlushTask = $FlushTask
        $Stream.CancellationSource = $CancellationSource
        $Stream.ThrowOnFlush = $Script:StdinFlushBehavior -ceq 'synchronous-failure'
        $Stream.CancelOnFlush = $false
        $Stream.DelayOnFlushMilliseconds = if ($Script:StdinFlushBehavior -ceq 'faulted-after-deadline') { 150 } else { 0 }
        $State = [ordered]@{
            stream = $Stream
            writeTask = $WriteTask
            flushTask = $null
            cancellationSource = $CancellationSource
            buffer = $Buffer
        }
        $Script:ObservedStdinState = $State
        $Script:ObservedStdinStream = $Stream
        return $State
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
        $Result = Invoke-NodeChild 'offline-fixed-arguments' ([ref]$Record) (Get-NodeInitializationBudget 'Live') $Operational $Operational $Containment
        $NodeStageBudgets.SCENARIO_EXECUTION = $SavedBudget
        Assert-Offline ($Result.lastStage -ceq 'SCENARIO_EXECUTION' -and $null -eq $Record)
        Assert-Offline (-not $Result.nodeInitializationMarkerReceived)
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

    $Checkpoint = 'R8_NODE_INITIALIZATION'
    foreach ($MarkerReceived in @($false, $true)) {
        $FakeChild = New-FakeChild 'Node' $false $true
        if ($MarkerReceived) {
            Write-StageBytes $FakeChild.stageSink ([Text.Encoding]::ASCII.GetBytes("SEC2_STAGE:NODE_INITIALIZATION`n"))
        }
        $Operational = [DateTimeOffset]::UtcNow.AddSeconds(2)
        $Containment = $Operational.AddSeconds(35)
        $Record = 'offline-fixed-input'
        $Result = Invoke-NodeChild 'offline-fixed-arguments' ([ref]$Record) 20 $Operational $Operational $Containment
        Assert-Offline ($Result.stageTimedOut -ceq 'NODE_INITIALIZATION' -and $FakeChild.process.Kills -eq 1)
        Assert-Offline ($Result.nodeInitializationMarkerReceived -eq $MarkerReceived -and $null -eq $Record)
    }
    foreach ($Mode in @('Recovery', 'Live')) {
        $FakeChild = New-FakeChild 'Node' $false $true
        $Operational = [DateTimeOffset]::UtcNow.AddMilliseconds(100)
        $Containment = $Operational.AddSeconds(35)
        $Record = 'offline-fixed-input'
        $StartCount = $StartCalls.Count
        $Result = Invoke-NodeChild 'offline-fixed-arguments' ([ref]$Record) (Get-NodeInitializationBudget $Mode) $Operational $Operational $Containment
        Assert-Offline ($null -eq $Result.stageTimedOut -and $Result.graceUsed)
        Assert-Offline ($FakeChild.process.Kills -eq 1 -and $StartCalls.Count -eq ($StartCount + 1))
        foreach ($Bound in $FakeChild.process.Bounds) { Assert-Offline ($Bound -gt 0 -and $Bound -le 100) }
    }
    Assert-Offline ($ContainmentGraceMilliseconds -eq 35000)
    [Console]::Out.WriteLine('SEC2 R8 mode-aware initialization budgets and operational cap: PASS')

    function Get-OfflineException([scriptblock]$Action) {
        try { & $Action; return $null }
        catch { return $_.Exception }
    }
    $Checkpoint = 'R9_PREFLIGHT_DIAGNOSTICS'
    $ExpectedPreflightCodes = [ordered]@{
        BLOCKED_ENVIRONMENT = 'LIVE_PREFLIGHT_BLOCKED_ENVIRONMENT'
        APPROVED_EXECUTABLE = 'LIVE_PREFLIGHT_APPROVED_EXECUTABLE_UNAVAILABLE'
        CONFIG_FILE = 'LIVE_PREFLIGHT_CONFIG_FILE_REJECTED'
        CONFIG_PERMISSIONS = 'LIVE_PREFLIGHT_CONFIG_PERMISSIONS_REJECTED'
        CONFIG_CONTENT = 'LIVE_PREFLIGHT_CONFIG_CONTENT_REJECTED'
        CLUSTER_PATH = 'LIVE_PREFLIGHT_CLUSTER_PATH_REJECTED'
        EXISTING_PID = 'LIVE_PREFLIGHT_EXISTING_PID'
        PORT_NOT_AVAILABLE = 'LIVE_PREFLIGHT_PORT_NOT_AVAILABLE'
        SUPERVISION = 'LIVE_PREFLIGHT_SUPERVISION_FAILED'
        INTERNAL = 'LIVE_PREFLIGHT_FAILED'
    }
    Assert-Offline ($LivePreflightFailures.Count -eq $ExpectedPreflightCodes.Count)
    foreach ($Reason in $ExpectedPreflightCodes.Keys) {
        $Exception = New-LivePreflightException $Reason
        Assert-Offline ($Exception.Data['SEC2_STAGE'] -ceq 'LIVE_PREFLIGHT')
        Assert-Offline ($Exception.Data['SEC2_CODE'] -ceq $ExpectedPreflightCodes[$Reason])
        Assert-Offline ($Exception.Data['SEC2_RESULT'] -ceq 'FAILED')
        $ExpectedMessage = if ($Reason -ceq 'SUPERVISION') { 'Live preflight probe execution failed' }
            elseif ($Reason -ceq 'INTERNAL') { 'Live preflight failed' }
            else { 'Live preflight rejected execution' }
        Assert-Offline ($Exception.Message -ceq $ExpectedMessage)
        Assert-Offline ($SourceText.Contains("New-LivePreflightException '$Reason'") -or
            $Reason -in @('CONFIG_FILE', 'CLUSTER_PATH'))
    }

    $ProbeReasons = @('CONFIG_FILE', 'APPROVED_EXECUTABLE', 'EXISTING_PID', 'PORT_NOT_AVAILABLE')
    foreach ($Reason in $ProbeReasons) {
        $StartFailure = $null
        $FakeChild = New-FakeChild 'Capture' $true $true
        $FakeChild.process.ExitCode = 1
        $FakeChild.outputTask.Result = "SEC2_PREFLIGHT_REJECTED:$Reason"
        $StartCount = $StartCalls.Count
        $Exception = Get-OfflineException { Invoke-LivePreflight ([DateTimeOffset]::UtcNow.AddSeconds(2)) }
        Assert-Offline ($Exception.Data['SEC2_CODE'] -ceq $ExpectedPreflightCodes[$Reason])
        Assert-Offline ($Exception.Data['SEC2_RESULT'] -ceq 'FAILED' -and $StartCalls.Count -eq ($StartCount + 1))
    }

    # An established predicate or supervisor failure wins even if catch observes an expired clock.
    $FakeChild = New-FakeChild 'Capture' $true $true
    $FakeChild.process.ExitCode = 1
    $FakeChild.outputTask.Result = 'SEC2_PREFLIGHT_REJECTED:CONFIG_FILE'
    $Exception = Get-OfflineException { Invoke-LivePreflight ([DateTimeOffset]::UtcNow.AddMilliseconds(-1)) }
    Assert-Offline ($Exception.Data['SEC2_CODE'] -ceq 'LIVE_PREFLIGHT_CONFIG_FILE_REJECTED')
    Assert-Offline ($Exception.Data['SEC2_RESULT'] -ceq 'FAILED')

    $StartFailure = 'raw'
    $Exception = Get-OfflineException { Invoke-LivePreflight ([DateTimeOffset]::UtcNow.AddMilliseconds(-1)) }
    Assert-Offline ($Exception.Data['SEC2_CODE'] -ceq 'LIVE_PREFLIGHT_SUPERVISION_FAILED')
    Assert-Offline ($Exception.Data['SEC2_RESULT'] -ceq 'FAILED')
    $RawSupervisorException = $Exception
    $StartFailure = $null
    $FakeChild = New-FakeChild 'Capture' $true $true
    $FakeChild.process.ExitCode = 0
    $FakeChild.outputTask.Result = 'RAW_PROTOCOL_SENTINEL'
    $Exception = Get-OfflineException { Invoke-LivePreflight ([DateTimeOffset]::UtcNow.AddMilliseconds(-1)) }
    Assert-Offline ($Exception.Data['SEC2_CODE'] -ceq 'LIVE_PREFLIGHT_SUPERVISION_FAILED')
    $RawProtocolException = $Exception

    $StartFailure = 'deadline'
    $Exception = Get-OfflineException { Invoke-LivePreflight ([DateTimeOffset]::UtcNow.AddSeconds(2)) }
    Assert-Offline ($Exception.Data['SEC2_CODE'] -ceq 'LIVE_PREFLIGHT_DEADLINE_EXPIRED')
    Assert-Offline ($Exception.Data['SEC2_RESULT'] -ceq 'DEADLINE_EXPIRED')
    $RawDeadlineException = $Exception
    $StartFailure = $null

    $FakeChild = New-FakeChild 'Capture' $true $true
    $FakeChild.process.ExitCode = 0
    $FakeChild.outputTask.Result = 'SEC2_PREFLIGHT_OK'
    $StartCount = $StartCalls.Count
    $Exception = Get-OfflineException { Invoke-LivePreflight ([DateTimeOffset]::UtcNow.AddSeconds(2)) }
    Assert-Offline ($null -eq $Exception -and $StartCalls.Count -eq ($StartCount + 1))

    $FakeChild = New-FakeChild 'Capture' $true $true
    $FakeChild.process.ExitCode = 1
    $FakeChild.outputTask.Result = 'SEC2_PREFLIGHT_REJECTED:CONFIG_FILE'
    $Exception = Get-OfflineException { Read-BoundedPrivateConfig ([DateTimeOffset]::UtcNow.AddMilliseconds(-1)) }
    Assert-Offline ($Exception.Data['SEC2_CODE'] -ceq 'LIVE_PREFLIGHT_CONFIG_FILE_REJECTED')
    $StartFailure = 'raw'
    $Exception = Get-OfflineException { Read-BoundedPrivateConfig ([DateTimeOffset]::UtcNow.AddMilliseconds(-1)) }
    Assert-Offline ($Exception.Data['SEC2_CODE'] -ceq 'LIVE_PREFLIGHT_SUPERVISION_FAILED')
    $StartFailure = 'deadline'
    $Exception = Get-OfflineException { Read-BoundedPrivateConfig ([DateTimeOffset]::UtcNow.AddSeconds(2)) }
    Assert-Offline ($Exception.Data['SEC2_CODE'] -ceq 'LIVE_PREFLIGHT_DEADLINE_EXPIRED')
    Assert-Offline ($Exception.Data['SEC2_RESULT'] -ceq 'DEADLINE_EXPIRED')
    $StartFailure = $null

    foreach ($SanitizedException in @($RawSupervisorException, $RawProtocolException, $RawDeadlineException)) {
        $RawReport = New-SanitizedResult ([string]$SanitizedException.Data['SEC2_CODE']) $SanitizedException.Message 'Recovery'
        $RawReport.outcome = 'INCONCLUSIVE'
        $RawReport.lifecycle.lastStage = [string]$SanitizedException.Data['SEC2_STAGE']
        $RawReport.lifecycle.stageResult = [string]$SanitizedException.Data['SEC2_RESULT']
        $SerializedReport = $RawReport | ConvertTo-Json -Depth 8 -Compress
        Assert-Offline ($SerializedReport -notmatch 'RAW_(SUPERVISOR|PROTOCOL|DEADLINE)_SENTINEL')
        Assert-Offline ($SerializedReport -notmatch 'SEC2_PREFLIGHT_REJECTED:')
    }
    [Console]::Out.WriteLine('SEC2 R9 preflight diagnostic classification: PASS')

    $Checkpoint = 'R10_STDIN_AND_STAGE_TRANSPORT'
    function Invoke-OfflineStdinCase(
        [string]$WriteBehavior,
        [string]$FlushBehavior,
        [int]$LauncherMilliseconds
    ) {
        $Script:StdinWriteBehavior = $WriteBehavior
        $Script:StdinFlushBehavior = $FlushBehavior
        $Script:ObservedStdinState = $null
        $Script:ObservedStdinStream = $null
        $Script:FakeChild = New-FakeChild 'Node' $false $true
        $Script:FakeChild.process.ExitOnWait = $true
        $StartedChildren = $StartCalls.Count
        $Now = [DateTimeOffset]::UtcNow
        $Record = 'RAW_PRIVATE_INPUT_SENTINEL'
        $Result = Invoke-NodeChild 'offline-fixed-arguments' ([ref]$Record) 500 `
            ($Now.AddMilliseconds($LauncherMilliseconds)) ($Now.AddSeconds(2)) ($Now.AddSeconds(37))
        return [pscustomobject]@{
            result = $Result
            record = $Record
            child = $Script:FakeChild
            state = $Script:ObservedStdinState
            stream = $Script:ObservedStdinStream
            startCount = $StartCalls.Count - $StartedChildren
        }
    }

    function Assert-StdinClassification($Case, [string]$Code, [string]$Message, [string]$StageResult) {
        Assert-Offline ($Case.result.supervisionFailure.code -ceq $Code)
        Assert-Offline ($Case.result.supervisionFailure.message -ceq $Message)
        Assert-Offline ($Case.result.supervisionFailure.stage -ceq 'LAUNCHER_STDIN')
        Assert-Offline ($Case.result.supervisionFailure.result -ceq $StageResult)
        Assert-Offline ($Case.result.lastStage -ceq 'LAUNCHER_STDIN' -and $null -eq $Case.result.stageTimedOut)
        Assert-Offline ($Case.result.stageElapsedMs -ge 0 -and $Case.result.stageElapsedMs -le $LauncherStdinMilliseconds)
        Assert-Offline ($Case.startCount -eq 1 -and $Case.child.process.Kills -le 1)
        Assert-Offline (-not $Case.result.graceUsed -and -not $Case.result.containmentUnproven)
        Assert-Offline ($null -eq $Case.record)
    }

    $Case = Invoke-OfflineStdinCase 'success' 'success' 500
    Assert-Offline ($null -eq $Case.result.supervisionFailure -and $null -eq $Case.result.stageTimedOut)
    Assert-Offline ($Case.result.exitCode -eq 0 -and $Case.result.lastStage -ceq 'NODE_INITIALIZATION')
    Assert-Offline ($Case.stream.Flushes -eq 1 -and $null -eq $Case.record)
    Assert-Offline ($null -eq $Case.state.buffer -and $null -eq $Case.state.writeTask -and
        $null -eq $Case.state.flushTask -and $null -eq $Case.state.cancellationSource -and $null -eq $Case.state.stream)

    foreach ($Behavior in @('synchronous-failure', 'faulted', 'canceled', 'requested-canceled')) {
        $Case = Invoke-OfflineStdinCase $Behavior 'success' 500
        Assert-StdinClassification $Case 'LAUNCHER_STDIN_FAILED' 'Launcher input delivery failed' 'FAILED'
    }
    $Case = Invoke-OfflineStdinCase 'faulted-after-deadline' 'success' -1
    Assert-StdinClassification $Case 'LAUNCHER_STDIN_FAILED' 'Launcher input delivery failed' 'FAILED'
    $Case = Invoke-OfflineStdinCase 'deadline-canceled' 'success' 30
    Assert-StdinClassification $Case 'LAUNCHER_STDIN_DEADLINE_EXPIRED' 'Launcher input delivery exceeded its operational phase budget' 'DEADLINE_EXPIRED'
    $Case = Invoke-OfflineStdinCase 'pending-deadline' 'success' 30
    Assert-StdinClassification $Case 'LAUNCHER_STDIN_DEADLINE_EXPIRED' 'Launcher input delivery exceeded its operational phase budget' 'DEADLINE_EXPIRED'

    foreach ($Behavior in @('synchronous-failure', 'faulted', 'canceled', 'requested-canceled')) {
        $Case = Invoke-OfflineStdinCase 'success' $Behavior 500
        Assert-StdinClassification $Case 'LAUNCHER_STDIN_FAILED' 'Launcher input delivery failed' 'FAILED'
        Assert-Offline ($Case.stream.Flushes -eq 1)
    }
    $Case = Invoke-OfflineStdinCase 'success' 'faulted-after-deadline' 100
    Assert-StdinClassification $Case 'LAUNCHER_STDIN_FAILED' 'Launcher input delivery failed' 'FAILED'
    Assert-Offline ($Case.stream.Flushes -eq 1)
    $Case = Invoke-OfflineStdinCase 'success' 'deadline-canceled' 30
    Assert-StdinClassification $Case 'LAUNCHER_STDIN_DEADLINE_EXPIRED' 'Launcher input delivery exceeded its operational phase budget' 'DEADLINE_EXPIRED'
    Assert-Offline ($Case.stream.Flushes -eq 1)
    $Case = Invoke-OfflineStdinCase 'success' 'pending-deadline' 30
    Assert-StdinClassification $Case 'LAUNCHER_STDIN_DEADLINE_EXPIRED' 'Launcher input delivery exceeded its operational phase budget' 'DEADLINE_EXPIRED'
    Assert-Offline ($Case.stream.Flushes -eq 1)

    $Script:StdinWriteBehavior = 'success'
    $Script:StdinFlushBehavior = 'success'
    foreach ($TransportStatus in @([Threading.Tasks.TaskStatus]::RanToCompletion,
        [Threading.Tasks.TaskStatus]::Faulted, [Threading.Tasks.TaskStatus]::Canceled)) {
        $Script:FakeChild = New-FakeChild 'Node' $false $true
        Write-StageBytes $Script:FakeChild.stageSink ([Text.Encoding]::ASCII.GetBytes("SEC2_STAGE:APP_CONNECTION`n"))
        $Script:FakeChild.errorTask.IsCompleted = $true
        $Script:FakeChild.errorTask.CompletionStatus = $TransportStatus
        $StartedChildren = $StartCalls.Count
        $Now = [DateTimeOffset]::UtcNow
        $Record = 'RAW_PRIVATE_INPUT_SENTINEL'
        $Result = Invoke-NodeChild 'offline-fixed-arguments' ([ref]$Record) 500 `
            ($Now.AddMilliseconds(500)) ($Now.AddSeconds(2)) ($Now.AddSeconds(37))
        Assert-Offline ($Result.supervisionFailure.code -ceq 'NODE_STAGE_TRANSPORT_FAILED')
        Assert-Offline ($Result.supervisionFailure.message -ceq 'Node lifecycle stage transport failed')
        Assert-Offline ($Result.supervisionFailure.stage -ceq 'APP_CONNECTION' -and
            $Result.supervisionFailure.result -ceq 'FAILED')
        Assert-Offline ($Result.lastStage -ceq 'APP_CONNECTION' -and $null -eq $Result.stageTimedOut)
        Assert-Offline ($StartCalls.Count -eq ($StartedChildren + 1) -and $Script:FakeChild.process.Kills -eq 1)
        Assert-Offline (-not $Result.graceUsed -and -not $Result.containmentUnproven -and $null -eq $Record)
    }

    $NormalTransport = Invoke-OfflineStdinCase 'success' 'success' 500
    Assert-Offline ($null -eq $NormalTransport.result.supervisionFailure -and
        $NormalTransport.result.exitCode -eq 0 -and $NormalTransport.child.process.Kills -eq 0)
    $Script:FakeChild = New-FakeChild 'Node' $false $true
    $SavedInitializationBudget = $NodeStageBudgets.NODE_INITIALIZATION
    $Now = [DateTimeOffset]::UtcNow
    $Record = 'RAW_PRIVATE_INPUT_SENTINEL'
    $TimeoutResult = Invoke-NodeChild 'offline-fixed-arguments' ([ref]$Record) 20 `
        ($Now.AddMilliseconds(500)) ($Now.AddSeconds(2)) ($Now.AddSeconds(37))
    $NodeStageBudgets.NODE_INITIALIZATION = $SavedInitializationBudget
    Assert-Offline ($TimeoutResult.stageTimedOut -ceq 'NODE_INITIALIZATION' -and
        $null -eq $TimeoutResult.supervisionFailure -and $Script:FakeChild.process.Kills -eq 1)

    $SupervisionBranch = $SourceText.IndexOf('if ($null -ne $Child.supervisionFailure)')
    $TimeoutBranch = $SourceText.IndexOf('elseif ($null -ne $Child.stageTimedOut)', $SupervisionBranch)
    Assert-Offline ($SupervisionBranch -ge 0 -and $TimeoutBranch -gt $SupervisionBranch)
    foreach ($Failure in @(
        @{ code = 'LAUNCHER_STDIN_FAILED'; message = 'Launcher input delivery failed'; stage = 'LAUNCHER_STDIN'; result = 'FAILED' },
        @{ code = 'LAUNCHER_STDIN_DEADLINE_EXPIRED'; message = 'Launcher input delivery exceeded its operational phase budget'; stage = 'LAUNCHER_STDIN'; result = 'DEADLINE_EXPIRED' },
        @{ code = 'NODE_STAGE_TRANSPORT_FAILED'; message = 'Node lifecycle stage transport failed'; stage = 'NODE_INITIALIZATION'; result = 'FAILED' }
    )) {
        $SanitizedReport = New-SanitizedResult $Failure.code $Failure.message 'Recovery'
        $SanitizedReport.outcome = 'INCONCLUSIVE'
        $SanitizedReport.lifecycle.lastStage = $Failure.stage
        $SanitizedReport.lifecycle.stageResult = $Failure.result
        $SerializedReport = $SanitizedReport | ConvertTo-Json -Depth 8 -Compress
        Assert-Offline ($SerializedReport -notmatch 'RAW_(PRIVATE_INPUT|WRITE|FLUSH)_SENTINEL')
        Assert-Offline ($SerializedReport -notmatch 'supervisionFailure|offline-fixed|[A-Z]:\\|"pid"')
    }
    [Console]::Out.WriteLine('SEC2 R10 stdin and stage transport classification: PASS')

    function Get-IsolatedCandidatePid($Deadline) { return $FakeCandidate }
    function Get-Process($Id, $ErrorAction) { if ($PidPresent) { return [pscustomobject]@{ Id = $Id } } }
    function Test-PidFilePresent($Deadline) { return $PidFilePresentFake }
    function Test-PortAvailable($Deadline) { $Script:ObservedProofDeadline = $Deadline; return -not $PortListening }
    $Checkpoint = 'SHUTDOWN_TESTS'
    foreach ($Failure in @('none', 'wrapper', 'timeout', 'pid', 'pidfile', 'port', 'unsafe-output', 'identity', 'containment')) {
        $StartCalls.Clear()
        $Report = New-SanitizedResult 'NODE_CHILD_FAILED' 'The authentication child process failed' 'Recovery'
        $Report.lifecycle.lastStage = 'NODE_INITIALIZATION'
        $Report.lifecycle.stageResult = 'DEADLINE_EXPIRED'
        $Report.lifecycle.stageElapsedMs = 60000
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
        Assert-Offline ($Report.lifecycle.lastStage -ceq 'NODE_INITIALIZATION')
        Assert-Offline ($Report.lifecycle.stageResult -ceq 'DEADLINE_EXPIRED' -and $Report.lifecycle.stageElapsedMs -eq 60000)
        if (-not $ExpectedStopped) { Assert-Offline ($Report.errors.shutdown.code -ceq 'CONTAINMENT_UNPROVEN') }
    }

    foreach ($PreflightResult in @('FAILED', 'DEADLINE_EXPIRED')) {
        $StartCalls.Clear()
        $PreflightCode = if ($PreflightResult -ceq 'DEADLINE_EXPIRED') {
            'LIVE_PREFLIGHT_DEADLINE_EXPIRED'
        }
        else { 'LIVE_PREFLIGHT_CONFIG_FILE_REJECTED' }
        $Report = New-SanitizedResult $PreflightCode 'Live preflight rejected execution' 'Recovery'
        $Report.outcome = 'INCONCLUSIVE'
        $Report.lifecycle.lastStage = 'LIVE_PREFLIGHT'
        $Report.lifecycle.stageResult = $PreflightResult
        $InputObject = $null
        $MigratorPassword = $null
        $ConfigText = $null
        $Config = $null
        $StartupState = 'NOT_STARTED'
        $ForceContainmentUnproven = $false
        $ContainmentGraceUsed = $false
        $OperationalDeadline = [DateTimeOffset]::UtcNow.AddSeconds(100)
        $ContainmentDeadline = $OperationalDeadline.AddMilliseconds($ContainmentGraceMilliseconds)
        . $ShutdownProof
        Assert-Offline ($Report.lifecycle.shutdown -ceq 'NOT_STARTED')
        Assert-Offline ($Report.lifecycle.lastStage -ceq 'LIVE_PREFLIGHT' -and
            $Report.lifecycle.stageResult -ceq $PreflightResult)
        Assert-Offline ($StartCalls.Count -eq 0 -and -not $Report.deadline.containmentGraceUsed)
    }

    $StartCalls.Clear()
    $Report = New-SanitizedResult 'NODE_CHILD_FAILED' 'The authentication child process failed' 'Recovery'
    $Report.outcome = 'PASS'
    $InputObject = $null
    $MigratorPassword = $null
    $ConfigText = $null
    $Config = $null
    $StartupState = 'VERIFIED'
    $CandidatePid = 123
    $FakeCandidate = 123
    $ForceContainmentUnproven = $false
    $ContainmentGraceUsed = $false
    $CurrentPhaseStarted = $null
    $CurrentPhaseStage = $null
    $CurrentPhaseBudget = 0
    $OperationalDeadline = [DateTimeOffset]::UtcNow.AddSeconds(100)
    $ContainmentDeadline = $OperationalDeadline.AddMilliseconds($ContainmentGraceMilliseconds)
    $FakeChild = New-FakeChild 'Discard' $false $false
    $FakeChild.process.ExitOnWait = $true
    $PidPresent = $false
    $PidFilePresentFake = $false
    $PortListening = $false
    . $ShutdownProof
    Assert-Offline ($Report.lifecycle.shutdown -ceq 'STOPPED')
    Assert-Offline ($Report.lifecycle.lastStage -ceq 'COMPLETE' -and $Report.lifecycle.stageResult -ceq 'PASS')
    Assert-Offline ($Report.lifecycle.stageElapsedMs -eq 0 -and $StartCalls.Count -eq 1)
    [Console]::Out.WriteLine('SEC2 R7 single-stop shutdown proof: PASS')
    [Console]::Out.WriteLine("SEC2 R10 PowerShell offline behavioral checks: PASS (9 groups, $Script:OfflineAssertionCount assertions)")
    exit 0
}
catch {
    [Console]::Out.WriteLine("SEC2 R10 PowerShell offline behavioral checks: FAIL ($Checkpoint)")
    exit 1
}
