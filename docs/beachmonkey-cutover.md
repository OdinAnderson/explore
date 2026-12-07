# Moving Explore to beachmonkey.ai/explore

Explore stays its own repo with its own release dir on oaks. Caddy on oaks
becomes the front door for `beachmonkey.ai`: `/explore/*` is served from
Explore's releases in `/opt/explore-bm`, `/_sso/*` goes to the sign-in hub (as it
does on explore.odinz.net today), and everything else is proxied to the main
site, which GitHub Pages keeps building from `OdinVexBot/beachmonkey-ai`.

Two phases. **Phase A** puts Explore up at beachmonkey.ai/explore and leaves
explore.odinz.net exactly as it is: the new site deploys to a new dir
(`/opt/explore-bm`), the old one keeps serving `/opt/explore`. **Phase B**, once
Phase A checks out, turns `explore.odinz.net` and `explore-new.odinz.net` into
301s to `https://beachmonkey.ai/explore/`.

Not touched: `flock.odinz.net`, `dash.flock.odinz.net`, webhooks, A2A, and the
Microsoft (Entra) and Google OAuth clients. Their redirect URIs point at the hub
(`auth.odinz.net`), which does not move.

What changes, and where:

| Where | Change |
|---|---|
| This repo | build takes `--base-path /explore`; `deploy.sh` defaults to `beachmonkey.ai` + `/explore` |
| `OdinVexBot/beachmonkey-ai` | homepage teaser (WODin, Parley, `cd /explore`); later, remove `CNAME` |
| oaks `/etc/caddy` | A: new `beachmonkey.ai` site block. B: explore blocks become redirects |
| oaks `/opt` | A: new `/opt/explore-bm` (deploy.sh's new default). B: `/opt/explore` can go later |
| Sign-in hub (`auth.odinz.net`) | accept `beachmonkey.ai` as a site, next to explore |
| DNS | `beachmonkey.ai` A/AAAA from GitHub Pages to oaks; MX/TXT untouched |
| Entra, Google | nothing |

Path-based hosting puts Explore on the same origin as the main site. The gate
for private tiles is still Caddy's `forward_auth` on `/explore/private/*`, as it
is today; the main site is static and sends nothing to the hub.

Run everything on oaks unless it says devbox. `TAG` below is an example.

# Phase A: beachmonkey.ai/explore (explore.odinz.net untouched)

## 0. Look first (nothing changes)

```bash
# oaks
dig +short flock.odinz.net A; dig +short flock.odinz.net AAAA       # oaks' public IPs
dig +short beachmonkey.ai A; dig +short NS beachmonkey.ai; dig +short MX beachmonkey.ai
sudo grep -rln 'explore-new.odinz.net' /etc/caddy                    # file(s) holding the explore block
sudo awk '/explore(-new)?\.odinz\.net/,/^}/' $(sudo grep -rl 'explore-new.odinz.net' /etc/caddy)
systemctl list-units --type=service | grep -i -e auth -e edge         # the hub's unit
```

From the explore block, note two stanzas to reuse unchanged: the `handle /_sso/*`
proxy and the `forward_auth` inside `handle /private/*`.

Entra and Google: confirm nothing points at explore.odinz.net (expect only
`auth.odinz.net` URIs).

```bash
az ad app list --all --query "[?web.redirectUris[?contains(@,'odinz.net')]].{app:displayName,uris:web.redirectUris}" -o json
```

Google has no CLI for OAuth client redirect URIs: Cloud Console, APIs &
Services, Credentials, the hub's OAuth client, Authorized redirect URIs.

## 1. Back up

```bash
sudo cp -a /etc/caddy "/etc/caddy.bak-$(date +%Y%m%d-%H%M)"
readlink /opt/explore/current        # the old site's release; Phase A never touches it
```

## 2. Hub: accept beachmonkey.ai

The hub refuses return URLs and sites it does not know (no open redirect on
`rd`). Add `beachmonkey.ai` wherever `explore-new.odinz.net` / `explore.odinz.net`
are listed as allowed sites or return hosts. Leave the Microsoft and Google
settings alone.

```bash
sudo grep -rn -e 'explore-new\.odinz\.net' -e 'explore\.odinz\.net' /etc /opt 2>/dev/null | grep -v -e '^/etc/caddy' -e '^/opt/explore/'
# devbox, in the hub's repo (edge-dashboard holds edge-auth):
git grep -n -e 'explore-new.odinz.net' -e 'explore.odinz.net'
```

Restart the hub's unit after the edit. Sign-in on dash pauses for a few seconds.

## 3. Caddy: add the beachmonkey.ai site

Put this in its own file next to the explore block (or append it to the same
file). Paste the two stanzas from step 0 where marked; do not change them.

```caddy
beachmonkey.ai {
	encode zstd gzip
	header {
		Strict-Transport-Security "max-age=31536000"
		X-Content-Type-Options "nosniff"
		Referrer-Policy "strict-origin-when-cross-origin"
		-Server
	}

	# Sign-in hub endpoints Explore uses: /_sso/me, /_sso/logout, /_sso/callback.
	handle /_sso/* {
		# PASTE: the reverse_proxy lines from the explore block's /_sso/* handle
	}

	redir /explore /explore/ 308

	handle /explore/healthz {
		respond "ok" 200
	}

	# Private tile list. The hub check runs first, so it sees the full
	# /explore/private/... URL; then the file is served from the release.
	handle /explore/private/* {
		route {
			# PASTE: the forward_auth block from the explore block's /private/* handle
			uri strip_prefix /explore
			root * /opt/explore-bm/current
			file_server
		}
	}

	handle_path /explore/* {
		root * /opt/explore-bm/current
		file_server
	}

	# Everything else: the main site, still built and published by GitHub Pages
	# from OdinVexBot/beachmonkey-ai. Caddy only fronts it.
	handle {
		rewrite * /beachmonkey-ai{uri}
		reverse_proxy https://odinvexbot.github.io {
			header_up Host {upstream_hostport}
		}
	}
}

www.beachmonkey.ai {
	redir https://beachmonkey.ai{uri} 301
}
```

```bash
sudo caddy validate --config /etc/caddy/Caddyfile && sudo systemctl reload caddy
```

Drop the `www` block if `www.beachmonkey.ai` has no DNS record. Caddy can't get
the beachmonkey.ai certificate until step 4's DNS change; it keeps retrying.

## 4. Main site off its Pages custom domain, DNS to oaks

Do these back to back; the homepage is down only while DNS turns over.

```bash
# devbox, in OdinVexBot/beachmonkey-ai (merge the homepage teaser first, or after; either works)
git rm CNAME && git commit -m "Serve via oaks; drop the Pages custom domain" && git push
curl -sI https://odinvexbot.github.io/beachmonkey-ai/ | head -1      # expect 200, not a 301 to beachmonkey.ai
```

At the DNS host for beachmonkey.ai: replace the apex A records (GitHub's
185.199.108.153 to .111.153) with oaks' IPv4, and the AAAA records with oaks'
IPv6 or delete them if oaks has none. Leave MX and TXT (mail) alone.

```bash
dig +short beachmonkey.ai A                      # oaks' IP
sudo systemctl reload caddy                      # oaks: prompt a fresh certificate attempt
curl -sI https://beachmonkey.ai/ | head -1       # 200 once Caddy has the certificate
```

## 5. Deploy Explore with the /explore base path

After the explore PR is merged. From a clone on the devbox:

```bash
git switch main && git pull
TAG=v2026.12.07-1
git tag "$TAG" && git push origin "$TAG"
bash deploy/deploy.sh "$TAG"
# defaults: installs to /opt/explore-bm, builds with /explore, checks https://beachmonkey.ai/explore/VERSION
```

`/opt/explore` and explore.odinz.net are not touched.

## 6. Test at beachmonkey.ai

Run the beachmonkey.ai part of step 8 (curl and browser). explore.odinz.net
should still look and work as before. Stop here until you're happy with it.

# Phase B: retire explore.odinz.net

## 7. Caddy: explore.odinz.net and explore-new.odinz.net redirect

Replace the explore site block(s) with this. `/_sso/*` keeps proxying so a
sign-in already under way finishes; `/sw.js` retires the old service worker so
an installed copy stops showing its cached page.

```caddy
explore.odinz.net, explore-new.odinz.net {
	handle /_sso/* {
		# PASTE: the same /_sso/* reverse_proxy lines as before
	}

	handle /sw.js {
		header Content-Type "application/javascript; charset=utf-8"
		header Cache-Control "no-store"
		respond `self.addEventListener('install',function(){self.skipWaiting()});self.addEventListener('activate',function(e){e.waitUntil(self.registration.unregister().then(function(){return self.clients.matchAll()}).then(function(cs){cs.forEach(function(c){c.navigate('https://beachmonkey.ai/explore/')})}))});` 200
	}

	handle {
		redir https://beachmonkey.ai/explore{uri} 301
	}
}
```

```bash
sudo caddy validate --config /etc/caddy/Caddyfile && sudo systemctl reload caddy
```

## 8. Verify

```bash
# Explore works under the new URL (Phase A)
curl -s https://beachmonkey.ai/explore/VERSION                                       # tag=$TAG
curl -sI https://beachmonkey.ai/explore | grep -i -e '^HTTP' -e '^location'          # 308 to /explore/
curl -s https://beachmonkey.ai/explore/ | grep -c 'href="/explore/manifest.json"'    # 1
curl -s https://beachmonkey.ai/explore/manifest.json | grep start_url                # "/explore/"
curl -sI https://beachmonkey.ai/explore/icons/wodin.svg | head -1                    # 200

# Private tiles stay behind the hub
curl -s -o /dev/null -w '%{http_code}\n' -H 'Accept: application/json' https://beachmonkey.ai/explore/private/tiles.json   # 401
curl -sI https://beachmonkey.ai/explore/private/tiles.json | grep -i '^location'     # https://auth.odinz.net/login?rd=https://beachmonkey.ai/explore/private/...
curl -s -H 'Accept: application/json' https://beachmonkey.ai/_sso/me                 # {"signed_in": false, ...}

# Main site independent and linking to Explore
curl -s https://beachmonkey.ai/ | grep -c 'href="/explore/"'                         # 1 once the teaser is merged
curl -s https://beachmonkey.ai/banner.jpg -o /dev/null -w '%{http_code}\n'           # 200

# Private infrastructure unchanged
curl -s https://flock.odinz.net/healthz                                              # ok
sudo diff -r /etc/caddy.bak-* /etc/caddy | grep '^[<>]' | grep -i flock              # nothing

# Phase A only: the old site is untouched
curl -s https://explore.odinz.net/VERSION                                            # the old tag, as in step 1

# Phase B: explore.odinz.net 301s to beachmonkey.ai/explore
curl -sI https://explore.odinz.net/ | grep -i -e '^HTTP' -e '^location'            # 301, https://beachmonkey.ai/explore/
curl -sI 'https://explore-new.odinz.net/x?y=1' | grep -i '^location'                 # https://beachmonkey.ai/explore/x?y=1
```

In a browser, at https://beachmonkey.ai/explore/:

1. Pawn, Sign in with Microsoft: back on /explore/, name in the pawn, Flock
   Dashboard and Parley in Private (tagged Personal / Professional).
2. Sign out, then the same with Google.
3. Sign in on https://dash.flock.odinz.net first, then open /explore/ in a new
   tab: the silent check picks the session up.
4. Phase B: old bookmark https://explore.odinz.net/ lands on /explore/.

After Phase B has run a while, the old tree can go: `sudo rm -rf /opt/explore`.

## Rollback

The old site's files in `/opt/explore` are never changed, so rollback is
config only. Any step can be undone on its own; in full, in reverse order:

```bash
# Caddy back to the backup from step 1 (old explore blocks, no beachmonkey.ai block)
sudo rm -rf /etc/caddy && sudo cp -a /etc/caddy.bak-YYYYMMDD-HHMM /etc/caddy
sudo caddy validate --config /etc/caddy/Caddyfile && sudo systemctl reload caddy

# Main site back on GitHub Pages
git revert --no-edit HEAD && git push            # in OdinVexBot/beachmonkey-ai: restores CNAME
# DNS: apex A back to 185.199.108.153, .109.153, .110.153, .111.153 (AAAA 2606:50c0:8000::153 to 8003::153)

# Hub: remove beachmonkey.ai from the allowed sites, restart its unit
```

If `/opt/explore` was already removed, rebuild it from the old tag (its build
ignores `EXPLORE_BASE_PATH`):
`EXPLORE_DEPLOY_DIR=/opt/explore EXPLORE_HOSTNAME=explore-new.odinz.net EXPLORE_BASE_PATH= bash deploy/deploy.sh TAG_OLD`.
