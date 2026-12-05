# Trade tracker

A shared list of buy/sell calls with private "My buys", hourly NSE price checks and Telegram alerts.
Everything below uses free plans: **Render** (web app), **Neon** (database), **cron-job.org** (hourly trigger), **Telegram** (alerts), **Yahoo Finance** (prices).

- Calls are shared with everyone who has an account.
- Each person's buys are visible only to them.
- Prices are checked hourly on trading days, even when nobody has the page open.
- One shared Telegram bot posts alerts when a call comes near its buy price (±5% of entry), hits a target, or hits its stop loss, plus a morning buy-zone summary. Alerts can go to a shared Telegram group.
- NSE and BSE stocks are both supported.
- Prices come from Yahoo Finance and are about 15 minutes delayed.

---

## 1. Put the code on GitHub

1. Create a new **private** repository on GitHub (e.g. `trade-tracker`).
2. Upload everything in this folder to it (or `git init`, `git add .`, `git commit -m "Trade tracker"`, `git push`).
   Do **not** upload a `.env` file.

## 2. Create the database (Neon, free)

1. Sign up at **neon.tech** and create a project (region: Singapore or Mumbai if offered, closest to India).
2. On the project dashboard, click **Connect** and copy the connection string.
   It looks like `postgresql://user:password@ep-xxxx.ap-southeast-1.aws.neon.tech/neondb?sslmode=require`.
3. Keep it handy for step 3. The app creates its tables by itself on first start.

## 3. Create the Telegram bot (free)

1. In Telegram, open **@BotFather**, send `/newbot`, pick a name and a username ending in `bot`.
2. BotFather replies with a **token** like `123456789:AA...`. Keep it for the next step.

## 4. Deploy on Render (free)

1. Sign up at **render.com** and connect your GitHub account.
2. Click **New → Web Service**, pick your repository.
3. Settings:
   - **Runtime:** Node
   - **Build command:** `npm install`
   - **Start command:** `npm start`
   - **Instance type:** Free
4. Under **Environment Variables**, add:

   | Key | Value |
   |---|---|
   | `DATABASE_URL` | the Neon connection string from step 2 |
   | `SESSION_SECRET` | any long random text (30+ characters) |
   | `INVITE_CODE` | a code you'll give your friend so they can sign up |
   | `CRON_SECRET` | another long random text (used by the hourly trigger) |
   | `TELEGRAM_BOT_TOKEN` | the token from step 3 |
   | `NODE_ENV` | `production` |

5. Click **Create Web Service**. When the log says `Trade tracker on :10000 (postgres store)`, open your app URL, e.g. `https://trade-tracker-xxxx.onrender.com`.

(Alternatively use **New → Blueprint**: Render reads `render.yaml`, generates `SESSION_SECRET` and `CRON_SECRET`, and asks you for the rest.)

## 5. First use

1. Open the app, click **New here? Create an account**, enter email, password, your name and the invite code.
2. **Load the report calls:** open **Settings → Import backup** and choose `data/report-calls.json` from this folder. It adds the 145 calls from the City Equity Research report. (Running it twice is safe: it updates, it doesn't duplicate.)
3. **Telegram alerts:** open your bot in Telegram and press **Start**. Then message **@userinfobot** to get your chat id (a number). Paste it in **Settings → Telegram chat id → Save**, then **Send test alert**.
4. Share the app URL and the invite code with your friend. They create their own account and do step 3 for their own alerts.

## 6. Hourly price check (cron-job.org, free)

Render's free service sleeps after ~15 minutes with no visitors, so an outside scheduler wakes it up each hour.

1. Sign up at **cron-job.org** → **Create cronjob**.
2. **URL:** `https://YOUR-APP.onrender.com/api/cron/check?key=YOUR_CRON_SECRET`
3. **Schedule:** custom → minutes `30`, hours `9-15`, days of week Monday–Friday, **time zone Asia/Kolkata**.
   This runs 9:30, 10:30, … 3:30 pm. Optionally add a second job at **15:40** for closing prices.
4. Save, then click **Test run**. It should answer `{"started":true}` (or `{"skipped":"Market closed"}` outside market hours).

The server only checks during market hours (Mon–Fri 9:15 am–3:45 pm IST), so extra runs are harmless.
Outside market hours it still fetches a price for any stock that has none yet.
To force a check anytime: add `&force=1` to the URL, or tap **Check now** in the app.

---

## 7. Group alerts and the morning summary

**Shared group (recommended).** One bot serves everyone.
1. In Telegram, create a group (e.g. "Trade Calls") and add your friend and your bot.
2. Send any message in the group (e.g. "hi"), so the bot sees the group.
3. In the app: **Settings → Group alerts → Link group**. A confirmation appears in the group.
4. Tap **Send test to group** to check.

What goes where:

| Alert | Group | Private chat with the bot |
|---|---|---|
| Near buy price (within ±5% of entry, either side) | ✅ | – |
| Target 1, final target, stop loss | ✅ | Only people who hold that call get their own P&L |
| Morning buy-zone summary | ✅ | – |

Without a linked group, every alert goes to each person's private chat instead.

Alerts don't repeat: "near buy price" fires when a stock enters the zone, and again only after it has left and come back.
To change the zone width, set `BUY_ZONE_PCT` in Render's Environment (e.g. `3`).

**Morning summary.** Add a second job on cron-job.org:
- **URL:** `https://YOUR-APP.onrender.com/api/cron/summary?key=YOUR_CRON_SECRET`
- **Schedule:** 9:05, Monday–Friday, time zone Asia/Kolkata.

It refreshes prices, then posts the open buy calls within ±5% of entry, closest first. You can also send it any time from **Settings → Send buy-zone summary now**.

## BSE stocks

When adding a call, pick the stock from the search list (it shows `· NSE` or `· BSE`) or choose **Exchange → BSE**.
A pasted call that mentions "BSE" is set to BSE automatically. BSE prices come from Yahoo's `.BO` tickers.

## Good to know

- **First load can be slow.** After a quiet spell, Render takes 30–60 seconds to wake the app. That's normal on the free plan.
- **Alerts fire once per change.** A call alerts when it first reaches Target 1, the final target or its stop loss. When a call is first seen (for example right after importing), its current state is recorded silently, so you don't get a flood of old alerts.
- **Text levels** ("NA", "Open") never trigger alerts. Only numeric stop loss and targets do.
- **Market holidays** aren't known to the app. On a holiday it just re-reads the previous close.
- **Missing prices.** If "Last check" says *No price for XYZ*, the symbol doesn't match Yahoo's ticker on that exchange. Delete the call and add it again by picking the stock from the search list.
- **Backups.** Use **Settings → Download backup** now and then. It saves all calls plus your own buys as a JSON file you can re-import.
- **Free plan limits change.** Check Render's and Neon's pricing pages if something stops working.
- **Yahoo Finance** is free and unofficial. If it changes, prices stop updating until the code is adjusted; the rest of the app keeps working and you can type prices by hand.

## Running on your computer

```bash
npm install
INVITE_CODE=test node src/server.js          # in-memory data, lost on restart
# or with a real database:
DATABASE_URL=postgresql://... INVITE_CODE=test SESSION_SECRET=some-long-secret node src/server.js
```
Open http://localhost:3000.

## Files

| Path | What it is |
|---|---|
| `src/server.js` | Web server and API |
| `src/store.js` | Database (Postgres, or in-memory when `DATABASE_URL` is unset) |
| `src/check.js` | Hourly price check and Telegram alerts |
| `src/market.js` | Yahoo Finance prices and stock search |
| `src/auth.js` | Passwords and login sessions |
| `src/logic.js` | Call status rules, market hours, input checks |
| `public/index.html` | The app page |
| `data/report-calls.json` | The 145 report calls to import |
| `scripts/import-calls.js` | Same import from the command line: `DATABASE_URL=... npm run import-calls` |
