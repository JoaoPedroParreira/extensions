/* Keep Docs integration independent from the native-dark application chrome. */
(() => {
    'use strict';
    const root=document.documentElement;
    let settings={},last='';
    const pageSelector='.kix-page, .kix-page-paginated';
    let frame=0;
    function pages() {
        frame=0;
        if (!last) return;
        const paint=root.getAttribute('data-dme-docs-paint');
        root.removeAttribute('data-dme-docs-paint');
        for(const page of document.querySelectorAll(pageSelector)) {
            page.removeAttribute('data-dme-docs-light');
            const c=DME.color(getComputedStyle(page).backgroundColor);
            if(c && c[3]>.5 && c[0]*.299+c[1]*.587+c[2]*.114>180)page.setAttribute('data-dme-docs-light','');
        }
        if(paint)root.setAttribute('data-dme-docs-paint',paint);
    }
    function schedule() {
        if(last && !frame)frame=requestAnimationFrame(pages);
    }
    const observer=new MutationObserver(records=>{
        if(records.some(record=>record.type==='attributes'||[...record.addedNodes].some(node=>node.nodeType===1)))schedule();
    });
    function apply() {
        const mode=(settings.dme_sites||{})[location.hostname]||'auto';
        const active=settings.dme_enabled!==false && mode!=='off' && DME.normalize(settings.dme_custom).docs;
        const theme=DME.themes.includes(settings.dme_theme)?settings.dme_theme:'default';
        const value=active?JSON.stringify({theme}):'';
        if (value===last) return;
        last=value;
        if (active) {
            root.setAttribute('data-dme-docs-paint',value);
            root.setAttribute('data-dme-docs-theme',theme);
            observer.observe(document.body,{subtree:true,childList:true,attributes:true,attributeFilter:['style','class']});
            cancelAnimationFrame(frame);
            pages();
        } else {
            observer.disconnect();
            cancelAnimationFrame(frame);
            frame=0;
            root.removeAttribute('data-dme-docs-paint');
            root.removeAttribute('data-dme-docs-theme');
            for (const page of document.querySelectorAll('[data-dme-docs-light]')) page.removeAttribute('data-dme-docs-light');
        }
        // Request repaint without editing content or document formatting.
        window.dispatchEvent(new Event('resize'));
    }
    chrome.storage.sync.get(DME.keys,result=>{settings=result;apply();});
    chrome.storage.onChanged.addListener((changes,area)=>{
        if(area!=='sync')return;
        for(const key of DME.keys)if(changes[key])settings[key]=changes[key].newValue;
        apply();
    });
})();

