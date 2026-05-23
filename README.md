# One Flesh — PWA Flipbook

A Progressive Web App version of the **One Flesh 365-Day Devotional**, presented as a mobile-optimized flipbook that opens like a real book.

## What is in this folder

```
web/
├── index.html              The app shell
├── styles.css              Book-paper aesthetic, mobile-first
├── app.js                  Flipbook controller + content rendering
├── content.json            Parsed devotional content (365 days)
├── manifest.json           PWA manifest (installable)
├── service-worker.js       Offline cache support
└── icons/
    ├── icon-192.svg
    └── icon-512.svg
```

## Running locally

A PWA must be served over HTTP (not opened as a `file://` URL) because service workers and `fetch()` require a real origin. The simplest options.

### Option 1. Python

From the `web/` folder.

```bash
python3 -m http.server 8000
```

Then open `http://localhost:8000/` in a browser.

### Option 2. Node.js

```bash
npx serve .
```

### Option 3. Any static host

Drop the folder onto Netlify, Vercel, Cloudflare Pages, GitHub Pages, or any static host. No build step required.

## Mobile features

- **Touch swipe** to turn pages.
- **Single page** on mobile, **two-page spread** on tablet and desktop.
- **Day jump.** Enter any day from 1 to 365 and tap **Go**.
- **Contents drawer.** Tap the menu icon for jump links to every Quarter and every Week.
- **Installable.** On iOS Safari, tap Share → Add to Home Screen. On Android Chrome, tap menu → Install App.
- **Offline.** Once loaded, the entire devotional is cached. Works without network.

## Desktop features

- **Two-page spread** with realistic page-flip animation.
- **Keyboard navigation.** Left and Right arrows turn pages. Space turns forward. Esc closes the drawer.
- **Mouse drag** the page corner to peek and flip.

## Updating content

If you edit `One_Flesh.md` and want to regenerate the content for the app, re-run the parser:

```bash
python3 -m json.tool < content.json > /dev/null  # validate current JSON
```

To rebuild from scratch from a freshly edited `One_Flesh.md`, run the parser in `parse_content.py` (kept in the project's working files) and overwrite `content.json`.

## Browser support

Tested in modern Chrome, Safari, Firefox. Service worker requires HTTPS in production. localhost is exempt.

## Library credit

Page-flip animation by [StPageFlip](https://github.com/Nodlik/StPageFlip), MIT licensed. Loaded from jsDelivr CDN and cached for offline use after first load.
