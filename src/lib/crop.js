// Source rectangle for a centred square crop, so the model sees the subject undistorted
// instead of a frame squashed to 224×224.
function centerSquare(width, height) {
    const w = Math.max(0, Number(width) || 0);
    const h = Math.max(0, Number(height) || 0);
    const side = Math.min(w, h);
    return {
        sx: Math.round((w - side) / 2),
        sy: Math.round((h - side) / 2),
        size: side
    };
}

module.exports = { centerSquare };
