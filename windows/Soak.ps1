# Run all selected Blood logins together. Independent pools, one server.
$usagePath="$logs\usage.csv"
'timestamp,process,private_bytes,working_bytes,handles,threads,cpu_ms,peak_private_bytes,peak_working_bytes,phase,private_working_bytes' | Set-Content $usagePath -Encoding ascii
$env:BLOOD_BENCH_MODE='soak'
$env:BLOOD_BENCH_SECONDS="$Seconds"
$env:BLOOD_BENCH_BATCH='250'
$env:BLOOD_BENCH_VARIANT='blobs'
$sw=[Diagnostics.Stopwatch]::StartNew()
$participants=@($methods)
$env:MARIADB_CA_FILE="$root\ca.pem"
if($NodeScript -or $RustExe){
    $node=(Get-Command node.exe).Source
    $entry=(Resolve-Path -LiteralPath $NodeScript).Path
    $rust=(Resolve-Path -LiteralPath $RustExe).Path
    $participants+=@('node','rust')
}
foreach ($method in $participants) {
    $account=if($method -in 'node','rust'){'native'}else{$method}
    $env:MARIADB_USER=$users[$account]
    $env:MARIADB_PASSWORD=$secrets[$account]
    $env:MARIADB_AUTH=$account
    $program=switch($method){'node'{$node} 'rust'{$rust} default{"$src\maria-load.exe"}}
    $extra=@{}
    if($method -eq 'node'){$extra.ArgumentList=@('--dns-result-order=ipv4first',('"'+$entry+'"'))}
    foreach($link in 'tcp','tls') {
        $env:BLOOD_BENCH_TLS=if($link -eq 'tls'){'1'}else{'0'}
        $label="$method-$link"
        $p=Start-Process -FilePath $program @extra -WindowStyle Hidden -PassThru -RedirectStandardOutput "$logs\$label.csv" -RedirectStandardError "$logs\$label.err"
        $null=$p.Handle
        $children.Add($label,$p)
    }
}
$finished=@{}
$next=0
$sample=0
while($finished.Count -lt $children.Count) {
    if($sw.Elapsed.TotalSeconds -gt $Seconds+60){throw 'Soak watchdog'}
    foreach($label in $children.Keys){
        if($finished.ContainsKey($label)){continue}
        $p=$children[$label]
        Save-Usage $label $p
        if($p.HasExited){
            $p.WaitForExit()
            if($p.ExitCode -ne 0 -or (Get-Item "$logs\$label.err").Length){
                Get-Content "$logs\$label.err"
                throw "Failed $label ($($p.ExitCode))"
            }
            $rows=@(Import-Csv "$logs\$label.csv")
            if ($rows.Count -ne $Seconds){throw "Missing samples for $label"}
            foreach($row in $rows) {
                if($row.completed -ne '1000' -or $row.discarded -ne '0' -or $row.case -ne 'soak'){throw "Unexpected sample $label"}
            }
            $mem=[MemoryProbe]::Read($p.Handle)
            "$label,$($mem.PeakWorkingSet),$($mem.PeakCommit),$($mem.PageFaultCount),$([long]$p.TotalProcessorTime.TotalMilliseconds)" | Add-Content "$logs\peaks.csv" -Encoding ascii
            $finished.Add($label,$true)
        }
    }
    Save-Usage 'server' $db
    if($sw.Elapsed.TotalSeconds -ge $next){
        Save-Counters "sample-$next"
        "Soak t=$next s, $($children.Count) processes, $($finished.Count) complete"
        $next+=30
    }
    $sample+=1
    $delay=[Math]::Max(1,[int]($sample*1000-$sw.ElapsedMilliseconds))
    if($finished.Count -lt $children.Count){Start-Sleep -Milliseconds $delay}
}
