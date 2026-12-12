# Submitting to addons.mozilla.org

1. Sign in at https://addons.mozilla.org/developers/ and choose **Submit a New Add-on** → **On this site**.
2. Upload `fadeshade-firefox-<version>.zip` from the GitHub release. Compatibility: tick both **Firefox** and **Firefox for Android** (from 3.1.0). On Android there is no history API, so only blur, tab disguise and Panic work; the extension hides the history options there.
3. "Do you need to submit source code?" → **Yes**, and upload `fadeshade-source-<version>.zip` from the same release.
4. Fill in the listing from [en.md](en.md). Category: **Privacy & Security**. License: **MIT**. Privacy policy: paste [PRIVACY.md](../../PRIVACY.md).
5. Add the other languages later under **Edit Product Page**, switching the locale at the top.

## Notes to reviewer

```
Build (Node.js 22, npm 10, Linux/macOS/Windows):
  npm ci
  npm ci --prefix ext-ui
  npm run build
  npm run build:firefox
The add-on is in dist-firefox/ and matches the uploaded ZIP.

- background.js and the UI chunks are bundled by webpack and Vite from src/ and ext-ui/src/.
- nsfwjs.min.js is the nsfwjs library (MIT), and assets/model/ holds its MobileNet v2 weights.
  The model classifies images on the device; nothing is uploaded.
- The only network requests are the public adult-domain list
  (raw.githubusercontent.com/StevenBlack/hosts, with cdn.jsdelivr.net as a mirror),
  images the page itself shows (fetched again without cookies to classify them),
  and list URLs the user adds in Settings.
- <all_urls> host access is used to read page images for blurring and to find
  filtered sites in history; "history" to delete matching visits.
- To test: visit a site from the list (e.g. one of the domains in assets/blocklist.txt);
  the visit disappears from History. Settings → Self-check shows the state of each part.
```
