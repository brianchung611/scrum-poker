# Phase 2 Plan: Cloudflare Port & Launch

Phase 1 (Milestones 1–5, see [implementation-plan.md](./implementation-plan.md)) built every feature in the PRD on a Node + Express + Socket.io backend. Phase 2 makes the app safe to change (P2-1, done), then **moves it to Cloudflare's free plan** and launches it. One branch + one PR per task, in order. The workflow rules in `implementation-plan.md` still apply (sequential, wait for the user to merge, never push to `main`, screenshots for major UI changes, PR body with Summary / Notes / Test plan, add the PR link to the status table).

## Context and decisions (made with the user; don't re-litigate)

- **Audience:** the user's own team only: usually 1 room in use, 2–3 at the same time at most. **Budget: $0.**
- **Chosen architecture: all-Cloudflare on the free plan.** One Worker serves the built frontend (Workers static assets, same origin as the API), the small REST API, and a WebSocket endpoint; **one Durable Object per room** holds that room's state, speaks to its clients over hibernatable WebSockets, persists its state in its own storage, and expires itself with an alarm.
- **Why not Render + Firebase (the previous plan, superseded):** a free Render service sleeps after 15 idle minutes (≈1 min wake-up) and "might restart at any time", and rooms held in memory vanish with it. That would have needed a "waking up" UX and an optional database (the old P2-5). Durable Objects remove the problem at the root: no sleeping server, state persisted per room. The cost is a rewrite of the realtime layer, which the user accepted. (Firebase/Cloud Run and Firestore-as-backend were also rejected earlier: WebSocket connections capped at 60 min and an always-on instance needed; or a rewrite that loses the tested server logic.)
- **Socket.io is dropped.** There is no official Socket.io support on Workers (only a community package that supports WebSocket transport only, no acknowledgements, and loses rooms across hibernation). We use plain WebSockets with a tiny JSON envelope and our own reconnect logic. The event names and payload types in `packages/shared` stay the same.
- **The Node backend is replaced, not maintained in parallel.** It stays until the cutover PR (P2-4) so the app keeps working and the existing 135 tests keep guarding behavior while the new backend is built; then it is deleted.
- **Cloudflare Containers** (would run the Node server unchanged) are not on the free plan ($5/month Workers Paid), so they are not used.

**Free-plan facts this design depends on** (from Cloudflare's docs as read in this session; the pages weren't dated 2026, so **re-check them in the P2-3 spike and in `docs/deployment.md`**):
- Workers Free: **100 Workers per account**; **100,000 requests/day per account** (resets midnight UTC; beyond it requests fail with Error 1027); 10 ms CPU per invocation; 50 subrequests.
- Durable Objects on Free: SQLite-backed classes only (available since 2025-04-07); **100,000 requests/day** (HTTP, RPC, **WebSocket messages**, alarms), 13,000 GB-s/day duration, 5 GB storage; idle objects eligible for hibernation are not billed for duration; exceeding a limit makes further operations of that type fail.
- Pages (if ever used): 100 projects/account, 500 builds/month, 1 concurrent build. Workers Builds (git-connected deploys): 3,000 build minutes/month, 1 concurrent build.
- **The daily quotas are per account, not per project.** The user's other Cloudflare project shares them. Both projects fit under the 100-Worker limit, but a busy other project can use up the requests our rooms need. If that becomes a problem, the answer is the $5/month Workers Paid plan, not extra accounts.

**What the team can't do until P2-5:** nothing is deployed until then. If that wait becomes a problem, a throwaway deployment of the current Node backend elsewhere is possible but is explicitly *not* planned.

## Status

| # | Task | Branch | Status | PR |
|---|---|---|---|---|
| P2-1 | Automated tests + CI | `phase2-1-tests-ci` | ✅ Done | [#8](https://github.com/brianchung611/scrum-poker/pull/8) |
| P2-2 | Extract a pure room engine (refactor, Node still serves) | `phase2-2-room-engine` | ⬜ Next | — |
| P2-3 | Cloudflare Worker + Durable Object backend | `phase2-3-worker-backend` | ⬜ | — |
| P2-4 | Cutover: frontend on WebSockets, delete the Node backend | `phase2-4-cutover` | ⬜ | — |
| P2-5 | Deploy to Cloudflare | `phase2-5-deploy` | ⬜ | — |
| P2-6 | Abuse limits and quota safety | `phase2-6-limits` | ⬜ | — |

The old Render/Firebase tasks are gone: identity (old P2-3) is folded into P2-3, persistence (old P2-5) comes for free from Durable Objects, deployment (old P2-2) becomes P2-5, abuse limits (old P2-4) become P2-6.

Why this order: P2-2 proves the room logic can be separated from Socket.io *while the 28 existing socket integration tests still pass*, which de-risks the port. P2-3 builds the new backend next to the old one without touching the frontend. P2-4 is the single risky switch-over. P2-5 needs the user's Cloudflare account. P2-6 is tuned against the final protocol and real quota numbers.

When a task is done, update the table here (✅ + PR link) in that task's PR.

---

## P2-1: Automated tests + CI

**Goal:** every PR is built, typechecked and tested automatically, and the behaviors verified by hand so far are locked in as tests.

**Decisions**
- **Vitest** at the repo root (one `npm test`, plus per-package `test` scripts). It handles TypeScript and ESM without extra config. Pin it as a root devDependency.
- **Test layers**
  1. *shared*: `decks.ts` (`normalizeCustomCards`, `splitCustomCards`, `resolveDeck`, including `__proto__`, duplicates, length, count limits).
  2. *backend unit*: `stats.ts` (numeric-only, even/odd median, no numeric votes → nulls) and the pure `rooms.ts` logic (`castVote` rules, `revealVotes`, `resetRound` story/timer handling, `changeDeck`, `transferFacilitator`, `startTimer` validation, facilitator promotion on `removePlayer`, `expireRooms`, `toRoomState` never including votes before reveal).
  3. *backend integration*: start the real Express + Socket.io server on port 0 and drive it with `socket.io-client` (add as a backend **devDependency**). Port the ad-hoc scripts used in M2–M5: join/leave, vote secrecy (no `votes`/`value`/`stats` in any pre-reveal frame, including a mid-round joiner's snapshot), facilitator-only events → `not_authorised`, deck change, kick, expiry with a tiny TTL, story/timer/transfer/observer rules.
  4. *frontend* (small): pure helpers only (e.g. `isDeckChoiceValid`/`customCardsOf`, the outlier rule, store event handlers against a mocked socket). Component/DOM tests (`@testing-library/react` + `jsdom`) only if cheap; browser E2E (Playwright) is explicitly **out of scope** here.
- **Testability refactor of the backend** (no behavior change): split `src/index.ts` into `createApp()` / `createServer({ port, corsOrigin, ttl… })` returning `{ httpServer, io, close }` and a thin `index.ts` that reads env and listens. Add a test-only `resetRooms()` export in `rooms.ts` (rooms are a module-level `Map`). Tests must run in isolation and be deterministic: use fake timers or tiny TTLs instead of real waits where possible.
- **CI**: `.github/workflows/ci.yml`, triggers `pull_request` and `push` to `main`. Node 22, `actions/setup-node` with npm cache, `npm ci` (the root `postinstall` builds `shared`), then `npm run build`, `npm run typecheck`, `npm test`. One job, under ~3 minutes.
- Add a root `test` script and a "Testing" section to the README. Update the workflow rules in `implementation-plan.md`: tests now exist, new behavior needs tests, and CI must be green before asking for a merge.

**Out of scope:** coverage thresholds, Playwright, any behavior change.

**As built (notes for later tasks):**
- Tests live next to the code as `*.test.ts`; `shared` is aliased to its **source** in `vitest.config.ts`, so tests need no prior build. `shared`/`backend` exclude tests (and `src/testing/**`) from the build output via `tsconfig.json` and typecheck them through `tsconfig.test.json`.
- Backend now has `src/server.ts` (`createServer(config)` → `{ app, httpServer, io, close }`, no listening) and a thin `src/index.ts`. `resetRooms()` in `rooms.ts` is a test helper. Add new routes/middleware in `server.ts`.
- Integration tests use `TestClient.sync()`, a round-trip barrier (a deliberately failing `join_room` to an unknown room), instead of sleeping. Don't assert "no event" without `sync()`ing the sender and then the receiver.
- Small refactors done for testability: `isNumericCard` moved to `shared/decks.ts` (was duplicated in backend and frontend) and the outlier rule is `frontend/src/lib/outliers.ts`.
- The throwaway socket scripts from M2–M5 are fully superseded by `server.test.ts`.

**Done when:** `npm test` passes locally and in CI; the CI check shows on the PR; deliberately breaking a rule (e.g. let `cast_vote` leak a value) makes a test fail (check this once, then revert).

**User action afterwards (optional):** in the GitHub repo settings, require the CI check on `main` (branch protection). Claude can't do that without admin rights it shouldn't assume.

---

## P2-2: Extract a pure room engine

**Goal:** move all room rules out of Socket.io-specific code into an I/O-free module that both today's Node server and the future Durable Object can call. **No behavior change**: the existing 135 tests (especially the 28 socket integration tests) must pass unchanged.

**Design**
- New package **`@scrum-poker/engine`** (depends only on `shared`; no Node, DOM or Cloudflare APIs). Move `rooms.ts` logic, `stats.ts` and `roomCode.ts` generation logic there (keep `nanoid` out if possible: code generation takes an injected random source so it also works in Workers).
- **State must be plain JSON** (no `Map`/`Set`): players as an array, votes as a record. A Durable Object will persist it as-is.
- **Pure transition API**, roughly `handle(room, actorPlayerId, event, payload, now) → { room, effects, error? }`, where an effect is `{ to: 'actor' | 'all' | 'others' | { player: id }, event, payload }`. The engine never sends anything; adapters do. Time is passed in (`now`) so tests and alarms are deterministic. Player ids are **opaque strings** supplied by the adapter (the Node adapter keeps using `socket.id`, so behavior is unchanged; the Durable Object will supply stable ids in P2-3).
- Keep `toRoomState(room, myId)` (secrecy rule: votes/stats only after reveal) inside the engine with its tests.
- The Node `socketHandlers.ts` becomes a thin adapter: validate envelope, call `handle`, deliver effects with `io.to(...)`. `cleanup.ts` keeps using `expireRooms`.
- Move/split the existing unit tests (`rooms.test.ts`, `stats.test.ts`) into the engine package; add an engine-level test per event covering the permission and secrecy rules (these become the shared contract the Worker must also satisfy).

**Verification:** `npm run build`, `typecheck`, `npm test` all green; the Socket.io integration tests unchanged and passing; browser smoke test of the full flow (create → join → vote → reveal → new round, kick, deck change, timer) because the server path changed.

**Out of scope:** identity/token changes, any protocol or frontend change, Cloudflare code.

---

## P2-3: Cloudflare Worker + Durable Object backend

**Goal:** a new package **`packages/worker`** that implements the same rules over plain WebSockets, running locally under `wrangler dev` (workerd) and covered by integration tests. The frontend is **not** switched yet.

**Start with a walking skeleton (a spike inside this PR), then build on it:** a Worker with static assets and SPA fallback, a `RoomDO` using hibernatable WebSockets that echoes, `wrangler dev` working with the Vite dev server, and a test running inside workerd. Verify early, and write down in the PR what you found: (1) `assets.not_found_handling = "single-page-application"` and `run_worker_first` for `/api/*` and `/ws/*` work as expected; (2) `@cloudflare/vitest-pool-workers` works with our Vitest version (fallback: engine unit tests in Node + end-to-end tests against `wrangler dev` using a `ws` client); (3) hibernation + `serializeAttachment` + alarms behave as designed; (4) how WebSocket messages, auto-responses and alarms count against the daily request quota (this needs a real deployment, so record it as a task for P2-5 if it can't be measured locally).

**Design**
- **Routing (same origin):** `POST /api/rooms` creates a room (generate a code, `idFromName(code)`, call `init(deck)` on the object; retry on a code collision) and returns `{ roomCode }`; `GET /ws/:code` upgrades to a WebSocket handled by that room's Durable Object; everything else is served from static assets. `GET /health` stays.
- **`RoomDO` (SQLite-backed class; migration `new_sqlite_classes`):** loads the engine's JSON state from storage, applies each message through `engine.handle` (the object is single-threaded, so there are no races), persists after every mutation (one small JSON value), then delivers effects to the right sockets. A join to an uninitialized object returns `room_not_found` and creates nothing.
- **Protocol:** JSON text frames `{ "event": string, "payload": … }` using the existing `CLIENT_EVENTS` / `SERVER_EVENTS` names and payload types, plus a `ping`/`pong` heartbeat (use the WebSocket auto-response API so heartbeats don't wake the object). Define the envelope in `shared` (`protocol.ts`) and reject malformed or oversized frames.
- **Persistent identity (replaces the old identity task):** `playerId` is public (what other clients see everywhere); a client-generated random `playerToken` (kept in `sessionStorage` per tab) is the secret that reclaims a seat. Never broadcast tokens. Join with a known token **rebinds** the player to the new socket (restoring role, vote, observer flag; reply with the full `room_state`) and closes any previous socket for that token. The per-socket player id is stored with `serializeAttachment` so it survives hibernation.
- **Disconnects:** a closed socket marks the player `connected: false` (new `Player.connected`, broadcast so clients can show "reconnecting…") and starts a grace period (default 60 s). When it ends, run the normal removal path (`participant_left`, facilitator promotion, mid-voting vote drop). Players still count in "(x/y)" during grace and the facilitator role isn't transferred during it. New `leave_room` event removes the player immediately when the client leaves the room page. **Kicked tokens are remembered** per room and refused on rejoin (soft ban: clearing site data bypasses it; documented).
- **Timers via one alarm:** a Durable Object has a single alarm, so store a small schedule (room expiry, per-player grace deadlines) and set the alarm to the earliest. The handler processes what's due and reschedules. **Room expiry:** at `lastActivity + TTL` (default 2 h) the object notifies sockets (`room_expired`), closes them and `deleteAll()`s its storage; don't reset the alarm on every message, check `lastActivity` when it fires and reschedule if the room was active.
- **Basic caps now, rate limiting later:** `MAX_PLAYERS_PER_ROOM` (default 50; returning tokens must still be admitted) and a maximum frame size. Everything else is P2-6.
- **Client-visible changes to record in `shared`:** `Player.connected`, `JoinRoomPayload.playerToken`, `leave_room`, error codes `replaced`, `room_full`, reuse `kicked` and `room_expired`.

**Tests**
- Port the 28 socket integration scenarios to the new protocol with a WebSocket-based `TestClient` (same `sync()` barrier idea, using `ping`/`pong`): join/leave/promotion, **vote secrecy including mid-round joiners and promotion snapshots**, every facilitator-only permission, reveal/reset, deck change, kick, story, transfer, timer, observers, expiry (tiny TTL or controlled alarm).
- New identity/persistence tests: reconnect within the grace period restores role/vote/observer flag; reconnect after grace is a new player; facilitator reconnect keeps the role; kicked token is denied; `leave_room` removes immediately; a second socket with the same token replaces the first; **tokens never appear in any frame sent to other clients**; state survives the object being evicted and reloaded (simulate by restarting the object / storage round-trip).
- The engine's own contract tests (P2-2) run against the object too wherever possible.

**Out of scope:** switching the frontend, deployment, rate limiting, deleting the Node backend.

---

## P2-4: Cutover

**Goal:** the app runs end to end on the new backend locally; the Node/Socket.io backend and its dependencies are deleted.

- **Frontend transport:** replace `socket.io-client` with a small `RoomSocket` class (connect to `/ws/:code`, JSON envelope, **auto-reconnect with exponential backoff and jitter**, heartbeat, `connected` state, and an API close to what `useRoomStore` already uses so the store changes stay small). Send `playerToken` (create/persist it in `session.ts`) in `join_room`, send `leave_room` on cleanup, handle `participant_status`/`connected: false` with a clear "reconnecting…" look on a participant row (keep row heights consistent), and keep the existing "connection lost" banner. **Same origin**: remove `VITE_SOCKET_URL`/`SERVER_URL`; the REST calls use relative URLs.
- **Dev setup:** `npm run dev` starts `wrangler dev` (Worker + Durable Objects, port 8787) and Vite with a proxy for `/api` and `/ws` (`ws: true`); update `.claude/launch.json`. Production serving is the Worker's static assets (Vite build output).
- **Delete** `packages/backend`, the Socket.io dependencies, `railway.json`, the old Node integration tests and harness; keep the engine and the new Worker tests. Update the store tests for the new socket class; keep the "never leak votes" and permission tests as the regression net.
- **CI:** build/typecheck/test cover `engine`, `worker`, `frontend`, `shared`; keep it under a few minutes.
- **Docs:** README (structure, dev, testing), `implementation-plan.md` notes (mark the Socket.io/Node specifics as historical, record the new protocol), `.env.example` cleanup.

**Verification:** full browser walk-through with 3 tabs as in earlier milestones (create, join by link, vote, reveal, new round, deck change, kick, observer, story, transfer, timer); **refresh the facilitator tab mid-round and confirm role, vote and controls survive**; kill and restart `wrangler dev` mid-round and confirm clients reconnect and the room (with votes) is restored from storage; throttle/offline the browser briefly and confirm "reconnecting" then recovery. Screenshots required (reconnecting state at least).

**Out of scope:** deployment, new features.

---

## P2-5: Deploy to Cloudflare

**Goal:** the team can use the app. **Claude does not deploy or hold Cloudflare credentials**; the user logs in or connects the repo. Claude prepares config and a precise guide and verifies the production build locally.

- **`wrangler.jsonc`** (or `.toml`): Worker name, `main`, `compatibility_date`, `assets` (directory = frontend build output, SPA fallback, `run_worker_first` for `/api/*` and `/ws/*`), the Durable Object binding and the `new_sqlite_classes` migration, vars (`ROOM_TTL_MINUTES`, grace period, caps). **Use a distinct Worker name** (the account may host other projects).
- **Deploy path:** preferred **Workers Builds** (connect the GitHub repo in the Cloudflare dashboard: build command builds `shared`, `engine`, `frontend`; deploy command `wrangler deploy`; no GitHub secrets, 3,000 free build minutes/month). Alternative: a GitHub Actions deploy job using `cloudflare/wrangler-action` with an API token secret. Document both; implement the one the user prefers (default: Workers Builds, nothing to add to GitHub).
- **`docs/deployment.md`:** architecture diagram (browser → one Worker → static assets / REST / `RoomDO` over `wss`); free-plan limits and **quota math** (messages per vote, heartbeat cost, expected daily usage for 3 rooms; what happens at the limit: Error 1027 / failing Durable Object operations); the **shared-account warning** for the user's other Cloudflare project; click-by-click one-time setup (Cloudflare account, connect repo or `wrangler login`, first deploy, `workers.dev` URL); env/vars table; rollback (redeploy a previous version in the dashboard); how to read usage in the dashboard; upgrade path ($5/month Workers Paid); optional custom domain.
- **Smoke test checklist:** health URL; create a room; join from a phone via the link; language switch; vote and reveal; open a `/room/CODE` deep link directly; refresh the facilitator mid-round; **idle test** (leave a tab open and idle ≥30 min, room and connection survive); **eviction test** (everyone leaves, return after 15+ min, room still there); **quota check** (note requests used after a real session, extrapolate).
- Remove leftover Render/Firebase/Railway mentions from docs.

**Verification (local, production-like):** `npm run build`; `wrangler dev` serving the built assets; deep link works; `wrangler deploy --dry-run` validates the config and bundle size; walk the flow in the browser.

**User actions after merge:** create/choose the Cloudflare account (the same one as the other project is fine), connect the repository (or `wrangler login`), run the first deploy, run the smoke tests, send Claude the usage numbers.

**Out of scope:** custom domains, monitoring/alerting, PR preview deployments.

---

## P2-6: Abuse limits and quota safety

**Why it matters more here:** the Worker URL is public, and the free plan's **100,000 requests/day is shared with the user's other project**. Abuse or a chatty client could exhaust it for both (requests then fail until midnight UTC).

- **Room-creation limit** per client IP (`CF-Connecting-IP`), e.g. 10/min, with `429 { error: 'rate_limited' }`; implement with a singleton limiter Durable Object (or the Workers rate-limiting binding if available on the free plan; verify). Optional global cap on live rooms (`MAX_ROOMS`) → `503 { error: 'server_busy' }`.
- **Per-socket message rate limit** inside `RoomDO` (token bucket, e.g. ~20 msgs/s burst, ~10/s sustained; in-memory is fine, it resets on eviction): over the limit → `error: rate_limited` and drop; persistent abuse closes the socket. Must not trip on normal use (rapid card changes, many players voting at once).
- **Payload limits:** maximum frame size (e.g. 4 KB), REST body limit, existing field limits stay (name 30, story 100, custom cards 20×5, timer 5–600 s).
- **Quota safety:** tune heartbeat interval and reconnect backoff so a flapping client can't burn requests; make sure the client stops retrying on fatal errors (`room_not_found`, `kicked`, `room_expired`, `room_full`); log (without secrets) when limits trigger.
- **Frontend:** translate `rate_limited`, `server_busy`, `room_full` in all three `common.json` files; the create form shows a friendly message for 429/503.
- Keep it proportionate: team tool, no CAPTCHA, no IP blocklists.

**Verification:** tests for each limit (burst then recovery, caps, oversize frames, flood vs normal use); manual check of the messages in one language plus zh-TW strings present.

**Out of scope:** authentication, monitoring/alerting.

---

## Later (after Phase 2)

Not planned, only ideas: an in-room observer/voter toggle, a styled confirm dialog instead of `window.confirm`, an accessibility audit (contrast, screen readers), browser E2E tests (Playwright), a clean browser-console check on every UI PR, extra deck presets. Still out of scope per the PRD: vote history, accounts, Jira/Linear integration, native mobile, self-hosting.
