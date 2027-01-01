/** Regras partilhadas: nenhuma percentagem ou título constitui um recibo final. */
export const HOST = 'pt.videostudio.chrome_bridge_lab';
export const VERSION = '0.9.0';
export const CHANNEL = /^UC[A-Za-z0-9_-]{22}$/;
export const VIDEO = /^[A-Za-z0-9_-]{11}$/;
export const labels = Object.freeze({queued:'Na fila',claimed:'Reservado',preparing:'A preparar no Studio',uploading:'A enviar',received:'Entrega confirmada',processing:'A processar',verified:'Processamento verificado',review:'Precisa de revisão',cancelled:'Cancelado'});

/** Identifica o Studio por origem exata, sem aceitar subdomínios ou endereços semelhantes. */
export function isStudio(url) {
  try { const parsed = new URL(url); return parsed.origin === 'https://studio.youtube.com' && !parsed.username && !parsed.password; }
  catch { return false; }
}

/** Compara rótulos PT/EN sem depender da capitalização ou dos acentos da interface. */
export function normalise(value) {
  return String(value ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[’']/g,'').replace(/\s+/g,' ').trim();
}

/** Converte apenas durações apresentadas como MM:SS ou HH:MM:SS; ausência não vira zero confirmado. */
export function durationSeconds(value) {
  const text = String(value ?? '').trim();
  if (!/^\d{1,3}:\d{2}(?::\d{2})?$/.test(text)) return null;
  const parts = text.split(':').map(Number);
  if (parts.slice(1).some(part => part > 59)) return null;
  return parts.reduce((sum,part) => sum * 60 + part,0);
}

/** Extrai IDs apenas de links reconhecidos do YouTube ou da página de edição do Studio. */
export function videoIdFromUrl(url) {
  try {
    const parsed = new URL(url,'https://studio.youtube.com');
    let id = null;
    if (parsed.origin === 'https://youtu.be') id = parsed.pathname.slice(1).split('/')[0];
    if (['https://www.youtube.com','https://youtube.com'].includes(parsed.origin)) id = parsed.searchParams.get('v');
    if (parsed.origin === 'https://studio.youtube.com') id = parsed.pathname.match(/^\/video\/([^/]+)(?:\/|$)/)?.[1];
    return VIDEO.test(id || '') ? id : null;
  } catch { return null; }
}

/** Faz a confirmação do canal e de limites antes de reservar o separador para o envio. */
export function validateStart(job, snapshot) {
  if (!CHANNEL.test(job.channel_id || '') || snapshot.channel_id !== job.channel_id || snapshot.ambiguous_channel) throw new Error('O canal aberto não corresponde ao canal da tarefa.');
  if (!Number.isFinite(job.duration_seconds) || job.duration_seconds <= 0 || job.duration_seconds > 43200) throw new Error('A duração não respeita o máximo de 12 horas.');
  if (!Number.isSafeInteger(job.file_size) || job.file_size <= 0) throw new Error('O tamanho do vídeo é inválido.');
  if (job.file_size > 256_000_000_000) throw new Error('O vídeo ultrapassa o máximo de 256 GB do YouTube.');
  if (job.max_gb != null && job.file_size > job.max_gb * 1024 ** 3) throw new Error('O vídeo ultrapassa o máximo de GB.');
  if (job.state !== 'queued' || job.attempt&&!job.selection_retry_authorized) throw new Error('O lote já foi iniciado. É necessária revisão antes de repetir.');
  if (job.stop_requested) throw new Error('Este lote foi parado na app. Retoma primeiro na app.');
  if (snapshot.active_upload || snapshot.has_selected_file) throw new Error('Este separador já tem um carregamento em curso.');
  if (!['unlisted','private','public'].includes(job.privacy)) throw new Error('A privacidade é inválida.');
  return true;
}

/** Mantém o registo legível sem divulgar URLs privadas, cookies ou tokens. */
export function safeMessage(value) {
  return String(value?.message || value || 'Erro desconhecido').replace(/https?:\/\/[^\s<>]+/g,'[endereço omitido]')
    .replace(/(authorization|cookie|bearer|access_token|refresh_token|upload_id)\s*[:= ]\s*[^\s,;]+/gi,'$1=[omitido]').slice(0,1000);
}

/** Aceita só endpoints possíveis de upload, nunca todo o tráfego do navegador. */
export function uploadUrl(url) {
  try {
    const parsed = new URL(url);
    const domains = ['upload.youtube.com','uploads.youtube.com','www.youtube.com','studio.youtube.com','www.googleapis.com','youtubei.googleapis.com'];
    return parsed.protocol === 'https:' && !parsed.username && !parsed.password && domains.includes(parsed.hostname)
      && /upload|resumable/i.test(parsed.pathname) ? parsed.href : null;
  } catch { return null; }
}

/** Normaliza somente os cabeçalhos necessários, sem copiar Authorization ou Cookie para o estado. */
function uploadHeaders(headers = {}) {
  const allow = new Set(['x-goog-upload-command','x-goog-upload-protocol','x-goog-upload-header-content-length',
    'x-goog-upload-raw-size','x-goog-upload-url','x-goog-upload-status','x-goog-upload-size-received','location']);
  return Object.fromEntries(Object.entries(headers).filter(([key]) => allow.has(key.toLowerCase())).map(([key,value]) => [key.toLowerCase(),String(value)]));
}

/** Liga uma resposta final ao ficheiro selecionado e à sessão observada após a autorização do lote. */
export class ReceiptTracker {
  constructor(job, hash) {
    this.job = job; this.hash = hash; this.requests = new Map(); this.sessionUrl = null;
    this.sessionHash = null; this.final = null; this.confirmed = 0;
  }

  /** Não vincula um pedido sem declaração do tamanho esperado nem uma segunda sessão concorrente. */
  request(event) {
    const request = event.request || {}, url = uploadUrl(request.url);
    if (!url) return;
    const headers = uploadHeaders(request.headers);
    const total = Number(headers['x-goog-upload-header-content-length'] || headers['x-goog-upload-raw-size']);
    const start = total === this.job.file_size && (headers['x-goog-upload-command']?.includes('start') || headers['x-goog-upload-protocol'] === 'resumable');
    if (start) {
      if ([...this.requests.values()].some(item => item.start) || this.sessionUrl) throw new Error('Foi detetada uma segunda sessão de upload. Revê este separador.');
      this.requests.set(event.requestId,{start:true,url});
    } else if (this.sessionUrl && url === this.sessionUrl) this.requests.set(event.requestId,{start:false,url});
    if (this.requests.size > 64) throw new Error('Há demasiados pedidos de upload em aberto para confirmar este lote.');
  }

  /** Usa apenas confirmação do servidor; progresso visual continua separado deste recibo. */
  async response(event) {
    const request = this.requests.get(event.requestId);
    if (!request) return null;
    const response = event.response || event;
    const status = Number(response.status || response.statusCode);
    const headers = uploadHeaders(response.headers);
    if (event.response) request.sawResponse=true; else request.sawExtra=true;
    if (request.start) {
      const session = uploadUrl(headers['x-goog-upload-url'] || headers.location);
      if (status >= 200 && status < 300 && session) {
        this.sessionUrl = session;
        this.sessionHash = await this.hash(session);
        this.requests.delete(event.requestId);
      }
      return null;
    }
    if (!(status >= 200 && status < 300)) return null;
    const confirmed = Number(headers['x-goog-upload-size-received']);
    if (Number.isSafeInteger(confirmed) && confirmed >= this.confirmed && confirmed <= this.job.file_size) this.confirmed = confirmed;
    if (headers['x-goog-upload-status'] === 'final') {
      this.confirmed = this.job.file_size;
      this.final = {request_id:event.requestId,http_status:status,final_status:'final'};
    }
    // ExtraInfo pode chegar depois do evento básico, com os cabeçalhos que provam a entrega.
    if (headers['x-goog-upload-status'] || headers['x-goog-upload-size-received'] || request.sawResponse && request.sawExtra) this.requests.delete(event.requestId);
    return {received_bytes:this.confirmed,total_bytes:this.job.file_size,final:!!this.final};
  }

  /** Só produz uma prova quando também existe um ID de vídeo único observado no mesmo fluxo. */
  receipt(videoId, channelId) {
    if (!this.final || !this.sessionHash || !VIDEO.test(videoId || '') || channelId !== this.job.channel_id) return null;
    return {source:'chrome_debugger',video_id:videoId,channel_id:channelId,file_size:this.job.file_size,
      confirmed_bytes:this.confirmed,session_hash:this.sessionHash,...this.final};
  }
}

// ─── 0.11.7: registo de erros (aqui em core.js para a app não precisar de embutir um ficheiro novo) ───
/** 0.11.7: registo local de erros e ocorrências inesperadas da extensão, para o painel e para a página «Erros» da app.
    Formato de cada entrada (é também o que segue para a ponte no comando `extension_errors`):
    {id: 32 hex, at: ISO UTC (1.ª vez), last_at: ISO UTC (última), count, level: 'error'|'warning'|'recovered',
     flow: 'envio'|'observação'|'ponte'|'página'|'worker'|'atualização'|'histórico'|'espaço de trabalho'|'fila',
     step: texto|null (p. ex. "Etapa 6/8 – Selecionar o ficheiro no Studio"), job_id: 32 hex|null,
     message: texto curto em português, detail: detalhe técnico, extension_version, delivered: bool (só local)}
    A mesma ocorrência (fluxo + passo + mensagem) em 10 min só soma `count`; no máximo 20 entradas novas por minuto. */
export const ERRORS_KEY='bridge_errors';
export const MAX_ERRORS=80;
const DEDUPE_MS=10*60000;
const PER_MINUTE=20;
const LEVELS=new Set(['error','warning','recovered']);

/** Traduz mensagens técnicas frequentes do Chrome para português; o original fica sempre no detalhe. */
export function explainError(error){
  const text=safeMessage(error);
  const rules=[
    [/Specified native messaging host not found/i,'A app não está registada como ponte do Chrome. Abre a app e usa «Preparar extensão existente».'],
    [/Native host has exited/i,'A ponte da app fechou-se de forma inesperada (a base local pode estar ocupada ou danificada).'],
    [/Access to the specified native messaging host is forbidden/i,'O Chrome não deixa esta extensão falar com a app (a ponte está registada para outra extensão).'],
    [/Error when communicating with the native messaging host/i,'A ponte da app enviou uma resposta inválida.'],
    [/No tab with id/i,'O separador do Studio já não existe (foi fechado).'],
    [/Receiving end does not exist|Could not establish connection/i,'A página do Studio não tem o adaptador da extensão carregado.'],
    [/Cannot access a chrome-extension:\/\//i,'Outra extensão com uma janela embutida impediu o acompanhamento do separador.'],
    [/Debugger is not attached|Detached while handling command|target_closed/i,'O Chrome largou o acompanhamento do separador do Studio.'],
    [/Cannot read propert|is not a function|is not defined|undefined/i,'Erro interno da extensão (resposta inesperada).']
  ];
  for(const [pattern,message] of rules)if(pattern.test(text))return message;
  return text;
}

function hex32(){
  if(globalThis.crypto?.randomUUID)return crypto.randomUUID().replaceAll('-','');
  return Array.from({length:32},()=>Math.floor(Math.random()*16).toString(16)).join('');
}
const short=(value,limit)=>value==null||value===''?null:safeMessage(value).slice(0,limit);

export class ErrorJournal{
  constructor(storage,{clock=Date.now,version=''}={}){
    this.storage=storage;this.clock=clock;this.version=version;this.chain=Promise.resolve();this.recent=[];this.dropped=0;
  }
  /** Serializa as gravações (vários erros ao mesmo tempo não se perdem). */
  change(action){
    const run=this.chain.catch(()=>{}).then(async()=>{
      const list=((await this.storage.get(ERRORS_KEY))||{})[ERRORS_KEY];
      const entries=Array.isArray(list)?list.filter(item=>item&&typeof item==='object'&&item.id):[];
      const result=action(entries);
      await this.storage.set({[ERRORS_KEY]:entries.slice(-MAX_ERRORS)});
      return result;
    });
    this.chain=run;return run;
  }
  /** Regista uma ocorrência; nunca lança (um registo falhado não pode fazer falhar o fluxo). */
  async record({flow='worker',step=null,message,detail=null,error=null,job_id=null,level='error'}={}){
    try{
      const text=short(message||(error?explainError(error):'Erro desconhecido'),300);
      const technical=short(detail??(error?`${error?.name&&error.name!=='Error'?error.name+': ':''}${safeMessage(error)}`:null),1000);
      const now=this.clock(),iso=new Date(now).toISOString(),key=`${flow}|${step||''}|${text}`;
      return await this.change(entries=>{
        const same=entries.findLast?.(item=>item.key===key)??[...entries].reverse().find(item=>item.key===key);
        if(same&&now-Date.parse(same.last_at||same.at)<DEDUPE_MS){
          same.count=(same.count||1)+1;same.last_at=iso;if(technical)same.detail=technical;
          // Volta a seguir para a app no máximo a cada 10 min (a contagem atualizada).
          if(now-(same.sent_at||0)>DEDUPE_MS)same.delivered=false;
          return same;
        }
        this.recent=this.recent.filter(at=>now-at<60000);
        if(this.recent.length>=PER_MINUTE){this.dropped++;return null;}
        this.recent.push(now);
        const entry={id:hex32(),key,at:iso,last_at:iso,count:1,level:LEVELS.has(level)?level:'error',flow:String(flow).slice(0,40),
          step:short(step,160),job_id:/^[a-f0-9]{32}$/.test(String(job_id||''))?job_id:null,message:text,detail:technical,
          extension_version:this.version,delivered:false};
        if(this.dropped){entry.detail=`${entry.detail||''} (${this.dropped} ocorrência(s) anteriores omitidas por excesso)`.trim();this.dropped=0;}
        entries.push(entry);
        return entry;
      });
    }catch{return null;}
  }
  async list(){
    const list=((await this.storage.get(ERRORS_KEY))||{})[ERRORS_KEY];
    return Array.isArray(list)?list.slice().reverse():[];
  }
  /** Entradas ainda não entregues à app, no formato do comando `extension_errors` (sem campos só locais). */
  async pending(limit=20){
    const list=((await this.storage.get(ERRORS_KEY))||{})[ERRORS_KEY];
    return (Array.isArray(list)?list:[]).filter(item=>item&&!item.delivered).slice(0,limit)
      .map(({key,delivered,sent_at,...entry})=>entry);
  }
  async markDelivered(ids){
    const set=new Set(ids),now=this.clock();
    await this.change(entries=>{for(const item of entries)if(set.has(item.id)){item.delivered=true;item.sent_at=now;}});
  }
}

// ─── 0.11.8: verificação depois de Guardar (só deteta e avisa; nunca troca o ID registado) ───
/** Marcador de 8 hex no fim do nome do ficheiro («… - caf6f0c2.mp4»), ou null. */
export function fileMarker(filename){
  const stem=String(filename||'').replace(/\.[^.\\/]+$/,'').trim().toLowerCase();
  return stem.match(/(?:^|[\s_-])([0-9a-f]{8})$/)?.[1]||null;
}
/** O Studio pode guardar o título sem hífenes: compara por palavras. */
export function titleHasMarker(title,marker){
  return !!marker&&String(title||'').toLowerCase().split(/[^0-9a-z]+/).includes(marker);
}
const words=value=>String(value||'').toLowerCase().split(/[^0-9a-zà-ÿ]+/).filter(Boolean).join(' ');
/** Devolve avisos {reason,message} para o que o Studio mostra depois de guardar.
    observed: {page_video_id, candidates:[{video_id,title}], row_title, description}. */
export function savedDetailsWarnings(job,recordedId,observed={}){
  const warnings=[];const marker=fileMarker(job?.filename);
  const others=new Set();
  if(VIDEO.test(observed.page_video_id||'')&&observed.page_video_id!==recordedId)others.add(observed.page_video_id);
  for(const item of observed.candidates||[]){
    if(VIDEO.test(item?.video_id||'')&&item.video_id!==recordedId&&titleHasMarker(item.title,marker))others.add(item.video_id);
  }
  if(VIDEO.test(recordedId||'')&&others.size){
    warnings.push({reason:'video_id_mismatch',message:`Depois de guardar, o Studio mostra este lote com o ID ${[...others].join(', ')}, mas ficou registado ${recordedId}. `
      +'Não troquei nada sozinho: confirma na app (Confirmações de envios anteriores → Colar link…).'});
  }
  const title=String(observed.row_title||'').trim();
  if(title&&job?.title&&title!==String(job.title).trim()){
    const stem=String(job.filename||'').replace(/\.[^.\\/]+$/,'');
    const fallback=words(title)===words(stem);
    warnings.push({reason:'details_not_saved',message:fallback
      ?`O vídeo ficou com o título por defeito («${title.slice(0,100)}»): o título e a descrição do lote não foram guardados. Corrige-os no Studio.`
      :`O título no Studio («${title.slice(0,100)}») é diferente do pedido («${String(job.title).slice(0,100)}»). Revê os detalhes no Studio.`});
  }else if(observed.description===''&&String(job?.description||'').trim()){
    warnings.push({reason:'details_not_saved',message:'O Studio mostra a descrição vazia: os detalhes do lote podem não ter sido guardados. Revê-os no Studio.'});
  }
  return warnings;
}
