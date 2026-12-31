# Measure capacities exposed by Blood and resident memory reported by Windows.
$usagePath="$logs\usage.csv"
'timestamp,process,private_bytes,working_bytes,handles,threads,cpu_ms,peak_private_bytes,peak_working_bytes,phase,private_working_bytes' | Set-Content $usagePath -Encoding ascii
'timestamp,process,phase' | Set-Content "$logs\phases.csv" -Encoding ascii
$env:BLOOD_BENCH_VARIANT='blobs'
foreach($size in 1,8,16){
    $env:BLOOD_BENCH_SIZE="$size"
    foreach($link in 'tcp','tls'){
        $env:BLOOD_BENCH_TLS=if($link -eq 'tls'){'1'}else{'0'}
        $label="pool-$link-$size"
        $p=Start-Process -FilePath "$src\poolsize.exe" -WindowStyle Hidden -PassThru -RedirectStandardOutput "$logs\$label.csv" -RedirectStandardError "$logs\$label.err"
        $null=$p.Handle
        $children.Add($label,$p)
        $sw=[Diagnostics.Stopwatch]::StartNew()
        $phase='opening'
        while(!$p.HasExited) {
            if($sw.Elapsed.TotalSeconds -gt 75){throw 'Pool watchdog'}
            $progress=@(Get-Content -LiteralPath "$logs\$label.csv")
            $now=if($progress -contains "idle,$size"){'idle'}elseif($progress -contains "held,$size"){'held'}else{'opening'}
            if($now -ne $phase){
                $phase=$now
                "$([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()),$label,$phase" | Add-Content "$logs\phases.csv" -Encoding ascii
                Save-Counters "$label-$phase"
            }
            Save-Usage $label $p
            Start-Sleep -Milliseconds 100
        }
        $p.WaitForExit()
        if($p.ExitCode -ne 0 -or (Get-Item "$logs\$label.err").Length -or $phase -ne 'idle'){
            Get-Content "$logs\$label.err"
            throw "Failed $label ($($p.ExitCode)) $phase"
        }
        $mem=[MemoryProbe]::Read($p.Handle)
        "$label,$($mem.PeakWorkingSet),$($mem.PeakCommit),$($mem.PageFaultCount),$([long]$p.TotalProcessorTime.TotalMilliseconds)" | Add-Content "$logs\peaks.csv" -Encoding ascii
        Save-Counters "$label-closed"
        "$label verified"
    }
}
