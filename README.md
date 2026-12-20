# TradingTrainer

Practise trading Nasdaq-100 futures (MNQ and NQ) on replayed sessions that play out tick by tick, on a chart laid out like the charting terminals traders use every day. Trade at the bid and ask, under prop firm evaluation rules if you like, with GEX levels on the chart, and get coached on every trade. Lessons, a journal and progress stats are built in.

- **Real data:** actual CME Nasdaq-100 futures for any day since June 2010, through Databento (each trader's own key, or the site owner's), with 1-second bars for the replay.
- **Live-feeling replay:** any day or a random day with the date hidden. The market clock runs at 1x (real time) up to 600x; every minute plays out second by second, so the candle forms, the price label ticks and a countdown shows the time left in the candle. Forward jumps to the close of the next candle; Jump to skips ahead to the open, 08:30, the cash open and so on.
- **Chart:** a full-screen terminal layout: symbol and interval bar, drawing tools down the left, legend with OHLC and indicator values, buy and sell buttons on the chart, price scale labels, % / log / auto scale, a right-click trade menu, an order panel and widgets on the right and an account manager along the bottom. Candles, hollow candles, bars, line, area and Heikin Ashi; 1 minute to 4 hours; EMA, VWAP, Bollinger Bands, volume, RSI, MACD. Trend line, horizontal line and ray, vertical line, Fibonacci retracement, rectangle, long/short position, price range (or Shift+drag) and text, with colours, widths and Ctrl+Z. Dark, dark blue and light themes.
- **Realistic fills:** market orders buy the ask and sell the bid (the spread widens when the market is thin or fast), stops fill at the next price after they trigger and slip in fast moves, and resting limit orders wait in the queue: they fill once the volume ahead of you has traded at your price, or when price trades through it. Large orders walk the book. Orders and positions sit on the chart as lines you can drag; drag the position line out to set a stop or target.
- **Evaluation accounts:** a paper account whose balance carries over, or generic prop firm evaluations (end-of-day or intraday trailing drawdown, daily loss limit, contract limits, profit target, minimum days). A breach flattens the position and locks trading, the way a funded-account evaluation does.
- **GEX levels:** call wall, put wall, zero gamma and the largest positive and negative strikes, plus a gamma profile by strike, calculated from every NQ option's open interest and settlement price on the session before the replay day (Black-76 gamma). Practice days use a generated options chain.
- **ICT Levels Helper:** a port of Noel's TradingView indicator (v5.0): FVGs with CE and mitigation vs invalidation, IFVGs, rejection blocks, Asia/London/New York ranges after each session closes, the New Week Opening Gap, previous day high/low, the 00:00 open and a daily bias panel locked at the New York open. Worked out on closed candles only; settings are under **Indicators**.
- **Coach:** rule-based notes on every trade (stop size against ATR, trend, chasing, key levels, sweeps, fair value gaps, timing, exits) and an optional AI review written by Claude.
- **Learn:** six lessons with replay exercises and quizzes.
- **Stats:** equity, results in R, win rate, expectancy, drawdown, MAE/MFE, P/L by hour and weekday, recurring mistakes.
- **Accounts:** sign up with email; sessions, trades and lesson progress are saved privately per user.
- **Installable:** add it to a phone home screen or install it from Chrome/Edge like an app.

The site runs without any accounts or keys. In that **guest mode** the journal is kept in the browser and the AI coach is off. Each feature switches on when you add its keys.

---

## 1. Run it on your computer

1. Install **Node.js 20 or newer** from <https://nodejs.org> (the LTS version).
2. Open a terminal in this folder and run:
   ```sh
   npm install
   npm run dev
   ```
3. Open <http://localhost:3000>.

`npm run build` followed by `npm start` runs the production version.

## 2. Turn on accounts (Supabase, free tier is enough)

1. Create a project at <https://supabase.com> (keep the default security options).
2. In the project, open **SQL Editor**, paste the contents of `supabase/migrations/0001_init.sql` and click **Run**. This creates the tables, gives signed-in users access to them and locks each one so users only ever see their own rows.
3. Open **Authentication → URL Configuration**:
   - **Site URL:** your site's address, e.g. `https://your-site.vercel.app` (or `http://localhost:3000` if you only run it locally).
   - **Redirect URLs:** add `https://your-site.vercel.app/**` and `http://localhost:3000/**`.
4. Click **Connect** at the top of the project page and pick **Next.js**. It shows the two values you need:
   ```sh
   NEXT_PUBLIC_SUPABASE_URL=https://xxxx.supabase.co
   NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=sb_publishable_...
   ```
5. Put them in Vercel (**Settings → Environment Variables**, then redeploy) or, to run locally, in a `.env.local` file copied from `.env.example`, then restart `npm run dev`. A **Sign in** button appears in the top bar.

**Emails:** Supabase's built-in email sender only delivers to the email addresses of your Supabase team (that is, you) and only a couple of messages per hour. So that other people can sign up, turn off **Confirm email** in the Email provider settings (**Authentication → Sign In / Providers**). Sign-in links and password-reset emails still only reach your own address until you add your own SMTP provider under **Authentication → Emails**, which needs a domain of your own.

**Free plan:** Supabase pauses free projects after 7 days of low activity (it emails a warning first). If sign-in stops working after a quiet spell, open the project in Supabase and click **Resume project**.

Sessions traded as a guest stay in that browser. After signing in, the Stats page offers to move them into the account.

## 3. Turn on the AI coach (Claude API)

1. Create an API key at <https://console.anthropic.com>.
2. Add it to `.env.local`:
   ```sh
   ANTHROPIC_API_KEY=sk-ant-...
   COACH_MODEL=claude-haiku-5-5   # fast and cheap; claude-sonnet-5-5 writes deeper reviews
   COACH_DAILY_LIMIT=40           # reviews per signed-in user per 24 hours
   ```
3. Restart. Closed trades get an **Ask the AI coach** button in the Coach card and in the Trades tab.

The key stays on the server (`src/app/api/coach/route.ts`). When accounts are on, only signed-in users can request reviews, up to the daily limit. Without accounts, anyone who opens the site can use the coach (limited per IP address), so turn on accounts before you put the key on a public site. Each review is one short request; check Anthropic's pricing page for current costs.

## 4. Put it online (Vercel)

1. Put this folder in a GitHub repository (GitHub Desktop is the easiest way if you are new to git).
2. Go to <https://vercel.com>, sign in with GitHub, click **Add New → Project** and import the repository. Vercel detects Next.js; keep the defaults.
3. Under **Environment Variables**, add the same variables as in `.env.local`, then click **Deploy**.
4. In Supabase, set the **Site URL** to your Vercel address and add `https://YOUR-SITE.vercel.app/auth/callback` to the **Redirect URLs**.
5. Optional: add your own domain under **Vercel → Project → Settings → Domains**, then update the Supabase URLs again.

Every push to the main branch redeploys automatically. Variables that start with `NEXT_PUBLIC_` are baked in at build time, so redeploy after changing them.

## 5. Install it like an app

- **iPhone/iPad:** open the site in Safari → Share → **Add to Home Screen**.
- **Android:** open it in Chrome → menu → **Install app**.
- **Desktop:** Chrome or Edge show an install icon in the address bar.

It opens full screen on the replay, with its own icon.

## 6. Real market data

The built-in sample sessions are **generated**: they behave like NQ (quiet Asia, London pick-up, 08:30 spikes, fast open, lunch lull) but are not history. The replay can also load **real CME Nasdaq-100 futures** (front-month NQ, 1-minute bars) for any day since June 2010, straight from [Databento](https://databento.com). Opening a day fetches that session plus the four before it (for the indicators and prior-day levels); days you have opened are kept in the browser, so opening them again costs nothing.

On real days the replay also uses:

- **1-second bars** (`/api/ticks`), fetched two hours of the session at a time as the replay reaches them, so every minute plays out the way it traded. Switch this off under **Data** to save credit; each minute is then filled in with a path through its exact open, high, low and close.
- **GEX levels** (`/api/gex`): the server downloads the instrument definitions of every NQ option family (quarterly, month-end, and the Monday to Friday weeklies) and the previous session's settlement prices and open interest, works out each option's implied volatility and gamma, and sends back only the levels. That download is a few tens of megabytes, so the first time you open a day it takes several seconds and uses more Databento credit than the bars; after that the day's levels are saved in the browser. Turn GEX off in the GEX panel (or **Indicators**) to skip it.

There are two ways to pay for and license that data:

- **Each trader uses their own key.** In the replay, open **Data**, paste a Databento API key and click **Save**. New Databento accounts get $125 of free credit, and each day uses a small amount of it. The key is kept in that browser and sent with each request for bars; the site doesn't store or log it.
- **The site owner's key, for the owner only.** Add these in Vercel (**Settings → Environment Variables**), then redeploy:
  ```sh
  DATABENTO_API_KEY=db-...
  DATA_OWNER_EMAILS=you@example.com   # accounts allowed to use the site's key, comma-separated
  ```
  Signed-in accounts on that list get real data on every device without pasting a key. This needs accounts (section 2).

**Licensing:** real CME data is licensed to whoever pays for it. A personal Databento account covers your own use, which is why the site's key is limited to `DATA_OWNER_EMAILS` and everyone else brings their own key. Showing real data from your account to other users needs a distribution licence (for example Databento's plans that include external distribution).

You can still import files: open **Data → Choose CSV file** in the replay, or drop a file onto the chart (the data stays in that browser). `scripts/fetch_nq_databento.py` downloads NQ or MNQ bars from Databento into the right format:
```sh
pip install databento
export DATABENTO_API_KEY=db-...        # Windows PowerShell: $env:DATABENTO_API_KEY="db-..."
python scripts/fetch_nq_databento.py --start 2025-01-01 --end 2025-04-01
```
It prints the cost and asks before downloading. TradingView and NinjaTrader exports work too.

## Project layout

```
src/app/            pages: / (home), /replay, /learn, /stats, /login, /account, auth routes, /api/coach, /api/bars, /api/ticks, /api/gex
src/components/     React components (nav, trainer host, stats, lessons, auth forms)
src/lib/engine.js   market data, indicators, order simulator, statistics, coaching rules (no DOM)
src/lib/trainer.js  the replay screen: chart, market clock, orders on the chart, drawings, panels, widgets
src/lib/trainerMarkup.ts, src/app/tv.css   its layout and styles
src/lib/ticks.js    second-by-second paths, bid/ask quotes, queue estimates, compact 1-second bars (no DOM)
src/lib/prop.js     paper and evaluation accounts: drawdown, daily loss, targets (no DOM)
src/lib/gex.js      Black-76, implied volatility, gamma exposure levels, generated chains (no DOM)
src/lib/gexData.js  turns Databento options definitions and statistics into GEX levels
src/lib/ict.js      ICT Levels Helper: zones, sessions, opening gap, daily levels and bias (no DOM)
src/lib/journal.ts  where sessions are saved: browser (guest) or Supabase (signed in)
src/lib/lessons.ts  lesson text and quizzes
src/lib/coachPrompt.ts  the AI coach prompt and input checks
src/lib/databento.js    Databento request and response handling (bars, options, CSV reader)
src/lib/dataAccess.ts   who may use which Databento key, shared by the data routes
supabase/migrations/    database tables and row-level security
scripts/            Databento download script
tests/              engine tests (npm test) and a browser test (tests/e2e.mjs)
```

## Tests

```sh
npm test                                  # engine, ICT levels, and tick paths, bid/ask fills, evaluation rules, GEX
npm run typecheck
npm run build && npm start                # then, in a second terminal:
npm i -D playwright && npx playwright install chromium
node tests/e2e.mjs http://localhost:3000  # clicks through the whole site in a real browser
node tests/e2e-chart.mjs http://localhost:3000  # drawings vs panning, panels, fullscreen, ICT overlay
node tests/e2e-trading.mjs http://localhost:3000  # market clock, bid/ask, orders, evaluation breach, GEX, themes
```

To test real data without a Databento key, run the stand-in API and point the app at it (it also serves 1-second bars and options definitions and statistics in Databento's CSV layout):
```sh
node tests/mock-databento.mjs 4010
DATABENTO_BASE_URL=http://localhost:4010 npm start
node tests/e2e-real.mjs http://localhost:3000 http://localhost:4010
```

## Next steps

- Real data for every user without their own key: needs a data licence that allows distribution.
- More markets: OMXS30 and US stocks (the engine is market-agnostic; contract specs live in `INSTRUMENTS`).
- Options module with modelled prices (the Black-76 code for GEX is a start).
- A depth-of-market ladder.
- Teacher features: share a scenario (day, start time, task) with a class and compare results.

TradingTrainer is an educational simulator. Nothing in it is investment advice, and results in practice do not predict real results.
