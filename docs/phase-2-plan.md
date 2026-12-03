# Phase 2 Plan: Hardening & Launch

Phase 1 (Milestones 1–5, see [implementation-plan.md](./implementation-plan.md)) built every feature in the PRD. Phase 2 makes it safe to change, deployable (for free), resilient to flaky connections, and hard to abuse. It is four tasks plus one optional task, **in this order**, one branch + one PR each. The workflow rules in `implementation-plan.md` still apply (sequential, wait for the user to merge, never push to `main`, screenshots for major UI changes, PR body with Summary / Notes / Test plan, add the PR link to the status table).

**Context that shapes Phase 2:** the app is for the user's own team only: about 1 room in use most of the time, 2–3 at once at most. They want to pay **$0**, so hosting is **Render's free web service (backend) + Firebase Hosting (frontend)**. Free Render services sleep when idle and may restart at any time, so rooms (held in memory) can disappear; see P2-2 and the optional P2-5.

## Status

| # | Task | Branch | Status | PR |
|---|---|---|---|---|
| P2-1 | Automated tests + CI | `phase2-1-tests-ci` | ✅ Done | [#8](https://github.com/brianchung611/scrum-poker/pull/8) |
| P2-2 | Deployment prep (Render + Firebase Hosting) | `phase2-2-deployment` | 🔄 In review | [#10](https://github.com/brianchung611/scrum-poker/pull/10) |
| P2-3 | Persistent player identity | `phase2-3-player-identity` | ⬜ | — |
| P2-4 | Abuse limits | `phase2-4-abuse-limits` | ⬜ | — |
| P2-5 | Room persistence (**optional**) | `phase2-5-persistence` | ⬜ Decide after real use | — |

Why this order, and what depends on what:

| Task | Depends on | Why it sits here |
|---|---|---|
| P2-2 | none | Mostly config + docs, and it gets the team using the app (and produces real evidence about Render's sleeping/restarts) as early as possible. The first deployed version still treats a refresh as a new player; tell the team not to refresh as facilitator until P2-3 lands. |
| P2-3 | none | Reworks how players are identified everywhere, so it lands with P2-1's tests as a safety net. |
| P2-4 | P2-3 (partly) | The per-room player cap must let a returning player (valid token) back in. |
| P2-5 | **P2-3** | Persisting votes without a stable player identity would restore votes that belong to nobody. Optional: only do it if rooms vanishing actually hurts. |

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

## P2-2: Deployment prep (Render + Firebase Hosting)

**Goal:** everything needed so the user can deploy for $0 in ~20 minutes with their own accounts, plus a frontend that behaves sensibly when the free backend is asleep. **Claude does not deploy**: it has no Render/Firebase/GitHub-secret credentials and must not ask for them in chat. Deliver config + a precise guide, and verify the production build locally.

**Hosting decisions (made with the user; don't re-litigate)**
- **Backend: Render free web service.** From Render's docs (re-check the page when writing `docs/deployment.md`; free tiers change):
  - Spins down after **15 minutes without inbound traffic** (documented to include HTTP requests *and WebSocket messages from existing connections*; whether a silent open connection or keepalive pings count is **not documented**). Wakes on the next HTTP request or new WebSocket connection in about a minute (community reports up to 2).
  - **750 free instance hours per workspace per calendar month**, consumed only while running (spun-down time is free; hours are shared by all free web services in the workspace; at 750 all free web services are suspended until next month, no rollover). A service kept awake 24/7 uses ~744 h, so don't rely on a pinger *and* other free services.
  - "Might restart a Free web service at any time"; **ephemeral filesystem, no persistent disk**; single instance only; bandwidth/build-minute allowances (overage suspends free services if no payment method is on file).
  - Card requirement at signup: not stated in the docs; the user checks at signup.
- **Frontend: Firebase Hosting** (Spark/free plan): static files, CDN, free HTTPS, SPA rewrite.
- **Considered and rejected for the backend:** Firebase/Cloud Functions or Cloud Run (WebSocket connections capped at 60 min, session affinity only best-effort, would need exactly one always-on instance and a billing account); rebuilding on Firestore/Realtime Database (throws away the tested server logic; secrecy/authority would become security rules + functions). **Alternatives kept as documented fallbacks:** Koyeb free (scales to zero after 1 h idle, 0.1 vCPU, signup terms unclear), Railway ($5/month, always on, no sleeping: the paid upgrade path), Fly.io (~$2/month, no free tier). Oracle Always Free was rejected (idle-instance reclamation, reduced free ARM allowance, self-managed VM/HTTPS).
- **No database for now.** Rooms stay in memory (PRD). See the optional P2-5 if sleeping/restarts hurt.

**Deliverables**
1. **`render.yaml`** (Render Blueprint): one `web` service, Node runtime, free plan, build `npm ci && npm run build -w @scrum-poker/shared && npm run build -w @scrum-poker/backend`, start `npm run start -w @scrum-poker/backend`, `healthCheckPath: /health`, env vars (`NODE_ENV=production`, `TRUST_PROXY=1`, `ROOM_TTL_MINUTES`, `ROOM_CLEANUP_INTERVAL_SECONDS`, and `CORS_ORIGIN` as a secret the user fills in; `PORT` is injected by Render). Auto-deploy on pushes to `main`, ideally only after CI checks pass (verify the exact Blueprint key and behavior against Render's current spec before relying on it). Keep `railway.json` as the documented paid alternative.
2. **`firebase.json`** (+ `.firebaserc` with a placeholder project id): `hosting.public` = `packages/frontend/dist`, SPA rewrite `** → /index.html` (deep links like `/room/ABC123` must work), long-lived cache headers for `/assets/**`, no-cache for `index.html` and `/locales/**`.
3. **`.github/workflows/deploy-frontend.yml`**: on push to `main` (paths: frontend, shared, `firebase.json`, the workflow itself) and `workflow_dispatch`: `npm ci`, build with `VITE_SOCKET_URL` taken from a GitHub repository **variable**, deploy to Firebase Hosting using a service-account key from a GitHub **secret**. If the secret/variable isn't configured it must **skip with a clear message, not fail** (so merging this PR doesn't break `main`). No PR preview channels (Firebase preview URLs change per PR and would need wildcard CORS).
4. **Backend config**: `CORS_ORIGIN` accepts a comma-separated list (Express `cors` and Socket.io; default stays `http://localhost:5173`); `TRUST_PROXY` env enables `app.set('trust proxy', …)` (needed for correct client IPs behind Render; used by P2-4). Add tests for both (the harness from P2-1 makes this cheap) and update `.env.example`.
5. **Waking-up UX (frontend, translated en/zh-TW/zh-CN)**:
   - Create/Join: if `POST /api/rooms` hasn't answered after ~3 s, show "Waking up the server, this can take up to a minute…"; allow a generous timeout (~2 min, via `AbortController`) and one automatic retry before the generic error.
   - Room page: while the socket hasn't connected after ~3 s, show the same message instead of the plain "Joining room…" (Socket.io already retries failed connects with backoff).
   - **Friendlier `room_not_found`**: explain that rooms live in memory and a restart or long idle period removes them ("Room not found. Check the code, or the room may have expired because the server restarted. Create a new room to continue."), keeping the "Back to home" link.
6. **`docs/deployment.md`** (and a short README "Deployment" section linking to it, replacing the Railway blurb):
   - architecture diagram: browser → Firebase Hosting (static) and → Render (REST + `wss` WebSocket); the deploy flow (PR → CI → merge to `main` → Render auto-deploys the backend; the deploy workflow builds and deploys the frontend);
   - the free-tier facts above, and what they mean in practice: first visitor after an idle spell waits ~1 min; **create the room when the meeting starts, not hours before**; backend deploys restart the server and wipe live rooms, so **merge backend changes outside meeting hours**; a keep-awake pinger is possible but uses the shared 750 hours;
   - env var tables for both sides (`NODE_ENV`, `PORT`, `CORS_ORIGIN`, `TRUST_PROXY`, `ROOM_TTL_MINUTES`, `ROOM_CLEANUP_INTERVAL_SECONDS`; `VITE_SOCKET_URL`, which is baked in at **build time**, so a new backend URL needs a frontend redeploy);
   - click-by-click one-time setup (Render account + Blueprint from the GitHub repo; Firebase project + Hosting; creating the service-account key and adding the GitHub secret/variables);
   - post-deploy **smoke test**: health URL, create a room, join from a phone via the link, language switch, vote and reveal, open a `/room/CODE` deep link directly;
   - **idle test** (answers the open question): open a room, leave one tab idle ≥25 min, confirm the room is still there. If the service sleeps with an open idle tab, the follow-up is a tiny app-level `keepalive` event (client → server every ~5 min while in a room, handled as a no-op) in its own small PR;
   - **cold-start test**: with nobody connected for 20+ min, load the site and confirm the waking-up message and eventual success;
   - rollback (Render: redeploy a previous deploy; Firebase Hosting: roll back a release in the console), the paid upgrade path (Railway or a paid Render instance removes sleeping), and a short "Alternatives" appendix (Koyeb free, Fly.io).
7. Optional only if trivial: a `Dockerfile`. Skip it if Render's native Node build works; don't maintain two build paths.

**Verification (local, production-like):** `npm run build`; run the backend with `NODE_ENV=production`, a non-default `PORT`, a multi-origin `CORS_ORIGIN` and `TRUST_PROXY=1`; serve the built frontend (e.g. `vite preview`, or the Firebase Hosting emulator with a `demo-` project id if it runs without login) pointed at it via `VITE_SOCKET_URL`; walk through create → join → vote → reveal in the browser, including opening a `/room/CODE` deep link directly and a cross-origin request being rejected for a non-allowed origin. **Simulate a cold start:** load the app while the backend is stopped, confirm the waking-up message, start the backend, and confirm create/join then succeeds without a manual reload. Validate `render.yaml`, `firebase.json` and the workflow YAML (syntax at least); confirm the deploy workflow skips cleanly when secrets are missing. Screenshots for the new waking-up and room-not-found states.

**Out of scope:** actually deploying, custom domains, PR preview deployments, monitoring/alerting, any database.

**User actions after merge** (Claude can help interpret errors if the user pastes logs): create the Render service from the Blueprint and set `CORS_ORIGIN` to the Firebase URL; create the Firebase project and enable Hosting; add the service-account secret and the `VITE_SOCKET_URL` / project-id variables in GitHub; trigger the first frontend deploy; run the smoke, idle and cold-start tests and report the results.

---

## P2-3: Persistent player identity

**Problem today:** a player is identified by `socket.id`. Any reconnect (network blip, laptop sleep, phone switching networks, refresh) produces a new id, so the server treats them as a new person: the **facilitator loses the role** (promoted to someone else), their **vote is dropped** mid-round (or, after a reveal, their old vote lingers in the stats with no owner), and a **kicked player can simply rejoin**.

**Note on hosting:** a Render restart or sleep still wipes in-memory rooms regardless of this task; identity fixes refreshes, network blips and (with P2-5) restores after restarts.

**Design**
- **Two ids per player.** `playerId` is public (what other clients see in `participantId`, vote keys, `facilitatorId`, `myId`); it is generated by the server on first join and **no longer equals `socket.id`**. A client-generated random **`playerToken`** (`crypto.randomUUID()`, kept in `sessionStorage` per tab next to the display name) is the secret used to reclaim that player. Never broadcast tokens. Store them server-side only (`Room.tokens: Map<token, playerId>`).
- **Join/rejoin.** `join_room` payload gains `playerToken`. If the token maps to an existing player in the room, **rebind** that player to the new socket (restore role, vote, observer flag; reply with the normal full `room_state`; cancel any pending removal). Otherwise create a new player. If the previous socket is still connected, tell it (`error: replaced`) and disconnect it so one token = one live socket.
- **Grace period.** On socket disconnect, don't remove the player: mark `connected: false` and start a timer (`PLAYER_GRACE_SECONDS`, default 60). If they don't rebind in time, run the existing removal path (`participant_left`, facilitator auto-promotion, mid-voting vote drop). Players still count in "(x/y)" during grace, and the facilitator role is **not** transferred during grace.
- **Intentional leave.** New client→server `leave_room`, sent when the room page unmounts (Back to home, navigating away), removes the player immediately (no grace). Closing the tab can't send it, so grace covers that case.
- **Kick sticks (softly).** Remember kicked tokens per room (`Room.kicked: Set<token>`); a rejoin with a kicked token gets `kicked`. Clearing site data or a new tab (new `sessionStorage`) bypasses it; that's accepted, there are no accounts. Say so in the docs.
- **Protocol/type changes.** `Player` gains `connected: boolean`; new server→client `participant_status { participantId, connected }` (or fold into existing events, but keep clients from needing a full snapshot for each blip); `JoinRoomPayload.playerToken`; new `leave_room`; error codes `replaced`, and reuse `kicked`. `socket.data` holds `{ roomCode, playerId }`; targeted emits (`sendRoomState`, kick notice) must look up the player's **current socket id** instead of using the player id as a socket room name.
- **Frontend.** Generate/persist the token (`session.ts`), send it in `join_room`, handle `participant_status`, render a clear "reconnecting…" state on a disconnected participant (dimmed row + small badge; keep rows the same height), and send `leave_room` in the `joinRoom` cleanup. The existing "reconnecting" banner and auto re-emit of `join_room` on `connect` already provide the client half of recovery.
- **Edge cases to handle and test:** facilitator refresh keeps the role and its controls; a voter's vote and `hasVoted` survive a reconnect (`myVote` comes from the snapshot); reconnect after reveal keeps a single vote per person (no ghost vote); two tabs with the same token; token for a room that expired; grace expiry while the facilitator is disconnected promotes the next player; `kick` removes immediately (no grace); room TTL cleanup still removes rooms with disconnected players.

**Verification:** extend the P2-1 integration tests (reconnect within and after grace, kicked token denied, `leave_room`, replaced socket, secrecy still holds, tokens never appear in any frame). Browser: refresh the facilitator tab mid-round and confirm role, vote and controls survive; stop/start the backend briefly and confirm clients show "reconnecting" then recover (note: a backend restart still wipes rooms, by design). Screenshots required (new disconnected-participant UI).

**Out of scope:** accounts/auth, persistence across server restarts, an in-room observer toggle.

**Docs to update:** `implementation-plan.md` notes that currently describe the refresh limitations (M2, M3, M4 notes) should be marked resolved.

---

## P2-4: Abuse limits

**Problem today:** `POST /api/rooms` is open and rooms live in memory, so a script can create unlimited rooms/players and exhaust memory; sockets have no event rate limits; request bodies/payloads use library defaults. The deployed `*.onrender.com` URL is public and discoverable, and exceeding the free tier's bandwidth allowance can suspend the free services, so cheap limits also protect the free quota.

**Decisions** (all limits configurable by env with sane defaults; document them in `.env.example` and `docs/deployment.md`)
- **Room creation rate limit** per client IP (e.g. 10/min) on `POST /api/rooms`, using `express-rate-limit`; return `429 { error: 'rate_limited' }`. Requires correct client IPs behind Render's proxy (`TRUST_PROXY` from P2-2).
- **Global caps:** `MAX_ROOMS` (default 1000) → `POST /api/rooms` returns `503 { error: 'server_busy' }`; `MAX_PLAYERS_PER_ROOM` (default 50) → `join_room` gets `error: room_full` (observers count; rejoining with a valid token must still succeed, which depends on P2-3).
- **Payload limits:** `express.json({ limit: '10kb' })`; Socket.io `maxHttpBufferSize` (e.g. 10 kB). Existing field limits (name 30, story 100, custom cards 20×5, timer 5–600 s) stay.
- **Per-socket event rate limit** (simple token bucket, e.g. ~20 events/s burst, ~10/s sustained): exceeding it returns `error: rate_limited` and drops the event; persistent abuse (e.g. 100 violations) disconnects the socket. Must not trip on normal use (rapid card changes, the timer, many players voting at once).
- **Frontend:** translate the new error codes (`rate_limited`, `server_busy`, `room_full`) in all three `common.json` files; `room_full` and `server_busy` are fatal-style messages on the join/create flow, `rate_limited` is a transient notice. Check that the create form shows a friendly message when the API returns 429/503 (today any non-OK shows the generic "couldn't create the room").
- Keep it proportionate: this is a tool for teams, not a public API. No CAPTCHA, no IP blocklists, no external store (single instance, in-memory counters are fine).

**Verification:** tests for each limit (burst over the rate limit → 429 then recovery after the window; room cap; room_full; oversized body rejected; socket flood gets rate-limited, normal usage doesn't); manual check of the frontend messages in one language plus zh-TW strings present.

**Out of scope:** authentication, distributed rate limiting, monitoring/alerting.

---

## P2-5: Room persistence (optional)

**Do this only if** after ~2 weeks on Render, rooms vanishing (idle sleep, random restarts, deploys, rooms created hours before a meeting) hurts the team enough. Otherwise skip it and keep the "no database" simplicity the PRD chose. **Requires P2-3** (stable player identity); don't start it before.

**Goal:** a room, its players' seats, the facilitator role, votes, story, deck and timer survive a restart or sleep; clients auto-reconnect and reclaim their seat by token.

**Design**
- **Memory stays the primary store** (fast, simple, current behavior). Add a `RoomStore` interface (`save(room)`, `load(code)`, `delete(code)`) with a `MemoryRoomStore` (default; today's behavior) and one external implementation.
- **Write-behind snapshots:** persist the whole room (including votes and player tokens) debounced per room (≤1 write/s) after any mutation, flush immediately on reveal/reset and on `SIGTERM` (Render gives the process a shutdown window; flush all dirty rooms there). Store TTL = room TTL; delete on expiry.
- **Lazy hydration:** when a join/lookup hits an unknown room code, load it from the store once (guard concurrent hydration with an in-flight promise per code). Restored players are `connected: false` until they rebind with their token (P2-3's grace logic).
- **Failure isolation:** store errors are logged and never block gameplay (keep serving from memory; back off after repeated failures).
- **Config:** `PERSISTENCE=memory|redis|firestore` (default `memory`); credentials only via env vars/secrets, never committed.
- **Store choice (decide when planning, re-check free-tier limits then):** *Upstash Redis* (one JSON blob per room with an expiry equal to the room TTL: simplest model) or *Cloud Firestore* (Firebase's document database; fits the existing Firebase project; Admin SDK + a service-account key as a Render secret). Render's free Postgres is not considered unless its current free terms are verified (it has historically been time-limited). SQLite files don't work: no persistent disk on the free plan.
- **Privacy:** vote values and player tokens sit in a third-party store; only the server reads it; data expires with the room.

**Does not solve:** the ~1 minute wake-up latency, multi-instance concurrency (still a single instance), or the connections dropping during the restart itself (clients reconnect automatically).

**Tests:** a contract test suite run against `MemoryRoomStore` and a fake external store; integration tests for restart recovery (simulate by creating a second server instance on the same store: reconnect with tokens, facilitator role, votes, timer restored, no vote leaks before reveal) and for store-outage degradation.

**Verification:** with the real store configured: vote, kill/restart the backend mid-round, confirm clients recover with their votes and roles; confirm an expired room disappears from the store.

**Out of scope:** vote history, multi-instance scaling (would also need the Socket.io Redis adapter), accounts.

---

## Later (after Phase 2)

Not planned, only ideas: an in-room observer/voter toggle, a styled confirm dialog instead of `window.confirm`, an accessibility audit (contrast, screen readers), browser E2E tests (Playwright), a clean browser-console check on every UI PR, extra deck presets. Still out of scope per the PRD: vote history, accounts, Jira/Linear integration, native mobile, self-hosting.
