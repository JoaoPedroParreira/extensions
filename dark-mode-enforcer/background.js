chrome.runtime.onInstalled.addListener(() => {
    chrome.storage.sync.get(['dme_enabled', 'dme_theme', 'dme_sites'], saved => {
        const defaults = { dme_enabled: true, dme_theme: 'default', dme_sites: {} };
        const missing = Object.fromEntries(Object.entries(defaults).filter(([key]) => saved[key] === undefined));
        if (Object.keys(missing).length) chrome.storage.sync.set(missing);
    });
});
