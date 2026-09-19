$ErrorActionPreference = 'Stop'
$RunPath = Join-Path $PSScriptRoot 'sec2PermRun.ps1'
$Source = Get-Content -LiteralPath $RunPath -Raw
$AssertionCount = 0

function Assert-True([bool]$Condition, [string]$Description) {
    $script:AssertionCount += 1
    if (-not $Condition) { throw $Description }
}

$OfflineStart = $Source.IndexOf("if (`$Mode -eq 'Offline')")
$LiveStart = $Source.IndexOf("`$Report = New-SanitizedResult", $OfflineStart)
Assert-True ($OfflineStart -ge 0 -and $LiveStart -gt $OfflineStart) 'offline contract branch was not found'
$OfflineSource = $Source.Substring($OfflineStart, $LiveStart - $OfflineStart)
Assert-True (([regex]::Matches($OfflineSource, 'Invoke-NodeChild')).Count -eq 1) 'offline contract does not have exactly one Node invocation'
Assert-True ($OfflineSource -notmatch 'PgCtlPath|PostgresPath|Read-PrivateMigratorPassword|Invoke-LivePreflight|Recovery|Fresh') 'offline contract can reach a forbidden live operation'

$Cases = @(
    @{ name = 'abort'; outcome = 'ABORT'; code = 'LAUNCHER_INPUT_INVALID'; marker = $true },
    @{ name = 'inconclusive'; outcome = 'INCONCLUSIVE'; code = 'LAUNCHER_INPUT_INVALID'; marker = $true },
    @{ name = 'pass'; outcome = 'PASS'; code = $null; marker = $true },
    @{ name = 'malformed-json'; outcome = 'INCONCLUSIVE'; code = 'SUPERVISOR_RESULT_PROCESSING_FAILED'; marker = $true },
    @{ name = 'missing-marker'; outcome = 'INCONCLUSIVE'; code = 'NODE_INITIALIZATION_MARKER_MISSING'; marker = $false },
    @{ name = 'unknown-stage'; outcome = 'ABORT'; code = 'LAUNCHER_INPUT_INVALID'; marker = $true },
    @{ name = 'truncated-json'; outcome = 'INCONCLUSIVE'; code = 'SUPERVISOR_RESULT_PROCESSING_FAILED'; marker = $true },
    @{ name = 'extra-stderr'; outcome = 'ABORT'; code = 'LAUNCHER_INPUT_INVALID'; marker = $true },
    @{ name = 'nonzero'; outcome = 'ABORT'; code = 'NODE_CHILD_FAILED'; marker = $true },
    @{ name = 'malformed-lifecycle'; outcome = 'INCONCLUSIVE'; code = 'SUPERVISOR_RESULT_PROCESSING_FAILED'; marker = $true },
    @{ name = 'crlf'; outcome = 'ABORT'; code = 'LAUNCHER_INPUT_INVALID'; marker = $true }
)

foreach ($Case in $Cases) {
    $Output = @(& powershell -NoProfile -ExecutionPolicy Bypass -File $RunPath -Mode Offline -OfflineContractCase $Case.name)
    Assert-True ($LASTEXITCODE -eq 0) "$($Case.name): supervisor exited nonzero"
    Assert-True ($Output.Count -eq 1) "$($Case.name): stdout was not exactly one JSON record"
    try { $Result = $Output[0] | ConvertFrom-Json -ErrorAction Stop }
    catch { throw "$($Case.name): stdout was not valid final JSON: $($_.Exception.Message)" }
    Assert-True ($Result.schemaVersion -ceq 'sec2-perm-result-v1' -and $Result.mode -ceq 'SEC2-PERM') "$($Case.name): final identity was invalid"
    Assert-True ($Result.outcome -ceq $Case.outcome) "$($Case.name): expected $($Case.outcome), received $($Result.outcome)"
    Assert-True ($Result.lifecycle.offlineContractNodeInvocations -eq 1) "$($Case.name): did not spawn exactly one Node child"
    Assert-True ($Result.lifecycle.nodeInitializationMarkerReceived -eq $Case.marker) "$($Case.name): marker evidence was incorrect"
    Assert-True ($Result.lifecycle.supervisorLastStage -ceq 'NODE_INITIALIZATION') "$($Case.name): stderr stage parsing was incorrect"
    Assert-True ($Result.lifecycle.stageElapsedMs -is [ValueType] -and $Result.lifecycle.stageElapsedMs -ge 0 -and $Result.lifecycle.stageElapsedMs -lt 999999) "$($Case.name): stageElapsedMs was not PowerShell-owned"
    Assert-True ($Result.lifecycle.shutdown -ceq 'NOT_STARTED') "$($Case.name): offline contract crossed the PostgreSQL boundary"
    $ActualCode = if ($null -eq $Result.errors.primary) { $null } else { $Result.errors.primary.code }
    Assert-True ($ActualCode -ceq $Case.code) "$($Case.name): controlled error evidence was incorrect"
}

Write-Output "SEC2 Permissions cross-process contract: PASS ($($Cases.Count) cases, $AssertionCount assertions)"
