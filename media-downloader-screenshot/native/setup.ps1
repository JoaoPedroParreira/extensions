param(
  [Parameter(Mandatory = $true)][ValidatePattern('^[a-p]{32}$')][string]$ExtensionId,
  [string]$YtDlpPath,
  [string]$FfmpegPath
)
$ErrorActionPreference = 'Stop'
function Find-Executable([string]$ExplicitPath, [string]$Name) {
  if ($ExplicitPath) { return (Resolve-Path -LiteralPath $ExplicitPath).Path }
  $command = Get-Command $Name -CommandType Application -ErrorAction SilentlyContinue
  if ($command) { return $command.Source }
  $linksPath = Join-Path $env:LOCALAPPDATA "Microsoft\WinGet\Links\$Name"
  if (Test-Path -LiteralPath $linksPath) { return $linksPath }
  return $null
}
$nodePath = Find-Executable '' 'node.exe'
$ytPath = Find-Executable $YtDlpPath 'yt-dlp.exe'
$ffPath = Find-Executable $FfmpegPath 'ffmpeg.exe'
if (!$nodePath -or !$ytPath -or !$ffPath) {
  throw 'Faltam dependências. Instale Node.js, yt-dlp e FFmpeg seguindo a página de configuração. Reabra o PowerShell depois de instalar. Pode também indicar -YtDlpPath e -FfmpegPath.'
}
# Validate executables before creating registry entries.
$nodeVersion = & $nodePath --version
if ($LASTEXITCODE -ne 0) { throw 'Node.js não funciona.' }
$nodeMajor = $nodeVersion.TrimStart('v').Split('.')[0]
if ([int]$nodeMajor -lt 22) { throw 'Instale Node.js 22 ou superior para suporte ao YouTube.' }
& $ytPath --version
if ($LASTEXITCODE -ne 0) { throw 'yt-dlp não funciona.' }
& $ffPath -version | Select-Object -First 1
if ($LASTEXITCODE -ne 0) { throw 'FFmpeg não funciona.' }
if ($nodePath.Contains('%') -or $PSScriptRoot.Contains('%')) { throw 'O caminho não pode conter o carácter %.' }
$utf8 = New-Object System.Text.UTF8Encoding($false)
$config = @{ ytdlp = $ytPath; ffmpeg = $ffPath }
[IO.File]::WriteAllText((Join-Path $PSScriptRoot 'config.json'), ($config | ConvertTo-Json), $utf8)
$hostScript = Join-Path $PSScriptRoot 'host.cjs'
$launcherPath = Join-Path $PSScriptRoot 'host.cmd'
$launcher = "@echo off`r`n`"$nodePath`" `"$hostScript`"`r`n"
[IO.File]::WriteAllText($launcherPath, $launcher, $utf8)
$manifestPath = Join-Path $PSScriptRoot 'pt.media_downloader.youtube.json'
$hostManifest = @{
  name = 'pt.media_downloader.youtube'; description = 'Media Downloader YouTube helper';
  path = $launcherPath; type = 'stdio'; allowed_origins = @("chrome-extension://$ExtensionId/")
}
[IO.File]::WriteAllText($manifestPath, ($hostManifest | ConvertTo-Json), $utf8)
foreach ($browserKey in @('Google\Chrome', 'Microsoft\Edge')) {
  $registryPath = "HKCU:\Software\$browserKey\NativeMessagingHosts\pt.media_downloader.youtube"
  New-Item -Path $registryPath -Force | Out-Null
  Set-Item -LiteralPath $registryPath -Value $manifestPath
}
Write-Host 'Auxiliar configurado. Reabra a extensão e clique em Verificar auxiliar.'
Write-Host 'Os vídeos serão guardados em Downloads\MediaDownloader.'
