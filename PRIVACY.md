# Fadeshade privacy policy

Fadeshade (formerly NSFW Safe History) cleans adult sites from browsing history and blurs NSFW images on the page. Classification runs on your device. We do not operate an account system and we do not sell user data.

## Data accessed on your device

- **Browsing history.** Visited URLs are read only to find and delete entries whose site matches the on-device adult-domain list or a site you added.
- **Website content.** Images on the page, and sometimes a video poster or frame, are read only to decide whether to blur them. While blur and tab disguise are both off, the extension runs no code in web pages at all.
- **Settings.** Your choices (switches, blur strength, threshold, and your site lists) are stored only in local extension storage on this device. They are not synced to your browser account, and web pages cannot read them. Versions up to 2.1 used synced storage; on update the settings are copied to this device, and the synced copy is deleted from your browser account two weeks later, so another device still on 2.1 keeps its settings meanwhile. Settings → Self-check can delete it at once. If the synced copy can't be read, it is left in place until you delete it there.
- **Open tabs.** While a filtered site is open, the addresses visited in that tab are kept in temporary session storage so they can be removed again when the tab closes. If you turn on Panic's “close tabs where something was blurred”, the last pages each tab showed on its current site are kept the same way (up to 20 per tab, and up to 50 for a tab where something was blurred), so Panic can remove them too. Turning that option off forgets them at once. “Forget now” in Settings forgets these lists whenever you like; a filtered tab that is still open keeps only the page it shows, so it can be cleaned up when it closes. Changes you make while the settings from 2.1 can't be read yet are kept in the same session storage until they can be saved. They are cleared when the browser closes, and never leave your device.
- **Downloads list (optional).** If you turn on “Clean the downloads list”, the browser asks for the downloads permission. The extension then reads the download list only to remove entries from filtered sites. Files are never opened, moved or deleted.
- **Site data (optional).** If you choose to clear a filtered site's cache or data when its tab closes, the browser asks for the browsing-data permission. Only that site's data is removed. (In Firefox only clearing the site's data is offered; it removes that site's cookies and stored data.)
- **Removal counts.** The number of visits removed (today and in total) is stored only in local extension storage on this device. It never includes which sites were removed.
- **Search keywords (optional).** If you turn on search cleanup, search result pages in your history are checked against filtered sites and the words you entered. The words are stored only on this device.
- **Passcode (optional).** If you set a passcode, only a salted hash of it, and of its recovery code, is stored on this device. Neither the passcode nor the recovery code is ever stored or sent.
- **Self-check (on request).** Settings → Self-check shows the names of what the extension stores and how many entries each holds, never the addresses or words themselves. Its model test checks the extension's own icon.
- **Settings backups.** Exporting settings saves a JSON file of your switches and site lists to your computer. It contains no history.

## Firefox

The Firefox version works the same way and declares that it collects no data. Because Firefox has no offscreen documents, the image model runs in the extension's own background page instead; it still never leaves your device.

## What leaves your device

Image pixels, page contents, and browsing history are not uploaded. To classify an image, the extension reads images from the same site directly in the page. Other images may be fetched again from the site that already served them, without cookies. With Data Saver on, they are not fetched again. Nothing is sent anywhere else. Apart from that, the extension downloads a public plain-text adult-domain list, weekly (and every few hours while a download keeps failing), from [Steven Black's porn-only hosts list](https://raw.githubusercontent.com/StevenBlack/hosts/master/alternates/porn-only/hosts). If GitHub can't be reached, the same file is fetched from its [jsDelivr mirror](https://cdn.jsdelivr.net/gh/StevenBlack/hosts@master/alternates/porn-only/hosts). No user data is sent with that request. If you add extra list sources in Settings, those addresses are downloaded when you test or save them and then weekly, also without any user data.

## Reporting a wrong blur

The popup's “Report it” link opens a new GitHub issue in your browser with only the site's hostname filled in. Nothing is sent unless you submit that issue yourself.

## Sharing

We do not sell or transfer user data to third parties, use it for purposes unrelated to history cleanup and on-device NSFW blur, or use it to determine creditworthiness or for lending.

## Contact

Questions and requests: [open an issue](https://github.com/artechio/fadeshade/issues).
