import {VIDEO} from './core.js';

/** Identifica um único seletor de vídeo, incluindo diálogos dentro de shadow roots abertos. */
export const VIDEO_INPUT_EXPRESSION=`(()=>{
  const walk=scope=>{const roots=[scope],elements=[];if(scope.shadowRoot)roots.push(scope.shadowRoot);
    for(let i=0;i<roots.length;i++){if(roots.length>1000)throw new Error('Interface demasiado complexa.');
      for(const element of roots[i].querySelectorAll('*')){elements.push(element);if(element.shadowRoot)roots.push(element.shadowRoot);}}
    return [...new Set(elements)];};
  const dialogs=walk(document).filter(element=>element.matches('ytcp-uploads-dialog,[data-vs-upload-dialog]')
    &&!element.hidden&&getComputedStyle(element).visibility!=='hidden'&&element.getClientRects().length);
  if(dialogs.length!==1)return null;
  const inputs=walk(dialogs[0]).filter(element=>element.matches('input[type="file"]')&&(!element.accept||/video|mp4/i.test(element.accept)));
  return inputs.length===1?inputs[0]:null;
})()`;

/** Espera por uma condição observável, com prazo e pausas curtas que não bloqueiam o navegador. */
export async function waitForStage(check,label,{timeout=60000,clock=Date.now,pause=ms=>new Promise(resolve=>setTimeout(resolve,ms)),onResume=async()=>{}}={}){
  let deadline=clock()+timeout;
  while(true){
    const result=await check();if(result)return result;
    if(clock()>=deadline)throw new Error(`O Studio não confirmou ${label} em ${Math.round(timeout/1000)} segundos de execução. O ficheiro foi conservado.`);
    const before=clock();await pause(300);const gap=clock()-before;
    if(gap>10000){deadline+=gap-300;await onResume({gap_seconds:Math.round(gap/1000),stage:label});}
  }
}

/** Retrato compacto da última leitura, para um timeout nunca ser cego (nunca inclui conteúdo de campos:
    só comprimentos/booleanos, a privacidade lida, o canal e o nome da playlist selecionada).
    Ordem por prioridade para o corte da ponte (1000 caracteres): base com playlist_picker_open/
    details_ready/current_step_text (e step_token) logo no início, erro_leitura, o extrato
    pickerButtons=[...] do next_button_debug — em TODOS os resumos, não só no erro do seletor —,
    fields_debug, um retrato curto do next_button_debug e só então a cauda. Todas as fatias são
    limitadas (url, passo atual, token e erro repetido incluídos); a cauda e o erro repetido no fim
    são o que o corte sacrifica primeiro, nunca o extrato do seletor. */
export function snapshotSummary(state,error=null){
  if(!state&&!error)return 'Última leitura: sem leitura válida.';
  const pickerMatch=state?.next_button_debug?String(state.next_button_debug).match(/pickerButtons=\[([^\]]*)\]/):null;
  const head=state?`url=${String(state.url||'?').slice(0,60)} channel_id=${state.channel_id||'null'} edit_form=${!!state.edit_form} edit_video_id=${state.edit_video_id||'null'} single_page_edit=${state.single_page_edit===undefined?'?':!!state.single_page_edit} video_id=${state.video_id||'null'} playlist_picker_open=${state.playlist_picker_open===undefined?'?':!!state.playlist_picker_open} details_ready=${!!state.details_ready} current_step_text=${JSON.stringify(String(state.current_step_text||'').slice(0,48))} step_active_label=${JSON.stringify(String(state.step_active_label||'').slice(0,32))} previous_clickable=${state.previous_clickable===undefined?'?':!!state.previous_clickable} step_token=${JSON.stringify(String(state.step_token||'').slice(0,60))} title_len=${String(state.title||'').length} description_len=${String(state.description||'').length} audience_not_for_kids=${!!state.audience_not_for_kids} audience_kids_selected=${state.audience_kids_selected===undefined?'?':!!state.audience_kids_selected} privacy=${state.privacy||'null'} privacy_dropdown_present=${state.privacy_dropdown_present===undefined?'?':!!state.privacy_dropdown_present} playlist_selection=${JSON.stringify(String(state.playlist_selection_text||'').slice(0,40))} save_enabled=${!!state.save_enabled} save_present=${state.save_present===undefined?'?':!!state.save_present}`:'sem leitura válida';
  const erroPart=error?` erro_leitura=${JSON.stringify(String(error).slice(0,140))}`:'';
  const pickerPart=pickerMatch?` pickerButtons=[${pickerMatch[1].slice(0,280)}]`:'';
  const fieldsPart=state?.fields_debug?` fields_debug=${String(state.fields_debug).slice(0,300)}`:'';
  const nextPart=state?.next_button_debug?` next_button_debug=${String(state.next_button_debug).slice(0,140)}`:'';
  // Rótulo do gatilho e último resultado do set_privacy logo na cabeça (o corte da ponte come a cauda):
  // um timeout de visibilidade tem de dizer se a lista nunca abriu, ficou aberta à espera ou escolheu.
  const privacyPart=state?`${state.privacy_trigger_text?` privacy_trigger=${JSON.stringify(String(state.privacy_trigger_text).slice(0,30))}`:''}${state.privacy_last_result?` privacy_last=${JSON.stringify(String(state.privacy_last_result).slice(0,48))}`:''}`:'';
  const tail=state?` edit_url_video_id=${state.edit_url_video_id||'null'} edit_has_details=${state.edit_has_details===undefined?'?':!!state.edit_has_details} edit_has_step_controls=${state.edit_has_step_controls===undefined?'?':!!state.edit_has_step_controls} edit_has_details_dom=${state.edit_has_details_dom===undefined?'?':!!state.edit_has_details_dom} title_field_present=${state.title_field_present===undefined?'?':!!state.title_field_present} description_field_present=${state.description_field_present===undefined?'?':!!state.description_field_present} form_ready=${!!state.form_ready} upload_dialog=${!!state.upload_dialog} audience_summary=${JSON.stringify(String(state.audience_summary_text||'').slice(0,48))} next_enabled=${!!state.next_enabled} next_present=${state.next_present===undefined?'?':!!state.next_present} advance_present=${state.advance_present===undefined?'?':!!state.advance_present} visibility_step_present=${state.visibility_step_present===undefined?'?':!!state.visibility_step_present} step_details_present=${state.step_details_present===undefined?'?':!!state.step_details_present} previous_enabled=${!!state.previous_enabled} previous_present=${state.previous_present===undefined?'?':!!state.previous_present}`:'';
  return `Última leitura: ${head}${privacyPart}${erroPart}${pickerPart}${fieldsPart}${nextPart}${tail}.${error?` Último erro de leitura: ${String(error).slice(0,140)}.` : ''}`;
}

/** Diagnóstico de timeout com UMA leitura de debug (retrato de campos editáveis incluído). */
async function diagnoseWithFields(call,state,error){
  try{
    const debug=await call('snapshot',{debug_next:true});
    if(debug)return snapshotSummary({...state,...(debug.next_button_debug?{next_button_debug:debug.next_button_debug}:{}),...(debug.fields_debug?{fields_debug:debug.fields_debug}:{})},error);
  }catch{}
  return snapshotSummary(state,error);
}

/** Normalização de campos para comparar relido com o lote (espaços/NBSP tolerados, como em fillDetails). */
const normField=value=>String(value??'').replace(/ /g,' ').replace(/\s+/g,' ').trim();
const normLower=value=>normField(value).toLowerCase();

/** Igualdade DA GUARDA de validados (só aqui, NÃO em singlePageValuesMatch/sessionChanged):
    invisíveis do editor (ZWSP/ZWNJ/ZWJ/word-joiner/BOM) tanto removidos como tratados como
    espaço — cobre sentinela junto a palavra/menção e espaço substituído por ZWSP —, CRLF→LF,
    NBSP→espaço, colapso de espaços e trim (sufixo só de espaços na descrição ignorado). */
const guardNormStrip=value=>String(value??'').normalize('NFC').replace(/[\u200b-\u200d\u2060\ufeff]/g,'').replace(/\r\n?/g,'\n').replace(/\u00a0/g,' ').replace(/\s+/g,' ').trim();
const guardNormSpace=value=>String(value??'').normalize('NFC').replace(/[\u200b-\u200d\u2060\ufeff]/g,' ').replace(/\r\n?/g,'\n').replace(/\u00a0/g,' ').replace(/\s+/g,' ').trim();
const guardFieldsEqual=(shown,wanted)=>guardNormStrip(shown)===guardNormStrip(wanted)||guardNormSpace(shown)===guardNormSpace(wanted);

/** Campos de título/descrição já renderizados? Sem os flags (adaptador antigo) vale a leitura direta anterior. */
const detailFieldsRendered=state=>!!state&&state.title_field_present!==false&&state.description_field_present!==false;

/** Audiência «criada para crianças» POSITIVAMENTE selecionada: rádio de crianças assinalado
    (sinal novo do adaptador) ou, nos adaptadores sem esse sinal, resumo em texto corrido que
    só pode ser a resposta positiva (perguntas do wizard, terminadas em «?», ficam fora).
    «Não assinalado/não renderizado» NUNCA é isto: audience_not_for_kids=false sozinho não
    prova crianças selecionadas. */
export function audienceKidsSelected(state){
  if(!state)return false;
  if(state.audience_kids_selected!=null)return state.audience_kids_selected===true;
  if(state.audience_summary_present!==true)return false;
  const raw=String(state.audience_summary_text||'');
  if(!raw.trim()||raw.trim().endsWith('?'))return false;
  const label=normLower(raw).normalize('NFD').replace(/[\u0300-\u036f]/g,'');
  if(/nao (e )?(criado para criancas|para criancas)|not made for kids/.test(label))return false;
  return /criado para criancas|made for kids|(^| )e para criancas/.test(label);
}

/** Pernas do conflito com detalhes já validados (fonte ÚNICA do predicado e dos marcadores
    do erro): audiência de crianças POSITIVA lança sempre; título/descrição PRESENTES e não
    vazios diferentes do lote (guardFieldsEqual) só são conflito com settings_saved===true.
    Sem guardar (settings_validated envenenado/sem Guardar, rascunho do servidor por preencher),
    texto diferente é validação stale — o preenchimento seguinte repõe os valores do lote.
    Campo ausente/vazio nunca é contradição, em nenhum dos casos. */
export function validatedConflictLegs(state,job){
  if(!state||!job)return {title:false,description:false,audience:false};
  const saved=job.settings_saved===true;
  const contradicted=(value,presentFlag,wanted)=>{
    const present=presentFlag===true||(presentFlag===undefined&&typeof value==='string');
    return present&&guardNormStrip(value)!==''&&!guardFieldsEqual(value,wanted);
  };
  return {
    audience:audienceKidsSelected(state),
    title:saved&&contradicted(state.title,state.title_field_present,job.title),
    description:saved&&contradicted(state.description,state.description_field_present,job.description),
  };
}

export function validatedDetailsConflict(state,job){
  const legs=validatedConflictLegs(state,job);
  return legs.title||legs.description||legs.audience;
}

/** A seleção atual do seletor de playlists (texto do gatilho) já é a playlist do lote? */
export function playlistSelectionMatches(text,playlist){
  if(!playlist)return true;
  const wanted=normLower(playlist);
  return !!wanted&&normLower(text).includes(wanted);
}

/** Página de edição de página única: formulário /edit sem wizard — Detalhes e Visibilidade coexistem.
    O adaptador novo marca single_page_edit; sem o campo (adaptador/mock antigo), só conta sem
    Seguinte nem avanço de passos, com Detalhes pronto e Guardar presente. */
export function isSinglePageEdit(state){
  if(!state||!state.edit_form||state.upload_dialog)return false;
  if(state.single_page_edit===true)return true;
  if(state.single_page_edit!==undefined)return false;
  // Sem o campo do adaptador novo: Detalhes pronto + Guardar presente, sem Seguinte de wizard
  // (a navegação de âncoras da página única não conta como avanço de wizard).
  return !state.next_present&&state.details_ready===true&&state.save_present===true;
}

/** Valores relidos da página iguais ao lote? strictPlaylist exige o gatilho já com a playlist do lote
    (prova de «já guardado»); sem strict, uma tentativa de playlist já concluída também chega. */
export function singlePageValuesMatch(state,job,{strictPlaylist=false,playlistAttemptDone=false}={}){
  if(!state||!job)return false;
  if(normField(state.title)!==normField(job.title))return false;
  if(normField(state.description)!==normField(job.description))return false;
  if(!state.audience_not_for_kids)return false;
  if(state.privacy!==job.privacy)return false;
  if(job.playlist&&!playlistAttemptDone&&!playlistSelectionMatches(state.playlist_selection_text,job.playlist))return false;
  if(strictPlaylist&&job.playlist&&!playlistSelectionMatches(state.playlist_selection_text,job.playlist))return false;
  return true;
}

/** Leitura válida SEM formulário (diálogo/página fechados): form_ready/upload_dialog/edit_form
    explicitamente falsos — campos ausentes (adaptador/mock antigo) ficam undefined e nunca contam
    como desaparecido. Predicado único da confirmação, da retoma e da espera do Seguinte. */
export const formAbsent=state=>!!state&&state.form_ready===false&&state.upload_dialog===false&&!state.edit_form;

/** Resumo curto do último set_privacy para o diagnóstico de timeout (nunca o objeto inteiro). */
function describePrivacyResult(result){
  if (!result||typeof result!=='object') return result===true?'ok':'sem-resultado';
  const kind=result.disabled?'disabled':result.exhausted?'exhausted':result.dropdown_opening?'opening':result.dropdown_open?'open-waiting':result.already?'already':result.via?`via:${result.via}`:'ok';
  const rung=result.rung?` rung:${result.rung}`:'';
  const cdp=result.cdp_click_request?` cdp:${result.cdp_click_request.kind||'?'}`:result.cdp_dispatched?` cdp-done:${result.cdp_kind||''}`:'';
  return `${kind}${rung}${cdp} privacy=${result.privacy||'null'}`;
}

/** Executa Detalhes → Elementos → Verificações → Visibilidade → Guardar, sem reenviar o ficheiro. */
export async function completeUploadForm(call,job,callbacks={}){
  let boundId=null;
  let playlistChosen=false; // o seletor escolheu (ou já tinha) a playlist DO LOTE: a prova final relê-a
  const wait=async(check,label,timeout=60000,options={})=>{
    if(callbacks.stage)await callbacks.stage(label);
    try{return await waitForStage(check,label,{timeout,clock:callbacks.clock,pause:callbacks.pause,onResume:callbacks.resumed});}
    catch(error){
      let extra=null;try{extra=options.diagnose?await options.diagnose():null;}catch{}
      throw extra?new Error(`${error.message} ${extra}`):error;
    }
  };
  const now=()=>(callbacks.clock||Date.now)();
  const FORMLESS_POLL_LIMIT=34; // ≈10 s de sondagens consecutivas sem formulário (pausa de 300 ms)
  // Erro transitório de leitura (ex.: «Receiving end does not exist» durante a reinjeção) não aborta
  // o fluxo: devolve false para a espera voltar a sondar e guarda o erro para o retrato do timeout.
  let bindDiag=null,bindError=null;
  const bindDiagnose=()=>snapshotSummary(bindDiag,bindError);
  const bindVideo=async()=>{
    let state;
    try{state=await call('snapshot');bindError=null;}catch(error){bindError=String(error?.message||error);return false;}
    bindDiag=state;
    // Na página /video/ID/edit o ID vem do endereço (edit_video_id), mesmo sem ligação no diálogo.
    const seenId=state.video_id||state.edit_video_id;
    if(!VIDEO.test(seenId||'')||state.ambiguous_video)return false;
    if(boundId&&boundId!==seenId)throw new Error('O ID do vídeo mudou durante a preparação.');
    if(!boundId){boundId=seenId;if(callbacks.video)await callbacks.video(boundId);}
    return state;
  };
  /** Espera de audiência com nova tentativa REAL de seleção: sondar só o snapshot durante 60 s
      nunca re-clica o rádio se o clique falhou em silêncio. A cada 10 sondagens falsas (≈3 s com
      a pausa de 300 ms) e só enquanto a audiência continua falsa, volta a chamar fill_details
      (idempotente: em fillDetails título/descrição iguais não são reescritos) para selectAudience
      tentar outra vez. audience_selected===false do refill não é sucesso — só a releitura confirma. */
  const waitForAudience=async label=>{
    let audDiag=null,audError=null,falsePolls=0;
    return await wait(async()=>{
      let state;
      try{state=await call('snapshot');audError=null;}
      catch(error){audError=String(error?.message||error);return false;}
      audDiag=state;
      if(state.audience_not_for_kids)return state;
      falsePolls++;
      if(falsePolls%10!==0)return false;
      let refillProblem=null;
      try{
        const refill=await call('fill_details',{job});
        if(refill?.audience_selected===false)refillProblem='fill_details devolveu audience_selected=false';
      }catch(error){refillProblem=String(error?.message||error);}
      try{
        const after=await call('snapshot');audDiag=after;audError=refillProblem;
        if(after.audience_not_for_kids)return after;
      }catch(error){audError=String(error?.message||error);}
      return false;
    },label,60000,{diagnose:()=>snapshotSummary(audDiag,audError)});
  };
  /** Espera de privacidade partilhada (wizard e página única): relê a cada sondagem e só chama
      set_privacy enquanto a leitura não bater certo — mas o RESULTADO passa a contar. Se a última
      chamada só abriu a lista ou ficou à espera da opção (dropdown_opening/dropdown_open), as
      seguintes espaçam ~6 sondagens (≈1,8 s): chamar a cada 300 ms punha o adaptador a clicar o
      gatilho por cima de uma lista já aberta (toggle abre/fecha, forense 14/12: ~200 chamadas em
      60 s, privacy=null, Guardar nunca habilitou). O último resultado entra no retrato do timeout
      (privacy_last) para nunca ser cego. setPrivacy já certa é idempotente (already), por isso
      espaçar nunca atrasa a prova: quem confirma é sempre a releitura do snapshot seguinte. */
  const waitForPrivacy=async(label,diagnoseFields=false,target=job.privacy)=>{
    let privDiag=null,privError=null,privPolls=0,privLastResult=null,privLastCallPoll=-99;
    await wait(async()=>{
      let state;
      try{state=await call('snapshot');privError=null;}catch(error){privError=String(error?.message||error);return false;}
      privDiag=state;
      if(state.privacy===target)return state;
      privPolls++;
      const waitingOpen=!!privLastResult&&typeof privLastResult==='object'&&(privLastResult.dropdown_opening||privLastResult.dropdown_open);
      if(waitingOpen&&privPolls-privLastCallPoll<6)return false;
      privLastCallPoll=privPolls;
      try{
        privLastResult=await call('set_privacy',{privacy:target});
        privError=null;
        privDiag={...state,privacy_last_result:describePrivacyResult(privLastResult)};
        // Falha rápida ESTAGED: desativado a processar ou escada esgotada (marcador no erro do
        // adaptador, ou flags disabled/exhausted no resultado) — nunca 60 s de sondagens cegas.
        // «Pendente»/null sem divergência NÃO é falha: continua-se a sondar (tri-estado); quem
        // aceita é só a releitura privacy===job (checked-option ou critério rival no adaptador).
        const staged=privLastResult&&(privLastResult.disabled?'[visibilidade-desativada]':privLastResult.exhausted?'[visibilidade-esgotada]':null);
        if(staged)throw new Error(`${staged} ${privLastResult.debug||describePrivacyResult(privLastResult)} ${snapshotSummary(state)}`);
      }catch(error){
        privLastResult=null;
        privError=String(error?.message||error);
        privDiag={...state,privacy_last_result:`erro:${String(error?.message||error).slice(0,40)}`};
        if(/\[visibilidade-(desativada|esgotada)\]/.test(error.message))throw new Error(`${error.message} ${snapshotSummary(state)}`);
        if(/privacidade|visibilidade|controlo|disponível|identificar|opção/.test(error.message))return false;
        throw error;
      }
      return false;
    },label,60000,{diagnose:()=>diagnoseFields?diagnoseWithFields(call,privDiag,privError):snapshotSummary(privDiag,privError)});
  };
  /** Playlist do jogo (wizard e página única): escolhe se existir; uma falha só avisa e nunca bloqueia. */
  const choosePlaylistFlow=async()=>{
    const notice=async message=>{if(callbacks.notice)await callbacks.notice(message);};
    try{
      // Depois de «opening» (gatilho clicado, seletor por aparecer) espaçar ~6 sondagens (≈1,8 s)
      // antes de voltar a chamar, como em waitForPrivacy: chamar a cada 300 ms voltava a clicar o
      // gatilho enquanto o seletor abria (abre/fecha).
      let polls=0,lastCallPoll=-99,lastStep=null;
      const result=await wait(async()=>{
        polls++;
        if(lastStep?.opening&&polls-lastCallPoll<6)return false;
        lastCallPoll=polls;
        const step=await call('choose_playlist',{job});lastStep=step;
        return step.done?step:false;
      },'a playlist do jogo',30000);
      if(result.missing)await notice(`A playlist «${job.playlist}» não existe neste canal${Number.isFinite(result.enumerated)?` (enumeradas ${result.enumerated})`:''}. Cria-a uma vez no YouTube (com a visibilidade que quiseres) e os próximos vídeos entram nela sozinhos.`);
      else if(result.chosen){playlistChosen=true;await notice(result.confirmed?`Playlist «${job.playlist}» escolhida.`:`Playlist «${job.playlist}» escolhida (o Studio não a mostrou no campo; confirma depois).`);}
      return result;
    }catch(error){
      try{await wait(async()=>(await call('close_playlist')).closed,'o fecho do seletor de playlists',10000);}catch{}
      await notice(`Playlist «${job.playlist}» não escolhida (${error.message}). O envio continua.`);
      return {failed:true};
    }
  };
  /** Um seletor de playlists ainda aberto cobre o formulário: fecha-o ou falha já com o retrato da página. */
  const ensurePlaylistClosed=async()=>{
    let pickerState=null;
    try{pickerState=await call('snapshot');}catch{}
    if(pickerState?.playlist_picker_open){
      try{await wait(async()=>(await call('close_playlist')).closed,'o fecho do seletor de playlists antes de continuar',10000);}catch{}
      let after=pickerState;try{after=await call('snapshot',{debug_next:true});}catch{try{after=await call('snapshot');}catch{}}
      if(after?.playlist_picker_open){
        const dbg=String(after.next_button_debug||'');
        const match=dbg.match(/pickerButtons=\[([^\]]*)\]/);
        throw new Error(`O seletor de playlists continua aberto e bloqueia o formulário. pickerButtons=[${(match?match[1]:'sem retrato').slice(0,280)}] ${snapshotSummary(after)}`);
      }
    }
  };
  /** Guardar/Publicar + confirmação (wizard e página única). grace=true mantém a reserva atual da
      página de edição (presente há >1,2 s tenta o clique verificado); a página única usa grace=false:
      com valores diferentes e Guardar desativado, é timeout com retrato completo, nunca um clique cego. */
  const publishAndConfirm=async(state,{grace=true,requirePlaylistReadback=false}={})=>{
    let saveDiag=null,saveError=null,saveFirstPresentAt=null;
    await wait(async()=>{
      let current;
      try{current=await call('snapshot');saveError=null;}catch(error){saveError=String(error?.message||error);return false;}
      saveDiag=current;
      if(current.save_enabled)return current;
      if(grace&&current.edit_form&&current.save_present){
        saveFirstPresentAt??=now();
        if(now()-saveFirstPresentAt>=1200)return current;
      }
      return false;
    },'o botão Guardar/Publicar',60000,{diagnose:()=>snapshotSummary(saveDiag,saveError)});
    if(callbacks.beforeSave)await callbacks.beforeSave();
    const boundJob={...job,video_id:state.video_id};
    try{await call('save',{job:boundJob});}
    catch(error){throw new Error(`${error.message} ${snapshotSummary(saveDiag,saveError)}`);}
    // Confirmação por releitura primeiro (allow_reread vale depois do clique, na memória do worker —
    // sobrevive a reinjeção do adaptador): só navega para Conteúdo depois de várias sondagens sem
    // confirmação, porque navegar perde o estado volátil da página de edição.
    let contentRequested=false,lastConfirm=null,lastConfirmSnapshot=null,confirmPolls=0,formlessConfirmPolls=0;
    let lastSaveSnapshot=saveDiag,sawSaveTransition=false;
    const confirmCheck=async()=>{
      confirmPolls++;
      // after_click: o adaptador exige sinal pós-clique (texto de guardado ou Guardar desativado em
      // duas leituras seguidas sem erro) — a releitura de valores iguais nunca chega sozinha.
      const result=await call('confirm_saved',{job:boundJob,allow_reread:true,after_click:true});
      lastConfirm=result;
      if(result.confirmed)return result;
      const snapshot=await call('snapshot',{video_id:boundJob.video_id});
      lastConfirmSnapshot=snapshot;
      // Processamento pós-Guardar: Guardar habilitado→desabilitado na página de edição com os
      // outros campos iguais e privacidade DESCONHECIDA (null/«Pendente», nunca divergente) é
      // evidência intermédia de que o clique registou — fica-se nesta página a reler (a prova
      // final continua a exigir privacy===job), em vez de navegar para Conteúdo às 5 sondagens
      // e perder a releitura. Guarda limitada: depois de ~25 sondagens a navegação de sempre
      // volta a valer (prova pela linha/watch como rede final). Divergente positiva sai já.
      const privacyDivergent=snapshot.privacy!=null&&snapshot.privacy!==job.privacy;
      const otherFieldsMatch=normField(snapshot.title)===normField(job.title)&&normField(snapshot.description)===normField(job.description)&&!!snapshot.audience_not_for_kids;
      if(lastSaveSnapshot?.save_enabled&&!snapshot.save_enabled&&snapshot.edit_form&&otherFieldsMatch&&!privacyDivergent)sawSaveTransition=true;
      lastSaveSnapshot=snapshot;
      const keepOnEditPage=!!snapshot.edit_form&&otherFieldsMatch&&!privacyDivergent&&(sawSaveTransition||snapshot.privacy==null)&&confirmPolls<25;
      // Fast-fail também na confirmação pós-clique: sem formulário, sem linha do vídeo e sem
      // lista de Conteúdo durante ~10 s consecutivos não é a confirmação lenta normal — falha
      // já com retrato em vez de esperar os 60 s cegos. Linha/lista presente reinicia a conta.
      if(formAbsent(snapshot)&&!snapshot.row_matched&&!snapshot.content_ready){
        if(++formlessConfirmPolls>=FORMLESS_POLL_LIMIT)throw new Error(`O formulário deixou de estar presente durante a confirmação a Guardar/Publicar e nada foi confirmado. ${snapshotSummary(snapshot)} Confirmação: ${JSON.stringify(lastConfirm||{}).slice(0,200)}`);
      }else formlessConfirmPolls=0;
      if(!snapshot.upload_dialog&&!contentRequested&&confirmPolls>=5&&!keepOnEditPage){
        const navigation=await call('show_content',{job:boundJob});
        contentRequested=!!navigation.opened;
      }
      return false;
    };
    // Confirmação em BLOCOS de 60 s: com o Studio a processar (phase processing*) ou o diálogo
    // ainda aberto, um único bloco de 60 s matava a observação com a prova por aparecer (a linha
    // só conta com o diálogo fechado e o aviso só vem depois). Cada bloco novo volta a sondar a
    // MESMA prova — aviso/prova por linha/releitura, sem enfraquecer nada — até ao limite, sempre
    // com o retrato da última leitura no timeout. Fora de processamento/diálogo, um bloco basta.
    const CONFIRM_MAX_BLOCKS=20;
    let confirmation=null;
    for(let block=0;;block++){
      try{
        confirmation=await wait(confirmCheck,'a resposta a Guardar/Publicar',60000,{diagnose:()=>`${snapshotSummary(lastConfirmSnapshot)} Confirmação: ${JSON.stringify(lastConfirm||{}).slice(0,300)}.`});
        break;
      }catch(error){
        const snap=lastConfirmSnapshot;
        const processing=!!snap&&(/^processing/.test(String(snap.phase||''))||snap.upload_dialog===true);
        const isBlockTimeout=/não confirmou a resposta a Guardar\/Publicar em/.test(String(error?.message||''));
        if(!isBlockTimeout||!processing||block>=CONFIRM_MAX_BLOCKS)throw error;
      }
    }
    if(confirmation.video_id!==state.video_id||confirmation.privacy!==job.privacy)throw new Error('O Studio confirmou outras opções ou outro vídeo.');
    // Prova final com playlist do lote ESCOLHIDA: relê o gatilho onde a página ainda o mostra;
    // divergência certa é falha com retrato, nunca settings_saved. Na página única (require*), não
    // conseguir reler sem prova de releitura também é falha — a tentativa, sozinha, não prova nada.
    if(job.playlist&&playlistChosen){
      const after=await call('snapshot').catch(()=>null);
      const shown=after?playlistSelectionMatches(after.playlist_selection_text,job.playlist):false;
      // Se a confirmação veio da releitura completa edit_page_reread, a playlist JÁ foi provada
      // nesse momento (rereadCheck inclui playlistOk): gatilho ilegível depois de Guardar não
      // volta a lançar — só se lança quando a prova não incluía a playlist.
      if(confirmation.evidence!=='edit_page_reread'&&after?.edit_form&&!shown)throw new Error(`A playlist «${job.playlist}» não ficou confirmada na página depois de Guardar (gatilho: ${JSON.stringify(String(after.playlist_selection_text||'').slice(0,60))}). ${snapshotSummary(after)}`);
      if(requirePlaylistReadback&&!after?.edit_form&&confirmation.evidence!=='edit_page_reread')
        throw new Error(`Não foi possível reler a playlist «${job.playlist}» depois de Guardar e a confirmação não veio da releitura da página. ${snapshotSummary(after)} Confirmação: ${JSON.stringify(confirmation||{}).slice(0,200)}`);
    }
    if(callbacks.saved)await callbacks.saved(confirmation);
    await call('close_notice',{job:boundJob,allow_reread:true,after_click:true});
    return confirmation;
  };
  /** Guarda de detalhes já validados, partilhada pelos dois ramos: espera (máx. 15 s, com retrato
      no timeout) que título/descrição renderizem antes de comparar — uma leitura instantânea
      pré-renderização (~0,5 s depois do regresso) nunca lança o erro de «alterados». Só lança em
      contradição presente e positiva (validatedDetailsConflict), com o retrato da leitura anexado
      (prefixo curto + snapshotSummary: a cabeça sobrevive ao corte de 1000 da ponte); campo
      vazio/ausente e audiência por assinalar são o estado por guardar e o preenchimento seguinte
      repõe os valores do lote, reemitindo settings_applied. Devolve a leitura usada para comparar
      (a página única usa-a também para «alterado nesta sessão»). */
  const validatedConflictError=state=>{
    const legs=validatedConflictLegs(state,job);
    const marks=` titulo=${legs.title?'difere':'igual'} descricao=${legs.description?'difere':'igual'} audiencia_criancas=${legs.audience?'selecionada':'nao_selecionada'} guarda_guardado=${job.settings_saved===true?'sim':'nao'}`;
    return new Error(`Os detalhes já confirmados foram alterados. Revê o mesmo vídeo; as escolhas atuais foram conservadas.${marks} ${snapshotSummary(state)}`);
  };
  const assertValidatedDetailsUnchanged=async initialState=>{
    if(!job.settings_validated)return initialState||null;
    // UM objeto avaliado e despejado: sem perna rápida e poll com estados diferentes — o
    // `evaluated` de baixo é o mesmo que validatedConflictError(state) retrata.
    let evaluated=initialState||null,lastState=evaluated,lastError=null;
    if(!evaluated||!detailFieldsRendered(evaluated)){
      evaluated=await wait(async()=>{
        let state;
        try{state=await call('snapshot');lastError=null;}catch(error){lastError=String(error?.message||error);return false;}
        lastState=state;
        return detailFieldsRendered(state)?state:false;
      },'os campos de título/descrição renderizados',15000,{diagnose:()=>snapshotSummary(lastState,lastError)});
    }
    if(validatedDetailsConflict(evaluated,job))throw validatedConflictError(evaluated);
    return evaluated;
  };
  /** Página de edição de página única (sem wizard): sequência direta com releitura depois de cada campo.
      settings_applied só sai depois de TODOS os valores relidos iguais; se tudo já está igual e o
      Guardar está desativado, a releitura é a prova de já guardado (sem clique). */
  const completeSinglePageEdit=async(first)=>{
    const validatedState=await assertValidatedDetailsUnchanged(first);
    // Zero alterações NESTA sessão = a página, tal como carregou do servidor, já está toda igual ao
    // lote. Se esta sessão mudou algum valor, «tudo igual + Guardar desativado» NÃO é prova de guardado:
    // os eventos sintéticos podem não ter registado sujo no modelo do Studio (falso positivo proibido).
    const sessionChanged=!!validatedState&&(normField(validatedState.title)!==normField(job.title)||normField(validatedState.description)!==normField(job.description)
      ||!validatedState.audience_not_for_kids||validatedState.privacy!==job.privacy
      ||(!!job.playlist&&!playlistSelectionMatches(validatedState.playlist_selection_text,job.playlist)));
    let fillDiag=validatedState,fillError=null;
    // audience_selected===false sem lançar (clique falhou em silêncio) não é sucesso: a sondagem seguinte volta a chamar fill_details.
    await wait(async()=>{
      try{const result=await call('fill_details',{job});return result?.audience_selected===false?false:result;}
      catch(error){fillError=String(error?.message||error);try{fillDiag=await call('snapshot');}catch{}if(/interface de detalhes|opção de conteúdo/.test(error.message))return false;throw error;}
    },'os campos de título/descrição e audiência na página de edição',60000,{diagnose:()=>diagnoseWithFields(call,fillDiag,fillError)});
    const initial=await wait(bindVideo,'o ID do vídeo selecionado',60000,{diagnose:bindDiagnose});
    if(callbacks.progress)await callbacks.progress(initial);
    await waitForAudience('a audiência não criada para crianças na página de edição');
    let playlistAttemptDone=false;
    if(job.playlist){
      const before=await call('snapshot').catch(()=>null);
      if(playlistSelectionMatches(before?.playlist_selection_text,job.playlist)){
        playlistAttemptDone=true;playlistChosen=true;
        if(callbacks.notice)await callbacks.notice(`Playlist «${job.playlist}» já estava escolhida na página de edição.`);
      }else{
        await choosePlaylistFlow();
        playlistAttemptDone=true;
      }
      await ensurePlaylistClosed();
    }
    await waitForPrivacy('a visibilidade escolhida na página de edição',true);
    let rereadState=null,rereadError=null;
    await wait(async()=>{
      let state;
      try{state=await call('snapshot');rereadError=null;}catch(error){rereadError=String(error?.message||error);return false;}
      rereadState=state;
      return singlePageValuesMatch(state,job,{playlistAttemptDone})?state:false;
    },'a releitura de todos os valores na página de edição',30000,{diagnose:()=>`${snapshotSummary(rereadState,rereadError)} titulo_igual=${normField(rereadState?.title)===normField(job.title)} descricao_igual=${normField(rereadState?.description)===normField(job.description)} audiencia=${!!rereadState?.audience_not_for_kids} privacidade=${rereadState?.privacy||'null'} playlist_do_lote_no_gatilho=${job.playlist?playlistSelectionMatches(rereadState?.playlist_selection_text,job.playlist):'sem playlist do lote'}`});
    if(callbacks.settings)await callbacks.settings({title_matches:true,description_matches:true,audience_matches:true,privacy_matches:true,playlist_matches:!job.playlist||playlistSelectionMatches(rereadState?.playlist_selection_text,job.playlist)});
    const state=await wait(bindVideo,'o mesmo ID antes de Guardar',60000,{diagnose:bindDiagnose});
    if(!job.allow_publish)return {video_id:state.video_id,saved:false};
    let fresh=await call('snapshot').catch(()=>state);
    const boundJob={...job,video_id:state.video_id};
    // Já guardado SÓ com página intocada nesta sessão, Guardar presente e desativado, e tudo igual
    // (playlist incluída, estrito). save_enabled=false por defeito sem botão detetado nunca chega aqui.
    // Retoma de um rascunho sem settings_saved: valores relidos iguais NÃO provam que o servidor
    // guardou (lote a926f65c ficou «Pendente»). Sem atalho — segue para a reescolha de privacidade
    // + Guardar abaixo.
    const draftResume=!!job.resume_preparation&&job.settings_saved!==true;
    if(!draftResume&&!sessionChanged&&singlePageValuesMatch(fresh,job,{strictPlaylist:true})&&fresh.save_present===true&&!fresh.save_enabled){
      const confirmation=await call('confirm_saved',{job:boundJob,allow_reread:true});
      if(confirmation.confirmed&&confirmation.video_id===state.video_id&&confirmation.privacy===job.privacy){
        if(callbacks.saved)await callbacks.saved(confirmation);
        await call('close_notice',{job:boundJob,allow_reread:true});
        return {video_id:state.video_id,saved:true,already_saved:true};
      }
    }
    let saveTimeout=false;
    if(sessionChanged&&!fresh.save_enabled){
      // Mudámos valores mas o Guardar não habilitou: prazo curto para o Studio reconhecer o sujo;
      // se nunca habilitar, segue para a reescolha da visibilidade abaixo (nunca declara guardado).
      let saveDiag=fresh;
      let saveError=null;
      fresh=await wait(async()=>{let current;try{current=await call('snapshot');saveError=null;}catch(error){saveError=String(error?.message||error);return false;}saveDiag=current;return current.save_enabled?current:false;},'o botão Guardar habilitar depois das alterações',10000,{diagnose:()=>snapshotSummary(saveDiag,saveError)}).catch(()=>{saveTimeout=true;return saveDiag;});
    }
    if(!fresh.save_enabled){
      // Valores iguais ao lote, Guardar desativado e SEM prova de guardado (lote a926f65c: rascunho
      // «Pendente» no Conteúdo, privacy=unlisted lida de um rádio que o modelo do Studio não tem como
      // escolhido; reclicar o rádio já assinalado não gera alteração). Força uma escolha real da
      // visibilidade: outro valor (nunca público) e de volta ao do lote, pelo mesmo set_privacy.
      // Só se guarda com a releitura do valor do lote; se Guardar nem assim habilitar, falha com
      // marcador próprio — nunca declara guardado nem espera para sempre.
      const other=job.privacy==='private'?'unlisted':'private';
      if(callbacks.notice)await callbacks.notice(`Guardar estava desativado sem prova de que o vídeo foi guardado: a reescolher a visibilidade «${job.privacy}» para o Studio registar a alteração.`);
      let saveDiag=fresh;
      const inactive=reason=>new Error(`[guardar-inativo] O Studio não confirmou o botão Guardar habilitar: o vídeo não está provado como guardado (no Conteúdo pode aparecer «Pendente»/rascunho) e Guardar continua desativado ${reason}${saveTimeout?' (depois de esperar 10 s pelas alterações da sessão)':''}. Nada foi declarado guardado; guarda o vídeo à mão no Studio. ${snapshotSummary(saveDiag)}`);
      let swapped=false;
      try{
        await waitForPrivacy('a visibilidade temporária para ativar Guardar',false,other);
        swapped=true;
        await waitForPrivacy('a visibilidade do lote reposta para ativar Guardar',false,job.privacy);
      }catch(error){
        // Paragem pedida na app passa intacta; o resto (manual, visibilidade esgotada) vira falha clara.
        if(/parada na app/.test(String(error?.message||error)))throw error;
        try{saveDiag=await call('snapshot');}catch{}
        // A 1.ª troca resultou e o regresso falhou: a página ficou noutro valor — dizê-lo sempre.
        const stranded=swapped?` A visibilidade ficou temporariamente em «${other}» e tem de ser reposta para «${job.privacy}» antes de guardar.`:'';
        throw inactive(`e não foi possível reescolher a visibilidade «${job.privacy}» (${String(error?.message||error).slice(0,200)}).${stranded}`);
      }
      fresh=await wait(async()=>{let current;try{current=await call('snapshot');}catch{return false;}saveDiag=current;return current.save_enabled&&current.privacy===job.privacy?current:false;},'o botão Guardar habilitar depois de reescolher a visibilidade',10000).catch(()=>{
        throw inactive(`mesmo depois de reescolher a visibilidade «${job.privacy}»`);
      });
    }
    await publishAndConfirm(state,{grace:false,requirePlaylistReadback:true});
    return {video_id:state.video_id,saved:true};
  };
  let resumeAtVisibility=false;
  if(job.resume_preparation){
    // Página única detetada na primeira leitura: salta por completo o vaivém Anterior/Seguinte do wizard.
    let first=null;try{first=await call('snapshot');}catch{}
    if(isSinglePageEdit(first))return await completeSinglePageEdit(first);
    // Atalho da retoma: já no passo Visibilidade com título/descrição/audiência relidos IGUAIS ao
    // lote, regressar a Detalhes só queimaria o prazo (os campos podem nem estar no formulário
    // nesse passo) — segue-se direto para privacidade/Guardar mais abaixo. Só com valores iguais;
    // qualquer diferença mantém o laço Anterior intacto.
    const atVisibilityStep=state=>!!state&&(/visibilidade|visibility/i.test(String(state.current_step_text||''))||/visibilidade|visibility/i.test(String(state.step_active_label||'')));
    const resumeValuesMatch=state=>!!state&&detailFieldsRendered(state)&&guardFieldsEqual(state.title,job.title)&&guardFieldsEqual(state.description,job.description)&&state.audience_not_for_kids===true
      &&(!job.playlist||playlistSelectionMatches(state.playlist_selection_text,job.playlist));
    if(atVisibilityStep(first)&&resumeValuesMatch(first)){
      if(job.settings_validated)await assertValidatedDetailsUnchanged(first);
      resumeAtVisibility=true;
    }
    // Já em Detalhes mesmo com details_ready falso no instante da leitura: passo ativo da
    // navegação «detalhes», ou campo de título presente com o passo-token a dizer Detalhes.
    const onDetails=state=>!!state&&(state.details_ready===true
      ||/detalhes|details/i.test(String(state.current_step_text||''))
      ||/detalhes|details/i.test(String(state.step_active_label||''))
      ||(state.title_field_present===true&&/detalhes|details/i.test(String(state.step_token||''))));
    // Sem formulário (diálogo fechado): não há regresso possível — falha JÁ com retrato,
    // nunca 20 s de espera cega; reabrir/repor é da nova tentativa, nunca deste fluxo.
    const failIfNoForm=state=>{
      if(formAbsent(state))throw new Error(`O formulário deixou de estar presente durante a retoma (diálogo fechado?) e nada foi clicado. ${snapshotSummary(state)}`);
    };
    let resumeDiag=null,resumeError=null;
    const resumeDiagnose=()=>formAbsent(resumeDiag)?null:snapshotSummary(resumeDiag,resumeError);
    for(let step=0;step<4&&!resumeAtVisibility;step++){
      let before=null;
      try{before=await call('snapshot');resumeDiag=before;resumeError=null;}catch(error){resumeError=String(error?.message||error);}
      failIfNoForm(before);
      if(onDetails(before))break;
      // 0.11.14: nunca clicar «Anterior» às cegas: só com rota de regresso clicável na leitura
      // (botão utilizável no ecrã ou item «Detalhes» da navegação, wizard e edição), ou já em
      // Detalhes. Se a etapa ainda está a renderizar, espera-se por essa leitura — com retrato.
      const ready=await wait(async()=>{
        let state;
        try{state=await call('snapshot');resumeError=null;}catch(error){resumeError=String(error?.message||error);return false;}
        resumeDiag=state||resumeDiag;failIfNoForm(state);
        // previous_enabled/current_step_text só existem no adaptador novo: sem esses campos
        // (adaptador/mock antigo) mantém-se o clique direto anterior.
        return onDetails(state)||state.previous_enabled===true||state.previous_clickable===true
          ||(state.edit_form&&state.previous_present===true)
          ||(state.previous_enabled===undefined&&state.current_step_text===undefined)?state:false;
      },'o botão Anterior disponível para regressar a Detalhes',20000,{diagnose:resumeDiagnose});
      if(onDetails(ready))break;
      await call('previous_step');
      await wait(async()=>{
        let state;
        try{state=await call('snapshot');resumeError=null;}catch(error){resumeError=String(error?.message||error);return false;}
        resumeDiag=state;failIfNoForm(state);
        return state.step_token!==ready.step_token||onDetails(state);
      },'o regresso a Detalhes',20000,{diagnose:resumeDiagnose});
    }
    if(job.settings_validated&&!resumeAtVisibility)await assertValidatedDetailsUnchanged(null);
  }
  // Retoma já em Visibilidade com valores iguais (atalho acima): salta preenchimento e Seguintes.
  if(!resumeAtVisibility){
  let fillDiag=null,fillError=null;
  // audience_selected===false sem lançar (clique falhou em silêncio) não é sucesso: a sondagem seguinte volta a chamar fill_details.
  await wait(async()=>{
    try{const result=await call('fill_details',{job});return result?.audience_selected===false?false:result;}
    catch(error){fillError=String(error?.message||error);try{fillDiag=await call('snapshot');}catch{}if(/interface de detalhes|opção de conteúdo/.test(error.message))return false;throw error;}
  },'os campos de título/descrição e audiência',60000,{diagnose:()=>diagnoseWithFields(call,fillDiag,fillError)});
  const initial=await wait(bindVideo,'o ID do vídeo selecionado',60000,{diagnose:bindDiagnose});
  if(callbacks.progress)await callbacks.progress(initial);
  await waitForAudience('a audiência não criada para crianças');
  if(job.playlist){
    // Playlist do jogo: nunca impede o envio; só escolhe uma playlist que já exista.
    await choosePlaylistFlow();
  }
  // Um seletor de playlists ainda aberto cobre o formulário e bloqueia o Seguinte (visto ao vivo
  // na página de edição): fecha-o ou falha já com o retrato da página, nunca uma espera condenada.
  await ensurePlaylistClosed();
  // ~12 sondagens x 300 ms ≈ 3,5 s consecutivas sem formulário: falha já com o retrato, nunca
  // queima os 300 s da espera do Seguinte (forense 14/12: o diálogo sumiu e o ciclo ardeu 300 s cego).
  const FORM_GONE_POLLS=12;
  // O nome da página entra na etapa ("o botão Seguinte em Detalhes"): um erro diz exatamente onde parou.
  const PAGES=['Detalhes','Elementos do vídeo','Verificações','Visibilidade'];
  for(let step=0;step<5;step++){
    if((await call('has_visibility')).visible)break;
    const page=PAGES[step]?` em ${PAGES[step]}`:` (${step+1}.ª vez)`;
    let diagState=null,diagError=null,firstPresentAt=null,formlessPolls=0;
    const before=await wait(async()=>{
      let state;
      try{state=await call('snapshot');diagError=null;}catch(error){diagError=String(error?.message||error);return false;}
      diagState=state;
      if(formAbsent(state)){
        formlessPolls++;
        if(formlessPolls>=FORM_GONE_POLLS)throw new Error(`O formulário deixou de estar presente à espera do botão Seguinte${page} (diálogo fechado?) e nada mais foi clicado. ${snapshotSummary(state)}`);
        return false;
      }
      formlessPolls=0;
      if(state.next_enabled||state.next_clickable===true)return state;
      // Página de edição: o Seguinte presente (mesmo que a leitura de habilitado falhe por o
      // anfitrião Polymer divergir do botão interior), ou um avanço pela navegação de passos
      // quando não há botão Seguinte, é sinal suficiente para tentar o clique — o clique no
      // conteúdo volta a verificar o representante real. No diálogo mantém-se a espera estrita.
      if(state.edit_form&&(state.next_present||state.advance_present)){
        firstPresentAt??=now();
        if(now()-firstPresentAt>=1200)return state;
      }
      return false;
    },'o botão Seguinte'+page,300000,{diagnose:()=>diagnoseWithFields(call,diagState,diagError)}); // 0.11.11: o Studio pode demorar minutos com ficheiros grandes
    // Exatamente UM clique por transição: a confirmação seguinte só observa, nunca volta a clicar.
    try{await call('next_step');}
    catch(error){throw new Error(`${error.message} ${snapshotSummary(diagState,diagError)}`);}
    let stepDiag=before,stepError=null,stepFormlessPolls=0;
    await wait(async()=>{
      let state;
      try{state=await call('snapshot');stepError=null;}catch(error){stepError=String(error?.message||error);return false;}
      stepDiag=state;
      if(formAbsent(state)){
        stepFormlessPolls++;
        if(stepFormlessPolls>=FORM_GONE_POLLS)throw new Error(`O formulário deixou de estar presente depois de Seguinte${page} (diálogo fechado?) com um único clique já feito e nada mais clicado. ${snapshotSummary(state)}`);
        return false;
      }
      stepFormlessPolls=0;
      // step_token pode não mudar se o Studio só mexeu no marcador do passo: step_active_label,
      // o texto do passo, o desaparecimento do Seguinte e o Guardar contam como avanço.
      return state.step_token!==before.step_token
        ||(state.step_active_label&&before.step_active_label&&state.step_active_label!==before.step_active_label)
        ||(state.current_step_text&&before.current_step_text&&state.current_step_text!==before.current_step_text)
        ||(before.next_present===true&&state.next_present===false)
        ||(state.save_present&&!before.save_present)
        ||(state.save_enabled&&!before.save_enabled)
        ||(await call('has_visibility')).visible;
    },'a mudança de etapa depois de Seguinte'+page,20000,{diagnose:()=>snapshotSummary(stepDiag,stepError)});
  }
  } // fim do bloco preenchimento→Seguintes (saltado só pela retoma já em Visibilidade)
  if(!(await call('has_visibility')).visible)throw new Error('Não foi possível chegar a Visibilidade com segurança.');
  // Privacidade do wizard repetida até reler o valor do lote (espelho da página única):
  // um set_privacy de tiro único só abriria a lista se a Visibilidade fosse um dropdown.
  // waitForPrivacy espaça as chamadas depois de abrir/esperar e guarda o último resultado.
  await waitForPrivacy('a privacidade escolhida');
  if(callbacks.settings)await callbacks.settings();
  const state=await wait(bindVideo,'o mesmo ID antes de Guardar',60000,{diagnose:bindDiagnose});
  if(job.allow_publish){
    await publishAndConfirm(state);
  }
  return {video_id:state.video_id,saved:!!job.allow_publish};
}
