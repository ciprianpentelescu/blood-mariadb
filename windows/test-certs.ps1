using namespace System.Security.Cryptography
using namespace System.Security.Cryptography.X509Certificates
param([switch]$IpSan)
$ErrorActionPreference = 'Stop'
function Write-TestPem([string]$File, [string]$Label, [byte[]]$Data) {
    $b64=[Convert]::ToBase64String($Data,[Base64FormattingOptions]::InsertLineBreaks)
    "-----BEGIN $Label-----`r`n$b64`r`n-----END $Label-----" | Set-Content -LiteralPath "$PSScriptRoot\$File" -Encoding ascii
}
$start=[DateTimeOffset]::UtcNow.AddDays(-1)
$end=[DateTimeOffset]::UtcNow.AddDays(10)
$rsa=[RSACng]::new(2048)
$req=[CertificateRequest]::new("CN=Blood MariaDB local test CA",$rsa,[HashAlgorithmName]::SHA256,[RSASignaturePadding]::Pkcs1)
$req.CertificateExtensions.Add([X509BasicConstraintsExtension]::new($true,$false,0,$true))
$req.CertificateExtensions.Add([X509KeyUsageExtension]::new([X509KeyUsageFlags]::KeyCertSign,$true))
$root=$req.CreateSelfSigned($start,$end)
Write-TestPem 'ca.pem' 'CERTIFICATE' $root.RawData
$key=[RSACng]::new(2048)
$leaf=[CertificateRequest]::new("CN=localhost",$key,[HashAlgorithmName]::SHA256,[RSASignaturePadding]::Pkcs1)
$san=[SubjectAlternativeNameBuilder]::new()
$san.AddDnsName('localhost')
if($IpSan){$san.AddIpAddress([Net.IPAddress]::Loopback)}
$leaf.CertificateExtensions.Add($san.Build())
$leaf.CertificateExtensions.Add([X509BasicConstraintsExtension]::new($false,$false,0,$true))
$leaf.CertificateExtensions.Add([X509KeyUsageExtension]::new([X509KeyUsageFlags]::DigitalSignature,$true))
$issuer=[X509SignatureGenerator]::CreateForRSA($rsa,[RSASignaturePadding]::Pkcs1)
$cert=$leaf.Create($root.SubjectName,$issuer,$start,$end,[guid]::NewGuid().ToByteArray())
Write-TestPem 'server.pem' 'CERTIFICATE' $cert.RawData
Write-TestPem 'server.key' 'PRIVATE KEY' $key.Key.Export([CngKeyBlobFormat]::Pkcs8PrivateBlob)
$cert.Dispose()
$key.Dispose()
$root.Dispose()
$rsa.Dispose()
