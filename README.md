<div align="center">

<img src="docs/store/screenshots/tile-large.png" alt="Fadeshade: adult sites leave your history, NSFW images blur on your device">

# Fadeshade

<sub>Formerly NSFW Safe History.</sub>

**Keep adult sites out of your browser history, and blur NSFW images on your own device.**

[![Microsoft Edge Add-ons](https://img.shields.io/badge/Edge%20Add--ons-Install-0078D4?logo=microsoftedge&logoColor=white)](https://microsoftedge.microsoft.com/addons/detail/nsfw-safe-history/ajhlgoaigfcfjlhmkghchilnponmdfoa)
[![Firefox Add-ons](https://img.shields.io/badge/Firefox%20Add--ons-Install-FF7139?logo=firefoxbrowser&logoColor=white)](https://addons.mozilla.org/firefox/addon/fadeshade/)
[![Latest release](https://img.shields.io/github/v/release/artechio/fadeshade?label=release)](https://github.com/artechio/fadeshade/releases/latest)
[![Build](https://img.shields.io/github/actions/workflow/status/artechio/fadeshade/build-extension.yml?branch=main&label=build)](https://github.com/artechio/fadeshade/actions/workflows/build-extension.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

[Install](#install) · [Screenshots](#screenshots) · [Features](#features) · [Privacy](#privacy) · [Build from source](#build-from-source) · [Changelog](CHANGELOG.md)

</div>

---

<table>
<tr>
<td width="36%" valign="top">
<img src="docs/screenshots/popup.png" alt="Popup: filter this site, blur toggles, remove matching visits, removal stats and panic button">
</td>
<td valign="top">

### What it does

- **Removes adult visits from history as they happen.** Each visit is checked against an on-device list of about 75,000 adult domains, and matches are deleted right away.
- **Cleans up past visits** from today, this week, this month, or all time.
- **Blurs NSFW images and videos.** A small MobileNet model runs inside the browser to classify them. Pixels never leave your machine.
- **You decide which sites count.** Add sites to filter, or make exceptions to the list, in one click from the popup.
- **Panic button.** One tap at the top of the popup, or <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>X</kbd>, closes every filtered tab and cleans the last 24 hours of history. The popup says beforehand how many tabs and pages it would remove.

Works in Microsoft Edge (desktop and Android), Chrome, Brave, Opera, Vivaldi and other Chromium browsers (Manifest V3), and in Firefox 128+ on desktop and Android (on Firefox for Android only blur, tab disguise and Panic: it has no history API for extensions). In English, Chinese (Simplified), Polish, Spanish and Turkish.

</td>
</tr>
</table>

## Install

| Where | How |
| --- | --- |
| **Microsoft Edge Add-ons** (recommended) | [Get it from the store](https://microsoftedge.microsoft.com/addons/detail/nsfw-safe-history/ajhlgoaigfcfjlhmkghchilnponmdfoa). Updates are automatic. |
| **GitHub Release** (any Chromium browser) | Download `fadeshade-*.zip` from the [latest release](https://github.com/artechio/fadeshade/releases/latest) and unzip it. Open `edge://extensions` or `chrome://extensions`, turn on **Developer mode**, click **Load unpacked**, and pick the folder that contains `manifest.json`. |
| **Firefox Add-ons** (desktop and Android) | [Get it from addons.mozilla.org](https://addons.mozilla.org/firefox/addon/fadeshade/). Firefox 128 or later; updates are automatic. |

## Screenshots

| | |
| --- | --- |
| ![Adult sites leave your history as you browse](docs/store/screenshots/1-history.png) | ![NSFW images blurred on your device](docs/store/screenshots/2-blur.png) |
| ![Panic: one click, nothing left on screen](docs/store/screenshots/3-panic.png) | ![Your sites, your rules](docs/store/screenshots/4-settings.png) |

## Features

### On-device media blur

Blur is **off by default**. Turn it on from the popup or with <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>U</kbd>.

- **On sites you filter:** every image, video and media ad is blurred straight away.
- **On other sites:** visible media is classified locally, and blurred only when the `Porn` or `Hentai` score reaches your threshold. `Sexy` alone never triggers a blur.
  Nothing is blurred without a positive result. Videos need two flagged frames a moment apart, and playing videos are checked again now and then. Media the page can't read (such as videos served from another domain without CORS) is left alone, and images smaller than 96 px on screen are skipped.
- **To reveal one item:** click it once. The next click works as normal.
- **To peek:** press and hold; it's blurred again when you let go.
- **To blur it again:** Alt+click it, or right-click → *Blur this again*.
- **Blur until checked** (optional): on other sites, media stays blurred until the model clears it, so nothing flashes first.
- **Blur on this site — Off / Detected / All media:** set in the popup (or with lists in Settings). *Detected* blurs only what the model flags; *All media* blurs every image and video on that site without filtering its history; *Off* turns blur off there while history filtering still applies.
- **Why?** The popup explains which rule applies to the current site: list entry, your own list, exception, blur mode or the on-device check.
- **Wrong blur?** The popup's "Report it" link opens a GitHub issue with only the hostname filled in.
- **CSS background images:** large ones are blurred on filtered and *All media* sites; on other sites they aren't checked.
- **Not checked:** `<canvas>` drawings, media inside closed shadow roots, and backgrounds drawn with CSS pseudo-elements.

| Blur off | Blur on (filtered site) |
| --- | --- |
| ![Demo gallery without blur](docs/screenshots/blur-before.png) | ![Demo gallery with every image blurred](docs/screenshots/blur-after.png) |

<sub>The demo uses placeholder landscapes on a test site added to the filter list.</sub>

### History cleanup

- **Automatic:** visits to listed or added sites, and their subdomains, are removed as you browse.
- **Filter this site:** switching it on also removes your earlier visits to that site.
- **Manual clean:** removes matching visits for a chosen period. Everything else stays in your history.
- **Removal stats:** the popup shows how many visits were removed today and in total. The numbers are kept only on this device.
- **Toolbar badge:** a small dot shows that the current tab is filtered, without naming why. `OFF` shows while the extension is paused. You can hide the dot and the counts.
- **Clean-up on close:** when a filtered tab closes or moves on, its visits are removed again. You can also clear that site's cache, or everything including sign-in.
- **Panic:** closes all filtered tabs and removes matching visits from the last 24 hours. A window that would close gets a blank tab, a built-in quiet page (titled “New Tab”, showing the time), or a page you choose. It can also close tabs where something was blurred, mute tabs playing sound, and always switch to your safe page. It works even while the extension is paused.
- **Search cleanup** (optional): searches naming a filtered site, or containing words you choose, are removed from history on the major search engines and in YouTube and Reddit searches. A preview shows what would go before you turn it on, and can remove older matching searches at once. Keywords work in any language, including Persian and Arabic spellings; end one with * to match any ending.
- **Right-click menu:** filter this site, turn blur off for this site, or panic. You can hide it in Settings.

### Privacy options

- **Disguise filtered tabs:** filtered sites show as a blank new tab ("New tab" in Edge) with a blank icon in the tab strip, or a title and plain icon you choose.
- **Pause:** from the popup, for 15 minutes, an hour, or until the browser restarts (at most a day); turns back on by itself.
- **Passcode lock:** settings and switches need a passcode to change; they lock again after 1–30 minutes (your choice). A recovery code, shown once, removes a forgotten passcode. Cleaning and Panic still work. It keeps casual hands out; it isn't strong security.
- **No code in pages while blur and disguise are off:** the page script is only loaded when one of them is on.
- **Clear site data when a filtered tab closes:** cache only, or everything, once no tab on that site is left open. Uses the optional *browsing data* permission, which is asked for only when you turn this on.
- **Self-check and Forget now:** Settings shows whether the list, the page script, the on-device model and the move from 2.1 are working, and what is stored (names and counts only). *Forget now* drops the page addresses kept for open tabs, and Self-check can remove the old settings copy from 2.1 in your browser account (otherwise removed two weeks after the move).
- **Clean the downloads list:** removes downloads from filtered sites from the browser's download list. Files stay on disk. Uses the optional *downloads* permission.

### On mobile

On Edge for Android the popup opens as a full-width sheet.

<img src="docs/screenshots/popup-mobile.png" width="300" alt="Popup on Edge for Android, filling the full width of the sheet">

### Settings

<img src="docs/screenshots/options.png" width="560" alt="Settings page: general and privacy switches, blur strength and threshold, site lists, list sources, keyboard shortcuts, search cleanup, panic options, passcode, and backup">

- **Blur strength** (5–40 px) and **detection threshold** (0.50–0.95).
- **Additional sites to filter:** sites that aren't on the list but should be treated as if they were.
- **Exceptions:** sites on the list that you want left alone.
- **More list sources:** up to 5 extra https domain lists, downloaded when you save and with the main list after that. Each can be tested first, and Settings shows how many domains each one gave or why it failed.
- **Backup:** export your switches and site lists to JSON and import them on another browser. History is never included.
- **Captcha-safe:** reCAPTCHA, hCaptcha, Cloudflare Turnstile and similar challenges are never blurred.

### Keyboard shortcuts

| Shortcut | Action |
| --- | --- |
| <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>U</kbd> | Turn media blur on or off |
| <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>F</kbd> | Filter or stop filtering the current site |
| <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>H</kbd> | Remove today's matching visits |
| <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>X</kbd> | Panic: close filtered tabs and clean the last 24 hours of history |

"Turn blur on or off for this site" has no default key; you can set one.

To change them, open **Settings → Keyboard shortcuts → Change shortcuts**, or go to `edge://extensions/shortcuts`.

## Privacy

- **Nothing is uploaded.** Image pixels, page contents and your history are never sent anywhere.
- **Classification is local.** It runs in an offscreen extension page using [nsfwjs](https://github.com/infinitered/nsfwjs) and TensorFlow.js. The model ships inside the extension.
- **Settings stay on this device.** They are not synced to your browser account, and web pages can't read them.
- **To classify an image,** same-site images are read in the page. Others may be fetched again from the site that served them, without cookies. With Data Saver on, they aren't fetched again.
- **One request of its own:** the weekly download of the public [Steven Black porn-only hosts list](https://github.com/StevenBlack/hosts), from GitHub or, if that fails, its jsDelivr mirror. No user data is sent with it.
- **No accounts, no analytics, no ads.**

See the full [privacy policy](PRIVACY.md).

## How it works

```mermaid
flowchart LR
    V[You visit a page] --> M{Host or parent domain<br/>on the list or added?}
    M -- no --> K[Visit stays in history]
    M -- yes --> X{Site in your<br/>exceptions?}
    X -- yes --> K
    X -- no --> D[Visit deleted from history]
    D --> B{Blur on?}
    B -- yes --> A[All media blurred]
    M -- no --> C{Blur on?}
    C -- yes --> L[Each visible image classified<br/>on-device and blurred if NSFW]
```

- **Domain check:** an in-memory `Set` lookup, cached in IndexedDB. It walks up through parent domains, so `cdn.example.com` matches `example.com`.
- **History removal:** uses `chrome.history.deleteUrl`, which removes every visit to that exact URL.
- **Image checks:** at most two run at once and are cached in an LRU. Captcha frames and widgets are skipped.

## Build from source

You need Node.js 20.19+ or 22.12+.

```bash
npm install
npm install --prefix ext-ui
npm test
npm run build
```

Load the `dist/` folder as an unpacked extension.

| Script | What it does |
| --- | --- |
| `npm run test:e2e` | Make a test build (`dist-e2e/`) and load it in headless Chromium and check blur, reveal, captcha, disguise, history and panic on test pages (needs Playwright's Chromium: `npx playwright install chromium`) |
| `npm run dev` / `npm run dev:ui` | Watch builds for the core scripts and the popup/options UI |
| `npm run build:firefox` | Copy `dist/` to `dist-firefox/` with the Firefox manifest (run `npm run build` first) |
| `npm run check:android` | Start `dist-firefox/background.js` without the APIs Firefox for Android lacks and run Panic |
| `npm run i18n:check` | Check that every interface text is translated in `ext-ui/src/locales/` |
| `npm run update-blocklist` | Refresh `assets/blocklist.txt` from the Steven Black list (a much smaller download is refused) |
| `npm run release` | Refresh the bundled list, build, check `dist/` has no test-only code, and zip it as `fadeshade-<version>.zip`, with `fadeshade-firefox-<version>.zip` and a source ZIP for store review (`-- --keep-list` skips the refresh, `-- --check` only checks) |
| `npm run download-model` | Refresh the bundled MobileNet weights in `assets/model/` |
| `npm run screenshots` | Take the README screenshots and the 1280×800 store screenshots from `dist/` |
| `npm run generate-icons` | Render `assets/icon.svg` into the extension icons and the 300×300 store logos in `docs/store/` |

**Project layout:**

```
src/background.js     service worker: history, blocklist, badge, shortcuts, menus, panic, messaging
src/contentScript.js  finds media on the page and applies blur
src/offscreen.js      runs the nsfwjs model (Chromium; Firefox runs it in the background page)
_locales/             store name, description, shortcut and menu texts per language
ext-ui/src/locales/   interface translations, keyed by the English text
src/lib/              pure helpers (domains, settings, stats, backup, LRU); unit-tested in test/
e2e/                  Playwright end-to-end tests (against the dist-e2e/ test build)
ext-ui/               popup and settings pages (Vite, React, Tailwind, shadcn/ui)
```

**Translations:** wrap interface text in `t("…")`, or `tn(count, "{count} tab", "{count} tabs")` for counts, then add it to each file in `ext-ui/src/locales/`. `npm run i18n:check` (and `npm test`) lists what's missing.

Every push to `main` builds the extension and publishes a GitHub Release with the ZIP and the matching [CHANGELOG](CHANGELOG.md) notes.

## Contributing

Bug reports and pull requests are welcome. [Open an issue](https://github.com/artechio/fadeshade/issues) for false positives, sites that break, or feature ideas. Run `npm test` before you send a PR.

## License

MIT. See [LICENSE](LICENSE).

**Third-party:**
- Domain list: [Steven Black hosts](https://github.com/StevenBlack/hosts) (MIT)
- Classifier: [nsfwjs](https://github.com/infinitered/nsfwjs) (MIT)
