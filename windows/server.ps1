[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$MariaDBRoot,
    [Parameter(Mandatory)][string]$WorkDir,
    [string]$Driver = "$PSScriptRoot\..\blood",
    [ValidateSet('Check','Test','Probes','Soak','Blobs','Speed','Attempts','Recovery','Footprint','Pressure','Restart')][string]$Mode='Test',
    [string]$Filter,
    [string]$OldExe,
    [string]$RustExe,
    [string]$NodeScript,
    [ValidateRange(1024,65535)][int]$Port=43990,
    [ValidateRange(10,600)][int]$Seconds=600,
    [ValidateRange(1,12)][int]$Rounds=6,
    [ValidateRange(0,2)][int]$RetryTimeouts=0,
    [switch]$Guard,
    [switch]$GuardUnderflow,
    [switch]$SkipParsec
)
$ErrorActionPreference='Stop'
$base=(Resolve-Path -LiteralPath $MariaDBRoot).Path
$src=(Resolve-Path -LiteralPath $Driver).Path
$versionInfo=(& "$base\bin\mariadbd.exe" --no-defaults --version) -join ' '
if($LASTEXITCODE -or $versionInfo -notmatch '(\d+\.\d+\.\d+)-MariaDB'){throw 'Expected MariaDB'}
$dbVersion=$Matches[1]
if (([Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners()).Port -contains $Port) {throw 'Choose an unused port'}
if(Test-Path -LiteralPath $WorkDir){throw 'Use a fresh private directory for this test.'}
$root=(New-Item -ItemType Directory -Path $WorkDir).FullName
$data="$root\database"
$logs=(New-Item -ItemType Directory -Path "$root\logs").FullName
$adminArgs=@('--no-defaults','--host=127.0.0.1',"-P$Port",'-uroot','--skip-ssl','--batch','--skip-column-names')
function New-TestSecret {
    $rng=[Security.Cryptography.RandomNumberGenerator]::Create()
    try { $bytes=New-Object byte[] 24; $rng.GetBytes($bytes); [Convert]::ToBase64String($bytes) }
    finally {$rng.Dispose()}
}
function Invoke-TestSql([string]$Query) {
    $env:MYSQL_PWD=$adminSecret
    try {
        $response=$Query | & "$base\bin\mariadb.exe" @adminArgs
        if($LASTEXITCODE){throw 'Test setup or status query failed'}
        $response
    } finally { $env:MYSQL_PWD=$null }
}
function Confirm-TestListener {
    for ($i=0;$i -lt 150;$i++){
        if($db.HasExited){ Get-Content "$data\driver.log" -Tail 8;throw 'Startup failed' }
        if(([Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners()).Port -contains $Port){break}
        Start-Sleep -Milliseconds 100
    }
    foreach($address in '127.0.0.1','::1'){
        $listener=Get-NetTCPConnection -State Listen -LocalPort $Port -LocalAddress $address
        if($db.HasExited -or $listener.OwningProcess -ne $db.Id){throw 'Unexpected listener'}
    }
}
function Save-Counters([string]$Label) {
    $query="SHOW GLOBAL STATUS WHERE Variable_name IN ('Uptime','Ssl_finished_accepts','Com_stmt_execute','Com_stmt_prepare','Com_stmt_send_long_data','Com_stmt_close','Com_commit','Com_rollback','Aborted_clients','Aborted_connects','Connections','Threads_connected','Max_used_connections','Prepared_stmt_count','Bytes_received','Bytes_sent','Com_select','Com_update','Com_insert','Com_reset_connection','Com_kill','Com_set_option')"
    $stamp=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    Invoke-TestSql $query | ForEach-Object {"$stamp,$Label,"+$_.Replace([char]9,[char]44)} | Add-Content "$logs\server.csv" -Encoding ascii
}
function Invoke-TestClient([string]$Program,[string[]]$Arguments,[string]$Label,[int]$Limit=60) {
    $extra=@{}
    if ($Arguments.Count) {$extra.ArgumentList=$Arguments}
    $p=Start-Process -FilePath $Program @extra -WindowStyle Hidden -PassThru -RedirectStandardOutput "$logs\$Label.csv" -RedirectStandardError "$logs\$Label.err"
    $null=$p.Handle
    try {
        if(!$p.WaitForExit($Limit*1000)){ $p.Kill(); throw "Watchdog $Label" }
        $p.WaitForExit()
        if($p.ExitCode -ne 0 -or (Get-Item -LiteralPath "$logs\$Label.err").Length){
            Get-Content -LiteralPath "$logs\$Label.err" | Write-Output
            throw "Failed $Label ($($p.ExitCode))"
        }
        $mem=[MemoryProbe]::Read($p.Handle)
        $cpu=[long]$p.TotalProcessorTime.TotalMilliseconds
        "$Label,$($mem.PeakWorkingSet),$($mem.PeakCommit),$($mem.PageFaultCount),$cpu" | Add-Content "$logs\peaks.csv" -Encoding ascii
    } finally { $p.Dispose() }
}
$keys=@('MYSQL_PWD','MARIADB_HOST','MARIADB_USER','MARIADB_PASSWORD','MARIADB_DATABASE','MARIADB_PORT','MARIADB_CA_FILE','MARIADB_AUTH','BLOOD_THREADS','BLOOD_NO_VERDICT_CACHE','BLOOD_MARIA_LIVE','BLOOD_MARIA_IPV6','BLOOD_MARIA_TEST_CA','BLOOD_MARIA_ED_PASSWORD','BLOOD_MARIA_PARSEC_PASSWORD','BLOOD_MARIA_FAULT_TESTS','BLOOD_BENCH_MODE','BLOOD_BENCH_TLS','BLOOD_BENCH_SECONDS','BLOOD_BENCH_BATCH','BLOOD_BENCH_ROUNDS','BLOOD_BENCH_WRITES','BLOOD_BENCH_CASE','BLOOD_BENCH_SIZE','BLOOD_BENCH_VARIANT','BLOOD_BENCH_SYNC')
$saved=@{}
foreach($key in $keys){$saved[$key]=[Environment]::GetEnvironmentVariable($key); [Environment]::SetEnvironmentVariable($key,$null)}
$adminSecret=[guid]::NewGuid().ToString('N')
$db=$null
$verified=$false
$children=@{}
Push-Location $src
try {
    if ($Mode -eq 'Restart' -and $Rounds -gt 10) { throw 'At most ten restarts in this test' }
    Copy-Item -LiteralPath "$PSScriptRoot\test-certs.ps1" -Destination $root
    & "$root\test-certs.ps1" -IpSan:($Mode -in 'Blobs','Soak','Speed','Attempts')
    & "$base\bin\mariadb-install-db.exe" "--datadir=$data" "--password=$adminSecret" | Out-Null
    if($LASTEXITCODE){throw 'MariaDB initialization failed'}
    $argsDb=@('--no-defaults',('--basedir="'+$base+'"'),('--datadir="'+$data+'"'),
        '--bind-address=127.0.0.1,::1',"--port=$Port",'--log-error=driver.log','--max-allowed-packet=64M','--skip-name-resolve',
        '--plugin-load-add=auth_ed25519',('--ssl-ca="'+$root+'\ca.pem"'),('--ssl-cert="'+$root+'\server.pem"'),('--ssl-key="'+$root+'\server.key"'))
    if ($Mode -eq 'Recovery') { $argsDb+='--wait-timeout=2' }
    if (!$SkipParsec -and (Test-Path -LiteralPath "$base\lib\plugin\auth_parsec.dll")) { $argsDb+='--plugin-load-add=auth_parsec' }
    $db=Start-Process -FilePath "$base\bin\mariadbd.exe" -WindowStyle Hidden -ArgumentList $argsDb -PassThru
    Confirm-TestListener
    $verified=$true
    $plugins=@(Invoke-TestSql "SELECT LOWER(PLUGIN_NAME) FROM information_schema.PLUGINS WHERE PLUGIN_TYPE='AUTHENTICATION' AND PLUGIN_STATUS='ACTIVE' ORDER BY PLUGIN_NAME")
    if($plugins -notcontains 'ed25519'){throw 'The Ed25519 test plugin did not start'}
    $parsec=($plugins -contains 'parsec') -and !$SkipParsec
    "MariaDB $dbVersion, active auth plugins: $($plugins -join ', ')" | Tee-Object "$logs\plugins.txt"
    $env:MARIADB_USER='blood_client'
    $env:MARIADB_PASSWORD=New-TestSecret
    $env:MARIADB_DATABASE='blood_test'
    $env:MARIADB_HOST='127.0.0.1'
    $env:MARIADB_PORT="$Port"
    $env:BLOOD_MARIA_TEST_CA=Get-Content -Raw -LiteralPath "$root\ca.pem"
    $env:BLOOD_MARIA_ED_PASSWORD=New-TestSecret
    $env:BLOOD_THREADS='8'
    $env:BLOOD_NO_VERDICT_CACHE='1'
    $env:BLOOD_MARIA_LIVE='1'
    $env:BLOOD_MARIA_IPV6='1'
    $env:BLOOD_MARIA_FAULT_TESTS='1'
    $setup="CREATE DATABASE blood_test CHARACTER SET utf8mb4;"
    foreach($addr in '127.0.0.1','::1'){
        $setup+="CREATE USER 'blood_client'@'$addr' IDENTIFIED BY '$env:MARIADB_PASSWORD'; GRANT ALL ON blood_test.* TO 'blood_client'@'$addr';"
    }
    $setup+="CREATE USER 'blood_ed'@'127.0.0.1' IDENTIFIED VIA ed25519 USING PASSWORD('$env:BLOOD_MARIA_ED_PASSWORD'); GRANT ALL ON blood_test.* TO 'blood_ed'@'127.0.0.1';"
    if($parsec){
        $env:BLOOD_MARIA_PARSEC_PASSWORD='demo-'+(New-TestSecret)
        $setup+="CREATE USER 'blood_parsec'@'127.0.0.1' IDENTIFIED VIA parsec USING PASSWORD('$env:BLOOD_MARIA_PARSEC_PASSWORD'); GRANT ALL ON blood_test.* TO 'blood_parsec'@'127.0.0.1';"
    }
    Invoke-TestSql $setup
    $setup=$null
    'timestamp,stage,name,value' | Set-Content "$logs\server.csv" -Encoding ascii
    'label,peak_rss,peak_commit,page_faults,cpu_ms' | Set-Content "$logs\peaks.csv" -Encoding ascii
    Save-Counters 'baseline'
    $users=@{native='blood_client';ed25519='blood_ed';parsec='blood_parsec'}
    $secrets=@{native=$env:MARIADB_PASSWORD;ed25519=$env:BLOOD_MARIA_ED_PASSWORD;parsec=$env:BLOOD_MARIA_PARSEC_PASSWORD}
    $methods=@('native','ed25519')
    if($parsec){$methods+='parsec'}
    if ($Mode -eq 'Test') {
        $options=@('test','--release','--show-output')
        if($Guard){$options[1]='--guard'}
        if($GuardUnderflow){$options[1]='--guard=underflow'}
        if(!$parsec){$options+=@('--skip-tag','parsec')}
        if($Filter){$options+=@('-k',$Filter)}
        & blood @options | Tee-Object -FilePath "$logs\tests.txt"
        if ($LASTEXITCODE){throw 'Blood test failure'}
    } elseif ($Mode -eq 'Probes') {
        foreach ($method in $methods) {
            $env:MARIADB_USER=$users[$method]
            $env:MARIADB_PASSWORD=$secrets[$method]
            $env:MARIADB_AUTH=$method
            foreach($transport in 'tcp','tls') {
                $env:MARIADB_HOST=if ($transport -eq 'tcp'){'127.0.0.1'}else{'localhost'}
                $env:MARIADB_CA_FILE=if ($transport -eq 'tcp'){$null}else{"$root\ca.pem"}
                & "$src\maria-probe.exe" | Tee-Object "$logs\$method-$transport.txt"
                if ($LASTEXITCODE) {throw "Probe $method $transport failed"}
                Save-Counters "$method-$transport"
            }
        }
    } elseif ($Mode -ne 'Check') {
        . "$PSScriptRoot\memory.ps1"
        . "$PSScriptRoot\$Mode.ps1"
    }
    Save-Counters 'done'
    'validated' | Set-Content "$logs\complete.txt" -Encoding ascii
    "Completed $Mode $dbVersion in $logs"
} finally {
    foreach ($p in $children.Values){if(!$p.HasExited){$p.Kill()}; $p.Dispose()}
    if($db){
        if(!$db.HasExited -and $verified) {
            $env:MYSQL_PWD=$adminSecret
            $shutArgs=$adminArgs[0..4]
            & "$base\bin\mariadb-admin.exe" @shutArgs shutdown
        }
        if(!$db.WaitForExit(6000)){$db.Kill()}
        $db.Dispose()
    }
    $adminSecret=$null
    $secrets=$null
    $setup=$null
    foreach($key in $keys){[Environment]::SetEnvironmentVariable($key,$saved[$key])}
    Pop-Location
}
