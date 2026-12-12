const { centerSquare } = require('./crop');

// The on-device check, shared by Chromium's offscreen document and Firefox's background page
// (Firefox has no offscreen documents, but its background page has a DOM).
// loadLibrary: resolves to the nsfwjs global once its script is on the page.
function createClassifier({ loadLibrary, getURL }) {
    const SIZE = 224;
    let modelPromise = null;

    function getModel() {
        if (!modelPromise) {
            modelPromise = Promise.resolve(loadLibrary())
                .then(nsfwjs => nsfwjs.load(getURL('assets/model/'), { size: SIZE }))
                .catch(error => {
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
        // Never with cookies: the page picks this URL, and a cookie-bearing request from the
        // extension would bypass third-party cookie blocking. Same-origin and login-only images
        // are captured in the page instead, so they still get checked.
        const response = await fetch(url, { credentials: 'omit', cache: 'force-cache' });
        if (!response.ok) throw new Error(`Image fetch failed (${response.status})`);
        const blob = await response.blob();
        if (blob.type && !blob.type.startsWith('image/') && blob.type !== 'application/octet-stream') {
            throw new Error(`Response is not an image (${blob.type || 'unknown'})`);
        }
        return createImageBitmap(blob);
    }

    async function classifyUrl(url) {
        // Test builds only (see webpack.config.js): images whose URL holds this marker score as
        // explicit, so the end-to-end tests can check a real positive result end to end.
        if (typeof __E2E__ !== 'undefined' && __E2E__ && url.includes('e2e-nsfw')) {
            await getModel();
            return [{ className: 'Porn', probability: 0.99 }, { className: 'Neutral', probability: 0.01 }];
        }
        // And these always fail, to test what happens when an image can't be checked.
        if (typeof __E2E__ !== 'undefined' && __E2E__ && url.includes('e2e-error')) throw new Error('Test failure');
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

    return { classifyUrl };
}

// Adds the bundled nsfwjs script to this page once (Firefox's background page).
function scriptLoader(src) {
    let loading = null;
    return () => {
        if (typeof nsfwjs !== 'undefined') return Promise.resolve(nsfwjs);
        if (!loading) {
            loading = new Promise((resolve, reject) => {
                const script = document.createElement('script');
                script.src = src;
                script.onload = () => (typeof nsfwjs !== 'undefined' ? resolve(nsfwjs) : reject(new Error('The model library did not load')));
                script.onerror = () => {
                    loading = null;
                    reject(new Error('The model library did not load'));
                };
                document.head.appendChild(script);
            });
        }
        return loading;
    };
}

module.exports = { createClassifier, scriptLoader };
