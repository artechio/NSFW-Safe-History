// Renders assets/icon.svg into the PNG icons the extension and the stores use.
const fs = require('fs');
const path = require('path');
const sharp = require('sharp');

const ROOT = path.join(__dirname, '..');
const svg = fs.readFileSync(path.join(ROOT, 'assets/icon.svg'));

async function render(size, file, { padding = 0, background } = {}) {
    const inner = size - padding * 2;
    let image = sharp(svg, { density: Math.ceil((72 * inner) / 24) * 2 }).resize(inner, inner);
    if (padding || background) {
        image = sharp({
            create: { width: size, height: size, channels: 4, background: background || { r: 0, g: 0, b: 0, alpha: 0 } }
        }).composite([{ input: await image.png().toBuffer(), left: padding, top: padding }]);
    }
    await fs.promises.mkdir(path.dirname(file), { recursive: true });
    await fs.promises.writeFile(file, await image.png().toBuffer());
    console.log(`${size} -> ${path.relative(ROOT, file)}`);
}

async function main() {
    for (const size of [16, 32, 48, 128]) await render(size, path.join(ROOT, 'assets', `icon${size}.png`));
    await render(128, path.join(ROOT, 'assets/icon.png'));
    // Store logos: Edge wants 300×300, with some room around the mark.
    await render(300, path.join(ROOT, 'docs/store/logo-300.png'), { padding: 30 });
    await render(300, path.join(ROOT, 'docs/store/logo-300-dark.png'), { padding: 30, background: { r: 17, g: 17, b: 17, alpha: 1 } });
}

main().catch(error => {
    console.error(error);
    process.exit(1);
});
