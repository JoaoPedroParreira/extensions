// Shared DOM rules. Never infer messages from generic typography classes.
(function(root){
 const excluded='nav,aside,[role="navigation"],#history,[data-testid="sidebar"],#ai-exporter-status';
 function messageCandidates(doc,hostname){
  const scope=doc.querySelector('main')||doc.querySelector('[role="main"]');
  if(!scope)return [];
  const selectors=hostname.includes('claude.ai')?'.font-user-message,.font-claude-message':hostname.includes('gemini.google.com')?'.query-text,.model-response-text':'[data-message-author-role="user"],[data-message-author-role="assistant"]';
  const candidates=[...scope.querySelectorAll(selectors)].filter(el=>!el.closest(excluded));
  return candidates.filter(el=>!candidates.some(other=>other!==el&&other.contains(el))).map(el=>({el,role:el.getAttribute('data-message-author-role')==='user'||el.matches('.font-user-message,.query-text')?'User':'AI'}));
 }
 function conversationLinks(doc,origin){
  const result=new Map();
  for(const a of doc.querySelectorAll('a[href]')){
   try{const url=new URL(a.getAttribute('href'),origin);if(url.origin!==origin||!/^\/(?:c|chat|app)\/[^/]+\/?$/.test(url.pathname))continue;
    if(a.closest('main,[role="main"]'))continue;
    url.search='';url.hash='';result.set(url.href,{url:url.href,title:(a.innerText||a.textContent||'Conversa sem título').replace(/\s+/g,' ').trim()});
   }catch{}
  }
  return [...result.values()];
 }
 function scrollContainers(doc,win){
  const result=new Set();
  const seeds=[...doc.querySelectorAll('nav,aside,[role="navigation"],#history,[data-testid="sidebar"]')];
  seeds.push(...[...doc.querySelectorAll('a[href]')].filter(a=>{try{return /^\/(?:c|chat|app)\//.test(new URL(a.href).pathname)&&!a.closest('main,[role="main"]');}catch{return false;}}));
  for(const seed of seeds){for(let el=seed;el&&el!==doc.body;el=el.parentElement){const style=win.getComputedStyle(el);if(el.scrollHeight>el.clientHeight+2&&/(auto|scroll|overlay)/.test(style.overflowY))result.add(el);}}
  return [...result];
 }
 async function scanHistory({doc,win,wait,onProgress,maxRounds=400,quietRounds=8}){
  const seen=new Map();const positions=new Map();let quiet=0,previous='',limited=true;
  function collect(){for(const chat of conversationLinks(doc,win.location.origin))seen.set(chat.url,chat);}
  try{
   collect();
   for(let round=0;round<maxRounds;round++){
    const containers=scrollContainers(doc,win);
    for(const el of containers){if(!positions.has(el)){positions.set(el,el.scrollTop);el.scrollTop=0;}}
    collect();
    for(const el of containers){el.scrollTop=Math.min(el.scrollHeight,el.scrollTop+Math.max(250,el.clientHeight*.85));el.dispatchEvent(new win.Event('scroll',{bubbles:true}));}
    await wait(750);collect();
    const atBottom=containers.every(el=>el.scrollTop+el.clientHeight>=el.scrollHeight-3);
    const signature=seen.size+'|'+containers.map(el=>`${el.scrollHeight}:${Math.round(el.scrollTop)}`).join('|');
    quiet=atBottom&&signature===previous?quiet+1:0;previous=signature;
    await onProgress?.(seen.size);
    if(quiet>=quietRounds){limited=false;break;}
   }
   return {chats:[...seen.values()],limited};
  }finally{for(const [el,top] of positions)el.scrollTop=top;}
 }
 root.AIExporterDOM={messageCandidates,conversationLinks,scrollContainers,scanHistory};
})(typeof globalThis==='undefined'?window:globalThis);
