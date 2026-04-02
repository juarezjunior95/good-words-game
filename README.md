# Good Words

Real-time multiplayer word-click game (Node.js, Express, Socket.IO).

## Why not a single Vercel serverless app?

Socket.IO needs a **long-lived** HTTP/WebSocket server. Vercel’s default Node runtime is **serverless** and is not a good fit for this game as one deploy. Use **Render** for the full stack, or **Vercel (static UI) + Render (API)** as below.

## Deploy on Render (recommended — full app)

1. Push this repo to GitHub (or GitLab/Bitbucket).
2. In [Render](https://render.com): **New** → **Blueprint** → connect the repo (or **Web Service** manually).
3. If using **Web Service** manually:
   - **Build command:** `npm install`
   - **Start command:** `npm start`
   - **Health check path:** `/health`
4. Set environment variables (see below). Render sets `PORT` automatically.

After deploy, open the service URL on phones and desktops; same origin serves UI + Socket.IO.

## Deploy UI on Vercel + API on Render (split)

1. Deploy the **Node app** on Render as above. Note the URL, e.g. `https://good-words-api.onrender.com`.
2. In the Render service, set:
   - `CORS_ORIGIN` — your Vercel URL(s), comma-separated, e.g. `https://good-words.vercel.app`
   - Optional: `SOCKET_PUBLIC_URL` — same as this Render URL (no trailing slash), so `/socket-config.js` matches; the static build also bakes this in.
3. Create a **Vercel** project from this repo:
   - **Framework preset:** Other  
   - Uses `vercel.json`: build runs `npm run build:static`, output is `public/`.
4. In Vercel **Environment variables** (Production & Preview):
   - `SOCKET_PUBLIC_URL` = your Render URL (no trailing slash).

Redeploy Vercel after changing env vars. The build writes `public/socket-config.js` so the browser connects to Render.

## Environment variables

| Variable | When to set |
|----------|-------------|
| `PORT` | Optional locally. **Render sets this** — do not override on Render. |
| `NODE_ENV` | `production` in production (Render Blueprint sets it). |
| `TRUST_PROXY` | Set `1` on Render (or Docker) behind their proxy. |
| `CORS_ORIGIN` | Comma-separated allowed origins for Socket.IO. Required if the page is on another domain than the API. |
| `SOCKET_PUBLIC_URL` | Public URL of **this** API (no `/`). Used by `/socket-config.js` and by the Vercel static build. |

Copy `.env.example` to `.env` for local experiments (optional).

## Docker

```bash
docker build -t good-words .
docker run -p 3000:3000 -e TRUST_PROXY=1 good-words
```

## Local development

```bash
npm install
npm run dev
```

Open `http://localhost:3000`. The client loads Socket.IO from the CDN and connects to the same host.

## Mobile browsers

- Viewport and safe-area friendly layout; `touch-action: manipulation` reduces double-tap zoom on controls.
- Socket.IO uses **WebSocket with polling fallback** for flaky networks.

## Health check

`GET /health` returns JSON `{ ok, uptime, env }` for uptime monitors and Render health checks.
