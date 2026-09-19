[CmdletBinding()]
# SEC2-PERM PowerShell orchestrator -- the Permissions-mode analog of
# sec2AuthRun.ps1. Reuses that script's exact secure-execution pattern
# verbatim (live preflight, migrator-password prompt, stage-timeout watchdog
# via the embedded stage-sink Stream, verified pg_ctl shutdown always
# attempted in a finally block): only the identifiers that must be distinct
# per mode changed (authorization token, environment gate, launcher script,
# result schema/mode labels, Node stage list/budgets, log path). There is no
# Recovery mode here -- Permissions never has one, and Fresh/Recovery both
# stay fully separate authorizations this script never invokes.
param(
    [ValidateSet('Offline', 'Live')]
    [string]$Mode = 'Offline',
    [string]$Authorization = '',
    [ValidateSet('', 'abort', 'inconclusive', 'pass', 'malformed-json', 'missing-marker', 'unknown-stage',
        'truncated-json', 'extra-stderr', 'nonzero', 'malformed-lifecycle', 'crlf')]
    [string]$OfflineContractCase = ''
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$NodePath = 'C:\Program Files\nodejs\node.exe'
$PostgresBin = 'C:\Program Files\PostgreSQL\18\bin'
$PgCtlPath = Join-Path $PostgresBin 'pg_ctl.exe'
$PostgresPath = Join-Path $PostgresBin 'postgres.exe'
$ClusterData = 'C:\Dev\cosmic-beauty-security-postgres\data'
$ClusterLog = 'C:\Dev\cosmic-beauty-security-postgres\log\sec2-perm.log'
$ExpectedPort = 55432
$ServerRoot = Split-Path -Parent $PSScriptRoot
$ConfigPath = Join-Path $ServerRoot '.env.security-test'
$LauncherPath = Join-Path $PSScriptRoot 'sec2PermLauncher.js'
$OverallLimitMilliseconds = 1440000
$ContainmentGraceMilliseconds = 35000
$TerminationReserveMilliseconds = 1000
$LivePreflightMilliseconds = 30000
$PostgresStartMilliseconds = 60000
$PostgresVerificationMilliseconds = 20000
$LauncherStdinMilliseconds = 10000
$PostgresShutdownMilliseconds = 40000
$FinalHandoffReserveMilliseconds = 45000
$MaximumConfigBytes = 65536
$PowerShellPath = Join-Path $PSHOME 'powershell.exe'
$StartupState = 'NOT_STARTED'
$CandidatePid = $null
$NodeProcess = $null
$NodeChildProcessCount = 0
$NodeStageBudgets = @{
    NODE_INITIALIZATION = 15000
    APP_CONNECTION = 15000
    APP_IDENTITY = 30000
    MIGRATOR_CONNECTION = 15000
    MIGRATOR_BOOTSTRAP = 30000
    BASELINE_CONNECTION = 15000
    BASELINE_CAPTURE = 60000
    FIXTURE_CONNECTION = 15000
    FIXTURE_CREATION = 30000
    APPLICATION_POOL_START = 30000
    SESSION_ESTABLISHMENT = 30000
    SCENARIO_EXECUTION = 180000
    POOL_DRAIN = 20000
    CLEANUP = 60000
    FRESH_VERIFICATION = 60000
}
$PowerShellStageFailures = @{
    LIVE_PREFLIGHT = @('LIVE_PREFLIGHT_FAILED', 'Live preflight failed')
    POSTGRES_START = @('POSTGRES_START_FAILED', 'Isolated PostgreSQL startup failed')
    POSTGRES_VERIFY = @('POSTGRES_VERIFICATION_FAILED', 'Isolated PostgreSQL verification failed')
    LAUNCHER_STDIN = @('LAUNCHER_STDIN_FAILED', 'Launcher input delivery failed')
    POSTGRES_SHUTDOWN = @('SHUTDOWN_FAILED', 'Verified isolated-cluster shutdown failed')
}
$LivePreflightFailures = @{
    BLOCKED_ENVIRONMENT = @('LIVE_PREFLIGHT_BLOCKED_ENVIRONMENT', 'Live preflight rejected execution')
    APPROVED_EXECUTABLE = @('LIVE_PREFLIGHT_APPROVED_EXECUTABLE_UNAVAILABLE', 'Live preflight rejected execution')
    CONFIG_FILE = @('LIVE_PREFLIGHT_CONFIG_FILE_REJECTED', 'Live preflight rejected execution')
    CONFIG_PERMISSIONS = @('LIVE_PREFLIGHT_CONFIG_PERMISSIONS_REJECTED', 'Live preflight rejected execution')
    CONFIG_CONTENT = @('LIVE_PREFLIGHT_CONFIG_CONTENT_REJECTED', 'Live preflight rejected execution')
    CLUSTER_PATH = @('LIVE_PREFLIGHT_CLUSTER_PATH_REJECTED', 'Live preflight rejected execution')
    EXISTING_PID = @('LIVE_PREFLIGHT_EXISTING_PID', 'Live preflight rejected execution')
    PORT_NOT_AVAILABLE = @('LIVE_PREFLIGHT_PORT_NOT_AVAILABLE', 'Live preflight rejected execution')
    SUPERVISION = @('LIVE_PREFLIGHT_SUPERVISION_FAILED', 'Live preflight probe execution failed')
    INTERNAL = @('LIVE_PREFLIGHT_FAILED', 'Live preflight failed')
}

$StageSinkTypeDefinition = @'
using System;
using System.Collections.Generic;
using System.IO;
using System.Text;

public sealed class Sec2PermStageSink : Stream
{
    private static readonly string[] Stages = new [] {
        "NODE_INITIALIZATION", "APP_CONNECTION", "APP_IDENTITY",
        "MIGRATOR_CONNECTION", "MIGRATOR_BOOTSTRAP", "BASELINE_CONNECTION",
        "BASELINE_CAPTURE", "FIXTURE_CONNECTION", "FIXTURE_CREATION",
        "APPLICATION_POOL_START", "SESSION_ESTABLISHMENT", "SCENARIO_EXECUTION",
        "POOL_DRAIN", "CLEANUP", "FRESH_VERIFICATION"
    };
    private readonly object gate = new object();
    private readonly StringBuilder line = new StringBuilder(64);
    private int lastIndex = -1;
    private bool dropping;
    private bool nodeInitializationMarkerReceived;
    private string stage = "";
    private long receivedUtcTicks;

    public bool NodeInitializationMarkerReceived { get { lock (gate) { return nodeInitializationMarkerReceived; } } }
    public string Stage { get { lock (gate) { return stage; } } }
    public long ReceivedUtcTicks { get { lock (gate) { return receivedUtcTicks; } } }
    public override bool CanRead { get { return false; } }
    public override bool CanSeek { get { return false; } }
    public override bool CanWrite { get { return true; } }
    public override long Length { get { throw new NotSupportedException(); } }
    public override long Position { get { throw new NotSupportedException(); } set { throw new NotSupportedException(); } }
    public override void Flush() { }
    public override int Read(byte[] buffer, int offset, int count) { throw new NotSupportedException(); }
    public override long Seek(long offset, SeekOrigin origin) { throw new NotSupportedException(); }
    public override void SetLength(long value) { throw new NotSupportedException(); }

    public override void Write(byte[] buffer, int offset, int count)
    {
        lock (gate)
        {
            for (int i = offset; i < offset + count; i++)
            {
                byte value = buffer[i];
                if (value == 10)
                {
                    if (!dropping) Accept(line.ToString());
                    line.Clear();
                    dropping = false;
                    continue;
                }
                if (value == 13) continue;
                if (value > 127 || line.Length >= 64)
                {
                    line.Clear();
                    dropping = true;
                    continue;
                }
                if (!dropping) line.Append((char)value);
            }
        }
    }

    private void Accept(string record)
    {
        const string prefix = "SEC2_STAGE:";
        if (!record.StartsWith(prefix, StringComparison.Ordinal)) return;
        string candidate = record.Substring(prefix.Length);
        int index = Array.IndexOf(Stages, candidate);
        if (index <= lastIndex) return;
        if (index == 0) nodeInitializationMarkerReceived = true;
        lastIndex = index;
        stage = candidate;
        receivedUtcTicks = DateTime.UtcNow.Ticks;
    }
}
'@

$ExpectedConfig = @{
    SECURITY_TEST_MARKER = 'cosmic_beauty_sec1'
    SECURITY_TEST_DB_HOST = '127.0.0.1'
    SECURITY_TEST_DB_PORT = '55432'
    SECURITY_TEST_DB_NAME = 'cosmic_beauty_test'
    SECURITY_TEST_DB_USER = 'cosmic_beauty_test_app'
    SECURITY_TEST_CLUSTER_DATA_DIR = $ClusterData
    SECURITY_TEST_ROOT = 'C:\Dev\cosmic-beauty\.security-test'
    EMAIL_PROVIDER = 'disabled'
    ALLOW_EXTERNAL_NETWORK = 'false'
}
$RequiredKeys = @($ExpectedConfig.Keys) + 'SECURITY_TEST_DB_PASSWORD'

function New-SanitizedResult(
    [string]$Code,
    [string]$Message,
    [ValidateSet('Live')]
    [string]$RequestedMode
) {
    return [ordered]@{
        schemaVersion = 'sec2-perm-result-v1'
        mode = 'SEC2-PERM'
        outcome = 'ABORT'
        target = [ordered]@{ host = '127.0.0.1'; port = 55432; database = 'cosmic_beauty_test' }
        deadline = [ordered]@{ expired = $false; containmentGraceUsed = $false }
        scenarios = @()
        timing = [ordered]@{ classification = 'MANUAL_REVIEW_REQUIRED' }
        lifecycle = [pscustomobject][ordered]@{
            poolDrained = $false
            cleanup = [ordered]@{ attempted = $false; state = 'NOT_STARTED'; baselineRestored = $null }
            freshVerification = 'NOT_RUN'
            shutdown = 'PENDING'
            nodeInitializationMarkerReceived = $false
            lastStage = 'AUTHORIZED'
            stageResult = 'FAILED'
            stageElapsedMs = 0
        }
        errors = [ordered]@{
            primary = [ordered]@{ code = $Code; message = $Message }
            poolDrain = $null
            cleanup = $null
            freshVerification = $null
            shutdown = $null
        }
    }
}

function Assert-Properties($Value, [string[]]$Names, [string]$Description) {
    if ($null -eq $Value) { throw "$Description is missing" }
    $Present = if ($Value -is [Collections.IDictionary]) { @($Value.Keys) } else { @($Value.PSObject.Properties.Name) }
    foreach ($Name in $Names) {
        if ($Present -notcontains $Name) { throw "$Description is missing $Name" }
    }
}

function Assert-FinalReport($Candidate) {
    Assert-Properties $Candidate @('schemaVersion', 'mode', 'outcome', 'deadline', 'lifecycle', 'errors') 'Final report'
    Assert-Properties $Candidate.deadline @('expired', 'containmentGraceUsed') 'Final deadline evidence'
    Assert-Properties $Candidate.lifecycle @('poolDrained', 'cleanup', 'freshVerification', 'shutdown', 'lastStage', 'stageResult', 'stageElapsedMs') 'Final lifecycle evidence'
    Assert-Properties $Candidate.errors @('primary', 'poolDrain', 'cleanup', 'freshVerification', 'shutdown') 'Final error evidence'
}

function Assert-SupervisionResult($Child) {
    Assert-Properties $Child @(
        'output', 'exitCode', 'graceUsed', 'terminated',
        'containmentUnproven', 'nodeInitializationMarkerReceived',
        'supervisionFailure', 'lastStage', 'stageTimedOut', 'stageElapsedMs'
    ) 'Node supervision result'
    if ($Child.stageElapsedMs -isnot [ValueType] -or [int64]$Child.stageElapsedMs -lt 0) {
        throw 'Node supervision result has invalid stageElapsedMs'
    }
}

function ConvertTo-ValidatedNodeReport($Candidate, [int64]$StageElapsedMs) {
    Assert-Properties $Candidate @('schemaVersion', 'mode', 'outcome', 'target', 'deadline', 'scenarios', 'lifecycle', 'errors') 'Node result'
    Assert-Properties $Candidate.target @('host', 'port', 'database') 'Node target evidence'
    Assert-Properties $Candidate.deadline @('expired', 'containmentGraceUsed') 'Node deadline evidence'
    Assert-Properties $Candidate.lifecycle @('poolDrained', 'cleanup', 'freshVerification', 'shutdown', 'lastStage', 'stageResult') 'Node lifecycle evidence'
    Assert-Properties $Candidate.lifecycle.cleanup @('attempted', 'state', 'baselineRestored') 'Node cleanup evidence'
    Assert-Properties $Candidate.errors @('primary', 'poolDrain', 'cleanup', 'freshVerification', 'shutdown') 'Node error evidence'
    if ($Candidate.schemaVersion -cne 'sec2-perm-result-v1' -or $Candidate.mode -cne 'SEC2-PERM' -or
        $Candidate.outcome -cnotin @('PASS', 'FINDING', 'INCONCLUSIVE', 'ABORT')) {
        throw 'Node result identity or outcome is invalid'
    }
    # PowerShell owns stage timing because it observes the stage markers and
    # enforces their deadlines. Node emits names only; never merge two clocks.
    $Candidate.lifecycle | Add-Member -NotePropertyName stageElapsedMs -NotePropertyValue $StageElapsedMs -Force
    return $Candidate
}

function Get-SafePrimaryError($Value) {
    if ($null -eq $Value) { return $null }
    $ReportProperties = if ($Value -is [Collections.IDictionary]) { @($Value.Keys) } else { @($Value.PSObject.Properties.Name) }
    if ($ReportProperties -notcontains 'errors' -or $null -eq $Value.errors) { return $null }
    $ErrorProperties = if ($Value.errors -is [Collections.IDictionary]) { @($Value.errors.Keys) } else { @($Value.errors.PSObject.Properties.Name) }
    if ($ErrorProperties -notcontains 'primary') {
        return $null
    }
    return $Value.errors.primary
}

function Set-NodeInitializationEvidence($Report, [bool]$Received) {
    $Report.lifecycle | Add-Member -NotePropertyName nodeInitializationMarkerReceived -NotePropertyValue $Received -Force
    if (-not $Received -and $Report.outcome -ceq 'PASS') {
        $Report.outcome = 'INCONCLUSIVE'
        $Report.errors.primary = [ordered]@{
            code = 'NODE_INITIALIZATION_MARKER_MISSING'
            message = 'The Permissions child completed without its initialization marker'
        }
    }
    return $Report
}

function ConvertFrom-SupervisedNodeChild($Child) {
    Assert-SupervisionResult $Child
    if ($null -ne $Child.supervisionFailure) {
        $Report = New-SanitizedResult $Child.supervisionFailure.code $Child.supervisionFailure.message 'Live'
        $Report.outcome = 'INCONCLUSIVE'
        $Report.lifecycle.lastStage = $Child.supervisionFailure.stage
        $Report.lifecycle.stageResult = $Child.supervisionFailure.result
        $Report.lifecycle.stageElapsedMs = $Child.stageElapsedMs
    }
    elseif ($null -ne $Child.stageTimedOut) {
        $Report = New-SanitizedResult "$($Child.stageTimedOut)_DEADLINE_EXPIRED" 'A Node lifecycle stage exceeded its operational phase budget' 'Live'
        $Report.outcome = 'INCONCLUSIVE'
        $Report.lifecycle.lastStage = $Child.lastStage
        $Report.lifecycle.stageResult = 'DEADLINE_EXPIRED'
        $Report.lifecycle.stageElapsedMs = $Child.stageElapsedMs
    }
    elseif ($Child.terminated) {
        $Report = New-SanitizedResult 'NODE_CHILD_TERMINATED' 'The Permissions child process was terminated' 'Live'
        $Report.lifecycle.lastStage = $Child.lastStage
        $Report.lifecycle.stageResult = 'FAILED'
        $Report.lifecycle.stageElapsedMs = $Child.stageElapsedMs
    }
    elseif ($Child.exitCode -ne 0) {
        $Report = New-SanitizedResult 'NODE_CHILD_FAILED' 'The Permissions child process failed' 'Live'
        $Report.lifecycle.lastStage = $Child.lastStage
        $Report.lifecycle.stageResult = 'FAILED'
        $Report.lifecycle.stageElapsedMs = $Child.stageElapsedMs
    }
    else {
        try {
            $CandidateReport = $Child.output | ConvertFrom-Json -ErrorAction Stop
            $Report = ConvertTo-ValidatedNodeReport $CandidateReport $Child.stageElapsedMs
        }
        catch {
            $Report = New-SanitizedResult 'SUPERVISOR_RESULT_PROCESSING_FAILED' 'The Permissions supervisor could not validate the child result' 'Live'
            $Report.outcome = 'INCONCLUSIVE'
            $Report.lifecycle.lastStage = $Child.lastStage
            $Report.lifecycle.stageResult = 'FAILED'
            $Report.lifecycle.stageElapsedMs = $Child.stageElapsedMs
        }
    }
    return Set-NodeInitializationEvidence $Report $Child.nodeInitializationMarkerReceived
}

function Test-NodePassEvidence($Report) {
    return $Report.schemaVersion -ceq 'sec2-perm-result-v1' -and
        $Report.mode -ceq 'SEC2-PERM' -and
        $Report.lifecycle.poolDrained -eq $true -and
        $Report.lifecycle.cleanup.state -ceq 'COMMITTED' -and
        $Report.lifecycle.cleanup.baselineRestored -eq $true -and
        $Report.lifecycle.freshVerification -ceq 'PASS' -and
        $Report.lifecycle.nodeInitializationMarkerReceived -eq $true -and
        $Report.deadline.expired -ne $true -and
        $null -eq $Report.errors.primary -and
        $null -eq $Report.errors.poolDrain -and
        $null -eq $Report.errors.cleanup -and
        $null -eq $Report.errors.freshVerification
}

function Invoke-ShutdownOnce([bool]$Required, [scriptblock]$Action) {
    if (-not $Required) {
        return [ordered]@{ invoked = $false; result = $null; failure = $null }
    }
    try {
        return [ordered]@{ invoked = $true; result = (& $Action); failure = $null }
    }
    catch {
        return [ordered]@{ invoked = $true; result = $null; failure = $_ }
    }
}

function Get-NodeInitializationBudget(
    [ValidateSet('Live')]
    [string]$RequestedMode
) {
    return [int]$NodeStageBudgets.NODE_INITIALIZATION
}

function Assert-SupportedLaunch {
    foreach ($Name in [Environment]::GetEnvironmentVariables('Process').Keys) {
        if (($Name -match '^(DB_|TEST_DB_|PG)' -or $Name -in @('DATABASE_URL', 'NODE_OPTIONS', 'NODE_PATH')) -and
            -not [string]::IsNullOrWhiteSpace([Environment]::GetEnvironmentVariable($Name, 'Process'))) {
            throw (New-LivePreflightException 'BLOCKED_ENVIRONMENT')
        }
    }
    if (-not (Test-Path -LiteralPath $NodePath -PathType Leaf)) {
        throw (New-LivePreflightException 'APPROVED_EXECUTABLE')
    }
}

function ConvertFrom-DedicatedConfig([string]$Text) {
    $Config = @{}
    foreach ($SourceLine in ($Text -replace '^\uFEFF', '' -split "`r?`n")) {
        $Line = $SourceLine.Trim()
        if (-not $Line -or $Line.StartsWith('#')) { continue }
        $Separator = $Line.IndexOf('=')
        if ($Separator -lt 1) { throw (New-LivePreflightException 'CONFIG_CONTENT') }
        $Key = $Line.Substring(0, $Separator).Trim()
        $Value = $Line.Substring($Separator + 1).Trim()
        if ($Key -notmatch '^[A-Z][A-Z0-9_]*$' -or $RequiredKeys -notcontains $Key -or $Config.ContainsKey($Key) -or
            [string]::IsNullOrWhiteSpace($Value)) { throw (New-LivePreflightException 'CONFIG_CONTENT') }
        $Config[$Key] = $Value
    }
    foreach ($Key in $RequiredKeys) {
        if (-not $Config.ContainsKey($Key)) { throw (New-LivePreflightException 'CONFIG_CONTENT') }
    }
    foreach ($Entry in $ExpectedConfig.GetEnumerator()) {
        if ($Config[$Entry.Key] -cne $Entry.Value) { throw (New-LivePreflightException 'CONFIG_CONTENT') }
    }
    if ($Config.SECURITY_TEST_DB_PASSWORD.StartsWith('replace_with_')) {
        throw (New-LivePreflightException 'CONFIG_CONTENT')
    }
    return $Config
}

function Assert-NoReparseAncestor(
    [string]$Target,
    [ValidateSet('CONFIG_FILE', 'CLUSTER_PATH')]
    [string]$Reason
) {
    try {
        $Current = [IO.Path]::GetFullPath($Target)
        while ($Current) {
            if (Test-Path -LiteralPath $Current) {
                $Item = Get-Item -LiteralPath $Current -Force
                if (($Item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
                    throw (New-LivePreflightException $Reason)
                }
            }
            $Parent = [IO.Directory]::GetParent($Current)
            if ($null -eq $Parent) { break }
            $Current = $Parent.FullName
        }
    }
    catch {
        if ($_.Exception.Data['SEC2_CODE']) { throw }
        throw (New-LivePreflightException $Reason)
    }
}

function Assert-PrivateConfigAcl([string]$Path) {
    try {
        foreach ($Rule in (Get-Acl -LiteralPath $Path).Access) {
            $Sid = $Rule.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value
            $CanRead = ($Rule.FileSystemRights -band [Security.AccessControl.FileSystemRights]::ReadData) -ne 0
            if ($Rule.AccessControlType -eq 'Allow' -and $CanRead -and $Sid -in @('S-1-1-0', 'S-1-5-11', 'S-1-5-32-545')) {
                throw (New-LivePreflightException 'CONFIG_PERMISSIONS')
            }
        }
    }
    catch {
        if ($_.Exception.Data['SEC2_CODE']) { throw }
        throw (New-LivePreflightException 'CONFIG_PERMISSIONS')
    }
}

function Read-PrivateMigratorPassword {
    $SecurePassword = Read-Host 'Enter cosmic_beauty_test_migrator password' -AsSecureString
    $Pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($SecurePassword)
    try {
        $Password = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($Pointer)
        if ([string]::IsNullOrEmpty($Password)) { throw 'A non-empty migrator password is required.' }
        return $Password
    }
    finally {
        [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($Pointer)
    }
}

function Assert-BeforeDeadline([DateTimeOffset]$Deadline) {
    if ([DateTimeOffset]::UtcNow -ge $Deadline) {
        $Exception = [TimeoutException]::new('The parent deadline expired.')
        $Exception.Data['SEC2_DEADLINE_EXPIRED'] = $true
        throw $Exception
    }
}

function Get-RemainingMilliseconds([DateTimeOffset]$Deadline) {
    return [Math]::Max(0, [int][Math]::Ceiling(($Deadline - [DateTimeOffset]::UtcNow).TotalMilliseconds))
}

function New-StageException([string]$Stage, [string]$Code, [string]$Message, [string]$Result) {
    $Exception = [InvalidOperationException]::new($Message)
    $Exception.Data['SEC2_STAGE'] = $Stage
    $Exception.Data['SEC2_CODE'] = $Code
    $Exception.Data['SEC2_RESULT'] = $Result
    return $Exception
}

function New-LivePreflightException(
    [ValidateSet('BLOCKED_ENVIRONMENT', 'APPROVED_EXECUTABLE', 'CONFIG_FILE', 'CONFIG_PERMISSIONS',
        'CONFIG_CONTENT', 'CLUSTER_PATH', 'EXISTING_PID', 'PORT_NOT_AVAILABLE', 'SUPERVISION', 'INTERNAL')]
    [string]$Reason
) {
    $Failure = $LivePreflightFailures[$Reason]
    return New-StageException 'LIVE_PREFLIGHT' $Failure[0] $Failure[1] 'FAILED'
}

function Start-OperationalPhase(
    [string]$Stage,
    [int]$BudgetMilliseconds,
    [int]$DownstreamReserveMilliseconds,
    [string]$TimeoutCode,
    [string]$TimeoutMessage,
    [DateTimeOffset]$OperationalDeadline
) {
    $Now = [DateTimeOffset]::UtcNow
    $Available = [Math]::Max(0, [int][Math]::Ceiling(($OperationalDeadline - $Now).TotalMilliseconds))
    if ($Available -lt ($BudgetMilliseconds + $DownstreamReserveMilliseconds)) {
        throw (New-StageException $Stage $TimeoutCode $TimeoutMessage 'BUDGET_UNAVAILABLE')
    }
    $Script:CurrentPhaseStage = $Stage
    $Script:CurrentPhaseStarted = $Now
    $Script:CurrentPhaseBudget = $BudgetMilliseconds
    if ($null -ne $Script:Report) {
        $Script:Report.lifecycle.lastStage = $Stage
        $Script:Report.lifecycle.stageResult = 'FAILED'
        $Script:Report.lifecycle.stageElapsedMs = 0
    }
    $Relative = $Now.AddMilliseconds($BudgetMilliseconds)
    $Reserved = $OperationalDeadline.AddMilliseconds(-$DownstreamReserveMilliseconds)
    return $(if ($Relative -lt $Reserved) { $Relative } else { $Reserved })
}

function Complete-OperationalPhase([string]$Result = 'PASS') {
    if ($null -eq $Script:Report -or $null -eq $Script:CurrentPhaseStarted) { return }
    $Elapsed = [Math]::Max(0, [int][Math]::Floor(([DateTimeOffset]::UtcNow - $Script:CurrentPhaseStarted).TotalMilliseconds))
    $Script:Report.lifecycle.lastStage = $Script:CurrentPhaseStage
    $Script:Report.lifecycle.stageResult = $Result
    $Script:Report.lifecycle.stageElapsedMs = [Math]::Min($Script:CurrentPhaseBudget, $Elapsed)
}

function Test-PortAvailable([DateTimeOffset]$Deadline) {
    Assert-BeforeDeadline $Deadline
    $Listeners = [Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners()
    Assert-BeforeDeadline $Deadline
    return -not $Listeners.Where({ $_.Port -eq $ExpectedPort }, 'First')
}

function Test-PidFilePresent([DateTimeOffset]$Deadline) {
    Assert-BeforeDeadline $Deadline
    $Present = Test-Path -LiteralPath (Join-Path $ClusterData 'postmaster.pid') -PathType Leaf
    Assert-BeforeDeadline $Deadline
    return $Present
}

function Get-IsolatedCandidatePid([DateTimeOffset]$Deadline) {
    try {
        Assert-BeforeDeadline $Deadline
        $PidPath = Join-Path $ClusterData 'postmaster.pid'
        $PidExists = Test-Path -LiteralPath $PidPath -PathType Leaf
        Assert-BeforeDeadline $Deadline
        if (-not $PidExists) { return $null }

        Assert-BeforeDeadline $Deadline
        $Lines = @(Get-Content -LiteralPath $PidPath)
        Assert-BeforeDeadline $Deadline
        if ($Lines.Count -lt 6) { return $null }
        $ClusterPid = 0
        if (-not [int]::TryParse($Lines[0], [ref]$ClusterPid)) { return $null }
        if ([IO.Path]::GetFullPath($Lines[1]) -cne [IO.Path]::GetFullPath($ClusterData)) { return $null }
        if ([int]$Lines[3] -ne $ExpectedPort -or $Lines[5] -ne '127.0.0.1') { return $null }
        Assert-BeforeDeadline $Deadline

        $Process = Get-Process -Id $ClusterPid -ErrorAction SilentlyContinue
        Assert-BeforeDeadline $Deadline
        if ($null -eq $Process -or [IO.Path]::GetFullPath($Process.Path) -cne [IO.Path]::GetFullPath($PostgresPath)) { return $null }
        Assert-BeforeDeadline $Deadline
        return $ClusterPid
    }
    catch { return $null }
}

function Wait-BoundedTask($Task, [DateTimeOffset]$Deadline) {
    if ($Task.IsCompleted) { return $true }
    $Remaining = Get-RemainingMilliseconds $Deadline
    if ($Remaining -le 0) { return $false }
    try { $null = $Task.Wait($Remaining) }
    catch {}
    return $Task.IsCompleted
}

function Wait-BoundedProcess($Process, [DateTimeOffset]$Deadline) {
    if ($Process.HasExited) { return $true }
    $Remaining = Get-RemainingMilliseconds $Deadline
    if ($Remaining -le 0) { return $false }
    try { return $Process.WaitForExit($Remaining) }
    catch { return $false }
}

function Start-SupervisedProcess(
    [string]$FileName,
    [string]$Arguments,
    [ValidateSet('Capture', 'Discard', 'Node')]
    [string]$OutputMode,
    [bool]$RedirectInput,
    [DateTimeOffset]$FinalDeadline
) {
    Assert-BeforeDeadline $FinalDeadline
    $StartInfo = [Diagnostics.ProcessStartInfo]::new()
    $StartInfo.FileName = $FileName
    $StartInfo.Arguments = $Arguments
    $StartInfo.UseShellExecute = $false
    $StartInfo.CreateNoWindow = $true
    $StartInfo.RedirectStandardOutput = $true
    $StartInfo.RedirectStandardError = $true
    $StartInfo.RedirectStandardInput = $RedirectInput

    $Process = [Diagnostics.Process]::new()
    $Process.StartInfo = $StartInfo
    # Process.Start builds the StandardInput StreamWriter from Console.InputEncoding and sets
    # AutoFlush on it; that setter flushes immediately, so the encoding's preamble reaches the
    # pipe before any record is written. Under a UTF-8 console code page (chcp 65001) the
    # preamble is a 3-byte BOM, which would prefix the first LF-delimited record and break exact
    # framing. .NET Framework has no StandardInputEncoding, so the writer's encoding can only be
    # chosen by what Console.InputEncoding holds across Start. Swap to a preamble-free encoding
    # for that call and restore it immediately; only done when the host encoding actually carries
    # a preamble, so ordinary code pages are untouched. No retry and no grace period is added:
    # a failure to swap or restore propagates and the launch fails closed.
    $PreviousInputEncoding = [Console]::InputEncoding
    if ($RedirectInput -and $PreviousInputEncoding.GetPreamble().Length -gt 0) {
        try {
            [Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
            $null = $Process.Start()
        }
        finally {
            [Console]::InputEncoding = $PreviousInputEncoding
        }
    }
    else {
        $null = $Process.Start()
    }
    if ($OutputMode -eq 'Node') { $Script:NodeChildProcessCount += 1 }
    $StageSink = if ($OutputMode -eq 'Node') { [Sec2PermStageSink]::new() } else { $null }
    $OutputTask = if ($OutputMode -in @('Capture', 'Node')) {
        $Process.StandardOutput.ReadToEndAsync()
    }
    else {
        $Process.StandardOutput.BaseStream.CopyToAsync([IO.Stream]::Null)
    }
    $ErrorTask = if ($OutputMode -eq 'Node') {
        $Process.StandardError.BaseStream.CopyToAsync($StageSink)
    }
    else {
        $Process.StandardError.BaseStream.CopyToAsync([IO.Stream]::Null)
    }

    return [ordered]@{
        process = $Process
        outputMode = $OutputMode
        outputHandlingSafe = $true
        outputTask = $OutputTask
        errorTask = $ErrorTask
        stageSink = $StageSink
    }
}

function Complete-SupervisedProcess(
    $Child,
    [DateTimeOffset]$PhaseDeadline,
    [DateTimeOffset]$FinalDeadline,
    [bool]$ContinueThroughPhaseDeadline
) {
    $TerminationDeadline = $FinalDeadline.AddMilliseconds(-$TerminationReserveMilliseconds)
    $WaitDeadline = if ($ContinueThroughPhaseDeadline -or $PhaseDeadline -gt $TerminationDeadline) {
        $TerminationDeadline
    }
    else {
        $PhaseDeadline
    }
    $Exited = Wait-BoundedProcess $Child.process $WaitDeadline
    $TimedOut = -not $Exited -or [DateTimeOffset]::UtcNow -ge $PhaseDeadline
    $TerminationRequested = $false
    if (-not $Exited) {
        if ((Get-RemainingMilliseconds $FinalDeadline) -le 0) {
            return [ordered]@{ exited = $false; timedOut = $true; terminated = $false; streamsDrained = $false; outputHandlingSafe = $Child.outputHandlingSafe; exitCode = $null }
        }
        $TerminationRequested = $true
        try { $Child.process.Kill() }
        catch {}
        $Exited = Wait-BoundedProcess $Child.process $FinalDeadline
    }

    $StreamsDrained = $Child.outputMode -eq 'Discard'
    if ($Exited -and $Child.outputMode -ne 'Discard') {
        $OutputDrained = Wait-BoundedTask $Child.outputTask $FinalDeadline
        $ErrorDrained = Wait-BoundedTask $Child.errorTask $FinalDeadline
        $StreamsDrained = $OutputDrained -and $ErrorDrained
    }
    $TimedOut = $TimedOut -or [DateTimeOffset]::UtcNow -ge $PhaseDeadline
    return [ordered]@{
        exited = $Exited
        timedOut = $TimedOut -or ($Child.outputMode -ne 'Discard' -and -not $StreamsDrained)
        terminated = $TerminationRequested
        streamsDrained = $StreamsDrained
        outputHandlingSafe = $Child.outputHandlingSafe
        exitCode = if ($Exited) { $Child.process.ExitCode } else { $null }
    }
}

function Get-PgCtlTimeoutSeconds([DateTimeOffset]$Deadline) {
    $Usable = (Get-RemainingMilliseconds $Deadline) - $TerminationReserveMilliseconds
    if ($Usable -lt 1000) { return 0 }
    return [int][Math]::Floor($Usable / 1000)
}

function Get-VerifiedClusterPid(
    [DateTimeOffset]$OperationalDeadline,
    [DateTimeOffset]$ContainmentDeadline
) {
    $ClusterPid = Get-IsolatedCandidatePid $OperationalDeadline
    if ($null -eq $ClusterPid) { return $null }
    Assert-BeforeDeadline $OperationalDeadline
    $Probe = "`$listeners = @(Get-NetTCPConnection -State Listen -LocalPort $ExpectedPort -ErrorAction SilentlyContinue); if (`$listeners.Count -eq 1 -and `$listeners[0].LocalAddress -eq '127.0.0.1' -and `$listeners[0].OwningProcess -eq $ClusterPid) { 'MATCH' } else { 'NO_MATCH' }"
    $EncodedProbe = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($Probe))
    Assert-BeforeDeadline $OperationalDeadline
    $ProbeChild = Start-SupervisedProcess $PowerShellPath "-NoProfile -NonInteractive -EncodedCommand $EncodedProbe" 'Capture' $false $ContainmentDeadline
    $ProbeStatus = Complete-SupervisedProcess $ProbeChild $OperationalDeadline $ContainmentDeadline $false
    if ($ProbeStatus.timedOut -or $ProbeStatus.exitCode -ne 0 -or -not $ProbeStatus.streamsDrained -or
        $ProbeChild.outputTask.Status -ne [Threading.Tasks.TaskStatus]::RanToCompletion -or
        $ProbeChild.outputTask.Result.Trim() -cne 'MATCH') { return $null }
    return $ClusterPid
}

function Invoke-LivePreflight([DateTimeOffset]$PhaseDeadline) {
    $ConfigLiteral = $ConfigPath.Replace("'", "''")
    $NodeLiteral = $NodePath.Replace("'", "''")
    $PgCtlLiteral = $PgCtlPath.Replace("'", "''")
    $PostgresLiteral = $PostgresPath.Replace("'", "''")
    $PidLiteral = (Join-Path $ClusterData 'postmaster.pid').Replace("'", "''")
    $Probe = @"
`$reason = if (-not (Test-Path -LiteralPath '$ConfigLiteral' -PathType Leaf) -or
    (Get-Item -LiteralPath '$ConfigLiteral').Length -gt $MaximumConfigBytes) { 'CONFIG_FILE' }
elseif (-not (Test-Path -LiteralPath '$NodeLiteral' -PathType Leaf) -or
    -not (Test-Path -LiteralPath '$PgCtlLiteral' -PathType Leaf) -or
    -not (Test-Path -LiteralPath '$PostgresLiteral' -PathType Leaf)) { 'APPROVED_EXECUTABLE' }
elseif (Test-Path -LiteralPath '$PidLiteral' -PathType Leaf) { 'EXISTING_PID' }
elseif ([Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners().Where({ `$_.Port -eq $ExpectedPort }, 'First')) { 'PORT_NOT_AVAILABLE' }
else { `$null }
if (`$null -eq `$reason) { [Console]::Out.Write('SEC2_PREFLIGHT_OK') }
else { [Console]::Out.Write("SEC2_PREFLIGHT_REJECTED:`$reason"); exit 1 }
"@
    $EncodedProbe = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($Probe))
    try {
        $Child = Start-SupervisedProcess $PowerShellPath "-NoProfile -NonInteractive -EncodedCommand $EncodedProbe" 'Capture' $false $PhaseDeadline
        $Status = Complete-SupervisedProcess $Child $PhaseDeadline $PhaseDeadline $false
    }
    catch {
        if ($_.Exception.Data['SEC2_DEADLINE_EXPIRED']) {
            throw (New-StageException 'LIVE_PREFLIGHT' 'LIVE_PREFLIGHT_DEADLINE_EXPIRED' 'Live preflight exceeded its operational phase budget' 'DEADLINE_EXPIRED')
        }
        throw (New-LivePreflightException 'SUPERVISION')
    }

    $OutputReady = $Status.exited -and $Status.streamsDrained -and
        $Child.outputTask.Status -eq [Threading.Tasks.TaskStatus]::RanToCompletion
    if ($OutputReady) {
        $Output = $Child.outputTask.Result
        if ($Status.exitCode -eq 1 -and
            $Output -cmatch '^SEC2_PREFLIGHT_REJECTED:(CONFIG_FILE|APPROVED_EXECUTABLE|EXISTING_PID|PORT_NOT_AVAILABLE)\z') {
            throw (New-LivePreflightException $Matches[1])
        }
        if ($Status.exitCode -eq 0 -and $Output -ceq 'SEC2_PREFLIGHT_OK') {
            if (-not $Status.timedOut) { return }
            if ([DateTimeOffset]::UtcNow -ge $PhaseDeadline) {
                throw (New-StageException 'LIVE_PREFLIGHT' 'LIVE_PREFLIGHT_DEADLINE_EXPIRED' 'Live preflight exceeded its operational phase budget' 'DEADLINE_EXPIRED')
            }
        }
        throw (New-LivePreflightException 'SUPERVISION')
    }
    if (($Status.terminated -or -not $Status.exited) -and [DateTimeOffset]::UtcNow -ge $PhaseDeadline) {
        throw (New-StageException 'LIVE_PREFLIGHT' 'LIVE_PREFLIGHT_DEADLINE_EXPIRED' 'Live preflight exceeded its operational phase budget' 'DEADLINE_EXPIRED')
    }
    throw (New-LivePreflightException 'SUPERVISION')
}

function Read-BoundedPrivateConfig([DateTimeOffset]$PhaseDeadline) {
    $ConfigLiteral = $ConfigPath.Replace("'", "''")
    $Probe = @"
`$ErrorActionPreference = 'Stop'
try {
    `$item = Get-Item -LiteralPath '$ConfigLiteral' -Force
    if (`$item.Length -le 0 -or `$item.Length -gt $MaximumConfigBytes) { throw 'rejected' }
    `$encoding = [Text.UTF8Encoding]::new(`$false, `$true)
    `$content = [IO.File]::ReadAllText('$ConfigLiteral', `$encoding)
    if (`$encoding.GetByteCount(`$content) -gt $MaximumConfigBytes) { throw 'rejected' }
    [Console]::Out.Write(`$content)
}
catch {
    [Console]::Out.Write('SEC2_PREFLIGHT_REJECTED:CONFIG_FILE')
    exit 1
}
"@
    $EncodedProbe = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($Probe))
    try {
        $Child = Start-SupervisedProcess $PowerShellPath "-NoProfile -NonInteractive -EncodedCommand $EncodedProbe" 'Capture' $false $PhaseDeadline
        $Status = Complete-SupervisedProcess $Child $PhaseDeadline $PhaseDeadline $false
    }
    catch {
        if ($_.Exception.Data['SEC2_DEADLINE_EXPIRED']) {
            throw (New-StageException 'LIVE_PREFLIGHT' 'LIVE_PREFLIGHT_DEADLINE_EXPIRED' 'Live preflight exceeded its operational phase budget' 'DEADLINE_EXPIRED')
        }
        throw (New-LivePreflightException 'SUPERVISION')
    }

    $OutputReady = $Status.exited -and $Status.streamsDrained -and
        $Child.outputTask.Status -eq [Threading.Tasks.TaskStatus]::RanToCompletion
    if ($OutputReady -and $Status.exitCode -eq 1 -and
        $Child.outputTask.Result -ceq 'SEC2_PREFLIGHT_REJECTED:CONFIG_FILE') {
        throw (New-LivePreflightException 'CONFIG_FILE')
    }
    if (-not $OutputReady -or $Status.exitCode -ne 0) {
        if (($Status.terminated -or -not $Status.exited) -and [DateTimeOffset]::UtcNow -ge $PhaseDeadline) {
            throw (New-StageException 'LIVE_PREFLIGHT' 'LIVE_PREFLIGHT_DEADLINE_EXPIRED' 'Live preflight exceeded its operational phase budget' 'DEADLINE_EXPIRED')
        }
        throw (New-LivePreflightException 'SUPERVISION')
    }
    if ($Status.timedOut) {
        if ([DateTimeOffset]::UtcNow -ge $PhaseDeadline) {
            throw (New-StageException 'LIVE_PREFLIGHT' 'LIVE_PREFLIGHT_DEADLINE_EXPIRED' 'Live preflight exceeded its operational phase budget' 'DEADLINE_EXPIRED')
        }
        throw (New-LivePreflightException 'SUPERVISION')
    }
    $Content = $Child.outputTask.Result
    if ([string]::IsNullOrWhiteSpace($Content) -or [Text.Encoding]::UTF8.GetByteCount($Content) -gt $MaximumConfigBytes) {
        throw (New-LivePreflightException 'CONFIG_FILE')
    }
    return $Content
}

function Start-StdinWrite($Child, [byte[]]$Buffer, [DateTimeOffset]$LauncherDeadline) {
    Assert-BeforeDeadline $LauncherDeadline
    $CancellationSource = [Threading.CancellationTokenSource]::new()
    $InputStream = $Child.process.StandardInput.BaseStream
    $Remaining = Get-RemainingMilliseconds $LauncherDeadline
    if ($Remaining -le 0) {
        $CancellationSource.Dispose()
        [Array]::Clear($Buffer, 0, $Buffer.Length)
        throw 'The parent deadline expired.'
    }
    $CancellationSource.CancelAfter($Remaining)
    try {
        $WriteTask = $Child.process.StandardInput.BaseStream.WriteAsync(
            $Buffer,
            0,
            $Buffer.Length,
            $CancellationSource.Token
        )
    }
    catch {
        $CancellationSource.Dispose()
        [Array]::Clear($Buffer, 0, $Buffer.Length)
        throw 'Launcher input delivery failed.'
    }
    return [ordered]@{
        stream = $InputStream
        writeTask = $WriteTask
        flushTask = $null
        cancellationSource = $CancellationSource
        buffer = $Buffer
    }
}

function Release-TerminalStdinState($State) {
    if ($null -eq $State -or -not $State.writeTask.IsCompleted) { return $false }
    if ($null -ne $State.flushTask -and -not $State.flushTask.IsCompleted) { return $false }
    if ($null -ne $State.buffer) { [Array]::Clear($State.buffer, 0, $State.buffer.Length) }
    $State.buffer = $null
    $State.cancellationSource.Dispose()
    $State.cancellationSource = $null
    $State.writeTask = $null
    $State.flushTask = $null
    $State.stream = $null
    return $true
}

function Invoke-NodeChild(
    [string]$Arguments,
    [ref]$StandardInputReference,
    [int]$NodeInitializationBudgetMilliseconds,
    [DateTimeOffset]$LauncherDeadline,
    [DateTimeOffset]$OperationalDeadline,
    [DateTimeOffset]$ContainmentDeadline
) {
    Assert-BeforeDeadline $OperationalDeadline
    $EffectiveNodeStageBudgets = $NodeStageBudgets.Clone()
    $EffectiveNodeStageBudgets.NODE_INITIALIZATION = $NodeInitializationBudgetMilliseconds
    $Child = Start-SupervisedProcess $NodePath $Arguments 'Node' $true $ContainmentDeadline
    $InputBytes = $null
    $StdinState = $null
    $SupervisionFailure = $null
    try {
        $InputBytes = [Text.Encoding]::UTF8.GetBytes($StandardInputReference.Value + "`n")
        $StdinState = Start-StdinWrite $Child $InputBytes $LauncherDeadline
        $InputBytes = $null
        $StandardInputReference.Value = $null
    }
    catch {
        if ($null -ne $InputBytes) { [Array]::Clear($InputBytes, 0, $InputBytes.Length) }
        $InputBytes = $null
        $StandardInputReference.Value = $null
        $SupervisionFailure = [ordered]@{
            code = 'LAUNCHER_STDIN_FAILED'
            message = 'Launcher input delivery failed'
            stage = 'LAUNCHER_STDIN'
            result = 'FAILED'
        }
    }

    if ($null -eq $SupervisionFailure) {
        $WriteTerminal = Wait-BoundedTask $StdinState.writeTask $LauncherDeadline
        $WriteStatus = $StdinState.writeTask.Status
        $LauncherDeadlineReached = [DateTimeOffset]::UtcNow -ge $LauncherDeadline
        $SupervisorDeadlineCancellation = $WriteStatus -eq [Threading.Tasks.TaskStatus]::Canceled -and
            $StdinState.cancellationSource.IsCancellationRequested -and $LauncherDeadlineReached
        $WriteSucceeded = $WriteTerminal -and $WriteStatus -eq [Threading.Tasks.TaskStatus]::RanToCompletion
        if (-not $WriteSucceeded) {
            $DeadlineExpired = (-not $WriteTerminal -and $LauncherDeadlineReached) -or $SupervisorDeadlineCancellation
            $SupervisionFailure = if ($DeadlineExpired) {
                [ordered]@{
                    code = 'LAUNCHER_STDIN_DEADLINE_EXPIRED'
                    message = 'Launcher input delivery exceeded its operational phase budget'
                    stage = 'LAUNCHER_STDIN'
                    result = 'DEADLINE_EXPIRED'
                }
            }
            else {
                [ordered]@{
                    code = 'LAUNCHER_STDIN_FAILED'
                    message = 'Launcher input delivery failed'
                    stage = 'LAUNCHER_STDIN'
                    result = 'FAILED'
                }
            }
        }
        else {
            [Array]::Clear($StdinState.buffer, 0, $StdinState.buffer.Length)
            $StdinState.buffer = $null
            if ([DateTimeOffset]::UtcNow -ge $LauncherDeadline) {
                $SupervisionFailure = [ordered]@{
                    code = 'LAUNCHER_STDIN_DEADLINE_EXPIRED'
                    message = 'Launcher input delivery exceeded its operational phase budget'
                    stage = 'LAUNCHER_STDIN'
                    result = 'DEADLINE_EXPIRED'
                }
            }
            else {
                try {
                    $StdinState.flushTask = $StdinState.stream.FlushAsync($StdinState.cancellationSource.Token)
                }
                catch {
                    $SupervisionFailure = [ordered]@{
                        code = 'LAUNCHER_STDIN_FAILED'
                        message = 'Launcher input delivery failed'
                        stage = 'LAUNCHER_STDIN'
                        result = 'FAILED'
                    }
                }
            }
        }
    }

    if ($null -eq $SupervisionFailure -and $null -ne $StdinState.flushTask) {
        $FlushTerminal = Wait-BoundedTask $StdinState.flushTask $LauncherDeadline
        $FlushStatus = $StdinState.flushTask.Status
        $LauncherDeadlineReached = [DateTimeOffset]::UtcNow -ge $LauncherDeadline
        $SupervisorDeadlineCancellation = $FlushStatus -eq [Threading.Tasks.TaskStatus]::Canceled -and
            $StdinState.cancellationSource.IsCancellationRequested -and $LauncherDeadlineReached
        $FlushSucceeded = $FlushTerminal -and $FlushStatus -eq [Threading.Tasks.TaskStatus]::RanToCompletion
        if (-not $FlushSucceeded) {
            $DeadlineExpired = (-not $FlushTerminal -and $LauncherDeadlineReached) -or $SupervisorDeadlineCancellation
            $SupervisionFailure = if ($DeadlineExpired) {
                [ordered]@{
                    code = 'LAUNCHER_STDIN_DEADLINE_EXPIRED'
                    message = 'Launcher input delivery exceeded its operational phase budget'
                    stage = 'LAUNCHER_STDIN'
                    result = 'DEADLINE_EXPIRED'
                }
            }
            else {
                [ordered]@{
                    code = 'LAUNCHER_STDIN_FAILED'
                    message = 'Launcher input delivery failed'
                    stage = 'LAUNCHER_STDIN'
                    result = 'FAILED'
                }
            }
        }
    }

    if ($null -ne $SupervisionFailure) {
        $Status = Complete-SupervisedProcess $Child ([DateTimeOffset]::UtcNow) $ContainmentDeadline $false
        $ContainmentUnproven = -not $Status.exited
        if ($null -ne $StdinState) {
            if (-not $StdinState.writeTask.IsCompleted -and (Get-RemainingMilliseconds $ContainmentDeadline) -gt 0) {
                $null = Wait-BoundedTask $StdinState.writeTask $ContainmentDeadline
            }
            if ($null -ne $StdinState.flushTask -and -not $StdinState.flushTask.IsCompleted -and
                (Get-RemainingMilliseconds $ContainmentDeadline) -gt 0) {
                $null = Wait-BoundedTask $StdinState.flushTask $ContainmentDeadline
            }
            if (-not (Release-TerminalStdinState $StdinState)) { $ContainmentUnproven = $true }
            $StdinState = $null
        }
        $LauncherStarted = $LauncherDeadline.AddMilliseconds(-$LauncherStdinMilliseconds)
        return [ordered]@{
            output = ''
            exitCode = $Status.exitCode
            graceUsed = ([DateTimeOffset]::UtcNow -ge $OperationalDeadline)
            terminated = $Status.terminated
            containmentUnproven = $ContainmentUnproven
            nodeInitializationMarkerReceived = $Child.stageSink.NodeInitializationMarkerReceived
            supervisionFailure = $SupervisionFailure
            lastStage = 'LAUNCHER_STDIN'
            stageTimedOut = $null
            stageElapsedMs = [Math]::Min($LauncherStdinMilliseconds, [Math]::Max(0, [int][Math]::Floor(([DateTimeOffset]::UtcNow - $LauncherStarted).TotalMilliseconds)))
        }
    }

    if (-not (Release-TerminalStdinState $StdinState)) { throw 'Launcher input delivery failed.' }
    $StdinState = $null

    $LastStage = 'NODE_INITIALIZATION'
    $StageStarted = [DateTimeOffset]::UtcNow
    $StageTimedOut = $null
    $StageTransportFailed = $false
    while (-not $Child.process.HasExited) {
        $Observed = $Child.stageSink.Stage
        if ($Observed -and $Observed -cne $LastStage -and $EffectiveNodeStageBudgets.ContainsKey($Observed)) {
            $LastStage = $Observed
            $StageStarted = [DateTimeOffset]::new($Child.stageSink.ReceivedUtcTicks, [TimeSpan]::Zero)
        }
        if ($Child.errorTask.IsCompleted) {
            if ($Child.process.HasExited) { break }
            $StageTransportFailed = $true
            break
        }
        $StageDeadline = $StageStarted.AddMilliseconds([int]$EffectiveNodeStageBudgets[$LastStage])
        $Now = [DateTimeOffset]::UtcNow
        if ($Now -ge $StageDeadline) {
            $StageTimedOut = $LastStage
            break
        }
        if ($Now -ge $OperationalDeadline) { break }
        $PollDeadline = $Now.AddMilliseconds(250)
        if ($PollDeadline -gt $StageDeadline) { $PollDeadline = $StageDeadline }
        if ($PollDeadline -gt $OperationalDeadline) { $PollDeadline = $OperationalDeadline }
        $null = Wait-BoundedProcess $Child.process $PollDeadline
    }
    if ($StageTransportFailed) {
        $SupervisionFailure = [ordered]@{
            code = 'NODE_STAGE_TRANSPORT_FAILED'
            message = 'Node lifecycle stage transport failed'
            stage = $LastStage
            result = 'FAILED'
        }
        $Status = Complete-SupervisedProcess $Child ([DateTimeOffset]::UtcNow) $ContainmentDeadline $false
    }
    elseif ($null -ne $StageTimedOut) {
        $TerminationRequested = $false
        if (-not $Child.process.HasExited) {
            try {
                $Child.process.Kill()
                $TerminationRequested = $true
            }
            catch {}
        }
        $Exited = $Child.process.HasExited
        $Status = [ordered]@{
            exited = $Exited
            timedOut = $true
            terminated = $TerminationRequested
            streamsDrained = $Exited -and
                $Child.outputTask.IsCompleted -and
                $Child.errorTask.IsCompleted
            outputHandlingSafe = $Child.outputHandlingSafe
            exitCode = if ($Exited) { $Child.process.ExitCode } else { $null }
        }
    }
    else {
        $Status = Complete-SupervisedProcess $Child $OperationalDeadline $ContainmentDeadline $false
        $Observed = $Child.stageSink.Stage
        if ($Observed -and $Observed -cne $LastStage -and $EffectiveNodeStageBudgets.ContainsKey($Observed)) {
            $LastStage = $Observed
            $StageStarted = [DateTimeOffset]::new($Child.stageSink.ReceivedUtcTicks, [TimeSpan]::Zero)
        }
    }
    $ContainmentUnproven = $false
    if ($null -ne $StdinState) {
        $TerminalWithinContainment = $false
        if ((Get-RemainingMilliseconds $ContainmentDeadline) -gt 0) {
            $TerminalWithinContainment = Wait-BoundedTask $StdinState.writeTask $ContainmentDeadline
        }
        if ($TerminalWithinContainment) {
            $null = Release-TerminalStdinState $StdinState
        }
        else {
            $ContainmentUnproven = $true
        }
        $StdinState = $null
    }

    $Output = if ($WriteSucceeded -and $Status.exited -and $Status.streamsDrained -and
        $Child.outputTask.Status -eq [Threading.Tasks.TaskStatus]::RanToCompletion) {
        $Child.outputTask.Result
    }
    else { '' }
    return [ordered]@{
        output = $Output
        exitCode = $Status.exitCode
        graceUsed = ([DateTimeOffset]::UtcNow -ge $OperationalDeadline)
        terminated = $Status.terminated
        containmentUnproven = $ContainmentUnproven -or -not $Status.exited
        nodeInitializationMarkerReceived = $Child.stageSink.NodeInitializationMarkerReceived
        supervisionFailure = $SupervisionFailure
        lastStage = $LastStage
        stageTimedOut = $StageTimedOut
        stageElapsedMs = [Math]::Min([int]$EffectiveNodeStageBudgets[$LastStage], [Math]::Max(0, [int][Math]::Floor(([DateTimeOffset]::UtcNow - $StageStarted).TotalMilliseconds)))
    }
}

if ($Mode -eq 'Offline') {
    Assert-SupportedLaunch
    if (-not $OfflineContractCase) {
        & $NodePath $LauncherPath offline
        exit $LASTEXITCODE
    }
    Add-Type -TypeDefinition $StageSinkTypeDefinition
    $ContractStarted = [DateTimeOffset]::UtcNow
    $ContractOperationalDeadline = $ContractStarted.AddSeconds(30)
    $ContractContainmentDeadline = $ContractOperationalDeadline.AddSeconds(5)
    $ContractInput = '{}'
    $ContractChild = Invoke-NodeChild "`"$LauncherPath`" contract SEC2-PERM-OFFLINE-CONTRACT $OfflineContractCase" ([ref]$ContractInput) 15000 $ContractOperationalDeadline $ContractOperationalDeadline $ContractContainmentDeadline
    $ContractReport = ConvertFrom-SupervisedNodeChild $ContractChild
    $ContractReport.lifecycle.shutdown = 'NOT_STARTED'
    $ContractReport.lifecycle | Add-Member -NotePropertyName offlineContractNodeInvocations -NotePropertyValue $NodeChildProcessCount -Force
    $ContractReport.lifecycle | Add-Member -NotePropertyName supervisorLastStage -NotePropertyValue $ContractChild.lastStage -Force
    Assert-FinalReport $ContractReport
    if ($ContractReport.outcome -ceq 'PASS' -and -not (Test-NodePassEvidence $ContractReport)) {
        $ContractReport.outcome = 'INCONCLUSIVE'
        $ContractReport.errors.primary = [ordered]@{
            code = 'NODE_RESULT_INVARIANT_FAILED'
            message = 'The Permissions child reported PASS without complete lifecycle evidence'
        }
    }
    $ContractReport | ConvertTo-Json -Depth 8 -Compress -ErrorAction Stop
    exit 0
}

$Report = New-SanitizedResult 'LAUNCHER_INPUT_INVALID' 'Live launcher input was rejected' $Mode
$OperationalDeadline = $null
$ContainmentDeadline = $null
$ConfigText = $null
$Config = $null
$MigratorPassword = $null
$InputObject = $null
$ContainmentGraceUsed = $false
$ForceContainmentUnproven = $false
$CurrentPhaseStage = $null
$CurrentPhaseStarted = $null
$CurrentPhaseBudget = 0
$DeadlineEnvironmentName = 'SEC2_PERM_DEADLINE_EPOCH_MILLISECONDS'
$PreviousDeadlineEnvironment = [Environment]::GetEnvironmentVariable($DeadlineEnvironmentName, 'Process')
try {
    $ExpectedAuthorization = 'SEC2-PERM-AUTHORIZED'
    $AuthorizationEnvironment = 'SEC2_PERM_LIVE_AUTHORIZED'
    if ($Authorization -cne $ExpectedAuthorization -or [Environment]::GetEnvironmentVariable($AuthorizationEnvironment, 'Process') -cne '1') {
        throw 'Authorization rejected.'
    }
    $NodeInitializationBudgetMilliseconds = Get-NodeInitializationBudget $Mode
    $MigratorPassword = Read-PrivateMigratorPassword
    $OperationalDeadline = [DateTimeOffset]::UtcNow.AddMilliseconds($OverallLimitMilliseconds)
    $ContainmentDeadline = $OperationalDeadline.AddMilliseconds($ContainmentGraceMilliseconds)

    $PreflightDeadline = Start-OperationalPhase 'LIVE_PREFLIGHT' $LivePreflightMilliseconds 0 'LIVE_PREFLIGHT_DEADLINE_EXPIRED' 'Live preflight exceeded its operational phase budget' $OperationalDeadline
    try {
        Add-Type -TypeDefinition $StageSinkTypeDefinition
        Assert-SupportedLaunch
        Invoke-LivePreflight $PreflightDeadline
        Assert-BeforeDeadline $PreflightDeadline
        Assert-NoReparseAncestor $ConfigPath 'CONFIG_FILE'
        Assert-PrivateConfigAcl $ConfigPath
        Assert-BeforeDeadline $PreflightDeadline
        $ConfigText = Read-BoundedPrivateConfig $PreflightDeadline
        Assert-BeforeDeadline $PreflightDeadline
        $Config = ConvertFrom-DedicatedConfig $ConfigText
        Assert-NoReparseAncestor $ClusterData 'CLUSTER_PATH'
        Assert-NoReparseAncestor $Config.SECURITY_TEST_ROOT 'CLUSTER_PATH'
        if (Test-PidFilePresent $PreflightDeadline) {
            throw (New-LivePreflightException 'EXISTING_PID')
        }
        if (-not (Test-PortAvailable $PreflightDeadline)) {
            throw (New-LivePreflightException 'PORT_NOT_AVAILABLE')
        }
        Assert-BeforeDeadline $PreflightDeadline
        if (-not (Test-Path -LiteralPath $PgCtlPath -PathType Leaf) -or
            -not (Test-Path -LiteralPath $PostgresPath -PathType Leaf) -or
            -not (Test-Path -LiteralPath $PowerShellPath -PathType Leaf)) {
            throw (New-LivePreflightException 'APPROVED_EXECUTABLE')
        }
    }
    catch {
        if ($_.Exception.Data['SEC2_CODE']) { throw }
        if ($_.Exception.Data['SEC2_DEADLINE_EXPIRED']) {
            throw (New-StageException 'LIVE_PREFLIGHT' 'LIVE_PREFLIGHT_DEADLINE_EXPIRED' 'Live preflight exceeded its operational phase budget' 'DEADLINE_EXPIRED')
        }
        throw (New-LivePreflightException 'INTERNAL')
    }
    Complete-OperationalPhase

    $StartDeadline = Start-OperationalPhase 'POSTGRES_START' $PostgresStartMilliseconds 0 'POSTGRES_START_DEADLINE_EXPIRED' 'PostgreSQL startup exceeded its operational phase budget' $OperationalDeadline
    $StartupState = 'START_REQUESTED'
    $StartStatus = $null
    $StartChild = $null
    try {
        $StartTimeoutSeconds = Get-PgCtlTimeoutSeconds $StartDeadline
        if ($StartTimeoutSeconds -lt 1) { throw 'Insufficient time remains to start isolated PostgreSQL.' }
        $StartArguments = "start -D `"$ClusterData`" -l `"$ClusterLog`" -w -t $StartTimeoutSeconds"
        Assert-BeforeDeadline $StartDeadline
        $StartChild = Start-SupervisedProcess $PgCtlPath $StartArguments 'Discard' $false $StartDeadline
        $StartStatus = Complete-SupervisedProcess $StartChild $StartDeadline $StartDeadline $false
    }
    finally {
        if ((Get-RemainingMilliseconds $ContainmentDeadline) -gt 0) {
            $CandidatePid = Get-IsolatedCandidatePid $ContainmentDeadline
            Assert-BeforeDeadline $ContainmentDeadline
            if ($null -ne $CandidatePid) { $StartupState = 'CANDIDATE_IDENTIFIED' }
        }
    }
    if ($StartStatus.timedOut) { throw (New-StageException 'POSTGRES_START' 'POSTGRES_START_DEADLINE_EXPIRED' 'PostgreSQL startup exceeded its operational phase budget' 'DEADLINE_EXPIRED') }
    if ($StartStatus.exitCode -ne 0) { throw 'Isolated PostgreSQL start failed.' }
    Complete-OperationalPhase

    $VerifyDeadline = Start-OperationalPhase 'POSTGRES_VERIFY' $PostgresVerificationMilliseconds 0 'POSTGRES_VERIFICATION_DEADLINE_EXPIRED' 'PostgreSQL verification exceeded its operational phase budget' $OperationalDeadline
    $VerifiedPid = Get-VerifiedClusterPid $VerifyDeadline $VerifyDeadline
    if ($null -eq $VerifiedPid -or $VerifiedPid -ne $CandidatePid) { throw 'Started process verification failed.' }
    $StartupState = 'VERIFIED'
    Complete-OperationalPhase

    $LauncherDeadline = Start-OperationalPhase 'LAUNCHER_STDIN' $LauncherStdinMilliseconds 0 'LAUNCHER_STDIN_DEADLINE_EXPIRED' 'Launcher input delivery exceeded its operational phase budget' $OperationalDeadline
    $InputObject = ConvertTo-Json -Compress @{
        configText = $ConfigText
        migratorPassword = $MigratorPassword
    }
    $ConfigText = $null
    $Config = $null
    $MigratorPassword = $null
    $NodeMode = 'live'
    [Environment]::SetEnvironmentVariable($DeadlineEnvironmentName, [string]$OperationalDeadline.ToUnixTimeMilliseconds(), 'Process')
    $Child = Invoke-NodeChild "`"$LauncherPath`" $NodeMode $Authorization" ([ref]$InputObject) $NodeInitializationBudgetMilliseconds $LauncherDeadline $OperationalDeadline $ContainmentDeadline
    if ($Child.containmentUnproven) { $ForceContainmentUnproven = $true }
    $Report = ConvertFrom-SupervisedNodeChild $Child
    if ($Child.graceUsed) {
        $ContainmentGraceUsed = $true
        $Report.deadline.expired = $true
        $Report.deadline.containmentGraceUsed = $true
        $Report.outcome = 'INCONCLUSIVE'
    }
}
catch {
    $StageCode = $_.Exception.Data['SEC2_CODE']
    if ($StageCode) {
        $Report = New-SanitizedResult ([string]$StageCode) ([string]$_.Exception.Message) $Mode
        $Report.outcome = 'INCONCLUSIVE'
        $Report.lifecycle.lastStage = [string]$_.Exception.Data['SEC2_STAGE']
        $Report.lifecycle.stageResult = [string]$_.Exception.Data['SEC2_RESULT']
        Complete-OperationalPhase $Report.lifecycle.stageResult
    }
    elseif ($null -ne $OperationalDeadline -and [DateTimeOffset]::UtcNow -ge $OperationalDeadline) {
        $Report = New-SanitizedResult 'PARENT_DEADLINE_EXPIRED' 'The parent deadline expired' $Mode
        $Report.outcome = 'INCONCLUSIVE'
        $Report.deadline.expired = $true
    }
    elseif ($CurrentPhaseStage -and $PowerShellStageFailures.ContainsKey($CurrentPhaseStage)) {
        $Failure = $PowerShellStageFailures[$CurrentPhaseStage]
        $Report = New-SanitizedResult $Failure[0] $Failure[1] $Mode
        $Report.outcome = 'INCONCLUSIVE'
        $Report.lifecycle.lastStage = $CurrentPhaseStage
        Complete-OperationalPhase 'FAILED'
    }
    elseif ($StartupState -ne 'NOT_STARTED') {
        $Report = New-SanitizedResult 'SUPERVISOR_FAILURE' 'The Permissions supervisor failed' $Mode
        $Report.outcome = 'INCONCLUSIVE'
    }
}
finally {
    # Nothing that consumes child/report shape may run before this block.
    # Once startup was requested, shutdown is the first fallible final action.
    $ShutdownFailure = $null
    $ShutdownStageResult = $null
    $ShutdownStageElapsedMs = 0
    $ShutdownStarted = [DateTimeOffset]::UtcNow
    $ShutdownAttempt = Invoke-ShutdownOnce ($StartupState -in @('START_REQUESTED', 'CANDIDATE_IDENTIFIED', 'VERIFIED')) {
        try {
            Assert-BeforeDeadline $ContainmentDeadline
            $CurrentPid = Get-IsolatedCandidatePid $ContainmentDeadline
            Assert-BeforeDeadline $ContainmentDeadline
            if ($null -ne $CurrentPid -and ($null -eq $CandidatePid -or $CurrentPid -eq $CandidatePid)) {
                $CandidatePid = $CurrentPid
                Assert-BeforeDeadline $ContainmentDeadline
                $StartupState = 'STOP_REQUESTED'
                $NormalShutdown = [DateTimeOffset]::UtcNow -lt $OperationalDeadline
                $StopPhaseDeadline = $ContainmentDeadline
                if ($NormalShutdown) {
                    try {
                        $StopPhaseDeadline = Start-OperationalPhase 'POSTGRES_SHUTDOWN' $PostgresShutdownMilliseconds $FinalHandoffReserveMilliseconds 'POSTGRES_SHUTDOWN_DEADLINE_EXPIRED' 'PostgreSQL shutdown exceeded its operational phase budget' $OperationalDeadline
                    }
                    catch {
                        $ShutdownFailure = [ordered]@{
                            code = 'POSTGRES_SHUTDOWN_DEADLINE_EXPIRED'
                            message = 'PostgreSQL shutdown exceeded its operational phase budget'
                        }
                        $ShutdownStageResult = 'BUDGET_UNAVAILABLE'
                        $StopPhaseDeadline = $ContainmentDeadline
                        $NormalShutdown = $false
                    }
                }
                $StopActionDeadline = if ($NormalShutdown) {
                    $Candidate = [DateTimeOffset]::UtcNow.AddMilliseconds(30000)
                    $ProofReserve = $StopPhaseDeadline.AddMilliseconds(-10000)
                    if ($Candidate -lt $ProofReserve) { $Candidate } else { $ProofReserve }
                }
                else { $ContainmentDeadline.AddMilliseconds(-$TerminationReserveMilliseconds) }
                $StopTimeoutSeconds = Get-PgCtlTimeoutSeconds $StopActionDeadline
                if ($StopTimeoutSeconds -lt 1) { throw 'Insufficient time remains to stop isolated PostgreSQL.' }
                Assert-BeforeDeadline $ContainmentDeadline
                $StopArguments = "stop -D `"$ClusterData`" -m fast -w -t $StopTimeoutSeconds"
                if ($NormalShutdown) { Assert-BeforeDeadline $StopPhaseDeadline }
                else { Assert-BeforeDeadline $ContainmentDeadline }
                $StopChild = Start-SupervisedProcess $PgCtlPath $StopArguments 'Discard' $false $StopPhaseDeadline
                $StopStatus = Complete-SupervisedProcess $StopChild $StopActionDeadline $StopPhaseDeadline $false
                $ProofDeadline = $StopPhaseDeadline
                if ($NormalShutdown -and $StopStatus.timedOut) {
                    $ShutdownFailure = [ordered]@{
                        code = 'POSTGRES_SHUTDOWN_DEADLINE_EXPIRED'
                        message = 'PostgreSQL shutdown exceeded its operational phase budget'
                    }
                    $ShutdownStageResult = 'DEADLINE_EXPIRED'
                    $ProofDeadline = $ContainmentDeadline
                }

                Assert-BeforeDeadline $ProofDeadline
                $CandidateProcess = Get-Process -Id $CandidatePid -ErrorAction SilentlyContinue
                Assert-BeforeDeadline $ProofDeadline
                $PidFilePresent = Test-PidFilePresent $ProofDeadline
                Assert-BeforeDeadline $ProofDeadline
                $PortAvailable = Test-PortAvailable $ProofDeadline
                Assert-BeforeDeadline $ProofDeadline
                $Stopped = $StopStatus.exited -and -not $StopStatus.timedOut -and
                    $StopStatus.outputHandlingSafe -and $StopStatus.exitCode -eq 0 -and
                    $null -eq $CandidateProcess -and -not $PidFilePresent -and $PortAvailable
                $StartupState = if ($Stopped) { 'STOPPED' } else { 'CONTAINMENT_UNPROVEN' }
                $ShutdownStageResult = if ($Stopped) { 'PASS' } else { 'FAILED' }
                $ShutdownStageElapsedMs = [Math]::Min($PostgresShutdownMilliseconds, [Math]::Max(0, [int][Math]::Floor(([DateTimeOffset]::UtcNow - $ShutdownStarted).TotalMilliseconds)))
            }
            else {
                $StartupState = 'CONTAINMENT_UNPROVEN'
            }
        }
        catch {
            $StartupState = 'CONTAINMENT_UNPROVEN'
            if ($null -eq $ShutdownFailure) {
                $ShutdownFailure = [ordered]@{
                    code = 'CONTAINMENT_UNPROVEN'
                    message = 'Exact isolated-process containment could not be proven'
                }
            }
            if ($null -eq $ShutdownStageResult) { $ShutdownStageResult = 'FAILED' }
        }
        return [ordered]@{
            startupState = $StartupState
            failure = $ShutdownFailure
            stageResult = $ShutdownStageResult
            stageElapsedMs = $ShutdownStageElapsedMs
        }
    }
    if ($ShutdownAttempt.invoked) {
        if ($null -ne $ShutdownAttempt.failure) {
            $StartupState = 'CONTAINMENT_UNPROVEN'
            $ShutdownFailure = [ordered]@{
                code = 'CONTAINMENT_UNPROVEN'
                message = 'Exact isolated-process containment could not be proven'
            }
            $ShutdownStageResult = 'FAILED'
        }
        else {
            $StartupState = $ShutdownAttempt.result.startupState
            $ShutdownFailure = $ShutdownAttempt.result.failure
            $ShutdownStageResult = $ShutdownAttempt.result.stageResult
            $ShutdownStageElapsedMs = $ShutdownAttempt.result.stageElapsedMs
        }
    }
    if ($ForceContainmentUnproven) {
        $StartupState = 'CONTAINMENT_UNPROVEN'
    }
    if ($StartupState -eq 'CONTAINMENT_UNPROVEN' -and $null -eq $ShutdownFailure) {
        $ShutdownFailure = [ordered]@{
            code = 'CONTAINMENT_UNPROVEN'
            message = 'Exact isolated-process containment could not be proven'
        }
        if ($null -eq $ShutdownStageResult) { $ShutdownStageResult = 'FAILED' }
    }

    # Shutdown is complete (or separately failed) before any result shape is
    # consumed. Reporting failures can no longer bypass containment.
    $OriginalReport = $Report
    try {
        [Environment]::SetEnvironmentVariable($DeadlineEnvironmentName, $PreviousDeadlineEnvironment, 'Process')
        $InputObject = $null
        $MigratorPassword = $null
        $ConfigText = $null
        $Config = $null

        Assert-FinalReport $Report

        $NodePassEvidenceValid = $false
        if ($Report.outcome -ceq 'PASS') {
            $NodePassEvidenceValid = Test-NodePassEvidence $Report
        }
        if ($Report.outcome -ceq 'PASS' -and -not $NodePassEvidenceValid) {
            $Report.outcome = 'INCONCLUSIVE'
            $Report.errors.primary = [ordered]@{
                code = 'NODE_RESULT_INVARIANT_FAILED'
                message = 'The Permissions child reported PASS without complete lifecycle evidence'
            }
        }
        $FailedLifecycle = if ($Report.outcome -cne 'PASS') {
            [ordered]@{
                lastStage = $Report.lifecycle.lastStage
                stageResult = $Report.lifecycle.stageResult
                stageElapsedMs = $Report.lifecycle.stageElapsedMs
            }
        }
        else { $null }

        if ($null -ne $OperationalDeadline -and [DateTimeOffset]::UtcNow -ge $OperationalDeadline) {
            $ContainmentGraceUsed = $true
            $Report.deadline.expired = $true
            $Report.outcome = if ($Report.outcome -eq 'ABORT') { 'ABORT' } else { 'INCONCLUSIVE' }
        }
        if ($ContainmentGraceUsed) { $Report.deadline.containmentGraceUsed = $true }
        $Report.lifecycle.shutdown = $StartupState
        if ($null -ne $ShutdownFailure) {
            $Report.errors.shutdown = $ShutdownFailure
            if ($StartupState -ne 'NOT_STARTED') { $Report.outcome = 'INCONCLUSIVE' }
            $Report.lifecycle.lastStage = 'POSTGRES_SHUTDOWN'
            $Report.lifecycle.stageResult = if ($null -eq $ShutdownStageResult) { 'FAILED' } else { $ShutdownStageResult }
            $Report.lifecycle.stageElapsedMs = $ShutdownStageElapsedMs
        }
        elseif ($StartupState -eq 'STOPPED' -and $Report.outcome -ceq 'PASS') {
            $Report.lifecycle.lastStage = 'COMPLETE'
            $Report.lifecycle.stageResult = 'PASS'
            $Report.lifecycle.stageElapsedMs = 0
        }
        elseif ($null -ne $FailedLifecycle) {
            $Report.lifecycle.lastStage = $FailedLifecycle.lastStage
            $Report.lifecycle.stageResult = $FailedLifecycle.stageResult
            $Report.lifecycle.stageElapsedMs = $FailedLifecycle.stageElapsedMs
        }
    }
    catch {
        $Primary = Get-SafePrimaryError $OriginalReport
        $Report = New-SanitizedResult 'SUPERVISOR_RESULT_PROCESSING_FAILED' 'The Permissions supervisor could not validate its result' $Mode
        $Report.outcome = if ($StartupState -eq 'NOT_STARTED') { 'ABORT' } else { 'INCONCLUSIVE' }
        if ($null -ne $Primary) { $Report.errors.primary = $Primary }
        $Report.lifecycle.shutdown = $StartupState
        $Report.lifecycle.lastStage = if ($StartupState -eq 'NOT_STARTED') { 'AUTHORIZED' } else { 'POSTGRES_SHUTDOWN' }
        $Report.lifecycle.stageResult = 'FAILED'
        $Report.lifecycle.stageElapsedMs = $ShutdownStageElapsedMs
        if ($null -ne $ShutdownFailure) { $Report.errors.shutdown = $ShutdownFailure }
    }
}

try {
    $FinalJson = $Report | ConvertTo-Json -Depth 8 -Compress -ErrorAction Stop
}
catch {
    $Primary = Get-SafePrimaryError $Report
    $Fallback = New-SanitizedResult 'SUPERVISOR_RESULT_PROCESSING_FAILED' 'The Permissions supervisor could not serialize its result' $Mode
    $Fallback.outcome = if ($StartupState -eq 'NOT_STARTED') { 'ABORT' } else { 'INCONCLUSIVE' }
    if ($null -ne $Primary) { $Fallback.errors.primary = $Primary }
    $Fallback.lifecycle.shutdown = $StartupState
    if ($null -ne $ShutdownFailure) { $Fallback.errors.shutdown = $ShutdownFailure }
    $FinalJson = $Fallback | ConvertTo-Json -Depth 8 -Compress
}
Write-Output $FinalJson
