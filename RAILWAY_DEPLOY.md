# Deploy One Flesh to Railway

Everything in this folder is ready to deploy. Run these commands from inside `~/Documents/Projects/Camp/web`.

## One-time setup (only if you have not used Railway CLI before)

```bash
# Install the Railway CLI (Homebrew, recommended on macOS)
brew install railway
# OR via npm
npm install -g @railway/cli

# Log in. This opens your browser to authenticate.
railway login
```

## Deploy

From the `web/` folder.

```bash
# 1. Create or link a project
railway init

# 2. Deploy the current folder
railway up

# 3. Generate a public URL
railway domain
```

The `railway domain` command prints the URL where the app is live, something like:

```
https://one-flesh-pwa-production-xxxx.up.railway.app
```

That is your URL. Open it in any browser.

## What happens during deploy

Railway detects `package.json`, installs nothing extra (the server uses only Node built-ins), and runs `node server.js`. The server listens on `process.env.PORT`, which Railway sets automatically. `railway.json` requests health checks at `/`.

## Updating

Whenever `One_Flesh.md` changes and you regenerate `content.json`, just run from this folder:

```bash
railway up
```

That redeploys with the new content. The PWA service worker will refresh client caches on next load.

## Notes

- The free Railway plan gives you a public URL with HTTPS automatically. Service workers and PWA install both require HTTPS, so this is exactly what you need.
- Storage is ephemeral on Railway. The PWA does not write to disk, so this is fine.
- If you want a custom domain, run `railway domain --custom your-domain.com` and follow the DNS instructions.
