// Builds the store package: refreshes the bundled adult-site list, builds, checks that no
// test-only code made it into dist/, and zips it.
//   npm run release              everything
//   npm run release -- --check   only check an existing dist/ (CI runs this)
//   npm run release -- --keep-list   skip refreshing the bundled list (offline)
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const root = path.join(__dirname, '..');
const dist = path.join(root, 'dist');
const args = new Set(process.argv.slice(2));
const run = (command, commandArgs) => execFileSync(command, commandArgs, { cwd: root, stdio: 'inherit' });

// Strings that exist only in the end-to-end test build (webpack --env e2e).
const TEST_ONLY = ['E2E_FORGET_SETTINGS', 'E2E_BREAK_SYNC', 'e2e-nsfw', 'e2e-error', 'e2eBreakSync'];

function checkDist() {
    const manifest = JSON.parse(fs.readFileSync(path.join(dist, 'manifest.json'), 'utf8'));
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    const problems = [];
    if (manifest.version !== pkg.version) problems.push(`manifest.json is ${manifest.version} but package.json is ${pkg.version}`);
    const files = [];
    const walk = dir => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) walk(full);
            else files.push(full);
        }
    };
    walk(dist);
    for (const file of files.filter(name => /\.(js|html|json)$/.test(name))) {
        const text = fs.readFileSync(file, 'utf8');
        for (const marker of TEST_ONLY) {
            if (text.includes(marker)) problems.push(`${path.relative(root, file)} contains test-only "${marker}"`);
        }
    }
    for (const required of ['background.js', 'contentScript.js', 'offscreen.js', 'safe.html', 'safe.js', 'popup.html', 'options.html', 'assets/blocklist.txt']) {
        if (!fs.existsSync(path.join(dist, required))) problems.push(`dist/${required} is missing`);
    }
    if (problems.length) {
        console.error(`Release check failed:\n- ${problems.join('\n- ')}`);
        process.exit(1);
    }
    console.log(`dist/ looks right for ${manifest.version} (${files.length} files)`);
    return manifest.version;
}

if (args.has('--check')) {
    checkDist();
} else {
    if (!args.has('--keep-list')) run('npm', ['run', 'update-blocklist']);
    run('npm', ['run', 'build']);
    const version = checkDist();
    const zip = path.join(root, `nsfw-safe-history-${version}.zip`);
    fs.rmSync(zip, { force: true });
    execFileSync('zip', ['-qr', zip, '.'], { cwd: dist, stdio: 'inherit' });
    console.log(`Wrote ${path.relative(root, zip)}`);
}
