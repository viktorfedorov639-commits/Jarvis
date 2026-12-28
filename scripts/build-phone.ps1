param([string]$Task = 'assembleDebug')
$env:JAVA_HOME = if (Test-Path 'D:\android\jdk17') { 'D:\android\jdk17' } else { $env:JAVA_HOME }
$env:ANDROID_HOME = if (Test-Path 'D:\android\sdk') { 'D:\android\sdk' } else { $env:ANDROID_HOME }
$env:GRADLE_USER_HOME = if (Test-Path 'D:\android\gradle-home') { 'D:\android\gradle-home' } else { "$env:USERPROFILE\.gradle" }
$gradle = "$env:GRADLE_USER_HOME\wrapper\dists\gradle-8.14.3-bin\cv11ve7ro1n3o1j4so8xd9n66\gradle-8.14.3\bin\gradle.bat"
if (-not (Test-Path $gradle)) { $gradle = 'gradle' }
Push-Location $PSScriptRoot\..\android
& $gradle $Task
$code = $LASTEXITCODE
Pop-Location
exit $code
