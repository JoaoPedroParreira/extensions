/* Service worker da extensão (MV3): liga a fila local da app (ponte Native Messaging) ao YouTube
   Studio aberto no Chrome. Reserva lotes, conduz o envio (studio-flow/studio-file), acompanha o
   processamento (studio-progress/studio-recovery), verifica presenças na galeria (studio-presence),
   gere o grupo de separadores (studio-navigation) e entrega o registo de erros à app (error_journal). */
import {VERSION,isStudio,validateStart,ReceiptTracker,safeMessage,durationSeconds,ErrorJournal,explainError,savedDetailsWarnings} from './core.js';
import {NativeClient} from './native-client.js';
import {StudioNavigator} from './studio-navigation.js';
import {completeUploadForm,VIDEO_INPUT_EXPRESSION,waitForStage} from './studio-flow.js';
import {selectVideoFile} from './studio-file.js';
import {ObservationRecovery} from './studio-recovery.js';
import {StudioPresenceVerifier} from './studio-presence.js';
import './studio-progress.js';
import {HISTORY_KEY,normalizeLedger,recordJobs,recordMerges,importHistory,listEntries,listMerges,exportLegacy,exportFull,summary} from './history.js';
const {UiDeliveryTracker}=globalThis.VideoStudioProgress;

const api=chrome;
let active=null,starting=false,watchTimer=null,networkChain=Promise.resolve();
let routing=false,recovering=false,openingWorkspace=false,watching=false;
const expectedDetach=new Set();
// Fix: separadores que o Chrome deixou de deixar a extensão ler (permissão do site retirada ou Poupança
// de memória). Ficam de quarentena enquanto o endereço não mudar, sem repetir avisos nem ações.
const unusableTabs=new Map();  // tabId → {url,reason,at,discarded}
const unusableNoted=new Set(); // `${tabId}|${url}` → o aviso já foi registado uma vez
// 0.11.6: prazos de autorrecuperação (nenhum deles volta a escolher um ficheiro).
const HEARTBEAT_MS=30000;            // renova a reserva de 120 s da app durante as Etapas 2–7
const ACTION_TIMEOUT_MS=60000;       // uma ação da página que não responde nunca deixa "starting" preso
const STALE_LIMIT_MS=2*3600000;      // 2 h sem nenhuma leitura válida do ID → revisão e fila livre
const REVIEW_AUTO_RESUME_MS=30*60000;// só revisões por perda de observação; no máximo uma vez a cada 30 min
const START_BACKOFF_MS=60000;        // a mesma falha antes da reserva não se repete a cada 5 s
const LIVE_STATES=['claimed','preparing','uploading'];
// 0.11.7: registo de erros (painel + página «Erros» da app, quando a ponte o aceita).
const journal=new ErrorJournal(api.storage.local,{version:api.runtime?.getManifest?.()?.version||''});
const BRIDGE_RETRY_MS=[700,2100,6300]; // releitura de get_job quando a ponte cai a meio (3 tentativas, ~9 s)
function note(entry){return journal.record(entry);}
function stepOf(current){return current?.stageLabel?String(current.stageLabel).split(':')[0]:null;}
const native=new NativeClient(api,()=>{ api.runtime.sendMessage({type:'bridge_status_changed'}).catch(()=>{}); },{
  rejected:(event,error)=>{
    // A confirmação de lotes antigos (confirmOpenVideos) regista ela própria um único aviso por lote.
    if(verifyReporting.has(event.job_id)&&['processing_verified','processing_pending'].includes(event.kind))return;
    note({flow:'ponte',step:event.kind,job_id:event.job_id,level:'error',
      message:`A app recusou o relatório «${event.kind}»: ${safeMessage(error).slice(0,200)}`,detail:safeMessage(error)});}});
// 0.11.7: exceções soltas do service worker também ficam registadas (antes perdiam-se na consola).
globalThis.addEventListener?.('error',event=>{note({flow:'worker',message:'Erro inesperado na extensão.',error:event?.error||event?.message});});
globalThis.addEventListener?.('unhandledrejection',event=>{note({flow:'worker',message:'Falha não tratada na extensão.',error:event?.reason});});
/** Erros de ligação à ponte que valem uma nova leitura (nunca uma ação repetida na página). */
function transientBridge(error){
  return error?.retryable!==false&&!error?.answered&&/ponte|desligad|não está ligada|a tempo|Native host|native messaging/i.test(safeMessage(error));
}
/** Lê o lote outra vez se a ponte cair a meio (até 3 tentativas com espera crescente); depois desiste com a causa. */
async function readJob(jobId){
  for(let attempt=0;;attempt++){
    try{return (await native.request('get_job',{job_id:jobId})).job;}
    catch(error){
      if(!transientBridge(error)||attempt>=BRIDGE_RETRY_MS.length)throw error;
      await new Promise(resolve=>setTimeout(resolve,BRIDGE_RETRY_MS[attempt]));
      if(attempt===0)note({flow:'ponte',level:'recovered',job_id:jobId,message:'A ligação à app caiu a meio do envio; voltei a ligar e a ler o lote (nada foi repetido).',error});
    }
  }
}
/** Entrega os erros pendentes à app (só se a ponte declarar `error_journal`); no máximo a cada 15 s. */
let lastErrorDelivery=0;
async function deliverErrors(force=false){
  if(!native.info?.capabilities?.includes?.('error_journal'))return false;
  if(!force&&Date.now()-lastErrorDelivery<15000)return false;
  lastErrorDelivery=Date.now();
  const pending=await journal.pending(20);
  if(!pending.length)return false;
  await native.request('extension_errors',{errors:pending});
  await journal.markDelivered(pending.map(item=>item.id));
  return true;
}
const navigator=new StudioNavigator(api,tabId=>page(tabId,'snapshot'),async(stage,detail,job)=>{
  const current=active;
  if(current?.job.id===job.id)await reportCurrent(current,'ui_notice',{...detail,stage});
});
// Fix: a navegação nunca escolhe um separador que a extensão já não consegue ler (gancho opcional no navigator).
navigator.rejectedTab=tab=>{const entry=unusableTabs.get(Number(tab?.id));return !!entry&&(entry.url===tab.url||entry.url===tab.pendingUrl);};
// O separador do envio em curso nunca é navegado, fechado ou trocado de papel pela navegação.
navigator.busy=()=>[active?.tabId,active?.uploadTabId].filter(id=>id!=null);
const galleryPresence=new StudioPresenceVerifier(native,navigator,page,()=>!!(active||starting||routing||recovering||openingWorkspace));

/** Histórico permanente: um só escritor serializado evita perder entradas em gravações concorrentes. */
let historyChain=Promise.resolve();
function updateHistory(change){
  const run=historyChain.then(async()=>{
    const ledger=normalizeLedger((await api.storage.local.get(HISTORY_KEY))[HISTORY_KEY]);
    const result=await change(ledger);
    if(result?.changed)await api.storage.local.set({[HISTORY_KEY]:ledger});
    return result;
  });
  historyChain=run.catch(()=>{});
  return run;
}
async function recordHistory(jobs,merges=[]){
  try{await updateHistory(ledger=>{const a=recordJobs(ledger,jobs);const b=recordMerges(ledger,merges);return {changed:a||b};});}
  catch(error){note({flow:'histórico',level:'warning',message:'Não consegui atualizar o histórico local de envios.',error});}
}
/** Fotografia completa (todas as tarefas com caminho + todos os merges); ponte antiga → só list_jobs. */
async function syncHistory(){
  try{const snapshot=await native.request('history_snapshot');await recordHistory(snapshot.jobs,snapshot.merges);}
  catch{try{await recordHistory((await native.request('list_jobs')).jobs);}catch{}}
}
async function readHistory(){return normalizeLedger((await api.storage.local.get(HISTORY_KEY))[HISTORY_KEY]);}

/** Publica apenas um resumo local; não grava URLs privadas de sessão ou cabeçalhos de autenticação. */
async function rememberStatus(message) {
  await api.storage.local.set({bridge_status:{message:safeMessage(message),at:new Date().toISOString(),version:VERSION}});
}

/** Valida a origem do separador em cada ação, incluindo após navegação feita pelo utilizador. */
async function studioTab(tabId) {
  const tab=await api.tabs.get(Number(tabId));
  // Fix: um separador descartado pela Poupança de memória do Chrome não responde a mensagens.
  if(tab.discarded||tab.status==='unloaded')
    throw Object.assign(new Error(`O Chrome descarregou o separador ${Number(tabId)} do Studio para poupar memória (Poupança de memória) e já não responde; recarrega-o ou abre outro separador do Studio com sessão iniciada.`),{tab_unusable:true,discarded:true});
  if (!isStudio(tab.url)) throw new Error('Seleciona um separador HTTPS do YouTube Studio.');
  return tab;
}

/** Diagnóstico 0.11.3: os últimos passos feitos no separador do envio (entram na mensagem se o Chrome o largar). */
const ACTION_LABELS={open_upload:'abrir o diálogo de carregamento',choose_file:'escolher o ficheiro',fill_details:'preencher título, descrição e audiência',prepare_edit_field:'preparar o campo de edição para inserção',
  choose_playlist:'escolher a playlist',close_playlist:'fechar o seletor de playlists',next_step:'clicar Seguinte',previous_step:'clicar Anterior',
  set_privacy:'escolher a visibilidade',save:'clicar Guardar',close_notice:'fechar o aviso final',show_content:'abrir Conteúdo',close_empty_dialog:'fechar o diálogo vazio',open_draft:'abrir Editar rascunho',search_content:'pesquisar o marcador em Conteúdo'};
function trail(current,text){
  if(!current||!text)return;
  const list=current.trail??=[];const last=list[list.length-1];
  if(last?.text===text){last.at=Date.now();return;}
  list.push({text,at:Date.now()});if(list.length>6)list.shift();
}
function lastSteps(current,count=3){
  const now=Date.now();
  return (current?.trail||[]).slice(-count).map(item=>`«${item.text}» há ${Math.max(0,Math.round((now-item.at)/1000))} s`).join(', ');
}

/** Erro de um separador que o Chrome não deixa ler (permissão do site retirada ou Poupança de memória). */
const HOST_ACCESS=/Cannot access contents of the page|manifest must request permission|Extension manifest must request permission|Cannot access a chrome/i;
function isUnusableError(error){return !!error?.tab_unusable||!!error?.discarded||HOST_ACCESS.test(safeMessage(error));}
/** A quarentena só vale enquanto o endereço do separador for o mesmo; um endereço novo limpa-a. */
function tabUnusable(tabId,tab){
  const id=Number(tabId),entry=unusableTabs.get(id);
  if(!entry)return null;
  const url=tab?.url||tab?.pendingUrl||'';
  if(url!==entry.url){unusableTabs.delete(id);return null;}
  return entry;
}
/** Erro marcado de um separador em quarentena: os ciclos repetidos não voltam a tentar nem a avisar. */
function unusableTabError(tabId,entry){
  const message=entry?.discarded
    ? `O Chrome descarregou o separador ${Number(tabId)} do Studio para poupar memória (Poupança de memória) e já não responde; recarrega-o ou abre outro separador do Studio com sessão iniciada e usa "Repetir seleção" na app.`
    : `O Chrome não deixa esta extensão aceder ao separador ${Number(tabId)} do Studio (a permissão do site foi retirada ou a página está bloqueada); abre outro separador do Studio com sessão iniciada e usa "Repetir seleção" na app.`;
  return Object.assign(new Error(message),{tab_unusable:true,...(entry?.discarded?{discarded:true}:{})});
}
/** Marca o separador como inacessível; o aviso sai uma só vez por separador+endereço. */
async function quarantineTab(tabId,error,tab=null){
  const id=Number(tabId);tab??=await api.tabs.get(id).catch(()=>null);
  const reason=safeMessage(error),discarded=!!tab?.discarded||tab?.status==='unloaded';
  const entry={url:tab?.url||tab?.pendingUrl||'',reason,at:Date.now(),discarded};
  unusableTabs.set(id,entry);
  const key=`${id}|${entry.url}`;
  if(!unusableNoted.has(key)){
    unusableNoted.add(key);
    note({flow:'página',level:'warning',message:`O Chrome não deixa esta extensão aceder ao separador ${id} do Studio${discarded?' (foi descarregado para poupar memória)':''}: ${reason.slice(0,160)}. Abre um separador do Studio com sessão iniciada nesse canal e usa "Repetir seleção" na app; nada foi enviado.`});
  }
  return entry;
}
/** O mesmo erro em todos os separadores é um bloqueio de acesso ao site, não um separador isolado. */
function blockedSiteMessage(error){
  return new Error(`O Chrome continua a não deixar esta extensão aceder ao Studio (${safeMessage(error)}). Se o mesmo acontece em todos os separadores, o acesso ao site está bloqueado para a extensão: em chrome://extensions → Detalhes → Acesso ao site, escolhe "Ao clicar" e abre o Studio com sessão iniciada. Nada foi enviado.`);
}
/** Só encaminha ações enumeradas para o adaptador da página do Studio. */
async function page(tabId,action,data={}) {
  const tab=await studioTab(tabId);
  // Fix: um separador em quarentena não volta a ser contactado nem deixa entradas no rasto.
  const blocked=tabUnusable(tabId,tab);
  if(blocked)throw unusableTabError(tabId,blocked);
  if(active&&Number(tabId)===active.tabId&&ACTION_LABELS[action])trail(active,ACTION_LABELS[action]);
  // 0.11.6: cada ação no separador do envio também renova a reserva da app (no máximo a cada 30 s).
  if(active&&Number(tabId)===active.tabId)keepLease(active).catch(()=>{});
  const send=()=>{
    let pending;
    try{pending=Promise.resolve(api.tabs.sendMessage(Number(tabId),{target:'studio-content',action,...data}));}
    catch(error){pending=Promise.reject(error);}
    // Fix: depois de recarregar/atualizar a extensão, os separadores já abertos ficam sem content script.
    // Reinjeta os scripts (são idempotentes) e repete o pedido uma vez, sem recarregar a página.
    return pending.catch(async error=>{
      const text=String(error?.message);
      if(/Receiving end does not exist|Could not establish connection/i.test(text)){
        if(!await reinjectContent(Number(tabId))){
          const entry=unusableTabs.get(Number(tabId));
          if(entry)throw unusableTabError(tabId,entry);
          throw error;
        }
        return api.tabs.sendMessage(Number(tabId),{target:'studio-content',action,...data});
      }
      if(HOST_ACCESS.test(text))throw unusableTabError(tabId,await quarantineTab(tabId,error));
      throw error;
    });
  };
  // 0.11.6: leituras 10 s; as outras ações 60 s (são síncronas na página): "starting" nunca fica preso para sempre.
  const read=['snapshot','inspection_status','arm_inspection','presence_snapshot','search_content','prepare_edit_field','commit_edit_field'].includes(action);
  const timed=async()=>{
    let timer;
    try{return await Promise.race([send(),new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error(read?'A leitura do Studio não respondeu a tempo.'
      :`A página do Studio não respondeu a tempo a «${ACTION_LABELS[action]||action}».`)),read?10000:ACTION_TIMEOUT_MS);})]);}
    finally{clearTimeout(timer);}
  };
  let response=await timed();
  // 0.11.6: um content script antigo (de antes de atualizar a extensão) não conhece a ação: reinjeta e repete uma vez.
  if(!response?.ok&&/Ação de interface não permitida/.test(String(response?.error))&&await reinjectContent(Number(tabId),true)){
    trail(active,'reinjetar o adaptador do Studio (versão antiga na página)');
    response=await timed();
  }
  if (!response?.ok) throw new Error(response?.error || 'A página do Studio ainda não está pronta.');
  // 0.11.7: uma resposta inesperada da página (sem objeto, listas em falta) passa a ser um erro claro, não um TypeError.
  if(['snapshot','presence_snapshot'].includes(action)){
    const result=response.result;
    if(!result||typeof result!=='object'||Array.isArray(result)){
      note({flow:'página',level:'warning',message:'A página do Studio devolveu uma leitura inesperada.',detail:`${action}: ${String(JSON.stringify(result)).slice(0,200)}`});
      throw new Error('A página do Studio devolveu uma leitura inesperada; vou ler outra vez.');
    }
    if(!Array.isArray(result.candidates))result.candidates=[];
    if(!Array.isArray(result.other_extensions))delete result.other_extensions;
  }
  if(action==='snapshot'&&active&&Number(tabId)===active.tabId)notePageGuard(active,response.result);
  return response.result;
}

/** 0.11.4: lembra que outras extensões (LastPass, Proton Pass…) ou o Tradutor estavam na página do envio, e avisa uma vez. */
function notePageGuard(current,state){
  const others=Array.isArray(state?.other_extensions)?state.other_extensions.slice(0,6):[];
  for(const name of others)if(!(current.otherExtensions??=[]).includes(name)){
    current.otherExtensions.push(name);trail(current,`apareceu na página: ${name}`);
  }
  if(state?.translated&&!current.translated){current.translated=true;trail(current,'o Tradutor do Chrome traduziu a página');}
  const key=`${(current.otherExtensions||[]).join('|')}#${current.translated?1:0}`;
  if(key===current.guardNoticeKey||key==='#0')return;
  current.guardNoticeKey=key;
  const parts=[];
  if(current.otherExtensions?.length)parts.push(`Outras extensões na página do Studio: ${current.otherExtensions.join(', ')}. Os gestores de palavras-passe podem fazer o Chrome largar o acompanhamento; o envio continua na mesma. Para evitar: em chrome://extensions → Detalhes → Acesso ao site → "Ao clicar".`);
  if(current.translated)parts.push('O Tradutor do Chrome está a traduzir o Studio: escolhe "Nunca traduzir este site".');
  reportCurrent(current,'ui_notice',{stage:'page_guard',message:parts.join(' ')}).catch(()=>{});
}

/** Reinjeta os content scripts num separador do Studio que perdeu a ligação; no máximo uma vez a cada 10 s por separador. */
const reinjectedAt=new Map();
async function reinjectContent(tabId,outdated=false){
  if(!api.scripting?.executeScript)return false;
  const last=reinjectedAt.get(tabId)||0;if(Date.now()-last<10000)return false;
  if(outdated)await rememberStatus('O adaptador do Studio neste separador era de uma versão anterior da extensão; foi reposto sem recarregar a página.').catch(()=>{});
  reinjectedAt.set(tabId,Date.now());
  try{await api.scripting.executeScript({target:{tabId},files:['studio-progress.js','studio-content.js']});
    note({flow:'página',level:'recovered',message:outdated?'O adaptador do Studio era de uma versão anterior; foi reposto sem recarregar a página.':'A página do Studio tinha perdido o adaptador da extensão; foi reposto sem recarregar.'});
    return true;}
  catch(error){
    // Fix: sem acesso ao site (ou com o separador descartado) não vale a pena repetir: fica de quarentena
    // com um único aviso por separador+endereço, em vez de uma advertência a cada 10–15 s.
    const tab=await api.tabs.get(Number(tabId)).catch(()=>null);
    const reason=safeMessage(error),discarded=!!tab?.discarded||tab?.status==='unloaded';
    if(HOST_ACCESS.test(reason)||discarded){await quarantineTab(tabId,error,tab);return false;}
    note({flow:'página',level:'warning',message:'Não consegui repor o adaptador da extensão na página do Studio.',error});return false;}
}
/** No arranque/atualização, religa todos os separadores do Studio já abertos. */
async function reinjectAllStudioTabs(){
  if(!api.scripting?.executeScript)return;
  for(const tab of await api.tabs.query({url:'https://studio.youtube.com/*'}).catch(()=>[])){
    try{await api.scripting.executeScript({target:{tabId:tab.id},files:['studio-progress.js','studio-content.js']});reinjectedAt.set(tab.id,Date.now());}catch{}
  }
}

/** Espera por uma condição observável com prazo; não usa atrasos fixos longos ou cliques repetidos. */
async function until(check,timeout=15000) {
  return waitForStage(check,'a página e o diálogo de carregamento',{timeout});
}

/** Grava papéis e geração; uma recuperação nunca transforma um ID conhecido em novo upload. */
async function persistActive() {
  await api.storage.local.set({bridge_active:active?{job_id:active.job.id,tab_id:active.tabId,
    upload_tab_id:active.uploadTabId??active.tabId,state:active.received?'received':'uploading',video_id:active.videoId,
    save_requested:!!active.saveRequested,control_revision:active.controlRevision??0,observation_epoch:active.epoch??0,
    lost_since:active.lostSince??null,at:new Date().toISOString()}:null});
}

/** Etapas numeradas do envio: cada erro passa a dizer onde parou. */
const STAGES=['Ler o lote e confirmar o canal','Reservar o lote na app','Atualizar (F5) a verificação e procurar duplicados',
  'Abrir o diálogo de carregamento','Ligar o acompanhamento do envio','Selecionar o ficheiro no Studio',
  'Preencher detalhes, audiência, visibilidade e Guardar','Acompanhar o envio até à entrega'];
function stageLabel(n,detail=''){return `Etapa ${n}/${STAGES.length} – ${STAGES[n-1]}${detail?': '+detail:''}`;}
async function enterStage(current,n,detail=''){
  const label=stageLabel(n,detail);
  if(current){current.stageNo=n;current.stageLabel=label;}
  if(current&&currentIs(current))await keepLease(current).catch(()=>{});
  await rememberStatus(label+'…').catch(()=>{});
  if(current&&currentIs(current))await reportCurrent(current,'transfer_stage',{stage:label}).catch(()=>{});
  return label;
}
function withStage(label,error){
  const message=safeMessage(error);
  return label&&!message.startsWith('[Etapa')?`[${label}] ${message}`:message;
}

/** Todos os callbacks pertencem à tentativa capturada, não à tarefa que estiver globalmente ativa mais tarde. */
function currentIs(current){return !!current&&active===current;}
async function reportCurrent(current,kind,payload={}){
  if(!currentIs(current))throw new Error('A observação foi substituída; resposta antiga ignorada.');
  // Um relatório que a app recusou não volta a ser enviado (o mesmo tipo, a mesma tarefa) antes da pausa acabar.
  const wait=refusalPause(current,kind);
  if(wait){
    const why=current.refusals?.get(kind)?.reason;
    throw Object.assign(new Error(`A app recusou antes o relatório «${kind}»${why?` (${why})`:''}; nova tentativa dentro de ${Math.ceil(wait/1000)} s.`),{refusalPause:true});
  }
  // observation_state igual ao último enviado (estado, fase, mensagem, separador) só segue como batimento a cada 30 s.
  let signature=null;
  if(kind==='observation_state'){
    signature=JSON.stringify([payload.observation_state,payload.phase??null,payload.message??null,payload.tab_id??null]);
    if(signature===current.observationSignature&&Date.now()-(current.observationSentAt||0)<HEARTBEAT_MS)return null;
  }
  try{
    const result=await native.report(current.job.id,kind,{...payload,control_revision:current.controlRevision??0,observation_epoch:current.epoch??0});
    current.refusals?.delete(kind);
    if(signature){current.observationSignature=signature;current.observationSentAt=Date.now();}
    return result;
  }catch(error){
    if(refusedByBridge(error)){
      refuseReport(current,kind,error);
      // Recusado outra vez depois da última pausa (~18 min desde a 1.ª recusa): é permanente e leva a revisão.
      if(refusalExhausted(current,kind))try{Object.assign(error,{refusalExhausted:true,refusalKind:kind});}catch{}
    }
    throw error;
  }
}

/** Recusas da app (validação, não ligação): pausa progressiva por tarefa+tipo de relatório, até 10 min.
    Reposta quando o relatório é aceite ou quando o estado da tarefa na app muda.
    Só conta como recusa um erro definitivo (`retryable:false` ou validação explícita) do PRÓPRIO evento:
    base ocupada, falha na gravação local ou a recusa de outro relatório da fila partilhada são passageiros. */
const REFUSAL_BACKOFF_MS=[30000,60000,120000,300000,600000];
function refusedByBridge(error){
  if(!error||typeof error!=='object'||error.refusalPause||error.ownRefusal===false||transientBridge(error))return false;
  return error.retryable===false||error.validation===true;
}
/** Recusado de novo depois de percorrer todas as pausas: a recusa é permanente. */
function refusalExhausted(current,kind){
  return (current?.refusals?.get(kind)?.tries||0)>REFUSAL_BACKOFF_MS.length;
}
function refusalPause(current,kind){
  const entry=current?.refusals?.get(kind);
  return entry?Math.max(0,entry.until-Date.now()):0;
}
function refuseReport(current,kind,error=null){
  current.refusals??=new Map();
  const previous=current.refusals.get(kind);
  const tries=(previous?.tries||0)+1;
  const wait=REFUSAL_BACKOFF_MS[Math.min(tries,REFUSAL_BACKOFF_MS.length)-1];
  current.refusals.set(kind,{tries,until:Date.now()+wait,since:previous?.since??Date.now(),
    reason:error?safeMessage(error).slice(0,300):previous?.reason||''});
  return wait;
}
function refusalReset(current,latest){
  const key=[latest?.state,!!latest?.settings_saved,!!latest?.has_receipt,!!latest?.ui_receipt].join('|');
  if(current.refusalKey!==key){current.refusalKey=key;current.refusals?.clear();}
}

/** 0.11.8: depois de Guardar, confere o ID e os detalhes que o Studio mostra. Só deteta e avisa:
    regista no registo de erros (aviso) e envia um `ui_notice` com `reason`; nunca troca o ID nem falha o envio. */
async function checkSavedDetails(current,observed){
  try{
    if(!currentIs(current))return [];
    const warnings=savedDetailsWarnings(current.job,current.videoId||current.job.video_id,observed);
    current.detailWarnings??=new Set();
    const fresh=warnings.filter(item=>!current.detailWarnings.has(item.reason));
    for(const item of fresh){
      current.detailWarnings.add(item.reason);
      await note({flow:'envio',level:'warning',job_id:current.job.id,step:'Depois de Guardar no Studio',message:item.message});
      try{await reportCurrent(current,'ui_notice',{reason:item.reason,message:item.message});}catch{}
    }
    return fresh;
  }catch{return [];}
}

/** 0.11.6: a reserva da app dura 120 s; nas Etapas 2–7 (e ao retomar a preparação) é renovada a cada 30 s,
    para a app nunca dar como perdido um envio que está vivo. Uma falha aqui só fica registada: não falha o envio. */
async function keepLease(current=active,force=false,rethrow=false){
  if(!current||!currentIs(current)||current.heartbeating)return false;
  if(!force&&Date.now()-(current.lastHeartbeat||0)<HEARTBEAT_MS)return false;
  current.heartbeating=true;
  try{
    await native.request('heartbeat',{job_id:current.job.id,control_revision:current.controlRevision??0,observation_epoch:current.epoch??0});
    current.lastHeartbeat=Date.now();current.leaseError=null;return true;
  }catch(error){
    if(!current.leaseError)note({flow:'envio',level:'warning',step:stepOf(current),job_id:current.job.id,message:'Não consegui renovar a reserva do lote na app (o envio continua).',error});
    current.leaseError=safeMessage(error);if(rethrow)throw error;return false;}
  finally{current.heartbeating=false;}
}

/** Uma falha real conserva a prova e exige revisão; não cancela o transporte do próprio Chrome. */
async function failCurrent(error,expected=active,reason='interface_or_connection_requires_review',kind='failure') {
  const previous=expected;
  if(!previous){await rememberStatus(error);return;}
  // 0.11.6: uma tentativa já falhada não é falhada outra vez (a 2.ª mensagem seria só a consequência).
  if(previous.failedMessage)return;
  // Se o Chrome avisou que a página do envio foi abaixo, isso é a causa (o erro seguinte é só a consequência).
  if(previous.crashed&&!/foi abaixo/.test(safeMessage(error)))
    error=new Error(`${safeMessage(error)} Causa: a página do Studio do envio foi abaixo (o Chrome mostra "Ah, bolas!"), quase sempre por falta de memória; últimos passos: ${lastSteps(previous)||'—'}.`);
  error=new Error(withStage(previous.stageLabel,error));
  if(!currentIs(previous))return;
  active=null;clearTimeout(watchTimer);watchTimer=null;previous.failedMessage=safeMessage(error);
  note({flow:'envio',step:stepOf(previous),job_id:previous.job.id,message:safeMessage(error).slice(0,300),detail:safeMessage(error)});
  try{await native.report(previous.job.id,'review_required',{message:safeMessage(error),reason,
    control_revision:previous.controlRevision??0,observation_epoch:previous.epoch??0});}
  catch(failure){
    // 0.11.7: antes era engolido. O evento fica na fila local e é entregue quando a ponte voltar.
    note({flow:'ponte',step:stepOf(previous),job_id:previous.job.id,message:'Não consegui gravar já a revisão na app; fica na fila local e segue quando a ligação voltar.',error:failure});
  }
  if(previous.attached){expectedDetach.add(previous.tabId);previous.attached=false;await api.debugger.detach({tabId:previous.tabId}).catch(()=>{});}
  if(previous.guarding)await guardFrames(previous,false);
  if(active&&active!==previous)return;
  // review_kind: só uma revisão por perda de observação pode ser retomada sozinha; as outras esperam pela app/pessoa.
  await api.storage.local.set({bridge_active:{job_id:previous.job.id,tab_id:previous.tabId,upload_tab_id:previous.uploadTabId??previous.tabId,
    state:'review',review_kind:kind,review_at:Date.now(),video_id:previous.videoId,save_requested:!!previous.saveRequested}});
  await rememberStatus(safeMessage(error)+' O merge foi conservado.');
}

/** A perda de observação não altera a fase do envio nem volta a selecionar o ficheiro. */
async function observationLost(current,error,snapshot=null){
  if(!currentIs(current))return;
  current.recovery??=new ObservationRecovery();current.recovery.lost();
  // 0.11.6: sem nenhuma leitura válida do ID durante 2 h (separador fechado depois de Guardar), deixa de ocupar a fila.
  if(current.lostSince==null){current.lostSince=Date.now();await persistActive().catch(()=>{});}
  if(Date.now()-current.lostSince>=STALE_LIMIT_MS){
    await failCurrent(new Error('Perdi o separador do envio: há mais de 2 h sem nenhuma leitura válida do mesmo ID. Confirma o vídeo no Studio e usa "Retomar lote" na app; nada foi enviado outra vez.'),
      current,'observation_lost','observation_lost');
    return;
  }
  const status=current.recovery.status(),message=safeMessage(error);
  try{
  if(current.lastObservationState!==status||Date.now()-(current.lastObservationReport||0)>30000){
    await reportCurrent(current,'observation_state',{observation_state:status,video_id:current.videoId,
      channel_id:current.job.channel_id,tab_id:current.tabId,message,...(snapshot?{phase:snapshot.phase||'unknown'}:{})});
    if(!currentIs(current))return;
    current.lastObservationState=status;current.lastObservationReport=Date.now();
    await rememberStatus('Estado do envio por confirmar · a recuperar o acompanhamento do mesmo ID. '+message);
  }
  }finally{if(currentIs(current))scheduleWatch(current.recovery.delay());}
}

/** Fix: primeiro separador do Studio que responda a uma leitura, do mesmo canal e sem envio em curso. */
async function usableStudioTab(excludeId,channelId){
  const excluded=new Set([excludeId,navigator.inspector,navigator.safeInspector?.id].filter(id=>id!=null).map(Number));
  for(const tab of await navigator.workspaceTabs().catch(()=>[])){
    if(excluded.has(Number(tab.id)))continue;
    if(tabUnusable(tab.id,tab))continue;
    let snapshot=null;
    try{snapshot=await page(tab.id,'snapshot');}catch{continue;}
    if(!snapshot||snapshot.active_upload||snapshot.has_selected_file)continue;
    if(snapshot.channel_id!==channelId)continue;
    return {tab,snapshot};
  }
  return null;
}

/** Fix: antes de escolher o ficheiro, troca para outro separador do Studio quando o atual ficou inacessível.
    Depois de o ficheiro ser entregue nunca troca (o rascunho pode já existir no separador anterior). */
async function recoverUploadTab(current,reason){
  if(!current)throw new Error('Não há uma tentativa ativa para trocar de separador.');
  if(current.selectionStarted||current.job.file_selected||current.job.selection_dispatched)
    throw new Error('O ficheiro já foi entregue ao Studio: não troco de separador nesta tentativa; confirma o rascunho em Conteúdo e usa "Retomar lote" na app.');
  if(current.tabFailover)throw new Error('Já troquei de separador nesta tentativa; não repito a troca para não multiplicar separadores do Studio.');
  const found=await usableStudioTab(current.tabId,current.job.channel_id);
  let tab=found?.tab;
  if(!tab){
    try{tab=await navigator.createTab('https://studio.youtube.com/');}
    catch(openError){throw new Error(`Não encontrei nenhum separador do Studio que esta extensão consiga ler e não consegui abrir outro: ${safeMessage(openError)}`);}
  }
  let snapshot=found?.snapshot||null;
  if(!snapshot){
    try{snapshot=await page(tab.id,'snapshot');}
    catch(again){throw isUnusableError(again)?blockedSiteMessage(again):again;}
  }
  if(snapshot.channel_id!==current.job.channel_id)
    throw new Error(`O separador ${Number(tab.id)} do Studio está no canal ${snapshot.channel_id||'desconhecido'}, não no canal deste lote; não troco de canal.`);
  const oldId=current.tabId;
  // O separador antigo deixa de ter o formulário guardado por esta tentativa.
  await guardFrames(current,false);
  if(current.attached){expectedDetach.add(oldId);await api.debugger.detach({tabId:oldId}).catch(()=>{});current.attached=false;}
  current.attaching=false;current.crashed=false;current.inspectorDetach=null;current.reattaches=0;current.noReattach=false;
  current.networkOptional=false;current.trail=[];current.otherExtensions=[];current.translated=false;current.guardNoticeKey=null;
  current.tabId=Number(tab.id);current.uploadTabId=current.tabId;
  navigator.created=current.tabId;navigator.targeted=true;
  if(navigator.inspector===current.tabId)navigator.inspector=null;
  if(navigator.safeInspector?.id===current.tabId)navigator.safeInspector=null;
  await navigator.saveRoles?.().catch?.(()=>{});
  unusableTabs.delete(current.tabId);reinjectedAt.delete(current.tabId);
  await api.tabs.update(current.tabId,{autoDiscardable:false}).catch(()=>{});
  await persistActive();
  trail(current,`trocar para o separador ${current.tabId} do Studio (${reason})`);
  current.tabFailover=true;
  return current;
}

/** Prepara o diálogo vazio. 0.11.9: se o Studio não responder, recarrega o separador e tenta mais uma vez
 *  (ainda nenhum ficheiro foi entregue, por isso repetir é seguro). Fix: se o separador ficou inacessível
 *  (permissão do site/Poupança de memória), a tentativa continua noutro separador do mesmo canal. */
async function prepareDialog(tabId,current) {
  const started=Date.now(),budget=()=>Math.max(10000,120000-(Date.now()-started));
  const canFailover=()=>!!current&&!current.selectionStarted&&!current.job.file_selected&&!current.job.selection_dispatched;
  const failover=async error=>{
    if(!canFailover())throw error;
    await recoverUploadTab(current,'o separador do envio ficou inacessível');
    // Se o separador adotado também falhar, não se abre outro em ciclo: é um bloqueio de acesso ao site.
    try{return await prepareDialogOnce(current.tabId,budget());}
    catch(again){throw isUnusableError(again)?blockedSiteMessage(again):again;}
  };
  try{return await prepareDialogOnce(tabId,budget());}
  catch(error){
    if(isUnusableError(error))return failover(error);
    if(!/não confirmou/.test(safeMessage(error)))throw error;
    note({flow:'envio',level:'recovered',message:'O Studio não abriu o diálogo de carregamento a tempo; recarreguei o separador e tentei outra vez.',error});
    try{await reloadAndWait(tabId);}
    catch(again){if(isUnusableError(again))return failover(again);throw again;}
    try{return await prepareDialogOnce(tabId,budget());}
    catch(again){if(isUnusableError(again))return failover(again);throw again;}
  }
}
async function prepareDialogOnce(tabId,timeout=90000) {
  // 0.11.5: depois de um F5 a página pode ainda não responder; prepare_entry entra no ciclo de espera.
  let entered=false;
  // Hotfix 0.10.2-hf1: 90 s em vez de 30, tolera a página a (re)carregar e, se o menu Criar não abrir,
  // abre o carregamento diretamente pelo endereço ?d=ud do próprio Studio (uma só vez).
  const started=Date.now();let navigated=false,lastError=null;
  try{
    await until(async()=>{
      // Fix: um erro de acesso ao separador não espera 90 s — sobe já para a troca de separador.
      if(!entered){try{await page(tabId,'prepare_entry');entered=true;}catch(error){if(isUnusableError(error))throw error;lastError=error;return false;}}
      let snapshot;
      try{snapshot=await page(tabId,'snapshot');}catch(error){if(isUnusableError(error))throw error;lastError=error;return false;}
      if (snapshot.upload_dialog) {
        if (snapshot.has_selected_file || snapshot.active_upload || snapshot.video_id) throw new Error('Este diálogo já contém outro vídeo.');
        return true;
      }
      // ?d=ud só no separador do envio, nunca no separador de verificação.
      if(!navigated&&Date.now()-started>20000&&Number(tabId)!==Number(navigator.inspector)&&/^UC[A-Za-z0-9_-]{22}$/.test(snapshot.channel_id||'')){
        navigated=true;
        await api.tabs.update(Number(tabId),{url:`https://studio.youtube.com/channel/${snapshot.channel_id}/videos/upload?d=ud`});
        return false;
      }
      try{await page(tabId,'open_upload');}
      catch(error){if(/já pertence|outro carregamento/.test(error.message))throw error;if(isUnusableError(error))throw error;lastError=error;}
      return false;
    },timeout);
  }catch(error){
    if(lastError&&/não confirmou/.test(error.message))throw new Error(`${error.message} Último aviso da página: ${safeMessage(lastError)}`);
    throw error;
  }
}

/** Entrega o caminho ao seletor do navegador; os bytes do ficheiro não atravessam a ponte de mensagens. */
async function selectFile(tabId,job,current=active) {
  return selectVideoFile(api,tabId,job,(action,data)=>page(tabId,action,data),
    async(kind,payload)=>{
      try{await reportCurrent(current,kind,payload);}
      catch(error){
        // 0.11.7: o caminho NÃO foi entregue ao seletor: este evento não pode chegar mais tarde à app e marcar
        // selection_dispatched (bloquearia a nova tentativa automática). Retira-o da fila antes de pedir a revisão.
        if(kind==='selection_dispatched'&&error?.eventId&&await native.withdraw?.(error.eventId).catch(()=>false))
          error=Object.assign(new Error(`${safeMessage(error)} O ficheiro não chegou a ser entregue ao Studio.`),{withdrawn:true});
        throw error;
      }
      if(kind==='file_selected')current.job.file_selected=true;
      if(kind==='selection_dispatched')current.job.selection_dispatched=true;});
}

/** Comparação de títulos tolerante a NBSP/espaços (o Studio normaliza abreviaturas e espaços). */
const normTitle=value=>String(value??'').replace(/ /g,' ').replace(/\s+/g,' ').trim().toLowerCase();

/** 0.11.5: o título/ID deste lote já aparece em Conteúdo? (título igual, sufixo do lote ou marcador VideoStudio-ID). */
function batchInContent(candidates,job){
  const suffix=job.id.slice(0,8).toLowerCase(),want=normTitle(job.title);
  return (candidates||[]).find(item=>{
    const title=String(item.title||'');
    return normTitle(title)===want||title.toLowerCase().includes(suffix)||title.includes(job.id)||(job.video_id&&item.video_id===job.video_id);
  });
}

/** 0.11.5: o acompanhamento só é preciso para escolher o ficheiro; depois desliga-se para outras extensões não o derrubarem. */
async function releaseDebugger(current){
  // networkOptional antes do detach: um onDetach que chegue ao mesmo tempo já não falha nada (sem marca expectedDetach,
  // que ficaria a engolir um aviso futuro porque um detach() pedido pela extensão não gera onDetach).
  current.networkOptional=true;
  if(current.attached){
    current.attached=false;
    await api.debugger.detach({tabId:current.tabId}).catch(()=>{});
    trail(current,'acompanhamento desligado depois de escolher o ficheiro');
  }
  await guardFrames(current,false);
}

/** Inicia só uma tarefa autorizada, após reservar e gravar o rasto crítico antes da seleção do ficheiro. */
const startBackoff=new Map(); // 0.11.6: job_id → instante até ao qual uma falha antes da reserva não é repetida
async function startJob(jobId,tabId) {
  // 0.11.7: também enquanto uma recuperação está a decorrer (podia substituir o envio que a recuperação ia retomar).
  if (active || starting || recovering || galleryPresence.running) throw new Error('Já existe uma tarefa, recuperação ou consulta de presença em curso nesta extensão.');
  starting=true;let beforeSelection=true,dialogOpened=false,dialogTabId=null,current=null;
  let label=stageLabel(1);
  // 0.11.6: todas as etapas usam a tentativa capturada; se outra parte já a deu como falhada (p. ex. o separador
  // caiu na Etapa 6), as etapas seguintes param aqui em vez de agir sobre uma tarefa que já não está ativa.
  const alive=()=>{if(!currentIs(current))throw Object.assign(new Error(current?.failedMessage||'A tentativa foi substituída.'),{superseded:true});return current;};
  try {
    await rememberStatus(label+'…').catch(()=>{});
    await native.flush();
    const {job}=await native.request('get_job',{job_id:jobId});
    // Fix: antes da reserva, um separador inacessível é substituído por outro do mesmo canal (nunca se reserva
    // um lote cuja página não pode ser lida). O separador antigo não volta a ser contactado.
    let snapshot;
    try{snapshot=await page(tabId,'snapshot');}
    catch(error){
      if(!isUnusableError(error))throw error;
      const blocked=Number(tabId);
      const found=await usableStudioTab(blocked,job.channel_id);
      let tab=found?.tab;
      if(!tab){
        try{tab=await navigator.createTab('https://studio.youtube.com/');}
        catch(openError){throw new Error(`Não encontrei nenhum separador do Studio que esta extensão consiga ler e não consegui abrir outro: ${safeMessage(openError)}`);}
      }
      tabId=Number(tab.id);navigator.created=tabId;navigator.targeted=true;
      if(navigator.inspector===tabId)navigator.inspector=null;
      if(navigator.safeInspector?.id===tabId)navigator.safeInspector=null;
      await navigator.saveRoles?.().catch?.(()=>{});
      unusableTabs.delete(tabId);reinjectedAt.delete(tabId);
      try{snapshot=found?.snapshot||await page(tabId,'snapshot');}
      catch(again){throw isUnusableError(again)?blockedSiteMessage(again):again;}
      note({flow:'envio',level:'recovered',step:stageLabel(1),job_id:job.id,message:`O separador ${blocked} do Studio deixou de deixar esta extensão ler a página; a tentativa continua no separador ${tabId}, do mesmo canal (nada foi reservado nem escolhido).`});
    }
    validateStart(job,snapshot);
    // Reserva antes da inspeção: uma falha anterior à seleção também fica num estado durável de revisão.
    label=stageLabel(2);
    await native.request('claim',{job_id:job.id,channel_id:snapshot.channel_id});
    current=active={job,tabId:Number(tabId),tracker:new ReceiptTracker(job,async value=>{
      const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value));
      return [...new Uint8Array(bytes)].map(byte=>byte.toString(16).padStart(2,'0')).join('');
    }),videoId:null,received:false,attached:false,lastProgress:-1,lastProgressAt:0,lastHeartbeat:Date.now(),saving:false,controlRevision:job.control_revision??0,epoch:job.observation_epoch??0,recovery:new ObservationRecovery(),uploadTabId:Number(tabId)};
    startBackoff.delete(job.id);
    current.stageLabel=label;
    await persistActive();
    const candidates=snapshot.candidates.filter(item=>item.title===job.title || item.video_id===job.video_id);
    if (candidates.length) throw new Error('Existe um candidato com o mesmo título nesta página. Revê o histórico e o vídeo antes de iniciar.');
    // A inspeção de uma repetição usa uma página separada, sem fechar/recarregar o diálogo de upload.
    // Vídeo novo: o separador de verificação leva sempre F5 (nunca o de envio).
    await enterStage(alive(),3);
    await navigator.refreshVerification(job.channel_id,{excludeTabId:Number(current.tabId),reason:'novo vídeo',skipAccount:true})
      .catch(error=>note({flow:'envio',level:'warning',step:stageLabel(3),job_id:job.id,message:'O separador de verificação não atualizou (F5); a verificação de duplicados continua.',error}));
    // 0.11.5 (relatório 5): TODOS os envios (não só as repetições) conferem Conteúdo antes de abrir o carregamento:
    // um vídeo deste lote já no canal (rascunho acabado à mão, envio antigo) nunca é enviado outra vez.
    const inspected=await waitForStage(()=>navigator.inspectChannel(job.channel_id,{excludeTabId:Number(current.tabId)}),
      job.selection_retry_authorized?'a página Conteúdo do canal (verificação de duplicados antes de repetir)':'a página Conteúdo do canal (verificação de duplicados antes de enviar)',{timeout:60000});
    const found=batchInContent(inspected.candidates,job);
    if(found)throw new Error(`Foi encontrado um vídeo deste lote em Conteúdo («${String(found.title).slice(0,80)}»${found.video_id?`, ID ${found.video_id}`:''}). A seleção foi bloqueada para evitar duplicados; usa Rever envio ou Retomar lote.`);
    await enterStage(alive(),4);
    dialogOpened=true;
    dialogTabId=current.tabId;
    await prepareDialog(current.tabId,current);
    // prepareDialog pode ter adotado outro separador: o diálogo vazio é o do separador atual.
    dialogTabId=current.tabId;
    // A "Poupança de memória" do Chrome não pode descartar o separador a meio do envio (dava target_closed).
    await api.tabs.update(current.tabId,{autoDiscardable:false}).catch(()=>{});
    await reportCurrent(alive(),'attempt_started',{channel_id:job.channel_id,message:'Tentativa gravada antes de selecionar o ficheiro no Chrome.'});
    if ((await page(current.tabId,'snapshot')).channel_id!==job.channel_id) throw new Error('O canal mudou antes da seleção do ficheiro.');
    const claimedObserver=(await native.request('observer_claim',{job_id:job.id,control_revision:alive().controlRevision})).job;
    current.epoch=claimedObserver.observation_epoch;
    // 0.11.5: o acompanhamento liga-se só agora, mesmo antes de escolher o ficheiro, e desliga-se logo a seguir.
    await enterStage(alive(),5);
    await attachForUpload(current);
    await enterStage(alive(),6);
    beforeSelection=false;current.selectionStarted=true;
    await selectFile(current.tabId,job,current);
    await releaseDebugger(current);
    await enterStage(alive(),7);
    await finishForm(alive());
    return {started:true};
  } catch(error) {
    // 0.11.6: a tentativa já foi dada como falhada (com a causa certa) por outra parte: não escreve por cima
    // do estado com uma consequência ("resposta antiga ignorada") nem fecha diálogos.
    if(current&&!currentIs(current)){
      if(current.guarding)await guardFrames(current,false);
      throw new Error(current.failedMessage||withStage(current.stageLabel||label,error));
    }
    // A app recusou começar (pouca memória ou extensão desatualizada): nada foi reservado; tenta daqui a 30 s.
    if(!current&&/Pouca memória|a app traz a|Recarrega a extensão|já tem um envio registado/.test(safeMessage(error)))claimBlockedUntil=Date.now()+30000;
    // 0.11.6: outra falha antes da reserva (Etapa 1/2) fica 60 s sem ser repetida para o mesmo lote.
    if(!current)startBackoff.set(String(jobId),Date.now()+START_BACKOFF_MS);
    if(current?.saving){await observationLost(current,error);return {started:true,recovering:true};}
    if(current?.guarding)await guardFrames(current,false);
    // Falhou antes de escolher o ficheiro: fecha o diálogo de carregamento vazio no separador que o abriu.
    if(beforeSelection&&dialogOpened)await page(dialogTabId??current?.tabId??Number(tabId),'close_empty_dialog').catch(()=>{});
    // 0.11.6: "No tab with id" passa a dizer como o separador desapareceu (fechado, janela fechada, descartado).
    if(current&&/No tab with id/i.test(safeMessage(error)))error=new Error(await tabLostMessage(current).catch(()=>safeMessage(error)));
    const staged=new Error(withStage(current?.stageLabel||label,error));
    // Outra extensão impede ligar o acompanhamento: a app não repete sozinha (seria a mesma falha).
    await failCurrent(current?error:staged,current,error?.environment?'environment_blocked':undefined);
    throw current?.failedMessage?new Error(current.failedMessage):staged;
  }
  finally {starting=false;}
}

/** 0.11.6: explica o desaparecimento do separador do envio e, se o ficheiro já tinha sido entregue, o rascunho. */
async function tabLostMessage(current){
  const text=await detachReason(current.tabId,'target_closed',current);
  return `O separador do envio desapareceu: ${text}.${draftAdvice(current.job)}`;
}
function draftAdvice(job){
  return job?.file_selected||job?.selection_dispatched?` O ficheiro já tinha sido entregue ao Studio: o vídeo pode estar completo como rascunho «${job.title}». Acaba-o no Studio (Editar rascunho → visibilidade → Guardar) e depois usa "Retomar lote" na app; não o envies outra vez.`:'';
}

/** Degrau final de inserção nos campos de edição: Input.insertText CDP (entrada confiável,
    como o clique CDP de escolher ficheiro) no separador do formulário. Se a sessão já é nossa
    (acompanhamento ligado) usa-a sem desligar; se ligou aqui, desliga no fim. Um detach()
    pedido pela extensão não gera onDetach (ver connectNow), por isso não mexe no acompanhamento. */
async function cdpInsertText(current,text){
  const target={tabId:current.tabId};
  let attachedHere=false;
  try{await api.debugger.attach(target,'1.3');attachedHere=true;}
  catch(error){if(!/already attached/i.test(safeMessage(error)))throw error;}
  try{await api.debugger.sendCommand(target,'Input.insertText',{text});}
  finally{if(attachedHere)await api.debugger.detach(target).catch(()=>{});}
}

/** Degrau CDP de clique (Input.dispatchMouseEvent) para a visibilidade na página de edição:
    o conteúdo devolve as coordenadas do centro do representante mais interior (elementFromPoint
    composto já verificado na página) e este trabalhador despacha pressed/released. Mesma
    disciplina de attach do cdpInsertText; nunca em paralelo com connectDebugger — se houver
    ligação em curso, espera por ela; se falhar, aborta o degrau sem clicar. */
async function cdpMouseClick(current,x,y){
  if(current?.attaching){try{await current.attaching;}catch{return {dispatched:false,reason:'attaching'};}}
  const target={tabId:current.tabId};
  let attachedHere=false;
  try{await api.debugger.attach(target,'1.3');attachedHere=true;}
  catch(error){if(!/already attached/i.test(safeMessage(error)))throw error;}
  try{
    for(const type of ['mousePressed','mouseReleased'])await api.debugger.sendCommand(target,'Input.dispatchMouseEvent',{type,x,y,button:'left',clickCount:1});
    return {dispatched:true};
  }finally{if(attachedHere)await api.debugger.detach(target).catch(()=>{});}
}

/** Retoma os metadados do mesmo ID sem voltar a selecionar o ficheiro. */
async function finishForm(current,resume=false){
  const job=current.job;
    const form=await completeUploadForm(async(action,data)=>{
      const latest=await readJob(job.id);
      if(!currentIs(current)||latest.stop_requested||(latest.control_revision??0)!==current.controlRevision)throw new Error('A automação foi parada na app. O carregamento já iniciado mantém-se visível no Chrome.');
      if(!['snapshot','has_visibility','confirm_saved','close_notice'].includes(action)){
        const state=await page(current.tabId,'snapshot');
        if(state.manual_options_changed)throw new Error('As opções foram alteradas manualmente no Studio. Foram conservadas para revisão, sem as substituir.');
      }
      if(action==='set_privacy'){
        const result=await page(current.tabId,action,data);
        const request=result?.cdp_click_request;
        if(request&&Number.isFinite(request.x)&&Number.isFinite(request.y)){
          if(!currentIs(current))return {...result,cdp_dispatched:false};
          let dispatched=false;
          try{dispatched=!!(await cdpMouseClick(current,request.x,request.y))?.dispatched;}catch{dispatched=false;}
          return {...result,cdp_dispatched:dispatched,cdp_kind:request.kind||null};
        }
        return result;
      }
      if(action!=='fill_details')return page(current.tabId,action,data);
      try{return await page(current.tabId,action,data);}
      catch(error){
        // Só o erro de releitura dos campos ([campos-edicao]) escala para CDP, uma vez, só nos
        // campos que a releitura mostrou diferentes. Qualquer outro erro segue o caminho habitual.
        if(!/\[campos-edicao\]/.test(safeMessage(error)))throw error;
        const norm=value=>String(value??'').replace(/ /g,' ').replace(/\s+/g,' ').trim();
        let before=null;try{before=await page(current.tabId,'snapshot');}catch{}
        const missing=[['title',job.title],['description',job.description]].filter(([field,text])=>!before||norm(before[field])!==norm(text));
        const inserted=[];
        for(const [field,text] of missing){
          try{
            await page(current.tabId,'prepare_edit_field',{field});
            await cdpInsertText(current,text);
            await page(current.tabId,'commit_edit_field',{field}).catch(()=>{});
            inserted.push(field);
          }catch{inserted.push(`${field}:falhou`);}
        }
        let after=null;try{after=await page(current.tabId,'snapshot');}catch{}
        trail(current,`inserção CDP nos campos (${inserted.join(', ')||'nenhum'})`);
        if(after&&norm(after.title)===norm(job.title)&&norm(after.description)===norm(job.description)){
          if(after.audience_not_for_kids)
            return {title_matches:true,description_matches:true,audience_selected:true,via_cdp_insert_text:inserted};
          // Texto já ficou certo por CDP; corre fill_details mais uma vez só para garantir audiência.
          try{return {...(await page(current.tabId,'fill_details',{job})),via_cdp_insert_text:inserted};}
          catch(audError){after=await page(current.tabId,'snapshot').catch(()=>after);error=audError;}
        }
        throw new Error(`${safeMessage(error)} Inserção CDP tentada (${inserted.join(', ')||'nenhum campo'}); releitura título_len=${String(after?.title||'').length} descricao_len=${String(after?.description||'').length} audiencia=${!!after?.audience_not_for_kids}.`);
      }
    },{...job,resume_preparation:resume},{
      stage:stage=>{current.stageLabel=stageLabel(7,stage);return reportCurrent(current,'transfer_stage',{stage:current.stageLabel});},
      resumed:detail=>reportCurrent(current,'ui_notice',{message:`Execução interrompida durante ${detail.gap_seconds}s; a retomar apenas a etapa ${detail.stage}.`}),
      notice:message=>reportCurrent(current,'ui_notice',{message}),
      // Depois do ACK durável da ponte, a cópia local também fica validada (o fallback de watch()
      // que confirma Guardar pela linha persistida lê settings_validated desta sessão).
      // O fluxo só chama isto depois de reler os valores (fillDetails+espera de privacidade no wizard,
      // releitura completa na página única): os matches declarados vêm dessa verificação, nunca de um atalho.
      settings:async(detail={})=>{await reportCurrent(current,'settings_applied',{channel_id:job.channel_id,privacy:job.privacy,title_matches:detail.title_matches!==false,description_matches:detail.description_matches!==false});current.job.settings_validated=true;},
      video:async id=>{await reportCurrent(current,'video_observed',{video_id:id,channel_id:job.channel_id});current.videoId=id;current.uiTracker=new UiDeliveryTracker({...job,video_id:id});await persistActive();},
      progress:async state=>{
        current.uiTracker.observe(state);
        if(state.phase==='uploading'&&state.percent!=null)await reportCurrent(current,'upload_progress',{
          video_id:current.videoId,channel_id:job.channel_id,phase:state.phase,percent:state.percent,eta_seconds:state.eta_seconds});
      },
      beforeSave:async()=>{
        await reportCurrent(current,'ui_notice',{message:'Opções confirmadas; a clicar Guardar/Publicar no Studio.',privacy:job.privacy});
        current.saveRequested=true;current.saving=true;await persistActive();
      },
      saved:async confirmation=>{await reportCurrent(current,'settings_saved',{video_id:confirmation.video_id,channel_id:job.channel_id,
        privacy:confirmation.privacy,save_confirmed:true,message:'O Studio confirmou as opções. Vou fechar apenas o aviso, mantendo o separador aberto.'});current.saving=true;current.job.settings_saved=true;
        // 0.11.8: o ID da própria página (URL/aviso) tem de ser o registado.
        try{const seen=await page(current.tabId,'snapshot');
          await checkSavedDetails(current,{page_video_id:seen?.ambiguous_video?null:seen?.video_id,candidates:seen?.candidates});}catch{}}
    });
    current.saving=form.saved;
    await enterStage(current,8);
    await rememberStatus('Detalhes, audiência e privacidade aplicados automaticamente. O Chrome continua o carregamento; a entrega será confirmada separadamente.');
    scheduleWatch(1);
}

/** Faz a passagem para recebido apenas depois do ACK durável do recibo final. */
async function maybeReceipt(snapshot=null) {
  const current=active;if (!current || current.received) return;
  const receipt=current.tracker.receipt(current.videoId,current.job.channel_id);
  const uiReceipt=!receipt&&snapshot&&current.saving?current.uiTracker?.observe(snapshot):null;
  if (!receipt&&!uiReceipt) return;
  // A app recusou há pouco esta confirmação: não a repete a cada ciclo (antes ~1 por segundo durante horas).
  if (refusalPause(current,receipt?'upload_received':'ui_delivery_confirmed')) return;
  // Bloqueia uma segunda entrega do mesmo recibo caso o snapshot e a rede coincidam.
  current.received='saving';
  try {
    if(receipt)await reportCurrent(current,'upload_received',{receipt});
    else await reportCurrent(current,'ui_delivery_confirmed',{ui_receipt:uiReceipt,
      message:uiReceipt.source==='studio_ui_available'?'O mesmo ID já aparece Carregado, com duração/privacidade corretas em duas leituras. Unido conservado até verificação integral.':'O mesmo ID passou de carregamento para processamento em duas leituras, sem Cancelar. Unido conservado até verificação integral.'});
    current.received=true;await persistActive();
    if (current.attached) {expectedDetach.add(current.tabId);await api.debugger.detach({tabId:current.tabId});current.attached=false;}
    await rememberStatus(receipt?'Resposta final de entrega guardada. Processamento e limpeza ainda precisam de confirmação.'
      :uiReceipt.source==='studio_ui_available'?'O mesmo vídeo já está disponível no Studio. O próximo lote pode avançar; o unido aguarda validação integral.'
      :'O Studio confirmou a passagem para processamento do mesmo vídeo. O próximo lote pode avançar; o unido continua guardado.');
  } catch(error) {current.received=false;throw error;}
}

/** Um único ciclo por tentativa; um timer antigo não pode atuar na tarefa seguinte. */
function scheduleWatch(delay=1500){
  clearTimeout(watchTimer);const current=active;
  if(current)watchTimer=setTimeout(()=>{if(!currentIs(current))return;return watch().catch(error=>{
    // Uma recusa da app não é perda de observação: não alterna healthy/recovering; o ciclo segue e a pausa trava a repetição.
    if(currentIs(current)&&current.saving&&(error?.refusalPause||refusedByBridge(error))){scheduleWatch(1500);return;}
    if(currentIs(current)&&current.saving)return observationLost(current,error);
    return failCurrent(error,current);
  }).catch(error=>{note({flow:'observação',job_id:current.job.id,step:stepOf(current),message:'O acompanhamento do envio falhou; vou tentar ler outra vez.',error});
    if(currentIs(current))scheduleWatch(current.recovery?.delay()||5000);});},delay);
}

/** Consulta o ID, recupera só a inspeção e publica progresso sem navegar no separador que transfere. */
async function watch(){
  if(watching){scheduleWatch(1500);return;}const current=active;if(!current)return;watching=true;
  try{
    const latest=await readJob(current.job.id);
    if(!currentIs(current))return;
    refusalReset(current,latest);
    if(latest.stop_requested||(latest.control_revision??0)!==current.controlRevision){
      active=null;clearTimeout(watchTimer);
      if(current.attached){expectedDetach.add(current.tabId);await api.debugger.detach({tabId:current.tabId}).catch(()=>{});}
      await api.storage.local.set({bridge_active:{job_id:current.job.id,tab_id:current.tabId,upload_tab_id:current.uploadTabId,state:'paused',video_id:current.videoId,save_requested:!!current.saveRequested}});
      return;
    }
    // Mesma renovação que keepLease (com a proteção `heartbeating`); uma falha continua a interromper este ciclo.
    if(Date.now()-(current.lastHeartbeat||0)>30000)await keepLease(current,true,true);
    // Envio a continuar sem acompanhamento da rede: tenta voltar a ligá-lo no máximo uma vez por minuto.
    if(!current.attached&&!current.received&&!current.noReattach&&!current.networkOptional&&!current.attaching&&current.debuggerError&&Date.now()-(current.lastAttachTry||0)>60000){
      current.lastAttachTry=Date.now();
      try{
        await connectDebugger(current);current.debuggerError=null;
        await reportCurrent(current,'ui_notice',{stage:'reattached',message:'Acompanhamento da rede do envio ligado outra vez.'});
      }catch{current.attached=false;}
      if(!currentIs(current))return;
    }
    let snapshot=null;
    try{snapshot=await page(current.tabId,'snapshot',{video_id:current.videoId});}catch{}
    if(!currentIs(current))return;
    current.recovery??=new ObservationRecovery();
    if(snapshot&&(snapshot.channel_id!==current.job.channel_id||snapshot.ambiguous_video)){
      await failCurrent(new Error('O canal ou vídeo observado ficou ambíguo.'),current);return;
    }
    if(snapshot?.matched&&snapshot.phase==='failed'){
      await failCurrent(new Error('O Studio indicou falha neste vídeo. Merge conservado para revisão.'),current);return;
    }
    if(!snapshot?.matched||snapshot.phase==='unknown'||current.recovery.staleProgress()){
      const refresh=current.recovery.refreshAllowed();
      let inspected;
      try{inspected=await navigator.observeVideo({...current.job,video_id:current.videoId},current.uploadTabId??current.tabId,
        (id,action,data)=>page(id,action,data),{refresh,direct:current.recovery.elapsed>=30000});}
      catch(error){
        // A conta com sessão iniciada (checkAccount) nunca falha o envio em curso: só um canal/ID ambíguo falha.
        if(/ambíguo|canal/.test(error.message)&&!error.account){await failCurrent(error,current);return;}
      }
      if(!currentIs(current))return;
      if(refresh)current.recovery.refreshed();
      if(inspected?.matched&&(inspected.phase!=='unknown'||!snapshot?.matched||snapshot.phase==='unknown')){
        snapshot=inspected;current.observerTabId=inspected.tab_id;
      }
    }
    if(!snapshot?.matched){await observationLost(current,new Error('A linha do ID ainda não está disponível; aguardo uma leitura atual.'));return;}
    if(snapshot.video_id!==current.videoId){await failCurrent(new Error('A observação apresentou outro ID.'),current);return;}
    if(current.saveRequested&&!current.job.settings_saved&&snapshot.row_matched&&!snapshot.upload_dialog
        &&snapshot.privacy===current.job.privacy&&current.job.settings_validated){
      await reportCurrent(current,'settings_saved',{video_id:current.videoId,channel_id:current.job.channel_id,
        privacy:current.job.privacy,save_confirmed:true,message:'Opções confirmadas na linha persistida do mesmo vídeo.'});
      current.job.settings_saved=true;current.uiTracker=new UiDeliveryTracker({...current.job,video_id:current.videoId});
    }
    if(current.job.settings_saved&&snapshot.row_matched&&!current.rowDetailsChecked&&snapshot.row_title){
      current.rowDetailsChecked=true;
      await checkSavedDetails(current,{row_title:snapshot.row_title});
    }
    if(snapshot.availability_confirmed&&(snapshot.privacy!==current.job.privacy||durationSeconds(snapshot.duration_text)==null
        ||Math.abs(durationSeconds(snapshot.duration_text)-current.job.duration_seconds)>2)){
      await failCurrent(new Error('O vídeo no Studio apresenta duração ou privacidade diferentes deste lote. Merge conservado para revisão.'),current);return;
    }
    if(!snapshot.phase||snapshot.phase==='unknown'){
      await observationLost(current,new Error('O ID foi encontrado, mas o estado do envio ainda não foi reconhecido. A percentagem anterior não é uma leitura atual.'),snapshot);return;
    }
    current.recovery.observe(snapshot);
    if(current.lostSince!=null){current.lostSince=null;await persistActive().catch(()=>{});}
    current.uiTracker?.checkpoint(latest);
    if(current.lastObservationState!=='healthy'||current.lastObservedPhase!==snapshot.phase||Date.now()-(current.lastObservationReport||0)>30000){
      await reportCurrent(current,'observation_state',{observation_state:'healthy',video_id:current.videoId,
        channel_id:current.job.channel_id,tab_id:current.observerTabId??current.tabId,phase:snapshot.phase,
        // Contrato com a ponte: leitura da linha de Conteúdo do MESMO vídeo e botão Cancelar do envio visível.
        row_matched:snapshot.row_matched===true,cancel_available:snapshot.cancel_available===true,
        ...(snapshot.privacy?{privacy:snapshot.privacy}:{}),
        ...(durationSeconds(snapshot.duration_text)!=null?{duration_seconds:durationSeconds(snapshot.duration_text)}:{}),
        message:'Leitura atual do mesmo ID; acompanhamento recuperado.'});
      if(!currentIs(current))return;
      current.lastObservationState='healthy';current.lastObservedPhase=snapshot.phase;current.lastObservationReport=Date.now();
    }
    await maybeReceipt(snapshot);if(!currentIs(current))return;
    if(!current.received&&snapshot.percent!=null&&(snapshot.percent-current.lastProgress>=5||Date.now()-current.lastProgressAt>30000)){
      await reportCurrent(current,'upload_progress',{video_id:current.videoId,channel_id:current.job.channel_id,
        phase:snapshot.phase,percent:snapshot.percent,eta_seconds:snapshot.eta_seconds,
        message:snapshot.percent===100?'A finalizar 100%; falta confirmar entrega.':'Leitura atual do ID no Studio.'});
      current.lastProgress=snapshot.percent;current.lastProgressAt=Date.now();
    }
    if(current.received===true){
      if(!current.saving){await failCurrent(new Error('Entrega observada sem confirmação das opções; revê o mesmo ID.'),current);return;}
      if(snapshot.processing_complete&&durationSeconds(snapshot.duration_text)!=null&&snapshot.privacy===current.job.privacy&&latest.has_receipt)
        await reportCurrent(current,'processing_verified',{video_id:current.videoId,channel_id:current.job.channel_id,privacy:current.job.privacy,
          processing_complete:true,duration_seconds:durationSeconds(snapshot.duration_text)});
      else await reportCurrent(current,'processing_pending',{video_id:current.videoId,channel_id:current.job.channel_id,message:'Entrega observada; processamento e limpeza ainda em confirmação.'});
      if(!currentIs(current))return;
      active=null;await persistActive();await rememberStatus('Entrega registada. O merge aguarda confirmação integral antes da limpeza.');return;
    }
    scheduleWatch(1500);
  }catch(error){
    // Recusa permanente (todas as pausas percorridas): a tarefa vai para revisão com o motivo da app e liberta a fila.
    if(error?.refusalExhausted&&currentIs(current)){await failRefused(current,error);return;}
    throw error;
  }finally{watching=false;}
}
async function failRefused(current,error){
  const entry=current.refusals?.get(error.refusalKind);
  const minutes=Math.round((Date.now()-(entry?.since||Date.now()))/60000);
  await failCurrent(new Error(`A app recusou o relatório «${error.refusalKind}» ${entry?.tries||''} vezes em ${minutes} min: ${entry?.reason||safeMessage(error)}. O envio fica para revisão e a fila continua.`),
    current,'observation_lost');
}

/** Analisa só pedidos da tarefa autorizada; nunca envia cabeçalhos de rede para os relatórios. */
api.debugger.onEvent.addListener((source,method,params)=>{
  // Diagnóstico: a página do envio foi abaixo, ou o Chrome avisa porque vai largar o separador.
  if(active&&source.tabId===active.tabId){
    if(method==='Inspector.targetCrashed'){active.crashed=true;trail(active,'a página do Studio foi abaixo');}
    if(method==='Inspector.detached')active.inspectorDetach=String(params?.reason||'').slice(0,120);
  }
  if (!active || source.tabId!==active.tabId || active.received) return;
  const captured=active;
  networkChain=networkChain.then(async()=>{
    const current=captured;
    if (!currentIs(current) || current.received || source.tabId!==current.tabId) return;
    if (method==='Network.requestWillBeSent') current.tracker.request(params);
    if (method==='Network.responseReceived' || method==='Network.responseReceivedExtraInfo') {
      const progress=await current.tracker.response(params);
      if(active!==current)return;
      if(progress?.received_bytes>0 && (progress.final || Date.now()-(current.lastServerProgressAt||0)>15000)){
        await reportCurrent(current,'upload_progress',{received_bytes:progress.received_bytes,total_bytes:progress.total_bytes,
          percent:progress.received_bytes/progress.total_bytes*100,message:'Bytes confirmados pelo servidor; a entrega final é verificada separadamente.'});
        current.lastServerProgressAt=Date.now();
      }
      // As opções só ficam prontas depois de a preparação terminar, mesmo num ficheiro muito pequeno.
      if (!starting && active===current) await maybeReceipt();
    }
  }).catch(error=>{if(!currentIs(captured))return;if(captured.saving)return observationLost(captured,error);return failCurrent(error,captured);});
});

/** Como desapareceu cada separador (fechado, janela fechada, substituído): explica o target_closed. */
const lostTabs=new Map();
api.tabs.onRemoved?.addListener?.((tabId,info)=>{
  if(active&&[active.tabId,active.uploadTabId].includes(tabId))lostTabs.set(tabId,info?.isWindowClosing?'window':'removed');
});
api.tabs.onReplaced?.addListener?.((added,removed)=>{
  if(active&&[active.tabId,active.uploadTabId].includes(removed))lostTabs.set(removed,'replaced');
});
// O separador do envio a mudar de página (ou a recarregar) fica registado logo, antes de o Chrome o largar.
api.tabs.onUpdated?.addListener?.((tabId,change,tab)=>{
  const current=active;if(!current||tabId!==current.tabId)return;
  if(change.discarded)trail(current,'o Chrome descartou o separador');
  if(change.status==='loading'){
    const url=change.url||tab?.url;
    trail(current,url&&!isStudio(url)||!url&&tab&&!isStudio(tab.url)?'o separador saiu do Studio':'a página do envio recarregou');
  }else if(change.url&&!isStudio(change.url))trail(current,'o separador saiu do Studio');
});

/** Liga o acompanhamento (rede + avisos de queda da página) ao separador do envio. */
async function connectDebugger(current){
  // 0.11.5: um só pedido de ligação de cada vez (o watch() periódico e o reattach() podiam ligar ao mesmo tempo).
  if(current.attaching)return current.attaching;
  current.attaching=connectNow(current).finally(()=>{current.attaching=null;});
  return current.attaching;
}
async function connectNow(current){
  // Um detach() pedido pela extensão não gera onDetach: a marca antiga deste separador já não vale.
  expectedDetach.delete(current.tabId);
  try{await api.debugger.attach({tabId:current.tabId},'1.3');}
  catch(error){if(!/already attached/i.test(safeMessage(error)))throw error;}
  current.attached=true;
  try{await api.debugger.sendCommand({tabId:current.tabId},'Network.enable',{});}
  catch(error){expectedDetach.add(current.tabId);await api.debugger.detach({tabId:current.tabId}).catch(()=>{});current.attached=false;throw error;}
  // Inspector: o Chrome avisa (targetCrashed / detached) quando a página vai abaixo ou vai ser largada.
  await api.debugger.sendCommand({tabId:current.tabId},'Inspector.enable',{}).catch(()=>{});
  // O Studio abranda separadores em segundo plano; com o depurador ligado, o separador do envio "tem foco".
  await api.debugger.sendCommand({tabId:current.tabId},'Emulation.setFocusEmulationEnabled',{enabled:true}).catch(()=>{});
}

/** 0.11.5: retira da página do envio as janelas embutidas (iframes chrome-extension://) de outras extensões
    (LastPass, Proton Pass…) enquanto o acompanhamento está ligado; com elas o Chrome recusa ou larga a ligação. */
async function guardFrames(current,on){
  current.guarding=on;
  try{
    const result=await page(current.tabId,'guard_foreign_frames',{on});
    if(result?.removed?.length)trail(current,`janelas embutidas retiradas: ${result.removed.join(', ')}`);
    return result;
  }catch(error){
    if(on)note({flow:'envio',level:'warning',step:stepOf(current),job_id:current.job?.id,message:'Não consegui retirar janelas de outras extensões da página do Studio.',error});
    return null;}
}

/** F5 no separador do envio e espera a sério: primeiro 'loading', depois 'complete' e o content script a responder. */
async function reloadAndWait(tabId){
  let loading=false;
  const listener=(id,change)=>{if(id===tabId&&change?.status==='loading')loading=true;};
  api.tabs.onUpdated?.addListener?.(listener);
  try{
    await api.tabs.reload(tabId);
    const started=Date.now();
    await until(async()=>{
      const tab=await api.tabs.get(tabId).catch(()=>null);
      if(!tab)throw new Error('O separador do envio fechou durante o recarregamento.');
      if(tab.status==='loading')loading=true;
      // Sem sinal de 'loading' em 5 s, aceita o estado atual (o recarregamento pode ter sido instantâneo).
      if(!loading&&Date.now()-started<5000)return false;
      return tab.status==='complete';
    },60000);
  }finally{api.tabs.onUpdated?.removeListener?.(listener);}
  await until(async()=>{try{await page(tabId,'snapshot');return true;}catch(error){if(isUnusableError(error))throw error;return false;}},60000);
}

/** Etapa 5: liga o acompanhamento mesmo antes de escolher o ficheiro (a escolha do ficheiro precisa dele).
    Um gestor de palavras-passe (LastPass, Proton Pass…) com uma janela embutida na página faz o Chrome recusar a
    ligação ("chrome-extension://"). 0.11.5: até 3 vezes retira essas janelas e liga logo, sem recarregar; só em último
    recurso recarrega o separador uma vez. Se mesmo assim falhar, é um erro de ambiente que a app não repete sozinha. */
async function attachForUpload(current){
  let lastError=null;
  for(let round=0;round<3;round++){
    if(round)await new Promise(resolve=>setTimeout(resolve,300));
    await guardFrames(current,true);
    try{await connectDebugger(current);return;}
    catch(error){lastError=error;if(!/chrome-extension:\/\//i.test(safeMessage(error)))throw error;}
  }
  const names=(current.otherExtensions||[]).join(', ')||'uma extensão com janela embutida';
  trail(current,'recarregar a página por causa de outra extensão');
  await reportCurrent(current,'ui_notice',{stage:'page_guard',message:`O Chrome não deixou ligar o acompanhamento por causa de outra extensão na página (${names}): ${safeMessage(lastError).slice(0,120)}. Ainda não há ficheiro escolhido: recarrego o separador e tento outra vez.`}).catch(()=>{});
  await guardFrames(current,false);
  await page(current.tabId,'close_empty_dialog').catch(()=>{});
  try{await reloadAndWait(current.tabId);}
  catch(error){if(!isUnusableError(error))throw error;}
  await prepareDialog(current.tabId,current);
  await guardFrames(current,true);
  try{await connectDebugger(current);}
  catch(again){
    const error=new Error(`${safeMessage(again)}. Outra extensão (${names}) põe uma janela embutida na página do Studio e o Chrome não deixa ligar o acompanhamento. Em chrome://extensions → Detalhes dessa extensão → Acesso ao site → "Ao clicar". Nenhum ficheiro foi escolhido; depois usa Repetir seleção.`);
    if(/chrome-extension:\/\//i.test(safeMessage(again)))error.environment=true;
    throw error;
  }
}

/** Um separador "tem o envio" se o diálogo tiver o ficheiro, ou o ID/carregamento do vídeo. */
const holdsUpload=state=>!!state&&(state.has_selected_file||state.upload_dialog&&(state.active_upload||!!state.video_id));

/** Explica porque é que o Chrome largou o separador do envio, com o estado do separador e os últimos passos. */
async function detachReason(tabId,reason,current=null){
  if(reason==='canceled_by_user')return 'alguém carregou em "Cancelar" na barra de depuração do Chrome (canceled_by_user)';
  if(reason!=='target_closed')return reason;
  await new Promise(resolve=>setTimeout(resolve,300)); // dá tempo ao onRemoved/onReplaced
  const lost=lostTabs.get(tabId);lostTabs.delete(tabId);
  const tab=lost?null:await api.tabs.get(tabId).catch(()=>null);
  let cause;
  if(lost==='window')cause='a janela do Chrome com o separador do Studio foi fechada a meio do envio';
  else if(lost==='removed')cause='o separador do Studio foi fechado a meio do envio';
  else if(lost==='replaced')cause='o Chrome substituiu/descartou o separador do Studio para poupar memória';
  else if(!tab)cause='o separador do Studio (ou o Chrome) foi fechado a meio do envio';
  else if(tab.discarded)cause='o Chrome descartou o separador do Studio para poupar memória';
  else if(current?.crashed)cause='a página do Studio do envio foi abaixo (o Chrome mostra "Ah, bolas!"), quase sempre por falta de memória';
  else if(!isStudio(tab.url))cause='o separador do envio saiu do Studio (está agora noutra página)';
  else if(/^(ups|oops)\b/i.test(String(tab.title||'').trim()))cause=`o separador do envio mostra uma página de erro do YouTube («${String(tab.title).slice(0,60)}»)`;
  else if(tab.status==='loading')cause='a página do Studio do envio estava a recarregar';
  else if(current?.otherExtensions?.some(name=>name.includes('janela embutida')))
    cause=`o Chrome desligou o acompanhamento por causa de outra extensão com uma janela embutida na página (${current.otherExtensions.filter(name=>name.includes('janela embutida')).join(', ')}); o separador continua aberto no Studio`;
  else cause='o Chrome desligou o acompanhamento com o separador ainda aberto no Studio';
  const detail=current?.inspectorDetach?`target_closed: ${current.inspectorDetach}`:'target_closed';
  const parts=[`${cause} (${detail})`];
  if(tab&&isStudio(tab.url)&&tab.title&&!cause.includes(String(tab.title).slice(0,60)))parts.push(`o separador mostra «${String(tab.title).slice(0,60)}»`);
  if(current?.debuggerError)parts.push(`voltar a ligar falhou: ${current.debuggerError}`);
  if(current?.otherExtensions?.length&&!cause.includes('outra extensão'))parts.push(`outras extensões na página: ${current.otherExtensions.join(', ')}`);
  if(current?.translated)parts.push('o Tradutor do Chrome estava a traduzir a página');
  const steps=lastSteps(current);if(steps)parts.push(`últimos passos: ${steps}`);
  return parts.join('; ');
}

/** Se o separador ainda tem o carregamento, volta a ligar o acompanhamento em vez de falhar.
    0.11.3: se o Chrome não deixar voltar a ligá-lo, o envio continua na mesma (a entrega é confirmada pela página). */
async function reattach(current,reason='target_closed'){
  const tab=await api.tabs.get(current.tabId).catch(()=>null);
  if(!tab||tab.discarded||current.crashed||!isStudio(tab.url))return {ok:false};
  // A página pode estar ocupada (vídeo grande a carregar): tenta ler 3 vezes antes de desistir do formulário.
  let state=null;
  for(let attempt=0;attempt<3&&!state;attempt++){
    if(attempt)await new Promise(resolve=>setTimeout(resolve,300));
    try{state=await page(current.tabId,'snapshot');}catch{}
  }
  if(!state)return {ok:false};
  if(state?.video_id&&current.videoId&&state.video_id!==current.videoId)return {ok:false};
  if(!holdsUpload(state))return {ok:false};
  // 0.11.5: depois de escolher o ficheiro a rede não é acompanhada; a entrega é confirmada pela página. Nunca volta a ligar.
  if(current.networkOptional)return {ok:true,degraded:true};
  current.reattaches=(current.reattaches||0)+1;
  // "Cancelar" na barra de depuração é uma escolha da pessoa: não volta a ligar, mas o envio continua.
  if(reason==='canceled_by_user'){current.noReattach=true;current.debuggerError='alguém carregou em "Cancelar" na barra de depuração do Chrome';}
  else if(current.reattaches<=10){
    try{
      await connectDebugger(current);current.debuggerError=null;
      await reportCurrent(current,'ui_notice',{stage:'reattached',message:'O Chrome desligou o acompanhamento do separador, mas o carregamento continua: voltei a ligá-lo.'}).catch(()=>{});
      return {ok:true};
    }catch(error){current.attached=false;current.debuggerError=safeMessage(error).slice(0,160);}
  }else{current.noReattach=true;current.debuggerError??='o Chrome largou o acompanhamento demasiadas vezes';}
  current.lastAttachTry=Date.now();
  const why=current.noReattach?`${current.debuggerError}; não volto a ligá-lo`:`o Chrome não deixou voltar a ligá-lo: ${current.debuggerError}`;
  const who=current.otherExtensions?.length?` Na página estavam outras extensões: ${current.otherExtensions.join(', ')}.`:'';
  await reportCurrent(current,'ui_notice',{stage:'detached',message:`Acompanhamento da rede desligado (${why}). O envio continua neste separador: o formulário é acabado e a entrega é confirmada pela própria página do Studio.${who}`}).catch(()=>{});
  return {ok:true,degraded:true};
}

/** Perder o alvo depois de Guardar é perda de observação, não uma nova tentativa de envio. */
api.debugger.onDetach.addListener((source,reason)=>{
  if(expectedDetach.delete(source.tabId))return;
  const current=active;if(current?.tabId!==source.tabId)return;
  current.attached=false;
  // 0.11.5: depois de escolher o ficheiro o acompanhamento é dispensável: perdê-lo nunca falha o envio.
  if(current.networkOptional)return;
  (async()=>{
    if((await reattach(current,reason).catch(()=>({ok:false}))).ok)return;
    const text=await detachReason(source.tabId,reason,current).catch(()=>reason);
    if(current.saving&&current.videoId)observationLost(current,new Error('Observação interrompida: '+text)).catch(error=>{
      note({flow:'observação',job_id:current.job.id,message:'Falha ao registar a perda de acompanhamento.',error});scheduleWatch(5000);});
    else{
      // O ficheiro já tinha sido escolhido: o Studio pode ter ficado com um rascunho deste lote.
      failCurrent(new Error('Preparação interrompida: '+text+'.'+draftAdvice(current.job)),current)
        .catch(error=>note({flow:'envio',job_id:current.job.id,message:'Falha ao registar a interrupção da preparação.',error}));
    }
  })().catch(error=>note({flow:'envio',message:'Falha ao tratar a perda do acompanhamento do separador.',error}));
});

/** Lista apenas separadores para os quais esta extensão tem acesso ao Studio. */
async function status() {
  let jobs=[],events=[],queueAvailable=false;
  try {await native.connect();await native.flush();jobs=(await native.request('list_jobs')).jobs;queueAvailable=true;await syncHistory();events=(await native.request('events',{limit:16})).events;} catch(error) {native.lastError=safeMessage(error);}
  const local=await api.storage.local.get(['bridge_status','bridge_active','bridge_outbox']);
  const tabs=await api.tabs.query({url:'https://studio.youtube.com/*'});
  const errors=await journal.list().catch(()=>[]);
  return {version:VERSION,connected:!!native.info,queueAvailable,info:native.info,error:native.lastError,jobs,events,errors:errors.slice(0,30),
    tabs:tabs.map(tab=>({id:tab.id,title:tab.title || 'YouTube Studio'})),status:local.bridge_status,
    active:local.bridge_active,pending_events:(local.bridge_outbox || []).length};
}

/** Só páginas da própria extensão podem pedir mutações; conteúdos do Studio apenas anunciam que estão prontos. */
api.runtime.onMessage.addListener((message,sender,reply)=>{
  if (sender.id!==api.runtime.id) return;
  if (message?.type==='studio_ready' && sender.tab && isStudio(sender.tab.url)) {
    bootstrap().catch(error=>rememberStatus(error));reply({ok:true});return;
  }
  if (!sender.url?.startsWith(api.runtime.getURL(''))) return;
  const actions={
    status:()=>status(),
    inspect:()=>page(message.tab_id,'snapshot'),
    connect:async()=>{await native.connect();await native.flush();return status();},
    open_studio:()=>navigator.ensure(null,{foreground:true}),
    start:()=>startJob(message.job_id,message.tab_id),
    verify_existing:async()=>{
      const {job}=await native.request('get_job',{job_id:message.job_id});
      const snapshot=await page(message.tab_id,'snapshot');
      if(!job.has_receipt || snapshot.channel_id!==job.channel_id || snapshot.video_id!==job.video_id || snapshot.ambiguous_video)
        throw new Error('Falta recibo final ou a página não corresponde ao vídeo e canal deste lote.');
      if(!snapshot.processing_complete || durationSeconds(snapshot.duration_text)==null || snapshot.privacy!==job.privacy)
        throw new Error('O Studio ainda não apresentou processamento, duração e privacidade verificáveis. Merge conservado.');
      await native.report(job.id,'processing_verified',{video_id:job.video_id,channel_id:job.channel_id,privacy:snapshot.privacy,
        processing_complete:true,duration_seconds:durationSeconds(snapshot.duration_text)});
      return {verified:true};
    },
    export_report:()=>native.request('export_report',{job_id:message.job_id}),
    history:async()=>{const ledger=await readHistory();return {summary:summary(ledger),entries:listEntries(ledger,message.query).slice(0,500),merges:listMerges(ledger,message.query).slice(0,500)};},
    history_export:async()=>{const ledger=await readHistory();return message.format==='legacy'?exportLegacy(ledger):exportFull(ledger);},
    history_import:()=>updateHistory(ledger=>{const added=importHistory(ledger,message.data);return {changed:added>0,added};})
  };
  if (!actions[message?.type]) {reply({ok:false,error:'Comando não permitido.'});return;}
  Promise.resolve().then(actions[message.type]).then(result=>reply({ok:true,result}),error=>reply({ok:false,error:safeMessage(error)}));
  return true;
});

/** A reconexão automática só consulta e entrega relatórios; nunca retoma uploads por iniciativa própria. */
let bootstrapping=null,lastBootstrap=0;
async function bootstrap() {
  // Debounce: cada navegação do Studio, o alarme e o intervalo chamavam isto muitas vezes seguidas.
  if(bootstrapping)return bootstrapping;
  if(Date.now()-lastBootstrap<3000)return;
  lastBootstrap=Date.now();
  bootstrapping=bootstrapNow().finally(()=>{bootstrapping=null;});
  return bootstrapping;
}
function compareVersions(a,b){
  const x=String(a).split('.').map(Number),y=String(b).split('.').map(Number);
  for(let i=0;i<Math.max(x.length,y.length);i++){const d=(x[i]||0)-(y[i]||0);if(d)return Math.sign(d);}
  return 0;
}
/** 0.14: a app põe a extensão numa pasta fixa e atualiza os ficheiros. Se o Chrome ainda corre uma
    versão mais antiga, recarrega-se UMA vez por versão e nunca durante um envio ou recuperação. */
async function maybeSelfUpdate(){
  // 0.11.6: com a ponte incompatível (info vazio) a extensão continua a saber que versão a app traz (hello).
  const expected=native.info?.extension_expected||native.hello?.extension_expected,own=api.runtime?.getManifest?.()?.version;
  if(!expected||!own||active||starting||galleryPresence.running||compareVersions(expected,own)<=0||!api.runtime?.reload)return false;
  const local=await api.storage.local.get(['self_update_for','bridge_active']);
  if(local.self_update_for===expected)return false;
  // Um envio guardado como em curso bloqueia; um registo antigo (lote em revisão, parado, terminado ou
  // que nunca escolheu o ficheiro) já não tem nada a decorrer e não pode bloquear a atualização para sempre.
  if(await recordIsLive(local.bridge_active,!native.info))return false;
  await api.storage.local.set({self_update_for:expected});
  await rememberStatus(`A atualizar a extensão de ${own} para ${expected}…`).catch(()=>{});
  api.runtime.reload();
  return true;
}
/** O registo bridge_active corresponde a um envio que ainda decorre? Na dúvida responde que sim. */
async function recordIsLive(record,incompatible=false){
  if(!record||['review','paused'].includes(record.state))return false;
  if(!record.job_id)return true;
  // Ponte incompatível: nenhuma ação é possível com esta versão; o registo fica guardado e a versão nova retoma-o.
  if(incompatible)return false;
  let job;
  try{({job}=await native.request('get_job',{job_id:record.job_id}));}
  catch(error){
    if(!/não existe/i.test(safeMessage(error)))return true;
    await settleVanished(record);return false;
  }
  if(staleRecord(job)||job.state==='review'&&!job.settings_saved||job.stop_requested){
    if(staleRecord(job))await settleRecord(record,`Limpei o registo local antigo do lote ${String(job.id).slice(0,8)}: a app já não o tem em curso.`);
    return false;
  }
  return true;
}
async function bootstrapNow() {
  try {
    await native.connect();await native.flush();
    if(await maybeSelfUpdate())return;
    await syncHistory();
    await openRequestedWorkspace();
    await navigator.ensurePair();
    const local=await api.storage.local.get('bridge_active');
    if (local.bridge_active && !active) await recoverObservation(local.bridge_active);
    await resumeDrafts();
    flushPendingRecoverNote();
    await autoQueue();
    await observeChannel();
    if(!active&&!starting)await navigator.repairForbidden().catch(()=>{});
    await confirmOpenVideos();
    await galleryPresence.run();
    await deliverErrors().catch(()=>{});
  } catch(error) {
    // 0.11.6: a ponte recusou esta versão da extensão: se a app traz uma mais nova, recarrega-se sozinha.
    if(native.hello&&await maybeSelfUpdate().catch(()=>false))return;
    // 0.11.7: só diz "ponte indisponível" quando a ponte está mesmo desligada (antes, qualquer erro da página aparecia assim).
    const down=!native.info;
    note({flow:down?'ponte':'worker',level:down?'error':'warning',message:down?`Ligação à app indisponível: ${explainError(error)}`:'Falha no ciclo automático da extensão.',error});
    await rememberStatus((down?'Ponte isolada ainda indisponível: ':'Ciclo automático interrompido: ')+(down?native.lastError||explainError(error):safeMessage(error)));
  }
}
// O Chrome pode limpar alarmes ao reiniciar; recriá-lo no arranque mantém a reconexão automática.
api.runtime.onStartup.addListener(()=>{api.alarms.create('bridge-reconnect',{periodInMinutes:1});bootstrap();});
api.runtime.onInstalled.addListener(()=>{api.alarms.create('bridge-reconnect',{periodInMinutes:1});reinjectAllStudioTabs().finally(()=>bootstrap());});
api.alarms.onAlarm.addListener(alarm=>{if(alarm.name==='bridge-reconnect')bootstrap();});
// A ligação nativa mantém o worker ativo; o alarme continua a assegurar reconexão após suspensão.
let lastReconnectTry=0;
setInterval(()=>{
  if(native.info){
    if(active||starting)keepLease(active).catch(()=>{});
    (active||starting?openRequestedWorkspace():queueCycle()).catch(error=>{
      note({flow:active||starting?'espaço de trabalho':'fila',level:'warning',job_id:active?.job?.id,message:'O ciclo automático falhou e volta a tentar dentro de 5 s.',error});
      return rememberStatus(error);});
    deliverErrors().catch(()=>{});
    return;
  }
  // 0.11.6: ponte desligada: volta a ligar em ≤ 20 s (não espera pelo alarme de 1 min) e entrega os relatórios em fila.
  // 0.11.7: falhas seguidas esperam cada vez mais (20 s, 40 s, 80 s … até 5 min), sem ciclos de arranques da ponte.
  if(native.connecting||Date.now()-lastReconnectTry<reconnectDelay())return;
  lastReconnectTry=Date.now();
  reconnectNative().catch(()=>{});
},5000);
let reconnectFailures=0;
function reconnectDelay(){return Math.min(300000,20000*2**Math.min(reconnectFailures,4));}
async function reconnectNative(){
  try{
    await native.connect();
    if(reconnectFailures)note({flow:'ponte',level:'recovered',message:`Ligação à app restabelecida depois de ${reconnectFailures} tentativa(s) falhada(s).`});
    reconnectFailures=0;
    const {bridge_outbox:queued=[]}=await api.storage.local.get('bridge_outbox');
    await native.flush();
    await rememberStatus(queued.length?`Ligação à app restabelecida; ${queued.length} relatório(s) em fila entregue(s).`:'Ligação à app restabelecida.').catch(()=>{});
  }catch(error){
    if(native.hello&&await maybeSelfUpdate().catch(()=>false))return;
    if(!native.info){reconnectFailures++;
      note({flow:'ponte',message:`Ligação à app indisponível: ${explainError(error)}`,detail:safeMessage(native.lastDisconnect?.message||error)});}
    throw error;
  }
}

/** Retomar na app acorda a tentativa existente antes de procurar qualquer ficheiro novo. */
/** Um só ciclo de fila de cada vez: o intervalo de 5 s reutiliza a promessa do ciclo que ainda decorre. */
let queueRun=null;
function queueCycle(){
  queueRun??=Promise.resolve().then(resumeOrQueue).finally(()=>{queueRun=null;});
  return queueRun;
}
async function resumeOrQueue(){
  await openRequestedWorkspace();
  await navigator.ensurePair();
  // Só com tudo parado: fecha separadores do grupo que não sejam o de envio nem o de verificação.
  if(!active&&!starting&&!routing&&!recovering&&!galleryPresence.running)await navigator.closeExtras().catch(()=>{});
  const local=await api.storage.local.get('bridge_active');
  if(local.bridge_active)await recoverObservation(local.bridge_active);
  await autoQueue();
  await observeChannelSoon();
  await galleryPresence.run();
}

/** Reconhece o canal automaticamente: no máximo uma leitura a cada 30 s. */
let lastChannelObservation=0;
async function observeChannelSoon(force=false){
  if(!native.info||(!force&&Date.now()-lastChannelObservation<30000))return;
  lastChannelObservation=Date.now();
  await observeChannel().catch(()=>{});
}
// Logo que uma página do Studio acaba de carregar, a app fica a saber o canal com sessão iniciada.
api.tabs.onUpdated?.addListener((tabId,change,tab)=>{
  if(change.status==='complete'&&isStudio(tab?.url))setTimeout(()=>observeChannelSoon(true),2000);
});

/** A app entrega um pedido local; só o botão Abrir Studio pode pedir primeiro plano. */
async function openRequestedWorkspace(){
  if(openingWorkspace)return;
  openingWorkspace=true;
  try{
    const {request}=await native.request('workspace_request');
    if(!request)return;
    let target;
    if(active){
      const tab=await studioTab(active.tabId);
      if(request.foreground===true)await navigator.show(tab);
      target={tab_id:tab.id};
    }else{
      try{target=await navigator.ensure(null,{foreground:request.foreground===true});}
      catch(error){
        // Um pedido que falha não pode ficar pendente: senão é repetido a cada 5 s e abre separadores em ciclo.
        await native.request('workspace_opened',{request_id:request.id}).catch(()=>{});
        throw error;
      }
    }
    if(target.tab_id)await native.request('workspace_opened',{request_id:request.id});
  }finally{openingWorkspace=false;}
}

/** Confirma apenas vídeos já abertos e com recibo guardado; não reenvia nem navega sobre uploads em curso. */
let lastPendingRefresh=0;
// Verificação pela página (0.11.7): UI_VERIFY_READINGS leituras de «processamento concluído», com pelo menos
// UI_VERIFY_GAP_MS entre elas e sempre a mesma duração. Qualquer leitura diferente recomeça a contagem.
const UI_VERIFY_READINGS=2, UI_VERIFY_GAP_MS=30000;
const uiReadings=new Map();
// A primeira leitura e o instante da última atualização sobrevivem à suspensão do worker.
const readingKey=job=>JSON.stringify([job.id,job.video_id,job.channel_id,job.privacy,job.attempt,job.control_revision??0,job.observation_epoch??0]);
const UI_READING_TTL=10*60*1000;
let loadedReadings=false;
async function restoreReadings(pending){
  if(!loadedReadings){
    const saved=(await api.storage.local.get('bridge_ui_checks').catch(()=>({})))?.bridge_ui_checks;
    if(saved?.refresh>0&&saved.refresh<=Date.now())lastPendingRefresh=saved.refresh;
    if(Array.isArray(saved?.rows))for(const row of saved.rows.slice(-100)){
      if(row&&typeof row.id==='string'&&Number.isFinite(row.duration)&&row.count===1)uiReadings.set(row.id,row);
    }
    loadedReadings=true;
  }
  const keys=new Map(pending.map(job=>[job.id,readingKey(job)]));
  for(const [id,row] of uiReadings){
    const age=Date.now()-row.at;
    if(row.key!==keys.get(id)||!Number.isFinite(age)||age<0||age>UI_READING_TTL)uiReadings.delete(id);
  }
}
function uiReading(job,duration){
  const now=Date.now(), last=uiReadings.get(job.id),key=readingKey(job);
  if(!last||last.key!==key||last.duration!==duration){
    uiReadings.set(job.id,{id:job.id,key,count:1,at:now,duration});return 1;
  }
  return now-last.at>=UI_VERIFY_GAP_MS?2:1;
}
async function confirmOpenVideos(){
  const {jobs}=await native.request('list_jobs');
  await loadRefusedVerify();
  const pending=jobs.filter(job=>!job.stop_requested&&(job.has_receipt||job.ui_receipt)&&['received','processing','review'].includes(job.state));
  await restoreReadings(pending);
  try{if(pending.length)await checkOpenVideos(pending);}
  finally{
    const rows=[...uiReadings.values()].slice(-100);
    await api.storage.local.set({bridge_ui_checks:{refresh:lastPendingRefresh,rows}}).catch(()=>{});
  }
}
async function checkOpenVideos(pending){
  // Um relatório por lote e por ciclo, mesmo que dois separadores mostrem o mesmo vídeo.
  const verifiedNow=new Set(),pendingNow=new Set();
  // 0.14: sem envio a decorrer, a página Conteúdo não se atualiza sozinha e o último lote ficava
  // "a confirmar processamento" para sempre. A cada 10 min, F5 no separador de verificação que JÁ
  // existe (nunca cria separadores nem toca num separador com carregamento).
  if(!active&&!starting&&!galleryPresence.running&&Date.now()-lastPendingRefresh>600000){
    lastPendingRefresh=Date.now();
    if(await navigator.verificationTab({}).catch(()=>null)){
      // Só o canal com sessão iniciada: lotes antigos de outro canal davam o separador «Ups!» a cada 10 min.
      for(const channel of [...new Set(pending.map(job=>job.channel_id))].filter(id=>!navigator.accountChannel||id===navigator.accountChannel))
        await navigator.refreshVerification(channel,{reason:'confirmar o processamento de um envio terminado'}).catch(()=>{});
      return; // a leitura faz-se no próximo ciclo, com a página já carregada
    }
  }
  for(const tab of await api.tabs.query({url:'https://studio.youtube.com/*'})){
    if(active?.tabId===tab.id)continue;
    let snapshot;try{snapshot=await page(tab.id,'snapshot');}catch{continue;}
    for(const job of pending.filter(item=>item.channel_id===snapshot.channel_id&&(item.video_id===snapshot.video_id||snapshot.candidates?.some(row=>row.video_id===item.video_id)))){
     // 0.11.10: um lote antigo que a app recusa (ex.: «não é dona da tarefa») não pode partir o ciclo inteiro;
     // fica de lado 1 h e os outros lotes continuam.
     if((refusedVerify.get(job.id)?.until||0)>Date.now()||verifiedNow.has(job.id))continue;
     verifyReporting.add(job.id);
     try{
      const state=await page(tab.id,'snapshot',{video_id:job.video_id});
      if(!state.matched||state.ambiguous_video||state.video_id!==job.video_id||state.channel_id!==job.channel_id){
        uiReadings.delete(job.id);continue;
      }
      const duration=durationSeconds(state.duration_text);
      const complete=state.processing_complete && state.privacy===job.privacy && duration!=null
        && Math.abs(duration-job.duration_seconds)<=2;
      let verified=false;
      if(job.has_receipt && complete){
        verifiedNow.add(job.id);
        await native.report(job.id,'processing_verified',{video_id:job.video_id,channel_id:job.channel_id,privacy:job.privacy,
          processing_complete:true,duration_seconds:durationSeconds(state.duration_text)});
        verified=true;
      }else if(job.ui_receipt && complete && uiReading(job,duration)>=UI_VERIFY_READINGS){
        // 0.11.7: sem recibo de rede (debugger desligado após a seleção), contam leituras seguidas da própria página.
        verifiedNow.add(job.id);
        await native.report(job.id,'processing_verified',{video_id:job.video_id,channel_id:job.channel_id,privacy:job.privacy,
          processing_complete:true,duration_seconds:durationSeconds(state.duration_text),proof:'studio_ui',confirmations:UI_VERIFY_READINGS});
        uiReadings.delete(job.id);verified=true;
      }else if(!complete)uiReadings.delete(job.id);
      if(verified){if(refusedVerify.delete(job.id))saveRefusedVerify();continue;}
      if(['processing_queued','processing','processing_delayed','complete'].includes(state.phase)&&job.phase!==state.phase&&!pendingNow.has(job.id)){
        pendingNow.add(job.id);
        await native.report(job.id,'processing_pending',{video_id:job.video_id,channel_id:job.channel_id,phase:state.phase,
          message:state.phase==='processing_delayed'?'O Studio indica processamento mais demorado que o esperado. Sem novo upload.':'Carregamento terminado; confirmação integral ainda pendente.'});
        if(refusedVerify.delete(job.id))saveRefusedVerify();
      }
     }catch(error){
      // Só uma recusa da app põe o lote de lado (1 h → 6 h → 24 h, guardado); snapshot falhado ou ponte em baixo
      // tentam outra vez no ciclo seguinte. Um único aviso por lote, na 1.ª recusa.
      if(!refusedByBridge(error))continue;
      const tries=(refusedVerify.get(job.id)?.tries||0)+1;
      const wait=VERIFY_REFUSAL_MS[Math.min(tries,VERIFY_REFUSAL_MS.length)-1];
      refusedVerify.set(job.id,{until:Date.now()+wait,tries});saveRefusedVerify();
      if(tries===1)note({flow:'observação',level:'warning',job_id:job.id,
        message:`A app recusou a confirmação de um envio antigo (${safeMessage(error).slice(0,200)}); fica de lado (1 h, depois 6 h e 24 h), os outros continuam.`,error});
     }finally{verifyReporting.delete(job.id);}
    }
  }
}
const refusedVerify=new Map(); // job_id → {until,tries}
const VERIFY_REFUSAL_MS=[3600000,6*3600000,24*3600000];
const verifyReporting=new Set(); // lotes cujo relatório de confirmação está a ser enviado agora
// A pausa sobrevive ao reinício do service worker (o MV3 reinicia-o com frequência e a recusa repetia-se).
let refusedVerifyLoaded=false;
async function loadRefusedVerify(){
  if(refusedVerifyLoaded)return;refusedVerifyLoaded=true;
  const saved=(await api.storage.local.get('bridge_refused_verify').catch(()=>({}))).bridge_refused_verify||{};
  // Formato antigo (só o instante) ou {until,tries}; as tentativas ficam mesmo depois de a pausa acabar (para crescer).
  for(const [id,value] of Object.entries(saved)){
    const entry=typeof value==='object'&&value?{until:Number(value.until)||0,tries:Number(value.tries)||1}:{until:Number(value)||0,tries:1};
    if(!refusedVerify.has(id)&&Date.now()-entry.until<7*86400000)refusedVerify.set(id,entry);
  }
}
function saveRefusedVerify(){
  const now=Date.now();
  Promise.resolve(api.storage.local.set({bridge_refused_verify:Object.fromEntries([...refusedVerify].filter(([,entry])=>now-entry.until<7*86400000))})).catch(()=>{});
}

/** Nota de diagnóstico no máximo uma vez por 10 min por lote+motivo (os ciclos automáticos repetem-se). */
const recoverNotes=new Map();
function noteRecoverOnce(jobId,key,message){
  const store=`${jobId}#${key}`,now=Date.now();
  if(now-(recoverNotes.get(store)||0)<600000)return;
  recoverNotes.set(store,now);
  note({flow:'envio',level:'warning',job_id:jobId,message});
}
/** Tentativas de retoma de rascunho (resumeDrafts) por lote: um aviso de observação gerado ANTES
    dessa retoma no mesmo ciclo não pode parecer uma falha do trabalho que a retoma está a fazer. */
const draftResumeAttempts=new Map();
/** Aviso «0 formulários» gerado antes de active/starting: fica pendente até ao fim do ciclo
    (bootstrap logo após resumeDrafts, ou à entrada da próxima observação) e só é entregue se
    nenhuma retoma do mesmo lote tiver começado; nesse caso perde-se sem marcar o throttle. */
let pendingRecoverNote=null;
function queueRecoverNoteOnce(jobId,key,message){
  const store=`${jobId}#${key}`;
  if(Date.now()-(recoverNotes.get(store)||0)<600000||pendingRecoverNote?.store===store)return;
  pendingRecoverNote={store,jobId,message};
}
function flushPendingRecoverNote(){
  if(!pendingRecoverNote)return;
  const pending=pendingRecoverNote;pendingRecoverNote=null;
  if(active?.job?.id===pending.jobId||starting||Date.now()-(draftResumeAttempts.get(pending.jobId)||0)<600000){
    draftResumeAttempts.delete(pending.jobId);return;
  }
  recoverNotes.set(pending.store,Date.now());
  note({flow:'envio',level:'warning',job_id:pending.jobId,message:pending.message});
}

/** Após uma reconexão, retoma apenas a leitura do ID já gravado; não seleciona ficheiros nem clica Guardar. */
async function recoverObservation(previous){
  if(active||starting||recovering)return;
  recovering=true;
  try{
  flushPendingRecoverNote();
  let job;
  try{({job}=await native.request('get_job',{job_id:previous.job_id}));}
  catch(error){
    // 0.11.6: um registo de um lote que já não existe na app não pode bloquear nada (nem a autoatualização).
    if(/não existe/i.test(safeMessage(error)))await settleVanished(previous);
    else note({flow:'observação',level:'warning',job_id:previous.job_id,message:'Não consegui ler o lote para retomar o acompanhamento; tento outra vez.',error});
    return;
  }
  if(active||starting)return;
  if(staleRecord(job)){await settleRecord(previous,`Limpei o registo local antigo do lote ${String(job.id).slice(0,8)}: a app já não o tem em curso.`);return;}
  if(job.stop_requested)return;
  // 0.11.6: uma revisão causada por uma falha real (Studio indicou falha, ID/duração diferentes, edição manual…)
  // nunca é retomada sozinha: espera pelo Retomar lote da app. Só a perda de observação é retomada, no máximo a cada 30 min.
  let requireMatch=false;
  if(previous.state==='review'){
    const decision=await reviewDecision(previous,job);
    if(!decision||active||starting)return;
    requireMatch=decision==='auto';
  }
  // 0.11.6: interrompido entre entregar o caminho ao seletor e a confirmação: nunca volta a escolher o ficheiro.
  if(job.selection_dispatched&&!job.file_selected&&!job.settings_saved&&!job.video_id){await settleDraft(previous,job);return;}
  // Interrompido antes de entregar o ficheiro ao seletor: nada foi escolhido (a app oferece Repetir seleção).
  if(!job.selection_dispatched&&!job.file_selected&&!job.settings_saved&&!job.video_id){
    await settleRecord(previous,'A tentativa anterior parou antes de escolher o ficheiro; nada foi enviado. Usa "Repetir seleção" na app se quiseres tentar outra vez.');
    return;
  }
  if(!job.settings_saved&&job.file_selected&&job.settings_validated&&job.video_id){
    let validatedConfirmed=false;
    for(const tab of await api.tabs.query({url:'https://studio.youtube.com/*'})){
      let state;try{state=await page(tab.id,'snapshot',{video_id:job.video_id});}catch{continue;}
      if(!state.row_matched||state.upload_dialog||state.ambiguous_video||state.video_id!==job.video_id
          ||state.channel_id!==job.channel_id||state.privacy!==job.privacy)continue;
      const claimed=(await native.request('observer_claim',{job_id:job.id,control_revision:job.control_revision??0})).job;
      await native.report(job.id,'settings_saved',{video_id:job.video_id,channel_id:job.channel_id,privacy:job.privacy,
        save_confirmed:true,control_revision:job.control_revision??0,observation_epoch:claimed.observation_epoch,
        message:'Gravação confirmada na linha do mesmo ID e privacidade em Conteúdo. Sem repetir formulário ou envio.'});
      job.settings_saved=true;validatedConfirmed=true;break;
    }
    if(!validatedConfirmed)noteRecoverOnce(job.id,'settings_validated_sem_linha',`As opções já foram validadas para o vídeo ${job.video_id}, mas nenhuma página aberta mostra a sua linha em Conteúdo com a privacidade do lote; aguardo uma leitura atual, sem repetir o formulário.`);
  }
  // Sem linha provada NÃO se espera para sempre: a enumeração abaixo decide nesta mesma invocação.
  // previous.save_requested sozinho não bloqueia: é a intenção gravada em beforeSave ANTES do
  // clique (o clique com candidatos ambíguos lança sem clicar), por isso um formulário provado
  // ainda aberto é a prova de que Guardar não concluiu e a retoma única em finishForm é segura.
  // Sem formulário provado (diálogo fechado = Guardar já despachado), mantém-se a espera abaixo.
  if(!job.settings_saved&&job.file_selected){
    const editUrlId=url=>{try{return new URL(url).pathname.match(/^\/video\/([^/]+)\/edit(?:\/|$)/)?.[1]||null;}catch{return null;}};
    const enumerateForms=async()=>{
      const dialogs=[],provenEdit=[],tabNotes=[],tabs=[],editTabIds=[];
      for(const tab of await api.tabs.query({url:'https://studio.youtube.com/*'})){
        tabs.push(tab);
        const urlId=editUrlId(tab.url);
        if(urlId)editTabIds.push(tab.id);
        let state=null;
        try{state=await page(tab.id,'snapshot');}
        catch(error){
          tabNotes.push(`aba ${tab.id} url_edit=${urlId||'-'} leitura-falhou:${String(error?.message||error).slice(0,60)}`);
          if(urlId&&job.video_id&&urlId===job.video_id)provenEdit.push({tab,state:null,urlId});
          continue;
        }
        tabNotes.push(`aba ${tab.id} url_edit=${state.edit_url_video_id||urlId||'-'} edit_form=${!!state.edit_form} titulo_campo=${state.title_field_present===undefined?'?':!!state.title_field_present} upload_dialog=${!!state.upload_dialog}`);
        if(state.edit_form||state.edit_video_id||state.edit_url_video_id)editTabIds.push(tab.id);
        const formId=state.video_id||state.edit_video_id;
        // Autoridade: a URL /video/<ID>/edit DESTE lote (ID já conhecido) prova o separador mesmo
        // com o formulário ainda a carregar/ilegível — a escolha nunca fica refém da contagem de diálogos.
        if(urlId&&job.video_id&&urlId===job.video_id&&(!state.channel_id||state.channel_id===job.channel_id))provenEdit.push({tab,state,urlId});
        else if(state.edit_video_id&&job.video_id&&state.edit_video_id===job.video_id&&state.channel_id===job.channel_id)provenEdit.push({tab,state,urlId:state.edit_video_id});
        if((!state.upload_dialog&&!state.edit_form)||state.channel_id!==job.channel_id||state.ambiguous_video||!formId)continue;
        if(job.video_id&&job.video_id!==formId)continue;
        let probe={filename_matches:false};try{probe=await page(tab.id,'selection_probe',{job});}catch{}
        if(job.video_id||probe.filename_matches)dialogs.push({tab,state});
      }
      return {dialogs,provenEdit,tabNotes,tabs,editTabIds:[...new Set(editTabIds)]};
    };
    let enumeration=await enumerateForms();
    let dialogs=enumeration.dialogs,provenEdit=enumeration.provenEdit,tabNotes=enumeration.tabNotes;
    const pickChosen=()=>{
      // >1 página provada sem preferência pelo separador anterior = ambíguo: nunca provenEdit[0].
      if(provenEdit.length)return provenEdit.find(item=>item.tab.id===previous.tab_id||item.tab.id===previous.upload_tab_id)||(provenEdit.length===1?provenEdit[0]:null);
      if(dialogs.length===1)return dialogs[0];
      return null;
    };
    let chosen=pickChosen();
    // Corrida de navegação/reinjeção: a enumeração pode apanhar a aba a caminho de /edit (URL
    // congelada na query, leitura velha ou falhada sem resgate por URL). Com o ID já conhecido e
    // uma aba fresca em /video/<ID>/edit, reenumerar UMA vez após uma curta espera — a nova query
    // e o snapshot (com reinjeção em page()) veem a página já cometida; falhando a leitura, a
    // autoridade por URL de enumerateForms prova a aba e os campos são esperados abaixo.
    const settleReenumerate=async()=>{
      if(active||starting||job.stop_requested||!job.video_id)return false;
      await new Promise(resolve=>setTimeout(resolve,300));
      if(active||starting||job.stop_requested)return false;
      let freshTabs=[];try{freshTabs=await api.tabs.query({url:'https://studio.youtube.com/*'});}catch{return false;}
      if(!freshTabs.some(tab=>editUrlId(tab.url)===job.video_id)||active||starting)return false;
      enumeration=await enumerateForms();
      dialogs=enumeration.dialogs;provenEdit=enumeration.provenEdit;tabNotes=enumeration.tabNotes;
      chosen=pickChosen();
      return true;
    };
    if(!chosen&&!dialogs.length&&!provenEdit.length)await settleReenumerate();
    let researchNote='';
    // 0 formulários provados (corrida: a aba navegou para /edit durante a enumeração, leitura velha,
    // inspeção levada a /edit): UMA re-pesquisa limitada em Conteúdo, como em resumeDraft (provar
    // primeiro pela linha + search_content), só no separador de INSPEÇÃO — nunca no de edição, que
    // nunca é navegado para Conteúdo (perderia contexto/saveIntent). Sem prova, reenumerar e desistir
    // com o aviso throttled existente; nunca se seleciona o ficheiro outra vez.
    if(!chosen&&!dialogs.length&&!provenEdit.length&&!job.stop_requested&&!active&&!starting
        &&(DRAFT_VIDEO.test(job.video_id||'')||String(job.title||'').trim())){
      let didResearch=false;
      try{
        const protectedIds=new Set(enumeration.editTabIds);
        await navigator.loadRoles().catch(()=>{});
        const workspaceIds=new Set((await navigator.workspaceTabs().catch(()=>[])).map(tab=>tab.id));
        const inspectorPool=enumeration.tabs.filter(tab=>!protectedIds.has(tab.id)
          &&tab.id!==previous.tab_id&&tab.id!==previous.upload_tab_id&&tab.id!==navigator.created
          &&(!workspaceIds.size||workspaceIds.has(tab.id)));
        const inspectorTab=inspectorPool.find(tab=>String(tab.url||'').includes(`/channel/${job.channel_id}/videos/upload`))
          ||inspectorPool.find(tab=>tab.id===navigator.inspector||tab.id===navigator.safeInspector?.id)
          ||inspectorPool[0]||null;
        if(!inspectorTab){
          // Só a aba de edição (caso de um só separador): não a navego para Conteúdo; com ID conhecido
          // a autoridade por URL + a espera pelos campos (abaixo) tratam dela, e sem campos fica o
          // retrato staged existente. Aqui apenas não pesquiso nela.
          researchNote='sem separador de inspeção livre (só edição)';
        }else{
          if(protectedIds.has(navigator.inspector))navigator.inspector=null;
          if(protectedIds.has(navigator.safeInspector?.id))navigator.safeInspector=null;
          navigator.inspector=inspectorTab.id;
          const marker=batchMarker(job);
          const searchTerm=normTitle(job.title).includes(marker)?marker:job.title;
          let inspected=null;
          // Nunca pesquisar/navegar com uma retoma deste trabalho já em curso (active/starting).
          try{inspected=(active||starting)?null:await navigator.inspectChannel(job.channel_id,{excludeTabId:enumeration.editTabIds[0]??previous.tab_id??null});}catch{inspected=null;}
          const inspectedId=inspected?.tab_id!=null?Number(inspected.tab_id):null;
          if(inspectedId==null||protectedIds.has(inspectedId)||inspectedId===previous.tab_id||inspectedId===navigator.created){
            researchNote='inspeção não pronta em Conteúdo; próximo ciclo';
          }else{
            didResearch=true;
            let lastCandidates=inspected.candidates||[];
            const preMatch=draftRow(lastCandidates,job);
            try{if(!active&&!starting)await page(inspectedId,'search_content',{marker,term:searchTerm});}catch{}
            let match=null;
            try{
              const after=await page(inspectedId,'snapshot',DRAFT_VIDEO.test(job.video_id||'')?{video_id:job.video_id}:{});
              const postCandidates=Array.isArray(after?.candidates)&&after.candidates.length?after.candidates:lastCandidates;
              if(after?.row_matched&&DRAFT_VIDEO.test(job.video_id||'')&&after.video_id===job.video_id
                  &&after.channel_id===job.channel_id&&!after.ambiguous_video)
                match={row:{video_id:after.video_id,title:after.row_title||job.title},source:'chrome_row'};
              else match=draftRow(postCandidates,job)||preMatch;
              lastCandidates=postCandidates;
            }catch{match=draftRow(lastCandidates,job)||preMatch;}
            if(match?.ambiguous){
              researchNote=`pesquisa ambígua em Conteúdo (${match.rows.length} linhas, marcador ${marker})`;
            }else if(match?.row&&DRAFT_VIDEO.test(match.row.video_id||'')){
              const provedId=match.row.video_id;
              // Cerca de paragem relida já com a prova, antes de abrir qualquer coisa (epoch continua
              // no observer_claim existente, mais abaixo).
              let fresh=null;try{fresh=(await native.request('get_job',{job_id:job.id})).job;}catch{fresh=null;}
              if(active||starting||job.stop_requested||!fresh||fresh.stop_requested||fresh.channel_id!==job.channel_id
                  ||(fresh.video_id&&fresh.video_id!==provedId)||(fresh.control_revision??0)!==(job.control_revision??0)){
                researchNote=`provou ${provedId}, mas parou antes de abrir`;
              }else{
                if(!job.video_id){
                  await native.report(job.id,'video_observed',{video_id:provedId,channel_id:job.channel_id,
                    control_revision:fresh.control_revision??0,observation_epoch:fresh.observation_epoch??0});
                  job.video_id=provedId;
                }
                if(navigator.safeInspector?.id===inspectedId)navigator.safeInspector=null;
                if(navigator.inspector===inspectedId)navigator.inspector=null;
                await navigator.saveRoles?.().catch?.(()=>{});
                let opened=null,openError=null;
                try{opened=await page(inspectedId,'open_draft',{video_id:provedId});}
                catch(error){openError=safeMessage(error);}
                if(!opened?.opened&&!opened?.dialog){
                  let onEditUrl=false;
                  try{const tab=await api.tabs.get(inspectedId);onEditUrl=!!tab?.url&&new URL(tab.url).pathname===`/video/${provedId}/edit`;}catch{}
                  if(!onEditUrl&&!active&&!starting&&!job.stop_requested)
                    await api.tabs.update(inspectedId,{url:`https://studio.youtube.com/video/${provedId}/edit`,autoDiscardable:false}).catch(()=>{});
                }
                researchNote=openError?`provou ${provedId} em Conteúdo; abrir no inspector falhou`:`provou ${provedId} em Conteúdo e abriu no inspector`;
              }
            }else{
              researchNote=`sem prova em Conteúdo (marcador ${marker})`;
            }
          }
        }
      }catch(error){researchNote=`re-pesquisa falhou: ${safeMessage(error).slice(0,40)}`;}
      if(didResearch&&!active&&!starting&&!job.stop_requested){
        enumeration=await enumerateForms();
        dialogs=enumeration.dialogs;provenEdit=enumeration.provenEdit;tabNotes=enumeration.tabNotes;
        chosen=pickChosen();
      }
      // A abertura no inspector pode estar a navegar para /edit nesta enumeração imediata:
      // a mesma reenumeração após espera, uma só vez, antes de desistir.
      if(didResearch&&!chosen&&!dialogs.length&&!provenEdit.length&&!active&&!starting)await settleReenumerate();
    }
    if(!chosen){
      // Uma retoma deste trabalho já em curso (active/starting) substitui esta observação:
      // sem re-pesquisa feita acima e sem aviso «0 formulários» por cima dela.
      if(active||starting)return;
      // Guarda do pedido de Guardar anterior: sem formulário provado aberto (e sem linha provada
      // acima), Guardar pode já ter sido despachado — espera-se pela leitura atual, sem reentrar.
      if(previous.save_requested)await rememberStatus('Guardar já foi pedido para este ID. Aguardo a confirmação na linha de Conteúdo; não volto a preencher o formulário.');
      // O aviso fica pendente até ao fim do ciclo: se resumeDrafts retomar este lote logo a
      // seguir no mesmo bootstrap, ele é suprimido em vez de entregue já a seguir à retoma.
      queueRecoverNoteOnce(job.id,'dialogo_unico',`Ao retomar a preparação encontrei ${dialogs.length} formulário(s) e ${provenEdit.length} página(s) de edição provada(s) deste vídeo${job.video_id?` (ID ${job.video_id})`:''} nas páginas abertas, não exatamente um; não escolho nenhum deles.${researchNote?` Re-pesquisa limitada: ${researchNote}.`:''} Páginas: ${tabNotes.join(' | ')||'nenhuma'}. Confirma em Conteúdo/Editar rascunho e usa "Retomar lote" na app; o ficheiro não é selecionado outra vez.`);
      return;
    }
    const formRecognized=state=>!!state&&state.channel_id===job.channel_id&&(state.edit_video_id===job.video_id||state.video_id===job.video_id)&&(state.edit_form||state.upload_dialog)&&(state.title_field_present!==false||state.details_ready===true);
    // Página de edição provada mas ainda a renderizar: ESPERAR pelos campos (limitado, com retrato).
    if(provenEdit.includes(chosen)&&!formRecognized(chosen.state)){
      let lastState=chosen.state,lastError=null;
      try{
        chosen.state=await waitForStage(async()=>{
          let state;
          try{state=await page(chosen.tab.id,'snapshot');lastError=null;}
          catch(error){lastError=safeMessage(error);return false;}
          lastState=state;
          if(state.channel_id&&state.channel_id!==job.channel_id)throw new Error('A página de edição provada abriu noutro canal; nada foi alterado.');
          if(state.edit_video_id&&job.video_id&&state.edit_video_id!==job.video_id)throw new Error('A página de edição provada abriu outro vídeo; nada foi alterado.');
          return formRecognized(state)?state:false;
        },'os campos da página de edição do ID provado',{timeout:60000});
      }catch(error){
        if(/outro canal|outro vídeo/.test(safeMessage(error)))throw error;
        let dump='';try{const debug=await page(chosen.tab.id,'snapshot',{debug_next:true});if(debug?.fields_debug)dump=` Campos: ${String(debug.fields_debug).slice(0,700)}`;}catch{}
        noteRecoverOnce(job.id,'edicao_provada_sem_campos',`A URL provou a página de edição ${job.video_id} (aba ${chosen.tab.id}), mas os campos não ficaram legíveis: ${safeMessage(error)} Última leitura: url=${lastState?.url||'?'} edit_form=${!!lastState?.edit_form} title_field_present=${lastState?.title_field_present===undefined?'?':!!lastState.title_field_present} description_field_present=${lastState?.description_field_present===undefined?'?':!!lastState.description_field_present} edit_url_video_id=${lastState?.edit_url_video_id||'null'} edit_has_details=${lastState?.edit_has_details===undefined?'?':!!lastState.edit_has_details} edit_has_details_dom=${lastState?.edit_has_details_dom===undefined?'?':!!lastState.edit_has_details_dom}. Último erro de leitura: ${lastError||'nenhum'}.${dump} Confirma em Conteúdo/Editar rascunho e usa "Retomar lote" na app; o ficheiro não é selecionado outra vez.`);
        return;
      }
    }
    // Diálogo escolhido: mesma prontidão limitada (≤60s) antes do claim — enumerado não é renderizado.
    // Aos passos sem título visível (Visibilidade) basta Guardar/Seguinte presente como sinal de render.
    const dialogRecognized=state=>!!state&&state.upload_dialog===true&&state.channel_id===job.channel_id&&(state.video_id===job.video_id||state.edit_video_id===job.video_id)&&(state.title_field_present===true||state.details_ready===true||state.save_present===true||state.next_present===true);
    if(!provenEdit.includes(chosen)&&!dialogRecognized(chosen.state)){
      let lastState=chosen.state,lastError=null;
      try{
        chosen.state=await waitForStage(async()=>{
          let state;
          try{state=await page(chosen.tab.id,'snapshot');lastError=null;}
          catch(error){lastError=safeMessage(error);return false;}
          lastState=state;
          if(state.channel_id&&state.channel_id!==job.channel_id)throw new Error('O diálogo provado abriu noutro canal; nada foi alterado.');
          if(state.edit_video_id&&job.video_id&&state.edit_video_id!==job.video_id)throw new Error('O diálogo provado abriu outro vídeo; nada foi alterado.');
          return dialogRecognized(state)?state:false;
        },'os campos do diálogo provado do ID provado',{timeout:60000});
      }catch(error){
        if(/outro canal|outro vídeo/.test(safeMessage(error)))throw error;
        noteRecoverOnce(job.id,'dialogo_provado_sem_campos',`O diálogo provado do vídeo ${job.video_id} (aba ${chosen.tab.id}), mas ainda sem campos/controlo utilizáveis: ${safeMessage(error)} Última leitura: upload_dialog=${!!lastState?.upload_dialog} titulo_campo=${!!lastState?.title_field_present} save_present=${!!lastState?.save_present}. Último erro de leitura: ${lastError||'nenhum'}. Confirma em Conteúdo/Editar rascunho e usa "Retomar lote" na app; o ficheiro não é selecionado outra vez.`);
        return;
      }
    }
    const chosenId=chosen.state?.video_id||chosen.state?.edit_video_id||job.video_id;
    const prepared=(await native.request('observer_claim',{job_id:job.id,control_revision:job.control_revision??0})).job;
    await native.report(job.id,'preparation_resumed',{video_id:chosenId,channel_id:job.channel_id,control_revision:job.control_revision??0,observation_epoch:prepared.observation_epoch});
    active={job,tabId:chosen.tab.id,videoId:chosenId,tracker:{receipt:()=>null,request:()=>{},response:async()=>null},
      received:false,attached:false,networkOptional:true,saving:false,controlRevision:job.control_revision??0,epoch:prepared.observation_epoch,recovery:new ObservationRecovery(),uploadTabId:previous.upload_tab_id??previous.tab_id,lastProgress:-1,lastProgressAt:0,lastHeartbeat:Date.now()};
    const resumed=active;
    await persistActive();
    starting=true;
    try{await finishForm(resumed,true);}
    catch(error){
      // 0.11.6: depois de Guardar, perder a página é perda de observação (igual à Etapa 7 normal), não uma falha.
      if(currentIs(resumed)&&resumed.saving)await observationLost(resumed,error).catch(()=>{});
      else{
        if(currentIs(resumed)&&/No tab with id/i.test(safeMessage(error)))error=new Error(await tabLostMessage(resumed).catch(()=>safeMessage(error)));
        await failCurrent(error,resumed);
      }
    }finally{starting=false;}
    return;
  }
  if(!job.settings_saved||(!job.ui_upload_seen&&!job.file_selected)||!job.video_id)return;
  const matches=[];
  for(const tab of await api.tabs.query({url:'https://studio.youtube.com/*'})){
    let state;try{state=await page(tab.id,'snapshot',{video_id:job.video_id});}catch{continue;}
    if(state.matched&&!state.ambiguous_video&&state.channel_id===job.channel_id)matches.push({tab,state});
  }
  // Retoma automática de uma perda de observação: só se algum separador mostrar mesmo o ID.
  if(requireMatch&&!matches.length)return;
  // Vários separadores do mesmo ID não são vários vídeos: prefere o separador anterior.
  const match=matches.find(item=>item.tab.id===previous.tab_id)||matches.find(item=>item.state.row_matched)||matches[0]||{tab:{id:previous.tab_id}};
  const uiTracker=new UiDeliveryTracker(job);
  uiTracker.previousPercent=job.ui_percent;
  const claimed=(await native.request('observer_claim',{job_id:job.id,control_revision:job.control_revision??0})).job;
  await native.report(job.id,'observation_resumed',{video_id:job.video_id,channel_id:job.channel_id,control_revision:job.control_revision??0,observation_epoch:claimed.observation_epoch,message:'Só a observação do ID existente foi retomada. Não há nova tentativa nem seleção de ficheiro.'});
  active={job,tabId:match.tab.id,videoId:job.video_id,uiTracker,tracker:{receipt:()=>null,final:null},
    received:false,attached:false,networkOptional:true,saving:true,controlRevision:job.control_revision??0,epoch:claimed.observation_epoch,recovery:new ObservationRecovery(),uploadTabId:previous.upload_tab_id??previous.tab_id,lastProgress:-1,lastProgressAt:0,lastHeartbeat:Date.now(),contentRequested:true,
    // 0.11.7 (B18): depois de o worker reiniciar, o prazo de 2 h continua a contar (não recomeça); uma retoma após revisão começa de novo.
    lostSince:previous.state!=='review'&&Number.isFinite(previous.lost_since)?previous.lost_since:null};
  await persistActive();await rememberStatus('A observar novamente o ID anterior, sem repetir o envio ou as definições.');scheduleWatch(1);
  }finally{recovering=false;}
}

/** 0.11.6: o registo local já não serve quando a app deu o lote por terminado, cancelado, recebido ou nunca começado. */
/** 0.11.7: o lote desapareceu da fila da app (base apagada/recriada). Se este Chrome já tinha o vídeo, avisa para não o enviar outra vez. */
async function settleVanished(previous){
  const far=previous.video_id||previous.save_requested||['uploading','received'].includes(previous.state);
  if(far)note({flow:'fila',job_id:previous.job_id,message:`O lote ${String(previous.job_id).slice(0,8)} já não existe na fila da app, mas este Chrome já o tinha no Studio${previous.video_id?` (vídeo ${previous.video_id})`:''}. Confirma em Studio → Conteúdo antes de o enviar outra vez.`});
  await settleRecord(previous,far?`O lote ${String(previous.job_id).slice(0,8)} já não existe na fila da app; o vídeo${previous.video_id?` ${previous.video_id}`:''} pode já estar no Studio. Confirma em Conteúdo antes de o voltar a enviar.`
    :'Limpei o registo local de um lote que já não existe na app.');
}
function staleRecord(job){
  return !job||['verified','cancelled','queued'].includes(job.state)||!!job.has_receipt||!!job.ui_receipt||!job.attempt;
}
async function settleRecord(previous,message){
  const {bridge_active:stored}=await api.storage.local.get('bridge_active');
  if(active||starting||!stored||stored.job_id!==previous.job_id)return;
  await api.storage.local.set({bridge_active:null});
  if(message)await rememberStatus(message).catch(()=>{});
}
async function patchRecord(previous,patch){
  Object.assign(previous,patch);
  const {bridge_active:stored}=await api.storage.local.get('bridge_active');
  if(stored&&stored.job_id===previous.job_id)await api.storage.local.set({bridge_active:{...stored,...patch}});
}
/** Revisão → retomar? 'explicit' (a app voltou a pôr o lote em curso ou o último evento é Retomar lote),
    'auto' (perda de observação, no máximo a cada 30 min) ou null (espera pela app/pessoa). */
async function reviewDecision(previous,job){
  // O estado da app MUDOU de revisão para em curso depois de a revisão ter sido vista (não basta estar "em curso":
  // uma revisão que a app não chegou a gravar não pode reabrir o ciclo).
  const seen=previous.review_seen_state;
  if(seen!==job.state)await patchRecord(previous,{review_seen_state:job.state});
  if(seen&&!LIVE_STATES.includes(seen)&&LIVE_STATES.includes(job.state))return 'explicit';
  if(job.updated_at!==previous.review_seen_updated_at){
    let events=[];
    try{events=(await native.request('events',{job_id:job.id,limit:20})).events||[];}catch{}
    await patchRecord(previous,{review_seen_updated_at:job.updated_at});
    const last=events.find(item=>['app_resumed','app_paused','review_required','recovery_required','observation_lost','stopped'].includes(item.kind));
    if(last?.kind==='app_resumed')return 'explicit';
  }
  if(previous.review_kind==='observation_lost'&&Date.now()-(previous.auto_resumed_at||previous.review_at||0)>=REVIEW_AUTO_RESUME_MS){
    await patchRecord(previous,{auto_resumed_at:Date.now()});
    return 'auto';
  }
  return null;
}
/** Worker parado depois de selection_dispatched e antes de file_selected: revisão com o conselho do rascunho, sem nova seleção. */
async function settleDraft(previous,job){
  const message=`[${stageLabel(6)}] A extensão foi interrompida logo depois de entregar o ficheiro ao Studio, antes de confirmar a escolha; não volto a escolher o ficheiro.${draftAdvice(job)}`;
  try{
    const claimed=(await native.request('observer_claim',{job_id:job.id,control_revision:job.control_revision??0})).job;
    await native.report(job.id,'review_required',{message,reason:'selection_unconfirmed',control_revision:job.control_revision??0,observation_epoch:claimed.observation_epoch});
  }catch(error){note({flow:'envio',step:stageLabel(6),job_id:job.id,message:'Não consegui gravar na app a revisão do ficheiro entregue sem confirmação.',error});}
  note({flow:'envio',step:stageLabel(6),job_id:job.id,message:message.slice(0,300)});
  if(active||starting)return;
  await api.storage.local.set({bridge_active:{...previous,state:'review',review_kind:'draft',review_at:Date.now(),at:new Date().toISOString()}});
  await rememberStatus(message).catch(()=>{});
}

const DRAFT_VIDEO=/^[A-Za-z0-9_-]{11}$/;
/** 0.11.12: marcador de 8 hex no fim do título do lote (ex.: «… - f1ebc6b4»); sem ele usa o início do ID da tarefa. */
function batchMarker(job){
  return ((String(job.title||'').match(/([0-9a-f]{8})\s*$/i)||[])[1]||String(job.id).slice(0,8)).toLowerCase();
}
/** 0.11.12: linha do rascunho em Conteúdo. O ID visto por esta extensão no envio é adotado sozinho; sem ID, só uma
    linha única com o título EXATO do lote (que traz o marcador) é adotada; um vídeo só com o marcador fica para a app perguntar. */
function draftRow(candidates,job){
  const list=candidates||[];
  // Prova pela linha: o ID vem sempre do href da linha (video_id do candidato), nunca do título sozinho.
  const distinctIds=rows=>[...new Set(rows.map(item=>item.video_id).filter(id=>DRAFT_VIDEO.test(id||'')))];
  if(DRAFT_VIDEO.test(job.video_id||'')){
    const rows=list.filter(item=>item.video_id===job.video_id);
    return rows.length?{row:rows[0],source:'chrome'}:null;
  }
  const marker=batchMarker(job),want=normTitle(job.title);
  // Título exato normalizado (NBSP/espaços); um título de candidato truncado a 100 caracteres
  // conta como exato quando é prefixo do título do lote (o marcador pode estar além do corte).
  const exact=list.filter(item=>{
    const title=normTitle(item.title);
    const truncated=title.length>=100&&want.startsWith(title);
    return (title===want||truncated)&&(title.includes(marker)||truncated);
  });
  // Uma só linha, ou várias linhas do MESMO ID (duplicadas na tabela): prova adotável.
  // Mais do que um ID distinto com título exato: ambíguo, nunca se adivinha.
  if(exact.length===1||distinctIds(exact).length===1)return {row:exact[0],source:'title'};
  if(distinctIds(exact).length>1)return {ambiguous:true,rows:exact};
  const marked=list.filter(item=>normTitle(item.title).includes(marker));
  if(marked.length)return {ambiguous:true,rows:marked};
  return null;
}
const draftRuns=new Map(); // job_id → contador draft_resumes já tratado neste worker (uma tentativa por autorização)
/** 0.11.12: «Retomar lote» ou tentativa automática da app depois de um erro na Etapa 7/8 com o ficheiro já entregue:
    abre o MESMO rascunho (Conteúdo → Editar rascunho, ou /video/ID/edit) e acaba Detalhes → … → Visibilidade → Guardar
    com o fluxo normal. Nunca seleciona o ficheiro outra vez. */
async function resumeDrafts(){
  if(active||starting||routing||recovering||galleryPresence.running)return;
  const {jobs}=await native.request('list_jobs');
  const job=(jobs||[]).find(item=>item.state==='review'&&item.draft_resume_authorized&&!item.stop_requested&&!item.settings_saved
    &&(item.file_selected||item.selection_dispatched)&&draftRuns.get(item.id)!==(item.draft_resumes||0));
  if(!job)return;
  draftRuns.set(job.id,job.draft_resumes||0);
  draftResumeAttempts.set(job.id,Date.now());
  starting=true;
  try{await resumeDraft(job);}
  finally{starting=false;}
}
async function resumeDraft(job){
  const label=stageLabel(7,'retomar o rascunho já entregue');
  const which=DRAFT_VIDEO.test(job.video_id||'')?`ID ${job.video_id}`:`«${String(job.title).slice(0,80)}»`;
  note({flow:'envio',level:'recovered',job_id:job.id,step:label,
    message:`Tentativa ${job.draft_resumes||1} de acabar o rascunho ${which}: abrir o mesmo vídeo e completar Detalhes → Visibilidade → Guardar (o ficheiro não é selecionado outra vez).`});
  await rememberStatus(`A acabar o rascunho já entregue (${which}); o ficheiro não é selecionado outra vez.`).catch(()=>{});
  // Falha do claim não queima a autorização: resumeDrafts já marcou a tentativa; repõe para poder repetir.
  let claimed;
  try{claimed=(await native.request('observer_claim',{job_id:job.id,control_revision:job.control_revision??0})).job;}
  catch(error){draftRuns.delete(job.id);throw error;}
  const resumed={job:{...job},tabId:null,videoId:DRAFT_VIDEO.test(job.video_id||'')?job.video_id:null,tracker:{receipt:()=>null,request:()=>{},response:async()=>null},
    received:false,attached:false,networkOptional:true,saving:false,controlRevision:job.control_revision??0,epoch:claimed.observation_epoch,
    recovery:new ObservationRecovery(),lastProgress:-1,lastProgressAt:0,lastHeartbeat:Date.now(),stageNo:7,stageLabel:label};
  active=resumed;
  try{
    // 1) PROVA PRIMEIRO («search-first», confirmado pelo utilizador): no separador de OBSERVAÇÃO — nunca
    // o da edição — vai a Conteúdo e escreve na pesquisa do próprio Studio o marcador QUE ESTEJA no
    // título (o sufixo de 8 hex; sem ele no título, o título inteiro — job.id[:8] pode só existir na
    // descrição). Prova-se o ID pela linha (href + título normalizado), avaliada antes de filtrar e
    // guardada como reserva. Sem campo, ou sem filtragem visível, lêem-se as linhas diretamente.
    // Zero resultados depois de pesquisar, atualizar (F5) e pesquisar outra vez = erro próprio, sem enviar.
    const marker=batchMarker(job);
    const searchTerm=normTitle(job.title).includes(marker)?marker:job.title;
    let researchDump=`marcador ${marker}`;
    const research=async(timeout)=>{
      let refreshed=false,searched=false,searchInfo='a pesquisa ainda não correu',lastCandidates=[],lastTab=null,readyPolls=0,preSearchSig=null,sameSigPolls=0,preMatch=null,directChecked=false;
      const sig=rows=>rows.map(row=>row.video_id).filter(Boolean).join(',');
      const look=async()=>{
        const inspected=await navigator.inspectChannel(job.channel_id,{excludeTabId:null});
        if(!inspected){readyPolls=0;return false;}
        lastTab=inspected.tab_id;lastCandidates=inspected.candidates||[];
        if(!searched&&lastTab!=null){
          searched=true;preSearchSig=sig(lastCandidates);
          preMatch=draftRow(lastCandidates,job); // prova das linhas ANTES de filtrar, guardada como reserva
          try{
            const foundSearch=await page(lastTab,'search_content',{marker,term:searchTerm});
            const fields=(foundSearch?.debug||[]).join(' | ');
            searchInfo=foundSearch?.searched
              ?`campo de pesquisa usado (termo ${JSON.stringify(String(foundSearch.term||searchTerm).slice(0,60))}; ${foundSearch.used||'candidato único'}; ${foundSearch.inputs??'?'} campo(s) visível(is): ${fields||'?'})`
              :`sem campo de pesquisa único nos campos visíveis (${foundSearch?.inputs??0}: ${fields||'nenhum'}); leitura direta das linhas`;
            if(foundSearch?.searched)return false; // as sondagens seguintes leem as linhas já filtradas
          }catch(error){searchInfo=`o campo de pesquisa não respondeu (${safeMessage(error)}); leitura direta das linhas`;}
        }
        const match=draftRow(lastCandidates,job)||preMatch;
        if(match)return {...match,tab_id:lastTab};
        // A filtragem perdeu a linha e o ID é conhecido: procura direta dessa linha pelo ID no DOM.
        if(searched&&!directChecked&&DRAFT_VIDEO.test(job.video_id||'')){
          directChecked=true;
          try{const target=await page(lastTab,'snapshot',{video_id:job.video_id});
            if(target?.row_matched)return {row:{video_id:target.video_id||job.video_id,title:target.row_title||job.title},source:'chrome_row',tab_id:lastTab};}
          catch{}
        }
        if(searched&&preSearchSig!=null&&sig(lastCandidates)===preSearchSig&&++sameSigPolls===5)
          searchInfo+='; a filtragem não mudou as linhas visíveis — prova pela leitura direta';
        if(!refreshed){
          refreshed=true;searched=false;searchInfo+='; Conteúdo atualizado (F5) e pesquisa outra vez';
          await navigator.refreshVerification(job.channel_id,{reason:'procurar o rascunho do lote',skipAccount:true});
          return false;
        }
        // Linhas prontas, já pesquisado e atualizado, e nada: 0 resultados conclusivo após sondagens
        // seguidas (a lista a meio de carregar não conta: volta atrás quando a inspeção falha).
        if(++readyPolls>=15)return {notFound:true,tab_id:lastTab};
        return false;
      };
      try{
        const match=await waitForStage(look,'a procura do marcador em Conteúdo',{timeout});
        if(match?.notFound)return {found:null,ambiguous:false,rows:[],tab_id:lastTab,searchInfo,candidates:lastCandidates};
        return {found:match&&!match.ambiguous?match:null,ambiguous:!!match?.ambiguous,rows:match?.rows||[],tab_id:lastTab,searchInfo,candidates:lastCandidates};
      }catch{
        return {found:null,ambiguous:false,rows:[],tab_id:lastTab,searchInfo:`${searchInfo}; tempo esgotado`,candidates:lastCandidates,timeout:true};
      }
    };
    const proof=await research(120000);
    researchDump=`marcador ${marker}; ${proof.searchInfo}; últimos candidatos: ${proof.candidates.slice(0,3).map(row=>`«${String(row.title||'').slice(0,60)}» ${row.video_id||'?'}`).join(', ')||'nenhum'}`;
    if(proof.ambiguous)
      throw new Error(`A pesquisa em Conteúdo encontrou ${proof.rows.length} linha(s) com o marcador ${marker} (${proof.rows.slice(0,3).map(row=>`«${String(row.title).slice(0,60)}» ${row.video_id}`).join(', ')}), mas nenhuma prova única do ID deste lote: confirma na app qual é. Nada foi enviado outra vez. ${researchDump}.`);
    if(!proof.found?.row)
      throw new Error(`Não encontrei em Conteúdo o rascunho deste lote (título «${String(job.title).slice(0,80)}», marcador ${marker}), mesmo depois de pesquisar e atualizar a lista: se o título não está lá, o envio não chegou. Nada foi enviado outra vez. ${researchDump}.`);
    const found=proof.found;
    if(!resumed.videoId){
      // Linha única com título exato + marcador (ID do href da linha): é o rascunho deste envio.
      resumed.videoId=found.row.video_id;
      await reportCurrent(resumed,'video_observed',{video_id:resumed.videoId,channel_id:job.channel_id});
      resumed.job.video_id=resumed.videoId;
    }
    note({flow:'envio',level:'recovered',job_id:job.id,step:label,
      message:`Pesquisa em Conteúdo confirmou o vídeo ${resumed.videoId} (marcador ${marker}, fonte ${found.source||'search'}): ${proof.searchInfo}.`});
    // 2) Progresso real lido da linha («A carregar N%»), para a app mostrar o passo Enviar.
    // A fase é reportada mesmo sem percentagem legível (a ponte conserva a percentagem anterior).
    if(found?.row&&found.row.phase&&(found.row.phase==='uploading'||/^processing/.test(found.row.phase))){
      await reportCurrent(resumed,'upload_progress',{video_id:resumed.videoId,channel_id:job.channel_id,phase:found.row.phase,
        ...(found.row.percent!=null?{percent:found.row.percent}:{}),
        ...(found.row.eta_seconds!=null?{eta_seconds:found.row.eta_seconds}:{})});
    }
    // 3) Abre o mesmo rascunho a partir da linha provada: «Editar rascunho» na linha; sem botão, a página
    // do vídeo — UMA navegação. Já na página /video/ID/edit certa, fica-se: navegar outra vez para o
    // mesmo endereço recarregaria a página (e perderia o estado volátil do adaptador).
    const tabId=found.tab_id??proof.tab_id??(await navigator.verificationTab())?.id;
    if(tabId==null)throw new Error('Não há um separador do Studio livre para abrir o rascunho.');
    resumed.tabId=Number(tabId);resumed.uploadTabId=resumed.tabId;
    if(navigator.safeInspector?.id===resumed.tabId){navigator.safeInspector=null;}
    if(navigator.inspector===resumed.tabId)navigator.inspector=null;
    await navigator.saveRoles?.().catch?.(()=>{});
    const editUrl=`https://studio.youtube.com/video/${resumed.videoId}/edit`;
    const openResults=[];
    const tryOpenDraft=async()=>{
      let result=null,error=null;
      try{result=await page(resumed.tabId,'open_draft',{video_id:resumed.videoId});}
      catch(openError){error=safeMessage(openError);}
      openResults.push(error?`erro:${error}`:JSON.stringify(result));
      return result;
    };
    const ensureDraftOpen=async()=>{
      // Prontidão = formulário reconhecido COM o campo de título legível (não só o booleano):
      // page() de um adaptador antigo sem o campo conta como aceitável (title_field_present undefined).
      const editReady=state=>!!state?.edit_form&&state.edit_video_id===resumed.videoId&&(state.title_field_present!==false||state.details_ready===true);
      let current=null;try{current=await page(resumed.tabId,'snapshot');}catch{}
      if(editReady(current))return current;
      if(current?.upload_dialog&&current.video_id===resumed.videoId)return current;
      if(current?.channel_id&&current.channel_id!==job.channel_id)throw new Error('O rascunho abriu noutro canal; nada foi alterado.');
      if(current?.edit_video_id&&current.edit_video_id!==resumed.videoId)throw new Error('Abriu o rascunho de outro vídeo; nada foi alterado.');
      if(current?.upload_dialog&&current.video_id&&current.video_id!==resumed.videoId)throw new Error('Abriu o rascunho de outro vídeo; nada foi alterado.');
      const opened=await tryOpenDraft();
      // Já no endereço /video/ID/edit (mesmo com o formulário ainda ilegível): nunca renavegar para ele.
      let onEditUrl=false;
      try{const tab=await api.tabs.get(resumed.tabId);onEditUrl=!!tab?.url&&new URL(tab.url).pathname===`/video/${resumed.videoId}/edit`;}catch{}
      if(!opened?.opened&&!opened?.dialog&&!onEditUrl)await api.tabs.update(resumed.tabId,{url:editUrl,autoDiscardable:false}).catch(()=>{});
      // 0.11.14: «Editar rascunho» clicado não é abertura confirmada: só contam leituras do mesmo ID.
      // Uma segunda tentativa de clique ao fim de ~25 sondagens; NUNCA segunda navegação para /edit.
      // Nunca escolhe ficheiros: open_draft só abre o rascunho já entregue.
      let polls=0,retriedOpen=false,lastState=current,lastSnapshotError=null;
      try{
        await waitForStage(async()=>{
          let state;
          try{state=await page(resumed.tabId,'snapshot');lastSnapshotError=null;}
          catch(error){lastSnapshotError=safeMessage(error);return false;}
          polls++;lastState=state;
          if(state.channel_id&&state.channel_id!==job.channel_id)throw new Error('O rascunho abriu noutro canal; nada foi alterado.');
          if(state.edit_form&&state.edit_video_id&&state.edit_video_id!==resumed.videoId)throw new Error('Abriu o rascunho de outro vídeo; nada foi alterado.');
          if(state.upload_dialog&&state.video_id&&state.video_id!==resumed.videoId)throw new Error('Abriu o rascunho de outro vídeo; nada foi alterado.');
          if(editReady(state))return state;
          if(state.upload_dialog&&state.video_id===resumed.videoId)return state;
          if(!retriedOpen&&polls>=25){retriedOpen=true;await tryOpenDraft();}
          return false;
        },'o diálogo/formulário do rascunho do mesmo ID',{timeout:120000});
      }catch(error){
        if(/outro canal|outro vídeo/.test(safeMessage(error)))throw error;
        const seen=lastState?`url=${lastState.url||'?'} upload_dialog=${!!lastState.upload_dialog} edit_form=${!!lastState.edit_form} edit_url_video_id=${lastState.edit_url_video_id||'null'} edit_has_details=${lastState.edit_has_details===undefined?'?':!!lastState.edit_has_details} edit_has_details_dom=${lastState.edit_has_details_dom===undefined?'?':!!lastState.edit_has_details_dom} title_field_present=${lastState.title_field_present===undefined?'?':!!lastState.title_field_present} description_field_present=${lastState.description_field_present===undefined?'?':!!lastState.description_field_present} single_page_edit=${lastState.single_page_edit===undefined?'?':!!lastState.single_page_edit} form_ready=${!!lastState.form_ready} video_id=${lastState.video_id||'null'} edit_video_id=${lastState.edit_video_id||'null'} channel_id=${lastState.channel_id||'null'} title_len=${String(lastState.title||'').length} description_len=${String(lastState.description||'').length} privacy=${lastState.privacy||'null'} save_present=${lastState.save_present===undefined?'?':!!lastState.save_present} save_enabled=${!!lastState.save_enabled}`:'sem leitura válida';
        let fieldsDump='';try{const debug=await page(resumed.tabId,'snapshot',{debug_next:true});if(debug?.fields_debug)fieldsDump=` Campos: ${String(debug.fields_debug).slice(0,700)}`;}catch{}
        throw new Error(`${safeMessage(error)} Última leitura: ${seen}. Último erro de leitura: ${lastSnapshotError||'nenhum'}. Resultados de open_draft: ${openResults.join(' | ')||'nenhum'}.${fieldsDump}`);
      }
      return lastState;
    };
    // 4) Acabar o formulário. Em qualquer erro ANTES de Guardar, a verdade restabelece-se pesquisando
    // outra vez em Conteúdo: só com o MESMO ID confirmado se tenta acabar mais uma vez (uma só vez).
    // Exclusões: já a guardar (perda de observação, não falha), outro canal/vídeo, opções manuais.
    // preparation_resumed sai uma vez, só depois da prova + abertura; nunca se escolhe o ficheiro.
    let preparationReported=false,failure=null;
    for(let attempt=0;attempt<2&&!failure;attempt++){
      try{
        await ensureDraftOpen();
        await api.tabs.update(resumed.tabId,{autoDiscardable:false}).catch(()=>{});
        if(!preparationReported){
          // Só campos que a ponte aceita (whitelist): a prova da pesquisa fica no registo local acima.
          await reportCurrent(resumed,'preparation_resumed',{video_id:resumed.videoId,channel_id:job.channel_id});
          preparationReported=true;
        }
        resumed.job.file_selected=true;
        await persistActive();
        await finishForm(resumed,true);
        break; // sucesso: sair já — sem isto o ciclo repetia o formulário uma segunda vez
      }catch(error){
        failure=error;
        if(attempt===1||!currentIs(resumed)||resumed.saving)break;
        if(/outro canal|outro vídeo|automação foi parada|foi parada na app|stop_requested/.test(safeMessage(error)))break;
        let manual=false;try{manual=!!(await page(resumed.tabId,'snapshot'))?.manual_options_changed;}catch{}
        if(manual)break;
        let recheck=null;
        try{recheck=await research(60000);}catch{recheck=null;}
        researchDump=recheck
          ?`marcador ${marker}; ${recheck.searchInfo}; ${recheck.ambiguous?`ambígua (${recheck.rows.length} linhas)`:`linhas: ${recheck.candidates.slice(0,3).map(row=>`«${String(row.title||'').slice(0,60)}» ${row.video_id||'?'}`).join(', ')||'nenhum'}`}`
          :'pesquisa de verificação falhou';
        if(!recheck?.found?.row)break;
        const foundId=recheck.found.row.video_id;
        if(foundId&&foundId!==resumed.videoId){researchDump+=`; a pesquisa encontrou outro ID (${foundId}), não se troca de vídeo`;break;}
        note({flow:'envio',level:'recovered',job_id:job.id,step:label,
          message:`O formulário falhou (${safeMessage(error).slice(0,160)}); a pesquisa em Conteúdo voltou a confirmar o mesmo ID ${resumed.videoId}. Vou tentar acabar outra vez uma vez, sem enviar o ficheiro outra vez.`});
        failure=null; // a segunda tentativa relê tudo da página atual (ou abre uma vez, se já não estiver lá)
      }
    }
    if(failure)throw new Error(`${safeMessage(failure)} Verificação em Conteúdo: ${researchDump}.`);
    note({flow:'envio',level:'recovered',job_id:job.id,step:label,message:`Rascunho ${resumed.videoId} acabado: Detalhes, visibilidade e Guardar feitos sem enviar o ficheiro outra vez.`});
  }catch(error){
    if(currentIs(resumed)&&resumed.saving){await observationLost(resumed,error).catch(()=>{});return;}
    if(currentIs(resumed))await failCurrent(error,resumed);
    else if(active===null)await rememberStatus(safeMessage(error)).catch(()=>{});
  }
}

/** Só tarefas novas expressamente autorizadas na app podem começar automaticamente num Studio do canal correto. */
let claimBlockedUntil=0;
async function autoQueue() {
  if (active || starting || routing || recovering || galleryPresence.running) return;
  if (Date.now()<claimBlockedUntil) return;
  routing=true;
  try{
    // 0.11.3: com a app a trazer uma extensão mais nova, não começa envios com o código antigo
    // (às 18:52 e 19:20 do relatório, os envios correram ainda com a versão anterior).
    const expected=native.info?.extension_expected,own=api.runtime?.getManifest?.()?.version;
    if(expected&&own&&compareVersions(expected,own)>0){
      if(await maybeSelfUpdate())return;
      await rememberStatus(`Envio em espera: esta extensão é a ${own} e a app traz a ${expected}. Recarrega a extensão em chrome://extensions.`).catch(()=>{});
      return;
    }
    const {jobs}=await native.request('list_jobs');
    // 0.11.5: nunca começa um lote cujo ficheiro (nome + tamanho) já tem um envio registado noutro lote.
    // 0.11.7 (B16): a mesma identidade que a ponte usa, até onde a lista a mostra: nome + tamanho + mtime (a lista não traz o caminho).
    // A ponte volta a confirmar com o caminho completo no claim, por isso aqui só se evita um pedido inútil.
    const registered=other=>other.attempt>0||!!other.video_id;
    const sameFile=(a,b)=>a.filename===b.filename&&a.file_size===b.file_size&&(a.mtime_ns==null||b.mtime_ns==null||a.mtime_ns===b.mtime_ns);
    const twinOf=item=>jobs.find(other=>other.id!==item.id&&sameFile(item,other)&&registered(other));
    const eligible=item=>item.state==='queued' && (!item.attempt||item.selection_retry_authorized) && item.auto_start && !item.stop_requested
      && !((startBackoff.get(item.id)||0)>Date.now());
    for(const item of jobs.filter(eligible)){
      const twin=twinOf(item);
      if(twin)note({flow:'fila',level:'warning',job_id:item.id,message:`Lote ${item.id.slice(0,8)} em espera: o mesmo ficheiro (${String(item.filename).slice(0,80)}) já tem um envio registado no lote ${twin.id.slice(0,8)}. Não é enviado outra vez; revê na app.`});
    }
    // Entradas antigas: pausas de arranque já vencidas e leituras de lotes que já não aguardam confirmação.
    const now=Date.now(),open=new Set(jobs.filter(item=>['received','processing','review'].includes(item.state)).map(item=>item.id));
    for(const [id,until] of startBackoff)if(until<=now)startBackoff.delete(id);
    for(const id of uiReadings.keys())if(!open.has(id))uiReadings.delete(id);
    const job=jobs.find(item=>eligible(item)&&!twinOf(item));
    if (!job) return;
    const target=await navigator.ensure(job.channel_id);
    if(target.waiting){
      // Mostra na app o canal da conta com sessão iniciada, para o lote poder ser refeito para ele.
      if(target.observed)await native.request('browser_observed',target.observed).catch(()=>{});
      // 0.11.7 (B3): canal diferente chega à app como erro do lote (o lote nunca muda de canal sozinho).
      if(target.other_channel)note({flow:'envio',step:stageLabel(1),job_id:job.id,message:`Canal diferente: ${target.reason}`.slice(0,300)});
      await rememberStatus(target.reason);return;
    }
    await native.request('browser_observed',{channel_id:target.snapshot.channel_id,channel_name:target.snapshot.channel_name});
    // O grupo permanece visível na barra, mas o envio não troca o separador que a pessoa usa.
    await startJob(job.id,target.tab_id);
  }finally{routing=false;}
}

/** Partilha só o canal visível com a app, para preencher o destino sem pedir IDs à pessoa.
    0.11.5: a conta da sessão (accountChannel) só vem dos separadores do grupo da app, e só se todos concordarem. */
async function observeChannel(){
  const group=new Set((await navigator.workspaceTabs().catch(()=>[])).map(tab=>tab.id));
  const accounts=new Set();let observed=null;
  for(const tab of await api.tabs.query({url:'https://studio.youtube.com/*'})){
    // Fix: um separador em quarentena não é lido outra vez enquanto o endereço for o mesmo.
    if(tabUnusable(tab.id,tab))continue;
    let state;try{state=await page(tab.id,'snapshot');}catch{continue;}
    // 0.11.4: uma página "Ups, não tem autorização" tem outro canal no endereço; só conta o canal do menu do Studio.
    if(state.no_permission)continue;
    if(group.has(tab.id)&&state.account_channel_id&&!state.ambiguous_channel)accounts.add(state.account_channel_id);
    const channel=state.account_channel_id||state.channel_id;
    if(channel&&!state.ambiguous_channel&&!observed)observed={channel_id:channel,channel_name:state.channel_name};
  }
  if(accounts.size===1)navigator.accountChannel=[...accounts][0];
  else if(accounts.size>1)navigator.accountChannel=null;
  if(observed)await native.request('browser_observed',observed);
}
