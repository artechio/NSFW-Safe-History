// Builds the store packages: refreshes the bundled adult-site list, builds for Chromium and
// Firefox, checks that no test-only code made it in, and zips both plus the source (which
// addons.mozilla.org asks for, since the code is bundled).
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

function checkDist(dist, required) {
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
    for (const file of required) {
        if (!fs.existsSync(path.join(dist, file))) problems.push(`${path.relative(root, dist)}/${file} is missing`);
    }
    if (problems.length) {
        console.error(`Release check failed:\n- ${problems.join('\n- ')}`);
        process.exit(1);
    }
    console.log(`${path.relative(root, dist)}/ looks right for ${manifest.version} (${files.length} files)`);
    return manifest;
}

const COMMON = ['background.js', 'contentScript.js', 'safe.html', 'safe.js', 'popup.html', 'options.html', 'assets/blocklist.txt', 'assets/vendor/nsfwjs.min.js', 'assets/ui/src.css'];

function checkAll() {
    const chromium = checkDist(dist, [...COMMON, 'offscreen.js', 'offscreen.html']);
    const firefoxDir = path.join(root, 'dist-firefox');
    if (!fs.existsSync(firefoxDir)) {
        console.error('dist-firefox/ is missing: run npm run build:firefox');
        process.exit(1);
    }
    const firefox = checkDist(firefoxDir, COMMON);
    const problems = [];
    if (firefox.version !== chromium.version) problems.push('The Firefox build is from another version');
    if (!firefox.browser_specific_settings || !firefox.background.scripts) problems.push('dist-firefox/manifest.json isn\'t the Firefox manifest');
    if (firefox.permissions.includes('offscreen')) problems.push('The Firefox manifest still asks for offscreen');
    if (problems.length) {
        console.error(`Release check failed:\n- ${problems.join('\n- ')}`);
        process.exit(1);
    }
    return chromium.version;
}

function zipDir(dir, name) {
    const zip = path.join(root, name);
    fs.rmSync(zip, { force: true });
    execFileSync('zip', ['-qr', zip, '.'], { cwd: dir, stdio: 'inherit' });
    console.log(`Wrote ${name}`);
}

if (args.has('--check')) {
    checkAll();
} else {
    if (!args.has('--keep-list')) run('npm', ['run', 'update-blocklist']);
    run('npm', ['run', 'build']);
    run('npm', ['run', 'build:firefox']);
    const version = checkAll();
    zipDir(dist, `nsfw-safe-history-${version}.zip`);
    zipDir(path.join(root, 'dist-firefox'), `nsfw-safe-history-firefox-${version}.zip`);
    // The committed source (uncommitted changes aren't included: commit first).
    execFileSync('git', ['archive', '--format=zip', '-o', `nsfw-safe-history-source-${version}.zip`, 'HEAD'], { cwd: root, stdio: 'inherit' });
    console.log(`Wrote nsfw-safe-history-source-${version}.zip`);
}
