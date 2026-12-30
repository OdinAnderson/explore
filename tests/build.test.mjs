import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, writeFileSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import {
  tempDir, runBuild, buildOk, listFiles, read, readApps, writeAppsFixture,
  SECRET, cardsOf, unescapeHtml, displayTitle, cardHtml, withoutPreviews,
} from './helpers.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const SECRET_STRINGS =[SECRET.name, SECRET.url, 'zq7x'];
const HUB_MARKERS = ['/_sso/', 'auth.odinz.net', 'pawn.js', 'pawn.css'];
const FLOCK_NAME = 'Flock Dashboard';
const FLOCK_URL = 'https://dash.flock.odinz.net';
const PARLEY_NAME = 'Parley';
const PARLEY_URL = 'https://github.com/BeachMonkey-AI/parley';
const WODIN_URL = 'https://github.com/BeachMonkey-AI/WODin';
// Every real private tile's name and url. None may appear outside private/tiles.json.
const REAL_PRIVATE_STRINGS = [FLOCK_NAME, FLOCK_URL, PARLEY_NAME, PARLEY_URL];

// Leak scans skip image files (the site icons and vendored card icons).
function isImage(f) {
  return f.endsWith('.png') || f.endsWith('.svg') || f.endsWith('.webp');
}

function privateLive(apps) {
  return apps.filter(a => a.visibility === 'authenticated' && a.status !== 'coming-soon');
}

function cardClass(app) {
  return [
    'card',
    app.status === 'coming-soon' ? 'coming-soon' : '',
    app.status === 'coming-soon' && app.visibility === 'authenticated' ? 'private-placeholder' : '',
    hasStamp(app) ? 'stamped' : '',
  ].filter(Boolean).join(' ');
}

// Public, non-placeholder cards with a preview get the postage-stamp layout.
function hasStamp(app) {
  return app.visibility === 'public' && app.status !== 'coming-soon' && Boolean(app.preview);
}

const PREVIEW_KEYS = ['desktop', 'tablet', 'phone'];
const previewPathsOf = apps => [...new Set(apps.filter(hasStamp)
  .flatMap(a => PREVIEW_KEYS.map(k => a.preview[k]).filter(Boolean)))].sort();

function assertNoRealPrivate(dir, files, label) {
  for (const f of files) {
    if (isImage(f)) continue;
    const body = read(dir, f);
    for (const s of REAL_PRIVATE_STRINGS) {
      assert.ok(!body.includes(s), `${label}: ${f} must not contain "${s}"`);
    }
  }
}

function assertNoSecrets(dir, files, label) {
  for (const f of files) {
    const body = read(dir, f);
    for (const s of SECRET_STRINGS) {
      assert.ok(!body.includes(s), `${label}: ${f} must not contain "${s}"`);
    }
  }
}

function assertNoHub(dir, files, label) {
  for (const f of files) {
    if (isImage(f)) continue;
    const body = read(dir, f);
    // sw.js keeps its network-only rule for /_sso/*. That path is not an identity URL.
    const markers = f === 'sw.js'
      ? HUB_MARKERS.filter(s => s !== '/_sso/')
      : HUB_MARKERS;
    for (const s of markers) {
      assert.ok(!body.includes(s), `${label}: ${f} must not contain "${s}"`);
    }
  }
}

// The page has one "🔒 Private" section heading, it wraps the Private Tool
// placeholder, and no section is headed "Sign-in Required". The placeholder's
// footer tag "Sign-in required" (lower-case r) is a tag, not a heading, and stays.
function assertOnePrivateSection(html, label) {
  const headings = [...html.matchAll(/<h2>([^<]*)<\/h2>/g)].map(m => m[1].trim());
  assert.deepEqual(headings, ['🌐 Public', '🔒 Private'], `${label}: section headings`);
  assert.ok(!html.includes('Sign-in Required'), `${label}: no "Sign-in Required" heading`);
  assert.equal(html.match(/<section class="private-apps"/g)?.length, 1, `${label}: one Private section`);
  const m = html.match(/<section class="private-apps" id="private-apps">\s*<h2>🔒 Private<\/h2>\s*<div class="grid">([\s\S]*?)<\/div>\s*<\/section>/);
  assert.ok(m, `${label}: Private section has the heading and a grid`);
  assert.match(m[1], /data-app-id="private-tool"/, `${label}: placeholder sits in the Private section`);
  assert.match(m[1], /class="card coming-soon private-placeholder"/);
  assert.match(m[1], /<span class="tag tag-auth">Sign-in required<\/span>/, `${label}: placeholder tag unchanged`);
}

function loaderScript(html) {
  const m = html.match(/<script id="explore-sso-loader">([\s\S]*?)<\/script>/);
  return m ? m[1] : null;
}

test('default build: public cards and placeholders, newest added first', t => {
  const out = tempDir(t);
  buildOk(t, ['--out', out]);
  const html = read(out, 'index.html');

  const expected = readApps().apps
    .map((a, i) => ({ a, i }))
    .sort((x, y) => y.a.added.localeCompare(x.a.added) || y.i - x.i)
    .map(({ a }) => a)
    .filter(a => a.visibility === 'public' || a.status === 'coming-soon')
    // Public section first, then the sign-in section's placeholders.
    .sort((a, b) => (a.visibility === 'public' ? 0 : 1) - (b.visibility === 'public' ? 0 : 1))
    .map(a => ({
      cls: cardClass(a),
      href: a.status === 'coming-soon' ? '#' : a.url,
      title: displayTitle(a),
    }));
  const got = cardsOf(html).map(c => ({ ...c, href: unescapeHtml(c.href), title: unescapeHtml(c.title) }));
  assert.deepEqual(got, expected);
  assert.ok(!html.includes('<!--APPS:'), 'card markers are replaced');
  assert.ok(!html.includes('<!--OAKS:'), 'loader marker is removed');
});

test('default build: no private dir, no VERSION, ships the SWA config', t => {
  const out = tempDir(t);
  buildOk(t, ['--out', out]);
  const files = listFiles(out);
  assert.ok(!files.some(f => f.startsWith('private/')), 'no private/ files');
  assert.ok(!existsSync(path.join(out, 'private')), 'no private dir');
  assert.ok(!files.includes('VERSION'));
  for (const f of ['index.html', 'sw.js', 'manifest.json', 'staticwebapp.config.json',
    'icons/icon-192.png', 'icons/icon-512.png',
    'icons/favicon.svg', 'icons/favicon-32.png', 'icons/apple-touch-icon.png']) {
    assert.ok(files.includes(f), `${f} is emitted`);
  }
  // Exactly the preview files public cards name, nothing else under previews/.
  assert.deepEqual(files.filter(f => f.startsWith('previews/')).map(f => '/' + f),
    previewPathsOf(readApps().apps));
  assertNoHub(out, files, 'default build');
  assertNoRealPrivate(out, files, 'default build');
  assert.equal(loaderScript(read(out, 'index.html')), null);
  assert.match(read(out, 'index.html'), /data-app-id="private-tool"/);
  assert.match(read(out, 'index.html'), /class="card coming-soon private-placeholder"/);
});

test('cards sort newest added first, ties broken by later apps.json position', t => {
  const dir = tempDir(t);
  const out = path.join(dir, 'out');
  // No fieldNotes, so each card shows its own name.
  const { fieldNotes: _unused, ...base } = readApps().apps.find(a => a.visibility === 'public');
  const card = (id, added) => ({ ...base, id, name: `Card ${id}`, url: `https://${id}.example.net/`, added, updated: added });
  const apps = writeAppsFixture(dir, [
    card('old', '2026-01-01'),
    card('tie-first', '2026-03-03'),
    card('newest', '2026-12-31'),
    card('tie-second', '2026-03-03'),
  ]);
  buildOk(t, ['--out', out, '--apps', apps]);
  assert.deepEqual(
    cardsOf(read(out, 'index.html')).map(c => c.title),
    ['Card newest', 'Card tie-second', 'Card tie-first', 'Card old'],
  );
});

test('default build with a live private tile: no private data in any file', t => {
  const dir = tempDir(t);
  const out = path.join(dir, 'out');
  const catalog = [...readApps().apps, SECRET];
  const apps = writeAppsFixture(dir, catalog);
  const r = buildOk(t, ['--out', out, '--apps', apps]);
  assert.match(r.stdout, new RegExp(`${privateLive(catalog).length} private omitted`));

  const files = listFiles(out);
  assert.ok(!existsSync(path.join(out, 'private')), 'no private dir');
  assertNoSecrets(out, files.filter(f => !isImage(f)), 'default build');
  assertNoRealPrivate(out, files, 'default build');
  assertNoHub(out, files, 'default build');
  // The visible cards are unchanged by adding a private tile.
  const plain = path.join(dir, 'plain');
  buildOk(t, ['--out', plain]);
  assert.deepEqual(cardsOf(read(out, 'index.html')), cardsOf(read(plain, 'index.html')));
});

test('a default build into a dir that held an oaks build removes private data', t => {
  const dir = tempDir(t);
  const out = path.join(dir, 'out');
  const apps = writeAppsFixture(dir, [...readApps().apps, SECRET]);
  buildOk(t, ['--out', out, '--apps', apps, '--target', 'oaks', '--version-tag', 'v1']);
  assert.ok(existsSync(path.join(out, 'private', 'tiles.json')));
  buildOk(t, ['--out', out, '--apps', apps]);
  assert.ok(!existsSync(path.join(out, 'private')));
  assert.ok(!existsSync(path.join(out, 'VERSION')));
  assertNoSecrets(out, listFiles(out).filter(f => !isImage(f)), 'rebuilt default');
  assertNoHub(out, listFiles(out), 'rebuilt default');
});

test('oaks build: the private tile is only in private/tiles.json', t => {
  const dir = tempDir(t);
  const out = path.join(dir, 'out');
  const apps = writeAppsFixture(dir, [...readApps().apps, SECRET]);
  const r = buildOk(t, ['--out', out, '--apps', apps], { EXPLORE_TARGET: 'oaks' });
  assert.match(r.stdout, /target oaks/);

  const files = listFiles(out);
  assert.ok(files.includes('private/tiles.json'));
  assert.ok(files.includes('private/index.html'));
  assert.ok(!files.includes('staticwebapp.config.json'), 'Azure routing file is not shipped to oaks');

  const tiles = JSON.parse(read(out, 'private/tiles.json'));
  assert.equal(tiles.version, 1);
  assert.equal(tiles.tiles.length, privateLive(readApps().apps).length + 1);
  assert.deepEqual(tiles.tiles.find(tile => tile.id === SECRET.id), {
    id: SECRET.id, name: SECRET.name, description: SECRET.description, url: SECRET.url,
    repo: SECRET.repo, icon: SECRET.icon, tags: SECRET.tags, status: SECRET.status,
  });
  assert.equal(tiles.tiles.find(tile => tile.id === 'flock-dashboard').url, FLOCK_URL);
  assert.equal(tiles.tiles.find(tile => tile.id === 'parley').url, PARLEY_URL);

  const html = read(out, 'index.html');
  assert.ok(!html.includes(SECRET.name), 'index.html has no private name');
  assert.ok(!html.includes(SECRET.url), 'index.html has no private url');
  for (const s of REAL_PRIVATE_STRINGS) {
    assert.ok(!html.includes(s), `index.html has no "${s}"`);
  }
  assertNoSecrets(out, files.filter(f => f !== 'private/tiles.json' && !isImage(f)), 'oaks build');

  // Public cards are the same as the default build's.
  const plain = path.join(dir, 'plain');
  buildOk(t, ['--out', plain]);
  assert.deepEqual(cardsOf(html), cardsOf(read(plain, 'index.html')));

  const landing = read(out, 'private/index.html');
  assert.match(landing, /url=\//);
  assert.match(landing, /location\.replace\('\/'\)/);
});

test('--target flag works like EXPLORE_TARGET and unknown targets fail', t => {
  const out = tempDir(t);
  buildOk(t, ['--out', out, '--target', 'oaks']);
  assert.ok(existsSync(path.join(out, 'private', 'tiles.json')));
  const bad = runBuild(['--out', out, '--target', 'mars']);
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr, /unknown target "mars"/);
});

test('oaks index includes the sign-in loader; the default index does not', t => {
  const dir = tempDir(t);
  const oaks = path.join(dir, 'oaks');
  const def = path.join(dir, 'def');
  buildOk(t, ['--out', oaks, '--target', 'oaks']);
  buildOk(t, ['--out', def]);

  const defHtml = read(def, 'index.html');
  assert.equal(loaderScript(defHtml), null);
  assert.ok(!defHtml.includes('/_sso/'), 'default index never mentions the hub');
  assert.ok(!defHtml.includes('auth.odinz.net'), 'default index never mentions the hub');
  assert.ok(!defHtml.includes('pawn.js') && !defHtml.includes('pawn.css'));
  assert.ok(!defHtml.includes('/private/'), 'default index never mentions /private/');
  assert.ok(!defHtml.includes('sso-bar'));

  const oaksHtml = read(oaks, 'index.html');
  assert.match(oaksHtml, /href="https:\/\/auth\.odinz\.net\/static\/pawn\.css"/);
  assert.match(oaksHtml, /src="https:\/\/auth\.odinz\.net\/static\/pawn\.js" defer/);
  assert.ok(!oaksHtml.includes('sso-bar'));
  const js = loaderScript(oaksHtml);
  assert.ok(js, 'loader present');
  assert.doesNotThrow(() => new vm.Script(js), 'loader parses');
  assert.match(js, /\/_sso\/me/);
  assert.match(js, /\/private\/tiles\.json/);
  assert.match(js, /\/_sso\/logout/);
  assert.match(js, /name = 'csrf'/);
  assert.match(js, /credentials: 'same-origin'/);
  assert.match(js, /'Accept': 'application\/json'/);
  assert.match(js, /data-pawn/);
  assert.match(js, /aria-haspopup', 'dialog'/);
  assert.match(js, /\/oauth\/login\/' \+ key/);
  const microsoft = js.indexOf("providerLink('microsoft', 'Microsoft')");
  const google = js.indexOf("providerLink('google', 'Google')");
  assert.ok(microsoft !== -1 && google !== -1 && microsoft < google, 'Microsoft is offered first');
  assert.match(js, /Sign in with '/);
  assert.match(js, /'Sign out'/);
  assert.ok(!/innerHTML/.test(js), 'loader never uses innerHTML');
  assert.ok(!js.includes('sso-bar'));
  assert.ok(!js.includes('everywhere'));
  assert.ok(!js.includes("'/private/'"), 'no footer sign-in link to /private/');
  // The real catalog's private tiles are Flock Dashboard and Parley, so the pawn loader
  // knows there is something to fetch after /_sso/me.
  assert.match(js, /var HAS_PRIVATE = true;/);
  assert.match(js, /setAttribute\('viewBox', '0 0 24 24'\)/);
  assert.match(js, /svgEl\('circle'\)/);
  assert.match(js, /M5\.4 19\.2c\.4-3\.15 3\.15-5\.4 6\.6-5\.4s6\.2 2\.25 6\.6 5\.4/);
  assert.ok(!js.includes('M22.5 9c-2.21'), 'chess pawn glyph is gone');
  assert.match(js, /querySelectorAll\('\.private-placeholder'\)/);
  for (const s of REAL_PRIVATE_STRINGS) {
    assert.ok(!oaksHtml.includes(s), `oaks index.html has no "${s}"`);
  }
});

test('oaks pawn CSS draws one accent circle, not a double ring; azure has none', t => {
  const dir = tempDir(t);
  const oaks = path.join(dir, 'oaks');
  const azure = path.join(dir, 'azure');
  buildOk(t, ['--out', oaks, '--target', 'oaks']);
  buildOk(t, ['--out', azure, '--target', 'azure']);

  const oaksHtml = read(oaks, 'index.html');
  const css = (oaksHtml.match(/<link rel="stylesheet" href="https:\/\/auth\.odinz\.net\/static\/pawn\.css">\s*<style>([\s\S]*?)<\/style>/) || [])[1];
  assert.ok(css, 'oaks inlines the .explore-pawn override block after pawn.css');
  const rule = sel => {
    const esc = sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const m = css.match(new RegExp(`(?:^|[},/]\\s*|\\*/\\s*)${esc}\\s*(?:,[^{]*)?\\{([^}]*)\\}`, 'm'));
    return m ? m[1] : null;
  };
  // The outer button draws no visible ring, idle or hovered.
  const btn = rule('.explore-pawn .id-anchor > .pawn-btn');
  assert.ok(btn, 'override for the outer .pawn-btn');
  assert.match(btn, /border-color: transparent/);
  assert.match(btn, /background: transparent/);
  assert.match(css, /\.explore-pawn \.id-anchor > \.pawn-btn:hover,/, 'hover keeps the outer ring hidden');
  // The remaining .pawn-chip circle uses the accent color.
  assert.match(rule('.explore-pawn .id-anchor > .pawn-btn .pawn-chip') || '', /border-color: var\(--accent\)/);
  // Hover moved onto the chip: dimmed accent border, text color.
  assert.match(rule('.explore-pawn .id-anchor > .pawn-btn:hover .pawn-chip') || '', /border-color: var\(--accent-dim\)/);
  assert.match(css, /\.explore-pawn \.id-anchor > \.pawn-btn:hover \{ color: var\(--text\); \}/);
  // Keyboard focus stays visible on the interactive element.
  assert.match(rule('.explore-pawn .id-anchor > .pawn-btn:focus-visible') || '', /outline: 2px solid var\(--accent\)/);
  // Person-outline glyph is untouched.
  const js = loaderScript(oaksHtml);
  assert.match(js, /setAttribute\('viewBox', '0 0 24 24'\)/);
  assert.match(js, /svgEl\('circle'\)/);
  assert.match(js, /M5\.4 19\.2c\.4-3\.15/);
  assert.ok(!js.includes('M22.5 9c-2.21'));

  const azureHtml = read(azure, 'index.html');
  assert.equal(loaderScript(azureHtml), null, 'azure has no pawn loader');
  assert.ok(!azureHtml.includes('pawn'), 'azure never mentions the pawn');
});

const SILENT_MARKERS = ['login?silent=1', 'edgeauth-sso-checked', 'sso=none', 'replaceState'];

test('oaks loader includes the silent hub hop; the Azure build does not', t => {
  const dir = tempDir(t);
  const oaks = path.join(dir, 'oaks');
  const azure = path.join(dir, 'azure');
  buildOk(t, ['--out', oaks, '--target', 'oaks']);
  buildOk(t, ['--out', azure]);

  const js = loaderScript(read(oaks, 'index.html'));
  assert.ok(js, 'loader present');
  for (const s of SILENT_MARKERS) {
    assert.ok(js.includes(s), `oaks loader contains ${s}`);
  }

  for (const f of listFiles(azure)) {
    if (isImage(f)) continue;
    const body = read(azure, f);
    for (const s of SILENT_MARKERS) {
      assert.ok(!body.includes(s), `azure ${f} must not contain "${s}"`);
    }
  }
});

test('oaks loader: HAS_PRIVATE reflects whether the build has private tiles', t => {
  const dir = tempDir(t);
  const apps = writeAppsFixture(dir, [...readApps().apps, SECRET]);
  const out = path.join(dir, 'out');
  buildOk(t, ['--out', out, '--target', 'oaks', '--apps', apps]);
  assert.match(loaderScript(read(out, 'index.html')), /var HAS_PRIVATE = true;/);

  const noneDir = path.join(dir, 'none');
  mkdirSync(noneDir);
  const noneApps = writeAppsFixture(noneDir, readApps().apps.filter(a => !privateLive([a]).length));
  const noneOut = path.join(dir, 'none-out');
  buildOk(t, ['--out', noneOut, '--target', 'oaks', '--apps', noneApps]);
  assert.match(loaderScript(read(noneOut, 'index.html')), /var HAS_PRIVATE = false;/);
});

test('coming-soon placeholders render publicly whatever their visibility', t => {
  const dir = tempDir(t);
  const placeholder = { ...SECRET, id: 'soon', name: 'Soon Thing', url: '#', status: 'coming-soon' };
  const apps = writeAppsFixture(dir, [placeholder]);
  for (const target of ['azure', 'oaks']) {
    const out = path.join(dir, target);
    buildOk(t, ['--out', out, '--apps', apps, '--target', target]);
    const cards = cardsOf(read(out, 'index.html'));
    assert.deepEqual(cards, [{ cls: 'card coming-soon private-placeholder', href: '#', title: 'Soon Thing' }]);
    assert.match(read(out, 'index.html'), /data-app-id="soon"/);
    if (target === 'oaks') {
      assert.deepEqual(JSON.parse(read(out, 'private/tiles.json')).tiles, []);
    }
  }
});

test('real catalog: Flock Dashboard and Parley are private, WODin and Private Tool are public', t => {
  const dir = tempDir(t);
  const azure = path.join(dir, 'azure');
  const oaks = path.join(dir, 'oaks');
  buildOk(t, ['--out', azure]);
  buildOk(t, ['--out', oaks, '--target', 'oaks']);

  for (const out of [azure, oaks]) {
    const html = read(out, 'index.html');
    const cards = cardsOf(html).map(c => ({ ...c, href: unescapeHtml(c.href), title: unescapeHtml(c.title) }));
    const catalog = readApps().apps;
    const titleOf = id => displayTitle(catalog.find(a => a.id === id));
    for (const id of ['deepr', 'ruin', 'spaceship-simulator', 'galactic-colonization-simulator', 'vrp-modeler', 'starship-tracker']) {
      assert.ok(cards.some(c => c.title === titleOf(id) && c.cls === 'card stamped'), `${id} is a public live card with a preview stamp`);
    }
    assert.equal(titleOf('wodin'), 'WODin: A Workout App With No Server');
    assert.ok(cards.some(c => c.title === titleOf('wodin') && c.cls === 'card stamped' && c.href === WODIN_URL), 'WODin links to its GitHub repo');
    assert.ok(cards.some(c => c.title === 'Private Tool' && c.cls === 'card coming-soon private-placeholder' && c.href === '#'));
    assert.ok(!cards.some(c => c.title === FLOCK_NAME));
    assert.ok(!cards.some(c => c.title === PARLEY_NAME));
    for (const s of REAL_PRIVATE_STRINGS) {
      assert.ok(!html.includes(s), `index.html must not contain "${s}"`);
    }
    assertOnePrivateSection(html, out);
  }

  assertNoRealPrivate(azure, listFiles(azure), 'azure');
  assert.ok(!existsSync(path.join(azure, 'private')));
  assert.equal(loaderScript(read(azure, 'index.html')), null);

  const tiles = JSON.parse(read(oaks, 'private/tiles.json'));
  // Same added date: the later apps.json entry (parley) sorts first.
  assert.deepEqual(tiles.tiles.map(tile => tile.id), ['parley', 'flock-dashboard']);
  const flock = tiles.tiles.find(tile => tile.id === 'flock-dashboard');
  assert.equal(flock.name, FLOCK_NAME);
  assert.equal(flock.description, 'Shared Flock dashboards: backlog, snapshots, and more.');
  assert.equal(flock.url, FLOCK_URL);
  assert.equal(flock.repo, 'OdinAnderson/edge-dashboard');
  assert.deepEqual(flock.icon, { emoji: '📊', favicon: 'never' });
  assert.deepEqual(flock.tags, ['dashboard']);
  assert.equal(flock.status, 'live');
  const parley = tiles.tiles.find(tile => tile.id === 'parley');
  assert.equal(parley.name, PARLEY_NAME);
  assert.equal(parley.description, 'The page where an agent hands a plan to a person and gets a structured done signal back.');
  assert.equal(parley.url, PARLEY_URL);
  assert.equal(parley.repo, 'BeachMonkey-AI/parley');
  assert.deepEqual(parley.icon, { emoji: '🤝', favicon: 'never' });
  assert.deepEqual(parley.tags, ['handoff']);
  assert.equal(parley.status, 'live');
  assert.match(loaderScript(read(oaks, 'index.html')), /var HAS_PRIVATE = true;/);
  for (const f of listFiles(oaks)) {
    if (f === 'private/tiles.json' || isImage(f)) continue;
    const body = read(oaks, f);
    for (const s of REAL_PRIVATE_STRINGS) {
      assert.ok(!body.includes(s), `oaks ${f} must not contain "${s}"`);
    }
  }
});

test('WODin card uses the vendored /icons/wodin.svg, not the emoji, in both targets', t => {
  const dir = tempDir(t);
  const azure = path.join(dir, 'azure');
  const oaks = path.join(dir, 'oaks');
  buildOk(t, ['--out', azure]);
  buildOk(t, ['--out', oaks, '--target', 'oaks']);

  const wodin = readApps().apps.find(a => a.id === 'wodin');
  assert.deepEqual(wodin.icon, { emoji: '🏋️', favicon: 'never', src: '/icons/wodin.svg' });
  const source = readFileSync(path.join(ROOT, 'icons', 'wodin.svg'));

  for (const [label, out] of [['azure', azure], ['oaks', oaks]]) {
    const html = read(out, 'index.html');
    const card = html.match(/<div class="card stamped"([^>]*)>\s*<a class="card-link" href="https:\/\/github\.com\/BeachMonkey-AI\/WODin"[^>]*>\s*<div class="stamp-head">\s*<div class="stamp-title"><div class="card-icon">([\s\S]*?)<\/div>/);
    assert.ok(card, `${label}: WODin card found`);
    assert.match(card[1], /\bdata-keep-emoji\b/, `${label}: WODin card keeps its icon (no favicon swap)`);
    assert.equal(card[2], '<img class="card-favicon" src="/icons/wodin.svg" alt="">', `${label}: card icon is the vendored image`);
    assert.ok(!card[2].includes('🏋'), `${label}: no weightlifter emoji in the card icon`);
    assert.ok(!card[2].includes('card-icon-emoji'), `${label}: no emoji span`);

    assert.ok(listFiles(out).includes('icons/wodin.svg'), `${label}: icons/wodin.svg is emitted`);
    assert.ok(readFileSync(path.join(out, 'icons', 'wodin.svg')).equals(source), `${label}: icon bytes unchanged`);

    const shell = read(out, 'sw.js').match(/const SHELL\s*=\s*\[([\s\S]*?)\];/)[1];
    assert.match(shell, /'\/icons\/wodin\.svg'/, `${label}: sw.js SHELL caches the WODin icon`);
  }

  // The Azure build still carries no private names/URLs, no private dir, no loader, no pawn.
  const files = listFiles(azure);
  assertNoRealPrivate(azure, files, 'azure');
  assertNoHub(azure, files, 'azure');
  assert.ok(!existsSync(path.join(azure, 'private')));
  assert.equal(loaderScript(read(azure, 'index.html')), null);
  assert.ok(!read(azure, 'index.html').includes('explore-pawn'));
});

test('archived private tiles are private too', t => {
  const dir = tempDir(t);
  const apps = writeAppsFixture(dir, [{ ...SECRET, status: 'archived' }]);
  const out = path.join(dir, 'out');
  buildOk(t, ['--out', out, '--apps', apps, '--target', 'oaks']);
  assert.ok(!read(out, 'index.html').includes(SECRET.name));
  assert.equal(JSON.parse(read(out, 'private/tiles.json')).tiles[0].status, 'archived');
});

test('sw.js: cache name is replaced, different per target', t => {
  const dir = tempDir(t);
  const def = path.join(dir, 'def');
  const oaks = path.join(dir, 'oaks');
  buildOk(t, ['--out', def]);
  buildOk(t, ['--out', oaks, '--target', 'oaks']);
  const a = read(def, 'sw.js').match(/const CACHE\s*=\s*'([^']*)';/)[1];
  const b = read(oaks, 'sw.js').match(/const CACHE\s*=\s*'([^']*)';/)[1];
  assert.match(a, /^explore-[0-9a-f]{8}$/);
  assert.match(b, /^explore-[0-9a-f]{8}$/);
  assert.notEqual(a, 'explore-v2');
  assert.notEqual(a, b);
});

test('VERSION is written only for an oaks build that asks for it', t => {
  const dir = tempDir(t);

  const plain = path.join(dir, 'oaks-plain');
  buildOk(t, ['--out', plain, '--target', 'oaks']);
  assert.ok(!existsSync(path.join(plain, 'VERSION')));

  const flags = path.join(dir, 'oaks-flags');
  buildOk(t, ['--out', flags, '--target', 'oaks', '--version-tag', 'v2026.11.18-1',
    '--version-commit', 'c7cea6c0123456789abcdef0123456789abcdef0']);
  const v = read(flags, 'VERSION');
  assert.match(v, /^tag=v2026\.11\.18-1\n/);
  assert.match(v, /\ncommit=c7cea6c0123456789abcdef0123456789abcdef0\n/);
  assert.match(v, /\nbuilt_at=\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z\n$/);

  const envOut = path.join(dir, 'oaks-env');
  buildOk(t, ['--out', envOut], {
    EXPLORE_TARGET: 'oaks', EXPLORE_VERSION_TAG: 'v9', EXPLORE_VERSION_COMMIT: 'abcdef1',
    EXPLORE_VERSION_BUILT_AT: '2026-11-18T00:00:00Z',
  });
  assert.equal(read(envOut, 'VERSION'), 'tag=v9\ncommit=abcdef1\nbuilt_at=2026-11-18T00:00:00Z\n');

  const def = path.join(dir, 'default');
  buildOk(t, ['--out', def], { EXPLORE_VERSION_TAG: 'v9' });
  assert.ok(!existsSync(path.join(def, 'VERSION')), 'the Azure build never writes VERSION');

  const bad = runBuild(['--out', path.join(dir, 'bad'), '--target', 'oaks', '--version-tag', 'v1\nx=1']);
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr, /unexpected characters/);
});

test('schema validation rejects bad entries', async t => {
  const good = readApps().apps[0];
  const cases = [
    ['bad id', [{ ...good, id: 'Bad Id' }], /invalid id/],
    ['duplicate id', [good, { ...good }], /duplicate id/],
    ['missing name', [{ ...good, name: '' }], /missing name/],
    ['javascript url', [{ ...good, url: 'javascript:alert(1)' }], /url must start with/],
    ['protocol-relative url', [{ ...good, url: '//evil.example/' }], /url must start with/],
    ['bad status', [{ ...good, status: 'beta' }], /invalid status/],
    ['bad visibility', [{ ...good, visibility: 'secret' }], /invalid visibility/],
    ['bad favicon', [{ ...good, icon: { emoji: 'x', favicon: 'maybe' } }], /icon\.favicon/],
    ['bad repo', [{ ...good, repo: 'no-slash' }], /invalid repo/],
    ['external icon src', [{ ...good, icon: { ...good.icon, src: 'https://raw.githubusercontent.com/x/y/main/icon.svg' } }], /icon\.src must be a path starting with \/icons\//],
    ['protocol-relative icon src', [{ ...good, icon: { ...good.icon, src: '//evil.example/icon.svg' } }], /icon\.src must be a path starting with \/icons\//],
    ['icon src outside /icons/', [{ ...good, icon: { ...good.icon, src: '/index.html' } }], /icon\.src must be a path starting with \/icons\//],
    ['icon src with ..', [{ ...good, icon: { ...good.icon, src: '/icons/../apps.json' } }], /icon\.src must not contain "\.\."/],
    ['icon src with a query', [{ ...good, icon: { ...good.icon, src: '/icons/wodin.svg?v=1' } }], /icon\.src must not have a query or hash/],
    ['icon src with a hash', [{ ...good, icon: { ...good.icon, src: '/icons/wodin.svg#x' } }], /icon\.src must not have a query or hash/],
    ['icon src names no file', [{ ...good, icon: { ...good.icon, src: '/icons/missing.svg' } }], /icon\.src names no file under icons\//],
    ['bad date', [{ ...good, added: '2026/01/01' }], /invalid added date/],
    ['fieldNotes not an object', [{ ...good, fieldNotes: 'x' }], /fieldNotes must be an object/],
    ['fieldNotes array', [{ ...good, fieldNotes: [] }], /fieldNotes must be an object/],
    ['fieldNotes null', [{ ...good, fieldNotes: null }], /fieldNotes must be an object/],
    ['fieldNotes missing lesson', [{ ...good, fieldNotes: { title: 't', summary: 's' } }], /fieldNotes\.lesson must be a non-empty string/],
    ['fieldNotes empty title', [{ ...good, fieldNotes: { title: '', summary: 's', lesson: 'l' } }], /fieldNotes\.title must be a non-empty string/],
    ['fieldNotes non-string summary', [{ ...good, fieldNotes: { title: 't', summary: 1, lesson: 'l' } }], /fieldNotes\.summary must be a non-empty string/],
    ['fieldNotes unknown field', [{ ...good, fieldNotes: { title: 't', summary: 's', lesson: 'l', number: '01' } }], /fieldNotes has unknown field "number"/],
    ['null entry', [null], /must be an object/],
    ['preview not an object', [{ ...good, preview: '/previews/deepr-desktop.webp' }], /preview must be an object/],
    ['preview missing phone', [{ ...good, preview: { desktop: '/previews/deepr-desktop.webp' } }], /preview\.phone is required/],
    ['preview unknown field', [{ ...good, preview: { ...good.preview, wide: '/previews/deepr-desktop.webp' } }], /preview has unknown field "wide"/],
    ['external preview', [{ ...good, preview: { ...good.preview, desktop: 'https://example.net/x.webp' } }], /preview\.desktop must be a path starting with \/previews\//],
    ['preview outside /previews/', [{ ...good, preview: { ...good.preview, phone: '/icons/wodin.svg' } }], /preview\.phone must be a path starting with \/previews\//],
    ['preview with ..', [{ ...good, preview: { ...good.preview, desktop: '/previews/../apps.json' } }], /preview\.desktop must not contain "\.\."/],
    ['preview with a query', [{ ...good, preview: { ...good.preview, desktop: '/previews/deepr-desktop.webp?v=1' } }], /preview\.desktop must not have a query or hash/],
    ['preview not webp', [{ ...good, preview: { ...good.preview, tablet: '/previews/deepr-desktop.png' } }], /preview\.tablet must name a \.webp file/],
    ['preview names no file', [{ ...good, preview: { ...good.preview, desktop: '/previews/missing.webp' } }], /preview\.desktop names no file under previews\//],
    ['preview on a private tile', [{ ...SECRET, preview: good.preview }], /preview is only allowed on public apps/],
    ['preview on a placeholder', [{ ...SECRET, status: 'coming-soon', url: '#', preview: good.preview }], /preview is only allowed on public apps/],
  ];
  assert.ok(good.preview, 'the first catalog entry has a preview to reuse');
  for (const [name, apps, re] of cases) {
    await t.test(name, st => {
      const dir = tempDir(st);
      const file = writeAppsFixture(dir, apps);
      const r = runBuild(['--out', path.join(dir, 'out'), '--apps', file]);
      assert.notEqual(r.status, 0);
      assert.match(r.stderr, re);
      assert.ok(!existsSync(path.join(dir, 'out')), 'nothing is written on failure');
    });
  }
  await t.test('wrong version', st => {
    const dir = tempDir(st);
    const file = path.join(dir, 'apps.json');
    mkdirSync(dir, { recursive: true });
    writeFileSync(file, JSON.stringify({ version: 2, apps: [] }));
    const r = runBuild(['--out', path.join(dir, 'out'), '--apps', file]);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /version must be 1/);
  });
});

test('public section is one grid with no group headings', t => {
  const out = tempDir(t);
  buildOk(t, ['--out', out]);
  const html = read(out, 'index.html');
  assert.ok(!/group-heading|data-group/.test(html), 'no Professional/Personal groups');
  const pub = html.match(/<h2>🌐 Public<\/h2>\s*<div class="grid">([\s\S]*?)<\/section>/)[1];
  const titles = cardsOf(pub).map(c => unescapeHtml(c.title));
  const expected = readApps().apps.filter(a => a.visibility === 'public').map(displayTitle);
  assert.deepEqual([...titles].sort(), [...expected].sort());
});

test('--base-path /explore prefixes every site path; the default build stays at the root', t => {
  const dir = tempDir(t);
  const out = path.join(dir, 'out');
  const plain = path.join(dir, 'plain');
  buildOk(t, ['--out', out, '--target', 'oaks', '--base-path', '/explore', '--version-tag', 'v1']);
  buildOk(t, ['--out', plain, '--target', 'oaks']);

  const html = read(out, 'index.html');
  assert.ok(!html.includes('%BASE%'));
  assert.match(html, /<link rel="manifest" href="\/explore\/manifest\.json"/);
  assert.match(html, /<link rel="icon" type="image\/svg\+xml" href="\/explore\/icons\/favicon\.svg"/);
  assert.match(html, /<link rel="icon" type="image\/png" sizes="32x32" href="\/explore\/icons\/favicon-32\.png"/);
  assert.match(html, /<link rel="apple-touch-icon" href="\/explore\/icons\/apple-touch-icon\.png"/);
  assert.match(html, /serviceWorker\.register\('\/explore\/sw\.js'\)/);
  assert.match(html, /src="\/explore\/icons\/wodin\.svg"/);
  assert.match(html, /var BASE = "\/explore";/);
  // Same cards, same order; only same-origin icon paths change.
  assert.deepEqual(cardsOf(html).map(c => c.title), cardsOf(read(plain, 'index.html')).map(c => c.title));

  const manifest = JSON.parse(read(out, 'manifest.json'));
  assert.equal(manifest.start_url, '/explore/');
  assert.equal(manifest.scope, '/explore/');
  assert.deepEqual(manifest.icons.map(i => i.src), ['/explore/icons/icon-192.png', '/explore/icons/icon-512.png']);

  assert.match(read(out, 'sw.js'), /const BASE    = '\/explore';/);
  assert.match(read(out, 'private/index.html'), /location\.replace\('\/explore\/'\)/);
  assert.match(read(out, 'VERSION'), /^tag=v1$/m);

  const plainHtml = read(plain, 'index.html');
  assert.ok(!plainHtml.includes('%BASE%'));
  assert.match(plainHtml, /<link rel="manifest" href="\/manifest\.json"/);
  assert.match(read(plain, 'sw.js'), /const BASE    = '';/);
  assert.equal(JSON.parse(read(plain, 'manifest.json')).start_url, '/');
  assert.match(read(plain, 'private/index.html'), /location\.replace\('\/'\)/);
});

test('EXPLORE_BASE_PATH works like --base-path; a trailing slash is dropped; bad paths fail', t => {
  const dir = tempDir(t);
  const out = path.join(dir, 'out');
  buildOk(t, ['--out', out], { EXPLORE_BASE_PATH: '/explore/' });
  assert.match(read(out, 'sw.js'), /const BASE    = '\/explore';/);
  for (const bad of ['explore', '/ex plore', "/x'y", '/a/../b', '//evil.example', '/x"y']) {
    const r = runBuild(['--out', out, '--base-path', bad]);
    assert.equal(r.status, 1, `rejects ${JSON.stringify(bad)}`);
    assert.match(r.stderr, /base path/);
  }
});

test('oaks build at /explore: homepage hero background, no pills, rainbow rule or repo footer', t => {
  const out = tempDir(t);
  buildOk(t, ['--target', 'oaks', '--base-path', '/explore', '--out', out]);
  const files = listFiles(out);
  for (const f of ['assets/hero-1920.webp', 'assets/hero-2560.webp', 'assets/hero-mobile.webp']) {
    assert.ok(files.includes(f), `${f} is emitted`);
  }
  const html = read(out, 'index.html');
  assert.match(html, /<img class="hero-img" src="\/explore\/assets\/hero-1920\.webp"/);
  assert.ok(!html.includes('hero-rule'), 'no rainbow rule under the hero');
  assert.ok(!html.includes('See the builds'), 'no hero pill buttons');
  const footer = html.slice(html.lastIndexOf('<footer>'), html.lastIndexOf('</footer>'));
  assert.ok(!footer.includes('github.com'), 'no repo link in the footer');
  assert.match(footer, /© 2026 Odin Anderson · Beach Monkey/);
});

// ── Field Notes cards ────────────────────────────────────────────────────────
const LESSON_LABEL = 'The lesson for a small business';
const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const visibleText = h => unescapeHtml(h.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim());

test('every public live app has Field Notes; schema declares them', () => {
  const apps = readApps().apps;
  for (const a of apps.filter(x => x.visibility === 'public' && x.status !== 'coming-soon')) {
    assert.ok(a.fieldNotes, `${a.id} has fieldNotes`);
    for (const k of ['title', 'summary', 'lesson']) {
      assert.equal(typeof a.fieldNotes[k], 'string', `${a.id} fieldNotes.${k}`);
      assert.ok(a.fieldNotes[k].length > 0);
    }
    assert.ok(!a.fieldNotes.lesson.startsWith(LESSON_LABEL), `${a.id}: lesson text excludes the label`);
  }
  const schema = JSON.parse(readFileSync(path.join(ROOT, 'apps.schema.json'), 'utf8'));
  const fn = schema.$defs.app.properties.fieldNotes;
  assert.ok(fn, 'schema declares fieldNotes');
  assert.ok(!schema.$defs.app.required.includes('fieldNotes'), 'fieldNotes is optional');
  assert.deepEqual([...fn.required].sort(), ['lesson', 'summary', 'title']);
  assert.equal(fn.additionalProperties, false);
  for (const k of ['title', 'summary', 'lesson']) {
    assert.equal(fn.properties[k].type, 'string');
    assert.equal(fn.properties[k].minLength, 1);
  }
});

test('public cards render Field Notes title, summary and lesson; no field note number', t => {
  const dir = tempDir(t);
  // The real catalog (every public card has a preview stamp) and the same
  // catalog with no previews (every public card keeps the icon-only layout).
  const catalogs = [
    ['stamped', path.join(ROOT, 'apps.json'), readApps().apps],
    ['icon-only', writeAppsFixture(dir, withoutPreviews(readApps().apps)), withoutPreviews(readApps().apps)],
  ];
  for (const [layout, appsFile, catalog] of catalogs)
  for (const [target, base] of [['azure', ''], ['oaks', '/explore']]) {
    const out = path.join(dir, `${layout}-${target}`);
    buildOk(t, ['--out', out, '--apps', appsFile, '--target', target, ...(base ? ['--base-path', base] : [])]);
    const html = read(out, 'index.html');
    assert.match(html, /<section class="public-apps">\s*<h2>🌐 Public<\/h2>\s*<div class="grid">/);
    assert.ok(!/Field note/i.test(html.replace(/Field Notes/g, '')), `${target}: no "Field note" label`);

    for (const a of catalog.filter(x => x.visibility === 'public' && x.fieldNotes)) {
      const card = cardHtml(html, esc(a.url));
      assert.ok(card, `${target}: ${a.id} card found`);
      const { title, summary, lesson } = a.fieldNotes;
      const i = title.indexOf(': ');
      if (a.preview) {
        // Heading first in the card link (icon inline beside the name, the
        // subtitle under it; its text is the full title), then the stamp,
        // still inside the link, then the summary.
        const stamp = card.match(/<a class="card-link"[^>]*>\s*<div class="stamp-head">[\s\S]*?\n          <\/div>\s*<div class="thumb">\s*<picture>([\s\S]*?)<\/picture>\s*<\/div>\s*<div class="card-desc">/);
        assert.ok(stamp, `${target}: ${a.id} heading, then stamp, then summary inside the card link`);
        assert.ok(stamp[1].includes(`<source media="(max-width: 600px)" srcset="${base}${a.preview.phone}" type="image/webp">`), `${target}: ${a.id} phone crop on narrow screens`);
        if (a.preview.tablet) {
          assert.ok(stamp[1].includes(`<source media="(max-width: 820px)" srcset="${base}${a.preview.tablet}" type="image/webp">`), `${target}: ${a.id} tablet crop`);
        }
        assert.ok(stamp[1].indexOf('max-width: 600px') < stamp[1].indexOf('<img'), `${target}: ${a.id} sources before the img`);
        assert.ok(stamp[1].includes(`<img src="${base}${a.preview.desktop}" width="132" height="88" loading="lazy" decoding="async" alt="Screenshot of ${esc(a.name)}">`),
          `${target}: ${a.id} desktop img, lazy, sized, with alt text`);
        assert.ok(card.includes(`<div class="stamp-title"><div class="card-icon">`), `${target}: ${a.id} icon inline in the title row`);
        assert.ok(card.includes(`<span class="t-name">${esc(title.slice(0, i))}<span class="t-sep">:</span></span></div>\n            <span class="t-sub">${esc(title.slice(i + 2))}</span>\n          </div>`),
          `${target}: ${a.id} name (with colon) beside the icon, violet subtitle under it`);
        const head = card.match(/<div class="stamp-head">([\s\S]*?)\n          <\/div>/)[1]
          .replace(/<div class="card-icon">[\s\S]*?<\/div>/, '');
        assert.equal(unescapeHtml(head.replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim()), title,
          `${target}: ${a.id} heading text is the verbatim Field Notes title`);
        assert.ok(!card.includes('class="card-title"'), `${target}: ${a.id} no separate title block`);
        assert.equal(/^<div class="card stamped"/.test(card), true, `${target}: ${a.id} stamped class`);
      } else {
        assert.ok(card.includes(`<div class="card-title"><span class="t-name">${esc(title.slice(0, i))}<span class="t-sep">:</span></span> <span class="t-sub">${esc(title.slice(i + 2))}</span></div>`),
          `${target}: ${a.id} title split into name (with colon) and violet subtitle`);
        // Icon comes right before the title, and the title's text is the full Field Notes title.
        assert.match(card, /<div class="card-icon">[\s\S]*?<\/div>\s*<div class="card-title">/);
        assert.equal(unescapeHtml(card.match(/<div class="card-title">([\s\S]*?)<\/div>/)[1].replace(/<[^>]*>/g, '')), title,
          `${target}: ${a.id} title text is the verbatim Field Notes title`);
        assert.ok(!/stamped|class="thumb"|<picture|stamp-head/.test(card), `${target}: ${a.id} no stamp markup without a preview`);
        assert.ok(/^<div class="card"[ >]/.test(card), `${target}: ${a.id} plain card class`);
      }
      assert.ok(card.includes(`<div class="card-desc">${esc(summary)}</div>`), `${target}: ${a.id} summary replaces description`);
      if (summary !== a.description) assert.ok(!card.includes(esc(a.description)), `${target}: ${a.id} old description not shown`);
      assert.ok(card.includes(`<blockquote class="card-lesson">\n          <p class="card-lesson-label">${LESSON_LABEL}</p>\n          <p class="card-lesson-text">${esc(lesson)}</p>\n        </blockquote>`),
        `${target}: ${a.id} lesson pull quote`);
      // Lesson sits after the card link, before the footer; footer keeps badge, repo and arrow.
      assert.ok(card.indexOf('</a>') < card.indexOf('card-lesson') && card.indexOf('card-lesson') < card.indexOf('card-footer'));
      assert.match(card, /<span class="tag tag-public">Public<\/span>/);
      assert.match(card, /<span class="card-arrow">→<\/span>/);
      assert.equal(card.includes('class="card-repo"'), Boolean(a.repo), `${target}: ${a.id} repo link iff repo`);
      assert.ok(!/card-open|Open\s*<span/.test(card), `${target}: no "Open →" link`);
      assert.ok(!/fn-num|\bField note \d/.test(card));
      assert.ok(!/\b0[1-7]\b/.test(visibleText(card)), `${target}: ${a.id} no note number`);
      if (a.icon.src) {
        assert.ok(card.includes(`<img class="card-favicon" src="${base}${a.icon.src}" alt="">`), `${target}: ${a.id} vendored icon`);
      }
      assert.equal(/^<div class="card[^"]*"[^>]*\bdata-keep-emoji\b/.test(card), a.icon.favicon === 'never' || Boolean(a.icon.src));
    }

    // Private section keeps the compact card: no Field Notes or stamp markup there.
    const priv = html.slice(html.indexOf('<section class="private-apps"'), html.indexOf('</section>', html.indexOf('<section class="private-apps"')));
    assert.ok(!priv.includes('card-lesson') && !priv.includes('t-sub'), `${target}: private section unchanged`);
    assert.ok(!/stamped|class="thumb"|<picture|previews\//.test(priv), `${target}: no preview stamp in the private section`);
    assertOnePrivateSection(html, target);
  }
});

test('a public card without a preview renders exactly as the icon-only card', t => {
  const dir = tempDir(t);
  const apps = readApps().apps;
  const stripped = writeAppsFixture(dir, withoutPreviews(apps));
  const onlyWodin = path.join(dir, 'one');
  mkdirSync(onlyWodin);
  // Only WODin loses its preview; every other card keeps its stamp.
  const mixed = writeAppsFixture(onlyWodin, apps.map(a => (a.id === 'wodin' ? withoutPreviews([a])[0] : a)));
  for (const target of ['azure', 'oaks']) {
    const plainOut = path.join(dir, `plain-${target}`);
    const mixedOut = path.join(dir, `mixed-${target}`);
    buildOk(t, ['--out', plainOut, '--apps', stripped, '--target', target]);
    buildOk(t, ['--out', mixedOut, '--apps', mixed, '--target', target]);
    const plainHtml = read(plainOut, 'index.html');
    const mixedHtml = read(mixedOut, 'index.html');
    // No previews anywhere: no stamp markup in the cards and no previews/ dir.
    const cardsArea = plainHtml.slice(plainHtml.indexOf('<section class="public-apps">'), plainHtml.indexOf('<footer>'));
    assert.ok(!/class="card[^"]*stamped|class="thumb"|<picture|stamp-head|\/previews\//.test(cardsArea), `${target}: no stamp markup`);
    assert.ok(!existsSync(path.join(plainOut, 'previews')), `${target}: no previews dir without previews`);
    const classes = cardsOf(plainHtml).map(c => c.cls);
    assert.equal(classes.filter(c => c === 'card').length, apps.filter(a => a.visibility === 'public').length, `${target}: every public card is plain`);
    assert.ok(classes.every(c => c === 'card' || c === 'card coming-soon private-placeholder'), `${target}: no stamped class`);
    // The WODin card is byte-identical to the icon-only build's.
    const wodinUrl = esc(apps.find(a => a.id === 'wodin').url);
    assert.equal(cardHtml(mixedHtml, wodinUrl), cardHtml(plainHtml, wodinUrl), `${target}: WODin without preview is the icon-only card`);
    assert.match(cardHtml(mixedHtml, wodinUrl), /^<div class="card" data-keep-emoji>\n        <a class="card-link" [^>]*>\n          <div class="card-icon">/);
    // The other cards still have their stamps, and only their files are emitted.
    assert.equal(cardsOf(mixedHtml).filter(c => c.cls === 'card stamped').length, apps.filter(hasStamp).length - 1);
    const emitted = listFiles(mixedOut).filter(f => f.startsWith('previews/'));
    assert.ok(!emitted.some(f => f.includes('wodin')), `${target}: WODin's preview files are not emitted`);
    assert.equal(emitted.length, previewPathsOf(apps).length - 3);
  }
});

test('preview stamps are emitted by both targets and served under the base path', t => {
  const dir = tempDir(t);
  const apps = readApps().apps;
  const expected = previewPathsOf(apps);
  assert.equal(apps.filter(hasStamp).length, 7, 'all seven public projects have a preview');
  assert.ok(apps.filter(a => a.visibility !== 'public').every(a => a.preview === undefined), 'no preview on private or placeholder entries');
  for (const [target, base] of [['azure', ''], ['oaks', ''], ['oaks', '/explore']]) {
    const out = path.join(dir, `${target}${base.replace('/', '-')}`);
    buildOk(t, ['--out', out, '--target', target, ...(base ? ['--base-path', base] : [])]);
    const files = listFiles(out);
    assert.deepEqual(files.filter(f => f.startsWith('previews/')).map(f => '/' + f), expected, `${target}${base}: preview files`);
    for (const src of expected) {
      assert.ok(readFileSync(path.join(out, ...src.slice(1).split('/'))).equals(readFileSync(path.join(ROOT, ...src.slice(1).split('/')))),
        `${target}${base}: ${src} bytes unchanged`);
      const webp = readFileSync(path.join(ROOT, ...src.slice(1).split('/')));
      assert.equal(webp.toString('latin1', 0, 4), 'RIFF');
      assert.equal(webp.toString('latin1', 8, 12), 'WEBP');
      assert.ok(webp.length < 20000, `${src} is a small stamp (${webp.length} bytes)`);
    }
    const html = read(out, 'index.html');
    for (const src of expected) {
      assert.ok(html.includes(`"${base}${src}"`), `${target}${base}: index.html references ${base}${src}`);
    }
    if (base) assert.ok(!html.includes('"/previews/'), `${target}${base}: every preview path carries the base path`);
  }
});

test('WebP previews are cropped to 2x the stamp size', () => {
  // Reads the VP8/VP8L/VP8X header of each committed preview.
  const size = buf => {
    const chunk = buf.toString('latin1', 12, 16);
    if (chunk === 'VP8 ') return [buf.readUInt16LE(26) & 0x3fff, buf.readUInt16LE(28) & 0x3fff];
    if (chunk === 'VP8L') { const b = buf.readUInt32LE(21); return [(b & 0x3fff) + 1, ((b >> 14) & 0x3fff) + 1]; }
    if (chunk === 'VP8X') return [buf.readUIntLE(24, 3) + 1, buf.readUIntLE(27, 3) + 1];
    throw new Error(`unknown WebP chunk ${chunk}`);
  };
  const want = { desktop: [264, 176], tablet: [208, 148], phone: [208, 148] };
  for (const a of readApps().apps.filter(hasStamp)) {
    for (const [k, src] of Object.entries(a.preview)) {
      assert.deepEqual(size(readFileSync(path.join(ROOT, ...src.slice(1).split('/')))), want[k], `${a.id} ${k}`);
    }
  }
});

test('Ruin uses its Field Notes and no longer mentions Telegram on the page', t => {
  const out = tempDir(t);
  buildOk(t, ['--out', out]);
  const ruin = readApps().apps.find(a => a.id === 'ruin');
  assert.equal(ruin.fieldNotes.title, 'Ruin: The Dark Chronicler');
  assert.equal(ruin.description, ruin.fieldNotes.summary);
  assert.ok(!/telegram/i.test(ruin.description));
  assert.ok(!ruin.tags.includes('telegram'));
  assert.equal(ruin.url, 'https://beachmonkey.ai/ruin/');
  const card = cardHtml(read(out, 'index.html'), esc(ruin.url));
  assert.ok(card, 'Ruin card found');
  assert.ok(!/telegram/i.test(visibleText(card)), 'no Telegram wording in the card text');
  assert.ok(!card.includes('class="card-repo"'), 'Ruin has no repo link');
});

test('a public app without Field Notes falls back to name and description, no lesson', t => {
  const dir = tempDir(t);
  const out = path.join(dir, 'out');
  const plainApp = {
    id: 'plain', name: 'Plain <Tool> & Co', description: 'Just a "description".',
    url: 'https://plain.example.net/', repo: null, icon: { emoji: '🧪', favicon: 'auto' },
    tags: [], status: 'live', visibility: 'public', added: '2026-12-01', updated: '2026-12-01',
  };
  const noted = {
    ...plainApp, id: 'noted', url: 'https://noted.example.net/', added: '2026-11-01',
    fieldNotes: { title: 'A <b>bold</b> & name: the "sub" title', summary: 'S <i>x</i> & y', lesson: 'L <script>alert(1)</script>' },
  };
  const apps = writeAppsFixture(dir, [plainApp, noted]);
  buildOk(t, ['--out', out, '--apps', apps]);
  const html = read(out, 'index.html');

  const plain = cardHtml(html, 'https://plain.example.net/');
  assert.ok(plain.includes('<div class="card-title">Plain &lt;Tool&gt; &amp; Co</div>'));
  assert.ok(plain.includes('<div class="card-desc">Just a &quot;description&quot;.</div>'));
  assert.ok(!plain.includes('card-lesson'), 'no lesson without fieldNotes');
  assert.ok(!plain.includes('t-sub'));

  // Every Field Notes string is escaped.
  const card = cardHtml(html, 'https://noted.example.net/');
  assert.ok(card.includes('<div class="card-title"><span class="t-name">A &lt;b&gt;bold&lt;/b&gt; &amp; name<span class="t-sep">:</span></span> <span class="t-sub">the &quot;sub&quot; title</span></div>'));
  assert.ok(card.includes('<div class="card-desc">S &lt;i&gt;x&lt;/i&gt; &amp; y</div>'));
  assert.ok(card.includes('<p class="card-lesson-text">L &lt;script&gt;alert(1)&lt;/script&gt;</p>'));
  assert.ok(!html.includes('<script>alert(1)'));
  assert.deepEqual(cardsOf(html).map(c => unescapeHtml(c.title)), ['Plain <Tool> & Co', 'A <b>bold</b> & name: the "sub" title']);
});

test('a title without ": " renders whole in the title color', t => {
  const dir = tempDir(t);
  const out = path.join(dir, 'out');
  const stampedApp = {
    ...readApps().apps.find(a => a.id === 'deepr'),
    fieldNotes: { title: 'No subtitle here', summary: 's', lesson: 'l' },
  };
  // Icon-only card (no preview).
  const app = withoutPreviews([stampedApp])[0];
  buildOk(t, ['--out', out, '--apps', writeAppsFixture(dir, [app])]);
  assert.ok(read(out, 'index.html').includes('<div class="card-title">No subtitle here</div>'));

  // Stamped card: the whole title is the name beside the icon, no subtitle line.
  const stampedDir = path.join(dir, 'stamped');
  mkdirSync(stampedDir);
  const stampedOut = path.join(dir, 'stamped-out');
  buildOk(t, ['--out', stampedOut, '--apps', writeAppsFixture(stampedDir, [stampedApp])]);
  const card = cardHtml(read(stampedOut, 'index.html'), esc(stampedApp.url));
  assert.match(card, /<div class="stamp-title"><div class="card-icon">[\s\S]*?<\/div><span class="t-name">No subtitle here<\/span><\/div>\n          <\/div>/);
  assert.ok(!card.includes('t-sub'));
  assert.deepEqual(cardsOf(read(stampedOut, 'index.html')).map(c => c.title), ['No subtitle here']);
});

test('Field Notes on a private tile never reach the public page or tiles.json', t => {
  const dir = tempDir(t);
  const out = path.join(dir, 'out');
  const secret = { ...SECRET, fieldNotes: { title: 'Zq7x note: hidden', summary: 'zq7x summary', lesson: 'zq7x lesson' } };
  buildOk(t, ['--out', out, '--target', 'oaks', '--apps', writeAppsFixture(dir, [...readApps().apps, secret])]);
  assert.ok(!read(out, 'index.html').includes('zq7x'));
  const tile = JSON.parse(read(out, 'private/tiles.json')).tiles.find(x => x.id === SECRET.id);
  assert.deepEqual(Object.keys(tile).sort(), ['description', 'icon', 'id', 'name', 'repo', 'status', 'tags', 'url']);
});

test('public grid is two columns, one on phones; lesson is a pull quote; private grid unchanged', t => {
  const out = tempDir(t);
  buildOk(t, ['--out', out]);
  const html = read(out, 'index.html');
  const css = html.match(/<style>([\s\S]*?)<\/style>/)[1];
  assert.match(css, /\.grid \{\s*display: grid;\s*grid-template-columns: repeat\(auto-fill, minmax\(260px, 1fr\)\);/, 'base grid unchanged');
  assert.match(css, /\.public-apps \.grid \{ grid-template-columns: repeat\(2, minmax\(0, 1fr\)\); \}/);
  assert.match(css, /@media \(max-width: 820px\) \{\s*\.public-apps \.grid \{ grid-template-columns: 1fr; \}/);
  const lesson = css.match(/\.card-lesson \{([^}]*)\}/)[1];
  assert.match(lesson, /margin: auto 0 0;/);
  assert.match(lesson, /background: transparent;/);
  assert.match(lesson, /border-left: 3px solid var\(--amber\);/);
  assert.match(lesson, /border-radius: 0;/);
  assert.match(lesson, /padding: \.1rem 0 \.1rem 1rem;/);
  assert.match(css, /\.card-lesson-text \{[^}]*font-style: italic;/);
  assert.match(css, /\.card-lesson-label \{[^}]*color: var\(--amber\);[^}]*\}/);
  assert.match(css, /\.card-title \.t-sub \{ color: var\(--violet-h\); font-weight: 500; \}/);
  // Header: icon and name on row 1, subtitle alone on row 2 across the card.
  assert.match(css, /\.public-apps \.card \{[^}]*display: grid;[^}]*grid-template-columns: 52px minmax\(0, 1fr\);/);
  assert.match(css, /\.public-apps \.card-icon \{[^}]*grid-column: 1; grid-row: 1;/);
  assert.match(css, /\.public-apps \.card-title \{[^}]*grid-column: 2;[^}]*grid-row: 1;[^}]*align-self: center;[^}]*overflow-wrap: anywhere;/);
  assert.match(css, /\.public-apps \.card-title:has\(> \.t-sub\) \{ display: contents; \}/);
  assert.match(css, /\.public-apps \.card-title \.t-name \{ grid-column: 2; grid-row: 1; align-self: center;/);
  assert.match(css, /\.public-apps \.card-title \.t-sub \{ grid-column: 1 \/ -1; grid-row: 2;/);
  // Preview stamp: heading left, stamp right, both top-aligned in row 1;
  // 132x88 on desktop, 104x74 at max-width 820px, hidden at max-width 600px
  // (one full-width column, no leftover gap).
  assert.match(css, /\.public-apps \.card\.stamped \{ grid-template-columns: minmax\(0, 1fr\) 132px;[^}]*column-gap: 1\.25rem;/);
  assert.match(css, /\.public-apps \.card\.stamped \.thumb \{ grid-column: 2; grid-row: 1;[^}]*width: 132px; height: 88px;[^}]*border-radius: 8px; overflow: hidden;[^}]*align-self: start;/);
  assert.match(css, /\.public-apps \.card\.stamped \.thumb img \{[^}]*object-fit: cover; object-position: top left; \}/);
  assert.match(css, /\.public-apps \.card\.stamped \.stamp-head \{ grid-column: 1; grid-row: 1; align-self: start;/);
  assert.ok(!/\.public-apps \.card\.stamped \.(?:thumb|stamp-head) \{[^}]*align-self: center/.test(css), 'stamp and heading are not centered');
  assert.match(css, /\.public-apps \.card\.stamped \.card-icon \{ flex: 0 0 36px; width: 36px; height: 36px;/);
  assert.match(css, /\.public-apps \.card\.stamped \.stamp-head \.t-sub \{ color: var\(--violet-h\);/);
  for (const k of ['card-desc', 'card-lesson', 'card-footer']) {
    assert.match(css, new RegExp(`\\.public-apps \\.card\\.stamped \\.${k} \\{ grid-column: 1 \\/ -1;`), `${k} runs full width`);
  }
  assert.match(css, /@media \(max-width: 820px\) \{\s*\.public-apps \.card\.stamped \{ grid-template-columns: minmax\(0, 1fr\) 104px; \}\s*\.public-apps \.card\.stamped \.thumb \{ width: 104px; height: 74px; \}/);
  assert.match(css, /@media \(max-width: 600px\) \{\s*\.public-apps \.card\.stamped \{ grid-template-columns: minmax\(0, 1fr\); column-gap: 0; \}\s*\.public-apps \.card\.stamped \.thumb \{ display: none; \}/, 'phones hide the stamp; heading uses the full width');
  assert.ok(!/\.public-apps \.card\.stamped \.thumb \{[^}]*width: (?:[0-9]|[1-9][0-9]|10[0-3])px/.test(css), 'no stamp smaller than 104px wide');
  assert.match(css, /@media \(max-width: 600px\) \{[^@]*\.public-apps \.card\.stamped \.card-icon \{[^}]*width: 28px; height: 28px;/);
  assert.match(css, /\.public-apps \.card\.stamped \.card-desc \{ grid-column: 1 \/ -1; grid-row: 2; margin-top: 1rem; \}/, 'space above the story');
  assert.ok(!/\.private-apps \.grid/.test(css), 'no private grid override');
  assert.ok(!/\.private-apps \.card/.test(css), 'no private card override');
});
