# EdgeFinder — private cloud deployment

EdgeFinder is a Node.js web app. This project includes a Render Blueprint for a private, persistent deployment.

## Important security notes
- Never paste your Odds API key into a public GitHub repository or source file.
- Set `EDGEFINDER_ACCESS_PASSWORD` in Render. It protects the entire dashboard and its API endpoints using HTTPS Basic Authentication.
- The Settings page has a separate admin password for changing the Odds API key. Use a strong password (12+ characters); you may use the same password as the dashboard password if you prefer.
- The Odds API key is stored on the server under `/var/data/.edgefinder-secrets.json`, not sent back to the browser.
- The Render disk is persistent across restarts and deploys.

## Deploy from an iPhone using Render + GitHub

1. Download and unzip `edgefinder_live_mvp.zip`.
2. In Safari, sign in to GitHub and create a **private** repository named `edgefinder`.
3. Upload the contents of the `edgefinder-live` folder to the repository root. Include `server.js`, `package.json`, `public/`, and `render.yaml`. Do not upload `.env` files or any API key.
4. Create/sign in to Render and choose **New → Blueprint**. Connect GitHub and select the private `edgefinder` repository.
5. Review the Blueprint. It creates a paid Starter web service and a 1 GB persistent disk. Current published Render pricing lists Starter compute at $7/month and persistent SSD storage at $0.25/GB/month, so budget about **$7.25/month** before taxes or other usage. Confirm the current amount in Render before approving.
6. During setup, Render asks for `EDGEFINDER_ACCESS_PASSWORD`. Enter a strong password of at least 16 characters. Save it in a password manager. Do not send it in chat.
7. Deploy. Wait until the service is Live, then open its `onrender.com` URL on your iPhone. Safari will ask for a username and password; enter any username (for example `edgefinder`) and the `EDGEFINDER_ACCESS_PASSWORD` you set.
8. Open **Settings** in EdgeFinder. Paste your Odds API key and create the Settings admin password (12+ characters). Tap **Save API key securely**.
9. Tap **Connect live feeds**.

## Cost / free option
Render's free web services spin down after 15 minutes idle and have ephemeral storage; they cannot attach persistent disks. That means a key saved through Settings can disappear after a restart or spin-down. The included Blueprint intentionally uses paid Starter compute plus a small persistent disk so saved credentials survive. Render's published pricing currently lists Starter at $7/month and SSD disks at $0.25/GB/month. Verify pricing before deployment.

## Run locally
Requires Node.js 20+. Run `npm start` and open `http://localhost:8787`. For a local-only run, `EDGEFINDER_ACCESS_PASSWORD` can be left unset. The Settings page can save credentials to `.edgefinder-secrets.json` in the project folder.

## API routes
- `GET /api/health`
- `POST /api/settings/credentials`
- `GET /api/sports`
- `GET /api/odds?sport=upcoming`
- `GET /api/props?sport=basketball_nba&eventId=EVENT_ID&markets=player_points,player_rebounds`
- `GET /api/kalshi/sports?limit=1000`

## Current MVP limits
- The browser view loads The Odds API's `upcoming` aggregate feed, not a complete rotating all-league scanner.
- Player props are fetched per event; availability depends on sport, bookmaker, market, and subscription tier.
- The halftime view is still a placeholder until live score/period status is connected.
- A 30-second browser refresh is not a guarantee of a 30-second upstream refresh. API quota is charged based on markets and regions; the server caches requests.
- Kalshi sports markets are filtered by title/ticker keywords and may miss unusual labels.
- No bet placement or automatic wagering is implemented.
- Estimated edge/probability is not fabricated; a calibrated model and historical outcomes are still needed.
