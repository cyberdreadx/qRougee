# Makes the key that signs the qRougee Android app, using the openssl that comes
# with Git for Windows. Run it once, in PowerShell, from the repository folder:
#
#   powershell -ExecutionPolicy Bypass -File scripts\make-android-key.ps1
#
# It writes to a "qrougee-android-key" folder in your Documents, never into the
# repository. Copy the four values into GitHub, then keep that folder somewhere
# safe: without this key, phones can't update the app.
$ErrorActionPreference = "Stop"

$out = Join-Path ([Environment]::GetFolderPath("MyDocuments")) "qrougee-android-key"
if (Test-Path (Join-Path $out "qrougee.p12")) {
    Write-Host "There is already a key in $out. Keep using that one." -ForegroundColor Yellow
    exit 1
}

$openssl = @(
    "$env:ProgramFiles\Git\usr\bin\openssl.exe",
    "$env:ProgramFiles\Git\mingw64\bin\openssl.exe",
    "$env:LOCALAPPDATA\Programs\Git\usr\bin\openssl.exe"
) | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $openssl) {
    $found = Get-Command openssl -ErrorAction SilentlyContinue
    if ($found) { $openssl = $found.Source }
}
if (-not $openssl) { throw "Couldn't find openssl. Install Git for Windows, then run this again." }

New-Item -ItemType Directory -Force -Path $out | Out-Null
$bytes = New-Object byte[] 24
[Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
$pass = -join ($bytes | ForEach-Object { $_.ToString("x2") })
$key = Join-Path $out "key.pem"
$cert = Join-Path $out "cert.pem"
$p12 = Join-Path $out "qrougee.p12"

# openssl writes progress to stderr; only its exit code says whether it worked.
$ErrorActionPreference = "Continue"
$env:QROUGEE_KEY_PASS = $pass
& $openssl req -x509 -newkey rsa:4096 -sha256 -days 10950 -nodes -subj "/CN=qRougee" -keyout $key -out $cert 2>$null
$ok = $LASTEXITCODE -eq 0
if ($ok) {
    & $openssl pkcs12 -export -name qrougee -inkey $key -in $cert -out $p12 -passout env:QROUGEE_KEY_PASS 2>$null
    $ok = $LASTEXITCODE -eq 0
}
Remove-Item Env:\QROUGEE_KEY_PASS
Remove-Item $key, $cert -ErrorAction SilentlyContinue
$ErrorActionPreference = "Stop"
if (-not $ok) { throw "openssl couldn't make the key." }

$b64 = [Convert]::ToBase64String([IO.File]::ReadAllBytes($p12))
@(
    "Add these in GitHub: qRougee repository > Settings > Secrets and variables > Actions.",
    "Never paste them into a chat.",
    "",
    "ANDROID_KEY_ALIAS", "qrougee", "",
    "ANDROID_KEYSTORE_PASS", $pass, "",
    "ANDROID_KEY_PASS", $pass, "",
    "ANDROID_KEYSTORE_B64", $b64
) | Set-Content -Path (Join-Path $out "github-secrets.txt") -Encoding ascii

Write-Host "Done. Open $out\github-secrets.txt and copy the four values into GitHub." -ForegroundColor Green
Write-Host "Then back up that folder somewhere safe."
