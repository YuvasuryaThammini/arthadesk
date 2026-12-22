"""FastAPI server for ArthaDesk — Indian Market Pre-Market & Intraday Research Assistant."""

from __future__ import annotations

import asyncio
import json
import pathlib
import time
from typing import Any

from fastapi import FastAPI, HTTPException, Query, Response
from fastapi.responses import FileResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

import groww_client
import market_engine
import news_engine

BASE_DIR = pathlib.Path(__file__).resolve().parent
STATIC_DIR = BASE_DIR / "static"

app = FastAPI(title="Mana Stocks Predictor — Indian Market Live Calls", version="1.2.0")


class ChargesRequest(BaseModel):
    segment: str = "equity_intraday"  # equity_intraday | equity_delivery | futures | options
    buy_price: float
    sell_price: float
    quantity: int
    brokerage_flat: float = 20.0
    brokerage_pct: float = 0.03


@app.get("/api/health")
def health() -> dict[str, Any]:
    return {
        "ok": True,
        "session": market_engine.get_market_session_ist(),
        "groww_configured": groww_client.is_configured(),
    }


@app.get("/api/groww/status")
def api_groww_status() -> dict[str, Any]:
    return groww_client.get_status()


@app.get("/api/brief")
def api_brief(response: Response) -> dict[str, Any]:
    if response is not None:
        response.headers["Cache-Control"] = "public, s-maxage=5, stale-while-revalidate=15"
    brief = market_engine.get_morning_brief()
    news = news_engine.get_market_news()
    brief["news_summary"] = news["sentiment_summary"]
    brief["top_headlines"] = news["articles"][:6]

    sector_scores: dict[str, float] = {}
    for sec in brief.get("sectors", []):
        sector_scores[sec["sector"]] = max(-40.0, min(40.0, sec["change_pct"] * 18.0))
    for k, v in news.get("sector_scores", {}).items():
        sector_scores[k] = max(-50.0, min(50.0, sector_scores.get(k, 0.0) + v * 0.4))

    brief["news_full"] = news
    brief["screener_full"] = market_engine.get_screener_setups(
        sector_scores=sector_scores,
        news_scores=news.get("ticker_scores", {}),
    )
    brief["options_default"] = market_engine.build_options_chain_estimate(underlying="NIFTY")
    return brief


@app.get("/api/news")
def api_news(response: Response, force: bool = Query(default=False)) -> dict[str, Any]:
    if response is not None:
        response.headers["Cache-Control"] = "no-store" if force else "public, s-maxage=60, stale-while-revalidate=120"
    return news_engine.get_market_news(force=force)


@app.get("/api/screener")
def api_screener(response: Response) -> dict[str, Any]:
    if response is not None:
        response.headers["Cache-Control"] = "public, s-maxage=20, stale-while-revalidate=40"
    brief = market_engine.get_morning_brief()
    news = news_engine.get_market_news()

    # Translate live sector index moves + macro impact into sector cue scores
    sector_scores: dict[str, float] = {}
    for sec in brief.get("sectors", []):
        sector_scores[sec["sector"]] = max(-40.0, min(40.0, sec["change_pct"] * 18.0))
    for k, v in news.get("sector_scores", {}).items():
        sector_scores[k] = max(-50.0, min(50.0, sector_scores.get(k, 0.0) + v * 0.4))

    rows = market_engine.get_screener_setups(
        sector_scores=sector_scores,
        news_scores=news.get("ticker_scores", {}),
    )
    return {
        "updated_at": brief.get("updated_at"),
        "session": market_engine.get_market_session_ist(),
        "global_cue": brief.get("cue", {}).get("score", 0),
        "count": len(rows),
        "stocks": rows,
    }


@app.get("/api/ticks")
def api_ticks(
    response: Response,
    symbols: str = Query(default="^NSEI,^NSEBANK,^INDIAVIX,RELIANCE.NS,TMPV.NS,HDFCBANK.NS,INFY.NS,TCS.NS,SBIN.NS"),
) -> dict[str, Any]:
    response.headers["Cache-Control"] = "no-store"
    sym_list = [s.strip() for s in symbols.split(",") if s.strip()]
    return {
        "ts": int(time.time()),
        "session": market_engine.get_market_session_ist(),
        "ticks": market_engine.fetch_live_ticks(sym_list),
    }


@app.get("/api/stream/ticks")
async def api_stream_ticks(
    symbols: str = Query(default="^NSEI,^NSEBANK,^INDIAVIX,RELIANCE.NS,TMPV.NS,HDFCBANK.NS,INFY.NS,TCS.NS,SBIN.NS"),
) -> StreamingResponse:
    sym_list = [s.strip() for s in symbols.split(",") if s.strip()]

    async def event_gen():
        for _ in range(180):  # ~7.5 minutes per stream before clean reconnect
            ticks = await asyncio.to_thread(market_engine.fetch_live_ticks, sym_list)
            payload = {
                "ts": int(time.time()),
                "session": market_engine.get_market_session_ist(),
                "ticks": ticks,
            }
            yield f"data: {json.dumps(payload)}\n\n"
            await asyncio.sleep(1.5)

    return StreamingResponse(
        event_gen(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


@app.get("/api/stock/{symbol}")
def api_stock(symbol: str, response: Response) -> dict[str, Any]:
    if response is not None:
        response.headers["Cache-Control"] = "public, s-maxage=20, stale-while-revalidate=40"
    raw = symbol.strip().upper()
    if not raw:
        raise HTTPException(status_code=400, detail="Symbol required")
    yf_sym = market_engine.resolve_nse_symbol(raw)

    news = news_engine.get_market_news()
    ticker_key = yf_sym.replace(".NS", "").replace(".BO", "")
    matched_meta = next((x for x in market_engine.NSE_UNIVERSE if x["ticker"] == ticker_key), None)
    data = market_engine.analyze_stock(
        yf_sym,
        meta_info=matched_meta,
        news_score=news.get("ticker_scores", {}).get(ticker_key, 0.0),
        include_intraday=True,
    )
    if not data:
        raise HTTPException(status_code=404, detail=f"Could not fetch NSE/BSE data for '{raw}'. Try an NSE symbol like RELIANCE, TMPV (Tata Motors), or INFY.")
    # Attach related headlines
    related = [
        a for a in news.get("articles", [])
        if ticker_key in a.get("tickers", []) or ticker_key.lower() in a.get("title", "").lower()
    ][:6]
    data["related_news"] = related
    return data


@app.get("/api/options")
def api_options(
    response: Response,
    underlying: str = Query(default="NIFTY"),
    dte: float | None = Query(default=None),
    iv: float | None = Query(default=None),
) -> dict[str, Any]:
    if response is not None:
        response.headers["Cache-Control"] = "public, s-maxage=20, stale-while-revalidate=40"
    res = market_engine.build_options_chain_estimate(underlying=underlying, dte_override=dte, iv_override=iv)
    if "error" in res:
        raise HTTPException(status_code=404, detail=res["error"])
    return res


@app.post("/api/charges")
def api_charges(req: ChargesRequest) -> dict[str, Any]:
    """Estimate Indian statutory taxes & brokerage (indicative NSE rates)."""
    buy_val = max(0.0, req.buy_price * req.quantity)
    sell_val = max(0.0, req.sell_price * req.quantity)
    turnover = buy_val + sell_val
    gross_pnl = sell_val - buy_val

    seg = req.segment
    if seg == "equity_intraday":
        brok_buy = min(req.brokerage_flat, buy_val * (req.brokerage_pct / 100.0))
        brok_sell = min(req.brokerage_flat, sell_val * (req.brokerage_pct / 100.0))
        brokerage = brok_buy + brok_sell
        stt = sell_val * 0.00025
        txn = turnover * 0.0000297
        stamp = buy_val * 0.00003
    elif seg == "equity_delivery":
        brokerage = 0.0
        stt = turnover * 0.001
        txn = turnover * 0.0000297
        stamp = buy_val * 0.00015
    elif seg == "futures":
        brok_buy = min(req.brokerage_flat, buy_val * 0.0003)
        brok_sell = min(req.brokerage_flat, sell_val * 0.0003)
        brokerage = brok_buy + brok_sell
        stt = sell_val * 0.0002
        txn = turnover * 0.0000173
        stamp = buy_val * 0.00002
    else:  # options
        brokerage = req.brokerage_flat * 2.0
        stt = sell_val * 0.001
        txn = turnover * 0.0003503
        stamp = buy_val * 0.00003

    sebi = turnover * 0.000001  # ₹10 per crore
    gst = 0.18 * (brokerage + txn + sebi)
    total_charges = brokerage + stt + txn + sebi + stamp + gst
    net_pnl = gross_pnl - total_charges
    breakeven_pts = (total_charges / req.quantity) if req.quantity > 0 else 0.0

    return {
        "turnover": round(turnover, 2),
        "gross_pnl": round(gross_pnl, 2),
        "brokerage": round(brokerage, 2),
        "stt": round(stt, 2),
        "exchange_txn": round(txn, 2),
        "sebi_charges": round(sebi, 2),
        "stamp_duty": round(stamp, 2),
        "gst": round(gst, 2),
        "total_charges": round(total_charges, 2),
        "net_pnl": round(net_pnl, 2),
        "breakeven_points": round(breakeven_pts, 2),
    }


app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")


@app.get("/")
def serve_index() -> FileResponse:
    return FileResponse(STATIC_DIR / "index.html")
