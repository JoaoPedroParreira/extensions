import './studio-progress.js';
const {durationSeconds}=globalThis.VideoStudioProgress;

/** Uma consulta de galeria comprova presença visível; nunca fabrica um recibo integral ou uma tentativa de upload. */
export class PresenceTracker {
  constructor(check,clock=Date.now){this.check=check;this.clock=clock;this.first=null;this.last=null;this.count=0;this.fingerprint=null;}
  observe(state){
    if(!state?.matched)return null;
    const check=this.check;
    const base={video_id:check.video_id,channel_id:check.channel_id};
    if(state.ambiguous_video||state.ambiguous_channel||state.video_id!==check.video_id||state.channel_id!==check.channel_id)
      return {...base,state:'review',message:'O vídeo ou canal apresentado é diferente ou ambíguo.'};
    if(state.cancel_available||state.percent!=null||state.phase==='uploading'||['uploaded','processing','processing_queued','processing_delayed'].includes(state.phase))
      return {...base,state:'pending',message:'O mesmo vídeo ainda está a carregar ou processar. Os clips não foram selecionados.'};
    if(state.phase==='failed')return {...base,state:'review',message:'O Studio indica falha neste vídeo.'};
    if(!state.availability_confirmed||!state.row_matched||state.phase!=='complete')
      return {...base,state:'unknown',message:'O ID foi encontrado, mas o Studio não apresentou um estado de disponibilidade reconhecível.'};
    const duration=durationSeconds(state.duration_text);
    if(duration==null||duration<=0||Math.abs(duration-check.duration_seconds)>2||state.privacy!==check.privacy)
      return {...base,state:'review',message:'A duração ou privacidade difere do manifesto deste merge.'};
    const now=this.clock(),fingerprint=JSON.stringify([duration,state.privacy,state.availability_label]);
    if(this.fingerprint!==fingerprint||this.last==null||now<this.last||now-this.last>30000||now-this.first>30000){this.first=now;this.count=0;}
    if(this.last===now)return null;
    this.fingerprint=fingerprint;this.last=now;this.count++;
    if(this.count<2||now-this.first<1000)return null;
    return {...base,state:'available',privacy:state.privacy,duration_seconds:duration,phase:'complete',
      availability_label:state.availability_label,cancel_available:false,observations:this.count,span_ms:now-this.first,
      message:'O mesmo ID está disponível no Studio, com duração e privacidade corretas. Consulta de presença; sem autorização de limpeza.'};
  }
}

/** Percorre só a inspeção protegida, em segundo plano e quando o acompanhamento de uploads está livre. */
export class StudioPresenceVerifier {
  constructor(native,navigator,call,busy,clock=Date.now){
    this.native=native;this.navigator=navigator;this.call=call;this.busy=busy;this.clock=clock;this.running=false;this.context=null;
  }
  async finish(check,result){return this.native.request('presence_result',{check_id:check.id,result});}
  async run(){
    if(this.running||this.busy())return;
    this.running=true;
    try{
      const {checks}=await this.native.request('presence_checks');
      if(!checks?.length){this.context=null;return;}
      const channel=checks[0].channel_id,group=checks.filter(check=>check.channel_id===channel);
      // 0.11.4: outro canal que não o da sessão iniciada não se consegue abrir ("Ups, não tem autorização").
      const account=this.navigator.accountChannel;
      if(account&&channel!==account){
        for(const check of group)await this.finish(check,{state:'unknown',video_id:check.video_id,channel_id:channel,
          message:'Este lote é de outro canal, não do que tem sessão iniciada no Studio; não foi possível confirmar. Nenhum envio foi repetido.'});
        this.context=null;return;
      }
      if(!this.context||this.context.channel!==channel)this.context={channel,refreshed:false,pages:0,trackers:new Map(),page:null,waiting:null};
      const context=this.context;
      const state=await this.navigator.observeVideo(group[0],this.navigator.created,this.call);
      if(!state)return;
      if(!context.refreshed){
        await this.navigator.observeVideo(group[0],this.navigator.created,this.call,{refresh:true,direct:false});
        context.refreshed=true;return;
      }
      const role=this.navigator.safeInspector;
      if(!role?.armed||role.id!==state.tab_id||role.id===this.navigator.created)return;
      const snapshot=await this.call(role.id,'presence_snapshot',{token:role.token,video_ids:group.map(check=>check.video_id)});
      if(!snapshot.ready)return;
      if(snapshot.channel_id!==channel||snapshot.ambiguous_channel)throw new Error('O canal da consulta de presença mudou.');
      if(context.waiting&&snapshot.page_key===context.waiting.key){
        if(this.clock()-context.waiting.at<15000)return;
        throw new Error('A página seguinte do Studio não ficou disponível a tempo.');
      }
      context.waiting=null;
      if(context.page!==snapshot.page_key){context.page=snapshot.page_key;context.pages++;context.trackers.clear();}
      const finished=new Set();let stabilising=false;
      for(const check of group){
        let tracker=context.trackers.get(check.id);
        if(!tracker){tracker=new PresenceTracker(check,this.clock);context.trackers.set(check.id,tracker);}
        const value=snapshot.videos.find(video=>video.video_id===check.video_id||video.requested_video_id===check.video_id);
        const result=tracker.observe(value);
        if(result){await this.finish(check,result);finished.add(check.id);}
        else if(value?.matched)stabilising=true;
      }
      const remaining=group.filter(check=>!finished.has(check.id));
      if(!remaining.length){this.context=null;return;}
      if(stabilising)return;
      if(context.pages<20){
        const next=await this.call(role.id,'next_presence_page',{token:role.token,page_key:snapshot.page_key});
        if(next.advanced){context.waiting={key:snapshot.page_key,at:this.clock()};return;}
      }
      for(const check of remaining)await this.finish(check,{state:'unknown',video_id:check.video_id,channel_id:channel,
        message:'O ID não pôde ser confirmado nas páginas consultadas. Isto não prova que o vídeo esteja ausente. Nenhum envio foi repetido.'});
      this.context=null;
    }catch(error){
      // A fila expira com estado desconhecido se Chrome/login/ponte não responderem; nenhuma tarefa de upload é alterada.
      this.context=null;
      throw error;
    }finally{this.running=false;}
  }
}
