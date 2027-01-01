const JOB = 'exportJob';
let busy = false;
const formats = ['markdown', 'json', 'text', 'pdf'];
async function start(request) {
 const old = (await chrome.storage.local.get(JOB))[JOB];
 if (old?.status === 'running' || old?.status === 'rendering') throw Error('Já existe uma exportação em curso.');
 const urls = [...new Set(request.urls || [])];
 if (!urls.length || !formats.includes(request.format)) throw Error('Pedido inválido.');
 for (const url of urls) if (!['chatgpt.com','chat.openai.com','claude.ai','gemini.google.com'].includes(new URL(url).hostname)) throw Error('Abre uma conversa no ChatGPT, Claude ou Gemini.');
 await chrome.storage.local.set({[JOB]: {id: crypto.randomUUID(), status:'running', urls, total:urls.length, format:request.format, records:[], errors:[], activeTab:null, sourceTab:request.sourceTab ?? null}});
 await next();
 return {ok:true};
}
async function next() {
 if (busy) return;
 busy = true;
 try {
  const job = (await chrome.storage.local.get(JOB))[JOB];
  if (!job || job.status !== 'running' || job.activeTab !== null) return;
  if (!job.urls.length) { await finish(job); return; }
  job.currentUrl = job.urls.shift();
  const tab = job.sourceTab !== null ? await chrome.tabs.get(job.sourceTab) : await chrome.tabs.create({url:job.currentUrl,active:true});
  job.activeTab = tab.id; job.owned = job.sourceTab === null; job.sourceTab = null;
  await chrome.storage.local.set({[JOB]:job});
  await chrome.alarms.create('export-timeout',{delayInMinutes:5});
  if (tab.status === 'complete') await dispatch(tab.id,job);
 } catch(error) {
  const job = (await chrome.storage.local.get(JOB))[JOB];
  if(job) {job.status='error';job.error=error.message;await chrome.storage.local.set({[JOB]:job});}
 } finally {busy=false;}
}
async function dispatch(id,job) {
 try {
  await chrome.scripting.executeScript({target:{tabId:id},files:['exporter_dom.js','content.js']});
  const response=await chrome.tabs.sendMessage(id,{action:'export_to_storage',jobId:job.id,format:job.format,expectedUrl:job.currentUrl});
  if(response?.error)throw Error(response.error);
 } catch(error) {await complete(id,job.id,null,error.message);}
}
async function complete(id,jobId,record,error) {
 const job=(await chrome.storage.local.get(JOB))[JOB];
 if (!job || job.status!=='running' || job.activeTab!==id || job.id!==jobId) return;
 await chrome.alarms.clear('export-timeout');
 if(record) job.records.push(record); else job.errors.push({url:job.currentUrl,error:error||'Conversa indisponível.'});
 job.activeTab=null;
 await chrome.storage.local.set({[JOB]:job});
 if(job.owned) await chrome.tabs.remove(id).catch(()=>{});
 if(busy) setTimeout(next,0); else await next();
}
function markdown(r) {return `# ${r.title}\n\nFonte: ${r.url}\n\n`+r.messages.map(m=>`### ${m.role}\n\n${m.content}\n\n---\n`).join('\n');}
async function finish(job) {
 if(!job.records.length) {job.status='error';job.error=job.errors[0]?.error||'Nenhuma mensagem encontrada.';}
 else if(job.format==='pdf') {
  await chrome.storage.local.set({pendingPdf:{jobId:job.id,records:job.records,errors:job.errors,filename:`conversas_${job.records.length}.pdf`}});
  job.status='rendering'; job.records=[];
  await chrome.storage.local.set({[JOB]:job});
  const renderer=await chrome.tabs.create({url:chrome.runtime.getURL('pdf_gen.html')});
  job.rendererTab=renderer.id;await chrome.storage.local.set({[JOB]:job});
  return;
 } else {
  const ext={markdown:'md',json:'json',text:'txt'}[job.format];
  const content=job.format==='json'?JSON.stringify({exportedAt:new Date().toISOString(),errors:job.errors,chats:job.records},null,2):job.records.map(r=>job.format==='markdown'?markdown(r):`${r.title}\n${r.url}\n\n`+r.messages.map(m=>`[${m.role}]\n${m.text}`).join('\n\n')).join('\n\n==============================\n\n');
  await chrome.downloads.download({url:`data:text/plain;charset=utf-8,${encodeURIComponent(content)}`,filename:`conversas_${job.records.length}.${ext}`,saveAs:true});
  job.status='done';job.records=[];
 }
 await chrome.storage.local.set({[JOB]:job});
}
chrome.tabs.onUpdated.addListener(async(id,info)=>{if(info.status==='complete'){const j=(await chrome.storage.local.get(JOB))[JOB];if(j?.status==='running'&&j.activeTab===id) await dispatch(id,j);}});
chrome.tabs.onRemoved.addListener(async id=>{const j=(await chrome.storage.local.get(JOB))[JOB];if(j?.activeTab===id)await complete(id,j.id,null,'Separador fechado.');else if(j?.rendererTab===id&&j.status==='rendering'){j.status='error';j.error='O separador do PDF foi fechado antes de terminar. Volta a iniciar a exportação.';await chrome.storage.local.set({[JOB]:j});}});
chrome.alarms.onAlarm.addListener(async alarm=>{if(alarm.name==='export-timeout'){const j=(await chrome.storage.local.get(JOB))[JOB];if(j?.status==='running'&&j.activeTab!==null)await complete(j.activeTab,j.id,null,'Tempo de espera excedido.');}});
chrome.runtime.onMessage.addListener((r,s,reply)=>{
 const actions={cancel_export:async()=>{const job=(await chrome.storage.local.get(JOB))[JOB];if(!job)return {ok:true};job.status='cancelled';await chrome.storage.local.set({[JOB]:job});if(job.activeTab!==null)await chrome.tabs.sendMessage(job.activeTab,{action:'cancel_export'}).catch(()=>{});await chrome.alarms.clear('export-timeout');if(job.owned&&job.activeTab!==null)await chrome.tabs.remove(job.activeTab).catch(()=>{});if(job.rendererTab)await chrome.tabs.remove(job.rendererTab).catch(()=>{});await chrome.storage.local.remove('pendingPdf');return {ok:true};},start_batch:()=>start(r),export_result:()=>complete(s.tab?.id,r.jobId,r.record,r.error),fetch_image:async()=>{
  if(!s.tab||!/^https?:\/\//i.test(r.url))throw Error('Imagem inválida.');
  const response=await fetch(r.url,{credentials:'include',signal:AbortSignal.timeout(20000)});
  if(!response.ok)throw Error(`HTTP ${response.status}`);
  const blob=await response.blob();
  if(!blob.type.startsWith('image/')||blob.size>15*1024*1024)throw Error('Formato ou tamanho de imagem inválido.');
  const bytes=new Uint8Array(await blob.arrayBuffer());let binary='';
  for(let i=0;i<bytes.length;i+=8192)binary+=String.fromCharCode(...bytes.subarray(i,i+8192));
  return {data:`data:${blob.type};base64,${btoa(binary)}`};
 }};
 if(!actions[r.action])return;
 actions[r.action]().then(result=>reply(result||{ok:true})).catch(error=>reply({error:error.message}));return true;
});
