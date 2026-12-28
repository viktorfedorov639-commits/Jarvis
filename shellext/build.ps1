# Сборка пункта DeskPilot для нового контекстного меню Windows 11:
#   DeskPilotShell.dll (MinGW-w64), пакет DeskPilot-ContextMenu.msix (MakeAppx), подпись (SignTool).
# Инструменты — в $Tools (ничего не устанавливается в систему). Сертификат подписи создаётся один раз
# в $Keys; сделать его доверенным в Windows должен сам пользователь (команда — в конце вывода).
param(
  [string]$Tools = 'E:\shellext-build',
  [string]$Keys = 'E:\deskpilot-signing',
  [switch]$Setup
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$here = $PSScriptRoot
$out = Join-Path $here 'out'

function Get-Zip($url, $dest, $name) {
  $zip = Join-Path $Tools $name
  if (-not (Test-Path $zip)) { Write-Host "Скачиваю $url"; Invoke-WebRequest -Uri $url -OutFile $zip -UseBasicParsing -Headers @{ 'User-Agent' = 'DeskPilot-build' } }
  Expand-Archive -Path $zip -DestinationPath $dest -Force
}

if ($Setup) {
  New-Item -ItemType Directory -Force $Tools | Out-Null
  if (-not (Test-Path "$Tools\mingw64\bin\g++.exe")) {
    $rel = Invoke-RestMethod 'https://api.github.com/repos/brechtsanders/winlibs_mingw/releases/latest' -Headers @{ 'User-Agent' = 'DeskPilot-build' }
    $asset = $rel.assets | Where-Object { $_.name -match '^winlibs-x86_64-posix-seh-gcc-.*-mingw-w64ucrt-.*\.zip$' -and $_.name -notmatch 'llvm' } | Select-Object -First 1
    if (-not $asset) { throw 'Не нашёл архив WinLibs без LLVM в последнем выпуске' }
    Write-Host "WinLibs: $($asset.name) ($([math]::Round($asset.size / 1MB)) МБ)"
    Get-Zip $asset.browser_download_url $Tools 'winlibs.zip'
  }
  if (-not (Get-ChildItem "$Tools\sdk" -Recurse -Filter makeappx.exe -ErrorAction SilentlyContinue | Where-Object { $_.FullName -match '\\x64\\' })) {
    Get-Zip 'https://www.nuget.org/api/v2/package/Microsoft.Windows.SDK.BuildTools' "$Tools\sdk" 'sdk-buildtools.zip'
  }
  Write-Host 'Инструменты готовы.'
}

$gpp = "$Tools\mingw64\bin\g++.exe"
$makeappx = (Get-ChildItem "$Tools\sdk" -Recurse -Filter makeappx.exe -ErrorAction SilentlyContinue | Where-Object { $_.FullName -match '\\x64\\' } | Select-Object -First 1).FullName
$signtool = (Get-ChildItem "$Tools\sdk" -Recurse -Filter signtool.exe -ErrorAction SilentlyContinue | Where-Object { $_.FullName -match '\\x64\\' } | Select-Object -First 1).FullName
if (-not (Test-Path $gpp) -or -not $makeappx -or -not $signtool) { throw 'Нет инструментов — запустите: .\build.ps1 -Setup' }

Remove-Item $out -Recurse -Force -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force "$out\layout\Assets" | Out-Null
$ErrorActionPreference = 'Continue' # дальше внешние программы: результат проверяем по коду выхода

# 1. Библиотека: всё статически, чтобы dllhost не искал библиотеки MinGW.
$env:PATH = "$Tools\mingw64\bin;$env:PATH"
& $gpp -shared -O2 -std=c++17 -DUNICODE -D_UNICODE -static -static-libgcc -static-libstdc++ `
  -o "$out\DeskPilotShell.dll" "$here\DeskPilotShell.cpp" -lole32 -lshlwapi -lshell32 -luuid 2>&1 | ForEach-Object { "$_" }
if ($LASTEXITCODE) { throw 'Сборка DLL не удалась' }

# 2. Картинки пакета из иконки DeskPilot.
Add-Type -AssemblyName System.Drawing
$src = [System.Drawing.Image]::FromFile((Resolve-Path "$here\..\src\assets\icon.png"))
foreach ($a in @(@('StoreLogo', 50), @('Square150x150Logo', 150), @('Square44x44Logo', 44))) {
  $bmp = New-Object System.Drawing.Bitmap $a[1], $a[1]
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.InterpolationMode = 'HighQualityBicubic'
  $g.DrawImage($src, 0, 0, $a[1], $a[1])
  $g.Dispose()
  $bmp.Save("$out\layout\Assets\$($a[0]).png", [System.Drawing.Imaging.ImageFormat]::Png)
  $bmp.Dispose()
}
$src.Dispose()
Copy-Item "$here\AppxManifest.xml" "$out\layout\AppxManifest.xml"

# 3. Пакет.
& $makeappx pack /o /d "$out\layout" /p "$out\DeskPilot-ContextMenu.msix" /nv 2>&1 | ForEach-Object { "$_" } | Select-Object -Last 3
if ($LASTEXITCODE) { throw 'MakeAppx не удалась' }

# 4. Сертификат подписи (CN=DeskPilot, как Publisher в манифесте) — создаётся в памяти, в хранилище Windows не пишется.
New-Item -ItemType Directory -Force $Keys | Out-Null
$pfx = Join-Path $Keys 'DeskPilot-Signing.pfx'
$passFile = Join-Path $Keys 'DeskPilot-Signing.key'
$cer = Join-Path $here 'DeskPilot-Signing.cer'
if (-not (Test-Path $pfx)) {
  $pass = [Guid]::NewGuid().ToString('N')
  $rsa = [System.Security.Cryptography.RSA]::Create(3072)
  $req = New-Object System.Security.Cryptography.X509Certificates.CertificateRequest('CN=DeskPilot', $rsa, [System.Security.Cryptography.HashAlgorithmName]::SHA256, [System.Security.Cryptography.RSASignaturePadding]::Pkcs1)
  $eku = New-Object System.Security.Cryptography.OidCollection
  [void]$eku.Add((New-Object System.Security.Cryptography.Oid '1.3.6.1.5.5.7.3.3')) # подпись кода
  $req.CertificateExtensions.Add((New-Object System.Security.Cryptography.X509Certificates.X509EnhancedKeyUsageExtension($eku, $false)))
  $req.CertificateExtensions.Add((New-Object System.Security.Cryptography.X509Certificates.X509BasicConstraintsExtension($false, $false, 0, $true)))
  $req.CertificateExtensions.Add((New-Object System.Security.Cryptography.X509Certificates.X509KeyUsageExtension([System.Security.Cryptography.X509Certificates.X509KeyUsageFlags]::DigitalSignature, $true)))
  $c = $req.CreateSelfSigned([DateTimeOffset]::Now.AddDays(-1), [DateTimeOffset]::Now.AddYears(10))
  [IO.File]::WriteAllBytes($pfx, $c.Export([System.Security.Cryptography.X509Certificates.X509ContentType]::Pfx, $pass))
  Set-Content -Path $passFile -Value $pass -NoNewline
}
$pass = Get-Content $passFile -Raw
$certObj = New-Object System.Security.Cryptography.X509Certificates.X509Certificate2($pfx, $pass)
[IO.File]::WriteAllBytes($cer, $certObj.Export([System.Security.Cryptography.X509Certificates.X509ContentType]::Cert))

# 5. Подпись пакета.
& $signtool sign /fd SHA256 /f $pfx /p $pass "$out\DeskPilot-ContextMenu.msix" 2>&1 | ForEach-Object { "$_" } | Select-Object -Last 2
if ($LASTEXITCODE) { throw 'SignTool не удалась' }

Write-Host ''
Write-Host "Готово: $out\DeskPilotShell.dll, $out\DeskPilot-ContextMenu.msix, $cer"
Write-Host "Отпечаток сертификата: $($certObj.Thumbprint)"
