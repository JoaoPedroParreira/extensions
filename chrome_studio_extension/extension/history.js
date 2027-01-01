/**
 * Histórico permanente de envios guardado pela própria extensão.
 *
 * A ponte local só devolve as 100 tarefas mais recentes e a app pode esquecer
 * lotes; este registo nunca apaga entradas. Também lê e escreve o formato do
 * upload_history.json da app antiga ([{file, video_id, date}]), para as duas
 * versões poderem confirmar o que já foi enviado.
 */
export const HISTORY_KEY='upload_history';
export const HISTORY_VERSION=1;
const VIDEO_ID=/^[A-Za-z0-9_-]{11}$/;
const MAX_TIMELINE=20;

/** Ledger vazio ou normalizado a partir do que estava no storage. */
export function emptyLedger(){return {version:HISTORY_VERSION,entries:{},merges:{}};}
export function normalizeLedger(value){
  if(!value||typeof value!=='object'||typeof value.entries!=='object'||Array.isArray(value.entries))return emptyLedger();
  const merges=value.merges&&typeof value.merges==='object'&&!Array.isArray(value.merges)?{...value.merges}:{};
  return {version:HISTORY_VERSION,entries:{...value.entries},merges};
}

/** Chave estável de um ficheiro: caminho sem distinção de maiúsculas (Windows). */
export function fileKey(path){return String(path||'').replace(/\//g,'\\').toLowerCase();}

function text(value,limit=500){return typeof value==='string'?value.slice(0,limit):'';}
function number(value){const n=Number(value);return Number.isFinite(n)?n:null;}
function validVideo(id){return VIDEO_ID.test(String(id||''))?String(id):null;}

/**
 * Acrescenta ou atualiza as tarefas recebidas da ponte. Nunca apaga, nunca
 * troca um ID de vídeo conhecido por vazio e regista cada mudança de estado.
 * Devolve true quando algo mudou.
 */
export function recordJobs(ledger,jobs,now=new Date().toISOString()){
  let changed=false;
  for(const job of Array.isArray(jobs)?jobs:[]){
    if(!job||!/^[a-f0-9]{32}$/.test(String(job.id||'')))continue;
    const previous=ledger.entries[job.id];
    const videoId=validVideo(job.video_id)||previous?.video_id||null;
    const state=text(job.state,40)||previous?.state||'desconhecido';
    const entry={
      id:job.id,source:'extensao',
      file:text(job.filepath,1000)||previous?.file||'',
      filename:text(job.filename,260)||previous?.filename||'',
      file_size:number(job.file_size)??previous?.file_size??null,
      duration_seconds:number(job.duration_seconds)??previous?.duration_seconds??null,
      title:text(job.title,100)||previous?.title||'',
      channel_id:text(job.channel_id,40)||previous?.channel_id||'',
      privacy:text(job.privacy,20)||previous?.privacy||'',
      video_id:videoId,state,
      received:Boolean(job.has_receipt||job.ui_receipt||previous?.received),
      verified:state==='verified'||Boolean(previous?.verified),
      created_at:text(job.created_at,40)||previous?.created_at||now,
      updated_at:text(job.updated_at,40)||now,
      first_seen:previous?.first_seen||now,
      timeline:[...(previous?.timeline||[])]
    };
    if(!previous||previous.state!==state)entry.timeline.push({state,at:now});
    if(entry.timeline.length>MAX_TIMELINE)entry.timeline=entry.timeline.slice(-MAX_TIMELINE);
    const before=previous?JSON.stringify({...previous,timeline:previous.timeline}):'';
    if(before!==JSON.stringify(entry)){ledger.entries[job.id]=entry;changed=true;}
  }
  return changed;
}

/**
 * Guarda os merges registados pela app (qualquer versão): fontes por ordem,
 * saída, se ficou completo e o ID do vídeo gerado. Nunca apaga, nunca perde um
 * ID de vídeo conhecido e nunca volta a marcar como incompleto um merge completo.
 */
export function recordMerges(ledger,merges,now=new Date().toISOString()){
  let changed=false;
  for(const merge of Array.isArray(merges)?merges:[]){
    if(!merge||!/^[a-f0-9]{32}$/.test(String(merge.id||'')))continue;
    const previous=ledger.merges[merge.id];
    const sources=(Array.isArray(merge.sources)?merge.sources:previous?.sources||[]).slice(0,500).map(item=>({
      file:text(item?.file,1000),name:text(item?.name,260),size:number(item?.size),mtime_ns:number(item?.mtime_ns),duration:number(item?.duration)}));
    const state=text(merge.state||merge.status,40)||previous?.state||'local';
    const entry={
      id:merge.id,sources_key:text(merge.sources_key,64)||previous?.sources_key||'',
      title:text(merge.title,200)||previous?.title||'',output:text(merge.output,1000)||previous?.output||'',
      output_size:number(merge.output_size)??previous?.output_size??null,
      output_exists:typeof merge.output_exists==='boolean'?merge.output_exists:previous?.output_exists??null,
      duration:number(merge.duration)??previous?.duration??null,
      sources,clips:sources.length,
      export:merge.export&&typeof merge.export==='object'?merge.export:previous?.export||{},
      privacy:text(merge.privacy,20)||previous?.privacy||'',flow:text(merge.flow,20)||previous?.flow||'',
      upload_mode:text(merge.upload_mode,20)||previous?.upload_mode||'',channel_id:text(merge.channel_id,40)||previous?.channel_id||'',
      complete:Boolean(merge.complete||previous?.complete),
      video_id:validVideo(merge.video_id)||previous?.video_id||null,
      state,error:text(merge.error,500)||null,
      created_at:text(merge.created_at,40)||previous?.created_at||now,updated_at:text(merge.updated_at,40)||now,
      first_seen:previous?.first_seen||now,timeline:[...(previous?.timeline||[])]
    };
    if(!previous||previous.state!==state)entry.timeline.push({state,at:now});
    if(entry.timeline.length>MAX_TIMELINE)entry.timeline=entry.timeline.slice(-MAX_TIMELINE);
    if(!previous||JSON.stringify(previous)!==JSON.stringify(entry)){ledger.merges[merge.id]=entry;changed=true;}
  }
  return changed;
}

/** Merges ordenados (mais recentes primeiro), filtrados por título, clip, saída ou ID do vídeo. */
export function listMerges(ledger,query=''){
  const needle=String(query||'').trim().toLowerCase();
  return Object.values(ledger.merges||{})
    .filter(m=>!needle||[m.title,m.output,m.video_id,m.id,...(m.sources||[]).map(s=>s.name)].some(v=>String(v||'').toLowerCase().includes(needle)))
    .sort((a,b)=>String(b.updated_at||b.created_at).localeCompare(String(a.updated_at||a.created_at)));
}

/** Indica em que merge(s) um clip já foi usado (para checar antes de voltar a unir). */
export function mergesWithClip(ledger,name){
  const target=String(name||'').toLowerCase();
  return listMerges(ledger).filter(m=>(m.sources||[]).some(s=>String(s.name).toLowerCase()===target));
}

/**
 * Importa o upload_history.json da app antiga (lista de {file, video_id, date})
 * ou uma exportação completa desta extensão. Devolve quantas entradas novas entraram.
 */
export function importHistory(ledger,data,now=new Date().toISOString()){
  let added=0;
  const known=new Set(Object.values(ledger.entries).filter(e=>e.video_id).map(e=>fileKey(e.file)+'|'+e.video_id));
  if(Array.isArray(data)){
    for(const item of data){
      const video=validVideo(item?.video_id);const file=text(item?.file,1000);
      if(!video||!file)continue;
      const signature=fileKey(file)+'|'+video;if(known.has(signature))continue;
      const id='antiga:'+fileKey(file);
      ledger.entries[id]={id,source:'app_antiga',file,filename:file.split(/[\\/]/).pop(),file_size:null,duration_seconds:null,
        title:'',channel_id:'',privacy:'',video_id:video,state:'enviado (app antiga)',received:true,verified:false,
        created_at:text(item?.date,40)||now,updated_at:text(item?.date,40)||now,first_seen:now,timeline:[{state:'importado',at:now}]};
      known.add(signature);added++;
    }
    return added;
  }
  if(data&&typeof data==='object'&&data.entries&&typeof data.entries==='object'){
    for(const [id,entry] of Object.entries(data.entries)){
      if(ledger.entries[id]||!entry||typeof entry!=='object')continue;
      const video=validVideo(entry.video_id);
      if(video&&known.has(fileKey(entry.file)+'|'+video))continue;
      ledger.entries[id]={...entry,id,video_id:video};added++;
    }
    const merges=data.merges&&typeof data.merges==='object'?Object.values(data.merges).filter(m=>m&&!ledger.merges[m.id]):[];
    if(recordMerges(ledger,merges))added+=merges.length;
    return added;
  }
  throw new Error('Ficheiro não reconhecido: usa o upload_history.json da app antiga ou uma exportação desta extensão.');
}

/** Lista ordenada (mais recente primeiro), opcionalmente filtrada por nome, título ou ID. */
export function listEntries(ledger,query=''){
  const needle=String(query||'').trim().toLowerCase();
  return Object.values(ledger.entries)
    .filter(e=>!needle||[e.filename,e.file,e.title,e.video_id,e.id].some(v=>String(v||'').toLowerCase().includes(needle)))
    .sort((a,b)=>String(b.updated_at||b.created_at).localeCompare(String(a.updated_at||a.created_at)));
}

/** Formato da app antiga: só envios com ID do YouTube, um por ficheiro. */
export function exportLegacy(ledger){
  const byFile=new Map();
  for(const e of listEntries(ledger).reverse()){
    if(!e.video_id||!e.file)continue;
    const date=String(e.updated_at||e.created_at||'').replace('T',' ').slice(0,19);
    byFile.set(fileKey(e.file),{file:e.file,video_id:e.video_id,date});
  }
  return [...byFile.values()];
}

/** Exportação completa, reimportável nesta ou noutra instalação. */
export function exportFull(ledger,now=new Date().toISOString()){
  return {app:'Video Studio · Chrome Companion',version:HISTORY_VERSION,exported_at:now,entries:ledger.entries,merges:ledger.merges||{}};
}

/** Resumo para o painel. */
export function summary(ledger){
  const all=Object.values(ledger.entries);const merges=Object.values(ledger.merges||{});
  return {total:all.length,with_video:all.filter(e=>e.video_id).length,verified:all.filter(e=>e.verified).length,
    legacy:all.filter(e=>e.source==='app_antiga').length,
    merges:merges.length,merges_complete:merges.filter(m=>m.complete).length,
    merges_waiting:merges.filter(m=>m.complete&&!m.video_id&&m.output_exists!==false).length,
    merges_sent:merges.filter(m=>m.video_id).length};
}
