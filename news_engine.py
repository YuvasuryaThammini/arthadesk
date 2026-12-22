"""Multi-source global & Indian market RSS news aggregator with entity tagging and sentiment scoring."""

from __future__ import annotations

import concurrent.futures
import datetime as dt
import email.utils
import html
import re
import time
import urllib.request
import xml.etree.ElementTree as ET
from typing import Any

USER_AGENT = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0 Safari/537.36"

RSS_SOURCES: list[dict[str, str]] = [
    {"name": "Economic Times", "region": "India", "url": "https://economictimes.indiatimes.com/markets/rssfeeds/1977021501.cms"},
    {"name": "LiveMint", "region": "India", "url": "https://www.livemint.com/rss/markets"},
    {"name": "Moneycontrol", "region": "India", "url": "https://www.moneycontrol.com/rss/marketreports.xml"},
    {"name": "Google News IN", "region": "India", "url": "https://news.google.com/rss/search?q=NSE+Nifty+Sensex+Indian+stock+market&hl=en-IN&gl=IN&ceid=IN:en"},
    {"name": "CNBC Markets", "region": "Global", "url": "https://www.cnbc.com/id/100003114/device/rss/rss.html"},
    {"name": "BBC Business", "region": "Global", "url": "https://feeds.bbci.co.uk/news/business/rss.xml"},
]

BULLISH_WORDS = {
    "rally", "rallies", "surge", "surges", "soar", "soars", "gain", "gains", "jump", "jumps",
    "rise", "rises", "record high", "all-time high", "breakout", "bullish", "upgrade", "upgrades",
    "beats", "beat", "strong", "boost", "boosts", "profit rises", "order win", "inflows",
    "buying", "recovery", "rebound", "rebounds", "positive", "green", "upside", "outperform",
    "growth", "dividend", "expansion", "rate cut", "soft landing", "easing", "optimism",
}

BEARISH_WORDS = {
    "fall", "falls", "slump", "slumps", "plunge", "plunges", "drop", "drops", "crash", "crashes",
    "slide", "slides", "sink", "sinks", "bearish", "downgrade", "downgrades", "miss", "misses",
    "weak", "loss", "losses", "outflow", "outflows", "selling", "sell-off", "selloff", "tumble",
    "tumbles", "red", "downside", "underperform", "inflation", "tariff", "tariffs", "war",
    "conflict", "tension", "sanction", "hike", "default", "warning", "cut outlook", "pressure",
    "dip", "drag", "concern", "fear", "volatility", "probe", "penalty", "fraud", "crude surges",
}

SECTOR_KEYWORDS: dict[str, list[str]] = {
    "Banking": ["bank", "rbi", "hdfc", "icici", "sbi", "kotak", "axis", "nifty bank", "npa", "credit", "repo rate", "lender"],
    "IT Services": ["tcs", "infosys", "infy", "wipro", "hcl", "tech", "nasdaq", "it stock", "ai", "accenture", "us jobs"],
    "Energy": ["oil", "crude", "brent", "ongc", "reliance", "ril", "power", "ntpc", "coal", "gas", "opec", "energy"],
    "Auto": ["auto", "tata motors", "maruti", "mahindra", "ev", "vehicle", "sales", "suv", "two-wheeler"],
    "Pharma": ["pharma", "sun pharma", "fda", "drug", "healthcare", "cipla", "usfda", "biotech"],
    "Metals": ["metal", "steel", "tata steel", "copper", "aluminium", "iron ore", "china", "mining", "commodity"],
    "FMCG": ["fmcg", "itc", "hul", "unilever", "consumer", "rural", "monsoon", "inflation", "food"],
    "Aviation": ["indigo", "airline", "aviation", "atf", "airport", "flight", "travel"],
    "Paints": ["paint", "asian paints", "berger", "crude", "chemical"],
    "Macro": ["fed", "powell", "us", "treasury", "yield", "dollar", "rupee", "inr", "gdp", "cpi", "fii", "dii", "trump", "tariff"],
}

TICKER_ALIASES: dict[str, list[str]] = {
    "RELIANCE": ["reliance", "ril", "jio"],
    "TCS": ["tcs", "tata consultancy"],
    "HDFCBANK": ["hdfc bank", "hdfcbank"],
    "ICICIBANK": ["icici bank", "icicibank"],
    "INFY": ["infosys", "infy"],
    "SBIN": ["sbi", "state bank"],
    "ITC": [" itc ", "itc's"],
    "TMPV": ["tata motors"],
    "MARUTI": ["maruti"],
    "M&M": ["mahindra", "m&m"],
    "SUNPHARMA": ["sun pharma", "sunpharma"],
    "TATASTEEL": ["tata steel"],
    "ASIANPAINT": ["asian paints"],
    "INDIGO": ["indigo", "interglobe"],
    "ONGC": ["ongc"],
    "NTPC": ["ntpc"],
    "BAJFINANCE": ["bajaj finance"],
    "ADANIENT": ["adani"],
    "WIPRO": ["wipro"],
    "HCLTECH": ["hcl tech", "hcltech"],
    "BHARTIARTL": ["airtel", "bharti"],
    "TITAN": ["titan"],
    "LT": ["l&t", "larsen"],
}

_NEWS_CACHE: dict[str, tuple[float, Any]] = {}


def _strip_html(text: str) -> str:
    if not text:
        return ""
    clean = re.sub(r"<[^>]+>", " ", text)
    clean = html.unescape(clean)
    return re.sub(r"\s+", " ", clean).strip()


def _parse_date(date_str: str) -> tuple[float, str]:
    if not date_str:
        return 0.0, "Recent"
    try:
        parsed = email.utils.parsedate_to_datetime(date_str)
        ts = parsed.timestamp()
        diff_min = int((time.time() - ts) / 60)
        if diff_min < 1:
            rel = "Just now"
        elif diff_min < 60:
            rel = f"{diff_min}m ago"
        elif diff_min < 1440:
            rel = f"{diff_min // 60}h ago"
        else:
            rel = f"{diff_min // 1440}d ago"
        return ts, rel
    except Exception:
        return 0.0, "Recent"


def _analyze_headline(title: str, summary: str) -> dict[str, Any]:
    blob = f" {title} {summary} ".lower()

    bull_hits = [w for w in BULLISH_WORDS if w in blob]
    bear_hits = [w for w in BEARISH_WORDS if w in blob]
    raw_score = len(bull_hits) - len(bear_hits)
    score = max(-100, min(100, raw_score * 32))

    if raw_score > 0:
        sentiment = "Bullish"
    elif raw_score < 0:
        sentiment = "Bearish"
    else:
        sentiment = "Neutral"

    sectors: list[str] = []
    for sec, kws in SECTOR_KEYWORDS.items():
        if any(kw in blob for kw in kws):
            sectors.append(sec)

    tickers: list[str] = []
    for tkr, aliases in TICKER_ALIASES.items():
        if any(a in blob for a in aliases):
            tickers.append(tkr)

    return {
        "sentiment": sentiment,
        "score": score,
        "bull_signals": bull_hits[:3],
        "bear_signals": bear_hits[:3],
        "sectors": sectors[:3] or ["General"],
        "tickers": tickers[:4],
    }


def _fetch_rss(src: dict[str, str], limit: int = 12) -> list[dict[str, Any]]:
    items: list[dict[str, Any]] = []
    try:
        req = urllib.request.Request(src["url"], headers={"User-Agent": USER_AGENT})
        with urllib.request.urlopen(req, timeout=6) as resp:
            data = resp.read()
        root = ET.fromstring(data)
        for node in root.findall(".//item")[:limit]:
            title = _strip_html(node.findtext("title") or "")
            link = (node.findtext("link") or "").strip()
            desc = _strip_html(node.findtext("description") or "")
            pub = node.findtext("pubDate") or ""
            if not title:
                continue
            ts, rel = _parse_date(pub)
            meta = _analyze_headline(title, desc[:280])
            items.append({
                "title": title,
                "summary": (desc[:220] + "...") if len(desc) > 220 else desc,
                "link": link,
                "source": src["name"],
                "region": src["region"],
                "timestamp": ts,
                "time_ago": rel,
                **meta,
            })
    except Exception:
        return []
    return items


def get_market_news(force: bool = False) -> dict[str, Any]:
    """Fetch, deduplicate, tag, and score global & Indian financial news."""
    cached = _NEWS_CACHE.get("all_news")
    if cached and not force and (time.time() - cached[0]) < 180:
        return cached[1]

    collected: list[dict[str, Any]] = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=6) as ex:
        for batch in ex.map(_fetch_rss, RSS_SOURCES):
            collected.extend(batch)

    # Deduplicate by normalized headline prefix
    seen: set[str] = set()
    deduped: list[dict[str, Any]] = []
    for item in collected:
        key = re.sub(r"[^a-z0-9]", "", item["title"].lower())[:52]
        if key in seen or len(key) < 12:
            continue
        seen.add(key)
        deduped.append(item)

    deduped.sort(key=lambda x: x["timestamp"], reverse=True)
    deduped = deduped[:60]

    # Aggregate sentiment scores
    india_items = [x for x in deduped if x["region"] == "India"]
    global_items = [x for x in deduped if x["region"] == "Global"]

    def _avg_score(arr: list[dict[str, Any]]) -> float:
        return round(sum(x["score"] for x in arr) / len(arr), 1) if arr else 0.0

    sector_scores: dict[str, list[int]] = {}
    ticker_scores: dict[str, list[int]] = {}
    for x in deduped:
        for s in x["sectors"]:
            if s != "General":
                sector_scores.setdefault(s, []).append(x["score"])
        for t in x["tickers"]:
            ticker_scores.setdefault(t, []).append(x["score"])

    bull_count = sum(1 for x in deduped if x["sentiment"] == "Bullish")
    bear_count = sum(1 for x in deduped if x["sentiment"] == "Bearish")
    neut_count = len(deduped) - bull_count - bear_count

    payload = {
        "updated_at": dt.datetime.now(dt.timezone(dt.timedelta(hours=5, minutes=30))).strftime("%H:%M:%S IST"),
        "count": len(deduped),
        "sentiment_summary": {
            "overall_score": _avg_score(deduped),
            "india_score": _avg_score(india_items),
            "global_score": _avg_score(global_items),
            "bullish": bull_count,
            "bearish": bear_count,
            "neutral": neut_count,
        },
        "sector_scores": {k: round(sum(v) / len(v), 1) for k, v in sector_scores.items()},
        "ticker_scores": {k: round(sum(v) / len(v), 1) for k, v in ticker_scores.items()},
        "articles": deduped,
    }
    _NEWS_CACHE["all_news"] = (time.time(), payload)
    return payload
