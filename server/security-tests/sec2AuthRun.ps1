[CmdletBinding()]
param(
    [ValidateSet('Offline', 'Live', 'Recovery')]
    [string]$Mode = 'Offline',
    [string]$Authorization = ''
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$NodePath = 'C:\Program Files\nodejs\node.exe'
$PostgresBin = 'C:\Program Files\PostgreSQL\18\bin'
$PgCtlPath = Join-Path $PostgresBin 'pg_ctl.exe'
$PostgresPath = Join-Path $PostgresBin 'postgres.exe'
$ClusterData = 'C:\Dev\cosmic-beauty-security-postgres\data'
$ClusterLog = 'C:\Dev\cosmic-beauty-security-postgres\log\sec2-c2a.log'
$ExpectedPort = 55432
$ServerRoot = Split-Path -Parent $PSScriptRoot
$ConfigPath = Join-Path $ServerRoot '.env.security-test'
$LauncherPath = Join-Path $PSScriptRoot 'sec2AuthLauncher.js'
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
$NodeStageBudgets = @{
    NODE_INITIALIZATION = 15000
    APP_CONNECTION = 15000
    APP_IDENTITY = 90000
    MIGRATOR_CONNECTION = 15000
    MIGRATOR_BOOTSTRAP = 90000
    BASELINE_CONNECTION = 15000
    BASELINE_CAPTURE = 120000
    FIXTURE_CONNECTION = 15000
    FIXTURE_CREATION = 120000
    APPLICATION_POOL_START = 45000
    SCENARIO_EXECUTION = 480000
    POOL_DRAIN = 35000
    CLEANUP = 120000
    FRESH_VERIFICATION = 120000
}
$PowerShellStageFailures = @{
    LIVE_PREFLIGHT = @('LIVE_PREFLIGHT_FAILED', 'Live preflight failed')
    POSTGRES_START = @('POSTGRES_START_FAILED', 'Isolated PostgreSQL startup failed')
    POSTGRES_VERIFY = @('POSTGRES_VERIFICATION_FAILED', 'Isolated PostgreSQL verification failed')
    LAUNCHER_STDIN = @('LAUNCHER_INPUT_INVALID', 'Live launcher input was rejected')
    POSTGRES_SHUTDOWN = @('SHUTDOWN_FAILED', 'Verified isolated-cluster shutdown failed')
}

$StageSinkTypeDefinition = @'
using System;
using System.Collections.Generic;
using System.IO;
using System.Text;

public sealed class Sec2StageSink : Stream
{
    private static readonly string[] Stages = new [] {
        "NODE_INITIALIZATION", "APP_CONNECTION", "APP_IDENTITY",
        "MIGRATOR_CONNECTION", "MIGRATOR_BOOTSTRAP", "BASELINE_CONNECTION",
        "BASELINE_CAPTURE", "FIXTURE_CONNECTION", "FIXTURE_CREATION",
        "APPLICATION_POOL_START", "SCENARIO_EXECUTION", "POOL_DRAIN",
        "CLEANUP", "FRESH_VERIFICATION"
    };
    private readonly object gate = new object();
    private readonly StringBuilder line = new StringBuilder(64);
    private int lastIndex = -1;
    private bool dropping;
    private string stage = "";
    private long receivedUtcTicks;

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
                if (value > 127 || value == 13 || line.Length >= 64)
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

function New-SanitizedResult([string]$Code, [string]$Message) {
    return [ordered]@{
        schemaVersion = 'sec2-auth-result-v1'
        mode = 'SEC2-C2B'
        outcome = 'ABORT'
        target = [ordered]@{ host = '127.0.0.1'; port = 55432; database = 'cosmic_beauty_test' }
        deadline = [ordered]@{ expired = $false; containmentGraceUsed = $false }
        scenarios = @()
        timing = [ordered]@{ classification = 'MANUAL_REVIEW_REQUIRED' }
        lifecycle = [ordered]@{
            poolDrained = $false
            cleanup = [ordered]@{ attempted = $false; state = 'NOT_STARTED'; baselineRestored = $null }
            freshVerification = 'NOT_RUN'
            shutdown = 'PENDING'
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

function Assert-SupportedLaunch {
    foreach ($Name in [Environment]::GetEnvironmentVariables('Process').Keys) {
        if (($Name -match '^(DB_|TEST_DB_|PG)' -or $Name -in @('DATABASE_URL', 'NODE_OPTIONS', 'NODE_PATH')) -and
            -not [string]::IsNullOrWhiteSpace([Environment]::GetEnvironmentVariable($Name, 'Process'))) {
            throw 'The launcher environment contains a rejected redirect variable.'
        }
    }
    if (-not (Test-Path -LiteralPath $NodePath -PathType Leaf)) {
        throw 'The approved Node executable is unavailable.'
    }
}

function ConvertFrom-DedicatedConfig([string]$Text) {
    $Config = @{}
    foreach ($SourceLine in ($Text -replace '^\uFEFF', '' -split "`r?`n")) {
        $Line = $SourceLine.Trim()
        if (-not $Line -or $Line.StartsWith('#')) { continue }
        $Separator = $Line.IndexOf('=')
        if ($Separator -lt 1) { throw 'Malformed dedicated configuration.' }
        $Key = $Line.Substring(0, $Separator).Trim()
        $Value = $Line.Substring($Separator + 1).Trim()
        if ($Key -notmatch '^[A-Z][A-Z0-9_]*$' -or $RequiredKeys -notcontains $Key -or $Config.ContainsKey($Key) -or
            [string]::IsNullOrWhiteSpace($Value)) { throw 'Dedicated configuration was rejected.' }
        $Config[$Key] = $Value
    }
    foreach ($Key in $RequiredKeys) {
        if (-not $Config.ContainsKey($Key)) { throw 'Dedicated configuration was rejected.' }
    }
    foreach ($Entry in $ExpectedConfig.GetEnumerator()) {
        if ($Config[$Entry.Key] -cne $Entry.Value) { throw 'Dedicated configuration target mismatch.' }
    }
    if ($Config.SECURITY_TEST_DB_PASSWORD.StartsWith('replace_with_')) {
        throw 'Dedicated configuration contains a placeholder.'
    }
    return $Config
}

function Assert-NoReparseAncestor([string]$Target) {
    $Current = [IO.Path]::GetFullPath($Target)
    while ($Current) {
        if (Test-Path -LiteralPath $Current) {
            $Item = Get-Item -LiteralPath $Current -Force
            if (($Item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
                throw 'A reparse-point ancestor was rejected.'
            }
        }
        $Parent = [IO.Directory]::GetParent($Current)
        if ($null -eq $Parent) { break }
        $Current = $Parent.FullName
    }
}

function Assert-PrivateConfigAcl([string]$Path) {
    foreach ($Rule in (Get-Acl -LiteralPath $Path).Access) {
        $Sid = $Rule.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value
        $CanRead = ($Rule.FileSystemRights -band [Security.AccessControl.FileSystemRights]::ReadData) -ne 0
        if ($Rule.AccessControlType -eq 'Allow' -and $CanRead -and $Sid -in @('S-1-1-0', 'S-1-5-11', 'S-1-5-32-545')) {
            throw 'The private configuration ACL was rejected.'
        }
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
    if ([DateTimeOffset]::UtcNow -ge $Deadline) { throw 'The parent deadline expired.' }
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
    $null = $Process.Start()
    $StageSink = if ($OutputMode -eq 'Node') { [Sec2StageSink]::new() } else { $null }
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
`$ok = (Test-Path -LiteralPath '$ConfigLiteral' -PathType Leaf) -and
      ((Get-Item -LiteralPath '$ConfigLiteral').Length -le $MaximumConfigBytes) -and
      (Test-Path -LiteralPath '$NodeLiteral' -PathType Leaf) -and
      (Test-Path -LiteralPath '$PgCtlLiteral' -PathType Leaf) -and
      (Test-Path -LiteralPath '$PostgresLiteral' -PathType Leaf) -and
      -not (Test-Path -LiteralPath '$PidLiteral' -PathType Leaf) -and
      -not ([Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners().Where({ `$_.Port -eq $ExpectedPort }, 'First'))
if (`$ok) { [Console]::Out.Write('SEC2_PREFLIGHT_OK') } else { exit 1 }
"@
    $EncodedProbe = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($Probe))
    $Child = Start-SupervisedProcess $PowerShellPath "-NoProfile -NonInteractive -EncodedCommand $EncodedProbe" 'Capture' $false $PhaseDeadline
    $Status = Complete-SupervisedProcess $Child $PhaseDeadline $PhaseDeadline $false
    return $Status.exited -and $Status.streamsDrained -and $Status.exitCode -eq 0 -and
        $Child.outputTask.Status -eq [Threading.Tasks.TaskStatus]::RanToCompletion -and
        $Child.outputTask.Result -ceq 'SEC2_PREFLIGHT_OK'
}

function Read-BoundedPrivateConfig([DateTimeOffset]$PhaseDeadline) {
    $ConfigLiteral = $ConfigPath.Replace("'", "''")
    $Probe = @"
`$ErrorActionPreference = 'Stop'
`$item = Get-Item -LiteralPath '$ConfigLiteral' -Force
if (`$item.Length -le 0 -or `$item.Length -gt $MaximumConfigBytes) { exit 1 }
`$encoding = [Text.UTF8Encoding]::new(`$false, `$true)
`$content = [IO.File]::ReadAllText('$ConfigLiteral', `$encoding)
if (`$encoding.GetByteCount(`$content) -gt $MaximumConfigBytes) { exit 1 }
[Console]::Out.Write(`$content)
"@
    $EncodedProbe = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($Probe))
    $Child = Start-SupervisedProcess $PowerShellPath "-NoProfile -NonInteractive -EncodedCommand $EncodedProbe" 'Capture' $false $PhaseDeadline
    $Status = Complete-SupervisedProcess $Child $PhaseDeadline $PhaseDeadline $false
    if (-not $Status.exited -or $Status.timedOut -or -not $Status.streamsDrained -or $Status.exitCode -ne 0 -or
        $Child.outputTask.Status -ne [Threading.Tasks.TaskStatus]::RanToCompletion) {
        throw (New-StageException 'LIVE_PREFLIGHT' 'LIVE_PREFLIGHT_DEADLINE_EXPIRED' 'Live preflight exceeded its operational phase budget' 'DEADLINE_EXPIRED')
    }
    $Content = $Child.outputTask.Result
    if ([string]::IsNullOrWhiteSpace($Content) -or [Text.Encoding]::UTF8.GetByteCount($Content) -gt $MaximumConfigBytes) {
        throw 'Private configuration size was rejected.'
    }
    return $Content
}

function Start-StdinWrite($Child, [byte[]]$Buffer, [DateTimeOffset]$LauncherDeadline) {
    Assert-BeforeDeadline $LauncherDeadline
    $CancellationSource = [Threading.CancellationTokenSource]::new()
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
        writeTask = $WriteTask
        cancellationSource = $CancellationSource
        buffer = $Buffer
    }
}

function Release-TerminalStdinState($State) {
    if ($null -eq $State -or -not $State.writeTask.IsCompleted) { return $false }
    [Array]::Clear($State.buffer, 0, $State.buffer.Length)
    $State.buffer = $null
    $State.cancellationSource.Dispose()
    $State.cancellationSource = $null
    $State.writeTask = $null
    return $true
}

function Invoke-NodeChild(
    [string]$Arguments,
    [ref]$StandardInputReference,
    [DateTimeOffset]$LauncherDeadline,
    [DateTimeOffset]$OperationalDeadline,
    [DateTimeOffset]$ContainmentDeadline
) {
    Assert-BeforeDeadline $OperationalDeadline
    $Child = Start-SupervisedProcess $NodePath $Arguments 'Node' $true $ContainmentDeadline
    $InputBytes = $null
    $StdinState = $null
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
        $Status = Complete-SupervisedProcess $Child $LauncherDeadline $ContainmentDeadline $false
        return [ordered]@{
            output = ''
            exitCode = $Status.exitCode
            graceUsed = ([DateTimeOffset]::UtcNow -ge $OperationalDeadline)
            terminated = $Status.terminated
            containmentUnproven = -not $Status.exited
            lastStage = 'NODE_INITIALIZATION'
            stageTimedOut = $null
            stageElapsedMs = 0
        }
    }

    $WriteTerminal = Wait-BoundedTask $StdinState.writeTask $LauncherDeadline
    $WriteSucceeded = $WriteTerminal -and $StdinState.writeTask.Status -eq [Threading.Tasks.TaskStatus]::RanToCompletion
    if ($WriteTerminal -and (Release-TerminalStdinState $StdinState)) { $StdinState = $null }

    $LastStage = 'NODE_INITIALIZATION'
    $StageStarted = [DateTimeOffset]::UtcNow
    $StageTimedOut = $null
    while (-not $Child.process.HasExited) {
        $Observed = $Child.stageSink.Stage
        if ($Observed -and $Observed -cne $LastStage -and $NodeStageBudgets.ContainsKey($Observed)) {
            $LastStage = $Observed
            $StageStarted = [DateTimeOffset]::new($Child.stageSink.ReceivedUtcTicks, [TimeSpan]::Zero)
        }
        $StageDeadline = $StageStarted.AddMilliseconds([int]$NodeStageBudgets[$LastStage])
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
    if ($null -ne $StageTimedOut) {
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
        if ($Observed -and $Observed -cne $LastStage -and $NodeStageBudgets.ContainsKey($Observed)) {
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
        lastStage = $LastStage
        stageTimedOut = $StageTimedOut
        stageElapsedMs = [Math]::Min([int]$NodeStageBudgets[$LastStage], [Math]::Max(0, [int][Math]::Floor(([DateTimeOffset]::UtcNow - $StageStarted).TotalMilliseconds)))
    }
}

if ($Mode -eq 'Offline') {
    Assert-SupportedLaunch
    & $NodePath $LauncherPath offline
    exit $LASTEXITCODE
}

$Report = New-SanitizedResult 'LAUNCHER_INPUT_INVALID' 'Live launcher input was rejected'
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
try {
    $ExpectedAuthorization = if ($Mode -eq 'Recovery') { 'SEC2-C2A-R6-RECOVERY-AUTHORIZED' } else { 'SEC2-C2B-AUTHORIZED' }
    $AuthorizationEnvironment = if ($Mode -eq 'Recovery') { 'SEC2_RECOVERY_AUTHORIZED' } else { 'SEC2_LIVE_AUTHORIZED' }
    if ($Authorization -cne $ExpectedAuthorization -or [Environment]::GetEnvironmentVariable($AuthorizationEnvironment, 'Process') -cne '1') {
        throw 'Authorization rejected.'
    }
    $MigratorPassword = Read-PrivateMigratorPassword
    $OperationalDeadline = [DateTimeOffset]::UtcNow.AddMilliseconds($OverallLimitMilliseconds)
    $ContainmentDeadline = $OperationalDeadline.AddMilliseconds($ContainmentGraceMilliseconds)

    $PreflightDeadline = Start-OperationalPhase 'LIVE_PREFLIGHT' $LivePreflightMilliseconds 0 'LIVE_PREFLIGHT_DEADLINE_EXPIRED' 'Live preflight exceeded its operational phase budget' $OperationalDeadline
    Add-Type -TypeDefinition $StageSinkTypeDefinition
    Assert-SupportedLaunch
    if (-not (Invoke-LivePreflight $PreflightDeadline)) {
        throw (New-StageException 'LIVE_PREFLIGHT' 'LIVE_PREFLIGHT_DEADLINE_EXPIRED' 'Live preflight exceeded its operational phase budget' 'FAILED')
    }
    Assert-BeforeDeadline $PreflightDeadline
    Assert-NoReparseAncestor $ConfigPath
    Assert-PrivateConfigAcl $ConfigPath
    Assert-BeforeDeadline $PreflightDeadline
    $ConfigText = Read-BoundedPrivateConfig $PreflightDeadline
    Assert-BeforeDeadline $PreflightDeadline
    $Config = ConvertFrom-DedicatedConfig $ConfigText
    Assert-NoReparseAncestor $ClusterData
    Assert-NoReparseAncestor $Config.SECURITY_TEST_ROOT
    if (-not (Test-PortAvailable $PreflightDeadline) -or (Test-PidFilePresent $PreflightDeadline)) {
        throw 'The isolated target is not initially stopped.'
    }
    Assert-BeforeDeadline $PreflightDeadline
    if (-not (Test-Path -LiteralPath $PgCtlPath -PathType Leaf) -or
        -not (Test-Path -LiteralPath $PostgresPath -PathType Leaf) -or
        -not (Test-Path -LiteralPath $PowerShellPath -PathType Leaf)) {
        throw 'Approved PostgreSQL executables are unavailable.'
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
        deadlineEpochMilliseconds = $OperationalDeadline.ToUnixTimeMilliseconds()
    }
    $ConfigText = $null
    $Config = $null
    $MigratorPassword = $null
    $NodeMode = if ($Mode -eq 'Recovery') { 'recovery' } else { 'live' }
    $Child = Invoke-NodeChild "`"$LauncherPath`" $NodeMode $Authorization" ([ref]$InputObject) $LauncherDeadline $OperationalDeadline $ContainmentDeadline
    if ($Child.containmentUnproven) { $ForceContainmentUnproven = $true }
    if ($null -ne $Child.stageTimedOut) {
        $TimeoutCode = if ($Child.stageTimedOut -ceq 'FIXTURE_CREATION') {
            'FIXTURE_CREATION_TIMEOUT'
        }
        else { "$($Child.stageTimedOut)_DEADLINE_EXPIRED" }
        $Report = New-SanitizedResult $TimeoutCode 'A Node lifecycle stage exceeded its operational phase budget'
        $Report.outcome = 'INCONCLUSIVE'
        $Report.lifecycle.lastStage = $Child.lastStage
        $Report.lifecycle.stageResult = 'DEADLINE_EXPIRED'
        $Report.lifecycle.stageElapsedMs = $Child.stageElapsedMs
    }
    elseif ($Child.terminated) {
        $Report = New-SanitizedResult 'NODE_CHILD_TERMINATED' 'The authentication child process was terminated'
        $Report.lifecycle.lastStage = $Child.lastStage
        $Report.lifecycle.stageResult = 'FAILED'
        $Report.lifecycle.stageElapsedMs = $Child.stageElapsedMs
    }
    elseif ($Child.exitCode -ne 0) {
        $Report = New-SanitizedResult 'NODE_CHILD_FAILED' 'The authentication child process failed'
        $Report.lifecycle.lastStage = $Child.lastStage
        $Report.lifecycle.stageResult = 'FAILED'
        $Report.lifecycle.stageElapsedMs = $Child.stageElapsedMs
    }
    else {
        try { $Report = $Child.output | ConvertFrom-Json -ErrorAction Stop }
        catch {
            $Report = New-SanitizedResult 'NODE_CHILD_FAILED' 'The authentication child process failed'
            $Report.lifecycle.lastStage = $Child.lastStage
            $Report.lifecycle.stageResult = 'FAILED'
            $Report.lifecycle.stageElapsedMs = $Child.stageElapsedMs
        }
    }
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
        $Report = New-SanitizedResult ([string]$StageCode) ([string]$_.Exception.Message)
        $Report.outcome = 'INCONCLUSIVE'
        $Report.lifecycle.lastStage = [string]$_.Exception.Data['SEC2_STAGE']
        $Report.lifecycle.stageResult = [string]$_.Exception.Data['SEC2_RESULT']
        Complete-OperationalPhase $Report.lifecycle.stageResult
    }
    elseif ($null -ne $OperationalDeadline -and [DateTimeOffset]::UtcNow -ge $OperationalDeadline) {
        $Report = New-SanitizedResult 'PARENT_DEADLINE_EXPIRED' 'The parent deadline expired'
        $Report.outcome = 'INCONCLUSIVE'
        $Report.deadline.expired = $true
    }
    elseif ($CurrentPhaseStage -and $PowerShellStageFailures.ContainsKey($CurrentPhaseStage)) {
        $Failure = $PowerShellStageFailures[$CurrentPhaseStage]
        $Report = New-SanitizedResult $Failure[0] $Failure[1]
        $Report.outcome = 'INCONCLUSIVE'
        $Report.lifecycle.lastStage = $CurrentPhaseStage
        Complete-OperationalPhase 'FAILED'
    }
}
finally {
    $InputObject = $null
    $MigratorPassword = $null
    $ConfigText = $null
    $Config = $null
    if ($StartupState -in @('START_REQUESTED', 'CANDIDATE_IDENTIFIED', 'VERIFIED')) {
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
                        $Report.errors.shutdown = [ordered]@{
                            code = 'POSTGRES_SHUTDOWN_DEADLINE_EXPIRED'
                            message = 'PostgreSQL shutdown exceeded its operational phase budget'
                        }
                        $Report.lifecycle.lastStage = 'POSTGRES_SHUTDOWN'
                        $Report.lifecycle.stageResult = 'BUDGET_UNAVAILABLE'
                        $Report.lifecycle.stageElapsedMs = 0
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
                    $Report.errors.shutdown = [ordered]@{
                        code = 'POSTGRES_SHUTDOWN_DEADLINE_EXPIRED'
                        message = 'PostgreSQL shutdown exceeded its operational phase budget'
                    }
                    $Report.lifecycle.lastStage = 'POSTGRES_SHUTDOWN'
                    $Report.lifecycle.stageResult = 'DEADLINE_EXPIRED'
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
                if ($NormalShutdown) { Complete-OperationalPhase $(if ($Stopped) { 'PASS' } else { 'FAILED' }) }
            }
            else {
                $StartupState = 'CONTAINMENT_UNPROVEN'
            }
        }
        catch {
            $StartupState = 'CONTAINMENT_UNPROVEN'
        }
    }
    if ($ForceContainmentUnproven) { $StartupState = 'CONTAINMENT_UNPROVEN' }
    if ($null -ne $OperationalDeadline -and [DateTimeOffset]::UtcNow -ge $OperationalDeadline) {
        $ContainmentGraceUsed = $true
    }
    if ($null -ne $OperationalDeadline -and [DateTimeOffset]::UtcNow -ge $OperationalDeadline) {
        $Report.deadline.expired = $true
        $Report.outcome = if ($Report.outcome -eq 'ABORT') { 'ABORT' } else { 'INCONCLUSIVE' }
    }
    if ($ContainmentGraceUsed) { $Report.deadline.containmentGraceUsed = $true }
    $Report.lifecycle.shutdown = $StartupState
    if ($StartupState -eq 'STOPPED') {
        $Report.lifecycle.lastStage = 'COMPLETE'
        $Report.lifecycle.stageResult = 'PASS'
        $Report.lifecycle.stageElapsedMs = 0
    }
    if ($StartupState -eq 'CONTAINMENT_UNPROVEN') {
        $Report.outcome = if ($Report.outcome -eq 'ABORT') { 'ABORT' } else { 'INCONCLUSIVE' }
        $Report.errors.shutdown = [ordered]@{
            code = 'CONTAINMENT_UNPROVEN'
            message = 'Exact isolated-process containment could not be proven'
        }
    }
}

$Report | ConvertTo-Json -Depth 8 -Compress
