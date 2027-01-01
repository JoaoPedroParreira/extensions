/* Separadores do YouTube Studio: grupo próprio da app, escolha do separador de envio e de observação. */
import {isStudio,CHANNEL} from './core.js';

export const WORKSPACE_TITLE='Video Studio · YouTube';

/** Um separador só "tem um envio" se o próprio diálogo tiver um ficheiro ou um ID.
 *  A página Conteúdo mostra a linha "a carregar" de um envio feito noutro separador:
 *  isso não a torna dona do envio e ela continua a servir para verificação. */
export const ownsUpload=state=>!!state&&(state.has_selected_file||state.upload_dialog&&(state.active_upload||!!state.video_id));
const TAB_LIMIT=3,TAB_WINDOW_MS=3*60*1000,REPAIR_WINDOW_MS=5*60*1000;

/** Mantém as páginas criadas pela app num grupo próprio, respeitando o separador atual da pessoa. */
export class StudioNavigator {
  constructor(api,inspect,event=async()=>{}){
    this.api=api;this.inspect=inspect;this.created=null;this.targeted=false;this.inspector=null;
    // Separadores com um envio a decorrer (dados pelo worker): nunca são navegados, fechados nem trocam de papel.
    this.busy=()=>[];
    this.opening=null;this.grouping=Promise.resolve();this.inspectionOpening=null;
    this.safeInspector=null;this.rolesLoaded=false;
    // O worker marca aqui os separadores cujos content scripts não podem ser injetados (permissão de anfitrião).
    this.rejectedTab=undefined;
    this.event=event;
    // 0.11.4: canal com sessão iniciada no Studio (lido do menu lateral, nunca do endereço). Abrir Conteúdo de
    // outro canal dá "Ups, não tem autorização" (o separador «Ups!» do relatório 4), por isso não se abre.
    this.accountChannel=null;
  }

  /** Erro (sem navegar) quando o canal pedido não é o da sessão iniciada no Chrome. */
  checkAccount(channelId){
    // 0.11.5: o texto não diz "canal"/"ambíguo", para o watch() nunca o confundir com um vídeo ambíguo (error.account).
    if(this.accountChannel&&channelId!==this.accountChannel){
      const error=new Error(`O destino ${channelId} não é o que tem sessão iniciada no Studio (${this.accountChannel}); não abro essa página.`);
      error.account=true;throw error;
    }
  }

  /** Separadores do grupo a mostrar "Ups, não tem autorização" (canal de outro lote) voltam ao início do Studio.
      0.11.5: vai para https://studio.youtube.com/ (a conta da sessão escolhe o canal; um accountChannel errado já
      não dá um ciclo de F5 em «Ups!») e cada separador é reparado no máximo uma vez a cada 5 min. */
  async repairForbidden(){
    let fixed=0;
    this.repairedAt??=new Map();
    for(const tab of await this.workspaceTabs()){
      if(this.isBusy(tab.id))continue;
      if(Date.now()-(this.repairedAt.get(tab.id)||0)<REPAIR_WINDOW_MS)continue;
      let state;try{state=await this.inspect(tab.id);}catch{continue;}
      if(!state?.no_permission)continue;
      this.repairedAt.set(tab.id,Date.now());
      await this.api.tabs.update(tab.id,{url:'https://studio.youtube.com/',autoDiscardable:false});
      if(this.safeInspector?.id===tab.id){this.safeInspector=null;await this.saveRoles();}
      await this.event('verification_refreshed',{tab_id:tab.id,message:`Separador sem autorização (canal ${state.url_channel_id||'de outro lote'}) voltou ao início do Studio da conta com sessão iniciada.`},{id:null}).catch(()=>{});
      fixed++;
    }
    return fixed;
  }

  /** Os papéis sobrevivem ao worker; o token da página impede adotar um ID reciclado depois de reiniciar Chrome. */
  async loadRoles(){
    if(this.rolesLoaded)return;this.rolesLoaded=true;
    const session=this.api.storage?.session;
    if(session){
      this.sessionId=(await session.get('studio_session')).studio_session||crypto.randomUUID();
      await session.set({studio_session:this.sessionId});
    }
    const saved=(await this.api.storage?.local.get('studio_roles'))?.studio_roles;
    if(saved){this.created=saved.upload_tab_id??this.created;this.inspector=saved.inspector_tab_id??this.inspector;this.safeInspector=saved.session_id===this.sessionId?saved.observer||null:null;}
  }

  async saveRoles(){
    if(this.api.storage?.local)await this.api.storage.local.set({studio_roles:{upload_tab_id:this.created,inspector_tab_id:this.inspector,observer:this.safeInspector,session_id:this.sessionId}});
  }

  /** Lê só uma inspeção própria e atualiza apenas depois de provar que a página não foi usada para outra ação. */
  async observeVideo(job,uploadTabId,call,{refresh=false,direct=false}={}){
    await this.loadRoles();
    let role=this.safeInspector;
    const owned=await this.workspaceTabs();
    if(role&&(!owned.some(tab=>tab.id===role.id)||role.id===uploadTabId||role.channel_id!==job.channel_id))role=null;
    if(role?.armed){
      let status;try{status=await call(role.id,'inspection_status');}catch{return null;}
      if(status.token!==role.token||!status.safe){
        // Fix: o separador de verificação é da app; em vez de abrir outro, leva F5 (refreshVerification verifica que não tem envio).
        await this.event('inspection_guard_lost',{tab_id:role.id,message:'Verificação sem token/contexto ou com interação manual; vou atualizá-la (F5) em vez de abrir outro separador.'},job);
        this.inspector=role.id;role=null;this.safeInspector=null;await this.saveRoles();
      }
    }
    if(!role){
      if(this.inspectionOpening)return null;
      // Fix: um só separador de verificação — reutiliza o existente com F5; só cria se não houver nenhum livre.
      this.inspectionOpening=this.refreshVerification(job.channel_id,{excludeTabId:uploadTabId,reason:'acompanhar o envio',skipAccount:true})
        .finally(()=>{this.inspectionOpening=null;});
      await this.inspectionOpening;return null;
    }
    if(!role.armed){
      try{
        const tab=await this.api.tabs.get(role.id);
        if(tab.status==='loading'||tab.pendingUrl||new URL(tab.url).pathname!==role.expected_path)return null;
        const state=await this.inspect(role.id);
        if(state.ambiguous_channel||state.channel_id&&state.channel_id!==job.channel_id)
          throw new Error('O canal da inspeção mudou; é necessária revisão antes de continuar.');
        if(!state.channel_id)return null;
        const armed=await call(role.id,'arm_inspection',{token:role.token});
        if(!armed.safe)return null;
        role.armed=true;role.pending=false;await this.saveRoles();
      }catch(error){
        if(/canal/.test(error.message))throw error;
        if(/não é segura/.test(error.message)){this.inspector=role.id;this.safeInspector=null;await this.saveRoles();}
        return null;
      }
    }
    let state=await call(role.id,'snapshot',{video_id:job.video_id});
    if(state.channel_id!==job.channel_id||state.ambiguous_video)throw new Error('O canal ou o ID da inspeção ficou ambíguo.');
    if(refresh){
      const guard=await call(role.id,'inspection_status');
      if(!guard.safe||guard.token!==role.token)return null;
      const url=direct?`https://studio.youtube.com/video/${job.video_id}/edit`
        :`https://studio.youtube.com/channel/${job.channel_id}/videos/upload?filter=%5B%5D&sort=%7B%22columnType%22%3A%22date%22%2C%22sortOrder%22%3A%22DESCENDING%22%7D`;
      // Esta navegação é só da inspeção recém-criada e protegida, nunca do separador de envio.
      await this.event('inspection_refresh_intent',{tab_id:role.id,message:direct?'A consultar o ID na inspeção protegida.':'A atualizar Conteúdo na inspeção protegida.'},job);
      await this.api.tabs.update(role.id,{url});role.armed=false;role.pending=true;role.expected_path=new URL(url).pathname;
      await this.saveRoles();
      await this.event('inspection_refreshed',{tab_id:role.id,message:'Navegação da inspeção pedida; aguardo o contexto do mesmo vídeo.'},job);
      return null;
    }
    return {...state,tab_id:role.id};
  }

  /** Só reconhece grupos com o nome da app e compostos exclusivamente por páginas Studio. */
  async workspaceGroups(){
    if(!this.api.tabGroups?.query||!this.api.tabs.group)
      throw new Error('Recarrega a extensão atualizada e permite gerir grupos de separadores no Chrome.');
    const groups=await this.api.tabGroups.query({title:WORKSPACE_TITLE});
    const owned=[];
    for(const group of groups){
      if(group.title!==WORKSPACE_TITLE)continue;
      const members=await this.api.tabs.query({groupId:group.id});
      // Páginas fora do Studio (ex.: o vídeo aberto em youtube.com/watch) ficam no grupo sem bloquear nada:
      // workspaceTabs() só devolve separadores do Studio e o travão de createTab impede ciclos de login.
      if(members.some(tab=>isStudio(tab.url)||isStudio(tab.pendingUrl)))owned.push(group);
    }
    return owned;
  }

  /** Serializa a criação do grupo para não gerar dois grupos quando chegam pedidos simultâneos. */
  groupTab(tab){
    const operation=this.grouping.then(async()=>{
      const groups=await this.workspaceGroups();
      // Reaproveita também um grupo com o mesmo título que ficou só com páginas fora do Studio
      // (login, youtube.com/watch): nunca cria um segundo "Video Studio · YouTube" na mesma janela.
      const titled=(await this.api.tabGroups.query({title:WORKSPACE_TITLE})).filter(group=>group.title===WORKSPACE_TITLE);
      const existing=groups.find(group=>group.windowId===tab.windowId)||titled.find(group=>group.windowId===tab.windowId);
      const options={tabIds:[tab.id]};
      if(existing)options.groupId=existing.id;
      const id=await this.api.tabs.group(options);
      if(!existing)await this.api.tabGroups.update(id,{title:WORKSPACE_TITLE,color:'blue'});
      return {...tab,groupId:id};
    });
    this.grouping=operation.catch(()=>{});
    return operation;
  }

  /** A criação fica em segundo plano; não colapsa o grupo escolhido pelo utilizador. */
  async createTab(url,foreground=false){
    await this.workspaceGroups();
    await this.reserveTabSlot();
    const tab=await this.api.tabs.create({url,active:false});
    let grouped;
    try{grouped=await this.groupTab(tab);}
    catch(error){
      // Sem grupo, o separador ficaria órfão e o ciclo seguinte abriria outro: fecha-o já.
      await this.api.tabs.remove(tab.id).catch(()=>{});
      throw error;
    }
    if(foreground)await this.show(grouped);
    return grouped;
  }

  /** Travão contra ciclos: no máximo TAB_LIMIT separadores novos por janela de tempo, mesmo após reiniciar o worker. */
  async reserveTabSlot(){
    const store=this.api.storage?.session||this.api.storage?.local;
    const now=Date.now();
    let recent=(this.tabOpens||[]).filter(at=>now-at<TAB_WINDOW_MS);
    try{if(store)recent=((await store.get('studio_tab_opens'))?.studio_tab_opens||[]).filter(at=>now-at<TAB_WINDOW_MS);}catch{}
    if(recent.length>=TAB_LIMIT){
      throw new Error(`Travão de segurança: já abri ${recent.length} separadores do Studio nos últimos ${Math.round(TAB_WINDOW_MS/60000)} min e não abro mais. Confirma que o Chrome tem sessão iniciada na conta do canal e usa os separadores do grupo Video Studio · YouTube.`);
    }
    recent.push(now);
    this.tabOpens=recent;
    try{await store?.set({studio_tab_opens:recent});}catch{}
  }

  /** Um separador do grupo com endereço oculto é quase sempre o início de sessão da Google. */
  async pendingLogin(){
    const titled=(await this.api.tabGroups.query({title:WORKSPACE_TITLE})).filter(group=>group.title===WORKSPACE_TITLE);
    for(const group of titled){
      const members=await this.api.tabs.query({groupId:group.id});
      if(members.some(tab=>!tab.url&&!tab.pendingUrl))return true;
    }
    return false;
  }

  /** Só uma ação explícita de Abrir Studio pode ativar o separador e expandir o grupo. */
  async show(tab){
    if(Number.isInteger(tab.groupId)&&tab.groupId>=0)
      await this.api.tabGroups.update(tab.groupId,{collapsed:false});
    await this.api.tabs.update(tab.id,{active:true});
    if(this.api.windows?.update&&Number.isInteger(tab.windowId))
      await this.api.windows.update(tab.windowId,{focused:true});
    return tab;
  }

  /** Recupera grupos após reinício do worker; não adota grupos pessoais por conterem o Studio. */
  async workspaceTabs(){
    const groups=await this.workspaceGroups();
    const ids=new Set(groups.map(group=>group.id));
    return (await this.api.tabs.query({url:'https://studio.youtube.com/*'})).filter(tab=>ids.has(tab.groupId));
  }

  /** Só serve um separador vivo: existe, é do Studio, não foi descartado pela Poupança de memória
   *  nem foi rejeitado pelo worker (content scripts sem permissão de anfitrião). */
  alive(tab){
    return !!tab&&!(this.rejectedTab?.(tab))&&(isStudio(tab.url)||isStudio(tab.pendingUrl))
      &&!tab.discarded&&tab.status!=='unloaded';
  }

  /** Separa os separadores do grupo que podem ser usados dos que estão descartados/sem permissão. */
  async usableWorkspaceTabs(){
    return (await this.workspaceTabs()).filter(tab=>this.alive(tab));
  }

  /** URL da página Conteúdo usada pelo separador de verificação (mais recentes primeiro). */
  contentUrl(channelId){
    return `https://studio.youtube.com/channel/${channelId}/videos/upload?filter=%5B%5D&sort=%7B%22columnType%22%3A%22date%22%2C%22sortOrder%22%3A%22DESCENDING%22%7D`;
  }

  /** true se o separador tem um envio a decorrer neste worker. */
  isBusy(id){return id!=null&&this.busy().includes(id);}

  /** Separador de VERIFICAÇÃO único: devolve o atual, ou adota um separador livre do grupo; nunca o de envio.
      Usa Conteúdo numa página do grupo, sem navegar ou fechar o separador que envia o vídeo. */
  async verificationTab({excludeTabId=null}={}){
    await this.loadRoles();
    const owned=await this.workspaceTabs();
    const find=id=>owned.find(tab=>tab.id===id);
    // Um separador descartado, descarregado ou rejeitado pelo worker nunca é adotado: o papel fica livre.
    let changed=false;
    if(this.inspector!=null&&!this.alive(find(this.inspector))){this.inspector=null;changed=true;}
    if(this.safeInspector&&!this.alive(find(this.safeInspector.id))){this.safeInspector=null;changed=true;}
    const usable=tab=>!!tab&&tab.id!==excludeTabId&&tab.id!==this.created&&!this.isBusy(tab.id)&&this.alive(tab);
    let tab=usable(find(this.inspector))?find(this.inspector):usable(find(this.safeInspector?.id))?find(this.safeInspector.id):null;
    tab??=owned.find(usable)??null;
    if((tab?.id??null)!==this.inspector){this.inspector=tab?.id??null;changed=true;}
    if(changed)await this.saveRoles();
    return tab??null;
  }

  /** F5 no separador de verificação (ou cria-o se não existir) e prepara um token novo. Nunca toca num separador com ficheiro/envio. */
  async refreshVerification(channelId,{excludeTabId=null,reason='verificação',skipAccount=false}={}){
    if(!CHANNEL.test(channelId))throw new Error('Canal de verificação inválido.');
    // skipAccount: o envio em curso já confirmou o canal na própria página; a conta lida noutro separador não o trava.
    if(!skipAccount)this.checkAccount(channelId);
    let tab=await this.verificationTab({excludeTabId});
    const url=this.contentUrl(channelId);
    if(tab){
      let state=null;try{state=await this.inspect(tab.id);}catch{}
      if(this.isBusy(tab.id)||ownsUpload(state)){
        // Tem um carregamento: não é recarregado; deixa de ser o separador de verificação.
        this.inspector=null;if(this.safeInspector?.id===tab.id)this.safeInspector=null;tab=null;
      }else{
        // A Poupança de memória do Chrome não descarta o separador da app.
        await this.api.tabs.update(tab.id,{url,autoDiscardable:false});
      }
    }
    if(!tab)tab=await this.createTab(url);
    this.inspector=tab.id;this.inspectorRefreshedAt=Date.now();this.inspectorSilentSince=null;
    this.safeInspector={id:tab.id,token:crypto.randomUUID().replaceAll('-',''),channel_id:channelId,armed:false,pending:true,
      expected_path:`/channel/${channelId}/videos/upload`};
    await this.saveRoles();
    await this.event('verification_refreshed',{tab_id:tab.id,message:`Separador de verificação atualizado (F5): ${reason}.`},{id:null}).catch(()=>{});
    return tab;
  }

  /** Lê Conteúdo no separador de verificação. repair=true permite F5/criar quando ele não serve; false só espera. */
  async inspectChannel(channelId,{excludeTabId=this.created,repair=true}={}){
    if(!CHANNEL.test(channelId))throw new Error('Canal de inspeção inválido.');
    let tab=await this.verificationTab({excludeTabId});
    // Descartado, descarregado ou rejeitado: nunca é inspecionado; com repair, o papel é limpo e a verificação é refeita.
    if(tab&&!this.alive(tab)){
      this.inspector=null;if(this.safeInspector?.id===tab.id)this.safeInspector=null;await this.saveRoles();
      if(!repair)return false;
      tab=null;
    }
    if(tab){
      const onContent=String(tab.url).includes(`/channel/${channelId}/videos/upload`);
      let state=null,silent=false;
      if(onContent&&tab.status!=='loading'){try{state=await this.inspect(tab.id);}catch{silent=true;}}
      // Um diálogo de carregamento VAZIO por cima de Conteúdo não impede ler a lista.
      if(state?.channel_id===channelId&&!ownsUpload(state)&&state.content_ready){
        this.inspectorSilentSince=null;
        return {...state,tab_id:tab.id};
      }
      if(ownsUpload(state)){this.inspector=null;await this.saveRoles();}
      else{
        // Ainda a carregar depois de um F5 recente: só espera.
        if(onContent&&(tab.status==='loading'||Date.now()-(this.inspectorRefreshedAt||0)<20000))return false;
        if(silent){this.inspectorSilentSince??=Date.now();if(Date.now()-this.inspectorSilentSince<20000)return false;}
        else if(onContent&&!state?.content_ready)return false;
        if(!repair)return false; // ex.: verificação navegou para /video/<id>/edit; o ciclo de 5 s não a puxa de volta
      }
    }else if(!repair&&this.inspectionOpening)return false;
    if(!this.inspectionOpening)
      this.inspectionOpening=this.refreshVerification(channelId,{excludeTabId,reason:'não respondia ou não estava em Conteúdo'}).finally(()=>{this.inspectionOpening=null;});
    await this.inspectionOpening;
    return false;
  }

  /** Fecha separadores a mais do grupo (só quando nada está a enviar); mantém o de envio e o de verificação. */
  async closeExtras(keep=[]){
    if(Date.now()-(this.lastCleanup||0)<60000)return 0;
    this.lastCleanup=Date.now();
    const keepIds=new Set([this.created,this.inspector,this.safeInspector?.id,...keep].filter(id=>id!=null));
    let closed=0;
    for(const tab of await this.workspaceTabs()){
      if(keepIds.has(tab.id)||this.isBusy(tab.id))continue;
      if(!this.alive(tab))continue; // descartado/sem permissão: não se inspeciona nem se fecha
      let state;try{state=await this.inspect(tab.id);}catch{continue;} // sem leitura não fecha
      if(state.active_upload||state.has_selected_file||state.upload_dialog&&state.video_id)continue;
      await this.api.tabs.remove(tab.id).then(()=>closed++).catch(()=>{});
    }
    return closed;
  }

  async ensurePair(){
    // Durante um envio os papéis ficam fixos (o separador do envio nunca é trocado nem navegado).
    if(this.busy().length)return;
    await this.loadRoles();
    const owned=await this.workspaceTabs();
    if(!owned.length)return;
    // O separador de envio descartado deixa de ser papel: ensure() pode abrir um novo.
    const created=owned.find(tab=>tab.id===this.created);
    if(created&&!this.alive(created)){this.created=null;this.targeted=false;await this.saveRoles();}
    const usable=owned.filter(tab=>this.alive(tab));
    if(!usable.length)return;
    const upload=usable.find(tab=>tab.id===this.created)
      ||usable.find(tab=>!String(tab.url).includes('/videos/upload'))||usable.find(tab=>tab.id!==this.inspector);
    if(!upload)return;
    let state;try{state=await this.inspect(upload.id);}catch{return;}
    if(!state?.channel_id||state.ambiguous_channel||!this.alive(upload))return;
    this.created=upload.id;this.targeted=true;
    await this.saveRoles();
    await this.inspectChannel(state.channel_id,{excludeTabId:upload.id,repair:false});
  }

  /** Aguarda uploads manuais e reutiliza apenas páginas do grupo; não toca nas páginas pessoais. */
  async ensure(channelId=null,{foreground=false}={}){
    if(channelId&&!CHANNEL.test(channelId))throw new Error('Canal de destino inválido.');
    const owned=await this.workspaceTabs();
    const ids=new Set(owned.map(tab=>tab.id));
    let target=null,other=null;
    for(const tab of await this.api.tabs.query({url:'https://studio.youtube.com/*'})){
      if(!this.alive(tab))continue; // descartado/sem permissão: nunca é inspecionado nem escolhido para enviar
      let snapshot;try{snapshot=await this.inspect(tab.id);}catch{continue;}
      if(snapshot?.channel_id&&!snapshot.ambiguous_channel&&channelId&&snapshot.channel_id!==channelId){other??=snapshot;continue;}
      if(!snapshot?.channel_id||snapshot.ambiguous_channel)continue;
      if(ownsUpload(snapshot)){
        if(foreground&&ids.has(tab.id))await this.show(tab);
        return {waiting:true,reason:'Já existe um carregamento neste canal; vou aguardar.',tab_id:tab.id};
      }
      if(!channelId)channelId=snapshot.channel_id;
      // Fix: papéis por ID — o separador de inspeção (Conteúdo) só serve para enviar se não houver outro no grupo.
      const better=!target||tab.id===this.created&&target.tab.id!==this.created
        ||target.tab.id!==this.created&&(target.tab.id===this.inspector&&tab.id!==this.inspector
          ||target.tab.id!==this.inspector&&tab.id!==this.inspector&&String(target.tab.url).includes('/videos/upload')&&!String(tab.url).includes('/videos/upload'));
      if(ids.has(tab.id)&&better&&this.alive(tab))target={tab,snapshot};
    }
    if(target){
      this.created=target.tab.id;this.targeted=true;
      await this.saveRoles();
      if(foreground)await this.show(target.tab);
      return {tab_id:target.tab.id,snapshot:target.snapshot};
    }
    // Usa sempre a conta com sessão iniciada no Chrome: nunca força o endereço de outro canal.
    if(other)return {waiting:true,other_channel:true,observed:{channel_id:other.channel_id,channel_name:other.channel_name},
      reason:`O Chrome está no canal ${other.channel_name||other.channel_id}, mas este lote foi criado para o canal ${channelId}. Na app, carrega em "Reconhecer canal" e cria o lote de novo para este canal.`};
    if(this.created){
      try{
        const tab=await this.api.tabs.get(this.created);
        // Não recupera uma página retirada do grupo ou navegada para outro site pela pessoa.
        if(ids.has(tab.id)&&(isStudio(tab.url)||isStudio(tab.pendingUrl))&&this.alive(tab)){
          // Uma página /channel/<outro canal> dá "não tem autorização": volta uma vez ao Studio da conta atual.
          if(!this.targeted&&!this.isBusy(tab.id)&&tab.status==='complete'&&/^\/channel\/UC/.test(new URL(tab.url).pathname)){
            this.targeted=true;await this.api.tabs.update(tab.id,{url:'https://studio.youtube.com/'});
          }
          if(foreground)await this.show(tab);
          return {waiting:true,tab_id:tab.id,reason:'A aguardar a página e o canal no grupo Video Studio · YouTube. Se surgir login, conclui-o no Chrome.'};
        }
        // Descartado pela Poupança de memória: um único F5 revive-o; nunca é escolhido como alvo de envio.
        // Um separador rejeitado pelo worker (sem permissão de anfitrião) não é recarregado: o papel fica livre.
        if(ids.has(tab.id)&&(isStudio(tab.url)||isStudio(tab.pendingUrl))&&(tab.discarded||tab.status==='unloaded')
          &&!(this.rejectedTab?.(tab))&&!this.busy().length){
          try{
            await this.api.tabs.reload(tab.id);
            if(foreground)await this.show(tab);
            return {waiting:true,tab_id:tab.id,reason:'A página do Studio foi descartada pelo Chrome; a reativá-la para continuar.'};
          }catch{}
        }
        this.created=null;this.targeted=false;
      }catch{this.created=null;this.targeted=false;}
    }
    if(!this.opening&&await this.pendingLogin())
      return {waiting:true,reason:'O grupo Video Studio · YouTube tem um início de sessão aberto. Conclui o login no Chrome; não abri outro separador.'};
    if(!this.opening){
      const url='https://studio.youtube.com/';
      this.opening=this.createTab(url).then(tab=>{this.created=tab.id;this.targeted=true;return tab;}).finally(()=>{this.opening=null;});
    }
    const tab=await this.opening;
    if(foreground)await this.show(tab);
    return {waiting:true,tab_id:tab.id,reason:'A abrir o Studio no grupo Video Studio · YouTube, em segundo plano…'};
  }
}
