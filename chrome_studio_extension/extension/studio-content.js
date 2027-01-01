/* Adaptador conservador da interface: uma estrutura desconhecida pára o fluxo em vez de clicar ao acaso. */
(() => {
  'use strict';
  // Fix: a extensão pode reinjetar este script (após recarregar/atualizar); nunca registar duas vezes.
  // 0.11.6: um adaptador de uma versão anterior é substituído (o ouvinte antigo, se conhecido, é retirado).
  const CONTENT_VERSION = 18; // 17: X «Guardar e fechar» fora de save_enabled/save_present, confirmação pós-clique com duas leituras (after_click), progresso só por nós de estado; 9: saveIntent/rereadProof sobrevivem à reinjeção via globalThis.__vsSaveState e o retorno same-version volta a registar o ouvinte guardado; 7: shadow-safe innermostComposed em dropdowns/playlists, audiência pelo resumo antes de rádios ambíguos, fillDetails com [campos-edicao] antes da audiência e commit pós-CDP; 6: campos da página de edição — contenteditable Polymer via execCommand (CDP só no worker), placeholders PT/EN, dump de candidatos, sub-sinais do formulário; 5: pesquisa em Conteúdo pelo marcador, página de edição de página única (dropdown de visibilidade, seleção de playlist) e prova de releitura sem Guardar
  if ((globalThis.VideoStudioContent?.contentVersion || 0) >= CONTENT_VERSION) {
    // Reinjeção da mesma versão (reload da extensão): um contexto invalidado pode ter perdido o registo
    // do ouvinte, mas a closure e o estado continuam vivos — regista-se outra vez o guardado (sem duplicar)
    // em vez de sair antes de qualquer registo. studio-progress.js capturou as funções na carga e não é
    // religado aqui: reinjeção completa continua a precisar de bump de versão ou recarga da página.
    try {
      const listener=globalThis.VideoStudioContentListener;
      if(listener&&globalThis.chrome?.runtime?.onMessage){
        try{globalThis.chrome.runtime.onMessage.removeListener(listener);}catch{}
        globalThis.chrome.runtime.onMessage.addListener(listener);
      }
    } catch {}
    return;
  }
  try { if (globalThis.VideoStudioContentListener) chrome.runtime.onMessage.removeListener(globalThis.VideoStudioContentListener); } catch {}
  try { globalThis.VideoStudioContent?.guardForeignFrames?.(false); } catch {}
  const normalise = value => String(value ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[’']/g,'').replace(/\s+/g,' ').trim();
  // Rótulos dos botões do formulário (uma só fonte para snapshot, clique e diagnóstico).
  const SAVE_LABELS=['Guardar','Save','Publicar','Publish','Guardar alterações','Save changes'];
  const NEXT_LABELS=['Seguinte','Next','Próximo','Próxima','Continuar','Continue'];
  const BACK_LABELS=['Anterior','Back','Previous'];
  let createRequested=false, uploadRequested=false, requestedAt=0;
  const RETRY_CLICK_MS=5000; // hotfix: um clique que não abriu o menu/diálogo volta a ser tentado
  // Reinjeção a meio da confirmação (reload/recarga do adaptador sem navegar) criaria outra closure e
  // perderia estas variáveis: ficam também em globalThis.__vsSaveState e são repostas aqui.
  let saveIntent=globalThis.__vsSaveState?.saveIntent||null;
  let rereadProof=globalThis.__vsSaveState?.rereadProof||null; // página única já guardada, provada por releitura completa (sem clique em Guardar)
  const stashSaveState=()=>{try{globalThis.__vsSaveState={saveIntent,rereadProof};}catch{}};
  let inspectionToken=null,inspectionTouched=false;
  let manualOptionsChanged=false;
  let selfEditUntil=0; // janela da NOSSA inserção (execCommand/CDP são trusted e não podem parecer edição manual)
  // Uma interação da pessoa retira a permissão de atualizar esta página automaticamente.
  for(const event of ['click','change','keydown'])document.addEventListener(event,value=>{if(value.isTrusted)inspectionTouched=true;},true);
  // O preenchimento da extensão dispara eventos sintéticos; edições humanas dos campos fazem pausar ações futuras.
  for(const event of ['input','change'])document.addEventListener(event,value=>{
    if(Date.now()<=selfEditUntil)return;
    let scope=null;try{scope=formScope();}catch{}
    if(!value.isTrusted||!scope)return;
    const path=value.composedPath();
    if(path.some(node=>node.matches?.('input[type="file"]')))return;
    if(path.some(node=>node.matches?.('textarea,input,[contenteditable="true"],[role="radio"]')))manualOptionsChanged=true;
  },true);

  /** Só arma páginas novas de inspeção; um token perdido por navegação nunca é reconstruído por adivinhação. */
  function armInspection(token){
    if(!/^[a-f0-9]{32}$/.test(token)||inspectionTouched||formPresent()||saveIntent
        ||query('input[type="file"]').some(input=>input.files?.length))throw new Error('Esta aba não é segura para atualização automática.');
    inspectionToken=token;return inspectionStatus();
  }

  /** Uma linha A carregar não prova transferência local; a autorização depende também da origem da aba e do token. */
  function inspectionStatus(){
    return {token:inspectionToken,safe:!!inspectionToken&&!inspectionTouched&&!saveIntent&&!formPresent()
      &&!query('input[type="file"]').some(input=>input.files?.length)};
  }
  const {parseStatus,availableRow,durationSeconds}=globalThis.VideoStudioProgress;

  /** Pesquisa também shadow roots abertos, sem ler variáveis privadas ou credenciais da página. */
  function roots(scope = document) {
    const found = [scope];
    if (scope.shadowRoot) found.push(scope.shadowRoot);
    for (let index=0; index<found.length; index++) {
      for (const element of found[index].querySelectorAll('*')) if (element.shadowRoot) found.push(element.shadowRoot);
      if (found.length > 1000) throw new Error('A página é demasiado complexa para este adaptador.');
    }
    return found;
  }

  /** Elimina resultados repetidos quando um elemento é alcançado por mais de um seletor. */
  function query(selector, scope = document) {
    return [...new Set(roots(scope).flatMap(root => [...root.querySelectorAll(selector)]))];
  }

  /** Só permite ações sobre controlos apresentados e utilizáveis. */
  function visible(element) {
    return !!element && !element.hidden && element.getAttribute('aria-hidden') !== 'true'
      && getComputedStyle(element).visibility!=='hidden' && element.getClientRects().length > 0;
  }

  /** Evita confundir uma etapa deslocada para fora do ecrã com a etapa atualmente apresentada. */
  function onScreen(element){
    if(!visible(element))return false;
    const rect=element.getBoundingClientRect();
    return rect.right>0&&rect.left<innerWidth&&rect.bottom>0&&rect.top<innerHeight;
  }

  /** Exige um único alvo, para não confundir dois diálogos, canais ou botões com o mesmo nome. */
  function unique(elements, description) {
    const matches = [...new Set(elements)].filter(visible);
    if (matches.length !== 1) throw new Error(`Não foi possível identificar ${description} com segurança (${matches.length} candidatos).`);
    return matches[0];
  }

  /** Localiza apenas o diálogo de carregamento e não outras janelas de edição. */
  function uploadDialog(required = false) {
    const dialogs = query('ytcp-uploads-dialog, [data-vs-upload-dialog]').filter(visible);
    if (!dialogs.length && !required) return null;
    return unique(dialogs,'o diálogo de carregamento');
  }

  /** 0.11.14: na página /video/ID/edit o formulário é a própria página (não há ytcp-uploads-dialog).
      Só conta como formulário do rascunho com ID válido no endereço e sinais do editor na página:
      campos de Detalhes, ou audiência/visibilidade/botões de passo visíveis. */
  function editForm() {
    const match=location.pathname.match(/^\/video\/([^/]+)\/edit(?:\/|$)/);
    const id=match?.[1];
    if(!id||!/^[A-Za-z0-9_-]{11}$/.test(id))return null;
    const titleFieldPresent=!!textField('title-textarea',document),descriptionFieldPresent=!!textField('description-textarea',document);
    const hasDetails=titleFieldPresent&&descriptionFieldPresent;
    // Com uma folha modal aberta (ex.: seletor de playlists) os campos podem deixar de
    // contar como visíveis; os campos presentes no DOM continuam a provar o editor.
    const hasDetailsDom=query('#title-textarea',document).length>0&&query('#description-textarea',document).length>0;
    const hasStepControls=audienceChoices(document).length>0
      ||query('[name="UNLISTED"],[value="UNLISTED"]',document).some(visible)
      ||(()=>{try{return privacyDropdownTrigger(document).length===1;}catch{return false;}})()
      ||query('#next-button,#done-button',document).some(element=>presentControl(element));
    if(!hasDetails&&!hasStepControls&&!hasDetailsDom)return null;
    // Sub-sinais expostos no snapshot: um «0 formulários» passa a dizer exatamente o que faltou renderizar.
    return {id,hasDetails,hasStepControls,hasDetailsDom,titleFieldPresent,descriptionFieldPresent};
  }

  /** Âmbito do formulário a preencher: diálogo de carregamento OU página de edição do mesmo vídeo.
      No fluxo de upload um diálogo ambíguo continua a falhar; na página de edição usa-se a página. */
  function formScope(required = false) {
    let dialog=null;
    try{dialog=uploadDialog();}catch(error){if(!editForm())throw error;}
    if(dialog)return dialog;
    if(editForm())return document;
    if(required)uploadDialog(true); // lança o erro habitual de candidatos
    return null;
  }

  /** Verdadeiro se há formulário (diálogo ou página de edição); ambiguidade conta como presente. */
  function formPresent() {
    try{return !!formScope();}catch{return true;}
  }

  /** Extrai um ID a partir de um link reconhecido, sem aceitar um domínio parecido. */
  function videoId(url) {
    try {
      const parsed = new URL(url,location.href);
      const id = parsed.origin === 'https://youtu.be' ? parsed.pathname.slice(1).split('/')[0]
        : parsed.origin === 'https://studio.youtube.com' ? parsed.pathname.match(/^\/video\/([^/]+)/)?.[1]
        : ['https://www.youtube.com','https://youtube.com'].includes(parsed.origin) ? parsed.searchParams.get('v') : null;
      return /^[A-Za-z0-9_-]{11}$/.test(id || '') ? id : null;
    } catch { return null; }
  }

  /** Confere o canal pela navegação visível e pelo URL, mantendo ambiguidades explícitas. */
  function channel() {
    const ids = new Set(), account = new Set();
    const path = location.pathname.match(/^\/channel\/(UC[A-Za-z0-9_-]{22})(?:\/|$)/)?.[1];
    for (const navigation of query('ytcp-navigation-drawer, ytcp-entity-card, [data-vs-channel-navigation]')) {
      for (const link of query('a[href]',navigation)) {
        const id = new URL(link.href,location.href).pathname.match(/^\/channel\/(UC[A-Za-z0-9_-]{22})(?:\/|$)/)?.[1];
        if (id && visible(link)) account.add(id);
      }
    }
    // 0.11.4: a página "Ups, não tem autorização" de outro canal tem esse canal no endereço, mas não é o da sessão.
    const forbidden = noPermission();
    if (path && !forbidden) ids.add(path);
    for (const id of account) ids.add(id);
    // Gaveta recolhida na página de edição: as ligações do canal continuam no DOM (invisíveis).
    // Só contam se NÃO houver outra evidência de canal e convergirem num único ID — na dúvida, null.
    let domChannel = null;
    if (!ids.size && !forbidden) {
      const anywhere = new Set();
      for (const link of query('a[href]', document)) {
        const id = new URL(link.href, location.href).pathname.match(/^\/channel\/(UC[A-Za-z0-9_-]{22})(?:\/|$)/)?.[1];
        if (id) anywhere.add(id);
      }
      if (anywhere.size === 1) { domChannel = [...anywhere][0]; ids.add(domChannel); }
    }
    const name = query('#entity-name, #channel-name, [data-vs-channel-name]').find(visible)?.textContent?.trim().slice(0,120) || '';
    return {channel_id:ids.size===1?[...ids][0]:null,ambiguous_channel:ids.size>1,channel_name:name,
      account_channel_id:account.size===1?[...account][0]:(domChannel&&!account.size?domChannel:null),no_permission:forbidden,url_channel_id:path||null};
  }

  /** Página de erro do Studio para um canal a que esta conta não tem acesso ("Ups, não tem autorização…"). */
  function noPermission() {
    // Barato primeiro: o título "Ups!"/"Oops" ou a falta do menu lateral; só depois se lê o texto da página.
    if (!/^(ups|oops)\b/.test(normalise(document.title)) && query('ytcp-navigation-drawer').some(visible)) return false;
    const text = normalise((document.body?.innerText || '').slice(0,3000));
    return /nao tem (autorizacao|permissao)|nao tens (autorizacao|permissao)|you dont have permission|you do not have permission/.test(text);
  }

  /** Outras extensões que puseram janelas embutidas (iframes) ou menus na página do Studio.
      Um iframe chrome-extension:// de outra extensão faz o Chrome largar o acompanhamento (target_closed). */
  const KNOWN_EXTENSIONS = {hdokiejnpimakedhajhdlcegeplioahd:'LastPass',ghmbeldphafepmbegfdlkpapadhbakde:'Proton Pass',
    aeblfdkhhhdcdjpifhhbdiojplfjncoa:'1Password',nngceckbapebfimnlniiiahkandclblb:'Bitwarden',
    fdjamakpfbbddfjaooikfcpapjohcfmg:'Dashlane',kbfnbcaeplbcioakkpcpgfkobkghlhen:'Grammarly'};
  const EXTENSION_MARKERS = [
    ['LastPass','[data-lastpass-root],[data-lastpass-icon-root],[data-lastpass-infield],div[id^="__lpform_"]'],
    ['Proton Pass','protonpass-root,protonpass-control,[data-protonpass-role],[data-protonpass-base-css]'],
    ['1Password','com-1password-button,com-1password-menu,com-1password-notification'],
    ['Bitwarden','bit-inline-menu,bitwarden-inline-menu-button,bitwarden-inline-menu-list'],
    ['Grammarly','grammarly-extension,grammarly-desktop-integration'],
  ];
  const FRAME_SELECTOR = 'iframe[src^="chrome-extension://"],embed[src^="chrome-extension://"],object[data^="chrome-extension://"]';
  const OTHER_SELECTOR = [FRAME_SELECTOR, ...EXTENSION_MARKERS.map(([, selector]) => selector)].join(',');
  function otherExtensions() {
    const found = new Map();
    try {
      for (const element of query(OTHER_SELECTOR)) {      // uma só passagem pela página (é lida a cada snapshot)
        if (element.matches(FRAME_SELECTOR)) {
          const id = String(element.getAttribute('src') || element.getAttribute('data') || '').match(/^chrome-extension:\/\/([a-p]{32})/)?.[1];
          if (id && id !== globalThis.chrome?.runtime?.id) found.set(KNOWN_EXTENSIONS[id] || `extensão ${id}`, true);
          continue;
        }
        const name = EXTENSION_MARKERS.find(([, selector]) => element.matches(selector))?.[0];
        if (name && !found.has(name)) found.set(name, false);
      }
    } catch {}
    return [...found].slice(0,6).map(([name, frame]) => frame ? `${name} (janela embutida)` : name);
  }

  /** 0.11.5: guarda contra janelas embutidas de OUTRAS extensões (LastPass, Proton Pass…) na página do envio.
      Com uma delas presente o Chrome recusa ou larga o acompanhamento (chrome.debugger), por isso, só enquanto a
      extensão escolhe o ficheiro, são retiradas logo que aparecem — também dentro de shadow roots abertos ou fechados. */
  let frameGuard=null;
  function foreignExtension(element){
    if(!element?.matches?.('iframe,embed,object'))return null;
    const id=String(element.getAttribute('src')||element.getAttribute('data')||'').trim().match(/^chrome-extension:\/\/([a-p]{32})/i)?.[1]?.toLowerCase();
    return id&&id!==globalThis.chrome?.runtime?.id?id:null;
  }
  function shadowOf(element){
    if(element.shadowRoot)return element.shadowRoot;
    try{return globalThis.chrome?.dom?.openOrClosedShadowRoot?.(element)||null;}catch{return null;}
  }
  /** Percorre a subárvore (e as shadow roots que encontrar), retira as janelas alheias e vigia as shadow roots novas. */
  function sweepFrames(scope){
    const removed=[],pending=[scope],seen=new Set();
    while(pending.length&&seen.size<2000){
      const root=pending.pop();if(!root||seen.has(root))continue;seen.add(root);
      if(root!==document&&root.nodeType===1){
        const id=foreignExtension(root);
        if(id){root.remove();removed.push(KNOWN_EXTENSIONS[id]||`extensão ${id}`);continue;}
        const own=shadowOf(root);if(own)pending.push(own);
      }
      if(!root.querySelectorAll)continue;
      if(root.nodeType===11&&frameGuard&&!frameGuard.roots.has(root)){frameGuard.roots.add(root);try{frameGuard.observer.observe(root,GUARD_OPTIONS);}catch{}}
      for(const element of root.querySelectorAll('*')){
        const id=foreignExtension(element);
        if(id){element.remove();removed.push(KNOWN_EXTENSIONS[id]||`extensão ${id}`);continue;}
        const own=shadowOf(element);if(own)pending.push(own);
      }
    }
    if(frameGuard)for(const name of removed)if(!frameGuard.removed.includes(name))frameGuard.removed.push(name);
    return removed;
  }
  const GUARD_MAX_MS=180000;
  const GUARD_OPTIONS={childList:true,subtree:true,attributes:true,attributeFilter:['src','data']};
  function guardForeignFrames(on){
    if(!on){
      const removed=frameGuard?.removed||[];
      if(frameGuard){frameGuard.observer.disconnect();clearInterval(frameGuard.timer);clearTimeout(frameGuard.expiry);frameGuard=null;}
      return {on:false,removed};
    }
    if(!frameGuard){
      const observer=new MutationObserver(records=>{
        for(const record of records){
          if(record.type==='attributes'){if(foreignExtension(record.target))sweepFrames(record.target);continue;}
          for(const node of record.addedNodes)if(node.nodeType===1)sweepFrames(node);
        }
      });
      frameGuard={observer,roots:new Set(),removed:[],timer:null};
      observer.observe(document,GUARD_OPTIONS);
      // Uma shadow root fechada criada depois de o anfitrião entrar na página não gera registos: varrimento leve a cada 0,5 s.
      frameGuard.timer=setInterval(()=>{try{sweepFrames(document);}catch{}},500);
    }
    // 0.11.6: a guarda desliga-se sozinha ao fim de 3 min sem ser renovada (a extensão pode ter parado a meio).
    clearTimeout(frameGuard.expiry);
    frameGuard.expiry=setTimeout(()=>{try{guardForeignFrames(false);}catch{}},GUARD_MAX_MS);
    sweepFrames(document);
    return {on:true,removed:[...frameGuard.removed]};
  }

  /** O Tradutor do Chrome reescreve o texto da página (os botões deixam de ter o nome do Studio). */
  function translated() {
    const html = document.documentElement;
    return html.classList.contains('translated-ltr') || html.classList.contains('translated-rtl');
  }

  /** É um campo de texto editável (textarea/input ou contenteditable que não seja "false")? */
  function isEditableField(element) {
    if (!element) return false;
    if (element.matches('textarea,input')) return true;
    if (element.isContentEditable) return true;
    const editable = element.getAttribute('contenteditable');
    if (editable !== null && editable.toLowerCase() !== 'false') return true;
    return false;
  }
  const EDITABLE_SELECTOR='textarea,input,[contenteditable],[role="textbox"]';
  function editableIn(root) {
    return [...root.querySelectorAll(EDITABLE_SELECTOR)].filter(isEditableField);
  }
  /** Shadow roots FECHADAS sob um contentor (só diagnóstico/reserva do campo concreto, nunca a página toda). */
  function closedRootsUnder(container) {
    const out=[],seen=new Set();
    const visit=root=>{
      if (!root?.querySelectorAll||out.length>=30) return;
      for (const element of root.querySelectorAll('*')) {
        const shadow=shadowOf(element);
        if (shadow&&!seen.has(shadow)) { seen.add(shadow); out.push(shadow); visit(shadow); if (out.length>=30) return; }
      }
    };
    if (container?.shadowRoot&&!seen.has(container.shadowRoot)) { seen.add(container.shadowRoot); out.push(container.shadowRoot); }
    visit(container);
    return out;
  }

  /** Elementos da subárvore COMPOSTA de UM anfitrião (luz + sombras abertas/fechadas via shadowOf),
      estritamente limitado (600 elementos/40 raízes): usado só no anfitrião/gatilho de visibilidade
      escolhido, nunca na página toda. Inclui o próprio anfitrião. */
  function composedElementsUnder(host,{maxElements=600,maxRoots=40}={}) {
    const out=[],seenElements=new Set(),seenRoots=new Set();
    if (!host||host.nodeType!==1) return out;
    const enqueue=root=>{
      if (root&&!seenRoots.has(root)&&seenRoots.size<maxRoots) { seenRoots.add(root); queue.push(root); }
    };
    const queue=[host]; seenRoots.add(host); seenElements.add(host); out.push(host);
    while (queue.length&&out.length<maxElements) {
      const tree=queue.shift();
      if (!tree.querySelectorAll) continue;
      enqueue(shadowOf(tree));
      for (const element of tree.querySelectorAll('*')) {
        if (!seenElements.has(element)) { seenElements.add(element); out.push(element); if (out.length>=maxElements) break; }
        enqueue(shadowOf(element));
      }
    }
    return out;
  }
  /** Representante clicável MAIS INTERIOR de um controlo de visibilidade: o botão/combobox real
      dentro do anfitrião Polymer (também em sombra fechada), nunca o anfitrião quando há interior.
      Com forTrigger, ignora candidatos dentro de menu/listbox (são opções, não o gatilho). */
  function privacyClickableRepresentative(element,{forTrigger=false}={}) {
    if (!element) return null;
    const usablePart=part=>visible(part)&&!part.disabled&&!part.hasAttribute?.('disabled')&&part.getAttribute?.('aria-disabled')!=='true';
    const selector=forTrigger
      ? 'select,[role="combobox"],ytcp-text-dropdown-trigger,ytcp-dropdown-trigger,tp-yt-paper-dropdown-menu,[aria-haspopup],button,[role="button"]'
      : 'button,[role="button"],select,[role="combobox"],[role="option"],[role="menuitem"],tp-yt-paper-item,ytcp-text-menu-item,input[type="radio"],[role="radio"]';
    let candidates=composedElementsUnder(element).filter(part=>part!==element&&part.matches?.(selector)&&usablePart(part));
    if (forTrigger) candidates=candidates.filter(part=>!composedClosest(part,'[role="listbox"],[role="menu"],tp-yt-paper-menu'));
    const inner=innermostComposed(candidates);
    if (inner.length===1) return inner[0];
    if (inner.length>1) {
      const onscreen=inner.filter(onScreen);
      if (onscreen.length===1) return onscreen[0];
    }
    if (usablePart(element)) return element;
    const reps=representatives(element).filter(visible);
    if (reps.length===1) return reps[0];
    return visible(element)?element:(reps[0]||null);
  }
  /** Terreno do gatilho de visibilidade: anfitrião de visibilidade composto que o contém (ou ele). */
  function privacyTriggerRoot(trigger) {
    return (trigger&&composedClosest(trigger,'ytcp-video-visibility-select,ytcp-video-metadata-visibility'))||trigger;
  }
  /** Partes efetivas do controlo de visibilidade para estado (desativado/expandido): gatilho,
      representante mais interior e anfitrião — nunca opções de menu. */
  function privacyTriggerParts(trigger) {
    // Só o gatilho e o seu representante mais interior contam como controlo efetivo: o anfitrião
    // limpo nunca torna utilizável um botão interior desativado (e o inverso vale para o expandido
    // via a raiz, consultada à parte em privacyTriggerExpanded).
    const rep=privacyClickableRepresentative(trigger,{forTrigger:true});
    const parts=[trigger];
    if (rep&&rep!==trigger) parts.push(rep);
    return [...new Set(parts)];
  }
  function partExplicitlyDisabled(part) {
    return !!part&&(part.disabled===true||!!part.hasAttribute?.('disabled')||part.getAttribute?.('aria-disabled')==='true');
  }
  function partUsable(part) {
    return !!part&&visible(part)&&!part.disabled&&!part.hasAttribute?.('disabled')&&part.getAttribute?.('aria-disabled')!=='true';
  }
  /** Desativado SÓ com evidência explícita numa parte efetiva e nenhuma parte utilizável
      (ex.: «Pendente» a processar com o botão interior disabled). */
  function isPrivacyTriggerDisabled(trigger) {
    const parts=privacyTriggerParts(trigger);
    return parts.some(partExplicitlyDisabled)&&!parts.some(partUsable);
  }
  /** aria-expanded do conjunto gatilho/representante/anfitrião: true=open por definição,
      false=fechado provado, null=sem atributo em parte alguma. */
  function privacyTriggerExpanded(trigger) {
    let sawFalse=false;
    const root=privacyTriggerRoot(trigger);
    for (const part of [...privacyTriggerParts(trigger),...(root?[root]:[])]) {
      const value=part.getAttribute?.('aria-expanded');
      if (value==='true') return true;
      if (value==='false') sawFalse=true;
    }
    return sawFalse?false:null;
  }
  /** Retrato curto do gatilho para mensagens de erro (atributos de estado + retângulo). */
  function privacyTriggerDebug(trigger) {
    if (!trigger) return 'gatilho=nenhum';
    const format=element=>{
      try {
        const rect=element.getBoundingClientRect?.();
        return `${String(element.tagName||'?').toLowerCase()}#${element.id||'-'} disabled=${partExplicitlyDisabled(element)?1:0} ariaDisabled=${element.getAttribute('aria-disabled')||'-'} haspopup=${element.getAttribute('aria-haspopup')||'-'} expanded=${element.getAttribute('aria-expanded')||'-'} role=${element.getAttribute('role')||'-'} rect=${Math.round(rect?.width||0)}x${Math.round(rect?.height||0)}@${Math.round(rect?.left||0)},${Math.round(rect?.top||0)} text=${JSON.stringify(String(element.innerText||element.textContent||'').replace(/\s+/g,' ').trim().slice(0,30))}`;
      } catch { return '?'; }
    };
    const rep=privacyClickableRepresentative(trigger,{forTrigger:true});
    return `gatilho=[${format(trigger)}]${rep&&rep!==trigger?` rep=[${format(rep)}]`:''}`;
  }
  /** elementFromPoint na árvore composta (atravessa sombras abertas E fechadas do ponto dado). */
  function composedElementFromPoint(x,y) {
    let root=document,hit=null;
    for (let depth=0;depth<10;depth++) {
      hit=root.elementFromPoint?.(x,y)||null;
      if (!hit) return null;
      const shadow=shadowOf(hit);
      if (!shadow) return hit;
      const inner=shadow.elementFromPoint?.(x,y)||null;
      if (!inner) return hit;
      root=shadow;
    }
    return hit;
  }
  /** Coordenadas do centro para o degrau CDP: rola ao centro, relê o retângulo JÁ, exige centro
      dentro do viewport e que o ponto resolva (composto) para o elemento pretendido — um overlay
      sobre o centro aborta o degrau (null), nunca clica às cegas. */
  function cdpCoordsFor(element) {
    if (!element) return null;
    try { element.scrollIntoView({block:'center',inline:'nearest'}); } catch {}
    const rect=element.getBoundingClientRect?.();
    if (!rect||!rect.width||!rect.height) return null;
    const x=rect.left+rect.width/2,y=rect.top+rect.height/2;
    if (!(x>=0&&x<innerWidth&&y>=0&&y<innerHeight)) return null;
    const hit=composedElementFromPoint(x,y);
    if (!hit||!(hit===element||composedContains(element,hit)||composedContains(hit,element))) return null;
    return {x:Math.round(x*10)/10,y:Math.round(y*10)/10};
  }

  /** Lê os campos de texto do diálogo sem alterar nenhum valor.
      Ordem: editável visível no contentor → editável com retângulo (modal por cima pode
      esconder a visibilidade estrita) → reserva em shadow root fechada do próprio contentor. */
  function textField(id, scope) {
    const containers=query(`#${id}`,scope);
    const container=containers.find(visible)||containers[0];
    if (!container) return null;
    if (isEditableField(container)) return container;
    const candidates=[...new Set([...query(EDITABLE_SELECTOR,container)])].filter(isEditableField);
    const found=candidates.find(visible)||candidates.find(element=>element.getClientRects().length>0);
    if (found) return found;
    for (const root of closedRootsUnder(container)) {
      const closed=editableIn(root);
      const hit=closed.find(visible)||closed.find(element=>element.getClientRects().length>0)||closed[0];
      if (hit) return hit;
    }
    return null;
  }

  /** Prefixos conhecidos de placeholder do Studio (PT/EN, título e descrição). */
  const PLACEHOLDER_PREFIXES=['adicione um titulo que descreva o seu video','adicione um titulo que descreva seu video','adicione um titulo','add a title that describes your video','add a title','fale do seu video','adicione uma descricao','adicionar uma descricao','adicionar descricao','add a description','describe your video','tell viewers about your video'];
  function placeholderTexts(element) {
    const out=[];
    for (let node=element,hops=0;node&&hops<4&&node!==document.body;node=node.parentElement||node.getRootNode?.().host,hops++) {
      for (const attr of ['placeholder','aria-placeholder','data-placeholder']) {
        const value=node.getAttribute?.(attr);
        if (value) out.push(normalise(value));
      }
    }
    return out;
  }

  /** Obtém texto de campos nativos e contenteditable com a mesma representação. Um placeholder
      conhecido (atributo do próprio campo OU do anfitrião, ou texto inicial do Studio) não é
      conteúdo: lê-se como vazio. */
  function fieldValue(element) {
    if (!element) return '';
    const text = String((element.matches('input,textarea') ? element.value : element.textContent) || '');
    if (!text.trim()) return text;
    if (placeholderTexts(element).some(placeholder=>placeholder&&normalise(text)===placeholder)) return '';
    const normalised=normalise(text);
    if (PLACEHOLDER_PREFIXES.some(prefix=>normalised===prefix||normalised.startsWith(prefix)) && text.trim().length <= 300) return '';
    return text;
  }

  /** Rótulo textual de uma privacidade nos dois idiomas do Studio (tolera pontuação/linhas extras). */
  function privacyLabelValue(text) {
    const label=normalise(text);
    if (/(?:^|[^a-z0-9])(nao listado|unlisted)(?:$|[^a-z0-9])/.test(label)) return 'unlisted';
    if (/(?:^|[^a-z0-9])(privado|private)(?:$|[^a-z0-9])/.test(label)) return 'private';
    if (/(?:^|[^a-z0-9])(publico|public)(?:$|[^a-z0-9])/.test(label)) return 'public';
    return null;
  }

  /** Nome/valor de um rádio de privacidade, ou '' se não expõe nenhum dos dois. */
  function privacyRadioNameOf(element) {
    return String(element.getAttribute?.('name') || element.getAttribute?.('value') || '').trim().toUpperCase();
  }
  function privacyRadioLabelOf(element) {
    return normalise(element.getAttribute?.('aria-label') || element.innerText || element.textContent);
  }
  /** Valor de privacidade de um rádio: name/value manda; sem ele, o rótulo visível. */
  function privacyRadioValueOf(element) {
    const name=privacyRadioNameOf(element);
    if (['UNLISTED','PRIVATE','PUBLIC'].includes(name)) return name.toLowerCase();
    return privacyLabelValue(element.getAttribute?.('aria-label') || element.innerText || element.textContent);
  }
  function privacyRadioIsChecked(element) {
    if (!element) return false;
    if (element.checked || element.hasAttribute?.('checked') || element.getAttribute?.('aria-checked')==='true') return true;
    try { return query('input[type="radio"],[role="radio"]',element).some(part=>part!==element&&(part.checked||part.hasAttribute?.('checked')||part.getAttribute?.('aria-checked')==='true')); } catch { return false; }
  }
  /** Dentro (ou a ser) um rádio/grupo de rádios na árvore composta: nunca é gatilho de dropdown. */
  function elementIsInPrivacyRadio(element) {
    return !!composedClosest(element,'tp-yt-paper-radio-button,[role="radio"],[role="radiogroup"],input[type="radio"]');
  }
  /** Gatilho de visibilidade genuíno: select/combobox/gatilho Polymer, aria-haspopup ou anfitrião de visibilidade.
      Um botão simples cujo próprio rótulo é exatamente um valor de privacidade também conta (0.11.28):
      a releitura só devolve o valor quando privacyValuesInText encontra exatamente um, por isso um
      contentor com os três rótulos continua a dar null a jusante, nunca um valor inventado. */
  function isGenuinePrivacyDropdownTrigger(element) {
    if (!element) return false;
    if (element.matches?.('select,[role="combobox"],ytcp-text-dropdown-trigger,ytcp-dropdown-trigger,tp-yt-paper-dropdown-menu')) return true;
    if (element.hasAttribute?.('aria-haspopup')) return true;
    if (element.matches?.('button,[role="button"],ytcp-button,ytcp-button-shape')
      && privacyValuesInText(element.getAttribute('aria-label') || element.innerText || element.textContent).length===1) return true;
    return !!composedClosest(element,'ytcp-video-visibility-select,ytcp-video-metadata-visibility');
  }

  /** Identifica a privacidade realmente selecionada, incluindo os controlos Polymer do Studio. */
  function selectedPrivacy(scope) {
    const selected = query('tp-yt-paper-radio-button,[role="radio"],input[type="radio"]',scope).filter(element =>
      visible(element) && (element.checked || element.hasAttribute('checked') || element.getAttribute('aria-checked')==='true'));
    for (const element of selected) {
      const name = String(element.getAttribute('name') || element.getAttribute('value') || '').toUpperCase();
      if (['UNLISTED','PRIVATE','PUBLIC'].includes(name)) return name.toLowerCase();
    }
    // Na página de edição o rádio pode não expor name/value: o rótulo visível identifica-o.
    for (const element of selected) {
      const value=privacyLabelValue(element.getAttribute('aria-label') || element.innerText || element.textContent);
      if (value) return value;
    }
    // Página de edição de página única: a visibilidade é uma lista (dropdown) com o rótulo atual.
    return privacyDropdownValue(scope);
  }

  /** Opções de visibilidade por name/value e, em falta, pelo rótulo (página de edição). */
  function privacyChoices(scope,value) {
    const byName = query('tp-yt-paper-radio-button,[role="radio"],input[type="radio"]',scope)
      .filter(element => String(element.getAttribute('name') || element.getAttribute('value') || '').toUpperCase()===value.toUpperCase());
    if (byName.length) return byName;
    return query('tp-yt-paper-radio-button,[role="radio"],input[type="radio"]',scope)
      .filter(element => privacyLabelValue(element.getAttribute('aria-label') || element.innerText || element.textContent)===value);
  }

  /** Mesmo rádio lógico de privacidade: contenção na árvore composta (anfitrião+interior), ou
      name/value iguais (ambos presentes), ou — sem name/value num dos lados — rótulo normalizado igual. */
  function sameLogicalPrivacyRadio(a,b) {
    if (a===b || composedContains(a,b) || composedContains(b,a)) return true;
    const nameA=privacyRadioNameOf(a),nameB=privacyRadioNameOf(b);
    if (nameA && nameB) return nameA===nameB;
    const labelA=privacyRadioLabelOf(a),labelB=privacyRadioLabelOf(b);
    return !!labelA && labelA===labelB;
  }
  /** Melhor representante clicável de um grupo: no ecrã antes de fora dele, assinalado antes de
      não; empate mantém a ordem já reduzida por innermostComposed. */
  function privacyBestRepresentative(members) {
    return [...members].sort((a,b)=>{
      const screen=(onScreen(b)?1:0)-(onScreen(a)?1:0);
      if (screen) return screen;
      const checked=(privacyRadioIsChecked(b)?1:0)-(privacyRadioIsChecked(a)?1:0);
      if (checked) return checked;
      return 0;
    })[0];
  }
  /** Grupos lógicos do rádio de privacidade pedido (só elementos cujo valor é o alvo — nunca outra
      privacidade): colapsa anfitrião+interior+clones do mesmo rádio e escolhe um representante por
      grupo. Devolve [] quando não há rádios do alvo (caminho do dropdown continua intacto). */
  function logicalPrivacyChoices(scope,value) {
    const raw=query('tp-yt-paper-radio-button,[role="radio"],input[type="radio"]',scope)
      .filter(element=>visible(element) && privacyRadioValueOf(element)===value);
    const groups=[],grouped=new Set();
    for (const element of raw) {
      if (grouped.has(element)) continue;
      const group=[element];grouped.add(element);
      const queue=[element];
      while (queue.length) {
        const member=queue.shift();
        for (const other of raw) {
          if (!grouped.has(other) && sameLogicalPrivacyRadio(member,other)) { group.push(other);grouped.add(other);queue.push(other); }
        }
      }
      groups.push(group);
    }
    return groups.map(members=>{
      const reps=[...new Set(members.flatMap(element=>representatives(element)))].filter(visible);
      const collapsed=innermostComposed(reps.length?reps:members.filter(visible));
      if (!collapsed.length) return null;
      return {element:privacyBestRepresentative(collapsed),checked:members.some(privacyRadioIsChecked)||collapsed.some(privacyRadioIsChecked)};
    }).filter(Boolean);
  }

  /** Evidência de clique registado guardada pelo setPrivacy DEPOIS de clicar a opção exata:
      menu fechado + texto do gatilho mudou de «Pendente» para outro texto sem rótulo de
      privacidade. Critério de aceitação documentado (rival do checked-option): só vale com o
      MESMO gatilho lógico e texto atual ainda diferente do «antes»; qualquer rótulo/checked
      divergente tem precedência em privacyDropdownValue. Nunca aceita «Pendente» como valor. */
  let privacyClickEvidence=null;
  function privacyTriggerTextOf(trigger) {
    const rep=privacyClickableRepresentative(trigger,{forTrigger:true})||trigger;
    return normalise([trigger.getAttribute?.('aria-label'),rep?.getAttribute?.('aria-label'),trigger.innerText||trigger.textContent,rep?.innerText||rep?.textContent].filter(Boolean).join(' '));
  }
  /** Valores de privacidade com opção ASSINALADA na subárvore do gatilho/anfitrião (aberta e
      fechada, limitado): aria-selected/aria-checked=true, propriedade checked ou classe
      iron-selected em elemento tipo opção, mapeado pelo rótulo ou data-value/value/name. */
  function privacyCheckedOptionValues(trigger) {
    const root=privacyTriggerRoot(trigger);
    const elements=[...new Set([root,...composedElementsUnder(root)])];
    const values=new Set();
    for (const element of elements) {
      if (element===root||element===trigger) continue;
      const selected=element.getAttribute?.('aria-selected')==='true'||element.getAttribute?.('aria-checked')==='true'
        ||element.checked===true||element.hasAttribute?.('checked')
        ||/(^|\s)iron-selected(\s|$)/.test(String(element.className||''));
      if (!selected) continue;
      if (!element.matches?.('[role="option"],[role="menuitem"],[role="radio"],tp-yt-paper-item,ytcp-text-menu-item,tp-yt-paper-radio-button,input[type="radio"],li')
        &&!element.hasAttribute?.('aria-selected')&&!element.hasAttribute?.('aria-checked')&&element.checked!==true) continue;
      let value=privacyLabelValue(element.getAttribute?.('aria-label') || element.innerText || element.textContent);
      if (!value) {
        for (const attr of ['data-value','value','name']) {
          const raw=String(element.getAttribute?.(attr) || (attr==='value'?element.value:'' )||'').trim().toLowerCase();
          if (['unlisted','private','public'].includes(raw)) { value=raw; break; }
        }
      }
      if (!value&&element.matches?.('input[type="radio"]')) {
        const labelHost=composedClosest(element,'label,tp-yt-paper-radio-button,[role="radio"]');
        value=privacyLabelValue(labelHost?.getAttribute?.('aria-label')||labelHost?.innerText||labelHost?.textContent);
      }
      if (value) values.add(value);
    }
    return values;
  }

  /** Gatilho da lista de visibilidade na página de edição (nunca a lista de playlists).
      Procura dentro das shadow roots dos anfitriões de visibilidade (querySelectorAll com
      combinador descendente não atravessa shadow boundary) e usa innermostComposed.
      No anfitrião de visibilidade QUALQUER botão/combobox fora de menu é o gatilho — também com
      o texto «Pendente» (sem rótulo de privacidade, era excluído e o clique caía no anfitrião,
      que não abre a lista Polymer); o botão interior (sombra aberta ou fechada) é devolvido. */
  function privacyDropdownTrigger(scope) {
    if (!scope) return [];
    const tiers = [];
    const visHosts = query('ytcp-video-visibility-select,ytcp-video-metadata-visibility', scope).filter(element => visible(element) && !linkAround(element) && !elementIsInPrivacyRadio(element));
    if (visHosts.length) {
      const inner = innermostComposed(visHosts.flatMap(host => {
        const selector='select,[role="combobox"],ytcp-text-dropdown-trigger,ytcp-dropdown-trigger,tp-yt-paper-dropdown-menu,[aria-haspopup],button,[role="button"]';
        const merged=[...new Set([...query(selector, host),...composedElementsUnder(host).filter(element=>element.matches?.(selector))])];
        return merged.filter(element => visible(element) && !linkAround(element) && !elementIsInPrivacyRadio(element)
          && !composedClosest(element,'[role="listbox"],[role="menu"],tp-yt-paper-menu'));
      }));
      tiers.push(inner.length ? inner : innermostComposed(visHosts));
    }
    const selects = innermostComposed(query('select,[role="combobox"]', scope).filter(element => visible(element)
      && !elementIsInPrivacyRadio(element)
      && !composedClosest(element,'ytcp-video-metadata-playlists')
      && (element.matches('select') || privacyLabelValue(element.getAttribute('aria-label') || element.innerText || element.textContent))));
    if (selects.length) tiers.push(selects);
    const triggers = innermostComposed(query('ytcp-text-dropdown-trigger,ytcp-dropdown-trigger,tp-yt-paper-dropdown-menu', scope).filter(element => visible(element)
      && !elementIsInPrivacyRadio(element)
      && !composedClosest(element,'ytcp-video-metadata-playlists')
      && privacyLabelValue(element.getAttribute('aria-label') || element.innerText || element.textContent)));
    if (triggers.length) tiers.push(triggers);
    // Botão da coluna direita a mostrar o rótulo («Não listado») com aria-haspopup/role próprios.
    const broad = innermostComposed(query('ytcp-button,ytcp-button-shape,button,[role="button"],[aria-haspopup]', scope).filter(element => visible(element)
      && !elementIsInPrivacyRadio(element)
      && !composedClosest(element,'ytcp-video-metadata-playlists')
      && !composedClosest(element,'ytcp-video-row,[data-vs-video-row]')
      && privacyLabelValue(element.getAttribute('aria-label') || element.innerText || element.textContent)
      && (!!(element.getAttribute('aria-haspopup') || '') || element.getAttribute('role') === 'combobox' || /^ytcp-button/.test(String(element.tagName || '').toLowerCase()) || element.matches('button'))));
    if (broad.length) tiers.push(broad);
    for (const tier of tiers) if (tier.length) return tier;
    return [];
  }

  /** Valores de privacidade mencionados num texto (0 a 3), por ordem unlisted/private/public. */
  function privacyValuesInText(text) {
    const label=normalise(text),values=[];
    if (/(?:^|[^a-z0-9])(nao listado|unlisted)(?:$|[^a-z0-9])/.test(label)) values.push('unlisted');
    if (/(?:^|[^a-z0-9])(privado|private)(?:$|[^a-z0-9])/.test(label)) values.push('private');
    if (/(?:^|[^a-z0-9])(publico|public)(?:$|[^a-z0-9])/.test(label)) values.push('public');
    return values;
  }
  /** Privacidade mostrada pelo dropdown (rótulo do gatilho, shadow root do gatilho ou opção do <select>).
      NUNCA no wizard: com diálogo de envio presente, a seleção só vem de rádio assinalado (um
      anfitrião/contentor com as três opções lia «unlisted» pela regex unlisted-first sem nada
      assinalado — falso settings_applied). Fora do wizard só se confia, no âmbito de página única,
      num gatilho genuíno cujo próprio rótulo é exatamente um valor. Na página de edição, rádios de
      privacidade presentes mas não assinalados NÃO escondem o dropdown (0.11.28): um rádio assinalado
      e visível já é lido antes deste fallback em selectedPrivacy, e foi essa guarda cega que deixou
      privacy=null com o dropdown presente em 14/12. Se o rótulo viver numa sombra descendente do
      gatilho, lêem-se os descendentes VISÍVEIS (atravessando sombras abertas): exatamente um valor
      distinto conta; os três da lista aberta continuam a dar null. */
  function privacyDropdownValue(scope) {
    const triggers = privacyDropdownTrigger(scope);
    if (triggers.length !== 1) return null;
    const element = triggers[0];
    if (elementIsInPrivacyRadio(element)) return null;
    let inUploadDialog = scope?.nodeType===1 && !!scope?.matches?.('ytcp-uploads-dialog,[data-vs-upload-dialog]');
    if (!inUploadDialog && scope===document) { try { inUploadDialog=!!uploadDialog(); } catch { inUploadDialog=true; } }
    if (inUploadDialog) return null;
    let editScope=false; try { editScope=!!editForm(); } catch {}
    if (!editScope) return null;
    // 0.11.33: lápis «Editar estado» (abre uma janela com rádios): o valor é o rótulo mostrado no
    // anfitrião de visibilidade, só com exatamente um valor de privacidade no texto.
    const pencilHost=composedClosest(element,'ytcp-video-metadata-visibility,ytcp-video-visibility-select');
    if (pencilHost && /editar estado|edit (status|visibility)|alterar visibilidade/.test(normalise(element.getAttribute('aria-label')||''))) {
      const values=privacyValuesInText(pencilHost.innerText||pencilHost.textContent);
      if (values.length===1) return values[0];
      return null;
    }
    if (!isGenuinePrivacyDropdownTrigger(element)) return null;
    if (element.matches?.('select')) {
      const option = element.options?.[element.selectedIndex];
      return privacyLabelValue(option?.textContent || element.value || '') || privacyLabelValue(element.value || '');
    }
    // Leitura pela opção ASSINALADA (critério principal com «Pendente» no gatilho): uma opção
    // com aria-selected/checked/iron-selected na subárvore gatilho/anfitrião identifica o valor
    // mesmo quando o texto do gatilho continua «Pendente» ou agrega as três opções do menu.
    // Exatamente um valor distinto -> esse; vários distintos -> null (nunca adivinha).
    const checkedValues=privacyCheckedOptionValues(element);
    if (checkedValues.size>1) return null;
    if (checkedValues.size===1) return [...checkedValues][0];
    const directValues=privacyValuesInText(element.getAttribute('aria-label') || element.innerText || element.textContent);
    if (directValues.length>1) return null;
    if (directValues.length===1) return directValues[0];
    // Critério rival (documentado em privacyClickEvidence): clique nosso na opção exata com
    // menu fechado e texto do gatilho alterado face ao «Pendente» anterior, sem rótulo novo.
    if (privacyClickEvidence?.value
      && (privacyClickEvidence.trigger===element||composedContains(privacyClickEvidence.trigger,element)||composedContains(element,privacyClickEvidence.trigger))
      && privacyTriggerTextOf(element)&&privacyTriggerTextOf(element)!==privacyClickEvidence.textBefore) return privacyClickEvidence.value;
    if (element.shadowRoot) {
      const shadowValues=privacyValuesInText(element.shadowRoot.textContent || '');
      if (shadowValues.length===1) return shadowValues[0];
    }
    try {
      const descendantValues=privacyValuesInText(query('*',element).filter(visible)
        .map(part=>part.getAttribute('aria-label') || part.innerText || '').join(' '));
      if (descendantValues.length===1) return descendantValues[0];
    } catch {}
    return null;
  }

  /** Menus/listas visíveis JÁ ABERTOS que podem conter as opções de visibilidade. */
  function privacyOpenMenus() {
    return query('[role="listbox"],[role="menu"],tp-yt-paper-dropdown-menu,tp-yt-paper-menu,tp-yt-paper-listbox', document).filter(visible);
  }
  /** Contentores de menu de visibilidade: subárvore do anfitrião/gatilho (sombra aberta e
      fechada), alvo de aria-controls/aria-owns do gatilho e menus abertos do documento
      (privacyOpenMenus, que inclui listboxes portaled). Com aria-expanded=true no gatilho o
      menu está aberto por definição: aria-controls é a primeira fonte antes de qualquer
      novo clique (que fecharia a lista). */
  function privacyMenuContainers(triggerHint) {
    const containers=[];
    const add=container=>{ if (container&&!containers.includes(container)) containers.push(container); };
    const root=triggerHint?privacyTriggerRoot(triggerHint):null;
    if (root) {
      const elements=composedElementsUnder(root);
      for (const element of elements) if (element.matches?.('[role="listbox"],[role="menu"],tp-yt-paper-dropdown-menu,tp-yt-paper-menu,tp-yt-paper-listbox')) add(element);
      const controls=new Set();
      for (const element of [triggerHint,...elements]) {
        for (const attr of ['aria-controls','aria-owns']) {
          const raw=element.getAttribute?.(attr);
          if (raw) for (const id of raw.split(/\s+/).filter(Boolean)) controls.add(id);
        }
      }
      for (const id of controls) add(elements.find(element=>element.id===id)||document.getElementById?.(id)||null);
    }
    for (const element of privacyOpenMenus()) add(element);
    return containers;
  }
  function privacyOptionLabelOf(element) {
    let value=privacyLabelValue(element.getAttribute?.('aria-label') || element.innerText || element.textContent);
    if (!value&&element.matches?.('input[type="radio"],input[type="checkbox"]')) {
      const host=composedClosest(element,'label,tp-yt-paper-radio-button,[role="radio"],[role="option"]');
      value=privacyLabelValue(host?.getAttribute?.('aria-label')||host?.innerText||host?.textContent);
    }
    return value;
  }
  /** Opções visíveis de um menu/lista de visibilidade JÁ ABERTO (nunca o próprio gatilho),
      na subárvore do gatilho/anfitrião (aberta+fechada), no alvo aria-controls e nos menus
      abertos do documento — representantes mais interiores clicáveis. */
  function privacyMenuOptions(value, triggerHint=null) {
    const menus=privacyMenuContainers(triggerHint);
    if (!menus.length) return [];
    const optionSelector='[role="option"],[role="menuitem"],tp-yt-paper-item,ytcp-text-menu-item,tp-yt-paper-radio-button,[role="radio"],button,[role="button"],li';
    const found=[];
    for (const menu of menus) {
      const elements=[...new Set([...composedElementsUnder(menu),...query(optionSelector,menu)])];
      for (const element of elements) {
        if (element===menu||element===triggerHint) continue;
        if (!visible(element)) continue;
        if (privacyOptionLabelOf(element)!==value) continue;
        found.push(element);
      }
    }
    const resolved=found.map(element=>privacyClickableRepresentative(element)||element);
    return innermostComposed([...new Set(resolved)]).filter(visible);
  }
  /** Valores de privacidade com opção visível em algum menu JÁ ABERTO (diagnóstico anti-toggle):
      menu aberto com opções ≠ lista fechada — quem chama nunca deve clicar o gatilho por cima
      disto, porque o clique fecha a lista em vez de escolher. */
  function privacyOpenMenuValues() {
    const menus = privacyOpenMenus();
    if (!menus.length) return [];
    const found = menus.flatMap(menu => query('[role="option"],[role="menuitem"],tp-yt-paper-item,ytcp-text-menu-item,tp-yt-paper-radio-button,[role="radio"],button,[role="button"]', menu))
      .filter(visible)
      .map(element => privacyLabelValue(element.getAttribute('aria-label') || element.innerText || element.textContent))
      .filter(Boolean);
    return [...new Set(found)];
  }

  /** Reconhece também os rótulos portugueses das capturas, quando o componente não expõe um name estável. */
  function audienceRadioMatches(element) {
    const label=normalise(element.getAttribute('aria-label') || element.innerText || element.textContent);
    return /NOT_MFK|NOT_MADE_FOR_KIDS/.test(element.getAttribute('name') || '')
      || label.includes('not made for kids')
      || (label.includes('nao') && label.includes('criancas') && (label.includes('criado para') || label.includes('e para')));
  }
  function audienceChoices(dialog) {
    return query('tp-yt-paper-radio-button,[role="radio"],input[type="radio"]',dialog).filter(visible).filter(audienceRadioMatches);
  }
  /** Todos os rádios de audiência no DOM, também recolhidos/escondidos (diagnóstico e expansão). */
  function audienceChoicesDom(dialog) {
    return query('tp-yt-paper-radio-button,[role="radio"],input[type="radio"]',dialog).filter(audienceRadioMatches);
  }
  /** Contém na árvore composta (atravessa shadow roots através do anfitrião)? */
  function composedContains(ancestor,element) {
    for (let node=element;node;node=node.parentElement||node.getRootNode?.().host) if (node===ancestor) return true;
    return false;
  }
  /** closest() na árvore composta: sobe parentElement e, no topo de uma shadow root, continua no anfitrião. */
  function composedClosest(element,selector) {
    for (let node=element;node;node=node.parentElement||node.getRootNode?.()?.host) if (node.matches?.(selector)) return node;
    return null;
  }
  /** Remove candidatos que contêm outros na árvore composta (anfitrião Polymer + controlo interior). */
  function innermostComposed(elements) {
    const uniqueElements=[...new Set(elements)];
    return uniqueElements.filter(element=>!uniqueElements.some(other=>other!==element&&composedContains(other,element)));
  }

  /** Rótulo normalizado de um candidato a rádio de audiência. */
  function audienceLabelOf(element) {
    return normalise(element.getAttribute('aria-label') || element.innerText || element.textContent);
  }
  function audienceNameOf(element) {
    return String(element.getAttribute('name') || '').trim().toUpperCase();
  }
  function audienceIsChecked(element) {
    return !!(element.checked || element.hasAttribute('checked') || element.getAttribute('aria-checked')==='true');
  }
  /** Nunca clicar num candidato «criado para crianças»: nome de crianças (sem NOT) ou rótulo
      positivo que sobrevive a retirar as formulações negadas (um contentor com as duas
      respostas também fica de fora, nunca é clicado como se fosse a resposta negada). */
  function audienceIsKidsRadio(element) {
    const name=audienceNameOf(element);
    if (name && !/NOT/.test(name) && /KIDS|MFK/.test(name)) return true;
    const withoutNegated=audienceLabelOf(element)
      .replace(/nao,? nao e (criado para criancas|para criancas)/g,' ')
      .replace(/nao (e )?(criado para criancas|para criancas)/g,' ')
      .replace(/not made for kids/g,' ')
      .replace(/not for kids/g,' ');
    return /criado para criancas|made for kids|(^| )e para criancas/.test(withoutNegated);
  }
  /** Tier ancorado: name NOT_MFK/exacto ou rótulo que É a resposta negada (início do rótulo),
      por oposição ao broad includes() de audienceRadioMatches, que só menciona a resposta. */
  function audienceAnchored(element) {
    const name=audienceNameOf(element);
    if (name==='NOT_MFK' || name==='NOT_MADE_FOR_KIDS') return true;
    const label=audienceLabelOf(element);
    return /^nao,? nao e (criado para criancas|para criancas)([^a-z0-9]|$)/.test(label)
      || /^nao (e )?(criado para criancas|para criancas)([^a-z0-9]|$)/.test(label)
      || /^(no,? )?(its )?not made for kids([^a-z0-9]|$)/.test(label)
      || /^(this video is |video is )?not made for kids([^a-z0-9]|$)/.test(label)
      || /^not for kids([^a-z0-9]|$)/.test(label);
  }
  /** Mesmo rádio lógico: name normalizado igual (ambos presentes) OU rótulo normalizado
      igual. Assim colapsam anfitrião+irmão duplicado quando só um expõe name, e templates
      com o mesmo name mas rótulo curto/longo. Respostas diferentes (crianças/não) têm
      name e rótulo diferentes — e as de crianças já foram excluídas acima — não colapsam. */
  function sameLogicalAudience(a,b) {
    const nameA=normalise(a.getAttribute('name') || ''),nameB=normalise(b.getAttribute('name') || '');
    if (nameA&&nameA===nameB) return true;
    const labelA=audienceLabelOf(a),labelB=audienceLabelOf(b);
    return !!labelA&&labelA===labelB;
  }
  /** Melhor representante de um grupo lógico: no ecrã antes de só visível, assinalado antes
      de não assinalado; empate mantém a ordem já reduzida por innermostComposed. */
  function audienceBestRepresentative(members) {
    return [...members].sort((a,b)=>{
      const screen=(onScreen(b)?1:0)-(onScreen(a)?1:0);
      if (screen) return screen;
      const checked=(audienceIsChecked(b)?1:0)-(audienceIsChecked(a)?1:0);
      if (checked) return checked;
      return 0;
    })[0];
  }
  /** Candidatos visíveis deduzidos logicamente: colapsa anfitrião+interior (árvore composta),
      exclui candidatos de crianças, agrupa duplicados do mesmo rádio (partilha de name ou de
      rótulo: anfitrião, interior e irmãos) e escolhe um representante por grupo. Se o tier ancorado tiver exatamente um grupo lógico, é esse
      (mesmo com extras do tier broad); sem ancorados, valem os grupos broad deduzidos. */
  function logicalAudienceChoices(dialog) {
    const collapsed=innermostComposed(audienceChoices(dialog).filter(element=>!audienceIsKidsRadio(element)));
    const groups=[],grouped=new Set();
    for (const element of collapsed) {
      if (grouped.has(element)) continue;
      const group=[element];grouped.add(element);
      const queue=[element];
      while (queue.length) {
        const member=queue.shift();
        for (const other of collapsed) {
          if (!grouped.has(other)&&sameLogicalAudience(member,other)) { group.push(other);grouped.add(other);queue.push(other); }
        }
      }
      groups.push(group);
    }
    const logical=groups.map(members=>({element:audienceBestRepresentative(members),anchored:members.some(audienceAnchored)}));
    const anchored=logical.filter(group=>group.anchored);
    return (anchored.length?anchored:logical).map(group=>group.element);
  }

  /** Resumo de audiência em texto corrido da página única («…não criado para crianças», com o chip
      «Definido por si»): serve para LEITURA quando não há rádio visível, e para escrita verificada
      quando o resumo já diz a audiência pedida. O elemento mais curto que casa vence (o texto do chip
      não vive dentro dos rótulos dos rádios, que ficam excluídos). Perguntas («Este vídeo é
      conteúdo criado para crianças?» do wizard) não são resposta e ficam fora. */
  function audienceSummary(scope) {
    if (!scope) return { present: false, not_for_kids: null, text: '' };
    const nodes = query('yt-formatted-string,span,p,div', scope).filter(visible)
      .filter(element => !composedClosest(element,'[role="radio"],tp-yt-paper-radio-button,input[type="radio"]'))
      .filter(element => !element.querySelector?.('input,[role="radio"]'));
    const matches = [];
    for (const element of nodes) {
      const raw = String(element.innerText || element.textContent || '').trim();
      if (!raw || raw.length > 300 || raw.endsWith('?')) continue;
      const label = normalise(raw);
      const negative = /nao (e |)(criado para criancas|para criancas)|not made for kids/.test(label);
      const positive = !negative && (/criado para criancas/.test(label) || /made for kids/.test(label) || /(^| )e para criancas/.test(label));
      if (negative || positive) matches.push({ raw, not_for_kids: negative, element });
    }
    if (!matches.length) return { present: false, not_for_kids: null, text: '', element: null };
    matches.sort((a, b) => a.raw.length - b.raw.length);
    return { present: true, not_for_kids: matches[0].not_for_kids, text: matches[0].raw.slice(0, 160), element: matches[0].element };
  }

  /** Descreve um candidato editável para diagnóstico (nunca o valor completo). */
  function describeFieldCandidate(element) {
    try {
      const rect=element.getBoundingClientRect?.();
      const raw=element.matches('input,textarea')?String(element.value||''):String(element.textContent||'');
      return `${String(element.tagName||'?').toLowerCase()}#${element.id||'-'} ce=${element.isContentEditable?1:0} role=${element.getAttribute('role')||'-'} ph=${JSON.stringify((element.getAttribute('placeholder')||element.getAttribute('aria-placeholder')||element.getAttribute('data-placeholder')||'').slice(0,40))} aria=${JSON.stringify(String(element.getAttribute('aria-label')||'').slice(0,40))} vis=${visible(element)?1:0} rect=${Math.round(rect?.width||0)}x${Math.round(rect?.height||0)}@${Math.round(rect?.top||0)} val=${JSON.stringify(String(raw).replace(/\s+/g,' ').trim().slice(0,60))}`;
    } catch { return '?'; }
  }
  function describePlain(element) {
    try {
      return `${String(element.tagName||'?').toLowerCase()}#${element.id||'-'} role=${element.getAttribute('role')||'-'} expanded=${element.getAttribute('aria-expanded')||'-'} haspopup=${element.getAttribute('aria-haspopup')||'-'} aria=${JSON.stringify(String(element.getAttribute('aria-label')||'').slice(0,40))} text=${JSON.stringify(String(element.innerText||element.textContent||'').replace(/\s+/g,' ').trim().slice(0,50))}`;
    } catch { return '?'; }
  }

  /** Retrato dos campos de edição para diagnóstico: contentores #title/#description (sombra aberta
      e fechada), editáveis interiores, rádios de audiência e expansores prováveis. Só em debug/erros. */
  function editFieldsDebug(scope) {
    if (!scope) return 'sem-formulario';
    try {
      const parts=[];
      for (const id of ['title-textarea','description-textarea']) {
        const containers=query(`#${id}`,scope);
        if (!containers.length) { parts.push(`${id}:ausente`); continue; }
        const container=containers[0];
        let shadow='sem-sombra';
        try { shadow=container.shadowRoot?'aberta':(shadowOf(container)?'fechada':'sem-sombra'); } catch {}
        const searchRoots=[...new Set([container,...roots(container),...closedRootsUnder(container)])];
        let candidates=[...new Set(searchRoots.flatMap(root=>editableIn(root)))];
        if (isEditableField(container)&&!candidates.includes(container)) candidates.unshift(container);
        parts.push(`${id} host=${String(container.tagName||'?').toLowerCase()}#${container.id||'-'} sombra=${shadow} editaveis=[${candidates.slice(0,3).map(describeFieldCandidate).join(' | ')||'nenhum'}]`);
      }
      const audVisible=audienceChoices(scope),audDom=audienceChoicesDom(scope);
      const summary=audienceSummary(scope);
      const expanders=audienceExpanderCandidates(scope,[summary.element,...audDom.slice(0,2)]);
      const visCands=privacyDropdownTrigger(scope);
      parts.push(`audiencia radiosVis=${audVisible.length} radiosDom=${audDom.length}${audDom.length?` [${audDom.slice(0,2).map(describePlain).join(' | ')}]`:''} resumo=${summary.present?JSON.stringify(summary.text.slice(0,60)):'ausente'} expansores=[${expanders.slice(0,3).map(describePlain).join(' | ')||'nenhum'}] vis=[${visCands.slice(0,2).map(describePlain).join(' | ')||'nenhum'}]`);
      return parts.join(' ; ');
    } catch (error) { return `dump-falhou:${String(error?.message||error).slice(0,80)}`; }
  }

  /** Expansores de audiência PROVÁVEIS: ancestre clicável do resumo/rádio, ou controlo com
      aria-expanded/aria-haspopup cujo rótulo fala de Público/Audiência. Nunca um chip à toa. */
  function audienceExpanderCandidates(scope,hints=[]) {
    const fromHints=[];
    hints.forEach((hint,index)=>{
      // Começa no ANCESTRE composto: o próprio rádio/resumo nunca é o expansor.
      const start=hint?.nodeType===1?(hint.parentElement||hint.getRootNode?.().host):null;
      if (!start) return;
      for (let node=start,hops=0;node&&hops<7&&node!==document.body;node=node.parentElement||node.getRootNode?.().host,hops++) {
        if (node.matches?.('button,[role="button"]')||node.hasAttribute?.('aria-expanded')||node.getAttribute?.('aria-haspopup')) {
          const label=normalise(node.getAttribute('aria-label')||node.innerText||node.textContent||'');
          if (index===0||label.includes('publico')||label.includes('audience')||label.includes('criancas')) fromHints.push(node);
          break;
        }
      }
    });
    const labeled=query('button,[role="button"],[aria-haspopup],[aria-expanded]',scope).filter(visible).filter(element=>{
      if (element.closest('ytcp-video-metadata-playlists')) return false;
      const label=normalise(element.getAttribute('aria-label')||element.innerText||element.textContent||'');
      if (!label||label.length>160) return false;
      const audienceLabel=label.includes('audience')||label==='publico'||label.startsWith('publico ')||(label.includes('publico')&&label.includes('criancas'))||label.includes('definido por si');
      return audienceLabel&&(element.hasAttribute('aria-expanded')||element.hasAttribute('aria-haspopup')||element.matches('button,[role="button"]'));
    });
    return innermostComposed([...fromHints,...labeled]);
  }
  function tryExpandAudience(scope,hints) {
    const candidates=audienceExpanderCandidates(scope,hints);
    if (candidates.length!==1) return false;
    try { click(candidates[0]); return true; } catch { return false; }
  }
  function audienceFillError(dialog) {
    let logicalCount=0;
    try { logicalCount=logicalAudienceChoices(dialog).length; } catch {}
    return new Error(`Não foi possível identificar a opção de conteúdo não criado para crianças com segurança (${logicalCount} visível(is) lógico(s), ${audienceChoices(dialog).length} visível(is), ${audienceChoicesDom(dialog).length} no DOM). Campos: ${editFieldsDebug(dialog).slice(0,340)}`);
  }

  /** Audiência «não criado para crianças»: um grupo lógico visível (duplicados do mesmo rádio
      deduzidos, tier ancorado à frente do broad) → usa o melhor representante (sem clicar de
      novo se já estiver selecionado); resumo já com o alvo → leitura aceite sem tocar (mesmo
      se houver grupos lógicos duplicados, antes e depois da expansão); senão UMA expansão
      provada e nova procura. Nunca clica num candidato de crianças (ver audienceIsKidsRadio). */
  function selectAudience(dialog) {
    let choices=logicalAudienceChoices(dialog);
    if (choices.length===1) {
      const el=choices[0];
      if (audienceIsChecked(el)) return 'radio-already';
      click(el);
      return 'radio';
    }
    const summary=audienceSummary(dialog);
    if (summary.not_for_kids===true) {
      try { summary.element?.scrollIntoView({block:'center',inline:'nearest'}); } catch {}
      return 'summary';
    }
    if (choices.length>1) throw audienceFillError(dialog);
    const hints=[summary.element,...audienceChoicesDom(dialog).slice(0,2)];
    if (tryExpandAudience(dialog,hints)) {
      choices=logicalAudienceChoices(dialog);
      if (choices.length===1) {
        const el=choices[0];
        if (audienceIsChecked(el)) return 'radio-apos-expandir';
        click(el);
        return 'radio-apos-expandir';
      }
      // Resumo pós-expansão já confirma o alvo: aceita ANTES de falhar por rádios
      // duplicados (como no ramo inicial); só lança se contradiz/está ausente e a escolha segue ambígua.
      const after=audienceSummary(dialog);
      if (after.not_for_kids===true) {
        try { after.element?.scrollIntoView({block:'center',inline:'nearest'}); } catch {}
        return 'summary-apos-expandir';
      }
      if (choices.length>1) throw audienceFillError(dialog);
    }
    throw audienceFillError(dialog);
  }

  /** A mudança de etapa é observada antes de voltar a clicar em Seguinte. */
  function stepToken(dialog) {
    if(!dialog)return '';
    // 14/12: o marcador do wizard pode ser ytcp-step-label[active] (sem aria-current/tab) — sem ele
    // o token ficava constante entre passos e a confirmação pós-Seguinte nunca disparava.
    const current=query('[aria-current="step"],[aria-current="true"],[role="tab"][aria-selected="true"],.step[active],[data-step-active="true"],ytcp-step-label[active]',dialog).filter(visible)
      .map(element=>normalise(element.textContent || element.getAttribute('aria-label'))).join('|');
    // Visível (não só no ecrã): na página de edição o marcador do passo pode estar fora da fold.
    const headings=query('h1,h2,h3,[role="heading"],#step-title',dialog).filter(visible).map(element=>normalise(element.textContent)).join('|');
    // Rótulo do passo ativo da navegação de passos (o mesmo de step_active_label no snapshot):
    // entra no token para a mudança de etapa ser observável mesmo sem heading/token clássico.
    let navActiveLabel='';try{navActiveLabel=stepNavItems(dialog).find(item=>item.active)?.label||'';}catch{}
    return [current,headings,currentStepText(dialog),navActiveLabel,!!textField('title-textarea',dialog),hasVisibility(dialog)].join('::');
  }

  /** Recolhe candidatos carregados na página; a ausência nesta lista parcial não prova ausência no canal inteiro. */
  function candidates() {
    return query('ytcp-video-row,[data-vs-video-row]').filter(visible).slice(0,100).flatMap(row => {
      const links = query('a[href]',row).filter(link => videoId(link.href));
      const ids = [...new Set(links.map(link => videoId(link.href)))];
      if (ids.length!==1) return [];
      return [{video_id:ids[0],title:(query('#video-title,[data-vs-video-title]',row)[0]?.textContent || links[0]?.textContent || '').trim().slice(0,100),...readProgress(row,true)}];
    });
  }

  /** Enumera os campos visíveis que podem ser a pesquisa de Conteúdo («Pesquise no canal»), para diagnóstico.
      Não há seletor conhecido confirmado do Studio: a descoberta é feita em tempo de execução e o resultado
      volta sempre com esta enumeração, para um erro nunca ser cego nem presumir um URL de pesquisa. */
  function contentSearchInputs() {
    const inputs = query('input,[role="searchbox"],[contenteditable="true"]', document).filter(visible)
      .filter(element => !element.closest('ytcp-uploads-dialog,[data-vs-upload-dialog]'));
    const describe = element => {
      let host = '';
      for (let node = element; node; node = node.parentElement || node.getRootNode?.().host) {
        if (/search|pesquis/i.test(node.tagName || '') || /search|pesquis/i.test(String(node.id || ''))) { host = String(node.tagName || '').toLowerCase(); break; }
      }
      const atTop = (() => { try { return element.getBoundingClientRect().top < innerHeight * 0.4; } catch { return false; } })();
      return { element, tag: String(element.tagName || '').toLowerCase(), id: element.id || '', type: element.getAttribute('type') || '',
        placeholder: element.getAttribute('placeholder') || '', aria: element.getAttribute('aria-label') || '', host, atTop,
        text: String(element.innerText || element.textContent || '').trim().slice(0, 40) };
    };
    return inputs.map(describe);
  }

  /** Pontua um campo enumerado como candidato à pesquisa de Conteúdo (maior = mais plausível). */
  function contentSearchScore(item) {
    const hay = normalise([item.placeholder, item.aria, item.id, item.type, item.host].join(' '));
    let score = 0;
    if (hay.includes('pesquise no canal') || hay.includes('search') || hay.includes('pesquis')) score += 4;
    if (/search|pesquis/i.test(item.host)) score += 3;
    if (item.type === 'search' || item.element.getAttribute?.('role') === 'searchbox') score += 2;
    if (item.tag === 'input' && item.atTop) score += 1;
    if (item.id === 'title-textarea' || item.id === 'description-textarea') score -= 10; // campos do formulário, nunca a pesquisa
    return score;
  }

  /** Escreve o marcador no campo de pesquisa mais plausível de Conteúdo e pede a filtragem (input + Enter).
      Devolve SEMPRE a enumeração dos campos encontrados; {searched:false} quando não há um único melhor
      candidato — nesse caso quem chama lê as linhas diretamente (candidates()), sem presumir filtragem. */
  function searchContent(request = {}) {
    const term = String(request.term || request.marker || request.query || '').trim();
    if (!term) throw new Error('O marcador da pesquisa em Conteúdo está vazio.');
    const found = contentSearchInputs();
    const debug = found.slice(0, 6).map(item => `${item.tag}#${item.id || '-'} type=${item.type || '-'} placeholder=${JSON.stringify(item.placeholder.slice(0, 40))} aria=${JSON.stringify(item.aria.slice(0, 40))} host=${item.host || '-'} score=${contentSearchScore(item)}`);
    if (!found.length) return { searched: false, term, inputs: 0, debug, candidates_before: candidates().length };
    const ranked = found.map(item => ({ item, score: contentSearchScore(item) })).sort((a, b) => b.score - a.score);
    const best = ranked[0];
    if (best.score <= 0 || (ranked[1] && ranked[1].score === best.score)) return { searched: false, term, inputs: found.length, debug, candidates_before: candidates().length };
    const before = candidates().length;
    setText(best.item.element, term);
    for (const type of ['keydown', 'keypress', 'keyup']) {
      best.item.element.dispatchEvent(new KeyboardEvent(type, { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, composed: true, cancelable: true }));
    }
    return { searched: true, term, inputs: found.length, debug, candidates_before: before, used: debug[found.indexOf(best.item)] || '' };
  }

  /** Lê apenas o progresso da linha/diálogo escolhido, incluindo o botão que ainda permite cancelar aos 100%. */
  function readProgress(scope,row=false){
    if(!scope)return {...parseStatus(''),status_text:''};
    const statusNodes=query('ytcp-video-upload-progress,#progress-label,.progress-label,#upload-progress,#processing-status,#video-upload-status,[role="progressbar"],[data-vs-status]',scope).filter(visible);
    // Só o texto de nós de estado reconhecidos: sem nenhum, a fase fica «unknown» — o texto da
    // linha inteira (descrição, colunas) já deu falsos «a processar»/percentagens. O parâmetro row
    // fica por compatibilidade. Nota: na página /video/ID/edit o âmbito continua a ser document
    // (formScope usa a página inteira; limitar só aqui divergiria do resto do adaptador).
    const text=statusNodes.map(element=>element.innerText||element.textContent||element.getAttribute('aria-valuetext')||'').join(' ');
    const cancel=query('button,ytcp-button,[role="button"]',scope).filter(visible).some(element=>/^(cancelar carregamento|cancel upload)$/.test(normalise(element.getAttribute('aria-label')||element.innerText||element.textContent)));
    return {...parseStatus(text,cancel),status_text:text.trim().slice(0,1000)};
  }

  /** Procura a linha pelo ID real; títulos iguais ou a ordem da tabela não escolhem o vídeo. */
  function rowFor(id){
    // Encontra primeiro o link do ID e só lê essa linha, evitando analisar todos os vídeos a cada polling.
    const owners=new Set();
    for(const link of query(`a[href*="${id}"]`).filter(link=>videoId(link.href)===id)){
      let node=link;
      while(node){
        if(node.matches?.('ytcp-video-row,[data-vs-video-row]')){owners.add(node);break;}
        node=node.parentElement||node.getRootNode?.().host;
      }
    }
    const rows=[...owners].filter(visible).filter(row=>{
      const ids=[...new Set(query('a[href]',row).map(link=>videoId(link.href)).filter(Boolean))];
      return ids.length===1&&ids[0]===id;
    });
    return {row:rows.length===1?rows[0]:null,ambiguous:rows.length>1};
  }

  /** Localiza o aviso posterior a Guardar sem tocar noutras janelas ou vídeos do utilizador.
      Inclui toasts/banners («As alterações foram guardadas»): um toast sem ligações nem título,
      só dentro desta confirmação pós-clique do próprio lote, também conta. */
  function savedNotice(job){
    const matches=query('ytcp-video-share-dialog,ytcp-uploads-still-processing-dialog,[role="dialog"],[data-vs-saved-notice],paper-toast,ytp-toast,yt-toast,[role="alert"]').filter(visible).filter(element=>{
      const text=normalise(element.innerText||element.textContent);
      if(!/(?:video a carregar|video uploading|video publicado|video published|video guardado|video saved|alteracoes (foram )?guardadas|changes saved)/.test(text))return false;
      if(job.title&&text.includes(normalise(job.title)))return true;
      const links=query('a[href]',element).map(link=>videoId(link.href)).filter(Boolean);
      if(links.length)return !!job.video_id&&links.includes(job.video_id);
      return element.matches('paper-toast,ytp-toast,yt-toast,[role="alert"]');
    });
    const inner=matches.filter(element=>!matches.some(other=>other!==element&&composedContains(element,other)));
    return inner.length===1?inner[0]:null;
  }

  /** Lê privacidade apenas numa coluna identificada, sem aceitar o rádio ainda não guardado do formulário. */
  function rowPrivacy(row){
    const text=normalise(query('[data-vs-privacy],#visibility,.tablecell-visibility,ytcp-video-visibility-info,ytcp-video-visibility-select',row).filter(visible).map(element=>element.innerText||element.textContent).join(' '));
    if(/(?:nao listado|unlisted)/.test(text))return 'unlisted';
    if(/(?:privado|private)/.test(text))return 'private';
    if(/(?:publico|public)/.test(text))return 'public';
    return null;
  }

  /** A etiqueta Carregado só vale na coluna Data, nunca numa descrição ou título com essas palavras. */
  function availabilityLabel(row){
    const cells=query('#date,.tablecell-date,[data-column-type="date"],[data-vs-date-status]',row).filter(visible);
    const labels=cells.flatMap(cell=>[cell,...query('span,div,yt-formatted-string',cell)].filter(visible)
      .flatMap(node=>String(node.innerText||node.textContent||'').split(/\r?\n/)).map(normalise));
    if(labels.some(text=>/^(carregado|uploaded)$/.test(text)))return 'uploaded';
    if(labels.some(text=>/^(publicado|published)$/.test(text)))return 'published';
    return null;
  }

  /** Suporta o overlay temporal da miniatura, mas recusa durações contraditórias na mesma linha. */
  function readDuration(scope){
    if(!scope)return '';
    const direct=query('#video-duration,.video-duration,[data-vs-duration],ytcp-thumbnail-overlay-time-status-renderer,ytd-thumbnail-overlay-time-status-renderer,[class*="duration"],[id*="duration"]',scope);
    const thumbnails=query('ytcp-video-thumbnail,ytcp-video-thumbnail-renderer,#thumbnail-container,#video-thumbnail,a#thumbnail,[data-vs-thumbnail]',scope);
    const nodes=[...direct,...thumbnails.flatMap(node=>[node,...query('span,div',node)])].filter(visible);
    const values=[...new Map(nodes.map(node=>(node.innerText||node.textContent||'').trim()).filter(text=>durationSeconds(text)>0)
      .map(text=>[durationSeconds(text),text])).values()];
    return values.length===1?values[0]:'';
  }

  /** A fotografia acompanha um ID específico depois de fechar o popup; não mistura percentagens de outras linhas. */
  function snapshot(options={}) {
    let dialog=null;
    try{dialog=uploadDialog();}catch(error){if(!editForm())throw error;}
    const edit=dialog?null:editForm();
    const form=dialog||(edit?document:null);
    const links = dialog ? query('a[href]',dialog).map(link => videoId(link.href)).filter(Boolean) : [];
    const current = videoId(location.href);
    if (current) links.push(current);
    const ids = [...new Set(links)];
    const target=options.video_id;
    if(target&&!/^[A-Za-z0-9_-]{11}$/.test(target))throw new Error('ID de vídeo inválido.');
    const selected=target?rowFor(target):{row:null,ambiguous:false};
    const notice=target&&saveIntent?.video_id===target?savedNotice(saveIntent):null;
    const matchingDialog=dialog&&(!target||ids.length===1&&ids[0]===target)?dialog:null;
    const scope=selected.row||matchingDialog||notice||(current&&(!target||target===current)?document:null);
    const progress=readProgress(scope,!!selected.row);
    const duration=readDuration(scope),privacy=selected.row?rowPrivacy(selected.row):selectedPrivacy(form||document);
    const label=selected.row?availabilityLabel(selected.row):null;
    const available=!!selected.row&&availableRow(progress,label,duration,privacy);
    if(available)Object.assign(progress,{phase:'complete',upload_complete:true,processing_complete:true,eta_seconds:null});
    const listing=target?[]:candidates();
    const files = dialog ? query('input[type="file"]',dialog).flatMap(input => [...input.files || []]) : [];
    const titleField=form?textField('title-textarea',form):null,descriptionField=form?textField('description-textarea',form):null;
    const stepText=currentStepText(form);
    let pickerOpen=false;try{pickerOpen=!!playlistPicker();}catch{pickerOpen=true;}
    const navItems=form?stepNavItems(form):[],navSteps=new Set(navItems.map(item=>item.step));
    // Página de edição de página única: Detalhes e Visibilidade visíveis ao mesmo tempo (no wizard
    // uma secção está sempre escondida), mais o texto atual do seletor de playlists e o dropdown.
    let playlistSelectionText='';try{if(form){playlistSelectionText=playlistTrigger(form).map(element=>String(element.innerText||element.textContent||'').trim()).join(' ').trim().slice(0,200);}}catch{}
    let privacyDropdown=false;try{privacyDropdown=form?privacyDropdownTrigger(form).length===1:false;}catch{}
    // Rótulo do gatilho de visibilidade (só diagnóstico, para uma releitura cega não ser invisível).
    let privacyTriggerText='';try{if(form&&privacyDropdown){const trigger=privacyDropdownTrigger(form)[0];if(trigger)privacyTriggerText=`${String(trigger.tagName||'').toLowerCase()}:${String(trigger.getAttribute('aria-label')||trigger.innerText||trigger.textContent||'').trim().replace(/\s+/g,' ').slice(0,24)}`;}}catch{}
    const detailsVisible=!!titleField&&!!descriptionField;
    const privacyVisible=!!form&&(privacyChoices(form,'unlisted').some(visible)||privacyDropdown);
    const coexist=detailsVisible&&privacyVisible;
    let audSummary={present:false,not_for_kids:null,text:''};try{if(form)audSummary=audienceSummary(form);}catch{}
    // Contradição POSITIVA de audiência para a guarda de validados: rádio de crianças
    // assinalado (padrões de crianças, nunca os de «não criado») ou resumo corrido presente
    // com a resposta positiva. Sem nada assinalado/renderizado fica false — nunca é prova
    // de crianças (a pergunta do wizard acaba em «?» e já fica fora do resumo).
    let audienceKidsSelected=false;try{audienceKidsSelected=!!form&&((audSummary.present&&audSummary.not_for_kids===false)||query('tp-yt-paper-radio-button,[role="radio"],input[type="radio"]',form).filter(audienceIsKidsRadio).some(audienceIsChecked));}catch{}
    const nextPresentNow=form?presentButton(form,'#next-button',NEXT_LABELS):false;
    // 14/12: candidato lógico a Seguinte (anfitrião+interior+clones colapsados, melhor utilizável
    // no ecrã) — a deteção de habilitado e o clique real passam a concordar com este representante.
    const nextLogical=form?nextButtonCandidate(form):null;
    const saveCandidatesNow=form?saveButtons(form):[];
    const savePresentNow=saveCandidatesNow.some(presentControl);
    // Página única DESACOPLADA do reconhecimento do dropdown: Detalhes visíveis sem botão Seguinte de
    // wizard (e Guardar ou visibilidade reconhecível presentes). Se o dropdown falhar, o erro é próprio
    // e com retrato — nunca uma espera de wizard.
    const singleCandidate=!!edit&&!dialog&&detailsVisible&&!nextPresentNow&&(privacyVisible||savePresentNow);
    const titlePresentField=titleField||textField('title-textarea',form||document),descriptionPresentField=descriptionField||textField('description-textarea',form||document);
    const editUrlVideoId=location.pathname.match(/^\/video\/([^/]+)\/edit(?:\/|$)/)?.[1];
    // Passo ativo da navegação de passos (wizard e edição): rótulo normalizado ou vazio.
    // O regresso «Anterior» aceita botão utilizável NO ECRÃ (o duplicado fora dele nunca conta
    // havendo um no ecrã) ou o item «Detalhes» utilizável quando o passo atual conhecido não é
    // Detalhes — nos dois ámbitos, nunca só na edição (forense 14/12: no wizard o item existia
    // mas o gate só olhava para o botão).
    const activeNavItem=navItems.find(item=>item.active);
    const stepActiveLabel=activeNavItem?activeNavItem.label:'';
    const directUsable=element=>visible(element)&&!element.disabled&&!element.hasAttribute('disabled')&&element.getAttribute('aria-disabled')!=='true';
    const backCandidates=form?clickableCandidates(form,'#back-button,#previous-button',BACK_LABELS):[];
    const backOnScreen=backCandidates.filter(onScreen);
    const backUsable=(backOnScreen.length?backOnScreen:backCandidates).some(directUsable);
    const knownOnDetails=!!(activeNavItem&&activeNavItem.step===0)||/detalhes|details/i.test(stepText)||/detalhes|details/i.test(stepActiveLabel);
    const detailsNavUsable=navItems.filter(item=>item.step===0).some(item=>directUsable(item.element));
    const navRouteUsable=navSteps.has(0)&&detailsNavUsable&&!knownOnDetails;
    return {...channel(),url:location.origin+location.pathname,upload_dialog:!!dialog,
      edit_form:!!edit,edit_video_id:edit?edit.id:null,edit_url_video_id:/^[A-Za-z0-9_-]{11}$/.test(editUrlVideoId||'')?editUrlVideoId:null,
      edit_has_details:!!edit?.hasDetails,edit_has_step_controls:!!edit?.hasStepControls,edit_has_details_dom:!!edit?.hasDetailsDom,
      title_field_present:!!titlePresentField,description_field_present:!!descriptionPresentField,form_ready:!!form,playlist_picker_open:pickerOpen,
      has_selected_file:files.length>0,active_upload:target?progress.phase==='uploading':files.length>0||progress.phase==='uploading'||listing.some(item=>item.phase==='uploading'),
      video_id:target?(scope?target:null):ids.length===1?ids[0]:null,ambiguous_video:selected.ambiguous||!target&&ids.length>1,
      matched:!!scope,row_matched:!!selected.row,
      row_title:selected.row?(query('#video-title,[data-vs-video-title]',selected.row)[0]?.textContent||'').trim().slice(0,100)||null:null,
      content_ready:query('ytcp-video-row,ytcp-video-section,ytcp-videos-list,[data-vs-video-row],[data-vs-content-ready]').some(visible),
      // Campos visíveis, ou passo Detalhes marcado com o campo presente (página de edição/modal por cima).
      details_ready:!!form&&((!!titleField&&!!descriptionField)||(/detalhes|details/i.test(stepText)&&!!titleField)),
      manual_options_changed:manualOptionsChanged,title:fieldValue(titlePresentField),
      description:fieldValue(descriptionPresentField),privacy,
      ...progress,
      duration_text:duration,availability_confirmed:available,availability_label:label,
      step_token:stepToken(form),
      audience_not_for_kids:form?(audienceChoices(form).some(element=>element.checked || element.hasAttribute('checked') || element.getAttribute('aria-checked')==='true')||audSummary.not_for_kids===true):false,
      audience_kids_selected:audienceKidsSelected,
      audience_summary_present:audSummary.present,audience_summary_text:audSummary.text,
      next_enabled:!!nextLogical?.candidate,
      next_clickable:!!nextLogical?.candidate,
      next_present:nextPresentNow,
      // Sem botão Seguinte na página de edição, a navegação de passos (item Visibilidade) é o avanço.
      advance_present:form?(presentButton(form,'#next-button',NEXT_LABELS)||(!!edit&&navSteps.has(3))):false,
      visibility_step_present:navSteps.has(3),step_details_present:navSteps.has(0),step_nav_labels:navItems.map(item=>item.label),step_active_label:stepActiveLabel,
      previous_enabled:form?(enabledButton(form,'#back-button,#previous-button',BACK_LABELS)||navRouteUsable):false,
      previous_present:form?presentButton(form,'#back-button,#previous-button',BACK_LABELS):false,
      previous_clickable:!!form&&(backUsable||navRouteUsable),
      current_step_text:stepText,
      save_enabled:saveCandidatesNow.some(enabledControl),
      save_present:savePresentNow,
      next_button_debug:options.debug_next?nextButtonDebug(form):null,
      save_button_debug:options.debug_next?saveCandidatesDebug(form):null,
      fields_debug:options.debug_next?editFieldsDebug(form||document):null,
      single_page_edit:singleCandidate,details_and_visibility_coexist:coexist,privacy_dropdown_present:privacyDropdown,privacy_trigger_text:privacyTriggerText,
      playlist_selection_text:playlistSelectionText,
      other_extensions:otherExtensions(),translated:translated(),
      candidates:listing};
  }

  /** Compara o nome de um controlo apenas dentro do diálogo ou da barra de criação esperados. */
  function buttonByText(scope, labels) {
    const wanted = labels.map(normalise);
    // Fix: compara o aria-label E o texto visível (um aria-label diferente já não esconde o texto do botão).
    // Aceita também o rótulo como palavra do texto (ex.: texto com ícone), nunca um contentor de vários botões:
    // os elementos procurados são botões/itens, e o resultado é reduzido ao mais interior.
    const found = query('ytcp-button,ytcp-button-shape,ytp-button-shape,tp-yt-paper-button,button,[role="button"],tp-yt-paper-item,ytcp-text-menu-item,[role="menuitem"],a[role="menuitem"]',scope).filter(element => {
      const values = [element.getAttribute('aria-label'), element.innerText, element.textContent].map(normalise).filter(Boolean);
      return values.some(value => wanted.some(label => value===label||value.split(' ').includes(label)));
    }).map(element => {
      // Fix: o invólucro (ex.: ytcp-button com display:contents) pode não ter retângulo próprio;
      // nesse caso usa-se o próprio botão interior em vez de o descartar como "invisível".
      const host = element.closest('ytcp-button,tp-yt-paper-item,[role="menuitem"]');
      return host && visible(host) ? host : element;
    }).filter(visible);
    return innermost(found);
  }

  /** Um controlo e o botão interior do seu anfitrião Polymer (shadow incluso), para leitura de estado. */
  function controlParts(element){
    return [element,...query('button,[role="button"]',element)];
  }
  /** Presente e visível no elemento ou num botão seu interior (anfitrião display:contents conta pelo interior). */
  function presentControl(element){
    return controlParts(element).some(visible);
  }
  /**
   * Utilizável: alguma parte (anfitrião ou botão interior) está visível e não-desativada.
   * Na página de edição o anfitrião pode trazer disabled/aria-disabled desatualizado enquanto o
   * botão interior está utilizável (e vice-versa no diálogo): basta uma parte coerente.
   * O clique real em click() volta a verificar o representante escolhido.
   */
  function enabledControl(element){
    return controlParts(element).some(part=>visible(part)&&!part.disabled&&!part.hasAttribute('disabled')&&part.getAttribute('aria-disabled')!=='true');
  }
  function enabledButton(scope,selector,labels){
    if(query(selector,scope).some(enabledControl))return true;
    return buttonByText(scope,labels).some(enabledControl);
  }
  function presentButton(scope,selector,labels){
    if(query(selector,scope).some(presentControl))return true;
    return buttonByText(scope,labels).some(presentControl);
  }

  /** Representante clicável de um controlo: ele próprio se visível e habilitado; senão a parte
      interior habilitada (anfitrião desativado com botão interior utilizável, ou o inverso). */
  function representatives(element){
    const usable=part=>visible(part)&&!part.disabled&&!part.hasAttribute('disabled')&&part.getAttribute('aria-disabled')!=='true';
    if(usable(element))return [element];
    const inner=innermost(query('button,[role="button"],input[type="radio"],[role="radio"]',element).filter(usable));
    if(inner.length)return inner;
    if(visible(element))return [element];
    return innermost(query('button,[role="button"],input[type="radio"],[role="radio"]',element).filter(visible));
  }
  /** Candidatos clicáveis por ID/seletor e por texto, já reduzidos a representantes visíveis únicos. */
  function clickableCandidates(scope,selector,labels){
    const found=new Set();
    for(const element of query(selector,scope))for(const rep of representatives(element))found.add(rep);
    for(const element of buttonByText(scope,labels))found.add(element);
    return innermost([...found]);
  }
  /** 0.11.30: o X do diálogo (#ytcp-uploads-dialog-close-button, dica «Guardar e fechar») não é o
      botão final; o texto «Guardar» fazia-o contar como Guardar em todos os passos do assistente. */
  function saveCloseControl(element){
    return !!composedClosest(element,'#ytcp-uploads-dialog-close-button,#close-button');
  }
  /** Fonte ÚNICA dos candidatos ao botão final Guardar/Publicar (snapshot, clique e diagnóstico):
      por ID e por texto, sem o X «Guardar e fechar». */
  function saveButtons(scope){
    return scope?clickableCandidates(scope,'#done-button',SAVE_LABELS).filter(element=>!saveCloseControl(element)):[];
  }

  /** Texto do passo atual marcado pelo Studio (ex.: «Detalhes»); vazio se não houver marcador visível. */
  function currentStepText(scope){
    if(!scope)return '';
    // ytcp-step-label[active] é o marcador do wizard de carregamento (14/12): sem ele, o texto do
    // passo atual vinha vazio mesmo com um único passo ativo reconhecível pela navegação de passos.
    const marked=query('[aria-current="step"],[aria-current="true"],[role="tab"][aria-selected="true"],.step[active],[data-step-active="true"],ytcp-step-label[active]',scope).filter(visible);
    const labels=[...new Set(marked.map(element=>String(element.textContent||element.getAttribute('aria-label')||'').trim().slice(0,60)).filter(Boolean))];
    return labels.length===1?labels[0]:'';
  }

  /** Passos conhecidos do wizard (Detalhes → Elementos → Verificações → Visibilidade), PT/EN. */
  const STEP_LABELS=[['detalhes','details'],['elementos do video','video elements'],['verificacoes','checks'],['visibilidade','visibility']];
  function stepOfLabel(label){
    return STEP_LABELS.findIndex(list=>list.some(word=>label===word||label.endsWith(' '+word)||label.startsWith(word+' ')));
  }
  /** Itens de navegação de passos visíveis (na página de edição são a esquerda do editor; no diálogo, o topo do wizard). */
  function stepNavItems(scope){
    if(!scope)return [];
    const found=[];
    for(const element of query('[role="tab"],[role="menuitem"],tp-yt-paper-item,ytcp-text-menu-item,ytcp-step-label,button,[role="button"],li,a,[aria-current]',scope)){
      if(!visible(element))continue;
      const label=normalise(element.getAttribute('aria-label')||element.innerText||element.textContent);
      const step=stepOfLabel(label);
      if(step<0)continue;
      const active=element.getAttribute('aria-current')==='step'||element.getAttribute('aria-current')==='true'||element.getAttribute('aria-selected')==='true'||element.hasAttribute('active')||element.getAttribute('data-active')==='true'||element.classList?.contains('active');
      for(const rep of representatives(element))found.push({element:rep,step,label,active});
    }
    const elements=innermost(found.map(item=>item.element));
    return elements.map(element=>found.find(item=>item.element===element)).filter(Boolean);
  }

  /** Retrato dos candidatos a Seguinte para diagnóstico de timeout (só quando pedido explicitamente). */
  function nextButtonDebug(form){
    if(!form)return 'sem formulário';
    const format=element=>{
      try{return `${element.tagName.toLowerCase()}#${element.id||'-'} text=${JSON.stringify(String(element.innerText||element.textContent||'').trim().slice(0,30))} aria=${JSON.stringify(element.getAttribute('aria-label')||'')} disabled=${!!element.disabled} ariaDisabled=${element.getAttribute('aria-disabled')} visible=${visible(element)} rects=${element.getClientRects().length}`;}catch{return '?';}
    };
    const byId=query('#next-button',form);
    const byText=buttonByText(form,NEXT_LABELS);
    const named=query('[name="UNLISTED"],[value="UNLISTED"]',form);
    let picker='?';try{picker=String(!!playlistPicker());}catch{picker='erro';}
    // Botões do seletor aberto (só diagnóstico): inclui shadow roots fechados via openOrClosedShadowRoot.
    let pickerButtons='-';
    try{
      const host=playlistPicker();
      if(host){
        const own=query('button,[role="button"],ytcp-button,tp-yt-paper-button',host);
        const closed=[];
        for(const element of [host,...query('*',host)]){const root=shadowOf(element);if(root)closed.push(...root.querySelectorAll('button,[role="button"],ytcp-button'));}
        pickerButtons=[...new Set([...own,...closed])].slice(0,8).map(format).join(' | ');
      }
    }catch{pickerButtons='erro';}
    // Enumeração dos candidatos a gatilho de visibilidade (diagnóstico quando o dropdown não é reconhecido).
    let privacyTriggers='-';
    try{
      const cands=query('ytcp-button,ytcp-button-shape,button,[role="button"],[aria-haspopup],[role="combobox"],select',form).filter(visible)
        .filter(element=>privacyLabelValue(element.getAttribute('aria-label')||element.innerText||element.textContent)||element.matches('select'));
      privacyTriggers=cands.slice(0,6).map(element=>`${element.tagName.toLowerCase()}#${element.id||'-'} role=${element.getAttribute('role')||'-'} haspopup=${element.getAttribute('aria-haspopup')||'-'} text=${JSON.stringify(String(element.innerText||element.textContent||'').trim().slice(0,30))}`).join(' | ')||'nenhum';
    }catch{privacyTriggers='erro';}
    return `byId=[${byId.map(format).join(' | ')}] byText=[${byText.map(format).join(' | ')}] stepNav=[${stepNavItems(form).map(item=>item.label+(item.active?'*':'')).join(',')}] visibilityNamed=${named.length}/visible=${named.filter(visible).length}/onScreen=${named.filter(onScreen).length} pickerOpen=${picker} pickerButtons=[${pickerButtons}] privacyTriggers=[${privacyTriggers}] audienceSummary=${JSON.stringify((()=>{try{return audienceSummary(form).text;}catch{return '';}})())}`;
  }

  /** Remove candidatos repetidos em que um contém o outro (fica o mais interior, que é o que recebe o clique). */
  function innermost(elements){
    // Na árvore composta: anfitrião Polymer e botão interior (shadow) são o MESMO controlo.
    return innermostComposed(elements);
  }

  /** Devolve a ligação (a[href]) que contém o elemento, atravessando shadow roots; âncoras "#" e javascript: não contam. */
  function linkAround(element){
    for(let node=element;node;node=node.parentElement||node.getRootNode?.().host){
      if(node.matches?.('a[href]')){
        const href=String(node.getAttribute('href')||'').trim();
        if(href&&!href.startsWith('#')&&!/^javascript:/i.test(href))return node;
      }
    }
    return null;
  }

  /** Clicar num controlo desativado ou desaparecido nunca é tratado como sucesso.
      0.11.3: os passos automáticos nunca clicam numa ligação (mudaria a página do envio a meio). */
  function click(element,{allowLink=false}={}) {
    if (!visible(element) || element.disabled || element.hasAttribute('disabled') || element.getAttribute('aria-disabled')==='true') throw new Error('O controlo do Studio ainda não está disponível.');
    if (!allowLink&&linkAround(element)) throw new Error('Recusei clicar: o alvo é uma ligação que mudaria de página.');
    element.scrollIntoView({block:'center',inline:'nearest'});
    element.click();
  }

  /** Uma nova tarefa limpa apenas as intenções de navegação; nunca cancela um vídeo já selecionado. */
  function prepareEntry(){
    const state=snapshot();
    if(state.active_upload || state.has_selected_file || state.upload_dialog && state.video_id)throw new Error('Já existe um carregamento neste separador.');
    createRequested=false;uploadRequested=false;saveIntent=null;stashSaveState();
    return {ready:true};
  }

  /** Abre a janela de upload; esta ação ainda não seleciona nem envia um ficheiro. */
  function openUpload() {
    const existing = uploadDialog();
    if (existing) {
      const state = snapshot();
      if (state.has_selected_file || state.active_upload || state.video_id) throw new Error('O diálogo já pertence a outro carregamento.');
      return {opened:true};
    }
    // Antes de escolher o ficheiro ainda não há envio: aqui uma ligação do menu Criar pode ser seguida.
    // Hotfix: se o clique anterior não teve efeito (página a hidratar, separador em segundo plano), tenta outra vez.
    if((uploadRequested||createRequested)&&Date.now()-requestedAt>=RETRY_CLICK_MS){uploadRequested=false;createRequested=false;}
    if(uploadRequested)return {opened:false,wait:true};
    // Um host display:contents pode não ter retângulo próprio; valida os controlos visíveis dentro dele.
    const menus=query('ytcp-text-menu,tp-yt-paper-listbox,ytcp-paper-listbox,[role="menu"],[role="listbox"]',document);
    const menuItems=[...new Set(menus.flatMap(menu=>buttonByText(menu,['Carregar vídeos','Upload videos'])))];
    if(menuItems.length){click(unique(menuItems,'Carregar vídeos no menu Criar'),{allowLink:true});uploadRequested=true;requestedAt=Date.now();return {opened:false,wait:true};}
    if(createRequested)return {opened:false,wait:true};
    const create = query('#create-icon,ytcp-button[aria-label="Criar"],ytcp-button[aria-label="Create"],button[aria-label="Criar"],button[aria-label="Create"]')
      .map(element => element.closest('ytcp-button,button') || element);
    if(create.filter(visible).length){click(unique(create,'o botão Criar'),{allowLink:true});createRequested=true;requestedAt=Date.now();return {opened:false,menu:true};}
    const direct=buttonByText(document,['Carregar vídeos','Upload videos']);
    click(unique(direct,'o botão Carregar vídeos'),{allowLink:true});uploadRequested=true;requestedAt=Date.now();
    return {opened:false,wait:true};
  }

  // Invisíveis do editor (ZWSP/ZWNJ/ZWJ/word-joiner/BOM) e CRLF não contam como diferença de
  // texto ao reler/preencher (menções e parágrafos do contenteditable trazem-nos da página).
  const normFieldText = value => String(value ?? '').normalize('NFC').replace(/[\u200b-\u200d\u2060\ufeff]/g,'').replace(/\r\n?/g,'\n').replace(/\u00a0/g,' ').replace(/\s+/g,' ').trim();

  /** Foco + selecionar tudo num campo, para a inserção seguinte substituir o conteúdo
      (placeholder incluído). Devolve o texto selecionado, se legível. */
  function focusAndSelectAll(element) {
    try { element.scrollIntoView({block:'center',inline:'nearest'}); } catch {}
    element.focus();
    if (element.matches('input,textarea')) {
      try { element.select?.(); } catch {
        try { element.setSelectionRange?.(0,String(element.value||'').length); } catch {}
      }
      return;
    }
    try { document.execCommand?.('selectAll',false,null); } catch {}
    // A seleção pode viver na shadow root do editor: garantir o intervalo também aí.
    try {
      const selection=element.getRootNode?.().getSelection?.()||document.getSelection?.();
      const range=document.createRange();
      range.selectNodeContents(element);
      selection?.removeAllRanges();
      selection?.addRange(range);
    } catch {}
  }

  /** contenteditable como edição humana: comando de edição real (selectAll + insertText),
      que os editores Polymer respeitam e sincronizam para o modelo. Só conta como sucesso
      se a releitura imediata bater certo (normalizado); o chamador cai para o degrau seguinte. */
  function execInsertText(element,value) {
    try {
      if (typeof document.execCommand!=='function') return false;
      selfEditUntil=Date.now()+5000;
      focusAndSelectAll(element);
      if (!document.execCommand('insertText',false,value)) return false;
      return normFieldText(fieldValue(element))===normFieldText(value);
    } catch { return false; }
  }

  /** Define um campo sem interpretar HTML do utilizador; devolve o degrau usado.
      input/textarea: setter nativo + eventos (precedente do wizard/pesquisa). contenteditable:
      execCommand humano primeiro; se não confirmar, texto direto + eventos (degrau anterior).
      O blur/commit corre nos dois casos — editores Polymer só guardam o modelo no commit. */
  function setText(element, value) {
    try { element.scrollIntoView({block:'center',inline:'nearest'}); } catch {}
    element.focus();
    let rung='native';
    if (element.matches('input,textarea')) {
      const prototype = element.tagName==='TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(prototype,'value').set.call(element,value);
    } else if (execInsertText(element,value)) {
      rung='execCommand';
    } else {
      focusAndSelectAll(element);
      element.textContent = value;
      rung='fallback-textContent';
    }
    element.dispatchEvent(new InputEvent('input',{bubbles:true,composed:true,inputType:'insertText',data:value}));
    element.dispatchEvent(new Event('change',{bubbles:true,composed:true}));
    element.blur();
    // Na página de edição a validação do Studio pode só correr no commit (blur/focusout).
    element.dispatchEvent(new FocusEvent('focusout',{bubbles:true,composed:true}));
    element.dispatchEvent(new Event('change',{bubbles:true,composed:true}));
    return rung;
  }

  /** Prepara UM campo da página de edição para a inserção CDP do trabalhador (degrau final):
      foco + seleção total, sem escrever nada. Devolve a descrição do campo preparado. */
  function prepareEditField(field) {
    const id=field==='description'?'description-textarea':'title-textarea';
    const dialog=formScope(true);
    const element=textField(id,dialog);
    if (!element) throw new Error(`A interface de detalhes mudou. Revê o formulário no Studio. Campos: ${editFieldsDebug(dialog).slice(0,340)}`);
    selfEditUntil=Date.now()+10000; // a inserção CDP do trabalhador chega logo a seguir (attach incluído)
    focusAndSelectAll(element);
    return {prepared:true,field:id,candidate:describeFieldCandidate(element),contenteditable:!!element.isContentEditable||element.getAttribute('contenteditable')!==null};
  }

  /** Confirma commit/blur num campo depois da inserção CDP, para o modelo Polymer habilitar Guardar.
      A inserção CDP já entregou eventos trusted com o texto real; este input sintético só força a
      sincronização pela leitura do DOM — sem data inventado (data:'' com insertText anunciava uma
      inserção vazia que nunca houve; a escada de escrita em setText usa sempre o valor real). */
  function commitEditField(field) {
    const id=field==='description'?'description-textarea':'title-textarea';
    const dialog=formScope(true);
    const element=textField(id,dialog);
    if (!element) return {committed:false};
    selfEditUntil=Date.now()+4000;
    try { element.dispatchEvent(new InputEvent('input',{bubbles:true,composed:true})); } catch {}
    try { element.dispatchEvent(new Event('change',{bubbles:true,composed:true})); } catch {}
    try { element.blur(); } catch {}
    try { element.dispatchEvent(new FocusEvent('focusout',{bubbles:true,composed:true})); } catch {}
    return {committed:true,value_len:fieldValue(element).length};
  }

  /** Preenche só o diálogo de envio já reservado e confere o resultado no DOM.
      Verifica título/descrição ([campos-edicao]) ANTES da audiência para que uma falha de texto
      escale sempre para CDP (Input.insertText) em vez de ficar presa na audiência. */
  function fillDetails(job) {
    const dialog = formScope(true);
    const title = textField('title-textarea',dialog), description = textField('description-textarea',dialog);
    if (!title || !description) throw new Error(`A interface de detalhes mudou. Revê o formulário no Studio. Campos: ${editFieldsDebug(dialog).slice(0,400)}`);
    const norm = normFieldText;
    const titleRung = norm(fieldValue(title))===norm(job.title) ? 'already' : setText(title,job.title);
    const descriptionRung = norm(fieldValue(description))===norm(job.description) ? 'already' : setText(description,job.description);
    const textCheck = snapshot();
    if (norm(textCheck.title)!==norm(job.title) || norm(textCheck.description)!==norm(job.description))
      // Marcador [campos-edicao]: o trabalhador responde com UMA passagem CDP (Input.insertText)
      // nos campos em falta e volta a reler; sem CDP confirmado, este erro (com retrato) propaga.
      throw new Error(`O Studio não confirmou os textos preenchidos. [campos-edicao] titulo=${norm(textCheck.title)===norm(job.title)?'ok':'difere'} descricao=${norm(textCheck.description)===norm(job.description)?'ok':'difere'} degraus=${titleRung}/${descriptionRung} Campos: ${editFieldsDebug(dialog).slice(0,380)}`);
    const audienceVia=selectAudience(dialog);
    const result = snapshot();
    return {title_matches:true,description_matches:true,audience_selected:result.audience_not_for_kids,audience_via:audienceVia,title_rung:titleRung,description_rung:descriptionRung};
  }

  /* Playlist do jogo: só escolhe uma playlist que JÁ exista no canal (nunca cria uma, porque uma
     playlist nova no Studio é pública por omissão e mostraria vídeos não listados). Cada chamada faz
     um só passo; o fluxo repete até {done:true}. Qualquer dúvida devolve {done:true} sem escolher. */
  let playlistFor=null,playlistClosed=null;
  function playlistPicker(){
    const hosts=query('ytcp-playlist-dialog',document);
    const dialogsOf=host=>query('tp-yt-paper-dialog,[role="dialog"]',host);
    // Aberto de verdade = diálogo interior visível. Host visível sem diálogo aberto é resíduo
    // (não bloqueia o formulário); vários abertos: o primeiro — o fecho em poll fecha os outros.
    const opened=hosts.filter(host=>dialogsOf(host).some(visible));
    if(opened.length)return opened[0];
    const noDialog=hosts.filter(host=>visible(host)&&!dialogsOf(host).length);
    return noDialog.length===1?noDialog[0]:null;
  }
  function playlistTrigger(dialog){
    // Só o próprio menu da playlist: uma ligação "Saber mais"/"Nova playlist" nunca é candidata.
    const found=query('ytcp-video-metadata-playlists',dialog).flatMap(section=>query('ytcp-text-dropdown-trigger,ytcp-dropdown-trigger,[role="button"]',section)).filter(visible).filter(element=>!linkAround(element));
    if (found.length) return innermostComposed(found);
    // Página única sem esse host: gatilho junto ao rótulo «Playlists» (texto do contentor próximo).
    const nearLabel = query('ytcp-text-dropdown-trigger,ytcp-dropdown-trigger,[role="button"],button,[role="combobox"]', dialog).filter(visible).filter(element => !linkAround(element))
      .filter(element => !privacyLabelValue(element.getAttribute('aria-label') || element.innerText || element.textContent))
      .filter(element => {
        for (let node = element, hops = 0; node && hops < 5; node = node.parentElement || node.getRootNode?.().host, hops++) {
          if (node === document.body || node === document.documentElement) return false;
          const text = normalise(node.innerText || '');
          if (text.length > 200) return false;
          const at = text.indexOf('playlists');
          if (at >= 0) return at < 80;
        }
        return false;
      });
    return innermostComposed(nearLabel);
  }
  /** Caixa assinalada por aria-checked, propriedade checked ou classe de estado (Polymer). */
  function playlistBoxChecked(element) {
    // Estado na árvore composta: anfitrião, input interior ou [role=checkbox] — qualquer parte assinalada conta.
    const parts=[element,...query('input[type="checkbox"],[role="checkbox"]',element)];
    const host=element.closest?.('tp-yt-paper-checkbox,ytcp-checkbox-lit,[role="checkbox"]');
    if(host)parts.push(host);
    return parts.some(part=>part.getAttribute?.('aria-checked')==='true'||part.checked===true||/(^|\s)(checked|iron-selected)(\s|$)/.test(String(part.className||'')));
  }
  /** Grupos de fecho do seletor por prioridade (um picker normal tem Cancelar E Concluído:
      nunca misturar os grupos num total único). Dentro de cada grupo só conta exatamente 1. */
  function playlistCloseGroups(picker,{doneOnly=false}={}){
    const repsOf=elements=>innermost([...new Set(elements.flatMap(element=>representatives(element)))].filter(visible));
    const groups=[];
    if(!doneOnly){
      groups.push(innermost(buttonByText(picker,['Cancelar','Cancel'])));
      groups.push(repsOf(query('#cancel-button',picker)));
      groups.push(innermost([...buttonByText(picker,['Fechar','Close']),...repsOf(query('#close-button,[aria-label="Fechar"],[aria-label="Close"]',picker))]));
    }
    groups.push(innermost([...buttonByText(picker,['Concluido','Concluído','Concluir','Done']),...repsOf(query('#done-button',picker))]));
    return groups;
  }
  /** Escape como o browser o entregaria a um diálogo Polymer: keydown+keyup com bubbles/composed. */
  function dispatchEscape(){
    const event=type=>new KeyboardEvent(type,{key:'Escape',code:'Escape',keyCode:27,which:27,bubbles:true,composed:true,cancelable:true});
    const targets=new Set([document.activeElement,document.body]);
    for(const element of query('tp-yt-paper-dialog,[role="dialog"]',document))targets.add(element);
    const picker=(()=>{try{return playlistPicker();}catch{return null;}})();
    if(picker)targets.add(picker);
    for(const target of targets){if(!target||!target.dispatchEvent)continue;target.dispatchEvent(event('keydown'));target.dispatchEvent(event('keyup'));}
    document.dispatchEvent(event('keydown'));document.dispatchEvent(event('keyup'));
  }
  /** Fecha o seletor aberto sem falhar por falta de candidatos: botão único, senão Escape borbulhante.
      Devolve true se o seletor já não está detetável. Nunca clica com ambiguidade. */
  function tryClosePlaylistPicker({doneOnly=false}={}){
    let picker=null;try{picker=playlistPicker();}catch{try{dispatchEscape();}catch{}return false;}
    if(!picker)return true;
    for(const group of playlistCloseGroups(picker,{doneOnly})){
      if(group.length!==1)continue;
      try{click(group[0]);}catch{}
      try{if(!playlistPicker())return true;}catch{}
    }
    try{if(playlistPicker())dispatchEscape();}catch{}
    try{return !playlistPicker();}catch{return false;}
  }
  function playlistLabel(box){
    const own=normalise(box.getAttribute('aria-label'));
    const lines=[];
    for(let node=box,hops=0;node&&hops<6;node=node.parentElement||node.getRootNode?.().host,hops++){
      for(const line of String(node.innerText||node.textContent||'').split('\n')){
        const value=normalise(line);
        if(value&&value.length<=120&&!lines.includes(value))lines.push(value);
      }
      if(node.matches?.('ytcp-ve,li,[role="listitem"],label'))break;
    }
    return {own,lines};
  }
  /** Escada da playlist em lista longa/virtualizada (um passo por chamada, sem declarar
      «missing» na primeira sondagem sem correspondência): (a) filtrar pelo campo de pesquisa
      DENTRO do seletor; (b) rolar o contentor da lista um ecrã por chamada até ao fundo ou à
      estagnação; (c) só então, com caixas enumeradas >0 em várias sondagens, declarar missing. */
  let playlistSearchState=null;
  function playlistSearchStateFor(job) {
    const name=normalise(job.playlist);
    if (!playlistSearchState||playlistSearchState.jobId!==job.id||playlistSearchState.name!==name)
      playlistSearchState={jobId:job.id,name,filtered:false,searchSeen:false,scrolls:0,stagnant:0,noContainerPolls:0,boxesPolls:0,totalPolls:0,lastDump:null};
    return playlistSearchState;
  }
  /** Campo de pesquisa visível DENTRO do seletor (pontuação estilo contentSearchInputs,
      checkboxes/rádios/ficheiro e campos do formulário excluídos); vencedor único com score>0. */
  function playlistSearchInput(picker) {
    const pickerRect=picker.getBoundingClientRect?.();
    const candidates=query('input,[role="searchbox"],[contenteditable="true"]',picker).filter(visible).filter(isEditableField)
      .filter(element=>!element.matches('input')||!['checkbox','radio','file','hidden'].includes(String(element.getAttribute('type')||'').toLowerCase()))
      .filter(element=>!['title-textarea','description-textarea'].includes(element.id||''));
    const scored=candidates.map(element=>{
      let host='';
      for (let node=element;node;node=node.parentElement||node.getRootNode?.().host) {
        if (/search|pesquis|filter/i.test(node.tagName||'')||/search|pesquis|filter/i.test(String(node.id||''))) { host=String(node.tagName||'').toLowerCase(); break; }
      }
      const hay=normalise([element.getAttribute('placeholder'),element.getAttribute('aria-label'),element.id,element.getAttribute('type'),host].join(' '));
      let score=0;
      if (hay.includes('pesquis')||hay.includes('search')||hay.includes('filtrar')||hay.includes('filter')) score+=4;
      if (/search|pesquis|filter/i.test(host)) score+=3;
      if (element.getAttribute('type')==='search'||element.getAttribute('role')==='searchbox') score+=2;
      try { const rect=element.getBoundingClientRect(); if (pickerRect&&element.matches('input')&&rect.top-pickerRect.top<Math.max(120,pickerRect.height*0.25)) score+=1; } catch {}
      return {element,score};
    });
    if (!scored.length) return null;
    scored.sort((a,b)=>b.score-a.score);
    return scored[0].score>0&&scored[1]?.score!==scored[0].score?scored[0].element:null;
  }
  /** Contentor rolável da lista do seletor: o que contém as caixas e tem scrollHeight>clientHeight. */
  function playlistScrollContainer(picker,boxes) {
    const containers=[picker,...query('*',picker)].filter(element=>{
      try { return element.clientHeight>0&&element.scrollHeight>element.clientHeight+4; } catch { return false; }
    });
    if (!containers.length) return null;
    containers.sort((a,b)=>
      (boxes.some(box=>composedContains(b,box))?1:0)-(boxes.some(box=>composedContains(a,box))?1:0)
      ||(b.scrollHeight-b.clientHeight)-(a.scrollHeight-a.clientHeight));
    return containers[0];
  }
  function choosePlaylist(job){
    const name=normalise(job.playlist);
    if(!name)return {done:true,skipped:true};
    if(playlistFor!==job.id){playlistFor=job.id;playlistClosed=null;playlistSearchState=null;}
    const dialog=formScope(true),picker=playlistPicker();
    if(!picker){
      const trigger=playlistTrigger(dialog);
      if(playlistClosed){
        const text=normalise(trigger.map(element=>element.innerText).join(' '));
        return {done:true,[playlistClosed]:true,confirmed:playlistClosed==='chosen'&&text.includes(name),
          ...(playlistClosed==='missing'&&playlistSearchState?.lastDump?{enumerated:playlistSearchState.lastDump.enumerated,labels:playlistSearchState.lastDump.labels}:{})};
      }
      // Página única já com esta playlist no gatilho («Selecionar» = nenhuma): não abrir o seletor.
      const currentText=normalise(trigger.map(element=>element.innerText||element.textContent||'').join(' '));
      if(name&&currentText.includes(name)){playlistClosed='chosen';return {done:true,chosen:true,already:true,confirmed:true};}
      click(unique(trigger,'o seletor de playlists'));
      return {done:false,opening:true};
    }
    const boxes=innermost(query('[role="checkbox"],tp-yt-paper-checkbox,ytcp-checkbox-lit,input[type="checkbox"]',picker).filter(element=>(visible(element)||controlParts(element).some(visible))
      &&(element.matches('tp-yt-paper-checkbox,ytcp-checkbox-lit')||element.hasAttribute('aria-checked')||element.type==='checkbox'||element.checked===true||/(^|\s)(checked|iron-selected)(\s|$)/.test(String(element.className||'')))));
    const exact=boxes.filter(box=>{const label=playlistLabel(box);return label.own===name||label.lines.includes(name);});
    const fuzzy=exact.length?[]:boxes.filter(box=>{const label=playlistLabel(box);return label.own.includes(name)||label.lines.some(line=>line.includes(name));});
    const matches=exact.length?exact:(fuzzy.length===1?fuzzy:[]);
    if(matches.length>1)throw new Error('Há mais do que uma playlist com este nome.');
    const search=playlistSearchStateFor(job);
    search.totalPolls++;
    if(boxes.length)search.boxesPolls++;
    const dump={enumerated:boxes.length,labels:[...new Set(boxes.flatMap(box=>{const label=playlistLabel(box);return [label.own,...label.lines].filter(Boolean);}))].slice(0,12).map(text=>String(text).slice(0,60))};
    search.lastDump=dump;
    if(!matches.length){
      // (a) Filtrar pelo campo de pesquisa do próprio seletor (um passo por chamada).
      const input=playlistSearchInput(picker);
      if(input){
        search.searchSeen=true;
        if(normalise(fieldValue(input))!==name){
          setText(input,String(job.playlist||''));
          search.filtered=true;
          return {done:false,filtering:true,...dump,scrolls:search.scrolls};
        }
        search.filtered=true; // já tinha o nome (pré-filtrado/renderizado)
      }
      // (b) Rolar a lista um ecrã por chamada até ao fundo; sem movimento em 2 chamadas = estagnação.
      const container=playlistScrollContainer(picker,boxes);
      if(container){
        search.noContainerPolls=0;
        const topBefore=container.scrollTop,atBottom=topBefore+container.clientHeight>=container.scrollHeight-2;
        if(atBottom)search.stagnant=Math.max(search.stagnant,2);
        else if(search.scrolls<60){
          container.scrollTop=topBefore+container.clientHeight;
          search.scrolls++;
          if(container.scrollTop===topBefore)search.stagnant++;else search.stagnant=0;
          return {done:false,scrolling:true,...dump,scrolls:search.scrolls};
        }
      }else search.noContainerPolls++;
      // (c) Missing SÓ com filtro e scroll esgotados e enumeração sustentada (>0 em várias
      // sondagens, ou lista filtrada vazia persistente): fecha sem escolher nada (botão único
      // ou Escape); nunca falha por 0 candidatos, porque um seletor aberto sobre o formulário
      // bloquearia o Seguinte. O dump (contagem+rótulos) segue no resultado para diagnóstico.
      const searchDone=!input||search.filtered;
      const scrollDone=container?(container.scrollTop+container.clientHeight>=container.scrollHeight-2||search.stagnant>=2||search.scrolls>=60):search.noContainerPolls>=2;
      const enumeratedEnough=search.boxesPolls>=3||(search.filtered&&search.totalPolls>=5);
      if(searchDone&&scrollDone&&enumeratedEnough){
        playlistClosed='missing';tryClosePlaylistPicker();
        return {done:false,closing:true,missing_pending:true,...dump,scrolls:search.scrolls,search:search.filtered?'filtered':(search.searchSeen?'seen':'none')};
      }
      return {done:false,searching:true,...dump,scrolls:search.scrolls,filtered:search.filtered};
    }
    if(!playlistBoxChecked(matches[0])){
      // Escada de alvos verificada: o Polymer pode ouvir no input interior, no anfitrião ou na linha
      // do rótulo — clica um de cada vez e só continua se a caixa continuar desassinalada.
      const targets=[];
      const innerInput=query('input[type="checkbox"]',matches[0])[0];
      if(innerInput)targets.push(innerInput);
      targets.push(matches[0]);
      for(let node=matches[0],hops=0;node&&hops<6;node=node.parentElement||node.getRootNode?.().host,hops++){
        if(node.matches?.('ytcp-ve,li,[role="listitem"]')&&visible(node)){targets.push(node);break;}
      }
      for(const target of targets){
        try{click(target);}catch{}
        if(playlistBoxChecked(matches[0]))break;
      }
      return {done:false,checking:true};
    }
    playlistClosed='chosen';tryClosePlaylistPicker({doneOnly:true});return {done:false,closing:true};
  }
  /** Fecha um diálogo de carregamento que ficou VAZIO depois de uma falha (nunca um com vídeo). */
  function closeEmptyDialog(){
    const dialog=uploadDialog();
    if(!dialog)return {closed:false,none:true};
    const state=snapshot();
    if(state.has_selected_file||state.active_upload||state.video_id)return {closed:false,owned:true};
    const close=innermost(query('#close-button,[aria-label="Fechar"],[aria-label="Close"]',dialog).filter(visible));
    click(unique(close,'o botão Fechar do diálogo vazio'));
    return {closed:true};
  }
  function closePlaylist(){
    let open=false;try{open=!!playlistPicker();}catch{open=true;}
    if(!open)return {closed:true};
    // Botão de fecho único (Cancelar/Fechar/Concluído) ou Escape borbulhante em vários alvos;
    // o chamador repete enquanto {closed:false}, por isso o estado é relido já a seguir.
    tryClosePlaylistPicker();
    try{return {closed:!playlistPicker()};}catch{return {closed:false};}
  }

  /** Localiza o botão visível; o clique real do worker mantém a ativação necessária ao seletor Chrome. */
  function chooseFile(){
    const dialog=uploadDialog(true),state=snapshot();
    if(state.has_selected_file||state.video_id||state.active_upload)throw new Error('Este diálogo já contém um carregamento. Não será selecionado outro ficheiro.');
    // Hotfix: além do texto, aceita o ID estável do Studio (#select-files-button) se o rótulo ainda não estiver renderizado.
    let found=buttonByText(dialog,['Selecionar ficheiros','Selecionar arquivos','Select files','Selecionar ficheiro','Select file']);
    // Fix: planos B por estrutura, independentes do texto e do invólucro sem retângulo.
    if(!found.length)found=innermost(query('#select-files-button,#select-files-button button,#select-files-button [role="button"]',dialog).filter(visible));
    if(!found.length)found=innermost(query('ytcp-uploads-file-picker button,ytcp-uploads-file-picker [role="button"],ytcp-uploads-file-picker ytcp-button',dialog).filter(visible));
    const button=unique(found,'Selecionar ficheiros');
    button.scrollIntoView({block:'center',inline:'nearest'});
    const rect=button.getBoundingClientRect(),x=rect.x+rect.width/2,y=rect.y+rect.height/2;
    if(x<0||y<0||x>innerWidth||y>innerHeight)throw new Error('O botão de selecionar ficheiro não está no ecrã.');
    return {x,y};
  }

  /** Confirma nome/tamanho ou a transição para Detalhes com o nome original, sem ler bytes do vídeo. */
  function selectionProbe(job){
    const dialog=formScope(true);
    return {files:query('input[type="file"]',dialog).flatMap(input=>[...input.files||[]].map(file=>({name:file.name,size:file.size}))),
      details_ready:!!textField('title-textarea',dialog)&&!!textField('description-textarea',dialog),
      filename_matches:normalise(dialog.textContent).includes(normalise(job.filename))};
  }

  /** Mesmo botão Seguinte lógico: contenção na árvore composta (anfitrião+interior) ou id efetivo
      igual (o próprio id, ou o do anfitrião #next-button) — clones responsivos colapsam num grupo. */
  function sameLogicalNext(a,b){
    if(a===b||composedContains(a,b)||composedContains(b,a))return true;
    const effectiveId=element=>String(composedClosest(element,'#next-button')?.id||element.id||'');
    const idA=effectiveId(a),idB=effectiveId(b);
    return !!idA&&idA===idB;
  }
  /** Único candidato lógico a Seguinte (14/12, como previousStep/logicalSaveCandidate): candidatos
      por ID/texto expandidos a representantes (anfitrião desativado -> botão interior utilizável),
      colapsados por grupo lógico; vence o utilizável NO ECRÃ (o clone fora do ecrã nunca conta
      havendo um utilizável visível no ecrã). Mais do que um grupo lógico recusa sem clique. */
  function nextButtonCandidate(scope){
    const usable=element=>visible(element)&&!element.disabled&&!element.hasAttribute?.('disabled')&&element.getAttribute?.('aria-disabled')!=='true';
    const candidates=clickableCandidates(scope,'#next-button',NEXT_LABELS);
    if(!candidates.length)return null;
    const pool=[...new Set(candidates.flatMap(element=>[element,...representatives(element),...controlParts(element)]))].filter(visible);
    if(!pool.length)return null;
    const groups=[],grouped=new Set();
    for(const element of pool){
      if(grouped.has(element))continue;
      const group=[element];grouped.add(element);
      const queue=[element];
      while(queue.length){
        const member=queue.shift();
        for(const other of pool)if(!grouped.has(other)&&sameLogicalNext(member,other)){group.push(other);grouped.add(other);queue.push(other);}
      }
      groups.push(group);
    }
    if(groups.length!==1)return {candidate:null,ambiguous:true,groups:groups.length};
    const usablePool=innermostComposed(groups[0].filter(usable));
    const ordered=usablePool.length?usablePool:groups[0].filter(usable);
    if(!ordered.length)return {candidate:null,groups:1};
    const isNextButton=element=>element.id==='next-button'||!!composedClosest(element,'#next-button');
    const candidate=[...ordered].sort((a,b)=>{
      const screen=(onScreen(b)?1:0)-(onScreen(a)?1:0);
      if(screen)return screen;
      return (isNextButton(b)?1:0)-(isNextButton(a)?1:0);
    })[0];
    return {candidate,groups:1};
  }

  /** Avança um único passo conhecido; o controlador volta a observar antes do próximo clique. */
  function nextStep() {
    const dialog = formScope(true);
    // Representante lógico único (ID estável ou texto; interior utilizável quando o anfitrião
    // traz disabled desatualizado; clone no ecrã antes do clone fora dele).
    const logical=nextButtonCandidate(dialog);
    if(logical?.candidate){click(logical.candidate);return {advanced:true};}
    if(logical?.ambiguous)throw new Error(`Não foi possível identificar o botão Seguinte com segurança (${logical.groups} candidatos).`);
    if(logical)throw new Error('O controlo do Studio ainda não está disponível.');
    // Página de edição sem botão Seguinte de wizard: avança pela navegação de passos
    // (passo seguinte ao atual; sem passo atual legível, diretamente para Visibilidade).
    if(editForm()){
      const items=stepNavItems(dialog),current=stepOfLabel(normalise(currentStepText(dialog)));
      const target=items.find(item=>item.step===current+1)||items.find(item=>item.step===3)||items[1];
      if(target){click(unique(items.filter(item=>item.step===target.step).map(item=>item.element),'o próximo passo'));return {advanced:true,via:'step_nav'};}
    }
    throw new Error('Não foi possível identificar o botão Seguinte com segurança (0 candidatos).');
  }

  /** Regressa uma etapa no mesmo vídeo para recuperar metadados interrompidos pela suspensão.
      Só candidatos diretamente utilizáveis (representante interior quando o anfitrião está
      desativado — nunca o anfitrião desativado), com preferência pelo Anterior NO ecrã quando
      há duplicado fora dele; sem botão utilizável, a entrada «Detalhes» da navegação. */
  function previousStep(){
    const dialog=formScope(true);
    const usable=element=>visible(element)&&!element.disabled&&!element.hasAttribute('disabled')&&element.getAttribute('aria-disabled')!=='true';
    const candidates=clickableCandidates(dialog,'#back-button,#previous-button',BACK_LABELS).filter(usable);
    const onscreen=candidates.filter(onScreen);
    const buttons=onscreen.length?onscreen:candidates;
    if(buttons.length){click(unique(buttons,'o botão Anterior'));return {back:true};}
    const steps=stepNavItems(dialog).filter(item=>item.step===0).map(item=>item.element);
    click(unique(steps,'o passo Detalhes'));return {back:true,via:'step_details'};
  }

  /** Episódio de escada do dropdown (anti-toggle): o clique sintético no gatilho, o pedido CDP e o
      clique na opção fazem-se NO MÁXIMO uma vez por degrau/episódio (mesmo valor+gatilho lógico) —
      o controlador repete set_privacy a cada ~300 ms e reclicar o gatilho com o menu lento a abrir
      fechava-o em ciclo (forense 14/12: ~200 chamadas, privacy=null, Guardar nunca habilitou). */
  let privacyEpisode=null;
  function privacyEpisodeFor(value,trigger) {
    const same=privacyEpisode&&privacyEpisode.value===value&&trigger
      &&(privacyEpisode.trigger===trigger||composedContains(privacyEpisode.trigger,trigger)||composedContains(trigger,privacyEpisode.trigger));
    if (!same) privacyEpisode={value,trigger,syntheticTriggerAt:0,syntheticPolls:0,cdpTriggerAt:0,optionClickedElement:null,optionSyntheticAt:0,cdpOptionAt:0,textBeforeOptionClick:'',triggerClicks:0,optionClicks:0};
    return privacyEpisode;
  }
  function privacyExhaustedError(what,trigger,episode) {
    return new Error(`[visibilidade-esgotada] ${what} Escada esgotada neste episódio (cliques gatilho=${episode?.triggerClicks||0} opção=${episode?.optionClicks||0}). ${privacyTriggerDebug(trigger)}`);
  }
  /** Critério rival de registo (ver privacyClickEvidence): menu fechado AGORA + texto do gatilho
      mudou face ao «antes» do clique na opção, sem rótulo de privacidade novo. Regista a evidência
      para selectedPrivacy reler o valor pedido nas leituras seguintes. */
  function recordPrivacyClickEvidenceIfRegistered(value,trigger,textBefore) {
    if (!textBefore||!/(pendente|pending)/.test(textBefore)) return false;
    if (privacyMenuOptions(value,trigger).length) return false; // menu continua aberto: ainda não registou
    const after=privacyTriggerTextOf(trigger);
    if (!after||after===textBefore||privacyLabelValue(after)) return false;
    privacyClickEvidence={value,trigger,textBefore,at:Date.now()};
    return true;
  }
  /** Escolhe a privacidade sem assumir que o clique foi aplicado. Página única: se o valor atual já é
      o pedido não toca em nada; com o menu aberto escolhe a opção pelo rótulo; senão abre o dropdown
      (a chamada seguinte do controlador escolhe a opção agora visível). Escada limitada por episódio:
      sintético no gatilho (1×) → espera sem reclicar → CDP no gatilho (1×, só com menu provadamente
      ausente); na opção: sintético (1×) → CDP (1×, só com menu revalidado aberto). Devolve
      cdp_click_request para o trabalhador despachar o rato CDP na mesma chamada do controlador. */
  /** 0.11.33: janela de visibilidade aberta pelo lápis «Editar estado» na página de edição:
      um diálogo visível (fora do diálogo de carregamento e do formulário) com rádios de privacidade. */
  function visibilityOverlay(form) {
    const hosts=query('tp-yt-paper-dialog,ytcp-dialog,[role="dialog"],ytcp-video-visibility-select',document)
      .filter(host=>visible(host)&&host!==form&&!host.matches?.('ytcp-uploads-dialog')&&!composedClosest(host,'ytcp-uploads-dialog')
        &&['private','unlisted','public'].some(value=>logicalPrivacyChoices(host,value).length));
    const inner=innermostComposed(hosts).filter(host=>!form||!composedContains(host,form));
    return inner.length===1?inner[0]:null;
  }
  /** Botão que confirma a janela de visibilidade (Concluído/Done/Guardar), nunca o X de fechar. */
  function visibilityOverlayDone(overlay) {
    const labels=['Concluído','Concluido','Done','Guardar','Save','OK'];
    const found=[...query('#done-button,#save-button,#confirm-button',overlay),...buttonByText(overlay,labels)]
      .filter(element=>visible(element)&&!element.disabled&&element.getAttribute?.('aria-disabled')!=='true'
        &&!composedClosest(element,'#close-button,[id*="close-button"]'));
    return innermostComposed([...new Set(found)]);
  }
  function setPrivacy(value) {
    if (!['unlisted','private','public'].includes(value)) throw new Error('A privacidade pedida é inválida.');
    const dialog = formScope(true);
    // 0.11.33: no rascunho, o lápis «Editar estado» abre uma JANELA com rádios (não uma lista).
    // Escolhe o rádio do lote dentro dessa janela e fecha-a com Concluído/Done; nunca outro valor.
    const overlay=visibilityOverlay(dialog);
    if (overlay) {
      const choices=logicalPrivacyChoices(overlay,value);
      if (choices.length>1) throw new Error(`Não foi possível identificar a privacidade pretendida na janela de visibilidade com segurança (${choices.length} candidatos).`);
      if (choices.length===1) {
        if (!choices[0].checked) { click(choices[0].element); return {privacy:selectedPrivacy(dialog),via:'visibility_dialog',dialog_option_clicked:true}; }
        const done=visibilityOverlayDone(overlay);
        if (done.length===1) { click(done[0]); privacyEpisode=null; return {privacy:selectedPrivacy(dialog),via:'visibility_dialog',dialog_done:true}; }
        return {privacy:selectedPrivacy(dialog),dropdown_open:true,dialog_done_waiting:done.length};
      }
      return {privacy:selectedPrivacy(dialog),dropdown_open:true,dialog_option_waiting:true};
    }
    if (selectedPrivacy(dialog)===value) { privacyEpisode=null; return {privacy:value,already:true}; }
    // Wizard: um grupo lógico por valor (anfitrião+interior+clones colapsados); nunca outro valor.
    const logical = logicalPrivacyChoices(dialog,value);
    if (logical.length>1) throw new Error(`Não foi possível identificar a privacidade pretendida com segurança (${logical.length} candidatos).`);
    if (logical.length===1) {
      if (!logical[0].checked) click(logical[0].element);
      return {privacy:selectedPrivacy(dialog)};
    }
    let triggerCandidates=[]; try { triggerCandidates=privacyDropdownTrigger(dialog); } catch { triggerCandidates=[]; }
    const trigger=triggerCandidates.length===1?triggerCandidates[0]:null;
    const options = privacyMenuOptions(value,trigger);
    if (options.length) {
      const resolved=options.map(element=>privacyClickableRepresentative(element)||element);
      const target=unique(resolved,'a opção de visibilidade pretendida na lista');
      const episode=privacyEpisodeFor(value,trigger||target);
      if (episode.cdpOptionAt) {
        // CDP já clicou esta opção e a seleção continua por reler com o menu ainda aberto:
        // degrau único usado — falha já com retrato em vez de repetir cliques.
        throw privacyExhaustedError('A opção foi clicada por CDP e a seleção não foi relida.',trigger,episode);
      }
      const sameOption=episode.optionClickedElement&&(episode.optionClickedElement===target||composedContains(episode.optionClickedElement,target)||composedContains(target,episode.optionClickedElement));
      if (sameOption&&episode.optionSyntheticAt) {
        // Sintético anterior não selecionou e o menu continua aberto (revalidado agora):
        // único degrau CDP na opção, com ponto composto sobre a opção.
        const coords=cdpCoordsFor(target);
        if (!coords) throw privacyExhaustedError('O ponto CDP da opção não resolveu para a opção (fora do ecrã ou overlay).',trigger,episode);
        episode.cdpOptionAt=Date.now();
        return {privacy:selectedPrivacy(dialog),via:'dropdown_option',rung:'cdp_option_request',cdp_click_request:{kind:'option',x:coords.x,y:coords.y,value}};
      }
      episode.textBeforeOptionClick=trigger?privacyTriggerTextOf(trigger):'';
      click(target);
      episode.optionClickedElement=target; episode.optionSyntheticAt=Date.now(); episode.optionClicks++;
      const after=selectedPrivacy(dialog);
      if (after===value) { privacyEpisode=null; return {privacy:after,via:'dropdown_option'}; }
      // Sintético inerte na Polymer: se o menu continua aberto, escala já (mesma chamada) para o
      // degrau CDP único; se fechou sem reler, o critério rival pode registar a seleção.
      const stillOpen=privacyMenuOptions(value,trigger);
      if (stillOpen.length) {
        const coords=cdpCoordsFor(target);
        if (!coords) throw privacyExhaustedError('O ponto CDP da opção não resolveu para a opção (fora do ecrã ou overlay).',trigger,episode);
        episode.cdpOptionAt=Date.now();
        return {privacy:after,via:'dropdown_option',rung:'cdp_option_request',cdp_click_request:{kind:'option',x:coords.x,y:coords.y,value}};
      }
      if (trigger&&recordPrivacyClickEvidenceIfRegistered(value,trigger,episode.textBeforeOptionClick))
        return {privacy:selectedPrivacy(dialog),via:'dropdown_option',click_registered:true};
      return {privacy:after,via:'dropdown_option',dropdown_pending:true};
    }
    // Lista JÁ aberta mas sem a opção pretendida clicável (ainda a renderizar, rótulo/sombra não
    // reconhecidos): NUNCA clicar o gatilho outra vez — isso fecha a lista (toggle) e a sondagem
    // seguinte volta a abri-la, em ciclo de ~300 ms sem escolher nada (forense 14/12: ~200
    // set_privacy em 60 s, privacy=null e Guardar nunca habilitou). Fica aberta à espera; o
    // controlador repete com espaçamento e o resultado diz exatamente isto.
    if (privacyOpenMenuValues().length) return {privacy:selectedPrivacy(dialog),dropdown_open:true,menu_option_waiting:true};
    const resolvedTrigger=trigger||unique(triggerCandidates,'o controlo de visibilidade em lista');
    const selectElement=resolvedTrigger.matches?.('select')?resolvedTrigger
      :(privacyClickableRepresentative(resolvedTrigger,{forTrigger:true})?.matches?.('select')?privacyClickableRepresentative(resolvedTrigger,{forTrigger:true}):null);
    if (selectElement) {
      const option = [...(selectElement.options||[])].find(item => privacyLabelValue(item.textContent || item.value)===value || String(item.value||'').toLowerCase()===value);
      if (!option) throw new Error('A opção de visibilidade pretendida não existe na lista.');
      selectElement.selectedIndex = option.index;
      selectElement.dispatchEvent(new Event('input',{bubbles:true,composed:true}));
      selectElement.dispatchEvent(new Event('change',{bubbles:true,composed:true}));
      const selected=selectedPrivacy(dialog);
      if (selected===value) privacyEpisode=null;
      return {privacy:selected,via:'select'};
    }
    const episode=privacyEpisodeFor(value,resolvedTrigger);
    const rep=privacyClickableRepresentative(resolvedTrigger,{forTrigger:true})||resolvedTrigger;
    if (isPrivacyTriggerDisabled(resolvedTrigger)) {
      // «Pendente» a processar pode vir com o controlo desativado: falha JÁ (marcador que o
      // controlador não volta a sondar), com os atributos do gatilho — sem clique nenhum.
      throw new Error(`[visibilidade-desativada] O controlo de visibilidade está desativado (processamento pendente?). ${privacyTriggerDebug(resolvedTrigger)}`);
    }
    if (privacyTriggerExpanded(resolvedTrigger)===true) {
      // Aberto por definição (aria-expanded) mas sem opções enumeráveis: clicar fecharia.
      return {privacy:selectedPrivacy(dialog),dropdown_open:true,menu_expanded_no_options:true,rung:'awaiting_options'};
    }
    if (episode.cdpOptionAt) {
      // O degrau CDP da opção já foi pedido; o menu fechou e a seleção não se relê por
      // rótulo/checked. Critério rival antes de declarar esgotado.
      if (recordPrivacyClickEvidenceIfRegistered(value,resolvedTrigger,episode.textBeforeOptionClick)) {
        privacyEpisode=null;
        return {privacy:selectedPrivacy(dialog),via:'dropdown_option',click_registered:true,rung:'cdp_option_registered'};
      }
      throw privacyExhaustedError('A opção foi clicada por CDP, o menu fechou e a seleção não foi relida.',resolvedTrigger,episode);
    }
    if (episode.optionClickedElement&&recordPrivacyClickEvidenceIfRegistered(value,resolvedTrigger,episode.textBeforeOptionClick)) {
      privacyEpisode=null;
      return {privacy:selectedPrivacy(dialog),via:'dropdown_option',click_registered:true};
    }
    if (episode.cdpTriggerAt) {
      if (Date.now()-episode.cdpTriggerAt<2000) return {privacy:selectedPrivacy(dialog),dropdown_opening:true,rung:'cdp_trigger_waiting'};
      throw privacyExhaustedError('O clique CDP no gatilho não abriu um menu enumerável.',resolvedTrigger,episode);
    }
    if (episode.syntheticTriggerAt) {
      episode.syntheticPolls++;
      const elapsed=Date.now()-episode.syntheticTriggerAt;
      if (elapsed<1200||episode.syntheticPolls<2) return {privacy:selectedPrivacy(dialog),dropdown_opening:true,rung:'synthetic_trigger_waiting'};
      // Menu provadamente ausente (sem opções, sem menu aberto, aria-expanded não é true):
      // único degrau CDP no representante mais interior, ponto revalidado no composto.
      const coords=cdpCoordsFor(rep);
      if (!coords) throw privacyExhaustedError('O ponto CDP do gatilho não resolveu para o gatilho (fora do ecrã ou overlay).',resolvedTrigger,episode);
      episode.cdpTriggerAt=Date.now();
      return {privacy:selectedPrivacy(dialog),dropdown_opening:true,rung:'cdp_trigger_request',cdp_click_request:{kind:'trigger',x:coords.x,y:coords.y,value}};
    }
    click(rep);
    episode.syntheticTriggerAt=Date.now(); episode.syntheticPolls=0; episode.triggerClicks++;
    return {privacy:selectedPrivacy(dialog),dropdown_opening:true,rung:'synthetic_trigger'};
  }

  /** Distingue a etapa Visibilidade antes de tocar nos controlos finais. */
  function hasVisibility(scope) {
    const form = scope||formScope();
    if(!form)return false;
    // Página única: o dropdown de visibilidade visível conta como Visibilidade presente.
    try{if(privacyDropdownTrigger(form).length===1)return true;}catch{}
    const named=query('[name="UNLISTED"],[value="UNLISTED"],[name="unlisted"],[value="unlisted"]',form);
    const unlistedVisible=()=>named.some(visible)
      ||privacyChoices(form,'unlisted').some(element=>visible(element)||representatives(element).some(visible))
      ||logicalPrivacyChoices(form,'unlisted').length>0;
    // 14/12: no wizard o passo Visibilidade pode estar marcado só pelo rótulo ativo da navegação
    // (ytcp-step-label[active]) e os rádios ficam abaixo da fold da área rolável do diálogo —
    // VISÍVEL (não só no ecrã) basta nesse passo; o clique em setPrivacy desloca-a para o ecrã.
    const onVisibilityStep=/visibilidade|visibility/i.test(currentStepText(form))
      ||stepNavItems(form).some(item=>item.step===3&&item.active);
    if(onVisibilityStep)return unlistedVisible();
    if(named.some(onScreen))return true;
    return false;
  }

  /** Ação de um candidato final: guardar ou publicar (rótulos distintos nunca se misturam). */
  function saveLabelKey(element) {
    const values=[element.getAttribute?.('aria-label'),element.innerText,element.textContent].map(normalise).filter(Boolean);
    for (const value of values) {
      if (/guardar alteracoes|save changes/.test(value)) return 'save';
      if (/(^|[^a-z0-9])(guardar|save)([^a-z0-9]|$)/.test(value)) return 'save';
      if (/(^|[^a-z0-9])(publicar|publish)([^a-z0-9]|$)/.test(value)) return 'publish';
    }
    return null;
  }
  /** Id efetivo de um candidato final: o do próprio elemento ou, para o botão interior, o do
      anfitrião #done-button na árvore composta (o interior herda o id do rodapé). */
  function saveEffectiveId(element) {
    return String(composedClosest(element,'#done-button')?.id||element.id||'');
  }
  /** Mesmo botão final lógico: contenção na árvore composta (anfitrião+interior) ou mesmo id
      efetivo com ação compatível (clones do #done-button em qualquer árvore). A etiqueta sozinha
      NÃO funde árvores distintas — dois «Guardar» no ecrã em controlos separados recusam; quem
      ignora duplicados fora do ecrã é a regra do ecrã em logicalSaveCandidate, não a fusão. */
  function sameLogicalSave(a,b) {
    if (a===b || composedContains(a,b) || composedContains(b,a)) return true;
    const keyA=saveLabelKey(a),keyB=saveLabelKey(b);
    if (keyA&&keyB&&keyA!==keyB) return false;
    const idA=saveEffectiveId(a),idB=saveEffectiveId(b);
    return !!idA&&idA===idB;
  }
  /** Retrato dos candidatos a Guardar/Publicar para diagnóstico (na recusa e no debug do snapshot):
      tag/id efetivo/texto/aria/estado/retângulo/no ecrã/representantes, grupo lógico de cada um e
      razão par-a-par do agrupamento (contido/mesmo id efetivo/conflito de ação/distinto). */
  function saveCandidatesDebug(dialog) {
    if (!dialog) return 'sem-formulario';
    try {
      const candidates=saveButtons(dialog);
      const pool=[...new Set(candidates.flatMap(element=>[element,...representatives(element),...controlParts(element)]))].filter(element=>!saveCloseControl(element));
      if (!pool.length) return 'nenhum';
      const groups=[],grouped=new Set(),groupOf=new Map();
      for (const element of pool) {
        if (grouped.has(element)) continue;
        const group=[element];grouped.add(element);
        const queue=[element];
        while (queue.length) {
          const member=queue.shift();
          for (const other of pool) if (!grouped.has(other)&&sameLogicalSave(member,other)) { group.push(other);grouped.add(other);queue.push(other); }
        }
        group.forEach(member=>groupOf.set(member,groups.length));
        groups.push(group);
      }
      const short=element=>`${String(element.tagName||'?').toLowerCase()}#${element.id||saveEffectiveId(element)||'-'}`;
      const pairReason=(a,b)=>{
        if (a===b) return 'same';
        if (composedContains(a,b)||composedContains(b,a)) return 'contained';
        const keyA=saveLabelKey(a),keyB=saveLabelKey(b);
        if (keyA&&keyB&&keyA!==keyB) return 'key-conflict';
        if (saveEffectiveId(a)&&saveEffectiveId(a)===saveEffectiveId(b)) return 'same-effective-id';
        return 'distinct';
      };
      const describe=element=>{
        try {
          const rect=element.getBoundingClientRect?.();
          const text=String(element.getAttribute?.('aria-label')||element.innerText||element.textContent||'').replace(/\s+/g,' ').trim().slice(0,40);
          const reps=[...new Set([...representatives(element),...controlParts(element)])].slice(0,3).map(short).join(',');
          return `${short(element)} effId=${saveEffectiveId(element)||'-'} grp=${groupOf.get(element)} text=${JSON.stringify(text)} aria=${JSON.stringify(String(element.getAttribute?.('aria-label')||'').slice(0,40))} disabled=${!!element.disabled||!!element.hasAttribute?.('disabled')} ariaDisabled=${element.getAttribute?.('aria-disabled')} visible=${visible(element)?1:0} onScreen=${onScreen(element)?1:0} rect=${Math.round(rect?.width||0)}x${Math.round(rect?.height||0)}@${Math.round(rect?.left||0)},${Math.round(rect?.top||0)} reps=[${reps}]`;
        } catch { return '?'; }
      };
      const shown=pool.slice(0,6),pairs=[];
      for (let i=0;i<shown.length;i++) for (let j=i+1;j<shown.length;j++) pairs.push(`${short(shown[i])}~${short(shown[j])}:${pairReason(shown[i],shown[j])}`);
      return `${shown.map(describe).join(' | ')}${pairs.length?` pairs=[${pairs.join('; ')}]`:''}`;
    } catch (error) { return `dump-falhou:${String(error?.message||error).slice(0,80)}`; }
  }
  /** Recusa do botão final com dump dos candidatos logo à frente (a ponte corta a mensagem). */
  function saveAmbiguityError(dialog,count) {
    return new Error(`Não foi possível identificar o botão final de Guardar/Publicar com segurança (${count} candidatos). Candidatos: ${saveCandidatesDebug(dialog).slice(0,640)}`);
  }
  /** Único botão final lógico: grupos por contenção/id efetivo sobre os representantes expandidos;
      havendo exatamente um grupo com representante UTILIZÁVEL NO ECRÃ é esse — duplicados só fora
      do ecrã nunca contam (o anfitrião #done-button de etiqueta ilegível na sombra fechada já não
      recusa por causa de um clone «Guardar» fora do ecrã noutra árvore). Sem grupo no ecrã, um
      único grupo utilizável visível vale (o clique rola-o para o ecrã). Mais do que um grupo
      utilizável no ecrã (ou sem nenhum no ecrã) recusa sem clique, com dump à frente. */
  function logicalSaveCandidate(dialog) {
    const candidates=saveButtons(dialog);
    const usable=part=>visible(part)&&!part.disabled&&!part.hasAttribute?.('disabled')&&part.getAttribute?.('aria-disabled')!=='true';
    // O X «Guardar e fechar» fica fora (saveButtons e, depois da expansão, saveCloseControl).
    const pool=[...new Set(candidates.flatMap(element=>[element,...representatives(element),...controlParts(element)]))].filter(element=>visible(element)&&!saveCloseControl(element));
    if (!pool.length) throw new Error('Não foi possível identificar o botão final de Guardar/Publicar com segurança (0 candidatos). Candidatos: nenhum');
    const groups=[],grouped=new Set();
    for (const element of pool) {
      if (grouped.has(element)) continue;
      const group=[element];grouped.add(element);
      const queue=[element];
      while (queue.length) {
        const member=queue.shift();
        for (const other of pool) {
          if (!grouped.has(other) && sameLogicalSave(member,other)) { group.push(other);grouped.add(other);queue.push(other); }
        }
      }
      groups.push(group);
    }
    const usableOf=group=>group.filter(usable);
    const usableGroups=groups.filter(group=>usableOf(group).length);
    if (!usableGroups.length) throw new Error(`Não foi possível identificar o botão final de Guardar/Publicar com segurança (0 candidatos utilizáveis). Candidatos: ${saveCandidatesDebug(dialog).slice(0,640)}`);
    const onScreenGroups=usableGroups.filter(group=>usableOf(group).some(onScreen));
    if (onScreenGroups.length>1) throw saveAmbiguityError(dialog,onScreenGroups.length);
    const group=onScreenGroups.length===1?onScreenGroups[0]:(usableGroups.length===1?usableGroups[0]:null);
    if (!group) throw saveAmbiguityError(dialog,usableGroups.length);
    const usableMembers=usableOf(group);
    const collapsed=innermostComposed(usableMembers);
    const ordered=collapsed.length?collapsed:usableMembers;
    // No ecrã primeiro; entre utilizáveis no ecrã, o do #done-button (rodapé) vence textos Guardar
    // noutros contentores. Nunca um representante desativado: usableOf já os excluiu.
    const isDone=element=>saveEffectiveId(element)==='done-button';
    return [...ordered].sort((a,b)=>{
      const screen=(onScreen(b)?1:0)-(onScreen(a)?1:0);
      if (screen) return screen;
      return (isDone(b)?1:0)-(isDone(a)?1:0);
    })[0];
  }

  /** Guardar/Publicar exige uma autorização da tarefa e todas as opções ainda coerentes. */
  function save(job) {
    const dialog = formScope(true);
    if (!job.allow_publish || selectedPrivacy(dialog)!==job.privacy) throw new Error('Guardar/Publicar não está autorizado ou a privacidade mudou.');
    const state=snapshot();
    if(!state.video_id||state.ambiguous_video||job.video_id&&job.video_id!==state.video_id)throw new Error('O vídeo mudou antes de Guardar.');
    const done = logicalSaveCandidate(dialog);
    saveIntent={video_id:state.video_id,title:job.title,privacy:job.privacy};stashSaveState();
    saveDisabledStreak={video_id:null,count:0}; // novo clique: as leituras «desativado» contam de novo
    click(done);
    return {clicked:true};
  }

  /** Leituras SEGUIDAS com Guardar desativado/ausente e sem aviso de erro, por vídeo (sinal pós-clique). */
  let saveDisabledStreak={video_id:null,count:0};
  /** Aviso de erro do Studio visível (toast/alerta): anula o sinal pós-clique de Guardar desativado. */
  function saveErrorShown(){
    try{
      return query('tp-yt-paper-toast,paper-toast,ytp-toast,yt-toast,ytcp-toast,[role="alert"]').filter(visible).some(element=>
        /(erro|error|nao foi possivel guardar|could ?n.?t save|failed to save|falha ao guardar|tenta novamente|try again)/.test(normalise(element.innerText||element.textContent)));
    }catch{return false;}
  }
  /** Sinal pós-clique na página de edição: texto «guardado/alterações guardadas» visível, ou Guardar
      desativado/ausente em DUAS leituras seguidas, sempre sem aviso de erro. Uma só leitura logo
      depois do clique (o Studio desativa o botão enquanto envia) nunca chega; os valores relidos
      iguais, sozinhos, também nunca. Cada chamada conta UMA leitura. */
  function postClickSaveSignal(job,state){
    const errorShown=saveErrorShown();
    const pageText=normalise((document.body?.innerText||'').slice(0,3000));
    const savedText=/(alteracoes (foram )?guardadas|changes saved|video guardado|video saved|video publicado|video published)/.test(pageText);
    const off=!state.save_present||!state.save_enabled;
    if(off&&!errorShown)saveDisabledStreak=saveDisabledStreak.video_id===job.video_id?{video_id:job.video_id,count:saveDisabledStreak.count+1}:{video_id:job.video_id,count:1};
    else saveDisabledStreak={video_id:null,count:0};
    return !errorShown&&(savedText||saveDisabledStreak.count>=2);
  }

  /** Confirma a resposta do Studio a Guardar, incluindo a privacidade, antes de fechar o aviso.
      Com allowReread (só a página única já completa, pedida pelo controlador depois de reler tudo):
      a mesma página de edição do ID, com título/descrição/audiência/privacidade/playlist relidos
      iguais ao lote, conta como já guardada — mesmo sem clique nem saveIntent sobrevivente. */
  function confirmSaved(job,options={}){
    const intentOk=!!saveIntent&&saveIntent.video_id===job.video_id&&saveIntent.privacy===job.privacy&&channel().channel_id===job.channel_id;
    // Houve clique em Guardar (intenção viva, ou o controlador diz after_click depois de perder a
    // intenção numa reinjeção): a releitura de valores iguais já não chega sozinha — exige-se o
    // sinal pós-clique (postClickSaveSignal), lido UMA vez por chamada.
    const afterClick=intentOk||options.afterClick===true;
    let editState=null;
    try{const editNow=editForm();if(editNow&&editNow.id===job?.video_id)editState=snapshot();}catch{}
    const clickSignal=afterClick&&editState?postClickSaveSignal(job,editState):false;
    // Prova por releitura completa da página de edição (título/descrição/audiência/privacidade/playlist).
    // Usada sem saveIntent (página intocada já guardada) e, com allowReread, também depois de um clique
    // GUARDAR nesta sessão — o controlador só a pede nesses dois casos, e a memória do worker sobrevive
    // à reinjeção deste adaptador quando a navegação para Conteúdo perder o saveIntent.
    const rereadCheck=()=>{
      const edit=editForm();
      if(!edit||edit.id!==job?.video_id||channel().channel_id!==job?.channel_id)return null;
      if(afterClick&&!clickSignal)return null;
      const state=editState||snapshot();
      const eq=(a,b)=>String(a??'').replace(/ /g,' ').replace(/\s+/g,' ').trim()===String(b??'').replace(/ /g,' ').replace(/\s+/g,' ').trim();
      const playlistOk=!job.playlist||normalise(state.playlist_selection_text||'').includes(normalise(job.playlist));
      if(eq(state.title,job.title)&&eq(state.description,job.description)&&state.audience_not_for_kids&&state.privacy===job.privacy&&playlistOk){
        rereadProof={video_id:job.video_id,privacy:job.privacy};stashSaveState();
        return {confirmed:true,video_id:job.video_id,privacy:job.privacy,evidence:'edit_page_reread',already_saved:true,save_intent_ok:intentOk,notice_found:false,row_found:false};
      }
      return null;
    };
    if(!intentOk&&options.allowReread!==true)return {confirmed:false,save_intent_ok:false,notice_found:false,row_found:false};
    if(!intentOk){
      return rereadCheck()||{confirmed:false,save_intent_ok:false,notice_found:false,row_found:false};
    }
    const notice=savedNotice(job);
    if(notice){
      const ids=[...new Set(query('a[href]',notice).map(link=>videoId(link.href)).filter(Boolean))];
      if(ids.length>1||ids.length===1&&ids[0]!==job.video_id)throw new Error('O aviso final pertence a outro vídeo.');
      const text=normalise(notice.innerText||notice.textContent);
      const privacy=/(?:estara|guardado como|will be|saved as)\s+(?:como\s+)?(?:nao listado|unlisted)/.test(text)?'unlisted'
        :/(?:estara|guardado como|will be|saved as)\s+(?:privado|private)/.test(text)?'private'
        :/(?:estara|will be)\s+(?:publico|public)|video (?:publicado|published)/.test(text)?'public':null;
      if(privacy===job.privacy)return {confirmed:true,video_id:job.video_id,privacy,evidence:'studio_save_notice',save_intent_ok:true,notice_found:true,row_found:false};
    }
    // Página de edição depois de Guardar: o mesmo ID no URL com título/descrição/privacidade
    // relidos iguais E um sinal pós-clique (texto de guardado visível ou botão final desaparecido).
    if(editState){
      const state=editState;
      const eq=(a,b)=>String(a??'').replace(/ /g,' ').replace(/\s+/g,' ').trim()===String(b??'').replace(/ /g,' ').replace(/\s+/g,' ').trim();
      // Pós-clique: texto de guardado, ou Guardar desativado em duas leituras seguidas sem erro.
      if(eq(state.title,job.title)&&eq(state.description,job.description)&&state.privacy===job.privacy&&clickSignal)
        return {confirmed:true,video_id:job.video_id,privacy:job.privacy,evidence:'edit_page_reread',save_intent_ok:true,notice_found:!!notice,row_found:false};
    }
    if(options.allowReread===true){const reread=rereadCheck();if(reread)return {...reread,notice_found:!!notice};}
    const {row}=rowFor(job.video_id);
    return {confirmed:!!row&&!uploadDialog()&&rowPrivacy(row)===job.privacy,video_id:job.video_id,privacy:row?rowPrivacy(row):null,evidence:'video_row',save_intent_ok:true,notice_found:!!notice,row_found:!!row,row_privacy:row?rowPrivacy(row):null};
  }

  /** Fecha só o aviso já confirmado; não fecha o separador nem cancela a transferência. */
  function closeNotice(job,options={}){
    const proof=confirmSaved(job,options);
    const rereadOk=!!rereadProof&&rereadProof.video_id===job.video_id&&rereadProof.privacy===job.privacy;
    if(!proof.confirmed&&!rereadOk)throw new Error('Falta confirmar que o Studio guardou as opções.');
    const notice=savedNotice(job);
    if(!notice)return {closed:false,already_saved:!!(proof.already_saved||rereadOk)};
    click(unique(buttonByText(notice,['Fechar','Close']),'Fechar no aviso do vídeo'));
    return {closed:true};
  }

  /** Usa a navegação interna Conteúdo quando o Studio regressa ao painel; nunca recarrega o separador. */
  function showContent(job){
    const proofOk=(saveIntent&&saveIntent.video_id===job.video_id)||(rereadProof&&rereadProof.video_id===job.video_id);
    if(!proofOk||channel().channel_id!==job.channel_id)return {opened:false};
    const links=query('ytcp-navigation-drawer a[href],[data-vs-channel-navigation] a[href]').filter(visible).filter(link=>{
      const url=new URL(link.href,location.href);
      return url.origin===location.origin&&url.pathname.startsWith('/channel/'+job.channel_id+'/videos');
    });
    if(links.length!==1){
      // Sem exatamente uma ligação da gaveta (ex.: página de edição), navega para o URL do
      // próprio canal já verificado acima — nunca para outro canal.
      location.href=`/channel/${job.channel_id}/videos`;
      return {opened:true,via:'constructed_url'};
    }
    // Única ligação permitida: a navegação interna Conteúdo do próprio canal, já depois de Guardar.
    click(links[0],{allowLink:true});return {opened:true};
  }

  /** 0.11.12: abre «Editar rascunho» só na linha do ID pedido em Conteúdo (rascunho já entregue); nunca escolhe ficheiros. */
  function openDraft(id){
    if(!/^[A-Za-z0-9_-]{11}$/.test(String(id||'')))throw new Error('ID de vídeo inválido.');
    // Já na página de edição: mesmo ID conta como aberto; outro ID nunca é tocado.
    const edit=editForm();
    if(edit)return edit.id===id?{opened:true,already:true}:{opened:false,other_edit:true,edit_video_id:edit.id};
    if(uploadDialog())return {opened:false,dialog:true};
    const {row,ambiguous}=rowFor(id);
    if(!row)return {opened:false,missing:true,ambiguous};
    const buttons=buttonByText(row,['Editar rascunho','Edit draft']);
    if(buttons.length!==1)return {opened:false,no_button:true};
    // O botão pode estar dentro da ligação da linha; é a ação do próprio rascunho (abre o diálogo, não muda de vídeo).
    click(buttons[0],{allowLink:true});return {opened:true};
  }

  /** Identifica a página de resultados por IDs, permitindo aguardar uma mudança real após Seguinte. */
  function presencePageKey(){
    return query('ytcp-video-row,[data-vs-video-row]').filter(visible)
      .map(row=>[...new Set(query('a[href]',row).map(link=>videoId(link.href)).filter(Boolean))].sort().join(',')).join('|');
  }

  /** Consulta só a inspeção armada; não lê títulos para adivinhar qual vídeo foi enviado. */
  function presenceSnapshot(token,ids){
    if(inspectionStatus().token!==token||!inspectionStatus().safe)throw new Error('A inspeção deixou de estar autorizada.');
    if(!Array.isArray(ids)||ids.length>200||ids.some(id=>!VIDEO_ID.test(id)))throw new Error('Lista de IDs inválida.');
    const videos=[...new Set(ids)].map(id=>({...snapshot({video_id:id}),requested_video_id:id}));
    const key=presencePageKey();
    return {...channel(),ready:snapshot().content_ready&&!!key,page_key:key,videos};
  }

  const VIDEO_ID=/^[A-Za-z0-9_-]{11}$/;
  /** Pagina apenas a tabela da inspeção; o formulário de envio e as páginas pessoais nunca recebem este clique. */
  function nextPresencePage(token,key){
    if(inspectionStatus().token!==token||!inspectionStatus().safe||presencePageKey()!==key)
      throw new Error('O contexto da inspeção mudou antes da paginação.');
    const footers=query('ytcp-table-footer,[data-vs-table-footer]').filter(visible);
    if(footers.length!==1)return {advanced:false};
    const buttons=query('#navigate-after,#next-page,button,[role="button"],ytcp-icon-button',footers[0]).filter(visible)
      .filter(node=>['navigate-after','next-page'].includes(node.id)||/^(pagina seguinte|proxima pagina|next page)$/.test(normalise(node.getAttribute('aria-label')||node.getAttribute('title'))));
    const possible=[...new Set(buttons.map(node=>composedClosest(node,'ytcp-icon-button,button')||node))];
    const targets=possible.filter(node=>!possible.some(other=>other!==node&&composedContains(other,node)));
    if(targets.length!==1)return {advanced:false};
    const node=targets[0];
    if(node.disabled||node.hasAttribute('disabled')||node.getAttribute('aria-disabled')==='true')return {advanced:false};
    click(node);return {advanced:true};
  }

  const api = {snapshot,prepareEntry,openUpload,fillDetails,prepareEditField,commitEditField,setText,editFieldsDebug,choosePlaylist,closePlaylist,closeEmptyDialog,chooseFile,selectionProbe,nextStep,previousStep,setPrivacy,hasVisibility,save,confirmSaved,closeNotice,showContent,openDraft,searchContent,contentSearchInputs,guardForeignFrames,query,armInspection,inspectionStatus,presenceSnapshot,nextPresencePage};
  api.contentVersion = CONTENT_VERSION;
  globalThis.VideoStudioContent = api;
  if (globalThis.chrome?.runtime?.onMessage) {
    chrome.runtime.onMessage.addListener(globalThis.VideoStudioContentListener = (message,sender,reply) => {
      if (sender.id!==chrome.runtime.id || message?.target!=='studio-content') return;
      try {
        const actions = {snapshot:()=>snapshot({video_id:message.video_id,debug_next:message.debug_next===true}),prepare_entry:()=>prepareEntry(),open_upload:()=>openUpload(),fill_details:()=>fillDetails(message.job),prepare_edit_field:()=>prepareEditField(message.field),commit_edit_field:()=>commitEditField(message.field),
          choose_playlist:()=>choosePlaylist(message.job),close_playlist:()=>closePlaylist(),close_empty_dialog:()=>closeEmptyDialog(),
          choose_file:()=>chooseFile(),selection_probe:()=>selectionProbe(message.job),guard_foreign_frames:()=>guardForeignFrames(message.on===true),
          arm_inspection:()=>armInspection(message.token),inspection_status:()=>inspectionStatus(),
          presence_snapshot:()=>presenceSnapshot(message.token,message.video_ids),next_presence_page:()=>nextPresencePage(message.token,message.page_key),
          next_step:()=>nextStep(),previous_step:()=>previousStep(),has_visibility:()=>({visible:hasVisibility()}),set_privacy:()=>setPrivacy(message.privacy),save:()=>save(message.job),
          confirm_saved:()=>confirmSaved(message.job,{allowReread:message.allow_reread===true,afterClick:message.after_click===true}),close_notice:()=>closeNotice(message.job,{allowReread:message.allow_reread===true,afterClick:message.after_click===true}),show_content:()=>showContent(message.job),open_draft:()=>openDraft(message.video_id),search_content:()=>searchContent({marker:message.marker,term:message.term,query:message.query})};
        if (!actions[message.action]) throw new Error('Ação de interface não permitida.');
        reply({ok:true,result:actions[message.action]()});
      } catch (error) { reply({ok:false,error:String(error.message).slice(0,800)}); }
    });
    // A abertura do Studio pode despertar a ligação, mas nunca inicia um upload.
    chrome.runtime.sendMessage({type:'studio_ready'}).catch(()=>{});
  }
})();
