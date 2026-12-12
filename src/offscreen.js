const { createClassifier } = require('./lib/classifier');

// nsfwjs is loaded by offscreen.html before this script.
const { classifyUrl } = createClassifier({ loadLibrary: () => nsfwjs, getURL: path => chrome.runtime.getURL(path) });

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    // Popup and options messages to the service worker reach this page too; leave them alone.
    if (!message || message.target !== 'offscreen' || message.type !== 'classify') return undefined;
    if (sender.id !== chrome.runtime.id || sender.tab) return undefined;
    classifyUrl(String(message.url || ''))
        .then(predictions => sendResponse({ predictions }))
        .catch(error => sendResponse({ error: error.message || 'Classification failed' }));
    return true;
});
