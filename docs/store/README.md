# Store listing texts

One file per language, for Microsoft Edge Add-ons (Partner Center → Store listings → add the language) and addons.mozilla.org (Edit Product Page → change the locale at the top).

| File | Edge language | AMO locale |
| --- | --- | --- |
| [en.md](en.md) | English (United States), English (United Kingdom) | English (US), English (British) |
| [zh_CN.md](zh_CN.md) | Chinese (Simplified) | 中文 (简体) |
| [pl.md](pl.md) | Polish | Polski |
| [es.md](es.md) | Spanish | Español (all variants) |
| [tr.md](tr.md) | Turkish | Türkçe |

The name always starts with "Fadeshade" (from `extName`, at most 45 characters). Store logos: `logo-300.png` (transparent) and `logo-300-dark.png`. The short description matches `_locales/<lang>/messages.json` (at most 132 characters).

## Screenshots

`screenshots/` holds four 1280×800 images for both stores (AMO and Edge accept that size), the Edge promotional tiles `tile-small.png` (440×280) and `tile-large.png` (1400×560), and `social-preview.png` (1280×640) for the GitHub repo (Settings → Social preview). `npm run build && npm run screenshots` makes them again, together with the README screenshots in `docs/screenshots/`.
