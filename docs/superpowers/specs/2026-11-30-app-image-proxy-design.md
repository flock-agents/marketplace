# Outside images in apps (design write-up, 2026-11-30)

## Problem
On stage, apps don't show images hosted elsewhere (hotel photos, place photos, product images). The app page's content policy only lets it load images from itself and `data:`/`blob:` (Flock `apps.ts` ~4658: `img-src 'self' ${appPaths} data: blob:`). Every `<img src="https://…">` from search results or an agent is blocked.

## What exists today
- **Trip Planner fixes it for itself** (marketplace feat/trip-route, not on stage yet; commits 4777a8f, 2b63176, 9e3898f):
  - `apps/trip-planner/server/photos.ts` fetches each outside photo once, keeps it on disk and serves it same-origin at `./api/photo?u=<url>`. The page builds the address with `src/pages/photo.ts` `photoSrc()`.
  - Guards: every redirect hop and the resolved address are checked (no private, loopback or link-local addresses); only raster images are served (no SVG/HTML); size and time limits; a generic User-Agent; a disk cache with a cap; a 30-day cache header.
  - Map tiles work the same way (`server/tiles.ts`); the Map card write-up moves those into Flock.
- **Flock's chat** has its own server-side image fetch for chat blocks (`server/src/chat-blocks/images.ts`, where the chat's CSP is `img-src data:`).
- Other apps have nothing, so each would have to copy Trip Planner's code.

## Proposal: one image fetcher in Flock for every app
- **Route:** `GET /apps/:appId/img?u=<https url>`, same-origin to the app page (served under the app's path so the existing `img-src 'self'` covers it). Flock fetches, checks, caches and serves.
- **Guards:** move Trip Planner's photos.ts rules into Flock:
  - https only;
  - every hop and resolved address checked against private and loopback ranges;
  - raster types only (jpeg/png/webp/gif/avif), checked by magic bytes, not by header;
  - a max size per image (e.g. 5 MB) and a time limit;
  - a generic User-Agent;
  - one disk cache per Flock, keyed by URL hash, with a size cap and least-recently-used eviction;
  - a 30-day cache header.
- **Who may use it:** the app's own page (the session or app token). Per-app rate limit. It is not an open proxy for the internet: it serves only image types, and only to the app's own pages.
- **App SDK:** `imageSrc(url)` returns the relative route, the same as Trip Planner's `photoSrc`. The app UI kit's image components call it automatically for `https:` sources.
- **Chat cards:** keep or merge `chat-blocks/images.ts`, so blocks in chat and in apps share one cache and one set of guards.
- **Trip Planner:** switch photoSrc to the SDK's imageSrc and delete server/photos.ts once Flock ships this. Raise its minFlockVersion.
- **WhatsApp:** not affected (images are sent as files there already).

## Tests
- Blocked: private, loopback and IPv6-mapped addresses, and redirects to them; SVG/HTML refused; oversize refused.
- Allowed: a jpeg/png/webp served from cache on the second hit.
- Only the app's own pages can use the route; per-app rate limit.
- Port Trip Planner's photos.test.ts cases.
- The app UI kit image component rewrites an https src.

## Out of scope
Image resizing or thumbnails (later), user-uploaded images (they already go through app storage).

## Pointers
- Flock: `server/src/apps.ts` (CSP ~4658, the app proxy ~4273/4331), `server/src/chat-blocks/images.ts`.
- Marketplace: `apps/trip-planner/server/photos.ts` + photos.test.ts, `apps/trip-planner/src/pages/photo.ts`.
- Related: Map card write-up, `2026-11-30-map-card-design.md` (Flock-served tiles, same pattern).
