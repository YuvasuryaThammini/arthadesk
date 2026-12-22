"""Groww Trade API REST client (zero external dependencies, read-only market data).

Supports both official authentication flows from https://groww.in/trade-api/docs/curl:
1. Daily Access Token: env `GROWW_ACCESS_TOKEN` (expires daily at 06:00 AM IST).
2. API Key + Secret:   env `GROWW_API_KEY` + `GROWW_API_SECRET` (exchanged via
   POST /v1/token/api/access using SHA-256(secret + epoch_seconds) checksum).

All requests strictly use read-only market-data endpoints; order placement is
intentionally NOT implemented in this research assistant.
"""

from __future__ import annotations

import datetime as dt
import hashlib
import json
import os
import re
import time
import urllib.error
import urllib.parse
import urllib.request
from typing import Any

GROWW_BASE = "https://api.groww.in"
API_VERSION = "1.0"
USER_AGENT = "Mozilla/5.0"

_TOKEN_CACHE: dict[str, Any] = {"token": None, "fetched_at": 0.0, "expires_at": 0.0, "mode": "none"}
_LAST_ERROR: dict[str, str] = {"message": "", "code": ""}


def _set_error(msg: str, code: str = "") -> None:
    _LAST_ERROR["message"] = msg
    _LAST_ERROR["code"] = code


def is_configured() -> bool:
    return bool(
        os.environ.get("GROWW_ACCESS_TOKEN", "").strip()
        or (os.environ.get("GROWW_API_KEY", "").strip() and os.environ.get("GROWW_API_SECRET", "").strip())
    )


def get_auth_mode() -> str:
    if os.environ.get("GROWW_ACCESS_TOKEN", "").strip():
        return "access_token"
    if os.environ.get("GROWW_API_KEY", "").strip() and os.environ.get("GROWW_API_SECRET", "").strip():
        return "api_key_secret"
    return "none"


def get_access_token(force_refresh: bool = False) -> str | None:
    """Return a valid Groww Bearer access token or None if unavailable."""
    env_token = os.environ.get("GROWW_ACCESS_TOKEN", "").strip()
    if env_token:
        _TOKEN_CACHE["mode"] = "access_token"
        return env_token

    api_key = os.environ.get("GROWW_API_KEY", "").strip()
    api_secret = os.environ.get("GROWW_API_SECRET", "").strip()
    if not (api_key and api_secret):
        return None

    now = time.time()
    if (
        not force_refresh
        and _TOKEN_CACHE.get("token")
        and now < float(_TOKEN_CACHE.get("expires_at") or 0) - 300
    ):
        return str(_TOKEN_CACHE["token"])

    timestamp = str(int(now))
    checksum = hashlib.sha256((api_secret + timestamp).encode("utf-8")).hexdigest()
    body = json.dumps({
        "key_type": "approval",
        "checksum": checksum,
        "timestamp": timestamp,
    }).encode("utf-8")

    req = urllib.request.Request(
        f"{GROWW_BASE}/v1/token/api/access",
        data=body,
        method="POST",
        headers={
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
            "Accept": "application/json",
            "X-API-VERSION": API_VERSION,
            "User-Agent": USER_AGENT,
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=8) as resp:
            data = json.loads(resp.read().decode("utf-8"))
        token = data.get("token") or (data.get("payload") or {}).get("token")
        if not token:
            _set_error("Groww token endpoint returned no token", "NO_TOKEN")
            return None
        # Default TTL: 4 hours inside process cache (Groww tokens reset daily at 06:00 AM IST)
        _TOKEN_CACHE.update({
            "token": token,
            "fetched_at": now,
            "expires_at": now + 14400,
            "mode": "api_key_secret",
        })
        _set_error("", "")
        return str(token)
    except urllib.error.HTTPError as exc:
        err_body = ""
        try:
            err_body = exc.read().decode("utf-8")[:240]
        except Exception:
            pass
        _set_error(f"Token HTTP {exc.code}: {err_body}", f"HTTP_{exc.code}")
        return None
    except Exception as exc:
        _set_error(str(exc)[:180], "TOKEN_ERR")
        return None


def _get_json(path: str, params: dict[str, str] | None = None, timeout: int = 7) -> dict[str, Any] | None:
    token = get_access_token()
    if not token:
        return None

    url = f"{GROWW_BASE}{path}"
    if params:
        url += "?" + urllib.parse.urlencode(params)

    req = urllib.request.Request(
        url,
        headers={
            "Authorization": f"Bearer {token}",
            "Accept": "application/json",
            "X-API-VERSION": API_VERSION,
            "User-Agent": USER_AGENT,
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = json.loads(resp.read().decode("utf-8"))
        if raw.get("status") == "FAILURE":
            err = raw.get("error") or {}
            _set_error(str(err.get("message") or "Groww API failure"), str(err.get("code") or "FAILURE"))
            return None
        _set_error("", "")
        return raw.get("payload") if "payload" in raw else raw
    except urllib.error.HTTPError as exc:
        err_body = ""
        try:
            err_body = exc.read().decode("utf-8")[:240]
            parsed = json.loads(err_body)
            err = parsed.get("error") or {}
            _set_error(str(err.get("message") or err_body), str(err.get("code") or f"HTTP_{exc.code}"))
        except Exception:
            _set_error(f"HTTP {exc.code}: {err_body}", f"HTTP_{exc.code}")
        return None
    except Exception as exc:
        _set_error(str(exc)[:180], "NET_ERR")
        return None


def _parse_ohlc_value(val: Any) -> dict[str, float] | None:
    """Parse Groww OHLC snapshot value (supports dict OR stringified '{open: 1,high: 2,...}')."""
    if isinstance(val, dict):
        try:
            return {
                "open": float(val.get("open", 0)),
                "high": float(val.get("high", 0)),
                "low": float(val.get("low", 0)),
                "close": float(val.get("close", 0)),
            }
        except (TypeError, ValueError):
            return None
    if isinstance(val, str):
        matches = dict(re.findall(r"(open|high|low|close)\s*:\s*([0-9.+-]+)", val))
        if len(matches) >= 4:
            return {k: float(v) for k, v in matches.items()}
    return None


def get_batch_ltp(exchange_symbols: list[str], segment: str = "CASH") -> dict[str, float]:
    """Fetch live LTP for up to 50 instruments in one Groww API call."""
    if not exchange_symbols or not is_configured():
        return {}
    out: dict[str, float] = {}
    for i in range(0, len(exchange_symbols), 50):
        chunk = exchange_symbols[i : i + 50]
        payload = _get_json(
            "/v1/live-data/ltp",
            {"segment": segment, "exchange_symbols": ",".join(chunk)},
        )
        if not isinstance(payload, dict):
            continue
        for k, v in payload.items():
            try:
                out[k] = float(v)
            except (TypeError, ValueError):
                continue
    return out


def get_batch_ohlc(exchange_symbols: list[str], segment: str = "CASH") -> dict[str, dict[str, float]]:
    """Fetch live OHLC snapshot for up to 50 instruments in one Groww API call."""
    if not exchange_symbols or not is_configured():
        return {}
    out: dict[str, dict[str, float]] = {}
    for i in range(0, len(exchange_symbols), 50):
        chunk = exchange_symbols[i : i + 50]
        payload = _get_json(
            "/v1/live-data/ohlc",
            {"segment": segment, "exchange_symbols": ",".join(chunk)},
        )
        if not isinstance(payload, dict):
            continue
        for k, v in payload.items():
            parsed = _parse_ohlc_value(v)
            if parsed:
                out[k] = parsed
    return out


def get_live_quote(trading_symbol: str, exchange: str = "NSE", segment: str = "CASH") -> dict[str, Any] | None:
    if not is_configured():
        return None
    payload = _get_json(
        "/v1/live-data/quote",
        {"exchange": exchange, "segment": segment, "trading_symbol": trading_symbol},
    )
    if not isinstance(payload, dict):
        return None
    ohlc = _parse_ohlc_value(payload.get("ohlc"))
    if ohlc:
        payload["ohlc_parsed"] = ohlc
    return payload


def get_option_chain(
    underlying: str,
    expiry_date: str,
    exchange: str = "NSE",
) -> dict[str, Any] | None:
    """Fetch live exchange Option Chain including LTP, OI, volume, IV & Greeks from Groww.

    Returns normalized dict with ATM slice, PCR (Put-Call Ratio), max Call OI resistance,
    and max Put OI support strikes.
    """
    if not is_configured():
        return None
    path = f"/v1/option-chain/exchange/{urllib.parse.quote(exchange)}/underlying/{urllib.parse.quote(underlying)}"
    payload = _get_json(path, {"expiry_date": expiry_date})
    if not isinstance(payload, dict) or not payload.get("strikes"):
        return None

    underlying_ltp = float(payload.get("underlying_ltp") or 0)
    raw_strikes: dict[str, Any] = payload.get("strikes") or {}

    parsed_rows: list[dict[str, Any]] = []
    total_ce_oi = 0
    total_pe_oi = 0
    max_ce_oi = (-1, 0)  # (oi, strike)
    max_pe_oi = (-1, 0)

    def _norm_leg(leg: dict[str, Any] | None) -> dict[str, Any]:
        if not isinstance(leg, dict):
            return {"premium": 0.0, "delta": 0.0, "gamma": 0.0, "theta_day": 0.0, "vega": 0.0, "iv": 0.0, "oi": 0, "volume": 0, "trading_symbol": ""}
        g = leg.get("greeks") or {}
        return {
            "premium": round(float(leg.get("ltp") or 0.0), 2),
            "delta": round(float(g.get("delta") or 0.0), 3),
            "gamma": round(float(g.get("gamma") or 0.0), 5),
            "theta_day": round(float(g.get("theta") or 0.0), 2),
            "vega": round(float(g.get("vega") or 0.0), 2),
            "iv": round(float(g.get("iv") or 0.0), 2),
            "oi": int(leg.get("open_interest") or 0),
            "volume": int(leg.get("volume") or 0),
            "trading_symbol": str(leg.get("trading_symbol") or ""),
        }

    for k_str, legs in raw_strikes.items():
        try:
            strike = float(k_str)
            strike_disp: int | float = int(strike) if strike.is_integer() else round(strike, 2)
        except ValueError:
            continue
        ce = _norm_leg(legs.get("CE") if isinstance(legs, dict) else None)
        pe = _norm_leg(legs.get("PE") if isinstance(legs, dict) else None)
        total_ce_oi += ce["oi"]
        total_pe_oi += pe["oi"]
        if ce["oi"] > max_ce_oi[0]:
            max_ce_oi = (ce["oi"], strike_disp)
        if pe["oi"] > max_pe_oi[0]:
            max_pe_oi = (pe["oi"], strike_disp)
        parsed_rows.append({"strike": strike_disp, "ce": ce, "pe": pe})

    if not parsed_rows:
        return None

    parsed_rows.sort(key=lambda r: r["strike"])
    if underlying_ltp <= 0:
        underlying_ltp = float(parsed_rows[len(parsed_rows) // 2]["strike"])

    atm_idx = min(range(len(parsed_rows)), key=lambda i: abs(parsed_rows[i]["strike"] - underlying_ltp))
    atm_strike = parsed_rows[atm_idx]["strike"]
    for i, r in enumerate(parsed_rows):
        r["is_atm"] = i == atm_idx

    # Compute ATM ±6 slice for crisp UI table + step size
    lo = max(0, atm_idx - 6)
    hi = min(len(parsed_rows), atm_idx + 7)
    sliced = parsed_rows[lo:hi]
    step = int(abs(parsed_rows[min(len(parsed_rows) - 1, atm_idx + 1)]["strike"] - atm_strike)) if len(parsed_rows) > 1 else 50
    if step <= 0:
        step = 50

    pcr = round(total_pe_oi / total_ce_oi, 2) if total_ce_oi > 0 else 0.0
    atm_iv = (sliced[min(len(sliced) - 1, atm_idx - lo)]["ce"]["iv"] + sliced[min(len(sliced) - 1, atm_idx - lo)]["pe"]["iv"]) / 2.0

    return {
        "underlying_ltp": round(underlying_ltp, 2),
        "atm_strike": atm_strike,
        "step": step,
        "iv_atm": round(atm_iv, 1),
        "pcr": pcr,
        "total_ce_oi": total_ce_oi,
        "total_pe_oi": total_pe_oi,
        "max_ce_oi_strike": max_ce_oi[1],
        "max_ce_oi_value": max_ce_oi[0],
        "max_pe_oi_strike": max_pe_oi[1],
        "max_pe_oi_value": max_pe_oi[0],
        "chain": sliced,
    }


def get_status() -> dict[str, Any]:
    """Return safe connection metadata without exposing any credential value."""
    mode = get_auth_mode()
    configured = mode != "none"
    live_ok = False
    probe_ltp: float | None = None
    if configured:
        res = get_batch_ltp(["NSE_NIFTY"])
        if "NSE_NIFTY" in res:
            live_ok = True
            probe_ltp = res["NSE_NIFTY"]
    return {
        "configured": configured,
        "auth_mode": mode,
        "live_data_ok": live_ok,
        "nifty_ltp": probe_ltp,
        "last_error": _LAST_ERROR["message"] if not live_ok else "",
        "last_error_code": _LAST_ERROR["code"] if not live_ok else "",
        "note": (
            "Live quotes & Option Chain active via Groww Trade API."
            if live_ok
            else (
                "Credentials set, but live data call failed — verify daily token expiry (6:00 AM IST) and paid Groww Trading API Live Data plan."
                if configured
                else "Not configured. Set GROWW_ACCESS_TOKEN (or GROWW_API_KEY + GROWW_API_SECRET) in environment / Vercel Project Settings."
            )
        ),
        "checked_at": dt.datetime.now(dt.timezone(dt.timedelta(hours=5, minutes=30))).strftime("%H:%M:%S IST"),
    }
