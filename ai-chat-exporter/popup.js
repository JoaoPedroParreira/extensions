document.addEventListener('DOMContentLoaded',()=>{
 const $=id=>document.getElementById(id);let activeTab;
 const status=(message,error=false)=>{$('status').textContent=message;$('status').className='status-message '+(error?'status-error':'');};
 const run=fn=>async()=>{try{await fn();}catch(e){status(e.message,true);}};
 async function tab(){if(!activeTab)[activeTab]=await chrome.tabs.query({active:true,currentWindow:true});if(!activeTab?.url||!['chatgpt.com','chat.openai.com','claude.ai','gemini.google.com'].includes(new URL(activeTab.url).hostname))throw Error('Abre uma conversa no ChatGPT, Claude ou Gemini.');return activeTab;}
 async function send(action){const t=await tab();await chrome.scripting.executeScript({target:{tabId:t.id},files:['exporter_dom.js','content.js']});const r=await chrome.tabs.sendMessage(t.id,{action});if(r?.error)throw Error(r.error);return r;}
 async function start(urls,format,sourceTab){const r=await chrome.runtime.sendMessage({action:'start_batch',urls,format,sourceTab});if(r?.error)throw Error(r.error);progress((await chrome.storage.local.get('exportJob')).exportJob);}
 for(const format of ['markdown','json','text','pdf'])$('btn-'+format).addEventListener('click',run(async()=>{const t=await tab();await start([t.url],format,t.id);}));
 $('btn-copy').addEventListener('click',run(async()=>{const r=await send('copy');await navigator.clipboard.writeText(r.data);status('Conversa copiada.');}));
 function count(){const n=document.querySelectorAll('.chat-item input:checked').length;$('selection-count').textContent=`${n} selecionadas`;}
 $('btn-scan').addEventListener('click',run(async()=>{
  $('btn-scan').disabled=true;status('A procurar conversas…');
  try{const r=await send('scan_sidebar');$('chat-list').replaceChildren();for(const [i,chat] of r.chats.entries()){
   const row=document.createElement('div');row.className='chat-item';const input=document.createElement('input');input.type='checkbox';input.id='chat-'+i;input.value=chat.url;input.addEventListener('change',count);const label=document.createElement('label');label.htmlFor=input.id;label.textContent=chat.title;label.title=chat.title;row.append(input,label);$('chat-list').append(row);
  }for(const id of ['chat-list','batch-actions','btn-select-all','chat-search'])$(id).classList.toggle('hidden',!r.chats.length);count();status(`${r.chats.length} conversas encontradas.${r.limited?' Pesquisa atingiu o limite; volta a procurar para continuar.':''}`);}finally{$('btn-scan').disabled=false;}
 }));
 $('chat-search').addEventListener('input',()=>{const term=$('chat-search').value.toLocaleLowerCase();document.querySelectorAll('.chat-item').forEach(row=>row.hidden=!row.textContent.toLocaleLowerCase().includes(term));});
 $('btn-select-all').addEventListener('click',()=>{const inputs=[...document.querySelectorAll('.chat-item')].filter(row=>!row.hidden).map(row=>row.querySelector('input'));const all=inputs.every(input=>input.checked);inputs.forEach(input=>input.checked=!all);count();});
 $('btn-batch').addEventListener('click',run(async()=>{const urls=[...document.querySelectorAll('.chat-item input:checked')].map(input=>input.value);if(!urls.length)throw Error('Seleciona pelo menos uma conversa.');await start(urls,$('batch-format').value);}));
 $('btn-cancel').addEventListener('click',run(async()=>{const r=await chrome.runtime.sendMessage({action:'cancel_export'});if(r?.error)throw Error(r.error);status('Exportação cancelada. Podes iniciar outra.');}));
 $('btn-retry').addEventListener('click',run(async()=>{const r=await chrome.runtime.sendMessage({action:'retry_save'});if(r?.error)throw Error(r.error);}));
 function progress(job){
  if(!job)return;
  $('btn-cancel').classList.toggle('hidden',!['running','rendering'].includes(job.status));
  $('btn-retry').classList.toggle('hidden',job.status!=='save_error');
  if(job.status==='cancelled')status('Exportação cancelada. Podes iniciar outra.');
  const done=job.total-job.urls.length-(job.activeTab!==null?1:0);
  if(job.status==='running')status(`A exportar: ${done}/${job.total} conversas concluídas.`);
  if(job.status==='rendering')status('A gerar PDF no separador de pré-visualização…');
  if(job.status==='saving')status('A aguardar que o navegador guarde o ficheiro…');
  const summary=job.imageSummary?' '+job.imageSummary:'';
  if(job.status==='done')status(`Exportação concluída.${job.errors.length?' '+job.errors.length+' conversas falharam.':''}`+summary);
  if(['error','save_error'].includes(job.status))status(job.error+summary,true);
 }
 chrome.storage.local.get('exportJob').then(r=>progress(r.exportJob));chrome.storage.onChanged.addListener((changes,area)=>{if(area==='local'&&changes.scanProgress?.newValue?.running)status(`${changes.scanProgress.newValue.count} conversas encontradas; a carregar mais…`);if(area==='local'&&changes.exportJob)progress(changes.exportJob.newValue);});
});
