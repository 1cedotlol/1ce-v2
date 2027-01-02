# Site and admin on Cloudflare Workers

Stage 1 of leaving Vercel (T241): `1ce.lol` and `admin.1ce.lol` can be served by two Cloudflare Workers with the same behavior as today. Audio, downloads and covers still come from the API; serving them straight from R2 would be stage 2 and nothing here prevents it.

**Status: tested locally and published only on the trial addresses. No domain points here.** Vercel keeps serving both sites and stays as the way back, so `apps/*/vercel.json` and `apps/web/api/share.ts` must not be removed.

## How it works

| Part | What it does |
| --- | --- |
| `apps/web/vercel.json`, `apps/admin/vercel.json` | The only place where headers, redirects and forwarded addresses are written. Both hosts read them. |
| `ops/cloudflare/assets.mjs` | After the normal build, turns `vercel.json` into Cloudflare's `_headers` and `_redirects` inside `dist`. |
| `ops/cloudflare/site.ts` | What Vercel does on its own: HSTS, `308` from http, `404` for a missing `/assets/` file, the page for any other address. |
| `ops/cloudflare/web/worker.ts` | The addresses with their own answer: link previews for robots, the preview picture, `/d/:token/:beatId` and the three addresses forwarded to the API. |
| `ops/cloudflare/live-answers.json` | 84 answers recorded from the live sites on 2027-01-02 (UTC). Where Cloudflare answers differently on purpose, the entry says so in `cloudflare`. |
| `ops/cloudflare/compare.mjs` | Asks any address the same 84 questions and lists the differences. Read only. |

- **Files and known pages do not run code**, so they do not count for the free plan's 100,000 requests a day. Only shared links, `/d/…`, the forwarded addresses and unknown addresses do. A new route in `apps/web/src/main.tsx` must be added to `PAGES` in `assets.mjs`; a test fails until it is.
- The free plan gives 10 ms of CPU per request. Measured locally, in Node: about 0.2 ms for a page or a preview, 3 ms for a 900 KB preview picture. Waiting for the API does not count.
- The preview picture is drawn by the API (`GET /api/public/shared/:token/card.jpg`), because `sharp` does not run on Workers. Any failure gives the plain 1CE picture.
- Cloudflare sends pages, scripts, styles and texts without `charset=utf-8`. The generated `_headers` and, for pages that run code, `site.ts` put back the type Vercel sends. The local runtime adds a charset by itself and hides a missing one, so two tests start from the bare type. Only a published copy proves the final answer: `compare.mjs` checks pages, the main script and stylesheet, and a text file.
- Cloudflare applies `_headers` in alphabetical order, not in the order of the file, and joins two values of the same header with a comma. `assets.mjs` writes the rules in that order and takes the old value out first (`! Content-Type`).
- On `*.workers.dev` every answer carries `X-Robots-Tag: noindex, nofollow`. The rule looks at the address, so it cannot reach `1ce.lol`.
- `ops/cloudflare` has its own lockfile and is outside the pnpm workspace: Railway and Vercel do not install it.

## Build and publish

| | Site | Admin |
| --- | --- | --- |
| Worker name | `1ce-web` | `1ce-admin` |
| Build | `pnpm -C ops/cloudflare install --ignore-workspace --frozen-lockfile --ignore-scripts && pnpm -C ops/cloudflare build:web` | the same, ending in `build:admin` |
| Publish | `pnpm -C ops/cloudflare deploy:web` | `pnpm -C ops/cloudflare deploy:admin` |
| Build variables (names) | `VITE_API_URL`; optional `VITE_ADMIN_URL` | `VITE_API_URL`, `VITE_WEB_URL` |

Run both commands from the repository root. With Workers Builds also set `NODE_VERSION` to `22` and `SKIP_DEPENDENCY_INSTALL` to `1`, and leave builds of other branches off. The build always follows the lockfiles and stops if `VITE_API_URL` is not the address of the API. The Workers need no secret and no runtime variable.

The configuration has **no route and no domain**, and preview addresses are off: publishing only updates `<name>.<account>.workers.dev`. Routes are turned on and off in the Cloudflare panel. Never write them in `wrangler.jsonc`.

Check a published copy from `ops/cloudflare`:

```sh
node compare.mjs web https://1ce-web.<account>.workers.dev
node compare.mjs admin https://1ce-admin.<account>.workers.dev
```

## What the trial address cannot prove

The pages open, and headers, files, redirects, previews for robots and the forwarded addresses can all be checked there. These cannot, and must be tested right after the cutover:

| Not testable | Why |
| --- | --- |
| Sign-in, sessions, anything that reads an account, and the data of public pages | The API answers browsers from one site address (`WEB_ORIGIN`) and one admin address (`ADMIN_ORIGIN`). From any other it returns 403 (CORS). Changing that in production just for a test is not worth the risk. |
| Google sign-in | Google returns to the API, which always sends the person to `WEB_ORIGIN`. The proof of who started it is kept in the browser for the address where it began, so it never completes on another one. |
| Session cookie | It belongs to `api.1ce.lol`. From `workers.dev` it is a third-party cookie, which browsers may block. |
| Uploads | The browser sends the file straight to R2, whose CORS rules name the site's address. |
| Connecting YouTube, Instagram, TikTok and Google Drive | They return to registered addresses. |
| http to https, zone cache, fail open, certificate | They belong to the `1ce.lol` zone, not to the Worker. |

## Cutover

By **Workers route**, not Custom Domain: the DNS record keeps pointing to Vercel, which stays behind as the reserve. Do the site first and the admin on another day. Nothing below was done yet, and each step in the panel needs approval.

**Before**

1. This change is merged and the API deployed it (migration `051`).
2. Both Workers are published from the same commit that Vercel is serving, and `compare.mjs` finds no difference.
3. **Redirect Rule** in the zone: when the request is not https, the host is `1ce.lol` or `admin.1ce.lol` and the path does not start with `/.well-known/acme-challenge/`, go to the same address in https with status 308, keeping the query. Files and known pages do not run the Worker, so without this rule they would open over http, where sign-in fails. Prefer it to "Always Use HTTPS", which changes the whole zone (`covers.1ce.lol` too). It is safe to add early: Vercel already does the same.
4. **Let Vercel renew its certificates.** Add the routes `1ce.lol/.well-known/acme-challenge/*` and `admin.1ce.lol/.well-known/acme-challenge/*` with Worker **None**. Otherwise the Worker answers the renewal check, the certificate on Vercel expires (`1ce.lol` on 2027-02-08, `admin.1ce.lol` on 2027-03-06) and, with SSL in Full (strict), the way back stops working.

**Site**

1. Add the route `1ce.lol/landing/og-1200x630.jpg` to `1ce-web`. One picture, no visitor affected: it proves route, certificate and headers.
2. Add `1ce.lol/*` to `1ce-web`, with the request limit set to **fail open**, so that Vercel answers if the daily limit ends.
3. Run `node compare.mjs web https://1ce.lol`. Then by hand: sign in with e-mail and with Google, reload, play, upload, open a shared link signed out and send one in a chat to see the preview.
4. Remove the one-picture route.

**Admin**

1. Add `admin.1ce.lol/*` to `1ce-admin`, also fail open. It has no effect while the DNS record is "DNS only".
2. Turn the proxy on for `admin.1ce.lol`, without changing its target. For about 5 minutes some people still reach Vercel, which serves the same site.
3. Run `node compare.mjs admin https://admin.1ce.lol` and sign in with the two steps.

Someone with the site open during the switch may ask for a file that only the other host has. The app reloads once by itself, as after any deploy.

## Way back

- **Site:** delete the route `1ce.lol/*`. Vercel answers again within seconds. The DNS record does not change (`A 216.198.79.1`, proxied).
- **Admin:** delete the route `admin.1ce.lol/*` and set the record back to "DNS only".

The Redirect Rule and the certificate routes can stay. This only works while the Vercel projects `1ce-v2` and `1ce-admin` and their domains exist, and their certificates are valid: check those before 2027-02-08 and then monthly. Once the repository is private Vercel stops receiving new versions, so the way back leads to the last version it built. Make the repository private only after both sites have settled on Cloudflare.

## Known differences from Vercel

None changes what a person sees. All are recorded in `live-answers.json` or in the tests.

- A missing address with a file ending (`/nothing.png`) is checked again every time instead of being kept for 4 hours.
- The font licences (`/fonts/*.txt`) are kept for 4 hours, like the other files, instead of being checked every time.
- `POST` and `OPTIONS` on a file or known page answer 405 (Vercel: 405 and 204). On a page this empty answer carries the page's `Content-Type`.
- A request for part of a site file gets the whole file (200). Audio comes from the API, where partial requests work as before.
- Files have no `Content-Disposition: inline`, and a 404 has no Vercel error number.
- `/1ce-logo.png` gains the security headers that an old cached copy lacks today.
- Cloudflare may add its own Web Analytics script to pages. The site's Content-Security-Policy blocks it, leaving one line in the browser console. It can be turned off in the panel.
