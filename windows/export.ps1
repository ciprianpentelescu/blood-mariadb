[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$LogDirectory,
    [Parameter(Mandatory)][ValidateSet('guides','before12','pressure','restart','test10','test11','test12','guard12','underflow12','probes10','probes11','probes12','blobs','speed','attempts','soak','recovery','pool')][string]$Name,
    [string]$Output="$PSScriptRoot\..\results"
)
$ErrorActionPreference='Stop'
$root=(Resolve-Path -LiteralPath $LogDirectory).Path
if((Split-Path -Leaf $root) -ne 'logs' -or (Get-Content -LiteralPath "$root\complete.txt" -Raw).Trim() -ne 'validated'){throw 'Expected a completed run logs directory'}
if(Get-ChildItem -LiteralPath $root -File -Filter '*.err' | Where-Object {$_.Length -gt 0}){throw 'Nonempty error log'}
$dir=Join-Path $Output $Name
if(Test-Path -LiteralPath $dir){throw 'Use an empty output location'}
$dest=(New-Item -ItemType Directory -Path $dir).FullName
# Only numeric measurements and successful tests/probes. Never copy a data
# directory, config file, certificate or private key into the report.
foreach($file in Get-ChildItem -LiteralPath $root -File){
    if($file.Name -notmatch '^(?:[a-z0-9-]+\.csv|(?:plugins|tests|complete|(?:native|ed25519|parsec)-(?:tcp|tls))\.txt)$'){continue}
    $v=[string](Get-Content -LiteralPath $file.FullName -Raw)
    if($v -match 'PRIVATE KEY|BEGIN CERTIFICATE|IDENTIFIED VIA|MYSQL_PWD|MARIADB_PASSWORD|(?:^|[^a-z])password='){throw 'Unexpected credentials in log'}
    if($file.Name -eq 'tests.txt' -and $v -notmatch 'failed=0 skipped=0 refused=0'){throw 'Incomplete tests'}
    [System.IO.File]::WriteAllText((Join-Path $dest $file.Name),$v.TrimEnd().Replace([Environment]::NewLine,[string][char]10)+[char]10,[Text.UTF8Encoding]::new($false))
}
"Saved $Name"
