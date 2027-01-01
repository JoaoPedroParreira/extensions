// Guard against double-injection
if (!window.AIExporterAction) {
    window.AIExporterAction = true;

    function showStatus(msg) {
        let el = document.getElementById('ai-exporter-status');
        if (!el) {
            el = document.createElement('div');
            el.id = 'ai-exporter-status';
            Object.assign(el.style, {
                position: 'fixed', top: '10px', right: '10px',
                background: 'rgba(0,0,0,0.8)', color: 'white',
                padding: '15px', borderRadius: '5px', zIndex: '2147483647',
                fontFamily: 'sans-serif', fontSize: '14px', fontWeight: 'bold'
            });
            document.body.appendChild(el);
        }
        el.textContent = msg;
        if (msg.includes('Sent') || msg.includes('Saved')) setTimeout(() => el.remove(), 4000);
    }

    // --- STRICT HTML to MARKDOWN ---
    function convertToMarkdown(node) {
        if (!node) return '';

        if (node.nodeType === 3) return node.textContent;

        if (node.nodeType === 1) {
            const tag = node.tagName.toLowerCase();
            if (['style', 'script', 'button', 'noscript', 'svg'].includes(tag)) return '';
            if (node.classList.contains('sr-only')) return '';

            let content = '';

            // PRE/CODE Handling
            if (tag === 'pre') {
                const code = node.querySelector('code');
                const text = code ? code.textContent : node.textContent;
                const lang = code ? (code.className.match(/language-(\w+)/) || [])[1] || '' : '';
                return `\n\n\`\`\`${lang}\n${text}\n\`\`\`\n\n`;
            }
            if (tag === 'code') return `\`${node.textContent}\``;

            // Tables
            if (tag === 'table') {
                let tableMd = '\n\n'; let first = true;
                node.querySelectorAll('tr').forEach(tr => {
                    let rowText = [];
                    tr.querySelectorAll('th, td').forEach(td => rowText.push(td.textContent.trim()));
                    tableMd += '| ' + rowText.map(t => t.replace(/\|/g, '\\|').replace(/\n/g, ' ')).join(' | ') + ' |\n'; if (first) { tableMd += '| ' + rowText.map(() => '---').join(' | ') + ' |\n'; first = false; }
                });
                return tableMd + '\n';
            }

            // Recurse
            node.childNodes.forEach(child => {
                content += convertToMarkdown(child);
            });

            // FORMATTING
            switch (tag) {
                case 'h1': return `\n\n# ${content.trim()}\n\n`;
                case 'h2': return `\n\n## ${content.trim()}\n\n`;
                case 'h3': return `\n\n### ${content.trim()}\n\n`;
                case 'h4': return `\n\n#### ${content.trim()}\n\n`;
                case 'p': return `\n\n${content.trim()}\n\n`;
                case 'br': return `\n`;
                case 'hr': return `\n---\n`;
                case 'ul':
                case 'ol': return `\n\n${content.trim()}\n\n`;
                case 'li': return `\n- ${content.trim()}`;

                case 'div':
                case 'section':
                case 'article': return `\n${content.trim()}\n`;

                case 'strong':
                case 'b': return ` **${content.trim()}** `;
                case 'em':
                case 'i': return ` *${content.trim()}* `;

                case 'a': return ` [${content.trim()}](${node.href}) `;
                case 'blockquote': return `\n> ${content.trim()}\n`;

                case 'img':
                    const src = node.currentSrc || node.src || node.getAttribute('data-src');
                    const alt = node.getAttribute('alt') || 'image';
                    if (!src) return '';
                    return `\n\n![${alt}](${src})\n\n`;

                default: return content;
            }
        }
        return '';
    }


    async function cleanMessage(source, includeImages, imageCounts) {
        const clone=source.cloneNode(true);
        const sourceImages = source.querySelectorAll('img');
        const originals = new Map([...clone.querySelectorAll('img')].map((image, index) => [image, sourceImages[index]]));
        clone.querySelectorAll('script,style,button,iframe,object,embed,svg,input,textarea,select,.sr-only,[aria-hidden="true"]').forEach(el=>el.remove());
        const imageUrls = new Map();
        const maxImageBytes = 15 * 1024 * 1024;
        for(const image of clone.querySelectorAll('img')) {
            const original=originals.get(image);
            const url=original?.currentSrc || original?.src || image.src;
            image.removeAttribute('srcset'); image.removeAttribute('loading');
            image.src=url;
            if(includeImages) {
                let tooLarge = false;
                try {
                    let data;
                    try {
                        if(original?.complete && original.naturalWidth) {
                            const canvas=document.createElement('canvas');
                            const ratio=Math.min(1,1800/original.naturalWidth,1800/original.naturalHeight);
                            canvas.width=Math.max(1,Math.round(original.naturalWidth*ratio));canvas.height=Math.max(1,Math.round(original.naturalHeight*ratio));
                            canvas.getContext('2d').drawImage(original,0,0,canvas.width,canvas.height);data=canvas.toDataURL('image/png');
                        }
                    } catch {}
                    if(!data && url.startsWith('data:image/')) data=url;
                    if(!data && url.startsWith('blob:')) {
                        const blob=await (await fetch(url)).blob();
                        tooLarge = blob.size > maxImageBytes;
                        if (tooLarge) throw Error('Imagem demasiado grande.');
                        data=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result);reader.onerror=reject;reader.readAsDataURL(blob);});
                    }
                    if(!data) {
                        const response=await chrome.runtime.sendMessage({action:'fetch_image',url});
                        tooLarge = response?.tooLarge;
                        data = response?.data;
                        if (!data) throw Error(response?.error || 'Imagem indisponível.');
                    }
                    tooLarge = data.length > maxImageBytes * 4 / 3 + 256;
                    if (tooLarge) throw Error('Imagem demasiado grande.');
                    image.src=data;
                    imageUrls.set(image, url);
                    imageCounts.captured++;
                } catch {
                    imageCounts[tooLarge ? 'oversized' : 'unavailable']++;
                    const note=document.createElement('p');
                    note.textContent=(tooLarge ? '[Imagem omitida pelo tamanho: ' : '[Imagem indisponível: ')+(image.alt || 'imagem')+']';
                    image.replaceWith(note);
                }
            }
        }
        for(const el of clone.querySelectorAll('*')) {
            for(const attr of [...el.attributes]) if(!['href','src','alt','colspan','rowspan'].includes(attr.name))el.removeAttribute(attr.name);
            if(el.tagName==='A') {try {const url=new URL(el.getAttribute('href'),location.href);if(!['https:','http:'].includes(url.protocol))el.removeAttribute('href');else el.href=url.href;}catch{el.removeAttribute('href');}}
        }
        const html = includeImages ? clone.innerHTML : undefined;
        for (const [image, url] of imageUrls) image.src = url;
        return {clone, html};
    }

    async function autoScroll() {
        return new Promise(async (resolve) => {
            const isHidden = document.hidden;
            showStatus(isHidden ? '⏳ Background Mode (Waking Up)...' : '⏳ Finding Chat...');

            let container = null;
            const messageEl = document.querySelector('[data-message-author-role]') ||
                document.querySelector('.font-user-message') ||
                document.querySelector('.query-text');

            if (messageEl) {
                let parent = messageEl.parentElement;
                while (parent) {
                    const style = window.getComputedStyle(parent);
                    if ((style.overflowY === 'auto' || style.overflowY === 'scroll') && parent.scrollHeight > parent.clientHeight) {
                        container = parent;
                        break;
                    }
                    parent = parent.parentElement;
                }
            }
            if (!container) {
                const queries = ['main .overflow-y-auto', 'div[class*="react-scroll-to-bottom"]', 'main'];
                for (let q of queries) {
                    let el = document.querySelector(q);
                    if (el && el.scrollHeight > el.clientHeight) { container = el; break; }
                }
            }
            if (!container) container = window;

            const element = container === window ? document.documentElement : container;
            const originalScroll = container === window ? window.scrollY : container.scrollTop;
            showStatus('⬆️ Syncing History...');

            // Optimized for Polyfill: We can go faster now that rAF is patched
            const waitTime = isHidden ? 2500 : 1500;
            const wiggleTime = isHidden ? 800 : 500;

            let previousHeight = element.scrollHeight;
            let noGrowthCount = 0;

            for (let i = 0; i < 80; i++) {
                if(cancelled) {if(container===window)window.scrollTo(0,originalScroll);else container.scrollTop=originalScroll;resolve();return;}
                if (container === window) window.scrollTo(0, 0);
                else {
                    container.scrollTop = 0;
                    // Force Event for Background Tabs
                    container.dispatchEvent(new Event('scroll'));
                }

                await new Promise(r => setTimeout(r, waitTime));

                if (container === window) window.scrollTo(0, 50);
                else {
                    container.scrollTop = 50;
                    container.dispatchEvent(new Event('scroll'));
                }
                await new Promise(r => setTimeout(r, wiggleTime));

                let newHeight = element.scrollHeight;
                if (newHeight > previousHeight + 50) {
                    previousHeight = newHeight;
                    noGrowthCount = 0;
                    showStatus(`⬆️ Loaded... (${Math.round(previousHeight / 1024)}KB)`);
                } else {
                    noGrowthCount++;
                    if (noGrowthCount > 3) break;
                }
            }
            if(container === window) window.scrollTo(0, originalScroll); else container.scrollTop=originalScroll;
            showStatus('✅ Formatting...');
            await new Promise(r => setTimeout(r, 1000));
            resolve();
        });
    }

    async function extractChat(includeImages = false) {
        const messages = [];
        const imageCounts = {captured: 0, unavailable: 0, oversized: 0};
        const title = document.title || 'Conversa';
        const unique = AIExporterDOM.messageCandidates(document,location.hostname);
        for (const u of unique) {
            const {clone, html} = await cleanMessage(u.el, includeImages, imageCounts);
            let md = convertToMarkdown(clone).trim();
            md = md.replace(/\n\s*\n/g, '\n\n');
            if (md || clone.querySelector('img')) messages.push({ role: u.role, content: md, text: clone.textContent.trim(), html });
        }

        if (messages.length === 0) {
            throw new Error('Não foram encontradas mensagens. Abre uma conversa e espera que carregue.');
        }

        return { title, messages, ...(includeImages ? { imageCounts } : {}) };
    }

    function formatMarkdown(title, msgs) {
        if (msgs.length === 0) return '# No Messages Found';
        let output = `# ${title}\n\n`;
        msgs.forEach(msg => {
            const role = msg.role ? msg.role.toUpperCase() : 'MSG';
            output += `### **${role}**\n\n${msg.content}\n\n`;
            output += `\n---\n\n`;
        });
        return output;
    }

    let exporting = false;
    let cancelled = false;
    chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
        if(request.action==='cancel_export'){cancelled=true;sendResponse({ok:true});return;}
        if (!['scan_sidebar', 'copy', 'export_to_storage'].includes(request.action)) return;
        if (request.action === 'export_to_storage' && exporting) { sendResponse({error:'A operação anterior ainda está a terminar. Tenta novamente dentro de alguns segundos.'}); return; }
        if (request.action === 'export_to_storage') {exporting = true;cancelled=false;}
        (async () => {
            try {
                if (request.action === 'scan_sidebar') { sendResponse(await scanSidebar()); return; }
                if (request.action === 'copy') { const data=await extractChat(); sendResponse({data:formatMarkdown(data.title,data.messages)}); return; }
                let ready=false;
                for(let attempt=0;attempt<90;attempt++) {
                    if(cancelled)throw Error('Exportação cancelada.');
                    const correctPage=!request.expectedUrl || new URL(request.expectedUrl).pathname===location.pathname;
                    if(correctPage && AIExporterDOM.messageCandidates(document,location.hostname).length) {ready=true;break;}
                    await new Promise(resolve=>setTimeout(resolve,500));
                }
                if(!ready) throw new Error('A conversa não carregou mensagens em 45 segundos. Não foi exportada a barra lateral.');
                await autoScroll();
                if(cancelled)throw Error('Exportação cancelada.');
                const data=await extractChat(request.format === 'pdf');
                await chrome.runtime.sendMessage({action:'export_result',jobId:request.jobId,record:{...data,url:location.href}});
                showStatus('✅ Saved');
            } catch(error) {
                if(request.action==='export_to_storage') await chrome.runtime.sendMessage({action:'export_result',jobId:request.jobId,error:error.message});
                else sendResponse({error:error.message});
                showStatus(error.message);
            } finally { exporting=false; }
        })();
        if(request.action==='export_to_storage') {sendResponse({ok:true});return;}
        return true;
    });

    async function scanSidebar() {
        showStatus('A carregar o histórico de conversas…');
        const result=await AIExporterDOM.scanHistory({doc:document,win:window,wait:ms=>new Promise(resolve=>setTimeout(resolve,ms)),onProgress:async count=>{
            showStatus(count+' conversas encontradas; a procurar mais…');
            await chrome.storage.local.set({scanProgress:{count,running:true}});
        }});
        await chrome.storage.local.set({scanProgress:{count:result.chats.length,running:false,limited:result.limited}});
        showStatus(result.chats.length+' conversas encontradas'+(result.limited?' (pesquisa atingiu o limite de tempo).':'.'));
        return result;
    }
}
