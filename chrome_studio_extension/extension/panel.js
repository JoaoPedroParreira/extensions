/* Painel da extensão (popup/dashboard): mostra a fila local, o histórico de eventos e as ações do utilizador. */
import {labels,VIDEO} from './core.js';
const $=id=>document.getElementById(id);
let state=null,channel=null,busy=false;
const privacyLabels={unlisted:'Não listado',private:'Privado',public:'Público'};
const eventLabels={queued:'Adicionado à fila',claimed:'Canal confirmado',attempt_started:'Tentativa iniciada',settings_applied:'Opções aplicadas',upload_progress:'Progresso do envio',video_observed:'Vídeo identificado',upload_received:'Entrega confirmada',processing_pending:'Processamento pendente',processing_verified:'Processamento confirmado',review_required:'Revisão necessária',recovery_required:'Recuperação necessária',duplicate_prevented:'Duplicado evitado',stopped:'Parado',ui_notice:'Informação'};
Object.assign(eventLabels,{settings_saved:'Opções guardadas pelo Studio',ui_delivery_confirmed:'Envio terminado no Studio · processamento pendente',observation_resumed:'Observação retomada · sem reenvio'});
Object.assign(eventLabels,{observation_state:'Estado do acompanhamento',observer_claimed:'Nova observação do mesmo envio',observation_lost:'Acompanhamento interrompido',app_paused:'Controlo parado na app',app_resumed:'Controlo retomado na app'});
const confirmations = new Set(['file_selected', 'settings_saved', 'video_observed', 'upload_received', 'ui_delivery_confirmed', 'processing_verified']);

function nextAction(job) {
  if (job.stop_requested) return 'Confirma o estado do envio no Studio antes de retomar o controlo na app.';
  if (job.state === 'review') {
    if (job.recovery_action === 'fix_environment') return 'Consulta a causa na app e corrige-a antes de retomar o lote.';
    if (VIDEO.test(job.video_id || '')) return 'Confirma este vídeo no Studio e revê o lote na app antes de iniciar outro envio.';
    return 'Revê o lote na app e confirma o que ficou no Studio antes de repetir qualquer ação.';
  }
  if (job.state === 'verified') return '';
  if (job.ui_receipt || job.has_receipt) return 'Aguarda a confirmação do processamento no Studio.';
  if (job.attempt && ['preparing', 'uploading'].includes(job.state)) {
    return ['recovering', 'stale', 'syncing'].includes(job.observation_state)
      ? 'Mantém aberto o separador do envio para a extensão retomar o acompanhamento.'
      : 'Mantém aberto o separador do envio até chegar a confirmação.';
  }
  return '';
}

function lastConfirmation(job) {
  const known = state.events.filter(event => event.job_id === job.id && confirmations.has(event.kind));
  const latest = known.reduce((current, event) => !current || event.at > current.at ? event : current, null);
  if (latest) return `Última confirmação · ${eventLabels[latest.kind] || 'Ficheiro selecionado'} · ${new Date(latest.at).toLocaleString()}`;
  if (job.state === 'verified') return 'Última confirmação · Processamento confirmado';
  if (job.ui_receipt || job.has_receipt) return 'Última confirmação · Entrega confirmada';
  if (job.last_observed_at) return `Última leitura do Studio · ${new Date(job.last_observed_at * 1000).toLocaleString()}`;
  return '';
}

/** Cria elementos só com textContent; nomes de ficheiros nunca são interpretados como HTML. */
function element(tag,text,className=''){const node=document.createElement(tag);node.textContent=text;node.className=className;return node;}

/** Encaminha apenas comandos conhecidos para o worker e mostra erros legíveis. */
async function request(type,args={}){const reply=await chrome.runtime.sendMessage({type,...args});if(!reply?.ok)throw new Error(reply?.error||'O worker não respondeu.');return reply.result;}

/** Impede cliques concorrentes e conserva as mensagens de falha no painel. */
async function perform(action){if(busy)return;busy=true;$('error').textContent='';try{await action();await refresh();}catch(error){$('error').textContent=error.message;}finally{busy=false;renderJobs();}}

/** Apresenta a tarefa com o canal, privacidade e autorização de publicação usados no envio. */
function renderJobs(){
  $('jobs').replaceChildren();if(!state)return;
  if (!state.connected || state.queueAvailable === false) {
    $('count').textContent = '—';
    const active = state.active;
    $('jobs').append(element('p', state.connected
      ? 'A fila local está temporariamente indisponível. Atualiza o painel para consultar o estado.'
      : 'A ponte local está desligada. Abre a app e usa Ligar para consultar a fila.', 'empty'));
    if (active?.job_id) {
      $('jobs').append(element('p', `Último lote registado · ${active.job_id}`, 'muted'));
      $('jobs').append(element('p', active.state === 'received'
        ? 'Último registo local: entrega registada. Confirma o processamento no Studio.'
        : 'Confirma o estado do lote no Studio antes de iniciar outro envio.', 'muted'));
    }
    return;
  }
  $('count').textContent=String(state.jobs.length);
  if(!state.jobs.length){$('jobs').append(element('p','Sem tarefas. Escolhe Chrome / Studio no Automático da app para preparar um lote.','empty'));return;}
  for(const job of state.jobs){
    const card=element('article','','job');const row=element('div','','row');row.append(element('h3',job.title),element('b',labels[job.state]||job.state,'pill'));card.append(row);
    card.append(element('p',`${(job.file_size/1024**3).toFixed(2)} GB · ${(job.duration_seconds/3600).toFixed(2)} h · ${privacyLabels[job.privacy]||job.privacy}`),element('p',`Canal: ${job.channel_id} · lote ${job.id}`,'muted'));
    // O tempo do Studio refere-se apenas ao envio; 100% não é uma previsão do processamento.
    if(job.ui_receipt||job.has_receipt)card.append(element('p','Carregamento terminado · confirmação de processamento independente.','muted'));
    else if(['recovering','stale','syncing'].includes(job.observation_state)&&job.attempt){
      const at=job.last_observed_at?new Date(job.last_observed_at*1000).toLocaleTimeString():null;
      card.append(element('p',`Estado atual por confirmar · acompanhamento a recuperar${at?` · última leitura: ${job.percent??0}% às ${at}`:''}.`,'muted'));
    }else if(job.percent!=null){
      const remaining=job.eta_seconds!=null&&job.percent<100?` · ~${Math.ceil(job.eta_seconds/60)} min restantes no envio (Studio)`:'';
      card.append(element('p',job.percent>=100?'A finalizar o carregamento (100%)…':`A carregar ${job.percent.toFixed(1)}%${remaining}`,'muted'));
    }
    if(job.stop_requested)card.append(element('p','Controlo parado na app. Um carregamento já iniciado pode continuar no Chrome.','muted'));
    const confirmation = lastConfirmation(job);
    if (confirmation) card.append(element('p', confirmation, 'muted'));
    const action = nextAction(job);
    if (action) card.append(element('p', action));
    card.append(element('p',job.auto_start?'Autorizado na app: começa apenas num Studio do canal correto.':job.allow_publish?'Guardar/Publicar autorizado nesta tarefa.':'Guardar/Publicar exige revisão manual no Studio.','muted'));
    const actions=element('div','','row');const start=element('button','Iniciar envio deste lote','primary');
    start.disabled=busy||!state.connected||job.state!=='queued'||!!job.attempt||job.stop_requested||channel?.channel_id!==job.channel_id;
    start.addEventListener('click',()=>perform(()=>request('start',{job_id:job.id,tab_id:Number($('tabs').value)})));actions.append(start);
    const report=element('button','Exportar relatório');report.addEventListener('click',()=>perform(async()=>{const result=await request('export_report',{job_id:job.id});$('notice').textContent='Relatório: '+result.path;}));actions.append(report);
    if(job.has_receipt && job.state!=='verified'){const verify=element('button','Verificar página aberta');verify.addEventListener('click',()=>perform(()=>request('verify_existing',{job_id:job.id,tab_id:Number($('tabs').value)})));actions.append(verify);}
    if(VIDEO.test(job.video_id||'')){const link=element('a','Ver vídeo no Studio');link.href=`https://studio.youtube.com/video/${job.video_id}/edit`;link.target='_blank';link.rel='noopener';actions.append(link);}card.append(actions);$('jobs').append(card);
  }
}

/** Consulta a ponte sem iniciar uploads nem analisar separadores de outros serviços. */
async function refresh(){
  state=await request('status');$('connection').textContent=state.connected?'Ligada':'Desligada';$('connection').className='pill '+(state.connected?'good':'warning');
  $('folder').textContent=state.info?.data_dir?`Dados locais: ${state.info.data_dir}`:'Prepara a ponte local na app e instala esta pasta no Chrome.';
  if(state.error)$('error').textContent=state.error;
  if(state.status?.message)$('notice').textContent=state.status.message;
  const previous=$('tabs').value;$('tabs').replaceChildren();for(const tab of state.tabs){const option=element('option',tab.title);option.value=String(tab.id);$('tabs').append(option);}if(state.tabs.some(tab=>String(tab.id)===previous))$('tabs').value=previous;
  if($('tabs').value){
    try{channel=await request('inspect',{tab_id:Number($('tabs').value)});
      $('channel').textContent=channel.channel_id?`Canal reconhecido automaticamente: ${channel.channel_name||''} · ${channel.channel_id}`:'A aguardar a identificação do canal no Studio.';
    }catch{channel=null;$('channel').textContent='A aguardar o Studio. A automação abre-o quando existir um lote autorizado.';}
  }else{$('channel').textContent='O Studio será aberto automaticamente para os lotes autorizados pela app.';}
  renderHistory().catch(()=>{});
  // 0.11.7: erros e recuperações automáticas da extensão (com hora, fluxo/etapa e contagem).
  if($('ext-errors')){
    const levels={error:'Erro',warning:'Aviso',recovered:'Recuperado'};
    $('ext-errors').replaceChildren();
    const list=Array.isArray(state.errors)?state.errors:[];
    if(!list.length)$('ext-errors').append(element('li','Sem erros registados.','muted'));
    for(const item of list)$('ext-errors').append(element('li',`${new Date(item.last_at||item.at).toLocaleString()} · ${levels[item.level]||'Erro'} · ${item.flow}${item.step?' · '+item.step:''} · ${item.message}${item.count>1?` (×${item.count})`:''}`));
  }
  $('events').replaceChildren();for(const event of state.events)$('events').append(element('li',`${event.at} · ${eventLabels[event.kind]||event.kind} · ${event.data?.message||event.job_id||''}`));renderJobs();
}

/** Volta a observar automaticamente o separador escolhido, sem reutilizar a identidade anterior. */
$('tabs').addEventListener('change',()=>{channel=null;$('channel').textContent='A reconhecer o canal deste separador…';renderJobs();refresh().catch(error=>{$('error').textContent=error.message;});});
$('inspect').addEventListener('click',()=>perform(async()=>{channel=await request('inspect',{tab_id:Number($('tabs').value)});$('channel').textContent=channel.channel_id?`Canal observado: ${channel.channel_name||''} · ${channel.channel_id}`:'Não foi possível identificar um canal único nesta página.';}));
$('connect').addEventListener('click',()=>perform(()=>request('connect')));
$('open').addEventListener('click',()=>perform(()=>request('open_studio')));
$('refresh').addEventListener('click',()=>perform(async()=>{}));
$('dashboard').addEventListener('click',()=>chrome.runtime.openOptionsPage());
/** Histórico permanente: só existe no painel completo (dashboard). */
const historyStates={queued:'Na fila',claimed:'A preparar',preparing:'A preparar',uploading:'A enviar',received:'Recebido',processing:'A processar',verified:'Confirmado',review:'Revisão',stopped:'Parado',failed:'Falhou'};
let historyQuery='',historyTimer=null;
async function renderHistory(){
  if(!$('history'))return;
  const {summary,entries,merges=[]}=await request('history',{query:historyQuery});
  renderMerges(summary,merges);
  $('history-count').textContent=String(summary.total);
  $('history-summary').textContent=`${summary.total} envios registados · ${summary.with_video} com ID do YouTube · ${summary.verified} confirmados`+(summary.legacy?` · ${summary.legacy} importados da app antiga`:'');
  const body=$('history').querySelector('tbody');body.replaceChildren();
  if(!entries.length){const row=element('tr','');const cell=element('td',historyQuery?'Nenhum envio corresponde a esta pesquisa.':'Ainda sem envios registados.','empty');cell.colSpan=5;row.append(cell);body.append(row);return;}
  for(const entry of entries){
    const row=element('tr','',entry.source==='app_antiga'?'legacy':'');
    const name=element('td',entry.title||entry.filename||entry.file);name.title=entry.file||'';
    const size=element('td',entry.file_size?`${(entry.file_size/1024**3).toFixed(2)} GB`:'—');
    const state=element('td',(historyStates[entry.state]||entry.state)+(entry.verified?' ✓':''));
    const when=element('td',String(entry.updated_at||entry.created_at||'').replace('T',' ').slice(0,16));
    const video=element('td','');
    if(VIDEO.test(entry.video_id||'')){const link=element('a',entry.video_id);link.href=`https://studio.youtube.com/video/${entry.video_id}/edit`;link.target='_blank';link.rel='noopener';video.append(link);}else video.textContent='—';
    row.append(name,size,state,when,video);body.append(row);
  }
}
const mergeStates={merging:'A unir',ready:'Unido · por enviar',uploading:'A enviar',available:'No Studio',received:'Recebido pelo YouTube',present:'No Studio',review:'Por confirmar',verified:'Confirmado no YouTube',cleaned:'Confirmado · merge local apagado',error:'Precisa de atenção',local:'Merge local',reused:'Reaproveitado noutro lote'};
function hours(seconds){if(!seconds)return '—';const h=Math.floor(seconds/3600),m=Math.round(seconds%3600/60);return h?`${h} h ${String(m).padStart(2,'0')} min`:`${m} min`;}
const openMerges=new Set();
function renderMerges(summary,merges){
  if(!$('merges'))return;
  $('merges-count').textContent=String(summary.merges||0);
  $('merges-summary').textContent=`${summary.merges||0} merges · ${summary.merges_complete||0} completos · ${summary.merges_sent||0} com vídeo no YouTube · ${summary.merges_waiting||0} completos à espera de envio`;
  $('merges').replaceChildren();
  if(!merges.length){$('merges').append(element('p',historyQuery?'Nenhum merge corresponde a esta pesquisa.':'Ainda sem merges registados. Aparecem aqui depois de a app unir vídeos.','empty'));return;}
  for(const merge of merges){
    const card=element('details','','merge');card.open=openMerges.has(merge.id);card.addEventListener('toggle',()=>{if(card.open)openMerges.add(merge.id);else openMerges.delete(merge.id);});const summaryRow=element('summary','');
    const status=merge.complete?(merge.video_id?'ok':'wait'):(merge.state==='error'?'bad':'wait');
    summaryRow.append(element('b',merge.title||merge.output.split(/[\\/]/).pop()||merge.id),
      element('span',`${merge.clips} clips · ${hours(merge.duration)}`,'muted'),
      element('span',merge.complete?'Merge completo ✓':merge.state==='error'?'Merge falhou':'Merge incompleto',status),
      element('span',mergeStates[merge.state]||merge.state,'pill'));
    if(VIDEO.test(merge.video_id||'')){const link=element('a',merge.video_id);link.href=`https://studio.youtube.com/video/${merge.video_id}/edit`;link.target='_blank';link.rel='noopener';summaryRow.append(link);}
    card.append(summaryRow);
    const where=merge.output_exists===true?'Ficheiro unido no disco':merge.output_exists===false?'Ficheiro unido já não está no disco':'';
    card.append(element('p',[where&&`${where}: ${merge.output}`,merge.output_size?`${(merge.output_size/1024**3).toFixed(2)} GB`:'',merge.export?.overlay?'com overlay':'sem overlay',merge.error||''].filter(Boolean).join(' · '),'muted'));
    const list=element('ol','');for(const clip of merge.sources||[])list.append(element('li',`${clip.name} · ${clip.size?(clip.size/1024**3).toFixed(2)+' GB':'?'}${clip.duration?' · '+hours(clip.duration):''}`));
    card.append(list);$('merges').append(card);
  }
}
function download(name,data){
  const url=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}));
  const link=document.createElement('a');link.href=url;link.download=name;document.body.append(link);link.click();link.remove();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
}
if($('history')){
  $('history-search').addEventListener('input',event=>{historyQuery=event.target.value;clearTimeout(historyTimer);historyTimer=setTimeout(()=>renderHistory().catch(error=>{$('error').textContent=error.message;}),200);});
  $('history-export-legacy').addEventListener('click',()=>perform(async()=>{const data=await request('history_export',{format:'legacy'});download('upload_history.json',data);$('notice').textContent=`${data.length} envios exportados no formato da app antiga (upload_history.json).`;}));
  $('history-export-full').addEventListener('click',()=>perform(async()=>{const data=await request('history_export',{format:'full'});download(`video-studio-historico-${new Date().toISOString().slice(0,10)}.json`,data);$('notice').textContent='Histórico completo exportado.';}));
  $('history-import').addEventListener('change',event=>perform(async()=>{
    const file=event.target.files?.[0];event.target.value='';if(!file)return;
    let data;try{data=JSON.parse(await file.text());}catch{throw new Error('O ficheiro escolhido não é JSON válido.');}
    const {added}=await request('history_import',{data});$('notice').textContent=added?`${added} envios importados.`:'Nada novo para importar: esses envios já estavam no histórico.';
  }));
}
refresh().catch(error=>{$('error').textContent=error.message;});
setInterval(()=>{if(!document.hidden&&!busy)refresh().catch(()=>{});},5000);
