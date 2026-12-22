# ArthaDesk — Indian Market Pre-Market & Intraday Research Assistant

A real-time Indian market research desk built with **FastAPI** and vanilla HTML/CSS/JS, ready for zero-configuration deployment on **Vercel**.

## Features
- **Morning Brief**: Global-to-India opening cue score (`-100` to `+100`), US/Asia/Europe indices, India VIX regime, macro drivers (`USD/INR`, Brent Crude, Gold, US 10Y, DXY), sector impact matrix, and NIFTY/BANKNIFTY intraday plan cards.
- **Intraday Screener**: Live technical analysis of 28 liquid NSE F&O stocks (plus custom symbol lookup) with CPR, Classic Pivots, EMA 9/20/50, RSI(14), ATR(14), RVOL, conditional long/short triggers, and a slide-over candlestick research drawer.
- **Options Desk**: Black-Scholes theoretical option chain & Greeks (`Delta`, `Theta/d`, `Vega`) calibrated to live spot & India VIX, strategy builder (`Long CE/PE`, `Bull Call Spread`, `Bear Put Spread`, `Iron Condor`, `Short Strangle`), and SVG payoff curve.
- **Global & India News**: Live aggregation across 6 RSS feeds (Economic Times, LiveMint, Moneycontrol, Google News India, CNBC Markets, BBC Business) with sector/ticker tagging and sentiment scoring.
- **Risk Desk & Paper Journal**: Position sizing, indicative NSE statutory charges calculator (Brokerage, STT, Stamp Duty, Exchange Txn, SEBI fees, 18% GST), daily max-loss circuit breaker, pre-trade checklist, and `localStorage` paper trade journal.

## Local Run
```bash
pip install -r requirements.txt
./run.sh
```

## Deploy on Vercel (from GitHub)
1. Open [vercel.com/new](https://vercel.com/new).
2. Import this GitHub repository.
3. Vercel automatically detects **FastAPI** (`server.py` + `requirements.txt` + `vercel.json`) — click **Deploy**.

> **Disclaimer**: ArthaDesk is an educational quantitative research and scenario-analysis tool — **not** a SEBI-registered Research Analyst (RA) or Investment Adviser (IA). It does not guarantee market direction. Intraday and F&O trading carry high risk of capital loss.
