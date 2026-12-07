$ErrorActionPreference='Stop'
$rlRoot=Split-Path -Parent $PSScriptRoot
$rlTls=Join-Path $rlRoot 'data/tls'
New-Item -ItemType Directory -Path $rlTls -Force | Out-Null
if(Test-Path -LiteralPath (Join-Path $rlTls 'server-key.pem')){Write-Output 'Local HTTPS certificate already exists.';exit 0}
$rlNow=[DateTimeOffset]::UtcNow
$rlRsa=[System.Security.Cryptography.RSA]::Create(3072)
$rlReq=[System.Security.Cryptography.X509Certificates.CertificateRequest]::new('CN=Roche Limit Local CA',$rlRsa,[System.Security.Cryptography.HashAlgorithmName]::SHA256,[System.Security.Cryptography.RSASignaturePadding]::Pkcs1)
$rlReq.CertificateExtensions.Add([System.Security.Cryptography.X509Certificates.X509BasicConstraintsExtension]::new($true,$false,0,$true))
$rlReq.CertificateExtensions.Add([System.Security.Cryptography.X509Certificates.X509KeyUsageExtension]::new([System.Security.Cryptography.X509Certificates.X509KeyUsageFlags]::KeyCertSign,$true))
$rlCa=$rlReq.CreateSelfSigned($rlNow.AddDays(-1),$rlNow.AddYears(3))
$rlServerKey=[System.Security.Cryptography.RSA]::Create(2048)
$rlLeafReq=[System.Security.Cryptography.X509Certificates.CertificateRequest]::new('CN=Roche Limit',$rlServerKey,[System.Security.Cryptography.HashAlgorithmName]::SHA256,[System.Security.Cryptography.RSASignaturePadding]::Pkcs1)
$rlSan=[System.Security.Cryptography.X509Certificates.SubjectAlternativeNameBuilder]::new()
$rlSan.AddDnsName('localhost')
$rlSan.AddIpAddress([System.Net.IPAddress]::Parse('127.0.0.1'))
$rlAddresses=[System.Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces() | Where-Object OperationalStatus -eq Up | ForEach-Object {$_.GetIPProperties().UnicastAddresses} | Where-Object {$_.Address.AddressFamily -eq 'InterNetwork' -and $_.Address.ToString() -match '^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)'} | ForEach-Object {$_.Address}
foreach($rlAddress in $rlAddresses){$rlSan.AddIpAddress($rlAddress)}
$rlLeafReq.CertificateExtensions.Add($rlSan.Build())
$rlLeafReq.CertificateExtensions.Add([System.Security.Cryptography.X509Certificates.X509BasicConstraintsExtension]::new($false,$false,0,$true))
$rlUsage=[System.Security.Cryptography.X509Certificates.X509KeyUsageFlags]::DigitalSignature -bor [System.Security.Cryptography.X509Certificates.X509KeyUsageFlags]::KeyEncipherment
$rlLeafReq.CertificateExtensions.Add([System.Security.Cryptography.X509Certificates.X509KeyUsageExtension]::new($rlUsage,$true))
$rlOids=[System.Security.Cryptography.OidCollection]::new();$rlOids.Add([System.Security.Cryptography.Oid]::new('1.3.6.1.5.5.7.3.1')) | Out-Null
$rlLeafReq.CertificateExtensions.Add([System.Security.Cryptography.X509Certificates.X509EnhancedKeyUsageExtension]::new($rlOids,$true))
$rlSerial=[System.Security.Cryptography.RandomNumberGenerator]::GetBytes(16)
$rlLeaf=$rlLeafReq.Create($rlCa,$rlNow.AddDays(-1),$rlNow.AddDays(360),$rlSerial)
[System.IO.File]::WriteAllText((Join-Path $rlTls 'server-cert.pem'),$rlLeaf.ExportCertificatePem())
[System.IO.File]::WriteAllText((Join-Path $rlTls 'server-key.pem'),$rlServerKey.ExportPkcs8PrivateKeyPem())
[System.IO.File]::WriteAllBytes((Join-Path $rlTls 'roche-limit-ca.cer'),$rlCa.Export([System.Security.Cryptography.X509Certificates.X509ContentType]::Cert))
[System.IO.File]::WriteAllText((Join-Path $rlTls 'ca.pem'),$rlCa.ExportCertificatePem())
# The signing private key is deliberately not saved. Only this server's key remains.
$rlRsa.Dispose();$rlServerKey.Dispose()
Write-Output ('Local HTTPS ready for: '+($rlAddresses -join ', '))
