'use strict';
const command = 'powershell -NoProfile -ExecutionPolicy Bypass -File ".\\native\\setup.ps1" -ExtensionId ' + chrome.runtime.id;
document.getElementById('setupCommand').textContent = command;
document.getElementById('copyCommand').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText(command); document.getElementById('copyCommand').textContent = 'Copiado'; }
  catch (_) { document.getElementById('helperStatus').textContent = 'Seleciona e copia o comando manualmente.'; }
});
document.getElementById('checkHelper').addEventListener('click', async event => {
  const button = event.currentTarget; button.disabled = true;
  try {
    const result = await chrome.runtime.sendMessage({ action: 'youtube_helper_status' });
    document.getElementById('helperStatus').textContent = result?.ready ? 'Auxiliar pronto. Já podes descarregar no painel da extensão.' : result?.error || 'O auxiliar ainda não está configurado.';
  } catch (error) { document.getElementById('helperStatus').textContent = error.message; }
  finally { button.disabled = false; }
});
