/* Regras de progresso partilhadas pelo worker e pelo content script, sem dependências externas. */
(() => {
  'use strict';
  const normalise=value=>String(value||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/\s+/g,' ').trim();
  const processing=new Set(['processing_queued','processing','processing_delayed','complete']);

  /** Lê a duração apresentada pelo Studio; texto de título/descrição nunca entra nesta conversão. */
  function durationSeconds(value){
    const text=String(value??'').trim();
    if(!/^\d{1,3}:\d{2}(?::\d{2})?$/.test(text))return null;
    const parts=text.split(':').map(Number);
    return parts.slice(1).some(part=>part>59)?null:parts.reduce((sum,part)=>sum*60+part,0);
  }

  /** Uma linha já carregada exige coluna de data, duração e privacidade, sem sinais de transferência/processamento pendente. */
  function availableRow(progress,label,duration,privacy){
    return ['unknown','uploaded','complete'].includes(progress.phase)&&!progress.cancel_available
      &&progress.percent==null&&['uploaded','published'].includes(label)
      &&durationSeconds(duration)>0&&['unlisted','private','public'].includes(privacy);
  }

  /** Distingue a transferência do processamento e mantém 100% com Cancelar na fase de envio. */
  function parseStatus(text,cancelAvailable=false){
    const value=normalise(text);
    const match=value.match(/(?:a carregar|carregando|a enviar|enviando|uploading)[\s.…]*(\d{1,3}(?:[.,]\d+)?)\s*%/)
      ||value.match(/(?:^|\s)(\d{1,3}(?:[.,]\d+)?)\s*%\s*(?:uploaded|carregado)/);
    const number=match?Number(match[1].replace(',','.')):null;
    const percent=number!=null&&number<=100?number:null;
    let phase='unknown';
    if(/(?:processing failed|processing abandoned|upload failed|falha no processamento|processamento (?:falhou|abandonado)|erro de carregamento|carregamento (?:cancelado|falhou))/.test(value))phase='failed';
    else if(cancelAvailable||percent!=null)phase='uploading';
    else if(/(?:o processamento comecara em breve|processing will begin shortly)/.test(value))phase='processing_queued';
    else if(/(?:processamento.*(?:demorar mais|mais tempo).*esperado|processing.*longer than expected)/.test(value))phase='processing_delayed';
    else if(/\b(?:processamento concluido|processing complete)\b/.test(value))phase='complete';
    else if(/\b(?:a processar|processando|processamento (?:(?:para|em) )?(?:sd|hd|4k)|processing(?:\s+(?:(?:to|in|up to) )?(?:sd|hd|4k|\d))|processing up to|ate (?:sd|hd|4k)|(?:sd|hd|4k) processing)\b/.test(value))phase='processing';
    else if(/\b(?:carregamento concluido|envio concluido|upload complete)\b/.test(value))phase='uploaded';
    let eta=null;
    if(phase==='uploading'&&/(?:falta|resta|remaining|left)/.test(value)){
      const units=[...value.matchAll(/(\d+)\s*(horas?|hours?|hrs?|minutos?|minutes?|mins?|segundos?|seconds?|secs?)\b/g)];
      if(units.length)eta=units.reduce((sum,item)=>sum+Number(item[1])*(/^(h)/.test(item[2])?3600:/^(min)/.test(item[2])?60:1),0);
      if(eta!=null&&eta>7*86400)eta=null;
    }
    return {phase,percent,eta_seconds:eta,cancel_available:!!cancelAvailable,
      upload_complete:!cancelAvailable&&(processing.has(phase)||phase==='uploaded'),processing_complete:phase==='complete'};
  }

  /** Confirma o mesmo ID por transição observada ou disponibilidade contextual, sempre em duas leituras estáveis. */
  class UiDeliveryTracker {
    constructor(job){this.job=job;this.previousPercent=null;this.stable=0;this.firstAt=0;this.lastAt=null;this.mode=null;this.checkpoint(job);}
    /** Recupera a prova durável anterior ao reinício, sem inventar uma percentagem que não foi observada. */
    checkpoint(job){
      if(job.video_id!==this.job.video_id||job.channel_id!==this.job.channel_id||job.file_size!==this.job.file_size)return;
      this.job={...this.job,...job};
      if(job.ui_upload_seen&&Number.isFinite(job.ui_percent)&&job.ui_percent>=0&&job.ui_percent<=100)
        this.previousPercent=Math.max(this.previousPercent??0,job.ui_percent);
    }
    observe(state,now=Date.now()){
      if(!state?.matched||state.ambiguous_video||state.video_id!==this.job.video_id||state.channel_id!==this.job.channel_id){this.stable=0;return null;}
      if(state.phase==='uploading'&&state.percent!=null){this.previousPercent=Math.max(this.previousPercent??0,state.percent);this.stable=0;return null;}
      const duration=durationSeconds(state.duration_text);
      const ready=state.availability_confirmed===true&&state.phase==='complete'&&this.job.file_selected===true
        &&this.job.settings_saved===true&&this.job.settings_validated===true&&state.privacy===this.job.privacy
        &&Number.isFinite(this.job.duration_seconds)&&duration>0&&Math.abs(duration-this.job.duration_seconds)<=2
        &&['uploaded','published'].includes(state.availability_label);
      if(state.availability_confirmed===true&&!ready){this.stable=0;return null;}
      if((!ready&&(this.previousPercent==null||!processing.has(state.phase)))||state.cancel_available||!state.row_matched){this.stable=0;return null;}
      const mode=ready?`available:${state.privacy}:${duration}:${state.availability_label}`:'transition';
      if(!this.stable||this.mode!==mode||now-this.firstAt>30000||this.lastAt!=null&&(now-this.lastAt>30000||now<this.lastAt)){
        this.stable=0;this.firstAt=now;
      }
      if(this.stable&&now===this.lastAt)return null;
      this.mode=mode;this.lastAt=now;
      this.stable++;
      if(this.stable<2||now-this.firstAt<1000)return null;
      if(ready)return {source:'studio_ui_available',video_id:state.video_id,channel_id:state.channel_id,file_size:this.job.file_size,
        previous_percent:this.previousPercent,phase:'complete',cancel_available:false,observations:this.stable,
        privacy:state.privacy,duration_seconds:duration,availability_label:state.availability_label,span_ms:now-this.firstAt};
      return {source:'studio_ui_transition',video_id:state.video_id,channel_id:state.channel_id,file_size:this.job.file_size,
        previous_percent:this.previousPercent,phase:state.phase,cancel_available:false,observations:this.stable};
    }
  }
  globalThis.VideoStudioProgress=Object.freeze({parseStatus,UiDeliveryTracker,availableRow,durationSeconds});
})();
