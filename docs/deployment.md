# Deployment Guide (Render + Firebase Hosting)

Scrum Poker deploys for **$0/month** on two free tiers:

1. **Backend (`@scrum-poker/backend`)** — a single Node.js (Express + Socket.io) web service on **Render** (free plan), defined by [`render.yaml`](../render.yaml).
2. **Frontend (`@scrum-poker/frontend`)** — a static Vite/React bundle on **Firebase Hosting** (Spark free plan), configured by [`firebase.json`](../firebase.json) and deployed automatically via [`.github/workflows/deploy-frontend.yml`](../.github/workflows/deploy-frontend.yml).

No database is required; rooms live in server memory and expire automatically after inactivity.

---

## Architecture & Deploy Flow

### Runtime traffic

```text
  Browser / Phone
    │
    ├── HTTPS (static assets + SPA rewrite) ──▶ Firebase Hosting (CDN)
    │                                            (packages/frontend/dist)
    │
    └── HTTPS (POST /api/rooms, GET /health)
        + WSS (Socket.io /socket.io/*) ───────▶ Render Free Web Service (1 Node.js instance)
                                                 (packages/backend/dist)
                                                 In-memory Room Map
```

### Deploy flow

```text
  PR → GitHub Actions CI (.github/workflows/ci.yml)
         │
         ▼ (merge to main)
  main ──┬──▶ Render auto-deploys backend (autoDeployTrigger: checksPass)
         └──▶ GitHub Actions (.github/workflows/deploy-frontend.yml)
                builds frontend with VITE_SOCKET_URL → deploys to Firebase Hosting (live)
```

---

## Render Free-Tier Facts & Practical Tips

From [Render's Free tier docs](https://render.com/docs/free):

- **Spins down after 15 minutes without inbound traffic** (HTTP requests and WebSocket messages from existing connections; whether a silent open connection or ping frames keep it awake is not documented — see the [Idle test](#idle-test) below). Wakes on the next HTTP request or new WebSocket connection in **~1 minute** (occasionally up to 2 minutes).
- **750 free instance hours per workspace per calendar month**, consumed only while running (spun-down time is free; shared across all free web services in the workspace; if exhausted, all free web services are suspended until the next month with no rollover). Keeping one service awake 24/7 uses ~744 h, so do **not** run a keep-awake pinger if you have other free services in the same Render workspace.
- **Ephemeral & single-instance**: Render may restart a free web service at any time, there is no persistent disk, and rooms live in process memory (single instance only — horizontal scaling would split rooms across processes without a Redis adapter + sticky sessions).
- **Bandwidth / build allowances**: exceeding free workspace bandwidth (5 GB/month on Hobby) or build minutes suspends free services if no payment method is on file.

**What this means in practice:**

- **First visitor after an idle spell waits ~1 minute.** The frontend detects slow responses (>3 s) and shows *"Waking up the server, this can take up to a minute…"* while waiting/retrying automatically.
- **Create the room when the meeting starts**, not hours beforehand (the server will sleep in between and wipe in-memory rooms).
- **Merge backend changes outside meeting hours**: every backend deploy restarts the Render container and clears live rooms.

---

## Environment Variables

### Backend (Render)

| Variable | Required | Default | Description |
|---|---|---|---|
| `NODE_ENV` | Set in `render.yaml` | `development` | Set to `production`. |
| `PORT` | Auto-injected | `4000` | Render injects `PORT` automatically — do **not** set it manually. |
| `CORS_ORIGIN` | **Yes** (`sync: false`) | `http://localhost:5173` | Allowed frontend origin(s), comma-separated (e.g. `https://<project-id>.web.app,https://<project-id>.firebaseapp.com`). Trailing slashes are stripped automatically. |
| `TRUST_PROXY` | Set in `render.yaml` | `0` | Set to `1` on Render so Express resolves the real client IP from `X-Forwarded-For` (needed for P2-4 rate limiting). |
| `ROOM_TTL_MINUTES` | Set in `render.yaml` | `120` | Minutes of inactivity before a room is expired and cleaned up. |
| `ROOM_CLEANUP_INTERVAL_SECONDS` | Set in `render.yaml` | `60` | How often the cleanup loop checks for expired rooms. |

### Frontend (GitHub Actions → Firebase Hosting)

Configured in **GitHub → Repository Settings → Secrets and variables → Actions**:

| Kind | Name | Description |
|---|---|---|
| Variable | `VITE_SOCKET_URL` | Public HTTPS URL of your Render backend (e.g. `https://scrum-poker-backend.onrender.com`, no trailing slash). |
| Variable | `FIREBASE_PROJECT_ID` | Your Firebase project ID (matches what you put in `.firebaserc` if deploying locally). |
| Secret | `FIREBASE_SERVICE_ACCOUNT` | Full JSON key of a Firebase service account with Firebase Hosting Admin permission. |

> **Build-time variable:** Vite bakes `VITE_SOCKET_URL` into the static JS bundle **at build time**. If your Render URL changes, update the `VITE_SOCKET_URL` repository variable and re-run the **Deploy Frontend** workflow (`workflow_dispatch`).

---

## One-Time Setup (~20 minutes)

### Step 1: Create the Render backend from the Blueprint

1. Sign up / sign in to [Render](https://render.com) and connect your GitHub account.
2. Click **New + → Blueprint**.
3. Select `brianchung611/scrum-poker` (`main`). Render reads [`render.yaml`](../render.yaml) and shows the `scrum-poker-backend` web service (`plan: free`, `healthCheckPath: /health`, `autoDeployTrigger: checksPass`).
4. When prompted for `CORS_ORIGIN`, enter a temporary placeholder like `http://localhost:5173` (you'll replace it with your Firebase Hosting URL in Step 4).
5. Click **Apply** and wait for the first build and deploy to complete.
6. Copy the service's public URL (e.g. `https://scrum-poker-backend.onrender.com`) and verify `GET https://<render-url>/health` returns `200 {"status":"ok"}`.

### Step 2: Create the Firebase project and enable Hosting

1. Sign in to the [Firebase Console](https://console.firebase.google.com) and click **Add project**.
2. Pick a project name/ID (note the **Project ID**, e.g. `scrum-poker-12345`; Google Analytics is optional).
3. In the left sidebar, open **Build → Hosting** and click **Get started** (you can click through the CLI wizard without running commands — GitHub Actions will deploy for you).
4. Note your live Hosting URLs:
   - `https://<project-id>.web.app`
   - `https://<project-id>.firebaseapp.com`

### Step 3: Create a Firebase service account & configure GitHub Actions

1. In the Firebase Console, open **Project settings (gear icon) → Service accounts**.
2. Click **Generate new private key** (or create a dedicated service account in Google Cloud IAM with the **Firebase Hosting Admin** role) and download the JSON key file.
3. In GitHub, open your repo → **Settings → Secrets and variables → Actions**:
   - **Secrets → New repository secret**:
     - `FIREBASE_SERVICE_ACCOUNT`: paste the full contents of the downloaded JSON file.
   - **Variables → New repository variable**:
     - `FIREBASE_PROJECT_ID`: your Firebase project ID (e.g. `scrum-poker-12345`).
     - `VITE_SOCKET_URL`: your Render backend URL (e.g. `https://scrum-poker-backend.onrender.com`, no trailing slash).
4. Go to **Actions → Deploy Frontend → Run workflow** (`main`) to trigger the initial frontend deploy.
   *(Note: if any of those three settings is missing, the workflow skips cleanly with a notice rather than failing.)*

### Step 4: Wire CORS on Render

1. Return to the **Render Dashboard → `scrum-poker-backend` → Environment**.
2. Set `CORS_ORIGIN` to your Firebase Hosting origin(s), comma-separated (no trailing slashes):
   ```text
   https://<project-id>.web.app,https://<project-id>.firebaseapp.com
   ```
3. Save changes — Render will automatically redeploy the backend with the updated CORS list.

---

## Post-Deploy Verification

### Smoke test

- [ ] **Health check:** `GET https://<render-url>/health` returns HTTP `200` and `{"status":"ok"}`.
- [ ] **Create room:** Open `https://<project-id>.web.app`, pick a deck, enter a display name, and create a room. Confirm you land on `/room/<CODE>` with no CORS/console errors.
- [ ] **Deep link (SPA fallback):** Copy `/room/<CODE>` and open it directly in a new tab (or refresh). Confirm it loads the join prompt rather than a 404.
- [ ] **Join from a phone:** Open the same `/room/<CODE>` link on a phone, join as a second participant, and confirm both devices sync in real time (`wss://`).
- [ ] **Language switch:** Switch between `English`, `繁體中文`, and `简体中文` and confirm labels update.
- [ ] **Vote & reveal:** Cast votes on both devices, click **Reveal cards**, and confirm cards flip and stats render.

### Idle test

Answers the open question of whether a silent open WebSocket keeps Render awake:

1. Create a room and leave one browser tab open and idle for **≥25 minutes** (no clicks or votes).
2. Return to the tab and cast a vote or refresh.
3. If the room is still alive, Socket.io's built-in engine.io ping/pong frames kept the service awake.
4. If the service spun down and the room vanished, the planned follow-up is a tiny app-level `keepalive` event (client → server every ~5 min while in a room, handled as a no-op) in its own small PR.

### Cold-start test

1. Close all tabs and wait **20+ minutes** so Render spins the backend down.
2. Open `https://<project-id>.web.app` and create a room.
3. Confirm that after ~3 seconds the form displays *"Waking up the server, this can take up to a minute…"* and then automatically creates and enters the room once Render finishes booting (no manual reload needed).

---

## Rollback

- **Backend (Render):** Open the service → **Events** (or **Deploys**), find the previous healthy deploy, and click **Rollback to this deploy**. *(Active in-memory rooms are cleared on restart.)*
- **Frontend (Firebase Hosting):** Open **Firebase Console → Hosting → Release history**, open the `⋮` menu on a previous release, and click **Rollback**.

---

## Paid Upgrade Path (No Sleeping)

If the ~1-minute cold start or 15-minute idle sleep becomes annoying for your team:

- **Render Starter ($7/month):** Upgrade the service plan from `free` to `starter` in `render.yaml` / Render Dashboard — always-on, no spin-down, same Blueprint and URL.
- **Railway Hobby (~$5/month):** Always-on Node.js backend, no cold starts. This repo keeps [`railway.json`](../railway.json) ready to deploy (`npm ci && npm run build -w @scrum-poker/shared && npm run build -w @scrum-poker/backend`, healthcheck `/health`, `numReplicas: 1`). Point `VITE_SOCKET_URL` at the Railway URL and re-run **Deploy Frontend**.

## Alternatives Appendix

- **Koyeb (free tier):** 1 free web service (0.1 vCPU, 512 MB RAM), scales to zero after ~1 hour idle and wakes in seconds. Note: free tier terms/card requirements have changed over time — check current signup terms before switching.
- **Fly.io (~$2/month):** No permanent free tier, billed per second on small VMs; good low-cost option if you want a regional always-on Node container.
