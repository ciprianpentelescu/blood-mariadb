# Record every attempt. No retries. Verify the advertised transport on
# one separate control session before each measured process.
$rust=Join-Path (Split-Path -Parent (Resolve-Path -LiteralPath $RustExe).Path) 'reconnect.exe'
$entry=Join-Path (Split-Path -Parent (Resolve-Path -LiteralPath $NodeScript).Path) 'reconnect.mjs'
$node=(Get-Command node.exe).Source
$env:MARIADB_CA_FILE="$root\ca.pem"
'client,link,label,attempts' | Set-Content "$logs\order.csv" -Encoding ascii
$participants=@('native','rust','ed25519','node','parsec')
foreach($client in $participants) {
    $account=if($client -in 'node','rust'){'native'}else{$client}
    if($account -notin $methods){continue}
    $env:MARIADB_USER=$users[$account]
    $env:MARIADB_PASSWORD=$secrets[$account]
    $env:MARIADB_AUTH=$account
    $program=switch($client){'node'{$node} 'rust'{$rust} default{"$PSScriptRoot\..\attempts\maria-attempts.exe"}}
    $params=@()
    if($client -eq 'node'){$params=@('--dns-result-order=ipv4first',('"'+$entry+'"'))}
    $links=if ($client -in 'node','rust'){'tls','tcp'}else{'tcp','tls'}
    foreach($link in $links){
        $env:BLOOD_BENCH_TLS=if($link -eq 'tls'){'1'}else{'0'}
        $count=if($link -eq 'tls'){300}else{1000}
        $label="$client-$link"
        Invoke-TestClient -Program $program -Arguments $params -Label $label -Limit 100
        $rows=@(Import-Csv "$logs\$label.csv")
        if($rows.Count -ne $count){throw "Incomplete $label"}
        "$client,$link,$label,$count" | Add-Content "$logs\order.csv" -Encoding ascii
        Save-Counters $label
        $errors=@($rows | Where-Object {$_.status -ne 'ok'}).Count
        "$label $($rows.Count) attempts $errors errors"
    }
}
