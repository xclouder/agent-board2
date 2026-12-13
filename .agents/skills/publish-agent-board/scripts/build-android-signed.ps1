$ErrorActionPreference = 'Stop'
$restoreEnvironment = @{}
$secret = [IntPtr]::Zero
try {
  if (-not $env:AGENTBOARD2_ANDROID_KEYSTORE -and -not $env:AGENTBOARD2_ANDROID_STORE_PASSWORD) {
    $signingFolder = Join-Path $env:LOCALAPPDATA 'AgentBoard2/signing'
    $keystore = Join-Path $signingFolder 'android-release.p12'
    $encryptedPassword = Join-Path $signingFolder 'android-release.dpapi'
    if (-not (Test-Path -LiteralPath $keystore) -or -not (Test-Path -LiteralPath $encryptedPassword)) {
      throw 'Configure the existing Android release signing credentials before building.'
    }
    $secure = ConvertTo-SecureString ((Get-Content -LiteralPath $encryptedPassword -Raw).Trim())
    $secret = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
    $credentials = @{
      AGENTBOARD2_ANDROID_KEYSTORE = $keystore
      AGENTBOARD2_ANDROID_STORE_PASSWORD = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($secret)
    }
    foreach ($name in $credentials.Keys) {
      $restoreEnvironment[$name] = [Environment]::GetEnvironmentVariable($name, 'Process')
      [Environment]::SetEnvironmentVariable($name, $credentials[$name], 'Process')
    }
  }
  if (-not $env:AGENTBOARD2_ANDROID_KEYSTORE -or -not $env:AGENTBOARD2_ANDROID_STORE_PASSWORD) {
    throw 'Both Android release signing variables are required.'
  }
  & npm.cmd run build:android
  if ($LASTEXITCODE -ne 0) { throw "Android build failed with exit code $LASTEXITCODE" }
} finally {
  if ($secret -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($secret) }
  foreach ($name in $restoreEnvironment.Keys) {
    [Environment]::SetEnvironmentVariable($name, $restoreEnvironment[$name], 'Process')
  }
}
