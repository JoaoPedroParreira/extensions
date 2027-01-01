import {waitForStage} from './studio-flow.js';

/** Usa o seletor realmente aberto pelo botão Studio; não adivinha qual input oculto está ativo. */
export async function selectVideoFile(api,tabId,job,page,report=async()=>{}){
  let selected=null,objectId=null;
  const observer=(source,method,params)=>{
    if(source.tabId===tabId&&method==='Page.fileChooserOpened'&&Number.isInteger(params.backendNodeId))selected=params.backendNodeId;
  };
  api.debugger.onEvent.addListener(observer);
  try{
    // report pode ser síncrono (sem .catch): embrulhar numa promessa para uma falha do aviso nunca parar a seleção.
    const step=detail=>Promise.resolve().then(()=>report('transfer_stage',{stage:`Etapa 6/8 – Selecionar o ficheiro no Studio: ${detail}`})).catch(()=>{});
    await step('a procurar o botão Selecionar ficheiros');
    // O domínio Page tem de estar ativo para o Chrome emitir fileChooserOpened.
    await api.debugger.sendCommand({tabId},'Page.enable',{});
    await api.debugger.sendCommand({tabId},'Page.setInterceptFileChooserDialog',{enabled:true});
    // Hotfix: o botão pode demorar a aparecer depois de o diálogo abrir; tenta até 30 s antes de desistir.
    let lastChooseError=null;
    const button=await waitForStage(async()=>{
      try{return await page('choose_file');}
      catch(error){if(/candidatos|não está no ecrã|ainda não está pronta/.test(error.message)){lastChooseError=error;return false;}throw error;}
    },'o botão Selecionar ficheiros',{timeout:30000}).catch(error=>{
      throw lastChooseError?new Error(`${error.message} Último aviso da página: ${lastChooseError.message}`):error;});
    if(!Number.isFinite(button.x)||!Number.isFinite(button.y))throw new Error('O Studio não apresentou um seletor de ficheiros inequívoco.');
    await step('a clicar em Selecionar ficheiros');
    for(const type of ['mousePressed','mouseReleased'])await api.debugger.sendCommand({tabId},'Input.dispatchMouseEvent',{
      type,x:button.x,y:button.y,button:'left',clickCount:1});
    await waitForStage(()=>selected,'a abertura do seletor de ficheiros',{timeout:15000});
    await step('a entregar o ficheiro ao seletor do Chrome');
    const resolved=await api.debugger.sendCommand({tabId},'DOM.resolveNode',{backendNodeId:selected});
    objectId=resolved.object?.objectId;
    if(!objectId)throw new Error('O seletor aberto pelo Studio desapareceu. Nenhum ficheiro foi reenviado.');
    const input=await api.debugger.sendCommand({tabId},'Runtime.callFunctionOn',{objectId,returnByValue:true,
      functionDeclaration:'function(){return {type:this.type,accept:this.accept};}'});
    if(input.result?.value?.type!=='file'||input.result.value.accept&&!/video|mp4/i.test(input.result.value.accept))throw new Error('O seletor aberto não é de vídeo.');
    // 0.11.5: marca durável ANTES de entregar o caminho: se o Chrome largar a página a seguir, a app nunca
    // trata isto como "seleção por confirmar" nem repete sozinha (o Studio pode já ter o vídeo em rascunho).
    await report('selection_dispatched',{file_size:job.file_size,filename:job.filename,message:'Caminho do ficheiro a ser entregue ao seletor do Studio.'});
    await api.debugger.sendCommand({tabId},'DOM.setFileInputFiles',{files:[job.filepath],backendNodeId:selected});
    let seen=null;
    if(objectId){
      const result=await api.debugger.sendCommand({tabId},'Runtime.callFunctionOn',{objectId,returnByValue:true,
        functionDeclaration:'function(){return {files:Array.from(this.files||[],file=>({name:file.name,size:file.size})),connected:this.isConnected};}'});
      seen=result.result?.value;
    }
    const matches=file=>file.name.normalize('NFC')===job.filename.normalize('NFC')&&file.size===job.file_size;
    if(seen?.files?.length&&(!seen.files.every(matches)||seen.files.length!==1))throw new Error('O Chrome recebeu outro nome/tamanho de ficheiro ou não conseguiu ler o vídeo. Não foi repetido o envio.');
    // Leitura válida do input com a lista VAZIA: o Chrome não aceitou o caminho (ficheiro ilegível/
    // removido) — ou o Studio já consumiu e limpou o input. Só uma sondagem curta (3 s) pela receção
    // no Studio; sem ela falha com mensagem clara em vez de 15 s de espera genérica.
    const emptyInput=!!seen&&Array.isArray(seen.files)&&!seen.files.length;
    await step('a confirmar que o Studio recebeu o ficheiro');
    await waitForStage(async()=>{
      const state=await page('selection_probe',{job});
      if(state.files?.length&&!state.files.every(matches))throw new Error('O seletor do Studio apresenta outro ficheiro.');
      return seen?.files?.some(matches)||state.files?.some(matches)||state.details_ready&&state.filename_matches;
    },'a receção do ficheiro pelo Studio',{timeout:emptyInput?3000:15000}).catch(error=>{
      if(emptyInput&&/não confirmou/.test(String(error?.message)))throw new Error('O Chrome não entregou o ficheiro ao seletor do Studio (lista de ficheiros vazia): confirma que o vídeo existe e pode ser lido. Não foi repetido o envio.');
      throw error;
    });
    // waitForStage só devolve com a receção confirmada (senão lança): o aviso sai sempre.
    await report('file_selected',{file_size:job.file_size,filename:job.filename,message:'Ficheiro confirmado no seletor/Detalhes antes de preencher as opções.'});
  }finally{
    await api.debugger.sendCommand({tabId},'Page.setInterceptFileChooserDialog',{enabled:false}).catch(()=>{});
    api.debugger.onEvent.removeListener(observer);
    if(objectId)await api.debugger.sendCommand({tabId},'Runtime.releaseObject',{objectId}).catch(()=>{});
  }
}
