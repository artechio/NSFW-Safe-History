# Changelog

All notable changes to Fadeshade (formerly NSFW Safe History) are documented here.

## [3.1.0] — 2026-12-12

### Added
- **Firefox for Android (128 or later):** the Firefox build now installs there. Blur, tab disguise and the panic button (closing filtered tabs, muting, the safe page) work. Firefox for Android doesn't let extensions read or remove history, so the history cleanup, search cleanup and cleanup counts are hidden there, Settings says so, and Panic only closes tabs. Settings also hides the right-click menu and downloads options where the browser has no such API
- A CI check (`npm run check:android`) starts the Firefox build's background script without the history, menus, shortcuts, windows, downloads and offscreen APIs and runs Panic

### Fixed
- In Firefox, “Rate extension” opens the add-on's page on addons.mozilla.org instead of the Edge store
- On Firefox for Android the extension no longer stops at start: 3.0.0 used the history API before checking it was there

## [3.0.0] — 2026-12-12

### Changed
- **NSFW Safe History is now Fadeshade.** Same extension and same settings, with a new name and a new icon (a hat and glasses in the brand green). The store name adds a short description in each language, while the toolbar button and the pages just say “Fadeshade”
- The project moved to github.com/artechio/fadeshade; the links in the extension point there
- Release files are named `fadeshade-<version>.zip`, `fadeshade-firefox-<version>.zip` and `fadeshade-source-<version>.zip`, and the Firefox add-on ID is `fadeshade@artechio`
- Exported settings are saved as `fadeshade-settings-<date>.json` in the Fadeshade format; backups from NSFW Safe History still import
- The list database is now called `fadeshade`. On the first start after the update, the list kept by 2.x is moved into it and the old database is deleted

## [2.7.0] — 2026-12-12

### Added
- **Languages:** the popup, Settings, Self-check, the right-click menu, the shortcut names and the store description now come in Chinese (Simplified), Polish, Spanish and Turkish as well as English. The language follows the browser's; every Spanish variant uses the Spanish translation
- **Firefox (desktop, 128 or later):** a separate build, `nsfw-safe-history-firefox-<version>.zip`, for addons.mozilla.org. The on-device model runs in the extension's background page, as Firefox has no offscreen documents. Clearing a filtered site's data when its tab closes removes cookies and stored site data there; the cache-only choice isn't offered, because Firefox can't clear one site's cache. Firefox for Android isn't supported: it has no history API
- **Settings → “Allow access to websites”** when the browser hasn't granted access to all sites (Firefox asks for it separately), and a matching Self-check row
- Every release also carries `nsfw-safe-history-source-<version>.zip`, the source for store review

### Changed
- Numbers, dates and times follow the interface language; “1 domain” is no longer “1 domains”

## [2.6.1] — 2026-12-12

The version for the store after 2.1.1 (2.5.5 and 2.6.0 were never uploaded).

### Fixed
- **Updating from 2.1 while sync storage misbehaves:** the copy of your 2.1 settings is given up only after failing on three separate starts spread over at least a day (in 2.6.0, three automatic retries within seconds were enough). Even then the old synced copy is kept, and Self-check can remove it
- Changes made while the 2.1 settings can't be read survive a restart of the extension's service worker
- **The synced copy is removed two weeks after the move,** so another device still on 2.1 keeps its settings meanwhile. Self-check shows the date and can remove it at once
- **Panic in a private window** with the built-in quiet page: the private window now gets a blank tab. Before, it closed and the quiet page opened in a normal window
- **Forget now** removes history only when automatic removal is on, and a filtered tab that's still open keeps its current page, so “clear site data when the tab closes” still works for it
- **The Panic preview** counts only pages still in your history, and is hidden while settings are locked or the removal counts are switched off
- The update card says when your earlier settings couldn't be read

### Changed
- **On phones:** Panic and the pause choices are larger touch targets, the welcome card sits below Panic, and “Until restart” isn't offered (the system restarts the browser too often for it to mean much)
- End-to-end tests now load the pages' real stylesheet, check the phone layout at 320 px, and run Panic in a private window

## [2.6.0] — 2026-12-12

Not uploaded to the store; see 2.6.1.

### Added
- **Panic comes first in the popup**, as one tap, with a preview below it: how many tabs it would close and how many pages it would remove (counts only, worked out when the popup opens)
- **A built-in quiet page for Panic:** a plain page titled “New Tab” that shows the time. It needs no internet and leaves nothing in your history (Settings → Panic button)
- **More ways to pause:** 15 minutes, 1 hour, or until the browser restarts (at most a day)
- **Self-check** in Settings: whether the adult-site list is fresh and where it came from, whether the page script runs when it should, whether the on-device model loads, which optional permissions are granted, and how the move from 2.1 went. It lists what is stored on the device by name and count only
- **Forget now** in Settings drops the page addresses kept for open tabs; pages of filtered sites are removed from history first
- A one-time card in the popup after installing, and after updating from an earlier version (“your settings now live on this device”)
- `npm run release` refreshes the bundled list, builds, checks the package for test-only code and zips it. CI runs the check on every build

### Fixed
- **Updating from 2.1 while the old synced settings can't be read:** changes you make meanwhile are no longer lost, and they apply straight away (page script, menus and badge included). After three failed reads, or on a new install, the extension stops waiting and stores the settings
- If the extension stopped right after copying the 2.1 settings, the synced copy stayed in your browser account; removing it is now finished at the next start
- When the first downloads after updating from 2.1 fail, 2.1's adult-site list is kept instead of the older copy that came with the extension
- Turning off Panic's “close tabs with blurred media” now forgets the pages remembered for it at once, and no more are added while it's off. The privacy policy now gives both limits (20 pages per tab, 50 for a flagged tab)
- The bundled adult-site list is refreshed (76,838 domains)

### Note
- Settings are removed from your browser account once copied, so another device still on 2.1 stops getting them. Update that device too, or export a backup first (2.6.1 waits two weeks)

## [2.5.5] — 2026-12-11

The first version for the store since 2.1.1.

### Fixed
- **Updating from 2.1 can no longer lose your settings.** If the old synced settings can't be read on the first start, nothing is stored over them; they're copied the next time they can be read. Once copied, the synced copy (with your site lists) is removed from your browser account
- Pages are remembered for Panic only when “close tabs where something was blurred” is on, as the privacy policy says. Before, the last pages of every tab were kept in session storage
- The privacy policy now also mentions that testing a list link downloads it, and that the synced copy from 2.1 is removed
- The package no longer includes unused icons and an old stylesheet
- The extension now asks for Chromium 109 or later (needed for the on-device check), and starts on browsers without the permissions events

### Removed
- Code for moving data between 2.2–2.5 versions, which never reached the store: the 2.5.0 list format, old formats of the panic tab list, passcodes without a recovery code, and an unused message

## [2.5.4] — 2026-12-10

### Fixed
- **Adult domains could drop out of the list** when you removed an extra source while the main list had never downloaded (GitHub and jsDelivr both blocked). Domains on the copy that came with the extension now always stay
- Hindi and other Indic keywords match with a vowel sign after them again (“सेक्स” finds “सेक्सी”), without matching inside longer words
- Korean keywords match at the start or end of a word (“야동을”, “무료야동”), no longer inside unrelated words (“분야동향”)
- A tab closed right after opening an *All media* page no longer leaves a flag behind, and the per-tab page memory is smaller (20 pages, long addresses skipped)
- A hand blur (“Blur this”) is dropped when the image changes or the on-device check decides

### Changed
- The 2.5.3 step that added `*` to Persian, Arabic, Russian and Hebrew keywords saved in 2.5.1 or 2.5.2 was removed: those versions never reached the store

## [2.5.3] — 2026-12-10

### Fixed
- **Turning the filter off for a site the adult list has only with `www.` was undone** the next time the extension restarted or updated the list. The exception is now kept
- **Turning the filter on for a site removed every exception under it** (such as `blog.example.com`), not just the `www.` one (since 2.5.2)
- **Upgrading from 2.5.0 with large extra lists:** the real adult-site list was rejected as “too small” on every download, because it was compared with the old combined list. It's now compared with the last main list, or the copy that came with the extension. Domains from extra sources you've removed no longer stay in the list
- *All media* tabs are flagged for panic even when the extension was asleep between pages, and the pages a tab showed are remembered across restarts of the extension (for the browser session only)
- **Keywords saved in 2.5.1 or 2.5.2** in Persian, Arabic, Russian or Hebrew get a `*`, so they keep matching what they matched before 2.5.2 (“порно” → “порно*”)
- “سکس” no longer removes “کسکس” (couscous)
- Korean words are found anywhere, also inside compounds (“무료야동”)
- Combining marks count as part of a word (Hindi and other Indic scripts)
- `porn*` and `porn**` are one keyword, and a long keyword keeps its `*`
- “Update now” during an automatic check also refreshes the extra lists
- On a site set to Off, media you blurred with “Blur this” stays blurred when settings change

## [2.5.2] — 2026-12-10

### Fixed
- **“Filter this site” in the popup failed on `www.` sites** (since 2.5.1): turning it off did nothing for sites the adult list has only with `www.`, or that an older version saved with `www.`, and an old `www.` exception could keep a site unfiltered while the popup said it was filtered. The shortcut and right-click item had the same problem
- **The adult-site list could be replaced by a block page** (a school or office filter answering instead of GitHub) on the first download after installing or upgrading. A copy much smaller than the list already on the device is now always ignored, and the jsDelivr mirror is tried next
- Upgrading from 2.5.0 while both downloads fail keeps the list already on the device instead of going back to the copy that came with the extension
- “Update now” could report success without downloading anything
- While the main list can't be downloaded, extra lists are no longer downloaded again every few hours; they're refreshed weekly or when you save them
- **Blur this on a site set to Off:** the image can now be revealed with a click and peeked at, and Alt+click blurs it again
- **Panic** also removes the pages of tabs on *All media* sites, the pages a tab showed on a site before something there was blurred, and pages on other parts of the same site (`www.` and `m.`)
- **Search keywords:**
  - Persian, Arabic and Russian words match with their usual endings only, so “سکس” no longer removes “سکسکه” (hiccup), “سكس” “سكسونيا” (Saxony), nor “секс” “секстант”
  - End a word with * to match any ending (“porn*”, “порно*”)
  - Arabic prefixes و ف ب ل ک are recognised (“والسكس”, “بالسكس”, “للسكس”)
  - Korean words work, including 2-syllable words and particles (“야동을”)
  - Settings explains how words match
- Site names “e621”, “modelhub”, “iafd” and “xcafe” were removed from the built-in list: they also name a food additive, a Hugging Face page, a conference and restaurants
- In “Blur until checked”, a video whose frames can't be read is let go after two retries, like an image
- While settings are locked, “Remove these now” uses only the saved words
- When more than 200 words are entered, Settings says that only the first 200 are kept

## [2.5.1] — 2026-12-10

### Fixed
- **Search cleanup removed ordinary searches, and missed real ones.** Site names now come from a hand-checked list of about 140 well-known adult sites, not from the domain list. “naked mole rat”, “xxxl shirt”, “squirt gun” or “sexto grado” are no longer removed; “onlyfans creator”, “redgifs” and “fansly” now are. A test runs 175 everyday searches and 44 adult ones
- **Keywords in Persian, Arabic, Russian, Chinese, Japanese and Thai now work.** Persian and Arabic spellings match each other (ک/ك, ی/ي), and the zero-width non-joiner and “ال” are handled. In Chinese, Japanese and Thai, 2-character words are allowed and match inside longer text. Settings tells you when a word was left out (too short, too long or a repeat)
- **Panic** now covers the last 24 hours instead of “today”, so a visit from just before midnight isn't missed. It cleans up even while paused or with automatic removal off, closes tabs before anything else, and a tab that closed in the meantime no longer stops it. With “close tabs with blurred media” on, every page such a tab showed on that site is removed from history, not only the last one
- **The adult-site list keeps working when GitHub is down:** it's fetched from a jsDelivr mirror instead, and if both fail, the last good copy is used and your extra lists still apply. A list source added while a download is running is downloaded too, saved copies of removed sources are deleted, and a broken main list (less than half its usual size) is ignored even when you've just changed your sources
- **Search preview:** “Remove these now” removes the matching searches from the last 30 days. Examples are hidden until you ask for them, and the wording now says that turning cleanup on only affects new searches
- **Passcode:** a shorter “Lock again after” applies to an unlock already running, the Settings page locks right when the time is up, and on browsers without session storage the wait after 5 wrong tries survives a restart of the extension
- **Blur until checked:** images that can't be checked are let go after two retries (before, they could stay blurred); a click reveals an image inside a web component; and turning blur back on for one image (Alt+click) works on sites set to *Off*
- **Background images:** a box that later gets text or buttons is unblurred, and a box whose background is removed is checked again. Style changes are watched only on sites where every image is blurred
- Filtering `www.example.com` from the popup now filters `example.com`
- “Why?” says when the extension is off or paused, instead of “Automatic removal is off”
- New list sources are downloaded as soon as you save, and the test results clear when you edit the links

## [2.5.0] — 2026-12-10

### Added
- **“Why?” in the popup**: one tap shows which rule applies to the current site: the adult-list entry or your own entry that matched, an exception, the site's blur mode, or the on-device check
- **Search cleanup preview** (Settings → Search cleanup): shows how many searches from the last 30 days would be removed, with examples, before you turn it on. It removes nothing, and it uses the words you've typed even before you save them
- **Test list links** (Settings → Adult-site list): checks each extra source and shows how many domains it holds, or what's wrong with it, without saving anything
- **Recovery code for the passcode**: shown once when you set or change the passcode. If you forget the passcode, the code removes it from the lock screen; your settings stay. Passcodes set in 2.4 get a code the next time you change them
- **Lock again after 1, 5, 10 or 30 minutes** (Settings → Passcode)
- **Panic: always switch to the safe page**: opens your safe page (or a new tab) in front, even when the window has other tabs left

## [2.4.1] — 2026-12-10

### Fixed
- **Search cleanup removed ordinary searches.** Site names were taken from every entry on the list, so a listed subdomain such as `nsfw.reddit.com` made “reddit”, “github”, “wordpress”, “camera” or “german” count as adult sites. Now a name counts only if it comes from a site's own domain and is listed under several endings, or plainly reads as adult. A test runs ordinary searches against the real list
- Search keywords match whole words only: “sex” no longer matches “Essex”
- Search cleanup also covers ya.ru, Bing Copilot search, Qwant, Kagi, Naver, and searches inside YouTube and Reddit. Hyphenated names (“site-downloader”) are recognised
- **Filtering no longer waits for the list download.** The list on your device is used at once; a fresh copy downloads in the background, with a 20-second timeout. After a failed or ignored download it waits 6 hours before trying again on its own, and only one download runs at a time
- **Background images:** only picture-like boxes are blurred, not page sections with text or boxes holding buttons, and never captchas. Backgrounds set later by lazy loading are caught, and long pages are scanned in small steps
- **Extra list sources:** a source that fails keeps its last good copy, a web page or a file with no domains is refused, and Settings shows each source's domain count or error
- Panic's “close tabs with blurred media” only removes those pages from history; it no longer clears their cookies or sign-in. It also covers *All media* sites. A tab keeps its flag while it stays on the same site
- Panic, its shortcut and “Remove matching visits” now work while the extension is off or paused, and they no longer change the period picked in the popup
- **Blur until checked:** images that can't be checked are no longer held blurred for good (Data Saver, unreadable images); a failed check of a video no longer counts as clean; it now reaches inside web components; and it's turned off on browsers that can't run the model
- Blur modes now apply on sites in your exceptions list, where they did nothing before
- A blur mode chosen on `www.example.com` covers `example.com` too
- Settings: text you typed is kept when the lock comes back and you unlock again, and typed blur strength or threshold survive other switches. The page notices when the lock comes back
- Several unlock tries at once can no longer get around the 30-second wait
- The right-click item is now “Blur this” and shows only while blur is on
- Turning blur on and off no longer stacks copies of the page stylesheet
- A browser without session storage no longer stops the extension from starting, and Settings says so if blur can't run in pages at all

## [2.4.0] — 2026-12-09

### Added
- **Blur mode per site** in the popup: *Off*, *Detected* or *All media*. *Detected* blurs only what the on-device model flags (the usual behaviour). *All media* blurs every image and video on that site, as on filtered sites, without touching its history. Settings has a “Blur all media on these sites” list
- **Large CSS background images** (96 px or more) are now blurred on filtered and *All media* sites. On other sites they are still not checked by the model
- **Passcode lock** (Settings → Passcode): changing settings, site lists, blur and filter switches, pausing, and import/export need the passcode. It stays unlocked for 10 minutes after you enter it, or until you press *Lock now*. Cleaning history and Panic still work while locked. After 5 wrong tries you wait 30 seconds. It keeps casual hands out; it is not strong security, since anyone who can remove the extension can get around it
- **Search cleanup** (Settings → Search cleanup, off by default): searches that name a filtered site, or contain words you choose, are removed from history. Works on Google, Bing, DuckDuckGo, Yahoo, Yandex, Ecosia, Brave, Startpage and Baidu
- **Panic options**: open a page of your choice instead of a blank tab, also close tabs where something was blurred on unfiltered sites, and mute other tabs that are playing sound
- **More list sources**: add up to 5 https links to extra domain lists. They are downloaded with the main list. A download that would shrink the list by more than half is ignored, so a broken mirror can't empty it

## [2.3.0] — 2026-12-09

### Added
- **Blur until checked** (Settings → Blur, off by default): on ordinary sites, images and videos stay blurred until the model clears them, so nothing explicit flashes on screen first. Icons and small images are never held back
- **Peek**: press and hold blurred media to see it while you hold; let go and it's blurred again. Works with a mouse and on touch screens (Edge for Android)
- **Blur again**: Alt+click a revealed image or video, or right-click it → “Blur this again”
- **Pause for 15 minutes** in the popup. Everything turns back on by itself, and the popup shows until when it's paused
- **Custom tab disguise**: pick the disguised tab's title and a plain icon (blank, document or search)
- Settings shows a tip when the extension isn't allowed in InPrivate or Incognito windows, with a button to the extension's details
- Paused videos are checked again when you scrub them (hover previews)

### Changed
- **With blur and tab disguise both off (the default), pages run none of this extension's code.** The page script is loaded only while one of them is on, and goes into already-open tabs straight away when you turn one on. This adds the `scripting` permission, which shows no extra warning
- Fewer layout reads on long image pages

## [2.2.0] — 2026-12-08

### Added
- **Panic** (popup button, **Alt+Shift+X**, or right-click menu): closes every tab on a filtered site and removes today’s matching visits. A blank tab is left in any window that would otherwise close
- **Don’t blur on this site**: a switch in the popup and a list in Settings. History filtering still applies on those sites
- **Disguise filtered tabs** (Settings → Privacy, off by default): filtered sites show as “New Tab” with a blank icon in the tab strip
- **Clean up after a filtered tab closes**: visits from that tab are removed again once it closes or moves to another site. You can also clear that site’s cache, or everything including sign-in, when its last tab on that site closes (asks for the optional “browsing data” permission). Leaving the site in the same tab never clears data, so a hop to a login or payment page keeps working
- **Clean the downloads list** (optional “downloads” permission): downloads from filtered sites are removed from the browser’s download list. Files stay on disk
- Right-click menu: filter or unfilter this site, turn blur on or off for this site, and panic. It can be turned off in Settings → Privacy
- Settings to hide the toolbar dot and the cleanup counts in the popup
- “Something blurred by mistake? Report it” link in the popup. It opens a GitHub issue with only the site’s hostname filled in
- Media inside web components (open shadow roots) and in `about:blank` ad frames is now checked
- Playing videos on ordinary sites are checked again now and then (after 5s, 15s, 45s, then every 2 minutes), not just once
- End-to-end tests that load the built extension in Chromium, run in CI. A separate test build checks that the model really blurs a flagged image, including right after a cold start

### Changed
- **Settings are now stored only on this device.** Up to 2.1 they were kept in synced storage, so your site lists went to your browser account. They are copied over the first time 2.2 runs. The old synced copy is left untouched for now, so other devices still on 2.1 keep their settings, and 2.2 never writes to it
- Filtered sites are blurred much earlier: the script now starts before the page loads, and listed sites use one stylesheet rule instead of marking each image. Right after the browser starts, the first page can still paint before the list has loaded
- The model now looks at a centred square of each image instead of a squashed copy, which makes it more accurate on wide or tall images
- Images from the same site and `blob:` images are read in the page, so they aren’t downloaded a second time and images behind a login are checked too. Other images are fetched again without cookies, as before
- Images smaller than 96px on screen are skipped on ordinary sites (avatars, emoji, icons)
- With Data Saver on, ordinary sites’ images are not downloaded again for checking
- The model stays loaded between checks and unloads after 5 idle minutes. Up to two images are checked at the same time
- The toolbar badge, popup and settings react only to the changes they need. Changing blur strength no longer rescans every open page
- Web pages no longer get your settings or site lists: the extension’s storage is closed to page scripts, and each page is told only its own status
- Shortcuts and menu entries do nothing while the extension is turned off, like the popup
- Disguised tabs use the browser’s own wording (“New tab” in Edge)
- On mobile browsers (Edge for Android), the popup fills the sheet’s full width, and Settings hides the keyboard-shortcut section

### Fixed
- After you revealed a blurred image, the next click on it was swallowed, and the image’s own tooltip was replaced for good. Revealing now takes exactly one click, and the tooltip comes back
- “All time” cleanup walked week by week back to 1970 (about 2,900 history queries). It now stops at 400 days, the longest Chromium keeps history
- If a check failed (for example, the service worker restarted), that image was never checked again on the page. Failed checks are now retried twice
- A revealed image stayed revealed after the page swapped in a different picture
- Captured video frames filled the result cache and pushed real entries out
- The per-page list of images waiting for a result was never emptied
- Any change in settings made every open page scan all its images again
- Web pages could send privileged messages (change settings, clear history) through the content-script channel. Only the extension’s own pages can now
- A button or link sitting over blurred media (an age-gate “Enter”, a dialog’s close button) needed two clicks and revealed the image underneath
- Media inside web components stayed blurred after turning blur off for the site or everywhere
- “Save settings” could put back a site list that had just been changed from the popup or right-click menu
- Two quick setting changes could overwrite each other
- “Filter this site” did nothing on a subdomain when its parent domain was in your own list or exceptions
- Turning off an optional feature’s permission (or importing a backup without it) left its switch on while it did nothing
- Panic missed tabs that were still loading
- Videos with a poster image are also checked frame by frame once they play
- Image checks could fail right after the model unloaded (two images at once raced to load it), and a failed check counted as “safe”. Failures are now retried
- Images inside captcha frames hosted on a big site’s path (for example `google.com/recaptcha`) could be blurred on filtered sites
- `package.json` still had placeholder repository and author fields

### Known limits
- CSS background images and `<canvas>` drawings aren’t checked
- Closed shadow roots can’t be reached by extensions
- Clearing a site’s data when its tab closes can also remove that tab from “Recently closed”

## [2.1.1] — 2026-11-14

### Fixed
- With blur on, videos and embedded frames on ordinary sites could be blurred without ever being checked — for example stream previews on hover, cross-origin players, and ads in iframes. On sites that are not filtered, media is now blurred only after the on-device model flags it
- A video on an unfiltered site is blurred only when two frames taken a moment apart are both flagged, so one odd frame of a live stream no longer blurs it

### Known limits
- On unfiltered sites, videos served from another domain without CORS cannot be read by the page, so they are left unblurred instead of guessed at. Filtered sites still blur all media straight away

## [2.1.0] — 2026-10-30

### Added
- Keyboard shortcuts: **Alt+Shift+U** toggles media blur, **Alt+Shift+F** filters or unfilters the current site, **Alt+Shift+H** removes today’s matching visits (change them from Settings → Keyboard shortcuts)
- Turning on **Filter this site** now also removes earlier visits to that site (and its subdomains) right away
- Toolbar badge: a discreet dot on tabs whose site is filtered, and `OFF` while the extension is turned off
- Popup shows how many visits were removed today and in total (stored only on this device)
- Settings → Backup: export your switches and site lists to a JSON file and import them on another browser (history is never included)

### Fixed
- The weekly adult-site list alarm was recreated every time the service worker woke up, so it kept getting pushed back
- Failed or timed-out image checks were cached as “safe” for the rest of the session; they are now retried
- The image result cache is capped (LRU) and keyed by threshold, so memory stays bounded and threshold changes take effect

### Security
- `nsfwjs` 2.4.2 → 4.4.0: drops the `@nsfw-filter/gif-frames` → `request` / `jpeg-js` chain behind the critical and high advisories. Predictions on the bundled model are identical
- Build tooling: `copy-webpack-plugin` 14 (`serialize-javascript`), `sharp` 0.35 (libvips/libheif/librsvg CVEs), plus `npm audit fix` in both packages (vite, undici, qs, form-data, tough-cookie, and others)
- CI actions moved to Node 24 majors (`checkout`, `setup-node`, `upload-artifact` v7)

### Docs
- README rewritten with screenshots of the popup, settings, and blur; privacy policy updated for stats, backups, and image re-reads

### Removed
- Unused title/URL heuristic module left over from 2.0.11

## [2.0.12] — 2026-10-16

### Changed
- Popup unsupported pages show “Open a website to change its filtering settings” instead of conflicting filter copy
- Save settings moved below all options cards
- Disabled blur controls keep readable labels; selected history period uses a muted green accent
- Support footer links (Report an issue · Rate extension) on popup and options

## [2.0.11] — 2026-10-16

### Fixed
- Filter this site is on only for NSFW-list (or included) hosts; turning it off no longer dumps normal sites into Excluded
- History cleaning no longer uses title/URL heuristics or NSFW-media hits on non-listed sites
- Excluded matching now covers subdomains the same way as the blocklist (`hostMatches`)
- Blur applies only to images, video, and media iframes — not containers or text

### Changed
- Blur NSFW media defaults to off
- Options and popup copy clarified (Settings, Filter this site, blur, remove matching visits)
- Popup/options UI tightened: quieter accents, footer support links, clearer period selection
- Options: Additional sites to filter / Exceptions to the adult-site list
- GitHub Release title is the version only; notes describe Chromium browsers such as Edge
- README links the Microsoft Edge Add-ons listing

## [2.0.10] — 2026-09-27

### Changed
- Package description no longer names other browsers, so store validation no longer warns about “chrome”
- Package icon is the broom mark. Toolbar PNGs are a universal white broom with a dark edge; `assets/icons/light` and `assets/icons/dark` are transparent light (`#111111`) and dark (`#FFFFFF`) sets. 16 and 32 are pixel-fit so the three bars stay separate

## [2.0.9] — 2026-09-22

### Fixed
- Options and popup blur toggles stay in sync (options switches save immediately; both listen to storage changes)
- Options protection switches align to the right; clearer labels for Protection / Auto-clean / Blur NSFW media

## [2.0.8] — 2026-09-22

### Changed
- Stop publishing `.crx` release assets — Chrome blocks self-signed CRX with `CRX_REQUIRED_PROOF_MISSING`; install via ZIP + Load unpacked
- Document Chrome’s CRX sideload policy in `docs/SIGNING.md`

## [2.0.7] — 2026-09-22

### Changed
- README rewritten for clearer product positioning and discoverability
- GitHub Release notes now pull from `CHANGELOG.md` with install steps and links
- Store / package descriptions tightened for Chrome Web Store–style clarity

## [2.0.6] — 2026-09-22

### Added
- Popup and options UI rebuilt with **shadcn/ui (mira)** (Vite + React + Tailwind)
- Captcha-aware blur skipping (reCAPTCHA, hCaptcha, Turnstile, Arkose, and related frames)

### Changed
- Extension build now chains webpack (core) with the Vite UI app into `dist/`

## [2.0.5] — 2026-09-22

### Fixed
- Captcha widgets and provider iframes were incorrectly blurred on listed sites and via iframe ad heuristics

## [2.0.4] — 2026-09-22

### Fixed
- Ads inside iframes and CSS background images were not blurred reliably on listed adult tabs

## [2.0.3] — 2026-09-22

### Fixed
- History clear counts reporting `0` when the popup message channel dropped
- Media blur reliability on listed sites and model/offscreen edge cases

## [2.0.2] — 2026-09-22

### Changed
- Clear-all history requires an explicit confirmation

## [2.0.1] — 2026-09-22

### Added
- Popup range selector for cleaning today / week / month / all matching history

## [2.0.0] — 2026-09-22

### Added
- Domain-set matching with IndexedDB cache
- Immediate history deletion for listed / adult-titled visits
- On-device nsfwjs blur for classified media
- Options for protection, blur strength, threshold, custom domains, and exclusions
