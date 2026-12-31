$env:BLOOD_BENCH_MODE='recovery'
$env:BLOOD_BENCH_ROUNDS="$Rounds"
foreach ($link in 'tcp','tls') {
    $env:BLOOD_BENCH_TLS=if($link -eq 'tls'){'1'}else{'0'}
    $label="recovery-$link"
    Invoke-TestClient -Program "$src\maria-load.exe" -Arguments @() -Label $label -Limit ($Rounds*5+30)
    $rows=@(Import-Csv "$logs\$label.csv")
    if ($rows.Count -ne 2*$Rounds) {throw "Recovery count $link"}
    foreach ($case in 'timeout_recovery','stale_recovery') {
        $picks=@($rows | Where-Object {$_.case -eq $case})
        if ($picks.Count -ne $Rounds -or $picks[-1].discarded -ne "$Rounds" -or $picks[-1].idle -ne '1'){throw "Recovery mismatch $link $case"}
    }
    Save-Counters $label
}

# A timed out client closes after 80 ms. The server may still be finishing
# SLEEP(0.25). Observe that the last prepared handle really disappears.
for($attempt=0;$attempt -lt 50;$attempt++){
    $pending=Invoke-TestSql "SELECT VARIABLE_VALUE FROM information_schema.GLOBAL_STATUS WHERE VARIABLE_NAME='PREPARED_STMT_COUNT'"
    if($pending -eq '0'){break}
    Start-Sleep -Milliseconds 100
}
if($pending -ne '0'){throw 'Outstanding server statement after recovery deadline'}
