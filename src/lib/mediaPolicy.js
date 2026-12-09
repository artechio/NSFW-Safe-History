// Decides what to do with one media element found on the page.
// 'blur'     — blur without checking (only on sites the user filters)
// 'classify' — send the URL or frame to the on-device model
// 'skip'     — leave it alone; nothing on unlisted sites is blurred without a positive result

// Avatars, icons and emoji are too small to matter and are a common source of false positives.
const MIN_CLASSIFY_SIZE = 96;

function isClassifiable(url) {
    return typeof url === 'string' && (/^https?:/i.test(url) || url.startsWith('data:image/'));
}

function planMedia({ tag, siteListed, url }) {
    if (siteListed) return 'blur';
    // A frame's own content script checks the media inside it; the frame box itself is never blurred.
    if (tag === 'IFRAME') return 'skip';
    // Unreadable media (cross-origin video without CORS, a video with no frame yet) is not guessed at.
    if (!isClassifiable(url)) return 'skip';
    return 'classify';
}

// Live video frames change, so one frame is not enough to blur a video on an unlisted site.
function needsSecondFrame(tag, hasPoster) {
    return tag === 'VIDEO' && !hasPoster;
}

function bigEnoughToCheck(renderedWidth, renderedHeight) {
    return Number(renderedWidth) >= MIN_CLASSIFY_SIZE && Number(renderedHeight) >= MIN_CLASSIFY_SIZE;
}

// Seconds to wait before re-checking a playing video that looked fine: 5s, 15s, 45s, then every 2 minutes.
function videoRecheckDelayMs(attempt) {
    const n = Math.max(0, Number(attempt) || 0);
    return Math.min(5000 * Math.pow(3, n), 120000);
}

module.exports = {
    MIN_CLASSIFY_SIZE,
    bigEnoughToCheck,
    videoRecheckDelayMs,
    isClassifiable,
    planMedia,
    needsSecondFrame
};
