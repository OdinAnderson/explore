#!/usr/bin/env python3
"""Re-shoot the preview stamps for Explore's public project cards.

Manual tool, not part of the build or CI. For each public, live app in
apps.json it opens the app's public URL in a desktop (1280x800) and a phone
(390x844) viewport at device scale 2, then crops each capture top-left to the
area the card's CSS shows (object-fit: cover; object-position: top left) and
encodes WebP through the browser's own canvas. No Pillow, ffmpeg or cwebp.

Outputs, per app (names come from the app's "preview" paths in apps.json, else
<id>-desktop.webp and so on):
  <id>-desktop.webp  264x176  desktop capture, for the 132x88 stamp
  <id>-tablet.webp   208x148  desktop capture, for the 104x74 stamp (601-820px)
  <id>-phone.webp    208x148  phone capture, for the 104x74 stamp (<=600px)

Only public apps are ever opened; private and sign-in tiles are skipped and
no credentials are used. A failed app keeps its existing images (each file is
written to a temp name and moved into place only after its whole set encoded)
and the script exits 1 after reporting it.

Requires Python Playwright (pip install playwright). It drives an installed
Chromium-family browser: --channel msedge or chrome, or Playwright's own
Chromium (python -m playwright install chromium), or --executable-path.

Examples:
  python scripts/capture-previews.py
  python scripts/capture-previews.py --only wodin --out /tmp/previews
  python scripts/capture-previews.py --channel msedge
  python scripts/capture-previews.py --from-raw captures/   # re-crop <id>-desktop.png / <id>-phone.png
"""
import argparse
import base64
import json
import os
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

DESKTOP = {'width': 1280, 'height': 800, 'mobile': False}
PHONE = {'width': 390, 'height': 844, 'mobile': True}
SCALE = 2

# (preview key, capture used, output width, output height). Output is 2x the
# CSS stamp size: 132x88 desktop, 104x74 tablet and phone.
OUTPUTS = [
    ('desktop', 'desktop', 264, 176),
    ('tablet', 'desktop', 208, 148),
    ('phone', 'phone', 208, 148),
]

# WODin's landing page is nearly empty; this public link opens a sample workout.
WODIN_WORKOUT_URL = (
    'https://beachmonkey-ai.github.io/WODin/#w=tZbNjttGDMdfhZhLDpW9Wn8kqfbSfCdoki52A-yhCIqxREsDj4bqkFrFCFL0IQr0UXpv36RP0lLy-gPwZpGigQ-2yNF4_uSP5Hw0nFdYW5OZjgoXTjoqvjs1iekorqiVV4XJjJXKo-DIjibp5P4o_XZ0OjeJKaygycyBbbP0nROvvkfDIzy6x3D1w1OTGNl4noXSBYRv4EV0jUlME6mMtjaZeWwZ4XHrfAF__gFXiCuYAi3hvkkMsjxtoxVHwWTml1kKtQu6q40lykWDJnuYmJxsXpnMPNFvuHDXGK3ZmN9Sf-gnFAqn27hQQmHXY3gVBOO19Qw2IkiFwMjsKMDfv_4GeI1xLZWutkvBCI7B5jkyU1wnwAQFhXsCHmV4t3OhZEA7PEbS5zG8JF8M_sY7AQpgvYcltREahznyGbjl8BOmUES3FIaa-gPZAFNOIG9ls2AGNhSQ6w5OxvAGJbocPNmCQUhFmcS0wQmb7KNRu8nMqtTMORYbcg1EbT4lhjHXWLDJfvxonC7rbKxbzUuwtS67srEe9QZZa5R3C_ADxtwx7r2MH5Sgmq6xxiAmMxfUmcSsXFBvbmPhqE9auQVB09Pqvm-JcbSIaIdgNzbHMbymUEJeWRcSCASx5Upj10cWc9LcqFZG2TsFnx4onadpYnQ7RTabpCfzNK11xZan0Hq_Jfi5855NtnN_ev8p2eqbHOq7ouiLewylnhtZgCWi5NVOtLgat5Lf0MJ5J-ut6JeuYTgBGXGjRaHAVUoKKr8NcU9qskFsQW3IFYhIbVlp6m-RviuU0yxNzfb4PDnm3Zc3PZT32IYCCyiJCoVRa2anLGLDW2WPcnHXw7432s6JBaOjOCSwF9doAjV7lQpf2Hx1BoN0Frtm8BTKW1T1f5edzg_VbK3v93S4m4reYfxqz7QBOd_rBLfhPPvPOM_gr99BSUtgkqUpRKVjgdIhhjG869vWphk47kPSVeQRGnJB-lh5Knu7EgRrasHm0lrv11ChL74I-9NsPv9i7A-p-Qr7Tr_SvrP_d999srS8QynVDqzLnWXD1d6ao0zND5n6HkU8LtD7YXbsAOvQlZX8dFBn59Rh3GsfoUTtjAL8c2tlDJfBNtsCOwMb62GsRWqQ76isZDMqJrPjNXbMPz3u3-8p9w_1vqCFzsr-vJ_XekVxBYyylfvML6hjcIFdMUzqVUBk2MzaBYlQfQZ5pbUm1vvPC57cIfiof3rcvy_4waHgl-Q9dX1fv2UsPKG4axyvNcN9a4TGhYAFCPXylp4ojuGyoig4zECvtxO9ODgBr1eGuydCms0-MxEG7z7xSxccVz1zG-Kf7yw3ndTGuL4N94eH0XhuY40Rbl7Z9dL-cYjHpUQKZW0DnEA53BKH2OiVUcdltP9OD-2RmmSdk9JGTIA1NMCCjV6X4nbW2FB45DGctz0oNRTUBVjgkjYXPv0TWFrneSim_qZ3SyxvUn6DwWS_2czSw9Detfh9__kH'
)

# Pages whose public URL is not the best first view.
URL_OVERRIDES = {'wodin': WODIN_WORKOUT_URL}

# JS run in a blank page: decode a PNG, crop top-left to the area
# object-fit: cover shows at the target aspect, downscale in halving steps for
# a clean result, and encode WebP.
ENCODE_JS = """
async ([png, w, h, quality]) => {
  const img = new Image();
  img.src = 'data:image/png;base64,' + png;
  await img.decode();
  const scale = Math.max(w / img.naturalWidth, h / img.naturalHeight);
  let sw = Math.min(img.naturalWidth, Math.round(w / scale));
  let sh = Math.min(img.naturalHeight, Math.round(h / scale));
  let src = img, sx = sw, sy = sh;
  // Halve until within 2x of the target, then one final high-quality draw.
  while (sx / 2 >= w && sy / 2 >= h) {
    const c = document.createElement('canvas');
    c.width = Math.round(sx / 2); c.height = Math.round(sy / 2);
    const g = c.getContext('2d');
    g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high';
    g.drawImage(src, 0, 0, sx, sy, 0, 0, c.width, c.height);
    src = c; sx = c.width; sy = c.height;
  }
  const out = document.createElement('canvas');
  out.width = w; out.height = h;
  const g = out.getContext('2d');
  g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high';
  g.drawImage(src, 0, 0, sx, sy, 0, 0, w, h);
  const url = out.toDataURL('image/webp', quality);
  if (!url.startsWith('data:image/webp')) throw new Error('this browser cannot encode WebP');
  return url.slice(url.indexOf(',') + 1);
}
"""


def public_apps(apps_file):
    data = json.loads(Path(apps_file).read_text(encoding='utf-8'))
    return [a for a in data['apps']
            if a.get('visibility') == 'public' and a.get('status') == 'live'
            and str(a.get('url', '')).startswith(('https://', 'http://'))]


def output_names(app):
    preview = app.get('preview') or {}
    names = {}
    for key, _, _, _ in OUTPUTS:
        p = preview.get(key)
        names[key] = p.rsplit('/', 1)[-1] if p else f"{app['id']}-{key}.webp"
    return names


def new_page(browser, vp):
    return browser.new_page(viewport={'width': vp['width'], 'height': vp['height']},
                            is_mobile=vp['mobile'], has_touch=vp['mobile'],
                            device_scale_factor=SCALE)


def run_galactic(page):
    page.locator('button.preset-btn').first.click()
    page.wait_for_timeout(500)
    page.locator('button.sim-btn').first.click()
    page.wait_for_timeout(4000)
    page.evaluate('window.scrollTo(0, 0)')
    page.wait_for_timeout(500)


def scroll_to_chart(page):
    y = page.evaluate("""(() => {
      const c = [...document.querySelectorAll('canvas, svg')].filter(e => e.getBoundingClientRect().width > 200);
      return c.length ? c[0].getBoundingClientRect().top + window.scrollY : -1;
    })()""")
    if y <= 0:
        raise RuntimeError('no chart found to scroll to')
    page.evaluate(f'window.scrollTo(0, {max(0, y - 140)})')
    page.wait_for_timeout(600)


def capture(browser, app, tag, vp):
    """One PNG screenshot (bytes) of an app in one viewport."""
    url = URL_OVERRIDES.get(app['id'], app['url'])
    page = new_page(browser, vp)
    try:
        resp = page.goto(url, wait_until='networkidle', timeout=45000)
        if resp is not None and resp.status >= 400:
            raise RuntimeError(f'HTTP {resp.status} for {url}')
        if app['id'] == 'galactic-colonization-simulator':
            # Desktop: the top of the page after a simulation run.
            # Phone: the same run, scrolled to the chart.
            run_galactic(page)
            if tag == 'phone':
                scroll_to_chart(page)
        else:
            page.wait_for_timeout(2500 if app['id'] == 'wodin' else 3000)
        return page.screenshot()
    finally:
        page.close()


def encode(enc_page, png, w, h, quality):
    b64 = base64.b64encode(png).decode('ascii')
    return base64.b64decode(enc_page.evaluate(ENCODE_JS, [b64, w, h, quality]))


def encode_set(enc_page, shots, names, quality):
    """{name: webp bytes} for one app, from {'desktop': png, 'phone': png}."""
    return {names[key]: encode(enc_page, shots[src], w, h, quality) for key, src, w, h in OUTPUTS}


def write_set(out_dir, files):
    """Write every file to a temp name first, then move them all into place."""
    out_dir.mkdir(parents=True, exist_ok=True)
    temps = []
    try:
        for name, data in files.items():
            fd, tmp = tempfile.mkstemp(prefix='.' + name + '.', dir=out_dir)
            with os.fdopen(fd, 'wb') as f:
                f.write(data)
            temps.append((tmp, out_dir / name))
        for tmp, dest in temps:
            os.replace(tmp, dest)
    finally:
        for tmp, _ in temps:
            if os.path.exists(tmp):
                os.remove(tmp)


def launch(p, channel, executable_path):
    if executable_path:
        return p.chromium.launch(executable_path=executable_path)
    if channel and channel != 'auto':
        return p.chromium.launch(channel=None if channel == 'chromium' else channel)
    errors = []
    for ch in (None, 'msedge', 'chrome'):
        try:
            return p.chromium.launch(channel=ch)
        except Exception as e:  # try the next browser
            errors.append(f"{ch or 'chromium'}: {str(e).splitlines()[0]}")
    raise RuntimeError('no browser could be launched; try --channel or --executable-path\n  '
                       + '\n  '.join(errors))


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split('\n\n')[0])
    ap.add_argument('--apps', default=str(ROOT / 'apps.json'), help='catalog to read (default: apps.json)')
    ap.add_argument('--out', default=str(ROOT / 'previews'), help='output directory (default: previews/)')
    ap.add_argument('--only', action='append', metavar='ID', help='app id to shoot; repeatable')
    ap.add_argument('--channel', default='auto', choices=['auto', 'chromium', 'msedge', 'chrome'],
                    help="browser to drive (default auto: Playwright's Chromium, then Edge, then Chrome)")
    ap.add_argument('--executable-path', help='path to a Chromium-family browser binary (overrides --channel)')
    ap.add_argument('--quality', type=float, default=0.82, help='WebP quality 0-1 (default 0.82)')
    ap.add_argument('--from-raw', metavar='DIR',
                    help='skip the browser shots; crop and encode DIR/<id>-desktop.png and DIR/<id>-phone.png')
    ap.add_argument('--keep-raw', metavar='DIR', help='also save the full PNG captures here')
    args = ap.parse_args(argv)

    try:
        from playwright.sync_api import sync_playwright
    except ImportError:
        print('capture-previews: Python Playwright is required (pip install playwright)', file=sys.stderr)
        return 2

    apps = public_apps(args.apps)
    if args.only:
        known = {a['id'] for a in apps}
        unknown = [i for i in args.only if i not in known]
        if unknown:
            print(f"capture-previews: not a public live app: {', '.join(unknown)}", file=sys.stderr)
            return 2
        apps = [a for a in apps if a['id'] in args.only]
    out_dir = Path(args.out)
    failed = []

    with sync_playwright() as p:
        browser = launch(p, args.channel, args.executable_path)
        enc_page = browser.new_page()
        enc_page.set_content('<!doctype html><title>encode</title>')
        try:
            for app in apps:
                names = output_names(app)
                try:
                    if args.from_raw:
                        raw = Path(args.from_raw)
                        shots = {tag: (raw / f"{app['id']}-{tag}.png").read_bytes() for tag in ('desktop', 'phone')}
                    else:
                        shots = {tag: capture(browser, app, tag, vp)
                                 for tag, vp in (('desktop', DESKTOP), ('phone', PHONE))}
                    if args.keep_raw:
                        keep = Path(args.keep_raw)
                        keep.mkdir(parents=True, exist_ok=True)
                        for tag, png in shots.items():
                            (keep / f"{app['id']}-{tag}.png").write_bytes(png)
                    files = encode_set(enc_page, shots, names, args.quality)
                    write_set(out_dir, files)
                    sizes = ', '.join(f'{n} {len(b)} B' for n, b in files.items())
                    print(f"ok    {app['id']}: {sizes}")
                except Exception as e:
                    failed.append(app['id'])
                    print(f"FAIL  {app['id']}: {str(e).splitlines()[0] if str(e) else type(e).__name__}"
                          ' (existing images kept)', file=sys.stderr)
        finally:
            browser.close()

    if failed:
        print(f"capture-previews: {len(failed)} failed: {', '.join(failed)}", file=sys.stderr)
        return 1
    print(f'capture-previews: wrote {len(apps)} app(s) to {out_dir}')
    return 0


if __name__ == '__main__':
    sys.exit(main())
