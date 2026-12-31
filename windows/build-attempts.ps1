[CmdletBinding()]
param([Parameter(Mandatory)][string]$WorkDir)
$ErrorActionPreference='Stop'
if(Test-Path -LiteralPath $WorkDir){throw 'Use a new directory'}
$dest=(New-Item -ItemType Directory -Path $WorkDir).FullName
$repo=(Resolve-Path "$PSScriptRoot\..").Path
# Compile the independent probe in a private copy of the exact Blood
# workspace. Only the executable entry point changes.
foreach($folder in '', 'example', 'poolsize', 'loadtest'){
    $from=Join-Path "$repo\blood" $folder
    $to=Join-Path $dest $folder
    if($folder){$null=New-Item -ItemType Directory -Path $to}
    foreach($f in Get-ChildItem -LiteralPath $from -File){
        if($f.Extension -in '.blood','.lock' -and !($folder -eq 'loadtest' -and $f.Name -eq 'main.blood')){
            Copy-Item -LiteralPath $f.FullName -Destination $to
        }
    }
}
Copy-Item -LiteralPath "$repo\attempts\main.blood" -Destination "$dest\loadtest"
Push-Location $dest
try {
    & blood check --frozen
    if($LASTEXITCODE){throw 'check failed'}
    & blood build loadtest.main --release -o "$repo\attempts\maria-attempts.exe"
    if($LASTEXITCODE){throw 'client build failed'}
} finally { Pop-Location }
