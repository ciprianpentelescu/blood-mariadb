[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$WorkDir,
    [Parameter(Mandatory)][string]$MariaDBRoot,
    [ValidateRange(1024,65535)][int]$Port=43990,
    [string]$Output
)
# Extract all ten Blood code blocks from the actual driver documentation,
# including one declaration shared with a test. Keep test scaffolding in a
# separate directory and only use a fresh server made by server.ps1.
$ErrorActionPreference='Stop'
if(Test-Path -LiteralPath $WorkDir){throw 'Use a new private directory'}
$root=(New-Item -ItemType Directory -Path $WorkDir).FullName
$repo=(Resolve-Path -LiteralPath "$PSScriptRoot\..").Path
$src=(New-Item -ItemType Directory -Path "$root\source").FullName
foreach($sub in '','loadtest','example','poolsize'){
    $from=Join-Path "$repo\blood" $sub
    $copy=Join-Path $src $sub
    if($sub){$null=New-Item -ItemType Directory -Path $copy}
    foreach($f in Get-ChildItem -LiteralPath $from -File){
        if($f.Extension -in '.blood','.lock'){Copy-Item -LiteralPath $f.FullName -Destination $copy}
    }
}
function Read-CodeBlocks([string]$Doc,[int]$Expected) {
    $text=[IO.File]::ReadAllText("$repo\blood\$Doc").Replace([string][char]13,'')
    $blocks=[regex]::Matches($text,'(?ms)^```blood\n(.+?)\n```$')
    if($blocks.Count -ne $Expected){throw "Unexpected number of code blocks in $Doc"}
    foreach($m in $blocks){$m.Groups[1].Value}
}
$readme=@(Read-CodeBlocks 'README.md' 6)
$guide=@(Read-CodeBlocks 'GUIDE.md' 3)
$ops=@(Read-CodeBlocks 'OPERATIONS.md' 1)
$common=@'
if std.sys.Env.var("BLOOD_MARIA_LIVE") != .Some("1") { fail sql.Error.Usage }
let port = std.num.parse_u64(std.sys.Env.var("MARIADB_PORT") ?? fail sql.Error.Usage) catch { _ => fail sql.Error.Usage }
let user = std.sys.Env.var("MARIADB_USER") ?? fail sql.Error.Usage
let password = std.sys.Env.var("MARIADB_PASSWORD") ?? fail sql.Error.Usage
let database = std.sys.Env.var("MARIADB_DATABASE") ?? fail sql.Error.Usage
'@
$conf='let cfg = mariadb.Config { user, password, database, port: port.to_u16() }'
function New-DocCheck([string]$Title, [string]$Code, [string]$Caps='') {
    $body=($common+[char]10+$Code).Trim().Replace([string][char]13,'')
    if($Caps){$Caps=', '+$Caps}
    $indented=($body -split [char]10 | ForEach-Object {'        '+$_}) -join [char]10
    @"
@tag("live")
test "guide snippet $Title" {
    provide { std.sys.Host$Caps } {
$indented
    }
}
"@
}
function New-DocQuery([string]$Title, [string]$Block, [string]$Setup, [string]$Assert) {
    # Insert tables and assertions around the query on the same connection.
    $open='provide { mariadb.Local, mariadb.Open(cfg) } {'
    if(!$Block.Contains($open) -or !$Block.EndsWith('}')){throw 'Unexpected query example'}
    $block=$Block.Replace('let cfg = mariadb.Config { user, password, database }',$conf)
    $code=$block.Substring(0,$block.Length-1).Replace($open,$open+[char]10+$Setup.Trim())+$Assert+[char]10+'}'
    New-DocCheck $Title $code
}
function New-DocBlob([string]$Name,[string]$Block,[string]$InName,[string]$OutName) {
    New-DocCheck $Name @"
$conf
provide { mariadb.Local, mariadb.Open(cfg) } {
    let $InName = std.bytes.Bytes.zeroed(1048576)
    ${InName}.put_u32_le(1048572, 0x0102ff00)
$Block
    assert ${OutName}.len() == 1048576 && ${OutName}[1048573] == 255 && ${OutName}[1048575] == 1
}
"@
}
$checks=@(
    'namespace example'
    $guide[0]
    New-DocQuery 'count and UTF8 city' $readme[0] @'
    let _ = sql.exec("CREATE TEMPORARY TABLE customers(city VARCHAR(64))", [])?
    let _ = sql.exec("INSERT INTO customers VALUES (CONVERT(0x53616E204A6F73C3A9 USING utf8mb4)), ('Leeds')", [])?
'@ -Assert '    assert id > 0 && count == 1'
    New-DocQuery 'derive and row' $guide[1] @'
    let _ = sql.exec("CREATE TEMPORARY TABLE customers(id BIGINT, name VARCHAR(64))", [])?
    let _ = sql.exec("INSERT INTO customers VALUES (42,'Alex')", [])?
'@ -Assert '    assert customer.id == 42 && customer.name == "Alex"'
    New-DocCheck 'TLS with the local CA' ('let ca_pem = std.sys.Env.var("BLOOD_MARIA_TEST_CA") ?? fail sql.Error.Usage'+[char]10+$readme[1].Replace('host: "db.example.org",','host: "localhost", port: port.to_u16(),'))
    New-DocCheck 'commit job' @"
$conf
provide { mariadb.Local, mariadb.Open(cfg) } {
    let _ = sql.exec("CREATE TEMPORARY TABLE jobs(label VARCHAR(20)) ENGINE=InnoDB", [])?
$($readme[2])
    assert sql.scalar<i64>("SELECT COUNT(*) FROM jobs WHERE label='new'", [])? == 1
}
"@
    New-DocCheck 'immediate checkout' ($conf+[char]10+$readme[3].Replace('let stats = pool.stats()',('let stats = pool.stats()'+[char]10+'    assert stats.open == 1 && stats.idle == 1')))
    New-DocCheck 'bounded pool' ($conf+[char]10+$readme[4]+[char]10+'assert stats.open == 1 && counters.created == 1 && retired == 0') 'mariadb.Local'
    New-DocBlob 'README binary value' $readme[5] 'data' 'echo'
    New-DocBlob 'GUIDE binary value' $guide[2] 'payload' 'result'
    New-DocCheck 'operations guide' ($ops[0].Replace('user, password, database,','user, password, database, port: port.to_u16(),'))
)
$tests=($checks -join ([string][char]10+[char]10)).Replace([string][char]13,'')+[char]10
[IO.File]::WriteAllText("$src\example\verified.blood",$tests,[Text.UTF8Encoding]::new($false))
Push-Location $src
try{
    & blood check --frozen
    if($LASTEXITCODE){throw 'Documentation type check'}
    & blood lint
    if($LASTEXITCODE){throw 'Documentation lint'}
} finally {Pop-Location}
& "$PSScriptRoot\server.ps1" -WorkDir "$root\server" -Driver $src -Mode Test -MariaDBRoot $MariaDBRoot -Filter 'guide snippet' -Port $Port
$summary=Get-Content -LiteralPath "$root\server\logs\tests.txt" -Raw
if($summary -notmatch 'executed=9 passed=9 failed=0 skipped=0 refused=0'){throw 'Not all nine documentation tests passed'}
if($Output){& "$PSScriptRoot\export.ps1" -LogDirectory "$root\server\logs" -Name guides -Output $Output}
