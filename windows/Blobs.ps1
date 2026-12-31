# Fresh processes with independent process lifetime peaks. No clients overlap.
$old=(Resolve-Path -LiteralPath $OldExe).Path
$rust=(Resolve-Path -LiteralPath $RustExe).Path
$node=(Get-Command node.exe).Source
$entry=(Resolve-Path -LiteralPath $NodeScript).Path
$env:BLOOD_BENCH_MODE='memory'
$env:MARIADB_CA_FILE="$root\ca.pem"
$clients=@('blood030','blood040','node','rust','inline','changed','bound','moved')
'round,order,client,link,label,case' | Set-Content "$logs\order.csv" -Encoding ascii
for($round=1;$round -le $Rounds;$round++){
    $links=if ($round % 2 -eq 1){'tcp','tls'}else{'tls','tcp'}
    foreach($link in $links){
        $env:BLOOD_BENCH_TLS=if($link -eq 'tls'){'1'}else{'0'}
        for($index=0;$index -lt $clients.Count;$index++){
            $offset=if($link -eq 'tcp'){0}else{3}
            $client=$clients[($round-1+$index+$offset)%$clients.Count]
            $label="$client-$link-$round"
            $env:BLOOD_BENCH_CASE=switch($client){ 'changed'{'blob_changed'} 'moved'{'blob_moved'} 'bound'{'blob_bound'} default{'blob_1m'} }
            $env:BLOOD_BENCH_VARIANT=if ($client -eq 'inline'){'inline'}else{$null}
            $program=switch($client){ 'blood030'{$old} 'node'{$node} 'rust'{$rust} default{"$src\maria-load.exe"} }
            $params=@()
            if($client -eq 'node'){$params=@('--dns-result-order=ipv4first',('"'+$entry+'"'))}
            Invoke-TestClient -Program $program -Arguments $params -Label $label -Limit 55
            $rows=@(Import-Csv -LiteralPath "$logs\$label.csv")
            if ($rows.Count -ne 1 -or $rows[0].case -ne $env:BLOOD_BENCH_CASE -or $rows[0].transport -ne $link -or $rows[0].completed -ne '100' -or $rows[0].bytes_per_op -ne '1048576'){throw "Unexpected measurement $label"}
            "$round,$index,$client,$link,$label,$env:BLOOD_BENCH_CASE" | Add-Content "$logs\order.csv" -Encoding ascii
            Save-Counters $label
        }
        "BLOB $link round $round of $Rounds complete"
    }
}
