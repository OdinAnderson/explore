// Runs the oaks sign-in loader against a tiny fake DOM and stub fetch.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import path from 'node:path';
import { tempDir, buildOk, read, readApps, writeAppsFixture, SECRET } from './helpers.mjs';

const PAGE = 'https://explore-new.odinz.net/catalog?x=1';

function classTokens(n) {
  const raw = [n.className, n.attributes && n.attributes.class].filter(Boolean).join(' ');
  return raw.split(/\s+/).filter(Boolean);
}

class FakeNode {
  constructor(tag) {
    this.tagName = tag;
    this.childNodes = [];
    this.attributes = {};
    this.className = '';
    this.style = {};
    this.parentNode = null;
    this._text = '';
  }
  get firstChild() { return this.childNodes[0] ?? null; }
  set textContent(v) { this.childNodes = []; this._text = String(v); }
  get textContent() { return this._text + this.childNodes.map(c => c.textContent).join(''); }
  set innerHTML(v) { throw new Error('innerHTML must not be used'); }
  setAttribute(k, v) { this.attributes[k] = String(v); }
  appendChild(c) { c.parentNode = this; this.childNodes.push(c); return c; }
  removeChild(c) { this.childNodes = this.childNodes.filter(x => x !== c); c.parentNode = null; return c; }
  insertBefore(c, ref) {
    c.parentNode = this;
    const i = this.childNodes.indexOf(ref);
    this.childNodes.splice(i < 0 ? this.childNodes.length : i, 0, c);
    return c;
  }
  *walk() { for (const c of this.childNodes) { yield c; if (c.walk) yield* c.walk(); } }
  matches(sel) {
    if (sel.startsWith('.')) return classTokens(this).includes(sel.slice(1));
    return this.tagName === sel;
  }
  querySelector(sel) {
    for (const n of this.walk()) {
      if (n.matches && n.matches(sel)) return n;
    }
    return null;
  }
  querySelectorAll(sel) {
    const out = [];
    for (const n of this.walk()) {
      if (n.matches && n.matches(sel)) out.push(n);
    }
    return out;
  }
}
class FakeText { constructor(t) { this.textContent = String(t); this.parentNode = null; } }

function catalogCard(className, id, title) {
  const card = new FakeNode('div');
  card.className = className;
  card.setAttribute('data-app-id', id);
  const titleNode = card.appendChild(new FakeNode('div'));
  titleNode.className = 'card-title';
  titleNode.textContent = title;
  return card;
}

function catalogSection(body, heading, cls) {
  const section = body.appendChild(new FakeNode('section'));
  if (cls) {
    section.className = cls;
    section.id = cls;
  }
  section.appendChild(new FakeNode('h2')).textContent = heading;
  const grid = section.appendChild(new FakeNode('div'));
  grid.className = 'grid';
  return { section, grid };
}

// Mirrors index.html: hero, a Public section, the one Private section that
// holds the placeholders, then the footer. withPrivateSection: false drops
// the Private section (and its placeholders) to exercise the fallback.
function makeDom({ withPrivateSection = true } = {}) {
  const root = new FakeNode('html');
  const body = root.appendChild(new FakeNode('body'));
  const hero = body.appendChild(new FakeNode('div'));
  hero.className = 'hero';
  const pub = catalogSection(body, '🌐 Public');
  const liveCard = pub.grid.appendChild(catalogCard('card', 'deepr', 'DeepR'));
  let privateSection = null;
  let privateGrid = null;
  let placeholders = [];
  if (withPrivateSection) {
    ({ section: privateSection, grid: privateGrid } = catalogSection(body, '🔒 Private', 'private-apps'));
    // private-placeholder is not the first class token.
    placeholders = [
      privateGrid.appendChild(catalogCard('card coming-soon private-placeholder', 'private-tool', 'Private Tool')),
      privateGrid.appendChild(catalogCard('card coming-soon private-placeholder', 'other-soon', 'Other Soon')),
    ];
  }
  const footer = body.appendChild(new FakeNode('footer'));
  return {
    hero,
    footer,
    body,
    liveCard,
    publicGrid: pub.grid,
    privateSection,
    privateGrid,
    placeholders,
    document: {
      body,
      createElement: t => new FakeNode(t),
      createElementNS: (_ns, t) => new FakeNode(t),
      createTextNode: t => new FakeText(t),
      querySelector: sel => root.querySelector(sel),
      querySelectorAll: sel => root.querySelectorAll(sel),
    },
    root,
  };
}

function jsonResponse(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: k => (k.toLowerCase() === 'content-type' ? 'application/json' : null) },
    json: async () => body,
  };
}

function loginHref(provider) {
  return 'https://auth.odinz.net/oauth/login/' + provider + '?rd=' + encodeURIComponent(PAGE);
}

function byClass(node, cls) {
  return [...node.walk()].filter(n => classTokens(n).includes(cls));
}

function pawnOf(res) {
  const header = res.body.childNodes[0];
  assert.equal(header.tagName, 'header', 'pawn sits in a header');
  assert.equal(header.className, 'explore-pawn');
  assert.equal(res.body.childNodes[1], res.hero, 'header is just above the hero');
  const pawn = header.querySelector('.id-anchor');
  assert.ok(pawn, 'pawn is in the header');
  assert.equal(pawn.tagName, 'details');
  assert.equal(pawn.attributes['data-pawn'], '');
  assert.equal(res.footer.querySelector('.sso-bar'), null, 'no footer sign-in bar');
  assert.equal([...res.footer.walk()].some(n => n.tagName === 'a' && n.href === '/private/'), false);
  return pawn;
}

function memoryStorage(initial) {
  const data = { ...(initial || {}) };
  const ops = [];
  return {
    ops,
    data,
    getItem(k) {
      ops.push(['get', k]);
      return Object.prototype.hasOwnProperty.call(data, k) ? String(data[k]) : null;
    },
    setItem(k, v) {
      ops.push(['set', k, String(v)]);
      data[k] = String(v);
    },
  };
}

// opts: makeDom options (withPrivateSection) plus href and sessionStorage
// for the silent hub check.
async function runLoader(js, fetchImpl, opts) {
  opts = opts || {};
  const dom = makeDom(opts);
  const calls = [];
  const errors = [];
  const nav = { replaced: [], states: [], stampAtHop: undefined };
  let href = opts.href || PAGE;
  let storageRef = null;
  const sandbox = {
    document: dom.document,
    location: {
      get href() { return href; },
      replace(url) {
        try {
          nav.stampAtHop = storageRef ? storageRef.getItem('edgeauth-sso-checked') : null;
        } catch (e) {
          nav.stampAtHop = null;
        }
        nav.replaced.push(String(url));
      },
    },
    history: {
      state: null,
      replaceState(_state, _title, url) {
        nav.states.push(String(url));
        href = String(url);
      },
    },
    console: { error: (...a) => errors.push(a), warn: (...a) => errors.push(a), log() {} },
    fetch: (url, init) => { calls.push({ url, opts: init }); return fetchImpl(url, init); },
  };
  if (opts.sessionStorage !== undefined) {
    storageRef = opts.sessionStorage;
    sandbox.sessionStorage = opts.sessionStorage;
  }
  vm.runInNewContext(js, sandbox);
  for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r));
  return { ...dom, calls, errors, nav, href: () => href };
}

function loader(t, apps, extraArgs = []) {
  const dir = tempDir(t);
  const out = path.join(dir, 'out');
  const args = ['--out', out, '--target', 'oaks', ...extraArgs];
  if (apps) args.push('--apps', writeAppsFixture(dir, apps));
  buildOk(t, args);
  return read(out, 'index.html').match(/<script id="explore-sso-loader">([\s\S]*?)<\/script>/)[1];
}

function assertPublicUntouched(res) {
  assert.equal(res.liveCard.style.display || '', '');
  assert.equal(res.liveCard.parentNode, res.publicGrid);
  assert.equal(res.liveCard.querySelector('.card-title').textContent, 'DeepR');
  assert.deepEqual(res.publicGrid.childNodes, [res.liveCard], 'no private tiles in Public');
}

function assertPlaceholdersVisible(res) {
  assert.ok(res.placeholders.length >= 2);
  for (const n of res.placeholders) {
    assert.equal(n.style.display || '', '');
    assert.equal(n.parentNode, res.privateGrid);
  }
  assertPublicUntouched(res);
}

function assertPlaceholdersHidden(res) {
  for (const n of res.placeholders) {
    assert.equal(n.style.display, 'none');
    assert.equal(n.parentNode, res.privateGrid);
  }
  assertPublicUntouched(res);
}

// Exactly one Private section (the page's own), headed "🔒 Private", and no
// "Sign-in Required" section heading anywhere. Returns that section.
function assertOnePrivateSection(res) {
  const sections = res.root.querySelectorAll('section');
  assert.equal(sections.length, 2, 'Public + Private only; no second Private section');
  const headings = res.root.querySelectorAll('h2').map(h => h.textContent);
  assert.deepEqual(headings, ['🌐 Public', '🔒 Private']);
  assert.equal(headings.some(h => /Sign-in Required/.test(h)), false);
  const privates = sections.filter(s => /Private/.test(s.querySelector('h2').textContent));
  assert.equal(privates.length, 1);
  assert.equal(privates[0], res.privateSection, 'the existing section is reused');
  assert.equal(res.root.querySelectorAll('.private-apps').length, 1);
  return res.privateSection;
}

// Live tiles the loader added to the Private grid (loader cards are class "card").
function privateTiles(res) {
  return res.privateGrid.childNodes.filter(n => n.className === 'card');
}

function assertNoPrivateTiles(res) {
  const section = assertOnePrivateSection(res);
  assert.deepEqual(privateTiles(res), []);
  const titles = res.root.querySelectorAll('.card-title').map(n => n.textContent);
  assert.equal(titles.includes('Flock Dashboard'), false);
  assert.equal(titles.includes('Parley'), false);
  assertPlaceholdersVisible(res);
  return section;
}

function appsWithoutPrivateTiles() {
  return readApps().apps.filter(a => !(a.visibility === 'authenticated' && a.status !== 'coming-soon'));
}

function assertSignedOutPawn(pawn) {
  assert.equal(pawn.attributes['data-state'], 'signed-out');
  const summary = pawn.querySelector('summary');
  assert.equal(summary.className, 'pawn-btn');
  assert.equal(summary.attributes['aria-label'], 'Sign in');
  assert.equal(summary.attributes['aria-expanded'], 'false');
  assert.equal(summary.attributes['aria-haspopup'], 'dialog');
  assert.equal(summary.attributes['aria-controls'], 'pawn-menu');
  assert.ok(summary.querySelector('.pawn-chip'));
  const icon = summary.querySelector('.pawn-icon');
  assert.ok(icon, 'signed-out chip is a person-outline silhouette');
  assert.equal(icon.attributes.viewBox, '0 0 24 24');
  assert.equal(icon.childNodes.length, 2, 'pawnIcon appends a circle and a path');
  const circle = icon.childNodes[0];
  const path = icon.childNodes[1];
  assert.equal(circle.tagName, 'circle');
  assert.equal(circle.attributes.cx, '12');
  assert.equal(circle.attributes.cy, '8');
  assert.equal(circle.attributes.r, '3.6');
  assert.equal(circle.attributes.fill, 'none');
  assert.equal(circle.attributes.stroke, 'currentColor');
  assert.equal(circle.attributes['stroke-width'], '1.8');
  assert.equal(path.tagName, 'path');
  assert.equal(path.attributes.d, 'M5.4 19.2c.4-3.15 3.15-5.4 6.6-5.4s6.2 2.25 6.6 5.4');
  assert.equal(path.attributes.fill, 'none');
  assert.equal(path.attributes.stroke, 'currentColor');
  assert.equal(path.attributes['stroke-width'], '1.8');
  assert.equal(path.attributes['stroke-linecap'], 'round');
  assert.equal(path.attributes['stroke-linejoin'], 'round');
  assert.ok(!path.attributes.d.includes('M22.5 9'), 'not the chess pawn');
  assert.equal(summary.querySelector('.pawn-face-filled'), null);
  assert.equal(summary.querySelector('.pawn-label'), null);
  const links = byClass(pawn, 'provider-btn');
  assert.equal(links.length, 2);
  assert.equal(links[0].tagName, 'a');
  assert.equal(links[0].textContent, 'Sign in with Microsoft');
  assert.equal(links[0].href, loginHref('microsoft'));
  assert.equal(links[1].textContent, 'Sign in with Google');
  assert.equal(links[1].href, loginHref('google'));
  assert.equal(pawn.querySelector('form'), null);
}

test('loader: signed in renders private cards with textContent and a sign-out form', async t => {
  const js = loader(t, [...readApps().apps, SECRET]);
  // The build already rejects javascript: urls; this payload checks the
  // client-side guard and escaping on their own.
  const tiles = { version: 1, tiles: [
    { ...SECRET, name: '<img src=x onerror=alert(1)>' },
    { ...SECRET, id: 'evil', url: 'javascript:alert(1)' },
  ] };
  const res = await runLoader(js, async url => {
    if (url === '/_sso/me') {
      return jsonResponse(200, {
        signed_in: true, email: 'a@example.com', name: 'Ada Lovelace',
        provider: 'microsoft', csrf: 'tok123',
      });
    }
    if (url === '/private/tiles.json') return jsonResponse(200, tiles);
    return jsonResponse(404, null);
  });
  assert.deepEqual(res.calls.map(c => c.url), ['/_sso/me', '/private/tiles.json']);
  for (const c of res.calls) {
    assert.equal(c.opts.credentials, 'same-origin');
    assert.equal(c.opts.headers.Accept, 'application/json');
  }
  const pawn = pawnOf(res);
  assert.equal(pawn.attributes['data-state'], 'signed-in');
  const summary = pawn.querySelector('summary');
  assert.equal(summary.attributes['aria-label'], 'Account menu, signed in as Ada Lovelace');
  assert.equal(summary.attributes['aria-haspopup'], 'dialog');
  assert.equal(summary.querySelector('.pawn-face-filled').textContent, 'AL');
  assert.equal(summary.querySelector('.pawn-label').textContent, 'Ada Lovelace');
  assert.equal(summary.querySelector('.pawn-icon'), null);
  assert.equal(pawn.querySelector('.account-name').textContent, 'Ada Lovelace');
  assert.equal(pawn.querySelector('.account-email').textContent, 'a@example.com');
  assert.equal(pawn.querySelector('.account-provider').textContent, 'Signed in with Microsoft');
  const form = pawn.querySelector('form');
  assert.equal(form.className, 'account-signout');
  assert.equal(form.method, 'post');
  assert.equal(form.action, '/_sso/logout');
  const csrf = form.querySelector('input');
  assert.equal(csrf.name, 'csrf');
  assert.equal(csrf.value, 'tok123');
  const btn = form.querySelector('button');
  assert.equal(btn.className, 'signout-btn');
  assert.equal(btn.type, 'submit');
  assert.equal(btn.textContent, 'Sign out');
  assert.equal(pawn.textContent.includes('everywhere'), false);
  assert.equal(/signed in to/i.test(pawn.textContent), false);
  assert.equal(res.footer.querySelector('.sso-bar'), null);

  assertOnePrivateSection(res);
  const cards = privateTiles(res);
  assert.equal(cards.length, 1, 'the javascript: tile is dropped');
  assert.equal(cards[0].querySelector('.card-title').textContent, '<img src=x onerror=alert(1)>');
  assert.equal(cards[0].querySelector('.card-link').href, SECRET.url);
  assertPlaceholdersHidden(res);
  assert.deepEqual(res.errors, []);
});

test('loader: signed out shows the pawn with hub provider links, and no private tiles', async t => {
  const js = loader(t, [...readApps().apps, SECRET]);
  const res = await runLoader(js, async () => jsonResponse(200, { signed_in: false }));
  assert.deepEqual(res.calls.map(c => c.url), ['/_sso/me']);
  assertSignedOutPawn(pawnOf(res));
  const section = assertNoPrivateTiles(res);
  assert.match(section.querySelector('h2').textContent, /Private/);
  assert.deepEqual(res.errors, []);
});

test('loader: hub missing or failing stays on the signed-out pawn', async t => {
  const js = loader(t, [...readApps().apps, SECRET]);
  const failures = [
    async () => { throw new TypeError('Failed to fetch'); },
    async () => jsonResponse(404, null),
    async () => ({ ok: true, status: 200, headers: { get: () => 'text/html' }, json: async () => { throw new SyntaxError('html'); } }),
  ];
  for (const f of failures) {
    const res = await runLoader(js, f);
    assert.deepEqual(res.errors, []);
    assertSignedOutPawn(pawnOf(res));
    assertNoPrivateTiles(res);
  }
});

test('loader: pawn stays when the build has no private tiles', async t => {
  // Drop live authenticated entries so this fixture still has HAS_PRIVATE false.
  // The real catalog's private tiles are covered separately.
  const js = loader(t, appsWithoutPrivateTiles());
  const signedOut = await runLoader(js, async () => jsonResponse(401, null));
  assert.deepEqual(signedOut.calls.map(c => c.url), ['/_sso/me']);
  assertSignedOutPawn(pawnOf(signedOut));
  assertNoPrivateTiles(signedOut);
  assert.deepEqual(signedOut.errors, []);

  const signedIn = await runLoader(js, async () => jsonResponse(200, {
    signed_in: true, email: 'a@example.com', name: 'Ada Lovelace',
    provider: 'microsoft', csrf: 'tok123',
  }));
  assert.deepEqual(signedIn.calls.map(c => c.url), ['/_sso/me'], 'no tile fetch without private tiles');
  const pawn = pawnOf(signedIn);
  assert.equal(pawn.attributes['data-state'], 'signed-in');
  assert.equal(pawn.querySelector('.pawn-face-filled').textContent, 'AL');
  assertNoPrivateTiles(signedIn);
  assert.deepEqual(signedIn.errors, []);
});

test('loader: signed in but not allowed (403) keeps the signed-in pawn and skips private tiles', async t => {
  const js = loader(t, [...readApps().apps, SECRET]);
  const res = await runLoader(js, async url => (url === '/_sso/me'
    ? jsonResponse(200, {
      signed_in: true, email: 'b@example.com', name: 'Bea Example',
      provider: 'google', csrf: 'c',
    })
    : jsonResponse(403, null)));
  const pawn = pawnOf(res);
  assert.equal(pawn.attributes['data-state'], 'signed-in');
  assert.equal(pawn.querySelector('.pawn-face-filled').textContent, 'BE');
  assert.equal(pawn.querySelector('.account-name').textContent, 'Bea Example');
  assert.equal(pawn.querySelector('.account-email').textContent, 'b@example.com');
  assert.equal(pawn.querySelector('.account-provider').textContent, 'Signed in with Google');
  assert.equal(pawn.querySelector('button').textContent, 'Sign out');
  assertNoPrivateTiles(res);
});

test('loader: initials come from the name, else the email local part', async t => {
  const js = loader(t);
  const cases = [
    [{ name: 'Ada Lovelace', email: 'x@y.z', provider: 'microsoft' }, 'AL', 'Ada Lovelace', 'Signed in with Microsoft'],
    [{ name: 'Pat', email: 'pat@example.com', provider: 'google' }, 'PA', 'Pat', 'Signed in with Google'],
    [{ name: '', email: 'ada.lovelace@example.com', provider: 'microsoft' }, 'AL', 'ada.lovelace', 'Signed in with Microsoft'],
    [{ name: '', email: 'a@example.com', provider: '' }, 'A', 'a', 'Signed in'],
  ];
  for (const [me, ini, label, via] of cases) {
    const res = await runLoader(js, async () => jsonResponse(200, { signed_in: true, csrf: 't', ...me }));
    const pawn = pawnOf(res);
    assert.equal(pawn.querySelector('.pawn-face-filled').textContent, ini);
    assert.equal(pawn.querySelector('.pawn-label').textContent, label);
    assert.equal(pawn.querySelector('.account-name').textContent, label);
    assert.equal(pawn.querySelector('.account-email').textContent, me.email);
    assert.equal(pawn.querySelector('.account-provider').textContent, via);
    assertNoPrivateTiles(res);
  }
});

test('loader: signed in with tiles.json shows Flock Dashboard and Parley and hides placeholders', async t => {
  const js = loader(t);
  const parley = {
    id: 'parley',
    name: 'Parley',
    description: 'The page where an agent hands a plan to a person and gets a structured done signal back.',
    url: 'https://github.com/BeachMonkey-AI/parley',
    repo: 'BeachMonkey-AI/parley',
    icon: { emoji: '🤝', favicon: 'never' },
    tags: ['handoff'],
    status: 'live',
  };
  const flock = {
    id: 'flock-dashboard',
    name: 'Flock Dashboard',
    description: 'Shared Flock dashboards: backlog, snapshots, and more.',
    url: 'https://dash.flock.odinz.net',
    repo: 'OdinAnderson/edge-dashboard',
    icon: { emoji: '📊', favicon: 'never' },
    tags: ['dashboard'],
    status: 'live',
  };
  const res = await runLoader(js, async url => {
    if (url === '/_sso/me') {
      return jsonResponse(200, {
        signed_in: true, email: 'a@example.com', name: 'Ada Lovelace',
        provider: 'microsoft', csrf: 'tok123',
      });
    }
    if (url === '/private/tiles.json') return jsonResponse(200, { version: 1, tiles: [flock, parley] });
    return jsonResponse(404, null);
  });
  assert.deepEqual(res.calls.map(c => c.url), ['/_sso/me', '/private/tiles.json']);
  const pawn = pawnOf(res);
  assert.equal(pawn.attributes['data-state'], 'signed-in');
  assert.equal(pawn.querySelector('.pawn-icon'), null, 'signed-in chip is initials, not the outline');
  assert.equal(pawn.querySelector('.pawn-face-filled').textContent, 'AL');
  const section = assertOnePrivateSection(res);
  assert.match(section.querySelector('h2').textContent, /Private/);
  const tilesShown = privateTiles(res);
  assert.deepEqual(tilesShown.map(n => n.querySelector('.card-title').textContent), ['Flock Dashboard', 'Parley']);
  assert.deepEqual(tilesShown.map(n => n.querySelector('.card-link').href),
    ['https://dash.flock.odinz.net', 'https://github.com/BeachMonkey-AI/parley']);
  for (const n of tilesShown) assert.equal(n.parentNode, res.privateGrid, 'tile is in the Private grid');
  assertPlaceholdersHidden(res);
  assert.deepEqual(res.errors, []);
});

test('loader: with no Private section on the page, signed-in tiles get one fallback section', async t => {
  const js = loader(t);
  const flock = {
    id: 'flock-dashboard', name: 'Flock Dashboard', description: 'd',
    url: 'https://dash.flock.odinz.net', icon: { emoji: '📊', favicon: 'never' }, status: 'live',
  };
  const res = await runLoader(js, async url => (url === '/_sso/me'
    ? jsonResponse(200, { signed_in: true, email: 'a@example.com', name: 'Ada', provider: 'google', csrf: 'c' })
    : jsonResponse(200, { version: 1, tiles: [flock] })), { withPrivateSection: false });
  const sections = res.root.querySelectorAll('section');
  assert.equal(sections.length, 2, 'Public + one fallback Private section');
  const fallback = sections[1];
  assert.equal(fallback.className, 'private-apps');
  assert.equal(fallback.querySelector('h2').textContent, '🔒 Private');
  assert.equal(res.body.childNodes[res.body.childNodes.indexOf(res.footer) - 1], fallback, 'just above the footer');
  assert.deepEqual(fallback.querySelectorAll('.card-title').map(n => n.textContent), ['Flock Dashboard']);
  assertPublicUntouched(res);
  assert.deepEqual(res.errors, []);
});

const TEN_MIN = 10 * 60 * 1000;

function silentHopUrl(rd) {
  return 'https://auth.odinz.net/login?silent=1&rd=' + encodeURIComponent(rd);
}

test('loader: signed out with no recent check hops to the hub silent login', async t => {
  const js = loader(t, [...readApps().apps, SECRET]);
  const store = memoryStorage();
  const before = Date.now();
  const res = await runLoader(js, async () => jsonResponse(200, { signed_in: false }), {
    sessionStorage: store,
  });
  const after = Date.now();
  assert.deepEqual(res.calls.map(c => c.url), ['/_sso/me']);
  assert.deepEqual(res.nav.states, []);
  assert.deepEqual(res.nav.replaced, [silentHopUrl(PAGE)]);
  assert.match(res.nav.replaced[0], /login\?silent=1/);
  assert.equal(res.nav.stampAtHop, store.data['edgeauth-sso-checked']);
  const stamped = Number(store.data['edgeauth-sso-checked']);
  assert.ok(stamped >= before && stamped <= after, 'stamp is written before the hop');
  assert.equal(store.ops[0][0], 'get');
  assert.equal(store.ops[1][0], 'set');
  assert.equal(store.ops[1][1], 'edgeauth-sso-checked');
  assertSignedOutPawn(pawnOf(res));
  assertNoPrivateTiles(res);
  assert.deepEqual(res.errors, []);
});

test('loader: a fresh edgeauth-sso-checked stamp stays signed out', async t => {
  const js = loader(t);
  const store = memoryStorage({ 'edgeauth-sso-checked': String(Date.now() - TEN_MIN + 5000) });
  const res = await runLoader(js, async () => jsonResponse(200, { signed_in: false }), {
    sessionStorage: store,
  });
  assert.deepEqual(res.nav.replaced, []);
  assert.deepEqual(res.nav.states, []);
  assert.equal(store.ops.filter(op => op[0] === 'set').length, 0);
  assertSignedOutPawn(pawnOf(res));
  assert.deepEqual(res.errors, []);
});

test('loader: a stamp 10 minutes old hops again', async t => {
  const js = loader(t);
  const store = memoryStorage({ 'edgeauth-sso-checked': String(Date.now() - TEN_MIN) });
  const res = await runLoader(js, async () => jsonResponse(200, { signed_in: false }), {
    sessionStorage: store,
  });
  assert.deepEqual(res.nav.replaced, [silentHopUrl(PAGE)]);
  assert.ok(Number(store.data['edgeauth-sso-checked']) > Date.now() - 5000);
  assertSignedOutPawn(pawnOf(res));
});

test('loader: sso=none stores the stamp, strips the parameter, and stays', async t => {
  const js = loader(t);
  const start = PAGE + '&sso=none&y=2#section';
  const cleaned = 'https://explore-new.odinz.net/catalog?x=1&y=2#section';
  const store = memoryStorage();
  const before = Date.now();
  const res = await runLoader(js, async () => jsonResponse(200, { signed_in: false }), {
    sessionStorage: store,
    href: start,
  });
  assert.deepEqual(res.nav.replaced, [], 'sso=none does not hop');
  assert.deepEqual(res.nav.states, [cleaned]);
  assert.equal(res.href(), cleaned);
  const stamped = Number(store.data['edgeauth-sso-checked']);
  assert.ok(stamped >= before && stamped <= Date.now());
  const pawn = pawnOf(res);
  assert.equal(pawn.attributes['data-state'], 'signed-out');
  assert.ok(pawn.querySelector('.pawn-icon'));
  const links = byClass(pawn, 'provider-btn');
  const rd = new URL(links[0].href).searchParams.get('rd');
  assert.equal(rd, cleaned, 'currentUrl() omits sso=none');
  assert.equal(rd.includes('sso='), false);
  assertNoPrivateTiles(res);
  assert.deepEqual(res.errors, []);
});

test('loader: sso=none still strips the URL when sessionStorage throws', async t => {
  const js = loader(t);
  const start = 'https://explore-new.odinz.net/catalog?sso=none#top';
  const store = {
    getItem() { throw new Error('blocked'); },
    setItem() { throw new Error('blocked'); },
  };
  const res = await runLoader(js, async () => jsonResponse(200, { signed_in: false }), {
    sessionStorage: store,
    href: start,
  });
  assert.deepEqual(res.nav.replaced, []);
  assert.deepEqual(res.nav.states, ['https://explore-new.odinz.net/catalog#top']);
  assert.equal(pawnOf(res).attributes['data-state'], 'signed-out');
  assert.deepEqual(res.errors, []);
});

test('loader: sessionStorage unavailable does not hop', async t => {
  const js = loader(t);
  const store = {
    getItem() { throw new Error('blocked'); },
    setItem() { throw new Error('blocked'); },
  };
  const res = await runLoader(js, async () => jsonResponse(200, { signed_in: false }), {
    sessionStorage: store,
  });
  assert.deepEqual(res.nav.replaced, []);
  assert.deepEqual(res.nav.states, []);
  assert.equal(pawnOf(res).attributes['data-state'], 'signed-out');
  assert.deepEqual(res.errors, []);
});

test('loader: setItem failure on the hop path stays signed out', async t => {
  const js = loader(t);
  const store = {
    getItem() { return null; },
    setItem() { throw new Error('quota'); },
  };
  const res = await runLoader(js, async () => jsonResponse(200, { signed_in: false }), {
    sessionStorage: store,
  });
  assert.deepEqual(res.nav.replaced, []);
  assert.equal(pawnOf(res).attributes['data-state'], 'signed-out');
  assert.deepEqual(res.errors, []);
});

test('loader: a failed /_sso/me does not hop', async t => {
  const js = loader(t, [...readApps().apps, SECRET]);
  const failures = [
    async () => { throw new TypeError('Failed to fetch'); },
    async () => jsonResponse(404, null),
    async () => jsonResponse(500, { signed_in: false }),
    async () => ({ ok: true, status: 200, headers: { get: () => 'text/html' }, json: async () => ({ signed_in: false }) }),
  ];
  for (const f of failures) {
    const store = memoryStorage();
    const res = await runLoader(js, f, { sessionStorage: store });
    assert.deepEqual(store.ops, [], 'storage is left alone when /_sso/me fails');
    assert.deepEqual(res.nav.replaced, []);
    assert.deepEqual(res.nav.states, []);
    assertSignedOutPawn(pawnOf(res));
    assert.deepEqual(res.errors, []);
  }
});

test('loader: signed in does not hop or touch the silent-check stamp', async t => {
  const js = loader(t, [...readApps().apps, SECRET]);
  const store = memoryStorage();
  const res = await runLoader(js, async url => {
    if (url === '/_sso/me') {
      return jsonResponse(200, {
        signed_in: true, email: 'a@example.com', name: 'Ada Lovelace',
        provider: 'microsoft', csrf: 'tok123',
      });
    }
    return jsonResponse(200, { version: 1, tiles: [] });
  }, { sessionStorage: store });
  assert.deepEqual(store.ops, []);
  assert.deepEqual(res.nav.replaced, []);
  assert.equal(pawnOf(res).attributes['data-state'], 'signed-in');
  assertNoPrivateTiles(res);
});

test('loader: signed in with an empty tile list keeps the one Private section and placeholders, adds no second section', async t => {
  const js = loader(t);
  const res = await runLoader(js, async url => {
    if (url === '/_sso/me') {
      return jsonResponse(200, {
        signed_in: true, email: 'a@example.com', name: 'Ada Lovelace',
        provider: 'microsoft', csrf: 'tok123',
      });
    }
    return jsonResponse(200, { version: 1, tiles: [] });
  });
  assert.deepEqual(res.calls.map(c => c.url), ['/_sso/me', '/private/tiles.json']);
  const pawn = pawnOf(res);
  assert.equal(pawn.attributes['data-state'], 'signed-in');
  assertNoPrivateTiles(res);
  assert.deepEqual(res.errors, []);
});

test('loader: signed in when no tile survives sanitization adds nothing and keeps placeholders', async t => {
  const js = loader(t);
  const res = await runLoader(js, async url => (url === '/_sso/me'
    ? jsonResponse(200, { signed_in: true, email: 'a@example.com', name: 'Ada', provider: 'google', csrf: 'c' })
    : jsonResponse(200, { version: 1, tiles: [{ ...SECRET, url: 'javascript:alert(1)' }, { name: 'no url' }] })));
  assert.deepEqual(res.calls.map(c => c.url), ['/_sso/me', '/private/tiles.json']);
  assertNoPrivateTiles(res);
  assert.deepEqual(res.errors, []);
});

test('loader: with --base-path /explore, tiles come from /explore/private/ and /_sso/ stays at the root', async t => {
  const js = loader(t, undefined, ['--base-path', '/explore']);
  const parley = {
    id: 'parley', name: 'Parley', description: 'Handoff page.',
    url: 'https://github.com/BeachMonkey-AI/parley', repo: 'BeachMonkey-AI/parley',
    icon: { emoji: '🤝', favicon: 'never' }, tags: [], status: 'live', category: 'professional',
  };
  const res = await runLoader(js, async url => {
    if (url === '/_sso/me') {
      return jsonResponse(200, {
        signed_in: true, email: 'a@example.com', name: 'Ada Lovelace',
        provider: 'google', csrf: 'tok123',
      });
    }
    if (url === '/explore/private/tiles.json') return jsonResponse(200, { version: 1, tiles: [parley] });
    return jsonResponse(404, null);
  }, { href: 'https://beachmonkey.ai/explore/' });
  assert.deepEqual(res.calls.map(c => c.url), ['/_sso/me', '/explore/private/tiles.json']);
  assert.equal(pawnOf(res).querySelector('form').action, '/_sso/logout');
  const shown = privateTiles(res);
  assert.equal(shown.length, 1);
  const tags = shown[0].querySelectorAll('.tag').map(n => n.textContent);
  assert.deepEqual(tags, ['Sign-in required', 'Professional'], 'private tile carries its group');
  assert.deepEqual(res.errors, []);
});

test('loader: a tile with no or an unknown category gets no group tag', async t => {
  const js = loader(t);
  const tile = {
    id: 'x', name: 'X', description: 'x', url: 'https://x.example/', repo: null,
    icon: { emoji: '🧪', favicon: 'never' }, tags: [], status: 'live', category: '<b>odd</b>',
  };
  const res = await runLoader(js, async url => (url === '/_sso/me'
    ? jsonResponse(200, { signed_in: true, email: 'a@example.com', name: 'A B', provider: 'google', csrf: 't' })
    : jsonResponse(200, { version: 1, tiles: [tile, { ...tile, id: 'y', category: undefined }] })));
  for (const n of privateTiles(res)) {
    assert.deepEqual(n.querySelectorAll('.tag').map(x => x.textContent), ['Sign-in required']);
  }
});
