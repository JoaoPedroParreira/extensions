$ErrorActionPreference = 'Stop'
foreach ($browserKey in @('Google\Chrome', 'Microsoft\Edge')) {
  $registryPath = "HKCU:\Software\$browserKey\NativeMessagingHosts\pt.media_downloader.youtube"
  if (Test-Path -LiteralPath $registryPath) { Remove-Item -LiteralPath $registryPath }
}
Write-Host 'Ligação ao auxiliar removida. As dependências e os vídeos foram conservados.'
