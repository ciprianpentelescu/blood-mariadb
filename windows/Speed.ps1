# Serial workloads. Compare native logins, then measure each additional
# authentication method separately without changing the SQL comparison.
$node=(Get-Command node.exe).Source
$entry=(Resolve-Path -LiteralPath $NodeScript).Path
$rust=(Resolve-Path -LiteralPath $RustExe).Path
$env:MARIADB_CA_FILE="$root\ca.pem"
$env:BLOOD_BENCH_ROUNDS='1'
$env:BLOOD_BENCH_WRITES='0'
$clients=@('blood040','node','rust')
'round,order,client,link,label,mode' | Set-Content "$logs\order.csv" -Encoding ascii
# Re-run a complete read-only benchmark process only after an explicitly
# recognized timeout. Always preserve partial records and the failure count.
'label,attempt,completed_cases,reason' | Set-Content "$logs\interruptions.csv" -Encoding ascii
function Invoke-SpeedClient([string]$Program,[string[]]$Arguments,[string]$Label,[int]$Limit) {
    for($attempt=1;;$attempt++) {
        try {
            Invoke-TestClient -Program $Program -Arguments $Arguments -Label $Label -Limit $Limit
            return
        } catch {
            $message=Get-Content -LiteralPath "$logs\$Label.err" -Raw
            if($attempt -gt $RetryTimeouts -or $message -notmatch '(?i)Error\.Timeout|connection timeout|ER_CONNECTION_TIMEOUT|ETIMEDOUT'){throw}
            $interrupted="interrupted-$Label-$attempt"
            Copy-Item -LiteralPath "$logs\$Label.csv" -Destination "$logs\$interrupted.csv"
            $partial=@(Import-Csv "$logs\$interrupted.csv")
            "$Label,$attempt,$($partial.Count),connection-timeout" | Add-Content "$logs\interruptions.csv" -Encoding ascii
            Save-Counters $interrupted
            "Retained incomplete $Label, repeating the full read-only process"
            Start-Sleep -Milliseconds 500
        }
    }
}
for($round=1;$round -le $Rounds;$round++){
    $links=if ($round % 2 -eq 1){'tcp','tls'}else{'tls','tcp'}
    foreach($link in $links){
        $env:BLOOD_BENCH_TLS=if($link -eq 'tls'){'1'}else{'0'}
        $env:BLOOD_BENCH_MODE='speed'
        $env:MARIADB_USER=$users.native
        $env:MARIADB_PASSWORD=$secrets.native
        $env:MARIADB_AUTH='native'
        for($index=0;$index -lt $clients.Count;$index++){
            $offset=if($link -eq 'tcp'){0}else{1}
            $client=$clients[($round-1+$index+$offset)%$clients.Count]
            $label="$client-$link-$round"
            $program=switch($client){ 'node'{$node} 'rust'{$rust} default{"$src\maria-load.exe"} }
            $params=@()
            if($client -eq 'node'){$params=@('--dns-result-order=ipv4first',('"'+$entry+'"'))}
            Invoke-SpeedClient -Program $program -Arguments $params -Label $label -Limit 100
            $rows=@(Import-Csv -LiteralPath "$logs\$label.csv")
            if ($rows.Count -ne 13 -or $rows[0].case -ne 'connect_close' -or $rows[0].transport -ne $link -or $rows[0].completed -ne '100'){throw "Unexpected measurement $label"}
            "$round,$index,$client,$link,$label,speed" | Add-Content "$logs\order.csv" -Encoding ascii
            Save-Counters $label
        }
        foreach($method in $methods){
            if($method -eq 'native'){continue}
            $env:BLOOD_BENCH_MODE='connect'
            $env:MARIADB_USER=$users[$method]
            $env:MARIADB_PASSWORD=$secrets[$method]
            $env:MARIADB_AUTH=$method
            $label="$method-$link-$round"
            Invoke-SpeedClient -Program "$src\maria-load.exe" -Arguments @() -Label $label -Limit 80
            $rows=@(Import-Csv -LiteralPath "$logs\$label.csv")
            if($rows.Count -ne 1 -or $rows[0].completed -ne '100'){throw "Unexpected measurement $label"}
            "$round,$index,$method,$link,$label,connect" | Add-Content "$logs\order.csv" -Encoding ascii
            Save-Counters $label
            $index++
        }
        "Speed $link round $round of $Rounds complete"
    }
}
