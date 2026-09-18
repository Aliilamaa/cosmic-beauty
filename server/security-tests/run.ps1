[CmdletBinding()]
param(
    [ValidateSet('Offline', 'Verify', 'SchemaOffline', 'BootstrapSchema', 'CertifyAtomicity', 'WebhookHotfix', 'Fresh', 'Sec2Offline')]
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
$ClusterLog = 'C:\Dev\cosmic-beauty-security-postgres\log\sec1-e2.log'
$ExpectedPort = 55432
$ServerRoot = Split-Path -Parent $PSScriptRoot
$ConfigPath = Join-Path $ServerRoot '.env.security-test'
$HelperPath = Join-Path $PSScriptRoot 'testEnvironment.js'
$TestPath = Join-Path $PSScriptRoot 'sec1Isolation.test.js'
$SchemaHelperPath = Join-Path $PSScriptRoot 'schemaBootstrap.js'
$WebhookHotfixPath = Join-Path $PSScriptRoot 'webhookHotfixVerification.js'
$SchemaTestPath = Join-Path $PSScriptRoot 'schemaBootstrap.test.js'
$Sec2TestPath = Join-Path $PSScriptRoot 'sec2Harness.test.js'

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

function Assert-SupportedLaunch {
    $RejectedNames = [Environment]::GetEnvironmentVariables('Process').Keys.Where({
        $_ -match '^(DB_|TEST_DB_)' -or $_ -in @('NODE_OPTIONS', 'NODE_PATH')
    })
    foreach ($Name in $RejectedNames) {
        $Value = [Environment]::GetEnvironmentVariable($Name, 'Process')
        if (-not [string]::IsNullOrWhiteSpace($Value)) {
            throw "SEC1 rejects inherited $Name in the launcher environment."
        }
    }
    if (-not (Test-Path -LiteralPath $NodePath -PathType Leaf)) {
        throw 'The approved Node executable is unavailable.'
    }
}

function Read-PrivateMigratorPassword {
    $SecurePassword = Read-Host 'Enter cosmic_beauty_test_migrator password' -AsSecureString
    $Pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($SecurePassword)
    try {
        $Password = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($Pointer)
        if ([string]::IsNullOrEmpty($Password)) {
            throw 'A non-empty migrator password is required.'
        }
        return $Password
    }
    finally {
        [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($Pointer)
    }
}

function ConvertFrom-DedicatedConfig([string]$Text) {
    $Config = @{}
    $LineNumber = 0
    foreach ($SourceLine in ($Text -replace '^\uFEFF', '' -split "`r?`n")) {
        $LineNumber++
        $Line = $SourceLine.Trim()
        if (-not $Line -or $Line.StartsWith('#')) { continue }
        $Separator = $Line.IndexOf('=')
        if ($Separator -lt 1) { throw "Malformed security-test configuration line $LineNumber." }
        $Key = $Line.Substring(0, $Separator).Trim()
        $Value = $Line.Substring($Separator + 1).Trim()
        if ($Key -notmatch '^[A-Z][A-Z0-9_]*$') { throw "Invalid key on line $LineNumber." }
        if ($RequiredKeys -notcontains $Key) { throw "Unknown security-test key $Key." }
        if ($Config.ContainsKey($Key)) { throw "Duplicate security-test key $Key." }
        if ([string]::IsNullOrWhiteSpace($Value)) { throw "Empty security-test value for $Key." }
        $Config[$Key] = $Value
    }
    foreach ($Key in $RequiredKeys) {
        if (-not $Config.ContainsKey($Key)) { throw "Missing security-test key $Key." }
    }
    return $Config
}

function Assert-ExpectedConfig([hashtable]$Config) {
    foreach ($Entry in $ExpectedConfig.GetEnumerator()) {
        if ($Config[$Entry.Key] -cne $Entry.Value) {
            throw "Security-test key $($Entry.Key) does not match the approved target."
        }
    }
    if ($Config.SECURITY_TEST_DB_PASSWORD.StartsWith('replace_with_')) {
        throw 'The security-test application password is still a placeholder.'
    }
}

function Assert-NoReparseAncestor([string]$Target) {
    $Current = [IO.Path]::GetFullPath($Target)
    while ($Current) {
        if (Test-Path -LiteralPath $Current) {
            $Item = Get-Item -LiteralPath $Current -Force
            if (($Item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
                throw "Reparse-point ancestor rejected: $Current"
            }
        }
        $Parent = [IO.Directory]::GetParent($Current)
        if ($null -eq $Parent) { break }
        $Current = $Parent.FullName
    }
}

function Assert-PrivateConfigAcl([string]$Path) {
    $Acl = Get-Acl -LiteralPath $Path
    $BroadSids = @('S-1-1-0', 'S-1-5-11', 'S-1-5-32-545')
    foreach ($Rule in $Acl.Access) {
        $Sid = $Rule.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value
        $CanRead = ($Rule.FileSystemRights -band [Security.AccessControl.FileSystemRights]::ReadData) -ne 0
        if ($Rule.AccessControlType -eq 'Allow' -and $CanRead -and $BroadSids -contains $Sid) {
            throw 'The private security-test configuration grants read access to a broad Windows group.'
        }
    }
}

function Invoke-NodeProcess([string]$Arguments, [AllowNull()][string]$StandardInput, [int]$TimeoutMilliseconds = 0) {
    $StartInfo = [Diagnostics.ProcessStartInfo]::new()
    $StartInfo.FileName = $NodePath
    $StartInfo.Arguments = $Arguments
    $StartInfo.UseShellExecute = $false
    $StartInfo.CreateNoWindow = $true
    $StartInfo.RedirectStandardOutput = $true
    $StartInfo.RedirectStandardError = $true
    $StartInfo.RedirectStandardInput = $null -ne $StandardInput
    $Process = [Diagnostics.Process]::new()
    $Process.StartInfo = $StartInfo
    $null = $Process.Start()
    # Both ReadToEndAsync tasks MUST be started before WaitForExit. That is what drains stdout and
    # stderr concurrently and removes the pipe deadlock a child hits when it fills one OS pipe
    # buffer while the other stream is still being read. Do not "simplify" this back into
    # sequential ReadToEnd() calls, and do not replace it with add_OutputDataReceived /
    # add_ErrorDataReceived: this host is Windows PowerShell 5.1 Desktop, which cannot marshal a
    # PowerShell scriptblock as a delegate invoked from a threadpool thread.
    $OutTask = $Process.StandardOutput.ReadToEndAsync()
    $ErrTask = $Process.StandardError.ReadToEndAsync()
    if ($null -ne $StandardInput) {
        $Process.StandardInput.Write($StandardInput)
        $Process.StandardInput.Close()
    }
    $Exited = if ($TimeoutMilliseconds -gt 0) {
        $Process.WaitForExit($TimeoutMilliseconds)
    }
    else {
        $Process.WaitForExit(); $true
    }
    if (-not $Exited) {
        # Kill() only, not Kill($true): this runtime exposes no tree-kill overload. Residual caveat:
        # a grandchild process spawned by the Node child would survive this kill.
        try { $Process.Kill() } catch {}
        # Bounded 2s drain, after the kill has closed the pipes: the operator gets whatever the child
        # already wrote on the one path where the database may be mid-rebuild. NEVER $OutTask.Result
        # or an argument-less Wait() here -- an unbounded wait is exactly the hang this timeout
        # exists to escape. Each is wrapped so a faulted task cannot mask the throw below.
        try {
            if ($OutTask.Wait(2000) -and $OutTask.Result) { [Console]::Out.Write($OutTask.Result) }
        } catch {}
        try {
            if ($ErrTask.Wait(2000) -and $ErrTask.Result) { [Console]::Error.Write($ErrTask.Result) }
        } catch {}
        throw 'The Fresh rebuild process exceeded its bounded execution window and was terminated.'
    }
    $Output = $OutTask.Result
    $ErrorOutput = $ErrTask.Result
    if ($Process.ExitCode -ne 0) {
        if ($ErrorOutput) { [Console]::Error.Write($ErrorOutput) }
        throw "Focused Node check failed with exit code $($Process.ExitCode)."
    }
    if ($Output) { [Console]::Out.Write($Output) }
}

function Invoke-PowerShellOfflineCheck {
    $SyntheticLines = @()
    foreach ($Entry in $ExpectedConfig.GetEnumerator()) {
        $SyntheticLines += "$($Entry.Key)=$($Entry.Value)"
    }
    $SyntheticLines += 'SECURITY_TEST_DB_PASSWORD=synthetic-offline-password'
    $Synthetic = ConvertFrom-DedicatedConfig (($SyntheticLines -join "`n") + "`n")
    Assert-ExpectedConfig $Synthetic
    $Synthetic.SECURITY_TEST_DB_PORT = '5432'
    try {
        Assert-ExpectedConfig $Synthetic
        throw 'PowerShell offline rejection check did not reject the DEV port.'
    }
    catch {
        if ($_.Exception.Message -eq 'PowerShell offline rejection check did not reject the DEV port.') { throw }
    }
    Write-Output 'SEC1-E2 PowerShell offline validation passed.'
}

function Test-PortAvailable {
    return -not [Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners().Where({ $_.Port -eq $ExpectedPort }, 'First')
}

function Get-VerifiedClusterPid {
    $PidPath = Join-Path $ClusterData 'postmaster.pid'
    if (-not (Test-Path -LiteralPath $PidPath -PathType Leaf)) { return $null }
    $PidLines = Get-Content -LiteralPath $PidPath
    if ($PidLines.Count -lt 6) { return $null }
    $ClusterPid = 0
    if (-not [int]::TryParse($PidLines[0], [ref]$ClusterPid)) { return $null }
    if ([IO.Path]::GetFullPath($PidLines[1]) -cne [IO.Path]::GetFullPath($ClusterData)) { return $null }
    if ([int]$PidLines[3] -ne $ExpectedPort) { return $null }
    if ($PidLines[5] -ne '127.0.0.1') { return $null }
    $Process = Get-Process -Id $ClusterPid -ErrorAction SilentlyContinue
    if ($null -eq $Process -or [IO.Path]::GetFullPath($Process.Path) -cne [IO.Path]::GetFullPath($PostgresPath)) { return $null }
    $Listeners = @(Get-NetTCPConnection -State Listen -LocalPort $ExpectedPort -ErrorAction SilentlyContinue)
    if ($Listeners.Count -ne 1 -or $Listeners[0].LocalAddress -ne '127.0.0.1' -or $Listeners[0].OwningProcess -ne $ClusterPid) { return $null }
    return $ClusterPid
}

function Get-DevIdentity {
    $Service = Get-CimInstance Win32_Service -Filter "Name='postgresql-x64-18'"
    if ($null -eq $Service) { throw 'The DEV PostgreSQL service identity is unavailable.' }
    $Listeners = @(Get-NetTCPConnection -State Listen -LocalPort 5432 -ErrorAction Stop |
        Sort-Object LocalAddress, OwningProcess |
        ForEach-Object { "$($_.LocalAddress):$($_.LocalPort):$($_.OwningProcess)" })
    if ($Listeners.Count -eq 0) { throw 'The DEV PostgreSQL listener identity is unavailable.' }
    return "$($Service.Name)|$($Service.State)|$($Service.ProcessId)|$($Service.PathName)|$($Listeners -join ',')"
}

Assert-SupportedLaunch

# SEC2_FRESH_AUTHORIZED must only ever be set for the lifetime of one launching process. It must
# NEVER be persisted with setx or [Environment]::SetEnvironmentVariable(..., 'User'/'Machine'): a
# persisted variable is inherited by every new process on the box and would permanently satisfy this
# half of the gate, leaving the per-invocation -Authorization token as the only remaining barrier.
if ($Mode -eq 'Fresh') {
    if ($Authorization -cne 'SEC2-FRESH-AUTHORIZED' -or
        [Environment]::GetEnvironmentVariable('SEC2_FRESH_AUTHORIZED', 'Process') -cne '1') {
        throw 'Authorization rejected.'
    }
}

if ($Mode -eq 'Sec2Offline') {
    Invoke-NodeProcess "--test `"$Sec2TestPath`"" $null
    Write-Output 'SEC2-B Offline mode passed; no configuration, PostgreSQL, application, runtime storage, or network was accessed.'
    exit 0
}

Invoke-PowerShellOfflineCheck
Invoke-NodeProcess "--test `"$TestPath`"" $null

if ($Mode -eq 'SchemaOffline') {
    Invoke-NodeProcess "--test `"$SchemaTestPath`"" $null
    Write-Output 'SEC1-E3 SchemaOffline mode passed; no configuration, PostgreSQL, or runtime storage was accessed.'
    exit 0
}

if ($Mode -eq 'Offline') {
    Write-Output 'SEC1-E2 Offline mode passed; PostgreSQL and runtime storage were not accessed.'
    exit 0
}

if (-not (Test-Path -LiteralPath $ConfigPath -PathType Leaf)) { throw 'The private .env.security-test file is required for a live mode.' }
Assert-NoReparseAncestor $ConfigPath
Assert-PrivateConfigAcl $ConfigPath
$PrivateConfigText = [IO.File]::ReadAllText($ConfigPath)
$PrivateConfig = ConvertFrom-DedicatedConfig $PrivateConfigText
Assert-ExpectedConfig $PrivateConfig
Assert-NoReparseAncestor $ClusterData
Assert-NoReparseAncestor $PrivateConfig.SECURITY_TEST_ROOT
Invoke-NodeProcess "`"$HelperPath`" preflight" $PrivateConfigText

$MigratorPassword = $null
if ($Mode -in @('BootstrapSchema', 'CertifyAtomicity', 'WebhookHotfix', 'Fresh')) {
    $MigratorPassword = Read-PrivateMigratorPassword
}

$DevBefore = $null
if ($Mode -in @('CertifyAtomicity', 'WebhookHotfix', 'Fresh')) {
    $DevBefore = Get-DevIdentity
}

if (-not (Test-PortAvailable)) { throw "Port $ExpectedPort is already occupied; no process was adopted or stopped." }
if (Test-Path -LiteralPath (Join-Path $ClusterData 'postmaster.pid')) { throw 'The isolated cluster is already running; it was not adopted or stopped.' }
if (-not (Test-Path -LiteralPath $PgCtlPath -PathType Leaf) -or -not (Test-Path -LiteralPath $PostgresPath -PathType Leaf)) {
    throw 'The approved PostgreSQL executables are unavailable.'
}

$StartedPid = $null
try {
    & $PgCtlPath start -D $ClusterData -l $ClusterLog -w
    if ($LASTEXITCODE -ne 0) { throw 'The isolated PostgreSQL cluster did not start.' }
    $StartedPid = Get-VerifiedClusterPid
    if ($null -eq $StartedPid) { throw 'The started PostgreSQL identity could not be verified.' }
    if ($Mode -eq 'Verify') {
        Invoke-NodeProcess "`"$HelperPath`" verify" $PrivateConfigText
    }
    elseif ($Mode -eq 'WebhookHotfix') {
        $WebhookInput = ConvertTo-Json -Compress @{
            configText = $PrivateConfigText
            migratorPassword = $MigratorPassword
        }
        try {
            Invoke-NodeProcess "`"$WebhookHotfixPath`"" $WebhookInput
        }
        finally {
            $WebhookInput = $null
            $MigratorPassword = $null
        }
    }
    else {
        $SchemaMode = if ($Mode -eq 'CertifyAtomicity') {
            'certify'
        }
        elseif ($Mode -eq 'Fresh') {
            'reset'
        }
        else {
            'bootstrap'
        }
        $BootstrapInput = ConvertTo-Json -Compress @{
            configText = $PrivateConfigText
            migratorPassword = $MigratorPassword
        }
        try {
            if ($Mode -eq 'Fresh') {
                # 3 min: comfortably above the ~30-70s estimate, and well under the SQL-level 120s
                # statement_timeout plus connect/verify overhead. Only this call site is bounded.
                Invoke-NodeProcess "`"$SchemaHelperPath`" $SchemaMode $Authorization" $BootstrapInput -TimeoutMilliseconds 180000
            }
            else {
                Invoke-NodeProcess "`"$SchemaHelperPath`" $SchemaMode" $BootstrapInput
            }
        }
        finally {
            $BootstrapInput = $null
            $MigratorPassword = $null
        }
    }
}
finally {
    if ($null -ne $StartedPid) {
        $CurrentPid = Get-VerifiedClusterPid
        if ($CurrentPid -eq $StartedPid) {
            & $PgCtlPath stop -D $ClusterData -m fast -w
            if ($LASTEXITCODE -ne 0) { throw 'Verified isolated PostgreSQL shutdown failed.' }
            if (-not (Test-PortAvailable) -or (Test-Path -LiteralPath (Join-Path $ClusterData 'postmaster.pid'))) {
                throw 'The isolated PostgreSQL cluster still appears to be running after shutdown.'
            }
            Write-Output 'Verified isolated PostgreSQL cluster stopped.'
        }
        else {
            Write-Warning 'Cluster identity changed; no blind shutdown was attempted.'
        }
    }
    $MigratorPassword = $null
    $PrivateConfigText = $null
    if ($null -ne $DevBefore -and (Get-DevIdentity) -cne $DevBefore) {
        throw 'The DEV PostgreSQL service or listener identity changed during certification.'
    }
}
