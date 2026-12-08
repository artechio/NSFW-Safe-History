const { centerSquare } = require('./lib/crop');

const SIZE = 224;
let modelPromise = null;

function getModel() {
    if (!modelPromise) {
        const modelUrl = chrome.runtime.getURL('assets/model/');
        modelPromise = nsfwjs.load(modelUrl, { size: SIZE }).catch(error => {
            modelPromise = null;
            throw error;
        });
    }
    return modelPromise;
}

async function loadImage(url) {
    if (url.startsWith('data:image/')) {
        const image = new Image();
        await new Promise((resolve, reject) => {
            image.onload = resolve;
            image.onerror = () => reject(new Error('Data image failed to load'));
            image.src = url;
        });
        return image;
    }

    // Send the user's cookies like the page did, so images behind a login can still be checked.
    const response = await fetch(url, { credentials: 'include', cache: 'force-cache' });
    if (!response.ok) throw new Error(`Image fetch failed (${response.status})`);
    const blob = await response.blob();
    if (blob.type && !blob.type.startsWith('image/') && blob.type !== 'application/octet-stream') {
        throw new Error(`Response is not an image (${blob.type || 'unknown'})`);
    }
    return createImageBitmap(blob);
}

async function classifyUrl(url) {
    const source = await loadImage(url);
    const width = source.naturalWidth || source.width;
    const height = source.naturalHeight || source.height;
    const { sx, sy, size } = centerSquare(width, height);
    if (!size) throw new Error('Empty image');
    const canvas = document.createElement('canvas');
    canvas.width = SIZE;
    canvas.height = SIZE;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    context.drawImage(source, sx, sy, size, size, 0, 0, SIZE, SIZE);
    if (typeof source.close === 'function') source.close();

    const model = await getModel();
    return model.classify(canvas, 5);
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    // Popup and options messages to the service worker reach this page too; leave them alone.
    if (!message || message.target !== 'offscreen' || message.type !== 'classify') return undefined;
    if (sender.id !== chrome.runtime.id || sender.tab) return undefined;
    classifyUrl(String(message.url || ''))
        .then(predictions => sendResponse({ predictions }))
        .catch(error => sendResponse({ error: error.message || 'Classification failed' }));
    return true;
});
