# Keep both clients running, stop only this disposable server, and reuse
# its private InnoDB files. A separate observer checks committed values.
$sync=(New-Item -ItemType Directory -Path "$root\stages").FullName
$env:BLOOD_BENCH_MODE='restart'
$env:BLOOD_BENCH_ROUNDS="$Rounds"
$env:BLOOD_BENCH_SYNC=$sync
$null=New-Item -ItemType File -Path "$sync\isolated"
'round,before_tcp,before_tls,after_tcp,after_tls,shutdown_ms,startup_ms' | Set-Content "$logs\restart-server.csv" -Encoding ascii
function Wait-Stage([string]$Name){
    $clock=[Diagnostics.Stopwatch]::StartNew()
    while(!(Test-Path -LiteralPath "$sync\$Name")){
        foreach ($label in $children.Keys){
            if ($children[$label].HasExited) {
                Get-Content -LiteralPath "$logs\$label.err"
                throw "Unexpected exit of $label while waiting for $Name"
            }
        }
        if($clock.Elapsed.TotalSeconds -gt 35){throw "Missing signal $Name"}
        Start-Sleep -Milliseconds 25
    }
}
function Read-Values([int]$Expected) {
    $values=Invoke-TestSql 'SELECT a.n,b.n FROM blood_test.blood_restart_tcp a CROSS JOIN blood_test.blood_restart_tls b'
    $both=$values -split '\t'
    if($both.Count -ne 2 -or $both[0] -ne "$Expected" -or $both[1] -ne "$Expected"){ throw 'The separate observer saw an unexpected committed value' }
    $both -join ','
}
foreach($link in 'tcp','tls'){
    $env:BLOOD_BENCH_TLS=if($link -eq 'tls'){'1'}else{'0'}
    $label="restart-$link"
    $client=Start-Process -FilePath "$src\maria-load.exe" -WindowStyle Hidden -PassThru -RedirectStandardOutput "$logs\$label.csv" -RedirectStandardError "$logs\$label.err"
    $null=$client.Handle
    $children[$label]=$client
}
for($i=1;$i -le $Rounds;$i++){
    foreach($link in 'tcp','tls'){Wait-Stage "$i-$link-ready"}
    Confirm-TestListener
    $priorValues=Read-Values ($i-1)
    Save-Counters "before-$i"
    $clock=[Diagnostics.Stopwatch]::StartNew()
    $env:MYSQL_PWD=$adminSecret
    try {
        $shutArgs=$adminArgs[0..4]
        & "$base\bin\mariadb-admin.exe" @shutArgs shutdown
        if($LASTEXITCODE -or !$db.WaitForExit(8000)){throw 'Test MariaDB did not stop cleanly'}
    } finally { $env:MYSQL_PWD=$null }
    $verified=$false
    $db.Dispose()
    $db=$null
    if(([Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners()).Port -contains $Port){throw 'Port still in use'}
    if((Get-Content -LiteralPath "$data\driver.log" -Tail 1) -notmatch 'Shutdown complete$'){throw 'Missing shutdown record'}
    $downMs=$clock.ElapsedMilliseconds
    $null=New-Item -ItemType File -Path "$sync\$i-down"
    foreach($link in 'tcp','tls'){Wait-Stage "$i-$link-offline"}
    if(([Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners()).Port -contains $Port){throw 'Test port was claimed'}
    $clock.Restart()
    $db=Start-Process -FilePath "$base\bin\mariadbd.exe" -WindowStyle Hidden -ArgumentList $argsDb -PassThru
    Confirm-TestListener
    $verified=$true
    $newValues=Read-Values ($i-1)
    $upMs=$clock.ElapsedMilliseconds
    Save-Counters "after-$i"
    "$i,$priorValues,$newValues,$downMs,$upMs" | Add-Content "$logs\restart-server.csv" -Encoding ascii
    $null=New-Item -ItemType File -Path "$sync\$i-up"
    "Restart $i of $Rounds confirmed. Both uncommitted changes rolled back."
}
foreach($label in $children.Keys){
    $client=$children[$label]
    if(!$client.WaitForExit(25000)){throw "Timeout waiting for $label"}
    $client.WaitForExit()
    if($client.ExitCode -ne 0 -or (Get-Item -LiteralPath "$logs\$label.err").Length){
        Get-Content -LiteralPath "$logs\$label.err"
        throw "Failed restart client $label"
    }
    $rows=@(Import-Csv "$logs\$label.csv")
    if($rows.Count -ne $Rounds -or $rows[-1].confirmed_value -ne "$Rounds"){throw "Incomplete $label"}
    $mem=[MemoryProbe]::Read($client.Handle)
    $cpu=[long]$client.TotalProcessorTime.TotalMilliseconds
    "$label,$($mem.PeakWorkingSet),$($mem.PeakCommit),$($mem.PageFaultCount),$cpu" | Add-Content "$logs\peaks.csv" -Encoding ascii
}
$final=Read-Values $Rounds
"tcp,tls" | Set-Content "$logs\restart-final.csv" -Encoding ascii
$final | Add-Content "$logs\restart-final.csv" -Encoding ascii
