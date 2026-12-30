# Explore

AI experiments, moving from explore.odinz.net to [beachmonkey.ai/explore](https://beachmonkey.ai/explore/).  
*Build · Break · Repeat*

Served by Caddy on Odin's server **oaks**, with private tiles gated by the sign-in hub at https://auth.odinz.net. Sign in once at the hub; Explore checks that session silently. The site is built for a URL path prefix (`--base-path /explore`) and stays its own app: the beachmonkey.ai homepage is a separate repo that Caddy fronts. The move, in two phases (new URL first, then explore.odinz.net redirects): [docs/beachmonkey-cutover.md](docs/beachmonkey-cutover.md). Hosting details: [docs/oaks.md](docs/oaks.md).

The GitHub Action on `main` and on pull requests is CI only (`npm test`, which builds both targets). It does not deploy. Deploying to oaks is `bash deploy/deploy.sh <tag>` (see [docs/oaks.md](docs/oaks.md#deploy)).

---

## Live URLs

| | URL |
|---|---|
| **Site** (oaks) | https://beachmonkey.ai/explore/ |
| **Old site** (until the redirect) | https://explore.odinz.net, alias https://explore-new.odinz.net |
| **GitHub repo** | https://github.com/OdinAnderson/explore |

---

## Catalog and build

Explore is a signpost catalog: each card links out to an app hosted elsewhere. The cards come from `apps.json` (schema: `apps.schema.json`). `node scripts/build.mjs` validates it, renders the cards into `index.html`, names the service worker's cache from a hash of the sources, and writes the site to `dist/`.

```bash
npm run build          # catalog-only target (`azure`, the default) -> dist/; public data only, for local checks and CI
npm run build:oaks     # oaks target, what deploy/deploy.sh builds: adds the sign-in loader and private/tiles.json
node scripts/build.mjs --target oaks --base-path /explore   # as deployed at beachmonkey.ai/explore
npm test               # builds into temp dirs and checks both targets, sw.js and deploy/deploy.sh
npm run check-links    # checks every live URL in apps.json
```

Deploying to oaks: `bash deploy/deploy.sh <tag>` (see [docs/oaks.md](docs/oaks.md)).

---

## Adding an app

1. Host the app wherever it lives (GitHub Pages, its own server, a container, …).
2. Add an entry to `apps.json`: `id`, `name`, a short `description`, optional `fieldNotes` (see below), `url` (`https://…`), `repo` (`owner/repo` or `null`), `icon` (`emoji`, and `favicon: "auto"` to try the site's favicon or `"never"` to keep the emoji; optional `src`, a same-origin `/icons/…` path to a file vendored in `icons/`, shows that image instead of the emoji), optional `preview` (see [Preview stamps](#preview-stamps)), `tags`, `status` (`live`, `coming-soon` or `archived`), `visibility` (`public` or `authenticated`), `added`, `updated`.
3. `npm run build` and open `dist/index.html` to check, then commit and open a PR to `main`. CI runs `npm test` on the PR.
4. Going live: after the merge, tag the release (`vYYYY.MM.DD-N`) and run `bash deploy/deploy.sh <tag>` (see [docs/oaks.md](docs/oaks.md#deploy)). Merging alone does not deploy.

Public cards are Field Notes cards, two to a row on desktop and one on phones. An entry's optional `fieldNotes` object holds three non-empty strings, all required when the object is present: `title` (e.g. `"DeepR: Make the Models Argue"`; the name and colon before the first `": "` sit beside the card icon, and the part after it shows on its own line below in the violet subtitle color; a public card without `fieldNotes` shows its `name` beside the icon), `summary` (shown in place of `description`), and `lesson` (the text only; the page adds the "The lesson for a small business" label and shows it as an amber pull quote at the bottom of the card). A public entry without `fieldNotes` shows `name` and `description` and no lesson. Private tiles and placeholders ignore `fieldNotes` and keep the compact card. Every public live app currently has `fieldNotes`.

### Preview stamps

A public card with a `preview` shows a small screenshot, a postage stamp, at its top right: 132x88 px on desktop and 104x74 px at 820px wide and below. To its left, top-aligned with the stamp, the card icon sits inline beside the name, with the violet subtitle under it; the summary, lesson and footer run full width below. On phones, 600px wide and below, the stamp is hidden and the heading takes the full card width. The stamp is inside the card link, so the whole card still opens the app. A public card without `preview` keeps the icon-only layout. Private tiles and the coming-soon placeholder never show a stamp, and the build rejects `preview` on a non-public entry. Every public live app currently has a preview.

`preview` holds same-origin WebP paths under `/previews/`, naming files in `previews/` (checked at build time):

```json
"preview": {
  "desktop": "/previews/wodin-desktop.webp",
  "tablet": "/previews/wodin-tablet.webp",
  "phone": "/previews/wodin-phone.webp"
}
```

- `desktop` (required): 264x176, a top-left crop of a 1280x800 capture.
- `tablet` (optional): 208x148 from the same desktop capture, shown from 601px to 820px wide. Without it, the desktop crop is used.
- `phone` (required): 208x148, a top-left crop of a 390x844 phone capture, shown at 600px wide and below.

Each file is twice the stamp's CSS size and is cropped to exactly the area `object-fit: cover; object-position: top left` shows. The page loads them through `<picture>` with `loading="lazy"`, explicit `width`/`height`, and alt text "Screenshot of <name>". Both build targets copy only the files public cards name into `previews/`, under the base path.

To re-shoot them, run `scripts/capture-previews.py` by hand (it is not part of the build or CI). It needs Python Playwright and a Chromium-family browser, and works on Windows and Linux. It reads the public, live apps from `apps.json`, never opens a private tile or uses credentials, shoots each app's public URL at device scale 2, then crops and encodes the WebP files in the browser's canvas (no Pillow, ffmpeg or cwebp). Galactic Colonization Simulator is shot after a simulation run: the desktop crop is the top of the page and the phone crop is scrolled to the chart. WODin is shot on a public sample-workout link, because its landing page is nearly empty. If an app fails, its existing images stay as they were, the failure is reported and the script exits 1.

```bash
python scripts/capture-previews.py                                  # every public app -> previews/
python scripts/capture-previews.py --only wodin --out /tmp/previews # one app, into a scratch dir
python scripts/capture-previews.py --channel msedge                 # browser: auto (default), chromium, msedge or chrome
python scripts/capture-previews.py --executable-path /usr/bin/google-chrome
python scripts/capture-previews.py --from-raw captures/             # re-crop captures/<id>-desktop.png and <id>-phone.png
```

`--keep-raw DIR` also saves the full PNG captures. Check the new images before committing them.

Cards are ordered newest first by `added`, in every section; the build sorts them, so append new entries to the end of `apps.json` rather than placing them. On a same-day tie, the entry listed later in `apps.json` comes first.

`.github/workflows/_container-template.yml` is an unused copy-me template, not part of how Explore is hosted. It builds an image from `containers/<app>/`, pushes it to ghcr.io and deploys it to Azure Container Apps; to use it for a server-side app, copy it, set `APP_NAME` and `PORT`, and list the app's URL in `apps.json`.

---

### Making an experiment private

**Private tiles (oaks).** Set `"visibility": "authenticated"` on a `live` or `archived` entry in `apps.json`. The tile then never appears in the public `index.html`. The oaks build puts it in `private/tiles.json`, which Caddy serves only behind `forward_auth` to the sign-in hub; signed-in, allowed visitors see it in the page's one "🔒 Private" section, the same section that holds the coming-soon placeholder for everyone else. Sign in once at the hub; Explore checks the hub silently, so a session already on the hub shows up here. The catalog-only build (`npm run build`, target `azure`) must contain no trace of it; tests check this. `coming-soon` entries render publicly as placeholders whatever their visibility. The private tiles are **Flock Dashboard** (`https://dash.flock.odinz.net`) and **Parley** (`https://github.com/BeachMonkey-AI/parley`); the catalog-only/default build contains neither private name nor either private URL. **WODin** is a public tile linking to its GitHub repo (`https://github.com/BeachMonkey-AI/WODin`); its card shows a vendored copy of the WODin repo's favicon (`public/icon.svg`, served same-origin as `/icons/wodin.svg`), not the weightlifter emoji and not a hotlinked or auto-fetched favicon. **Private Tool** remains the public coming-soon placeholder; the oaks loader hides that placeholder only after private tiles have rendered for a signed-in visitor. Details and the security model: [docs/oaks.md](docs/oaks.md#private-tiles).

This hides the tile from the site, not the app it links to (the app must protect itself) and not the `apps.json` entry from anyone who can read this repository.

---

## PWA

The landing page is a Progressive Web App — installable on iPhone and Android:
- **iOS**: Safari → Share → Add to Home Screen
- **Android**: Chrome → ⋮ → Add to Home Screen

Icons: `icons/icon-192.png` and `icons/icon-512.png` (the pixel 'e' from the hero header).

The build names the service worker's cache from a hash of `apps.json`, `index.html`, `sw.js`, `manifest.json` and the preview images public cards use, so changes to those reach existing installs without a hand-edited version. The icons are not in the hash: if you replace an icon, change one of those files too (or rename the icon). `/private/*`, `/_sso/*`, `/healthz` and `/VERSION` are never cached.

---

## Mobile

The landing page targets modern iPhones (375px+) with Chrome/Edge/Safari.  
Linked apps are responsible for their own mobile layout.  
Recommended viewport tag for any app:

```html
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
```
