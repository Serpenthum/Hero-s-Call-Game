# Hosting Hero's Call on Cloudflare (free plan)

The game has two parts:

- **The server** (a Cloudflare Worker): https://heroscall-server.heros-call-backend.workers.dev
- **The website** (Cloudflare Pages): https://heroscall.pages.dev

## Deploying

First run `npm run install:all` once in the project folder, then log in once by running `npx wrangler login`
from the `backend` folder. After that, run these from the project folder:

- Server: `npm run deploy:server`
- Website: `npm run deploy:site`

Deploying the server restarts it. Any live matches end and everyone is logged out, so deploy when nobody is playing.

`npm run deploy:server` also keeps the queue bot on David's PC in step with the server:

- It refuses to deploy if anything in `backend` is not committed, or if the commit is not on `origin/main`.
- It tells the server which commit it was deployed from (`DEPLOY_COMMIT`).
- After the deploy it moves the PC bot to the same commit and restarts it (`backend/bot/update-brain.ps1`).
- To deploy a commit that is not on main: `npm run deploy:server -- -SkipBotUpdate`. No new bots join until the next
  deploy from main.

Switching the bot on or off, and the match limit, live in `backend/wrangler.toml` (`BOT_QUEUE`, `BOT_MATCH_LIMIT`);
change the file and deploy. See `backend/bot/README.md`, "Queue bot".

## Admin password

The game has three admin accounts: Admin1, Admin2 and Admin3, plus the "Quick admin login" button on the login screen.
To set their password, open a terminal in the `backend` folder and run:

    npx wrangler secret put ADMIN_PASSWORD

It will ask you to type the password. The password is stored at Cloudflare and never in the code.

Setting the secret also redeploys the server, which restarts it and ends any live matches, so do it when nobody is playing.
After it is set, Admin1, Admin2, Admin3 (and any other AdminN account) use that password from the next server start.

## Running it on your own computer

Open two terminals:

1. In `backend`: `npx wrangler dev` (starts the server on your computer)
2. In `frontend`: `npm run dev` (starts the website, usually at http://localhost:5173)

For a local admin password, put `ADMIN_PASSWORD=whatever` in `backend/.dev.vars` (this file is never committed).

## Free plan limits

- 100,000 requests per day. Each live-game WebSocket message counts as 1/20 of a request for the game server.
- The game server's Durable Object may use 13,000 GB-seconds of running time per day.

If a limit is passed, requests fail and the game stops working until the counters reset at 00:00 UTC. Nothing is
charged on the free plan. For a group of friends these limits are very unlikely to be reached.

**The queue bot and these limits:** with no players and no games the server goes to sleep, even with the PC's link
open: the link's keep-alive pings are answered by Cloudflare without waking it, and the server's 1-second clock
stops by itself when nobody is connected. So with no players the bot uses almost nothing (at most about 144
requests a day). With players it adds about 3 to 5 requests per bot match and no awake time of its own. Details,
and the dashboard check to make the day after going live: `backend/bot/README.md`, "Free plan check".
