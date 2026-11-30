# Flock app search proxy + images in app model calls (lane F)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let a marketplace app search hotels, flights and the web through Flock with Flock's own keys (the user sets up nothing, every call is metered in their usage), and let an app send room photos to its balanced-tier model call.

**Architecture:** The keys live in FWS, beside the Flock model gateway: a Flock already authenticates there with its linked model key (`Authorization: Bearer fk_live_…`, `modelKeyGuard`), and FWS already admits, charges credits (`creditStatus` / `debit` / `addDailySpend`) and records usage (`recordUsage`) per account. New FWS routes `POST /v1/search/:kind` call Parallel (Hotels, Flights, Places, Search; amended 2026-11-23: Parallel only), normalise the answer into Flock's own shapes (so a provider swap never needs a Flock release), charge a fixed credit price per call and record it. The Flock server adds `POST /apps/:appId/search/:kind` (app token, manifest `"search": true`, a per-app daily budget counted from the local ledger, a local ledger row booked as the app), forwarding to FWS; the app SDK gets `platform.search.*`. Separately, `AppModelRequest` takes `images`, fetched server-side and sent as image content only to models that see images.

**Tech Stack:** Flock server (Bun, Hono, SQLite cost.db ledger), app SDK (`flock-app/server/src/app-sdk`), FWS (Fastify, Mongoose, vitest), Parallel (`POST https://api.parallel.ai/v1/hotels/search`, `/v1/flights/search`, `/v1/places/search`, `/v1/search`; header `x-api-key`).

**Spec:** `docs/specs/2026-11-23-trip-planner-design.md` (decisions: "Search APIs are paid by Flock: one Flock-held key … metered in the user's usage like app model calls. Users set up nothing."; ranking looks at room photos on the balanced tier because the cheap tier is text-only).

**Where to build:** new worktree `~/Developer/flock-trip-search` on new branch `feat/app-search-proxy` **off `feat/interview-runner`** (the app model endpoint, `app-model.ts`, exists only there; it is contained in `feat/interview-sim` at `~/Developer/flock-sim`). PR to `stage` after `feat/interview-runner` lands, and only after the owner has tested it live.

## Global Constraints

- Search key: `PARALLEL_API_KEY` only, in FWS's environment. Never in the Flock server, an app, a log line or a response. Missing → 503 `search_unavailable`.
- Provider: **Parallel only** (owner, 2026-11-23). SerpApi and Exa are dropped; there is no hotel-details-by-token kind.
- Charged price per call (FWS config `search.priceCredits`): `hotels` 10, `flights` 10, `places` 5, `web` 5 credits (1 credit ≈ $0.001; Parallel lists Hotels/Flights $5/1k, Places/Search $1–5/1k). **Placeholders, owner to confirm.** A call whose upstream fails is not charged.
- FWS admission for search: its own per-key minute (`search.requestsPerMinute`, 60, counted apart from the chats' `limits.requestsPerMinute`), then the gateway's credits balance > 0 (else 402 `out_of_credits`) and account daily cap (else 429).
- Flock per-app limits: `APP_SEARCH_DAILY_CALLS = 200` attempts per app per local day, counted from the ledger; `rateLimit("app-search:<appId>", 30)` per minute.
- Ledger rows for search: `source "app"`, `sourceRef` app id, `asset "app:<pkg>"`, `agentId` = paired agent, `provider "flock-search"`, `model "search:<kind>"`, all tokens 0, `cost_usd 0`, `outcome` ok/error. `countAppModelRows` must not count them.
- Normalised money is in `currency` as Parallel lists it (requests default `"INR"`). Dates `YYYY-MM-DD`; date-times local `YYYY-MM-DDTHH:MM`.
- Ratings are Parallel **tiers** (`fair | good | great | excellent`), never a number: the trip planner's numeric bars (Booking 8+, Airbnb 4.7) are read later from the finalists' seller pages in `offers`.
- Images in model calls: only on tier `balanced`; at most 12; `https:` only; each fetched through the SSRF guard (`private-address.ts` / `mcp-guarded-fetch.ts` pattern), `redirect: "error"`, ≤ 5 MB, content type `image/jpeg|png|webp|gif`, 10 s each; sent base64 as image content. An image that fails to fetch is dropped; if all fail → `bad_request`.
- Never run the full server suite. Server tests: one file at a time, `FLOCK_HOME` under `$TMPDIR` (scratch), private tmux socket (`TMUX_TMPDIR` set to a scratch dir); delete the scratch home after.
- No PR before the owner tests. The live check runs on a second local FWS, not staging (owner, 2026-11-23).

## Review Focus

1. **The Flock is not signed in to FWS** (no linked model key): the search route answers `not_linked` with a plain message; nothing is sent. → Task 3 test `refuses when the Flock is not linked`.
2. **Parallel answers an error** (a 422 validation error, a 5xx, or a 200 with `type: "error"`): no charge; 422 → `bad_request`, else `upstream_unavailable`; no results is an empty `options` list, never a 500. → Task 1 test `a parallel error is an upstream failure…`, Task 2 test `upstream failure is not charged`.
3. **Search rows eating the model budget**: an app that searched 300 times can still make model calls. → Task 3 test `search rows do not count as model calls`.
4. **An image URL that points inside the network** (`https://10.0.0.5/x.jpg`, a redirect to localhost): refused, never fetched. → Task 5 test `private image hosts are refused`.
5. **Images sent while the owner's balanced tier is the Claude subscription CLI** (it takes no images): the call goes to a candidate that sees images, else `unavailable` "no model that can see images"; never images silently dropped. → Task 5 tests `images skip candidates that cannot see them`, `no vision candidate is unavailable`.

---

### Task 1: FWS search providers and normalised shapes

**Files:**
- Create: `flock-web-services/src/modules/search/types.ts`, `parallel.ts`, `providers.ts`
- Create: `flock-web-services/src/__tests__/search-providers.test.ts`, fixtures `flock-web-services/src/__tests__/fixtures/parallel-hotels.json`, `parallel-flights.json`, `parallel-places.json`, `parallel-search.json` (shaped from Parallel's OpenAPI schemas, no keys)

**Interfaces:** (amended 2026-11-23: Parallel only; `serpapi.ts`/`exa.ts` replaced by `parallel.ts`)
- Produces (`types.ts`; the Flock SDK copies these exactly in Task 4):
  - `RatingTier = "fair" | "good" | "great" | "excellent"`; `PropertyType = "hotel" | "vacation_rental"`
  - `HotelsRequest = { location: string; check_in_date: string; check_out_date: string; adults: number; children_ages?: number[]; rooms?: number; min_price?: number; max_price?: number /* nightly */; free_cancellation?: boolean; property_types?: PropertyType[]; currency?: string /* default INR */; max_results?: number /* ≤ 40 */ }`
  - `HotelOffer = { seller?: string; url?: string; price_per_night?: number; total_price?: number; currency: string; free_cancellation?: boolean }`
  - `HotelOption = { name: string; property_type: PropertyType; address?: string; lat?: number; lng?: number; hotel_class?: number; rating_tier?: RatingTier; images: string[]; price_per_night?: number; total_price?: number; currency: string; free_cancellation?: boolean; amenities: string[]; check_in_time?: string; url: string; url_kind: "property_website" | "booking_page"; offers: HotelOffer[] }`; `HotelsResult = { options: HotelOption[] }`
  - `FlightsRequest = { origins: string[]; destinations: string[] /* IATA, 1-7 */; departure_date: string; return_date?: string; adults: number; children?: number; cabin?: "economy" | "premium_economy" | "business" | "first"; max_stops?: 0 | 1 | 2; max_price?: number /* total */; currency?: string; sort?: "best" | "price" | "duration" | "departure_time" | "arrival_time"; max_results?: number /* ≤ 20 */ }`
  - `FlightSegment = { airline; flight_number; from; to; depart_at; arrive_at; duration_min?; aircraft?; cabin?; overnight: boolean }`; `FlightLeg = { from; to; depart_at; arrive_at; duration_min?; stops: number; segments: FlightSegment[]; layovers: { airport; duration_min?; overnight }[] }`; `FlightOption = { url: string /* airline booking page */; price?: number; currency: string; outbound: FlightLeg; inbound?: FlightLeg }`; `FlightsResult = { options: FlightOption[] }`
  - `PlacesRequest = { query: string; location?: string; lat?: number; lng?: number /* location or lat+lng */; max_distance_km?: number /* ≤ 200 */; max_results?: number /* ≤ 20 */ }`
  - `PlaceOption = { name: string; address?: string; lat?: number; lng?: number; rating?: RatingTier; price_level?: number /* 1-4 */; opening_hours?: Partial<Record<weekday, { opens; closes }[]>>; url?: string; distance_km?: number }`; `PlacesResult = { options: PlaceOption[] }`
  - `WebRequest = { objective?: string /* goal-style sentence */; search_queries?: string[] /* 1-3 short keyword queries */; query?: string /* used as the one search query, under a generic objective */; num?: number /* ≤ 10 */; include_domains?: string[]; recency_days?: number }`
  - `WebResult = { results: { title: string; url: string; snippet: string; published?: string }[] }`
  - `type SearchKind = "hotels" | "flights" | "places" | "web"` (no `hotel` details kind: finalists' details come from their seller pages)
  - `interface SearchProviders { hotels; flights; places; web }`; `createSearchProviders(env: { parallelApiKey?: string }, fetchImpl?: typeof fetch): SearchProviders`.
  - Errors: `class SearchUpstreamError extends Error { kind: "unavailable" | "bad_request" | "not_configured" }`.
  - `parseSearchRequest(kind: SearchKind, body: unknown): HotelsRequest | FlightsRequest | PlacesRequest | WebRequest | string` (string = what is wrong, plain words).
- Parallel mapping: hotels → `/v1/hotels/search` (`latitude`/`longitude` → `lat`/`lng`, `rating` → `rating_tier`, `max_results` → `advanced_settings.max_results`); flights → `/v1/flights/search` (`"YYYY-MM-DD HH:MM"` → `YYYY-MM-DDTHH:MM`, minutes → `duration_min`); places → `/v1/places/search` (`lat`/`lng` → `latitude`/`longitude`); web → `/v1/search` `{ objective, search_queries, advanced_settings: { max_results, source_policy: { include_domains, after_date } } }`, never the raw question as both objective and only query (Parallel's documented pitfall). Nulls are left out.
- HTTP 422 → `SearchUpstreamError("bad_request")`; other non-2xx or a body with `type: "error"`/`error` → `"unavailable"`; empty `results` → an empty list. 30 s timeout each.

- [ ] **Step 1: Write `search-providers.test.ts`** with a fake fetch serving the fixtures: `maps google hotels properties` (first option's name, price_per_night, rating, lat/lng, ≥1 image, property_token from the fixture); `asks serpapi with the mapped params` (URL has `engine=google_hotels`, `check_in_date`, `currency=INR`, `rating=8` for `min_rating: 4`, no key in any thrown message); `maps hotel details prices by site`; `maps flights best then other` (legs times as `YYYY-MM-DDTHH:MM`, durations in minutes); `maps exa results`; `serpapi error body is not a result` (throws `SearchUpstreamError` kind unavailable); `no results is an empty list`; `missing key is not_configured`; `parse refuses a hotels request without dates` (string mentions check_in); `parse caps web num at 10`.
- [ ] **Step 2: Run** `cd flock-web-services && npx vitest run src/__tests__/search-providers.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the four files.
- [ ] **Step 4: Run** again. Expected: PASS.
- [ ] **Step 5: Commit** `feat(fws): search providers for apps (SerpApi hotels/flights, Exa web)`.

### Task 2: FWS `/v1/search/:kind`, charged and recorded

**Files:**
- Create: `flock-web-services/src/modules/search/search.routes.ts`, `flock-web-services/src/__tests__/search-routes.test.ts`
- Modify: `flock-web-services/src/modules/model/flock-model.config.ts` (add `search: { priceCredits: { hotels: 10, flights: 10, places: 5, web: 5 }, requestsPerMinute: 60 }`, placeholder prices), `flock-web-services/src/modules/gateway/gateway.routes.ts` (export `admit` and `refuse` unchanged, for reuse), `flock-web-services/src/app.ts` (register after `gatewayRoutes`)

**Interfaces:**
- Consumes: Task 1; `modelKeyGuard`, `admit`, `debit`, `addDailySpend`, `recordUsage`, `MICRO_PER_CREDIT`.
- Produces: `POST /v1/search/:kind` (`kind` ∈ SearchKind), `onRequest: [modelKeyGuard]`, body = the request type. Answers: 200 `{ data: <Result> }`; 400 `{ code: "bad_request", message }`; 401/402/429 as the gateway; 502 `{ code: "upstream_unavailable" }`; 503 `{ code: "search_unavailable" }` (key not configured). Optional header `x-flock-app` (the app id) recorded as `task: "app-search:<appId>"`.
- Charge only after a successful upstream answer: `cost = priceCredits[kind] * MICRO_PER_CREDIT`; `debit` + `addDailySpend`; `recordUsage({ …, virtualModel: "search:<kind>", upstreamModel: "parallel", provider: "parallel", input: 0, cachedInput: 0, cacheWrite: 0, output: 0, estimated: false, costMicro: cost, … })`. A failed upstream call is recorded with `costMicro: 0`, `status: 502`.
- Never log request bodies, queries or upstream text (same rule as the gateway's `errorFields`).

- [ ] **Step 1: Write `search-routes.test.ts`** with the same app/Mongo setup as `src/__tests__/gateway.test.ts` and a fake `SearchProviders`: `refuses without a model key` (401); `charges and records a hotels search` (200, balance down by 40 credits, one usage record `virtualModel "search:hotels"`); `upstream failure is not charged` (502, balance unchanged, record costMicro 0); `out of credits is 402 before calling upstream` (fake not called); `bad body is 400 with a message`; `unknown kind is 404`; `missing key is 503 search_unavailable`; `query text is never logged` (capture logger, query string absent).
- [ ] **Step 2: Run** `npx vitest run src/__tests__/search-routes.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the route, config and registration.
- [ ] **Step 4: Run** it, then `npx vitest run src/__tests__/gateway.test.ts` (the exports did not change behaviour). Expected: PASS both.
- [ ] **Step 5: Commit** `feat(fws): /v1/search for apps, charged in Flock credits`.

### Task 3: Flock server `POST /apps/:appId/search/:kind`

**Files:**
- Create: `flock-app/server/src/app-search.ts`, `flock-app/server/tests/app-search-route.test.ts`
- Modify: `flock-app/server/src/routes/app-agent.ts` (route beside `/apps/:appId/model`), `flock-app/server/src/app-manifest-config.ts` (`appDeclaresSearch(appId): boolean`, same shape as `appDeclaresModel`), `flock-app/server/src/usage-ledger.ts` (`countAppModelRows` adds `AND model NOT LIKE 'search:%'`; new `countAppSearchRows(appId, since)` = the same with `model LIKE 'search:%'`)

**Interfaces:**
- Consumes: `requireAppToken`, `rateLimit`, `getClientIp`, `linkedModelKey()`, `flockGatewayUrl()`, `recordUsage`, the origin logic of `app-model.ts` `realDeps.originOf` (extract it to a shared `appUsageOrigin(appId)` in `app-model.ts` and reuse).
- Produces: `runAppSearch(appId: string, kind: string, body: unknown, signal?: AbortSignal): Promise<AppSearchResult>`, `AppSearchResult = { ok: true; data: unknown } | { ok: false; code: AppSearchCode; message: string }`, `AppSearchCode = "not_declared" | "daily_budget" | "out_of_credits" | "rate_limited" | "upstream_unavailable" | "not_linked" | "unavailable" | "bad_request"`; deps seam `_setAppSearchDepsForTesting` like `app-model.ts`. Route answers `r` or `{ ok:false, code, message, error: code, error_code: code }` with statuses 403 / 429 / 402 / 429 / 502 / 409 / 503 / 400; embed token → `not_declared`.
- Forward: `POST <flockGatewayUrl()>/v1/search/<kind>`, headers `Authorization: Bearer <linkedModelKey()>`, `x-flock-app: <appId>`, 60 s timeout. FWS 402 → `out_of_credits`, 429 → `rate_limited` (daily cap included), 502/503 → `upstream_unavailable`, 400 → `bad_request` with FWS's message. Kind not in SearchKind → `bad_request` without forwarding.
- Every attempt that reached FWS books one ledger row (Global Constraints values; `outcome "error"` on failure).

- [ ] **Step 1: Write `app-search-route.test.ts`** (pattern of `tests/app-model-route.test.ts`, deps faked): `refuses an app that does not declare search`; `refuses when the Flock is not linked` (code `not_linked`, message `Sign in to Flock to search from apps.`); `forwards with the model key and app id` (fake fetch sees URL `/v1/search/hotels`, bearer, `x-flock-app`); `maps fws 402 to out_of_credits`; `daily budget stops the 201st call`; `books one app ledger row per attempt` (provider `flock-search`, model `search:hotels`, agent = paired agent); `search rows do not count as model calls` (`countAppModelRows` unchanged after 3 search rows); `unknown kind is bad_request and not forwarded`.
- [ ] **Step 2: Run** `cd flock-app/server && FLOCK_HOME=$(mktemp -d) TMUX_TMPDIR=$(mktemp -d) bun test tests/app-search-route.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** it and `tests/app-model-route.test.ts`. Expected: PASS both. Remove the scratch dirs.
- [ ] **Step 5: Commit** `feat(apps): search through Flock for apps that declare it`.

### Task 4: SDK `platform.search`

**Files:**
- Modify: `flock-app/server/src/app-sdk/context.ts` (types + `search` beside `model`), `flock-app/server/src/app-sdk/index.ts` (export types), `flock-app/server/src/app-sdk/README.md` (one section)
- Create: `flock-app/server/tests/app-sdk-search.test.ts`

**Interfaces:**
- Produces on the platform context (optional property, like `model`):
  ```ts
  search?: {
    hotels(req: HotelsRequest): Promise<SearchResult<HotelsResult>>;
    flights(req: FlightsRequest): Promise<SearchResult<FlightsResult>>;
    places(req: PlacesRequest): Promise<SearchResult<PlacesResult>>;
    web(req: WebRequest): Promise<SearchResult<WebResult>>;
  }
  type SearchResult<T> = { ok: true; data: T } | { ok: false; code: SearchErrorCode; message: string };
  type SearchErrorCode = "not_declared" | "daily_budget" | "out_of_credits" | "rate_limited" | "upstream_unavailable" | "not_linked" | "unavailable" | "bad_request";
  ```
  Request/option types copied verbatim from Task 1. Transport: `POST ${base}/search/<kind>`, wait 75 s; unpaired → `unavailable` "this app is not paired with Flock"; 404 → `unavailable` "this Flock has no search for apps"; known codes passed through.
- Manifest field: `"search": true` (documented in the README section beside `"model": true`).

- [ ] **Step 1: Write `app-sdk-search.test.ts`** (pattern of `app-sdk-routines.test.ts` with a fake transport): `hotels posts to the search route`; `passes known codes through`; `older flock is unavailable`; `unpaired app is unavailable`.
- [ ] **Step 2: Run** `FLOCK_HOME=$(mktemp -d) bun test tests/app-sdk-search.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(app-sdk): platform.search for hotels, flights and the web`.

### Task 5: Images in app model calls

**Files:**
- Modify: `flock-app/server/src/providers/types.ts` (`ProviderMessage.content: string | ProviderContentPart[]`, `ProviderContentPart = { type: "text"; text: string } | { type: "image"; mediaType: string; dataBase64: string }`), `providers/custom-openai.ts` (parts → OpenAI `[{type:"text"},{type:"image_url", image_url:{url:"data:<mediaType>;base64,<data>"}}]`), `providers/anthropic.ts` (parts → `{type:"image", source:{type:"base64", media_type, data}}`), every other `content` consumer keeps working with a `textOf(content)` helper (string parts joined) so non-vision providers never see parts, `internal-llm.ts` (`InternalLLMRequest.images?: { mediaType: string; dataBase64: string }[]`; when present: skip `claude-native`/bedrock/vertex candidates and SDK providers whose `capabilities.vision` is false (Flock provider: `flockTierSeesImages(model)`); none left → `InternalLLMError("no_provider", "no model that can see images")`; send `[text, ...images]` as the user content), `app-model.ts` (`AppModelRequest.images?: { url: string }[]`; `parseAppModelRequest`: fast tier with images → `"images need tier balanced"`, > 12 → `"at most 12 images"`, non-https → `"images must be https URLs"`; `runAppModel` fetches them via a guarded fetch before calling; `no_provider` with images → `unavailable` with that message), `app-sdk/context.ts` (`ModelRequest.images?: { url: string }[]`, doc: balanced only)
- Create: `flock-app/server/src/app-model-images.ts` (`fetchModelImages(urls: string[], fetchImpl: GuardedFetch): Promise<{ images: { mediaType: string; dataBase64: string }[]; dropped: string[] }>`), `flock-app/server/tests/app-model-images.test.ts`

**Interfaces:**
- Consumes: `createGuardedFetch` with `isPrivateAddress`-based `assertAllowed` (same as MCP), `redirect: "error"`.
- Produces: the request fields above; behaviour per Global Constraints.

- [ ] **Step 1: Write `app-model-images.test.ts`**: `fast tier with images is bad_request`; `more than 12 images is bad_request`; `http image urls are bad_request`; `private image hosts are refused` (`https://10.0.0.5/a.jpg` and a host resolving to 127.0.0.1 never reach the fake fetch; dropped); `oversized and non-image answers are dropped`; `all images failing is bad_request`; `images reach the provider as image parts` (fake `deps.call` sees `images` with base64 + media type); `images skip candidates that cannot see them` (candidate list with claude-native first and Flock balanced second → Flock used); `no vision candidate is unavailable` (message `no model that can see images`); `text-only calls are unchanged` (existing request shape, no `images`, provider gets a plain string).
- [ ] **Step 2: Run** `FLOCK_HOME=$(mktemp -d) bun test tests/app-model-images.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** it plus `tests/app-model-route.test.ts` and `tests/internal-llm-reasoning-only.test.ts`. Expected: PASS all three.
- [ ] **Step 5: Commit** `feat(apps): app model calls can look at images on the balanced tier`.

### Task 6: Live check on local FWS

- [ ] **Step 1:** The owner adds `PARALLEL_API_KEY` to `~/Developer/flock-trip-search/flock-web-services/.env` (copied from the main checkout's `flock-web-services/.env`); never print or commit them.
- [ ] **Step 2:** Run this worktree's FWS as a SECOND local FWS on its own port (not 35627, which other instances use) with its own Redis db number (memory: fake-WhatsApp stacks need own Redis db), same local Mongo. Never stop or restart the FWS already on 35627.
- [ ] **Step 3:** Start a scratch Flock from this worktree pointed at that FWS, on a port the owner names; never restart an instance with live chats.
- [ ] **Step 4:** From a scratch kit app declaring `"search": true, "model": true`: one `hotels` search (Munnar, two nights, 2 adults), one `flights` (BLR→COK), one `places` ("waterfalls" near Munnar), one `web` ("things to do in Munnar with kids"), one balanced model call with 3 room photo URLs from the hotels answer. Expected: data back; FWS credits down by the four search prices + the model call; 5 `app` rows in the local ledger; no key in any Flock or FWS log (`grep -r PARALLEL_API_KEY`'s value on the logs finds nothing).
- [ ] **Step 5:** Report to the owner. No PR before they test.

## Self-review notes

- Covers: Flock-held keys (FWS env only), metering (FWS credits + local ledger rows as the app), per-app daily budget, all four kinds (hotels, flights, places, web; Parallel only) with normalised shapes, images on balanced only with a vision-aware candidate filter and SSRF guard.
- Names used across tasks: `SearchKind`, `HotelsRequest`/`HotelsResult`/`HotelOption`, `HotelRequest`/`HotelDetails`, `FlightsRequest`/`FlightsResult`/`FlightOption`, `WebRequest`/`WebResult`, `runAppSearch`, `appDeclaresSearch`, `countAppSearchRows`, `fetchModelImages`, `platform.search.{hotels,hotel,flights,web}`.
