"""Live global & Indian market data engine with technical levels and Black-Scholes options math.

Uses Yahoo Finance public chart API via Python stdlib (no heavy dependencies)
with concurrent fetching and TTL caching so the research desk stays snappy.
"""

from __future__ import annotations

import concurrent.futures
import datetime as dt
import json
import math
import statistics
import time
import urllib.parse
import urllib.request
from typing import Any

import groww_client

USER_AGENT = "Mozilla/5.0"
IST = dt.timezone(dt.timedelta(hours=5, minutes=30))


def _groww_symbol_for(yf_symbol: str) -> str | None:
    if yf_symbol == "^NSEI":
        return "NSE_NIFTY"
    if yf_symbol == "^NSEBANK":
        return "NSE_BANKNIFTY"
    if yf_symbol == "^BSESN":
        return "BSE_SENSEX"
    if yf_symbol == "^INDIAVIX":
        return "NSE_INDIAVIX"
    if yf_symbol.endswith(".NS"):
        return f"NSE_{yf_symbol[:-3]}"
    if yf_symbol.endswith(".BO"):
        return f"BSE_{yf_symbol[:-3]}"
    return None

# Global, macro, and Indian benchmark definitions
GLOBAL_MARKETS: list[dict[str, str]] = [
    {"symbol": "^NSEI", "label": "NIFTY 50", "region": "India", "role": "Benchmark", "weight": "0"},
    {"symbol": "^NSEBANK", "label": "BANK NIFTY", "region": "India", "role": "Banking", "weight": "0"},
    {"symbol": "^BSESN", "label": "SENSEX", "region": "India", "role": "Benchmark", "weight": "0"},
    {"symbol": "^INDIAVIX", "label": "India VIX", "region": "India", "role": "Volatility", "weight": "-1.2"},
    {"symbol": "^GSPC", "label": "S&P 500", "region": "US", "role": "Global Risk", "weight": "1.6"},
    {"symbol": "^IXIC", "label": "Nasdaq", "region": "US", "role": "Tech / IT Cue", "weight": "1.3"},
    {"symbol": "^DJI", "label": "Dow Jones", "region": "US", "role": "Cyclicals", "weight": "0.9"},
    {"symbol": "^N225", "label": "Nikkei 225", "region": "Asia", "role": "Asia Open", "weight": "0.8"},
    {"symbol": "^HSI", "label": "Hang Seng", "region": "Asia", "role": "EM / Metals", "weight": "0.7"},
    {"symbol": "^KS11", "label": "KOSPI", "region": "Asia", "role": "Asia Tech", "weight": "0.6"},
    {"symbol": "^FTSE", "label": "FTSE 100", "region": "Europe", "role": "Europe", "weight": "0.5"},
    {"symbol": "^GDAXI", "label": "DAX", "region": "Europe", "role": "Europe", "weight": "0.5"},
]

MACRO_MARKETS: list[dict[str, str]] = [
    {"symbol": "INR=X", "label": "USD / INR", "unit": "₹", "impact": "Higher weakens INR; helps IT/Pharma, pressures importers"},
    {"symbol": "BZ=F", "label": "Brent Crude", "unit": "$", "impact": "Higher pressures Paints, Aviation & OMCs; helps ONGC/Oil India"},
    {"symbol": "GC=F", "label": "Gold", "unit": "$", "impact": "Risk-off hedge; lifts gold financiers & jewellery retail sentiment"},
    {"symbol": "^TNX", "label": "US 10Y Yield", "unit": "%", "impact": "Higher yields weigh on FII flows, IT valuations & rate-sensitives"},
    {"symbol": "DX-Y.NYB", "label": "Dollar Index", "unit": "", "impact": "Stronger DXY typically creates headwind for Emerging Markets"},
]

SECTOR_INDICES: list[dict[str, str]] = [
    {"symbol": "^NSEBANK", "sector": "Banking", "stocks": "HDFCBANK,ICICIBANK,SBIN,KOTAKBANK,AXISBANK"},
    {"symbol": "^CNXIT", "sector": "IT Services", "stocks": "TCS,INFY,HCLTECH,WIPRO"},
    {"symbol": "^CNXAUTO", "sector": "Auto", "stocks": "MARUTI,M&M,TMPV"},
    {"symbol": "^CNXPHARMA", "sector": "Pharma", "stocks": "SUNPHARMA"},
    {"symbol": "^CNXFMCG", "sector": "FMCG", "stocks": "ITC,HINDUNILVR"},
    {"symbol": "^CNXMETAL", "sector": "Metals", "stocks": "TATASTEEL,ADANIENT"},
    {"symbol": "^CNXENERGY", "sector": "Energy", "stocks": "RELIANCE,ONGC,NTPC,POWERGRID,COALINDIA"},
]

NSE_UNIVERSE: list[dict[str, Any]] = [
    {"symbol": "RELIANCE.NS", "ticker": "RELIANCE", "name": "Reliance Industries", "sector": "Energy", "lot": 250},
    {"symbol": "TCS.NS", "ticker": "TCS", "name": "Tata Consultancy Services", "sector": "IT Services", "lot": 175},
    {"symbol": "HDFCBANK.NS", "ticker": "HDFCBANK", "name": "HDFC Bank", "sector": "Banking", "lot": 550},
    {"symbol": "ICICIBANK.NS", "ticker": "ICICIBANK", "name": "ICICI Bank", "sector": "Banking", "lot": 700},
    {"symbol": "INFY.NS", "ticker": "INFY", "name": "Infosys", "sector": "IT Services", "lot": 400},
    {"symbol": "BHARTIARTL.NS", "ticker": "BHARTIARTL", "name": "Bharti Airtel", "sector": "Telecom", "lot": 475},
    {"symbol": "SBIN.NS", "ticker": "SBIN", "name": "State Bank of India", "sector": "Banking", "lot": 750},
    {"symbol": "ITC.NS", "ticker": "ITC", "name": "ITC Ltd", "sector": "FMCG", "lot": 1600},
    {"symbol": "LT.NS", "ticker": "LT", "name": "Larsen & Toubro", "sector": "Infra", "lot": 150},
    {"symbol": "AXISBANK.NS", "ticker": "AXISBANK", "name": "Axis Bank", "sector": "Banking", "lot": 625},
    {"symbol": "KOTAKBANK.NS", "ticker": "KOTAKBANK", "name": "Kotak Mahindra Bank", "sector": "Banking", "lot": 400},
    {"symbol": "BAJFINANCE.NS", "ticker": "BAJFINANCE", "name": "Bajaj Finance", "sector": "Financials", "lot": 125},
    {"symbol": "HINDUNILVR.NS", "ticker": "HINDUNILVR", "name": "Hindustan Unilever", "sector": "FMCG", "lot": 300},
    {"symbol": "MARUTI.NS", "ticker": "MARUTI", "name": "Maruti Suzuki", "sector": "Auto", "lot": 50},
    {"symbol": "M&M.NS", "ticker": "M&M", "name": "Mahindra & Mahindra", "sector": "Auto", "lot": 200},
    {"symbol": "TMPV.NS", "ticker": "TMPV", "name": "Tata Motors PV", "sector": "Auto", "lot": 800},
    {"symbol": "SUNPHARMA.NS", "ticker": "SUNPHARMA", "name": "Sun Pharma", "sector": "Pharma", "lot": 350},
    {"symbol": "TATASTEEL.NS", "ticker": "TATASTEEL", "name": "Tata Steel", "sector": "Metals", "lot": 5500},
    {"symbol": "TITAN.NS", "ticker": "TITAN", "name": "Titan Company", "sector": "Consumer", "lot": 175},
    {"symbol": "ASIANPAINT.NS", "ticker": "ASIANPAINT", "name": "Asian Paints", "sector": "Paints", "lot": 200},
    {"symbol": "NTPC.NS", "ticker": "NTPC", "name": "NTPC Ltd", "sector": "Energy", "lot": 1500},
    {"symbol": "POWERGRID.NS", "ticker": "POWERGRID", "name": "Power Grid Corp", "sector": "Energy", "lot": 1800},
    {"symbol": "HCLTECH.NS", "ticker": "HCLTECH", "name": "HCL Technologies", "sector": "IT Services", "lot": 350},
    {"symbol": "WIPRO.NS", "ticker": "WIPRO", "name": "Wipro", "sector": "IT Services", "lot": 3000},
    {"symbol": "INDIGO.NS", "ticker": "INDIGO", "name": "InterGlobe Aviation", "sector": "Aviation", "lot": 150},
    {"symbol": "ONGC.NS", "ticker": "ONGC", "name": "ONGC", "sector": "Energy", "lot": 1925},
    {"symbol": "COALINDIA.NS", "ticker": "COALINDIA", "name": "Coal India", "sector": "Energy", "lot": 1350},
    {"symbol": "ADANIENT.NS", "ticker": "ADANIENT", "name": "Adani Enterprises", "sector": "Metals", "lot": 300},
]

COMPANY_ALIASES: dict[str, str] = {
    "NIFTY": "^NSEI",
    "NIFTY 50": "^NSEI",
    "NIFTY50": "^NSEI",
    "BANKNIFTY": "^NSEBANK",
    "BANK NIFTY": "^NSEBANK",
    "NIFTYBANK": "^NSEBANK",
    "SENSEX": "^BSESN",
    "TATA MOTORS": "TMPV.NS",
    "TATAMOTORS": "TMPV.NS",
    "TATA MOTOR": "TMPV.NS",
    "RELIANCE": "RELIANCE.NS",
    "RELIANCE INDUSTRIES": "RELIANCE.NS",
    "RIL": "RELIANCE.NS",
    "HDFC": "HDFCBANK.NS",
    "HDFC BANK": "HDFCBANK.NS",
    "ICICI": "ICICIBANK.NS",
    "ICICI BANK": "ICICIBANK.NS",
    "SBI": "SBIN.NS",
    "STATE BANK": "SBIN.NS",
    "STATE BANK OF INDIA": "SBIN.NS",
    "INFOSYS": "INFY.NS",
    "AIRTEL": "BHARTIARTL.NS",
    "BHARTI AIRTEL": "BHARTIARTL.NS",
    "MARUTI": "MARUTI.NS",
    "MARUTI SUZUKI": "MARUTI.NS",
    "MAHINDRA": "M&M.NS",
    "L&T": "LT.NS",
    "LARSEN": "LT.NS",
    "HUL": "HINDUNILVR.NS",
    "HINDUSTAN UNILEVER": "HINDUNILVR.NS",
    "ASIAN PAINTS": "ASIANPAINT.NS",
    "BAJAJ FINANCE": "BAJFINANCE.NS",
    "SUN PHARMA": "SUNPHARMA.NS",
    "TATA STEEL": "TATASTEEL.NS",
    "COAL INDIA": "COALINDIA.NS",
    "ADANI": "ADANIENT.NS",
    "ADANI ENTERPRISES": "ADANIENT.NS",
    "ZOMATO": "ETERNAL.NS",
    "ETERNAL": "ETERNAL.NS",
    "INDIGO": "INDIGO.NS",
}


def resolve_nse_symbol(query: str) -> str:
    raw = query.strip().upper()
    if raw in COMPANY_ALIASES:
        return COMPANY_ALIASES[raw]
    for item in NSE_UNIVERSE:
        if raw == item["ticker"] or raw in item["name"].upper():
            return item["symbol"]
    if raw.startswith("^") or raw.endswith(".NS") or raw.endswith(".BO"):
        return raw
    return f"{raw.replace(' ', '')}.NS"


def fetch_live_ticks(symbols: list[str]) -> dict[str, dict[str, Any]]:
    """Fetch near-real-time LTP and day % change for a list of symbols in parallel."""
    clean = [s.strip() for s in symbols if s.strip()][:20]
    if not clean:
        return {}

    def _one(sym: str) -> tuple[str, dict[str, Any] | None]:
        encoded = urllib.parse.quote(sym)
        url = f"https://query1.finance.yahoo.com/v8/finance/chart/{encoded}?interval=1m&range=1d&includePrePost=false"
        try:
            req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
            with urllib.request.urlopen(req, timeout=4) as resp:
                raw = json.loads(resp.read().decode("utf-8"))
            res = (raw.get("chart") or {}).get("result")
            if not res:
                return sym, None
            m = res[0].get("meta") or {}
            price = m.get("regularMarketPrice")
            prev = m.get("chartPreviousClose") or m.get("previousClose")
            if price is None:
                return sym, None
            price_f = round(float(price), 2)
            prev_f = float(prev) if prev else price_f
            chg = round(price_f - prev_f, 2)
            pct = round((chg / prev_f) * 100.0, 2) if prev_f else 0.0
            return sym, {"price": price_f, "change": chg, "change_pct": pct}
        except Exception:
            return sym, None

    out: dict[str, dict[str, Any]] = {}
    with concurrent.futures.ThreadPoolExecutor(max_workers=min(10, len(clean))) as ex:
        for sym, val in ex.map(_one, clean):
            if val is not None:
                out[sym] = val
    return out

INDEX_OPTIONS_SPECS: dict[str, dict[str, Any]] = {
    "NIFTY": {"symbol": "^NSEI", "label": "NIFTY 50", "lot": 75, "step": 50, "expiry_weekday": 1},  # Tuesday/Thursday configurable
    "BANKNIFTY": {"symbol": "^NSEBANK", "label": "BANK NIFTY", "lot": 30, "step": 100, "expiry_weekday": 1},
    "SENSEX": {"symbol": "^BSESN", "label": "SENSEX", "lot": 20, "step": 100, "expiry_weekday": 3},
}

# Lightweight in-memory TTL cache
_CACHE: dict[str, tuple[float, Any]] = {}


def _cache_get(key: str, ttl: int) -> Any | None:
    entry = _CACHE.get(key)
    if entry and (time.time() - entry[0]) < ttl:
        return entry[1]
    return None


def _cache_set(key: str, value: Any) -> Any:
    _CACHE[key] = (time.time(), value)
    return value


def get_market_session_ist() -> dict[str, Any]:
    now_ist = dt.datetime.now(IST)
    weekday = now_ist.weekday()  # 0=Mon .. 6=Sun
    hhmm = now_ist.hour * 60 + now_ist.minute

    if weekday >= 5:
        status = "CLOSED"
        label = "Weekend — Next Pre-Open Mon 09:00 IST"
    elif hhmm < 9 * 60:
        status = "PRE_MARKET"
        label = "Pre-Market Research Window (Opens 09:15 IST)"
    elif hhmm < 9 * 60 + 15:
        status = "PRE_OPEN"
        label = "NSE Pre-Open Call Auction (09:00–09:15 IST)"
    elif hhmm < 15 * 60 + 30:
        status = "LIVE"
        label = "NSE/BSE Live Intraday Session"
    elif hhmm < 16 * 60:
        status = "CLOSING"
        label = "Post-Close Session (15:30–16:00 IST)"
    else:
        status = "CLOSED"
        label = "After Market Hours — Preparing Next Day Plan"

    return {
        "ist_time": now_ist.strftime("%d %b %Y, %H:%M IST"),
        "ist_short": now_ist.strftime("%H:%M IST"),
        "weekday": now_ist.strftime("%A"),
        "status": status,
        "label": label,
    }


def _fetch_chart(symbol: str, interval: str = "1d", range_: str = "3mo", timeout: int = 7) -> dict[str, Any] | None:
    cache_key = f"chart:{symbol}:{interval}:{range_}"
    cached = _cache_get(cache_key, ttl=45 if interval == "1d" else 25)
    if cached is not None:
        return cached

    encoded = urllib.parse.quote(symbol)
    for host in ("query1.finance.yahoo.com", "query2.finance.yahoo.com"):
        url = f"https://{host}/v8/finance/chart/{encoded}?interval={interval}&range={range_}&includePrePost=false"
        try:
            req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                raw = json.loads(resp.read().decode("utf-8"))
            result = raw.get("chart", {}).get("result")
            if result:
                return _cache_set(cache_key, result[0])
        except Exception:
            continue

    stale = _CACHE.get(cache_key)
    return stale[1] if stale else None


def _extract_candles(chart_data: dict[str, Any]) -> list[dict[str, float | int | str]]:
    timestamps = chart_data.get("timestamp") or []
    quote = (chart_data.get("indicators", {}).get("quote") or [{}])[0]
    opens = quote.get("open") or []
    highs = quote.get("high") or []
    lows = quote.get("low") or []
    closes = quote.get("close") or []
    vols = quote.get("volume") or []

    candles: list[dict[str, float | int | str]] = []
    for i, ts in enumerate(timestamps):
        c = closes[i] if i < len(closes) else None
        h = highs[i] if i < len(highs) else None
        l = lows[i] if i < len(lows) else None
        o = opens[i] if i < len(opens) else None
        v = vols[i] if i < len(vols) else 0
        if None in (o, h, l, c):
            continue
        dt_ist = dt.datetime.fromtimestamp(ts, IST)
        candles.append({
            "t": int(ts),
            "date": dt_ist.strftime("%d %b"),
            "time": dt_ist.strftime("%H:%M"),
            "o": round(float(o), 2),
            "h": round(float(h), 2),
            "l": round(float(l), 2),
            "c": round(float(c), 2),
            "v": int(v or 0),
        })
    return candles


def _quote_summary(symbol: str, chart_data: dict[str, Any] | None) -> dict[str, Any] | None:
    if not chart_data:
        return None
    meta = chart_data.get("meta") or {}
    candles = _extract_candles(chart_data)
    price = meta.get("regularMarketPrice")
    prev_close = meta.get("chartPreviousClose") or meta.get("previousClose")
    if price is None and candles:
        price = candles[-1]["c"]
    if prev_close is None and len(candles) >= 2:
        prev_close = candles[-2]["c"]
    # Prefer prior candle close for 1d change when range > 5d
    if len(candles) >= 2 and abs((meta.get("regularMarketPrice") or 0) - candles[-1]["c"]) < max(0.05, candles[-1]["c"] * 0.03):
        prev_close = candles[-2]["c"]
    if price is None or not prev_close:
        return None

    change = float(price) - float(prev_close)
    pct = (change / float(prev_close)) * 100.0
    spark = [round(c["c"], 2) for c in candles[-20:]]

    return {
        "symbol": symbol,
        "price": round(float(price), 2),
        "prev_close": round(float(prev_close), 2),
        "change": round(change, 2),
        "change_pct": round(pct, 2),
        "currency": meta.get("currency", "INR"),
        "sparkline": spark,
        "high_day": round(float(candles[-1]["h"]), 2) if candles else round(float(price), 2),
        "low_day": round(float(candles[-1]["l"]), 2) if candles else round(float(price), 2),
        "timestamp": meta.get("regularMarketTime"),
    }


def _ema(values: list[float], period: int) -> float:
    if not values:
        return 0.0
    if len(values) < period:
        return sum(values) / len(values)
    k = 2 / (period + 1)
    ema_val = sum(values[:period]) / period
    for v in values[period:]:
        ema_val = v * k + ema_val * (1 - k)
    return ema_val


def _rsi(closes: list[float], period: int = 14) -> float:
    if len(closes) <= period:
        return 50.0
    gains: list[float] = []
    losses: list[float] = []
    for i in range(1, len(closes)):
        diff = closes[i] - closes[i - 1]
        gains.append(max(diff, 0.0))
        losses.append(max(-diff, 0.0))
    avg_gain = sum(gains[:period]) / period
    avg_loss = sum(losses[:period]) / period
    for i in range(period, len(gains)):
        avg_gain = (avg_gain * (period - 1) + gains[i]) / period
        avg_loss = (avg_loss * (period - 1) + losses[i]) / period
    if avg_loss == 0:
        return 100.0
    rs = avg_gain / avg_loss
    return round(100.0 - (100.0 / (1.0 + rs)), 1)


def _atr(candles: list[dict[str, Any]], period: int = 14) -> float:
    if len(candles) < 2:
        return 0.0
    trs: list[float] = []
    for i in range(1, len(candles)):
        h = float(candles[i]["h"])
        l = float(candles[i]["l"])
        pc = float(candles[i - 1]["c"])
        trs.append(max(h - l, abs(h - pc), abs(l - pc)))
    sample = trs[-period:] if len(trs) >= period else trs
    return sum(sample) / len(sample)


def _fetch_intraday_profile(symbol: str) -> dict[str, Any] | None:
    """Fetch keyless 5-minute intraday candles and compute live VWAP & 15-min ORB."""
    chart_5m = _fetch_chart(symbol, interval="5m", range_="1d")
    if not chart_5m:
        return None
    bars = _extract_candles(chart_5m)
    if not bars:
        return None

    orb_bars = bars[:3]  # First three 5m candles = 09:15-09:30 IST
    orb_high = round(max(float(b["h"]) for b in orb_bars), 2)
    orb_low = round(min(float(b["l"]) for b in orb_bars), 2)
    day_high = round(max(float(b["h"]) for b in bars), 2)
    day_low = round(min(float(b["l"]) for b in bars), 2)

    total_pv = 0.0
    total_v = 0.0
    for b in bars:
        tp = (float(b["h"]) + float(b["l"]) + float(b["c"])) / 3.0
        vol = float(b["v"] or 0)
        if vol > 0:
            total_pv += tp * vol
            total_v += vol
    vwap = round(total_pv / total_v, 2) if total_v > 0 else round(
        sum((float(b["h"]) + float(b["l"]) + float(b["c"])) / 3.0 for b in bars) / len(bars), 2
    )

    return {
        "intraday_candles": bars[-75:],
        "vwap": vwap,
        "orb_high": orb_high,
        "orb_low": orb_low,
        "day_high": day_high,
        "day_low": day_low,
        "session_date": bars[-1]["date"],
    }


def analyze_stock(
    symbol: str,
    meta_info: dict[str, Any] | None = None,
    sector_cue_score: float = 0.0,
    news_score: float = 0.0,
    include_intraday: bool = False,
) -> dict[str, Any] | None:
    """Compute technical levels, CPR, indicators, and conditional intraday trade plans."""
    chart = _fetch_chart(symbol, interval="1d", range_="3mo")
    if not chart:
        return None
    candles = _extract_candles(chart)
    if len(candles) < 15:
        return None

    m = chart.get("meta") or {}
    ltp = float(m.get("regularMarketPrice") or candles[-1]["c"])
    last_c = candles[-1]
    prev_c = candles[-2]
    day_change = ltp - float(prev_c["c"])
    day_change_pct = (day_change / float(prev_c["c"])) * 100.0

    # Prior completed session OHLC for Classic Pivots & CPR
    p_h = float(prev_c["h"])
    p_l = float(prev_c["l"])
    p_c = float(prev_c["c"])
    pivot = (p_h + p_l + p_c) / 3.0
    bc = (p_h + p_l) / 2.0
    tc = (pivot - bc) + pivot
    cpr_low, cpr_high = min(bc, tc), max(bc, tc)
    cpr_width_pct = ((cpr_high - cpr_low) / pivot) * 100.0

    r1 = 2 * pivot - p_l
    s1 = 2 * pivot - p_h
    r2 = pivot + (p_h - p_l)
    s2 = pivot - (p_h - p_l)

    closes = [float(c["c"]) for c in candles]
    vols = [float(c["v"]) for c in candles[-21:-1] if c["v"] > 0]
    avg_vol = statistics.mean(vols) if vols else 1.0
    rvol = round(float(last_c["v"]) / avg_vol, 2) if avg_vol > 0 and last_c["v"] > 0 else 1.0

    ema9 = _ema(closes, 9)
    ema20 = _ema(closes, 20)
    ema50 = _ema(closes, 50)
    rsi14 = _rsi(closes, 14)
    atr14 = _atr(candles, 14)
    atr_pct = (atr14 / ltp) * 100.0 if ltp else 0.0

    # CPR character (trending vs rangebound heuristic)
    if cpr_width_pct < 0.35:
        cpr_type = "Narrow (Breakout Watch)"
    elif cpr_width_pct < 0.75:
        cpr_type = "Moderate"
    else:
        cpr_type = "Wide (Rangebound Bias)"

    # Trend score components (-100 to +100)
    trend_pts = 0.0
    if ltp > ema9:
        trend_pts += 12
    else:
        trend_pts -= 12
    if ema9 > ema20:
        trend_pts += 15
    else:
        trend_pts -= 15
    if ema20 > ema50:
        trend_pts += 13
    else:
        trend_pts -= 13
    if ltp > pivot:
        trend_pts += 10
    else:
        trend_pts -= 10

    mom_pts = 0.0
    if 55 <= rsi14 <= 72:
        mom_pts += 18
    elif rsi14 > 72:
        mom_pts += 6  # overbought caution
    elif 28 <= rsi14 <= 45:
        mom_pts -= 18
    elif rsi14 < 28:
        mom_pts -= 6  # oversold bounce caution

    vol_pts = min(12.0, (rvol - 1.0) * 12.0) if rvol > 1.0 else max(-6.0, (rvol - 1.0) * 6.0)
    if day_change_pct < 0:
        vol_pts = -vol_pts

    raw_score = trend_pts + mom_pts + vol_pts * 0.6 + sector_cue_score * 0.25 + news_score * 0.25
    conviction = max(5, min(95, int(round(50 + raw_score * 0.55))))

    if conviction >= 64:
        bias = "Bullish Bias"
        setup_tag = "Momentum Long" if rsi14 >= 55 else "Pullback Long"
    elif conviction <= 38:
        bias = "Bearish Bias"
        setup_tag = "Breakdown Short" if rsi14 <= 45 else "Fade Rally Short"
    else:
        bias = "Neutral / Two-Way"
        setup_tag = "ORB / Pivot Breakout"

    # Conditional intraday levels anchored to ATR & structure (never blindly hardcoded!)
    risk_unit = max(atr14 * 0.35, ltp * 0.0045)

    # Bullish conditional trigger: above PDH if near, otherwise above TC/Pivot
    bull_trigger = round(max(p_h, cpr_high) if abs(ltp - p_h) / ltp < 0.015 else max(cpr_high, ltp * 1.002), 2)
    bull_sl = round(bull_trigger - risk_unit, 2)
    bull_t1 = round(bull_trigger + risk_unit * 1.6, 2)
    bull_t2 = round(max(r2, bull_trigger + risk_unit * 2.6), 2)
    bull_rr = round((bull_t1 - bull_trigger) / max(0.05, bull_trigger - bull_sl), 2)

    # Bearish conditional trigger: below PDL if near, otherwise below BC/Pivot
    bear_trigger = round(min(p_l, cpr_low) if abs(ltp - p_l) / ltp < 0.015 else min(cpr_low, ltp * 0.998), 2)
    bear_sl = round(bear_trigger + risk_unit, 2)
    bear_t1 = round(bear_trigger - risk_unit * 1.6, 2)
    bear_t2 = round(min(s2, bear_trigger - risk_unit * 2.6), 2)
    bear_rr = round((bear_trigger - bear_t1) / max(0.05, bear_sl - bear_trigger), 2)

    # Analyst rationale points
    notes: list[str] = []
    if ltp > ema20 and ema20 > ema50:
        notes.append("Price trading above rising EMA20 & EMA50 structure.")
    elif ltp < ema20 and ema20 < ema50:
        notes.append("Trading below EMA20 & EMA50; rallies may face supply.")
    else:
        notes.append("Mixed moving-average alignment; wait for opening range confirmation.")

    if rsi14 > 72:
        notes.append(f"RSI ({rsi14}) stretched — avoid chasing gap-ups; watch pullbacks.")
    elif rsi14 < 28:
        notes.append(f"RSI ({rsi14}) oversold — mean-reversion bounce risk if market stabilizes.")
    else:
        notes.append(f"RSI ({rsi14}) in tradable intraday zone.")

    if cpr_width_pct < 0.35:
        notes.append(f"Narrow CPR ({cpr_width_pct:.2f}%) favors a directional breakout day.")
    elif cpr_width_pct >= 0.75:
        notes.append(f"Wide CPR ({cpr_width_pct:.2f}%) often signals rangebound/mean-reverting trade.")

    if rvol >= 1.35:
        notes.append(f"Elevated relative volume ({rvol}x 20-day avg) confirms institutional interest.")

    ticker = (meta_info or {}).get("ticker") or symbol.replace(".NS", "").replace(".BO", "")
    name = (meta_info or {}).get("name") or m.get("shortName") or m.get("longName") or ticker
    sector = (meta_info or {}).get("sector") or "Equity"
    lot = int((meta_info or {}).get("lot") or 1)

    intraday = _fetch_intraday_profile(symbol) if include_intraday else None

    return {
        "symbol": symbol,
        "ticker": ticker,
        "name": name,
        "sector": sector,
        "lot_size": lot,
        "price": round(ltp, 2),
        "prev_close": round(p_c, 2),
        "change": round(day_change, 2),
        "change_pct": round(day_change_pct, 2),
        "pdh": round(p_h, 2),
        "pdl": round(p_l, 2),
        "volume": int(last_c["v"]),
        "rvol": rvol,
        "cpr": {
            "pivot": round(pivot, 2),
            "tc": round(cpr_high, 2),
            "bc": round(cpr_low, 2),
            "width_pct": round(cpr_width_pct, 2),
            "type": cpr_type,
        },
        "pivots": {
            "r2": round(r2, 2),
            "r1": round(r1, 2),
            "p": round(pivot, 2),
            "s1": round(s1, 2),
            "s2": round(s2, 2),
        },
        "indicators": {
            "ema9": round(ema9, 2),
            "ema20": round(ema20, 2),
            "ema50": round(ema50, 2),
            "rsi14": rsi14,
            "atr14": round(atr14, 2),
            "atr_pct": round(atr_pct, 2),
            "expected_range_low": round(ltp - atr14 * 0.65, 2),
            "expected_range_high": round(ltp + atr14 * 0.65, 2),
        },
        "bias": bias,
        "setup_tag": setup_tag,
        "conviction": conviction,
        "score_breakdown": {
            "trend": round(trend_pts, 1),
            "momentum": round(mom_pts, 1),
            "volume": round(vol_pts, 1),
            "global_sector": round(sector_cue_score * 0.25, 1),
            "news": round(news_score * 0.25, 1),
        },
        "bull_plan": {
            "entry": bull_trigger,
            "sl": bull_sl,
            "t1": bull_t1,
            "t2": bull_t2,
            "rr": bull_rr,
            "condition": f"15-min candle close above ₹{bull_trigger:,.2f} with volume confirmation",
        },
        "bear_plan": {
            "entry": bear_trigger,
            "sl": bear_sl,
            "t1": bear_t1,
            "t2": bear_t2,
            "rr": bear_rr,
            "condition": f"15-min candle close below ₹{bear_trigger:,.2f} with selling pressure",
        },
        "notes": notes,
        "candles": candles[-35:],
        "intraday": intraday,
    }


def _compute_global_cue_score(indices: list[dict[str, Any]], macro: list[dict[str, Any]]) -> dict[str, Any]:
    """Weighted global-to-India morning sentiment cue score (-100 to +100)."""
    weight_map = {item["symbol"]: float(item["weight"]) for item in GLOBAL_MARKETS}
    weighted_sum = 0.0
    total_abs_w = 0.0

    for q in indices:
        w = weight_map.get(q["symbol"], 0.0)
        if w == 0.0:
            continue
        # Cap individual move influence so outliers don't distort
        pct = max(-3.5, min(3.5, q["change_pct"]))
        weighted_sum += pct * w
        total_abs_w += abs(w)

    # Macro adjustments: Crude spike, DXY spike, US10Y spike slightly bearish for India equities
    macro_map = {m["symbol"]: m["change_pct"] for m in macro}
    crude_pct = max(-4.0, min(4.0, macro_map.get("BZ=F", 0.0)))
    dxy_pct = max(-2.0, min(2.0, macro_map.get("DX-Y.NYB", 0.0)))
    usdinr_pct = max(-1.5, min(1.5, macro_map.get("INR=X", 0.0)))
    us10y_pct = max(-4.0, min(4.0, macro_map.get("^TNX", 0.0)))

    macro_adj = (-crude_pct * 3.2) + (-dxy_pct * 5.0) + (-usdinr_pct * 4.5) + (-us10y_pct * 1.4)
    base_score = ((weighted_sum / total_abs_w) * 32.0) if total_abs_w else 0.0
    score = max(-100, min(100, int(round(base_score + macro_adj))))

    # India VIX volatility regime
    vix = next((q["price"] for q in indices if q["symbol"] == "^INDIAVIX"), 14.0)
    if vix < 13:
        vix_regime = "Low Volatility (Calm / Trend or Slow Drift)"
        vix_tag = "low"
    elif vix < 17:
        vix_regime = "Normal Regime (Standard Position Sizing)"
        vix_tag = "normal"
    elif vix < 22:
        vix_regime = "Elevated (Wider Stops, Prefer Option Spreads)"
        vix_tag = "elevated"
    else:
        vix_regime = "High Fear (Reduce Size, Avoid Naked Option Selling)"
        vix_tag = "high"

    if score >= 35:
        opening_bias = "Gap-Up / Bullish Open"
        gap_est = "+0.45% to +0.95%"
        tone = "bullish"
    elif score >= 12:
        opening_bias = "Flat to Positive"
        gap_est = "+0.15% to +0.45%"
        tone = "bullish"
    elif score <= -35:
        opening_bias = "Gap-Down / Defensive Open"
        gap_est = "-0.45% to -1.00%"
        tone = "bearish"
    elif score <= -12:
        opening_bias = "Flat to Cautious"
        gap_est = "-0.15% to -0.45%"
        tone = "bearish"
    else:
        opening_bias = "Flat / Sideways Open"
        gap_est = "-0.15% to +0.15%"
        tone = "neutral"

    # Global-to-India sector impact translations
    nasdaq_pct = next((q["change_pct"] for q in indices if q["symbol"] == "^IXIC"), 0.0)
    hsi_pct = next((q["change_pct"] for q in indices if q["symbol"] == "^HSI"), 0.0)
    sp_pct = next((q["change_pct"] for q in indices if q["symbol"] == "^GSPC"), 0.0)

    def _dir(val: float, invert: bool = False) -> str:
        eff = -val if invert else val
        if eff >= 0.4:
            return "Tailwind"
        if eff <= -0.4:
            return "Headwind"
        return "Neutral"

    sector_impacts = [
        {
            "sector": "IT Services",
            "driver": f"Nasdaq {nasdaq_pct:+.2f}% · USD/INR {usdinr_pct:+.2f}%",
            "signal": _dir(nasdaq_pct * 0.7 + usdinr_pct * 0.6),
            "watchlist": "TCS, INFY, HCLTECH, WIPRO",
            "note": "US tech momentum and softer INR directly lift revenue outlook.",
        },
        {
            "sector": "Paints & Aviation",
            "driver": f"Brent Crude {crude_pct:+.2f}%",
            "signal": _dir(crude_pct, invert=True),
            "watchlist": "ASIANPAINT, INDIGO",
            "note": "Lower crude eases ATF fuel & input monomer costs; spikes compress margins.",
        },
        {
            "sector": "Oil & Energy (Upstream)",
            "driver": f"Brent Crude {crude_pct:+.2f}%",
            "signal": _dir(crude_pct),
            "watchlist": "ONGC, RELIANCE, COALINDIA",
            "note": "Higher crude boosts realization for upstream producers.",
        },
        {
            "sector": "Banks & Financials",
            "driver": f"US 10Y {us10y_pct:+.2f}% · VIX {vix:.2f}",
            "signal": _dir(sp_pct * 0.6 - us10y_pct * 0.35),
            "watchlist": "HDFCBANK, ICICIBANK, SBIN, BAJFINANCE",
            "note": "Sensitive to FII risk appetite, bond yields, and India VIX swings.",
        },
        {
            "sector": "Metals & Commodities",
            "driver": f"Hang Seng {hsi_pct:+.2f}% · DXY {dxy_pct:+.2f}%",
            "signal": _dir(hsi_pct * 0.65 - dxy_pct * 0.7),
            "watchlist": "TATASTEEL, ADANIENT",
            "note": "China/Asia demand cues and dollar strength drive industrial metals.",
        },
        {
            "sector": "Pharma & Defensives",
            "driver": f"USD/INR {usdinr_pct:+.2f}% · Global Risk {sp_pct:+.2f}%",
            "signal": _dir(usdinr_pct * 0.6 + (0.4 if sp_pct < -0.5 else 0.0)),
            "watchlist": "SUNPHARMA, HINDUNILVR, ITC",
            "note": "Outperforms during risk-off sessions and benefits from USD strength.",
        },
    ]

    return {
        "score": score,
        "opening_bias": opening_bias,
        "estimated_gap": gap_est,
        "tone": tone,
        "india_vix": round(vix, 2),
        "vix_regime": vix_regime,
        "vix_tag": vix_tag,
        "sector_impacts": sector_impacts,
    }


def get_morning_brief() -> dict[str, Any]:
    """Fetch all global, macro, and sector benchmarks for the daily morning dashboard."""
    cached = _cache_get("morning_brief", ttl=10)
    if cached:
        cached["session"] = get_market_session_ist()
        return cached

    all_symbols = sorted(
        {m["symbol"] for m in GLOBAL_MARKETS}
        | {m["symbol"] for m in MACRO_MARKETS}
        | {m["symbol"] for m in SECTOR_INDICES}
    )

    charts: dict[str, dict[str, Any] | None] = {}
    with concurrent.futures.ThreadPoolExecutor(max_workers=10) as ex:
        futs = {ex.submit(_fetch_chart, sym, "1d", "1mo"): sym for sym in all_symbols}
        for fut in concurrent.futures.as_completed(futs):
            sym = futs[fut]
            try:
                charts[sym] = fut.result()
            except Exception:
                charts[sym] = None

    indices_out: list[dict[str, Any]] = []
    for cfg in GLOBAL_MARKETS:
        q = _quote_summary(cfg["symbol"], charts.get(cfg["symbol"]))
        if q:
            q.update({"label": cfg["label"], "region": cfg["region"], "role": cfg["role"]})
            indices_out.append(q)

    macro_out: list[dict[str, Any]] = []
    for cfg in MACRO_MARKETS:
        q = _quote_summary(cfg["symbol"], charts.get(cfg["symbol"]))
        if q:
            q.update({"label": cfg["label"], "unit": cfg["unit"], "impact": cfg["impact"]})
            macro_out.append(q)

    sectors_out: list[dict[str, Any]] = []
    for cfg in SECTOR_INDICES:
        q = _quote_summary(cfg["symbol"], charts.get(cfg["symbol"]))
        if q:
            q.update({"sector": cfg["sector"], "stocks": cfg["stocks"]})
            sectors_out.append(q)

    # Optional Groww Trade API live quote overlay for Indian benchmarks
    groww_live = False
    if groww_client.is_configured():
        g_map = {q["symbol"]: _groww_symbol_for(q["symbol"]) for q in indices_out}
        g_syms = [v for v in g_map.values() if v]
        ltps = groww_client.get_batch_ltp(g_syms)
        if ltps:
            groww_live = True
            for q in indices_out:
                gs = g_map.get(q["symbol"])
                if gs and gs in ltps and q.get("prev_close"):
                    q["price"] = round(ltps[gs], 2)
                    q["change"] = round(q["price"] - q["prev_close"], 2)
                    q["change_pct"] = round((q["change"] / q["prev_close"]) * 100.0, 2)
                    q["source"] = "groww"

    cue = _compute_global_cue_score(indices_out, macro_out)

    # Nifty & BankNifty key intraday levels for the Morning Plan card
    nifty_analysis = analyze_stock("^NSEI", {"ticker": "NIFTY", "name": "NIFTY 50", "sector": "Index", "lot": 75})
    bn_analysis = analyze_stock("^NSEBANK", {"ticker": "BANKNIFTY", "name": "BANK NIFTY", "sector": "Index", "lot": 30})

    payload = {
        "updated_at": dt.datetime.now(IST).strftime("%d %b %Y, %H:%M:%S IST"),
        "session": get_market_session_ist(),
        "data_source": "groww" if groww_live else "yahoo",
        "groww_configured": groww_client.is_configured(),
        "cue": cue,
        "indices": indices_out,
        "macro": macro_out,
        "sectors": sorted(sectors_out, key=lambda x: x["change_pct"], reverse=True),
        "nifty_plan": nifty_analysis,
        "banknifty_plan": bn_analysis,
    }
    return _cache_set("morning_brief", payload)


def get_screener_setups(sector_scores: dict[str, float] | None = None, news_scores: dict[str, float] | None = None) -> list[dict[str, Any]]:
    """Analyze the liquid NSE F&O universe in parallel."""
    cached = _cache_get("screener_list", ttl=90)
    if cached:
        return cached

    sector_scores = sector_scores or {}
    news_scores = news_scores or {}

    results: list[dict[str, Any]] = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=10) as ex:
        futs = {
            ex.submit(
                analyze_stock,
                item["symbol"],
                item,
                sector_scores.get(item["sector"], 0.0),
                news_scores.get(item["ticker"], 0.0),
            ): item
            for item in NSE_UNIVERSE
        }
        for fut in concurrent.futures.as_completed(futs):
            try:
                res = fut.result()
                if res:
                    results.append(res)
            except Exception:
                continue

    # Overlay real-time Groww batch LTP across all NSE stocks in one API call
    if groww_client.is_configured() and results:
        g_syms = [f"NSE_{r['ticker']}" for r in results]
        ltps = groww_client.get_batch_ltp(g_syms)
        for r in results:
            key = f"NSE_{r['ticker']}"
            if key in ltps and r.get("prev_close"):
                r["price"] = round(ltps[key], 2)
                r["change"] = round(r["price"] - r["prev_close"], 2)
                r["change_pct"] = round((r["change"] / r["prev_close"]) * 100.0, 2)
                r["price_source"] = "groww"
            else:
                r["price_source"] = "yahoo"

    results.sort(key=lambda x: abs(x["conviction"] - 50), reverse=True)
    return _cache_set("screener_list", results)


# ────────────────────────────────────────────────────────────────────
# Black-Scholes Options Pricing & Greeks (for intraday risk planning)
# ────────────────────────────────────────────────────────────────────

def _norm_cdf(x: float) -> float:
    return 0.5 * (1.0 + math.erf(x / math.sqrt(2.0)))


def _norm_pdf(x: float) -> float:
    return math.exp(-0.5 * x * x) / math.sqrt(2.0 * math.pi)


def bs_price_and_greeks(
    spot: float,
    strike: float,
    dte_days: float,
    iv_pct: float,
    option_type: str = "CE",
    rate: float = 0.068,
) -> dict[str, float]:
    t = max(dte_days / 365.0, 1.0 / (365.0 * 24.0))  # floor at 1 hour
    sigma = max(iv_pct / 100.0, 0.05)
    sqrt_t = math.sqrt(t)
    d1 = (math.log(spot / strike) + (rate + 0.5 * sigma * sigma) * t) / (sigma * sqrt_t)
    d2 = d1 - sigma * sqrt_t

    is_call = option_type.upper() == "CE"
    if is_call:
        price = spot * _norm_cdf(d1) - strike * math.exp(-rate * t) * _norm_cdf(d2)
        delta = _norm_cdf(d1)
        theta = (
            -(spot * _norm_pdf(d1) * sigma) / (2 * sqrt_t)
            - rate * strike * math.exp(-rate * t) * _norm_cdf(d2)
        ) / 365.0
    else:
        price = strike * math.exp(-rate * t) * _norm_cdf(-d2) - spot * _norm_cdf(-d1)
        delta = _norm_cdf(d1) - 1.0
        theta = (
            -(spot * _norm_pdf(d1) * sigma) / (2 * sqrt_t)
            + rate * strike * math.exp(-rate * t) * _norm_cdf(-d2)
        ) / 365.0

    gamma = _norm_pdf(d1) / (spot * sigma * sqrt_t)
    vega = (spot * _norm_pdf(d1) * sqrt_t) / 100.0  # per 1% IV move

    return {
        "premium": round(max(0.05, price), 2),
        "delta": round(delta, 3),
        "gamma": round(gamma, 5),
        "theta_day": round(theta, 2),
        "vega": round(vega, 2),
        "intrinsic": round(max(0.0, (spot - strike) if is_call else (strike - spot)), 2),
    }


def _next_expiries(weekday: int, count: int = 3) -> list[dict[str, Any]]:
    today = dt.datetime.now(IST).date()
    expiries: list[dict[str, Any]] = []
    cur = today
    while len(expiries) < count:
        days_ahead = (weekday - cur.weekday()) % 7
        exp_date = cur + dt.timedelta(days=days_ahead)
        dte = (exp_date - today).days
        if not expiries or exp_date != expiries[-1]["_d"]:
            expiries.append({
                "iso": exp_date.strftime("%Y-%m-%d"),
                "date": exp_date.strftime("%d %b %Y"),
                "short": exp_date.strftime("%d %b"),
                "dte": max(0.25, float(dte)),
                "is_today": dte == 0,
                "_d": exp_date,
            })
        cur = exp_date + dt.timedelta(days=7)
    for e in expiries:
        e.pop("_d", None)
    return expiries


def build_options_chain_estimate(underlying: str = "NIFTY", dte_override: float | None = None, iv_override: float | None = None) -> dict[str, Any]:
    key = underlying.upper()
    exchange = "BSE" if key == "SENSEX" else "NSE"
    if key in INDEX_OPTIONS_SPECS:
        spec = INDEX_OPTIONS_SPECS[key]
        sym = spec["symbol"]
        lot = spec["lot"]
        step = spec["step"]
        label = spec["label"]
        expiries = _next_expiries(spec["expiry_weekday"], 3)
    else:
        matched = next((x for x in NSE_UNIVERSE if x["ticker"] == key), None)
        sym = matched["symbol"] if matched else f"{key}.NS"
        lot = matched["lot"] if matched else 100
        label = matched["name"] if matched else key
        step = 10
        expiries = _next_expiries(1, 3)

    vix_chart = _fetch_chart("^INDIAVIX", "1d", "5d")
    vix_q = _quote_summary("^INDIAVIX", vix_chart)
    base_vix = vix_q["price"] if vix_q else 14.5

    # Prefer REAL live exchange Option Chain (LTP, OI, Volume, IV, Greeks, PCR) from Groww API
    if groww_client.is_configured() and dte_override is None and iv_override is None:
        g_chain = groww_client.get_option_chain(key, expiries[0]["iso"], exchange=exchange)
        if g_chain:
            spot = g_chain["underlying_ltp"]
            iv_live = g_chain["iv_atm"] if g_chain["iv_atm"] > 0 else round(base_vix, 1)
            daily_sigma_pct = (iv_live / 100.0) / math.sqrt(252)
            exp_move_pts = round(spot * daily_sigma_pct, 1)
            return {
                "underlying": key,
                "label": label,
                "source": "groww_live",
                "spot": spot,
                "change_pct": 0.0,
                "atm_strike": g_chain["atm_strike"],
                "step": g_chain["step"],
                "lot_size": lot,
                "india_vix": round(base_vix, 2),
                "iv_used": round(iv_live, 1),
                "dte_days": round(expiries[0]["dte"], 2),
                "expected_day_move_pts": exp_move_pts,
                "expected_range": [round(spot - exp_move_pts, 1), round(spot + exp_move_pts, 1)],
                "expiries": expiries,
                "pcr": g_chain["pcr"],
                "total_ce_oi": g_chain["total_ce_oi"],
                "total_pe_oi": g_chain["total_pe_oi"],
                "max_ce_oi_strike": g_chain["max_ce_oi_strike"],
                "max_pe_oi_strike": g_chain["max_pe_oi_strike"],
                "chain": g_chain["chain"],
                "disclaimer": "Live exchange Option Chain, Open Interest, PCR & Greeks streamed from Groww Trade API. Always verify order-book depth before placing trades.",
            }

    chart = _fetch_chart(sym, "1d", "1mo")
    if not chart:
        return {"error": f"Could not fetch live spot data for {underlying}"}

    spot_q = _quote_summary(sym, chart)
    spot = spot_q["price"] if spot_q else 24000.0
    if key not in INDEX_OPTIONS_SPECS:
        # Pick sensible strike interval for stocks
        if spot > 3000:
            step = 50
        elif spot > 1500:
            step = 20
        elif spot > 500:
            step = 10
        else:
            step = 5

    atm = round(spot / step) * step
    dte = dte_override if dte_override is not None else expiries[0]["dte"]
    iv = iv_override if iv_override is not None else round(base_vix if key in INDEX_OPTIONS_SPECS else base_vix * 1.65, 1)

    # Expected intraday 1-sigma move
    daily_sigma_pct = (iv / 100.0) / math.sqrt(252)
    exp_move_pts = round(spot * daily_sigma_pct, 1)

    strikes_rows: list[dict[str, Any]] = []
    for k_idx in range(-6, 7):
        strike = atm + k_idx * step
        ce = bs_price_and_greeks(spot, strike, dte, iv, "CE")
        pe = bs_price_and_greeks(spot, strike, dte, iv, "PE")
        strikes_rows.append({
            "strike": strike,
            "is_atm": strike == atm,
            "ce": ce,
            "pe": pe,
        })

    return {
        "underlying": key,
        "label": label,
        "source": "bs_model",
        "spot": round(spot, 2),
        "change_pct": spot_q["change_pct"] if spot_q else 0.0,
        "atm_strike": atm,
        "step": step,
        "lot_size": lot,
        "india_vix": round(base_vix, 2),
        "iv_used": round(iv, 1),
        "dte_days": round(dte, 2),
        "expected_day_move_pts": exp_move_pts,
        "expected_range": [round(spot - exp_move_pts, 1), round(spot + exp_move_pts, 1)],
        "expiries": expiries,
        "chain": strikes_rows,
        "disclaimer": "Theoretical Black-Scholes premiums calibrated to live spot & India VIX — NOT live exchange bid/ask quotes. Connect a paid Groww Trading API Live Data token to see real OI, PCR & option premiums.",
    }
