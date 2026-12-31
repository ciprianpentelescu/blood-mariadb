[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$WorkDir,
    [Parameter(Mandatory)][string]$Maria10,
    [Parameter(Mandatory)][string]$Maria11,
    [Parameter(Mandatory)][string]$Maria12,
    [string]$RustExe="$PSScriptRoot\..\rust\target\release\maria-rust.exe",
    [ValidateRange(1024,65535)][int]$Port=43990
)
# Reproduce the complete validation on disposable loopback instances.
# Build all executable clients first. Use a new directory and an unused port.
$ErrorActionPreference='Stop'
if(Test-Path -LiteralPath $WorkDir){throw 'Use a fresh, private test directory'}
$rootOut=(New-Item -ItemType Directory -Path $WorkDir).FullName
$output=(New-Item -ItemType Directory -Path "$rootOut\results").FullName
$repo=(Resolve-Path -LiteralPath "$PSScriptRoot\..").Path
$servers=@{10=$Maria10; 11=$Maria11; 12=$Maria12}
$bench=@{RustExe=(Resolve-Path -LiteralPath $RustExe).Path; NodeScript="$repo\node\bench.mjs"}
function Invoke-Suite([string]$Name,[string]$Mode,[int]$Version=12,[hashtable]$Options=@{}) {
    & "$PSScriptRoot\server.ps1" -WorkDir "$rootOut\$Name" -Mode $Mode -MariaDBRoot $servers[$Version] -Port $Port @Options
    & "$PSScriptRoot\export.ps1" -LogDirectory "$rootOut\$Name\logs" -Name $Name -Output $output
}
Push-Location "$repo\blood"
$previousCache=$env:BLOOD_NO_VERDICT_CACHE
try {
$env:BLOOD_NO_VERDICT_CACHE='1'
$report=@('Blood MariaDB 0.4.0, Windows x64')
$report+=(& blood --version)
$report+=(& blood check --frozen); if($LASTEXITCODE){throw 'check'}
$report+=(& blood lint); if($LASTEXITCODE){throw 'lint'}
$report+=(& blood test --engine vm --skip-tag live); if($LASTEXITCODE){throw 'offline'}
$report+=(& blood test --engine vm -k 'wire length and packet sequence property' --seeds 0:1024); if($LASTEXITCODE){throw 'seeds'}
$report+=(& blood test --guard --skip-tag live); if($LASTEXITCODE){throw 'guard'}
$report
[IO.File]::WriteAllText("$output\offline.txt",($report -join [char]10)+[char]10,[Text.UTF8Encoding]::new($false))
} finally {
    $env:BLOOD_NO_VERDICT_CACHE=$previousCache
    Pop-Location
}
$before=(New-Item -ItemType Directory -Path "$rootOut\previous").FullName
foreach($sub in '','loadtest','example','poolsize'){
    $old=Join-Path "$repo\baseline" $sub
    $copy=Join-Path $before $sub
    if($sub){$null=New-Item -ItemType Directory -Path $copy}
    foreach($f in Get-ChildItem -LiteralPath $old -File){
        if($f.Extension -in '.blood','.lock'){Copy-Item -LiteralPath $f.FullName -Destination $copy}
    }
}
Copy-Item -LiteralPath "$repo\before.blood" -Destination $before
Invoke-Suite 'before12' Test 12 @{Driver=$before;Filter='old driver observation'}
foreach($major in 10,11,12){
    Invoke-Suite "test$major" Test $major
    Invoke-Suite "probes$major" Probes $major
}
Invoke-Suite 'guard12' Test 12 @{Guard=$true}
Invoke-Suite 'underflow12' Test 12 @{GuardUnderflow=$true}
& "$PSScriptRoot\guides.ps1" -WorkDir "$rootOut\examples" -MariaDBRoot $Maria12 -Port $Port -Output $output
Invoke-Suite 'pressure' Pressure 12 @{Rounds=3}
Invoke-Suite 'restart' Restart 12 @{Rounds=3}
Invoke-Suite 'pool' Footprint
Invoke-Suite 'soak' Soak 12 ($bench+@{Seconds=600})
Invoke-Suite 'blobs' Blobs 12 ($bench+@{OldExe="$repo\baseline\maria-load.exe";Rounds=8})
Invoke-Suite 'speed' Speed 12 ($bench+@{Rounds=3;RetryTimeouts=2})
Invoke-Suite 'recovery' Recovery 12 @{Rounds=10}
Invoke-Suite 'attempts' Attempts 12 $bench
& node "$repo\analyze.mjs" $output
if($LASTEXITCODE){throw 'Incomplete data'}
Push-Location $rootOut
try {
    & node --test "$repo\results.test.mjs"
    if($LASTEXITCODE){throw 'Result tests failed'}
} finally {Pop-Location}
& node "$repo\report.mjs" $rootOut
if($LASTEXITCODE){throw 'Report generation failed'}
"Verified results in $output. Only share the sanitized results, never a server directory."
