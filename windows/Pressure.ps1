# The two serial clients each run eight workers with a shared two-slot pool.
$env:BLOOD_BENCH_MODE='pressure'
$env:BLOOD_BENCH_ROUNDS="$Rounds"
$env:BLOOD_BENCH_BATCH='500'
foreach($link in 'tcp','tls'){
    $env:BLOOD_BENCH_TLS=if($link -eq 'tls'){'1'}else{'0'}
    $label="pressure-$link"
    Invoke-TestClient -Program "$src\maria-load.exe" -Arguments @() -Label $label -Limit ($Rounds*45+30)
    $rows=@(Import-Csv "$logs\$label.csv")
    if($rows.Count -ne $Rounds){throw "Missing pressure data $link"}
    foreach($row in $rows){
        if($row.transport -ne $link -or $row.completed -ne '4000' -or $row.peak_open -ne '2' -or $row.idle -ne '2' -or $row.drained -ne '2'){throw "Incorrect pressure data $link"}
        if($row.discarded -ne '0' -or $row.busy -ne '0' -or $row.timeouts -ne '0' -or $row.failed -ne '0'){throw "Failed pressure check $link"}
    }
    Save-Counters $label
    "Verified $($rows.Count * 4000) checkouts on $link"
}
