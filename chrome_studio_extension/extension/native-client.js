/* Cliente da ponte Native Messaging (host da app): «hello» com capacidades, pedidos com prazo,
   limite de tamanho e fila de eventos que sobrevive a quedas da ponte. */
import {HOST,VERSION,safeMessage,explainError} from './core.js';

// 0.11.7: o prazo de resposta é maior do que a espera da ponte por uma base ocupada (Python 20 s, Rust ~26 s).
export const REQUEST_TIMEOUT_MS=45000;
// Limite do protocolo da ponte (512 KB): um pedido maior fecharia a ponte e ficava a bloquear a fila para sempre.
export const MAX_REQUEST_BYTES=480*1024;
// Um evento que a ponte recusa sempre com um erro "repetível" não bloqueia a fila para sempre.
export const MAX_EVENT_TRIES=5;
const MAX_REJECTED=100;

/** Mantém a ponte e uma fila persistente de eventos; reconectar não volta a selecionar um ficheiro. */
export class NativeClient {
  constructor(api, onChange=()=>{}, hooks={}) {
    this.api=api; this.onChange=onChange; this.hooks=hooks; this.port=null; this.info=null; this.pending=new Map();
    this.connecting=null; this.flushing=null; this.hello=null; this.storageChain=Promise.resolve(); this.lastError='';
  }

  /** Uma identidade local estável permite reentregar recibos após o host reiniciar. */
  async clientId() {
    const data=await this.api.storage.local.get('bridge_client_id');
    if (data.bridge_client_id) return data.bridge_client_id;
    const id=crypto.randomUUID().replaceAll('-','');
    await this.api.storage.local.set({bridge_client_id:id}); return id;
  }

  /** Conecta e valida o protocolo; não há comandos de envio associados à ligação inicial. */
  connect() {
    if (this.info && this.port) return Promise.resolve(this.info);
    if (this.connecting) return this.connecting;
    this.connecting=this._connect().finally(()=>{this.connecting=null;});
    return this.connecting;
  }

  /** Instala primeiro os listeners, para não perder a primeira resposta do processo nativo. */
  async _connect() {
    const id=await this.clientId();
    const port=this.api.runtime.connectNative(HOST); this.port=port;
    port.onMessage.addListener(message=>{
      const waiting=this.pending.get(message?.id); if (!waiting) return;
      clearTimeout(waiting.timer);this.pending.delete(message.id);
      if(message.ok)waiting.resolve(message.result);
      else {const error=new Error(safeMessage(message.error||'A ponte recusou o pedido sem explicar o motivo.'));error.retryable=message.retryable!==false;error.answered=true;waiting.reject(error);}
    });
    port.onDisconnect.addListener(()=>{
      const message=this.api.runtime.lastError?.message || 'A ponte local foi desligada.';
      if (this.port!==port) return;
      // 0.11.7: o motivo técnico do Chrome ("Native host has exited"…) passa a ter explicação em português.
      const explained=explainError(message);
      this.port=null;this.info=null;this.lastError=explained===safeMessage(message)?explained:`${explained} (${safeMessage(message)})`;
      this.lastDisconnect={message:safeMessage(message),at:Date.now()};
      for (const item of this.pending.values()) {clearTimeout(item.timer);item.reject(new Error(safeMessage(message)+' A tarefa foi conservada.'));}
      this.pending.clear();this.onChange();
    });
    try {
      const info=await this.raw('hello',{protocol:1,client_id:id,client_version:VERSION,extension_version:globalThis.chrome?.runtime?.getManifest?.()?.version||''});
      // 0.11.6: guarda a resposta mesmo quando é incompatível (extension_expected permite a autoatualização);
      // this.info continua vazio, por isso nenhuma ação é feita enquanto as versões não coincidirem.
      this.hello=info&&typeof info==='object'?{...info}:null;
      if (!this.hello) throw new Error('A ponte respondeu à ligação com dados inválidos.');
      if (info.protocol!==1) throw new Error('A ponte usa uma versão incompatível.');
      if(info.version!==VERSION||info.write_compatible!==true||!info.capabilities?.includes('observation_fencing'))
        throw new Error('A ponte e a extensão precisam da mesma atualização. Termina o carregamento em curso antes de recarregar a extensão.');
      this.info=info;this.lastError='';this.onChange();return info;
    } catch(error) {
      this.lastError=safeMessage(error);if (this.port===port) {this.port=null;this.info=null;}port.disconnect();this.onChange();throw error;
    }
  }

  /** Cada comando tem um ID e prazo; perder uma resposta nunca significa repetir uma ação na página. */
  raw(command,args={}) {
    return new Promise((resolve,reject)=>{
      if (!this.port) {reject(new Error('A ponte local não está ligada.'));return;}
      const id=crypto.randomUUID();
      // 0.11.7: um pedido demasiado grande (ou que nem se consegue serializar) nunca chega à ponte nem a fecha.
      let size=0;
      try{size=new TextEncoder().encode(JSON.stringify({id,command,args})).length;}
      catch(error){reject(Object.assign(new Error(`O pedido «${command}» não pôde ser preparado para a ponte (${safeMessage(error)}).`),{retryable:false,local:true}));return;}
      if(size>MAX_REQUEST_BYTES){reject(Object.assign(new Error(`O pedido «${command}» é demasiado grande para a ponte (${Math.ceil(size/1024)} KB); não foi enviado.`),{retryable:false,local:true}));return;}
      const timer=setTimeout(()=>{this.pending.delete(id);reject(Object.assign(new Error('A ponte não confirmou a gravação a tempo. Revê o estado antes de repetir.'),{timeout:true}));},REQUEST_TIMEOUT_MS);
      this.pending.set(id,{resolve,reject,timer});
      try {this.port.postMessage({id,command,args});} catch(error) {clearTimeout(timer);this.pending.delete(id);reject(error);}
    });
  }

  /** Os pedidos de leitura também reestabelecem a ponte quando esta já está disponível. */
  async request(command,args={}) {await this.connect();return this.raw(command,args);}

  /** Serializa escritas em chrome.storage.local para não perder eventos que cheguem em simultâneo. */
  changeOutbox(action) {
    const operation=this.storageChain.catch(()=>{}).then(async()=>{
      const state=await this.api.storage.local.get('bridge_outbox');
      const items=state.bridge_outbox || [];const result=action(items);
      await this.api.storage.local.set({bridge_outbox:items});return result;
    });
    this.storageChain=operation;return operation;
  }

  /** Grava antes de enviar; um recibo crítico só desaparece da fila depois do ACK durável do host. */
  async report(jobId,kind,payload) {
    // 0.11.7: textos longos são cortados (a ponte guarda no máximo 1500 caracteres) para nenhum evento exceder o protocolo.
    const trimmed={...payload};
    for(const key of ['message','reason','stage'])if(typeof trimmed[key]==='string'&&trimmed[key].length>1500)trimmed[key]=trimmed[key].slice(0,1500);
    const event={job_id:jobId,kind,payload:trimmed,event_id:crypto.randomUUID().replaceAll('-','')};
    await this.changeOutbox(items=>{
      if (kind==='upload_progress') {
        const last=items.at(-1);
        if (last?.job_id===jobId && last.kind===kind) items.pop();
      }
      if (items.length>=500) throw new Error('A fila local de relatórios está cheia. Não serão iniciadas mais operações.');
      items.push(event);
    });
    try{
      do {
        await this.flush();
        const state=await this.api.storage.local.get('bridge_outbox');
        if (!(state.bridge_outbox || []).some(item=>item.event_id===event.event_id)) return event.event_id;
      } while (true);
    }catch(error){
      // Quem pediu pode retirar este evento da fila (p. ex. selection_dispatched que nunca chegou a ser entregue).
      // A fila é partilhada: o erro pode ser de OUTRO evento (a cabeça da fila). Cada chamador recebe a sua cópia,
      // com o próprio eventId e `ownRefusal` a dizer se a recusa foi mesmo deste evento.
      if(!error||typeof error!=='object')throw error;
      const own=Object.assign(new Error(error.message??safeMessage(error)),error,{eventId:event.event_id,cause:error});
      if(error.refusedEventId)own.ownRefusal=error.refusedEventId===event.event_id;
      throw own;
    }
  }

  /** 0.11.7: retira um evento ainda por entregar (devolve true se ainda estava na fila local). */
  withdraw(eventId) {
    return this.changeOutbox(items=>{
      const index=items.findIndex(item=>item.event_id===eventId);
      if(index<0)return false;
      items.splice(index,1);return true;
    });
  }

  /** Move um evento para a lista de recusados (no máximo 100 guardados) e avisa quem regista erros. */
  async reject(event,error) {
    const saved=await this.api.storage.local.get('bridge_rejected_events');
    const rejected=(saved.bridge_rejected_events||[]).slice(-(MAX_REJECTED-1));
    rejected.push({...event,rejection:safeMessage(error),at:new Date().toISOString()});
    await this.api.storage.local.set({bridge_rejected_events:rejected});
    await this.changeOutbox(items=>{if(items[0]?.event_id===event.event_id)items.shift();});
    try{this.hooks.rejected?.(event,error);}catch{}
  }

  /** Reentrega eventos com o mesmo ID; o SQLite deduplica-os mesmo se o ACK anterior se perdeu. */
  flush() {
    if (this.flushing) return this.flushing;
    this.flushing=this._flush().finally(()=>{this.flushing=null;});return this.flushing;
  }

  async _flush() {
    await this.connect();
    while (true) {
      await this.storageChain;
      const state=await this.api.storage.local.get('bridge_outbox');const event=(state.bridge_outbox || [])[0];
      if (!event) return;
      if(event.retry_at&&Date.now()<event.retry_at)
        throw Object.assign(new Error(`A ponte recusou o relatório «${event.kind}» ${event.tries} vez(es); nova tentativa dentro de ${Math.ceil((event.retry_at-Date.now())/1000)} s.`),{retryable:true,backoff:true});
      try {await this.raw('report',{job_id:event.job_id,kind:event.kind,payload:event.payload,event_id:event.event_id});}
      catch(error){
        // Identifica o evento a que a resposta diz respeito (pode não ser o de quem chamou report()).
        if(error&&typeof error==='object')try{error.refusedEventId=event.event_id;}catch{}
        if(error.retryable===false){
          // A recusa definitiva fica guardada localmente, mas não bloqueia para sempre recibos futuros.
          await this.reject(event,error);
        }else if(error.answered&&!/ocupada|locked|busy/i.test(safeMessage(error))){
          // 0.11.7: a ponte respondeu com um erro "repetível" (p. ex. ficheiro em falta numa ponte antiga):
          // até 5 tentativas com espera crescente (1, 2, 4, 8 s); depois passa para os recusados e não bloqueia os seguintes.
          const tries=(event.tries||0)+1;
          if(tries>=MAX_EVENT_TRIES)await this.reject(event,Object.assign(new Error(`${safeMessage(error)} (recusado ${tries} vezes; posto de parte)`),{retryable:false}));
          else await this.changeOutbox(items=>{if(items[0]?.event_id===event.event_id)Object.assign(items[0],{tries,retry_at:Date.now()+1000*2**(tries-1)});});
        }
        throw error; // Nunca deixa avançar o passo de interface cujo evento crítico foi recusado.
      }
      await this.changeOutbox(items=>{if (items[0]?.event_id===event.event_id) items.shift();});
    }
  }
}
