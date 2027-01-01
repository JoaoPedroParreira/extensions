const JOB = 'exportJob';
let changes = Promise.resolve();
const saving = new Set();
const formats = ['markdown', 'json', 'text', 'pdf'];
function serialize(update) {
 const result = changes.then(update);
 changes = result.catch(() => {});
 return result;
}
async function start(request) {
 const old = (await chrome.storage.local.get(JOB))[JOB];
 if (['running', 'rendering', 'saving'].includes(old?.status)) throw Error('Já existe uma exportação em curso.');
 const urls = [...new Set(request.urls || [])];
 if (!urls.length || !formats.includes(request.format)) throw Error('Pedido inválido.');
 for (const url of urls) if (!['chatgpt.com','chat.openai.com','claude.ai','gemini.google.com'].includes(new URL(url).hostname)) throw Error('Abre uma conversa no ChatGPT, Claude ou Gemini.');
 await chrome.storage.local.set({[JOB]: {id: crypto.randomUUID(), status:'running', urls, total:urls.length, format:request.format, records:[], errors:[], activeTab:null, sourceTab:request.sourceTab ?? null}});
 await next();
 return {ok:true};
}
async function next() {
 try {
  const job = (await chrome.storage.local.get(JOB))[JOB];
  if (!job || job.status !== 'running' || job.activeTab !== null) return;
  if (!job.urls.length) { await finish(job); return; }
  job.currentUrl = job.urls.shift();
  const tab = job.sourceTab !== null ? await chrome.tabs.get(job.sourceTab) : await chrome.tabs.create({url:job.currentUrl,active:true});
  job.activeTab = tab.id; job.owned = job.sourceTab === null; job.sourceTab = null;
  job.alarm = 'export-timeout:' + job.id + ':' + tab.id;
  await chrome.storage.local.set({[JOB]:job});
  await chrome.alarms.create(job.alarm,{delayInMinutes:5});
  if (tab.status === 'complete') await dispatch(tab.id,job);
 } catch(error) {
  const job = (await chrome.storage.local.get(JOB))[JOB];
  if(job) {job.status='error';job.error=error.message;await chrome.storage.local.set({[JOB]:job});}
 }
}
async function dispatch(id,job) {
 if (job.dispatched) return;
 try {
  job.dispatched = true;
  await chrome.storage.local.set({[JOB]: job});
  await chrome.scripting.executeScript({target:{tabId:id},files:['exporter_dom.js','content.js']});
  const response=await chrome.tabs.sendMessage(id,{action:'export_to_storage',jobId:job.id,format:job.format,expectedUrl:job.currentUrl});
  if(response?.error)throw Error(response.error);
 } catch(error) {await complete(id,job.id,null,error.message);}
}
async function complete(id,jobId,record,error) {
 const job=(await chrome.storage.local.get(JOB))[JOB];
 if (!job || job.status!=='running' || job.activeTab!==id || job.id!==jobId) return;
 if(record) job.records.push(record); else job.errors.push({url:job.currentUrl,error:error||'Conversa indisponível.'});
 job.activeTab=null;
 job.dispatched = false;
 try {
  await chrome.storage.local.set({[JOB]:job});
 } catch (storageError) {
  if (!record) throw storageError;
  job.records.pop();
  job.errors.push({url:job.currentUrl,error:'Não foi possível guardar a conversa: ' + storageError.message});
  await chrome.storage.local.set({[JOB]:job});
 }
 await chrome.alarms.clear(job.alarm || 'export-timeout');
 if(job.owned) await chrome.tabs.remove(id).catch(()=>{});
 await next();
}
function markdown(r) {return `# ${r.title}\n\nFonte: ${r.url}\n\n`+r.messages.map(m=>`### ${m.role}\n\n${m.content}\n\n---\n`).join('\n');}
async function finish(job) {
 if(!job.records.length) {job.status='error';job.error=job.errors[0]?.error||'Nenhuma mensagem encontrada.';}
 else if(job.format==='pdf') {
  const pendingPdf = {jobId:job.id,records:job.records,errors:job.errors,filename:`conversas_${job.records.length}.pdf`};
  await chrome.storage.local.set({pendingPdf,[JOB]:{...job,status:'rendering',records:[]}});
  job.status='rendering'; job.records=[];
  const renderer=await chrome.tabs.create({url:chrome.runtime.getURL('pdf_gen.html')});
  job.rendererTab=renderer.id;await chrome.storage.local.set({[JOB]:job});
  return;
 } else {
  await saveExport(job);
  return;
 }
 await chrome.storage.local.set({[JOB]:job});
}
async function saveExport(job) {
 job.status = 'saving';
 job.downloadId = null;
 delete job.error;
 await chrome.storage.local.set({[JOB]: job});
 saving.add(job.id);
 const ext = {markdown:'md',json:'json',text:'txt'}[job.format];
 const content = job.format === 'json'
  ? JSON.stringify({exportedAt:new Date().toISOString(),errors:job.errors,chats:job.records}, null, 2)
  : job.records.map(r => job.format === 'markdown' ? markdown(r) :
    `${r.title}\n${r.url}\n\n` + r.messages.map(m => `[${m.role}]\n${m.text}`).join('\n\n')).join('\n\n==============================\n\n');
 // The Save As prompt can stay open while other events arrive.
 chrome.downloads.download({url:`data:text/plain;charset=utf-8,${encodeURIComponent(content)}`,filename:`conversas_${job.records.length}.${ext}`,saveAs:true})
  .then(id => serialize(async () => {
   const current = (await chrome.storage.local.get(JOB))[JOB];
   if (current?.id !== job.id || current.status !== 'saving') return;
   current.downloadId = id;
   await chrome.storage.local.set({[JOB]: current});
   await checkDownload(current);
  }), error => serialize(async () => {
   const current = (await chrome.storage.local.get(JOB))[JOB];
   if (current?.id !== job.id || current.status !== 'saving') return;
   current.status = 'save_error';
   current.error = error.message || 'Gravação cancelada.';
   await chrome.storage.local.set({[JOB]:current});
  })).finally(() => saving.delete(job.id)).catch(console.error);
}
async function checkDownload(job) {
 if (job.downloadId == null && saving.has(job.id)) return;
 const [download] = job.downloadId == null ? [] : await chrome.downloads.search({id:job.downloadId});
 if (download?.state === 'in_progress') return;
 if (download?.state === 'complete') { job.status = 'done'; job.records = []; }
 else { job.status = 'save_error'; job.error = 'Gravação interrompida. Podes tentar guardar novamente.'; }
 await chrome.storage.local.set({[JOB]:job});
}
async function resumeDownload(downloadId) {
 const job = (await chrome.storage.local.get(JOB))[JOB];
 if (job?.status === 'saving' && (downloadId === undefined || job.downloadId === downloadId)) await checkDownload(job);
}
chrome.downloads.onChanged.addListener(delta => serialize(() => resumeDownload(delta.id)));
chrome.runtime.onStartup.addListener(() => serialize(() => resumeDownload()));
serialize(() => resumeDownload()).catch(console.error);
chrome.tabs.onUpdated.addListener((id,info)=>serialize(async()=>{if(info.status==='complete'){const j=(await chrome.storage.local.get(JOB))[JOB];if(j?.status==='running'&&j.activeTab===id) await dispatch(id,j);}}));
chrome.tabs.onRemoved.addListener(id=>serialize(async()=>{const j=(await chrome.storage.local.get(JOB))[JOB];if(j?.activeTab===id)await complete(id,j.id,null,'Separador fechado.');else if(j?.rendererTab===id&&j.status==='rendering'){j.status='error';j.error='O separador do PDF foi fechado antes de terminar. Volta a iniciar a exportação.';await chrome.storage.local.set({[JOB]:j});}}));
chrome.alarms.onAlarm.addListener(alarm=>serialize(async()=>{const j=(await chrome.storage.local.get(JOB))[JOB];if(j?.status==='running'&&j.activeTab!==null&&alarm.name===(j.alarm||'export-timeout'))await complete(j.activeTab,j.id,null,'Tempo de espera excedido.');}));
chrome.runtime.onMessage.addListener((r,s,reply)=>{
 const actions={cancel_export:async()=>{const job=(await chrome.storage.local.get(JOB))[JOB];if(!job||!['running','rendering'].includes(job.status))return {ok:true};job.status='cancelled';job.records=[];await chrome.storage.local.set({[JOB]:job});if(job.activeTab!==null)await chrome.tabs.sendMessage(job.activeTab,{action:'cancel_export'}).catch(()=>{});await chrome.alarms.clear(job.alarm||'export-timeout');if(job.owned&&job.activeTab!==null)await chrome.tabs.remove(job.activeTab).catch(()=>{});if(job.rendererTab)await chrome.tabs.remove(job.rendererTab).catch(()=>{});await chrome.storage.local.remove('pendingPdf');return {ok:true};},start_batch:()=>start(r),export_result:()=>complete(s.tab?.id,r.jobId,r.record,r.error),fetch_image:async()=>{
  if(!s.tab||!/^https?:\/\//i.test(r.url))throw Error('Imagem inválida.');
  const response=await fetch(r.url,{credentials:'include',signal:AbortSignal.timeout(20000)});
  if(!response.ok)throw Error(`HTTP ${response.status}`);
  const limit = 15 * 1024 * 1024;
  if (Number(response.headers.get('content-length')) > limit) {
   await response.body?.cancel();
   return {tooLarge:true};
  }
  const blob=await response.blob();
  if (blob.size > limit) return {tooLarge:true};
  if(!blob.type.startsWith('image/'))throw Error('Formato de imagem inválido.');
  const bytes=new Uint8Array(await blob.arrayBuffer());let binary='';
  for(let i=0;i<bytes.length;i+=8192)binary+=String.fromCharCode(...bytes.subarray(i,i+8192));
  return {data:`data:${blob.type};base64,${btoa(binary)}`};
 },retry_save:async()=>{
  const job = (await chrome.storage.local.get(JOB))[JOB];
  if (job?.status !== 'save_error') throw Error('Não há uma gravação para repetir.');
  await saveExport(job);
 }};
 if(!actions[r.action])return;
 const result = r.action === 'fetch_image' ? actions[r.action]() : serialize(actions[r.action]);
 result.then(value=>reply(value||{ok:true})).catch(error=>reply({error:error.message}));return true;
});
