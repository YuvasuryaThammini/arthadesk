/* ArthaDesk — Indian Market Pre-Market & Intraday Research Desk */
(() => {
  "use strict";

  const DEFAULT_SETTINGS = {
    capital: 100000,
    riskPct: 1.0,
    dailyLimit: 2500,
    brokerageFlat: 20,
    theme: "dark",
  };

  const CHECKLIST_ITEMS = [
    { id: "c_global", text: "Reviewed overnight global cues (US, Asia, Crude, USD/INR, US 10Y)" },
    { id: "c_events", text: "Checked today's key events (RBI, Fed, CPI, expiry, major earnings)" },
    { id: "c_vix", text: "Adjusted position size for current India VIX volatility regime" },
    { id: "c_orb", text: "Waiting for 15-min Opening Range / candle close confirmation (no impulse chasing)" },
    { id: "c_rr", text: "Risk-to-Reward ratio is at least 1 : 1.5 with hard stop-loss defined" },
    { id: "c_daily", text: "Confirmed I am within my daily max loss limit & not revenge trading" },
  ];

  const state = {
    tab: "simple",
    brief: null,
    screener: [],
    screenerFilter: { search: "", bias: "ALL", sector: "ALL", sort: "conviction", dir: "desc" },
    news: null,
    newsFilter: { search: "", region: "ALL", sent: "ALL" },
    options: null,
    settings: loadJSON("arthadesk_settings", DEFAULT_SETTINGS),
    journal: loadJSON("arthadesk_journal", []),
    checklist: loadJSON("arthadesk_checklist", {}),
    activeStock: null,
  };

  // Helpers
  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => Array.from(document.querySelectorAll(sel));

  function loadJSON(key, fallback) {
    try {
      const v = localStorage.getItem(key);
      return v ? { ...(Array.isArray(fallback) ? [] : fallback), ...JSON.parse(v) } : fallback;
    } catch {
      return fallback;
    }
  }

  function loadArray(key) {
    try {
      const v = localStorage.getItem(key);
      const parsed = v ? JSON.parse(v) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  state.journal = loadArray("arthadesk_journal");

  function saveJSON(key, val) {
    try { localStorage.setItem(key, JSON.stringify(val)); } catch {}
  }

  function esc(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function fmtNum(n, digits = 2) {
    const v = Number(n);
    if (!Number.isFinite(v)) return "-";
    return v.toLocaleString("en-IN", { minimumFractionDigits: digits, maximumFractionDigits: digits });
  }

  function fmtINR(n, digits = 2) {
    const v = Number(n);
    if (!Number.isFinite(v)) return "-";
    const sign = v < 0 ? "-" : "";
    return `${sign}₹${Math.abs(v).toLocaleString("en-IN", { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
  }

  function fmtPct(n) {
    const v = Number(n);
    if (!Number.isFinite(v)) return "-";
    return `${v >= 0 ? "+" : ""}${v.toFixed(2)}%`;
  }

  function chgClass(n) {
    const v = Number(n);
    if (v > 0.001) return "bull";
    if (v < -0.001) return "bear";
    return "muted";
  }

  function toast(msg) {
    const el = $("#toast");
    el.textContent = msg;
    el.classList.add("show");
    clearTimeout(toast._t);
    toast._t = setTimeout(() => el.classList.remove("show"), 2600);
  }

  function applyTheme(theme) {
    document.documentElement.setAttribute("data-theme", theme);
    state.settings.theme = theme;
    saveJSON("arthadesk_settings", state.settings);
    const btn = $("#btn-theme");
    if (btn) btn.textContent = theme === "dark" ? "Light" : "Dark";
  }

  function switchTab(tab) {
    state.tab = tab;
    $$(".nav-tab").forEach((b) => {
      const active = b.dataset.tab === tab;
      b.classList.toggle("active", active);
      b.setAttribute("aria-selected", active ? "true" : "false");
    });
    $$(".view").forEach((v) => v.classList.toggle("active", v.id === `view-${tab}`));

    if (tab === "screener" && state.screener.length === 0) loadScreener();
    if (tab === "options" && !state.options) loadOptions();
    if (tab === "news" && !state.news) loadNews();
    if (tab === "risk") {
      renderChecklist();
      renderJournal();
      computeRiskCalc();
    }
  }

  // SVG Sparkline
  function svgSparkline(values, color) {
    if (!Array.isArray(values) || values.length < 2) return "";
    const w = 74, h = 24, pad = 2;
    const min = Math.min(...values);
    const max = Math.max(...values);
    const span = max - min || 1;
    const pts = values.map((v, i) => {
      const x = pad + (i / (values.length - 1)) * (w - pad * 2);
      const y = h - pad - ((v - min) / span) * (h - pad * 2);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    }).join(" ");
    return `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" aria-hidden="true">
      <polyline fill="none" stroke="${color}" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round" points="${pts}" />
    </svg>`;
  }

  // API fetches
  async function fetchJSON(url, opts) {
    const res = await fetch(url, opts);
    if (!res.ok) {
      let msg = `HTTP ${res.status}`;
      try {
        const d = await res.json();
        if (d.detail) msg = d.detail;
      } catch {}
      throw new Error(msg);
    }
    return res.json();
  }

  async function loadBrief(showToastMsg = false) {
    try {
      const data = await fetchJSON("/api/brief");
      state.brief = data;
      renderSession(data.session);
      renderTickerStrip(data);
      renderBrief(data);
      if (Array.isArray(data.screener_full) && data.screener_full.length) {
        state.screener = data.screener_full;
        populateSectorFilter();
        renderScreener();
      }
      if (data.news_full && Array.isArray(data.news_full.articles)) {
        state.news = data.news_full;
        renderNews();
      }
      renderSimpleSignals(data);
      if (typeof window.__arthaEnsureStream === "function") window.__arthaEnsureStream();
      if (data.options_default && !data.options_default.error && !state.options) {
        state.options = data.options_default;
        $("#opt-dte").value = data.options_default.dte_days;
        $("#opt-dte-val").textContent = Number(data.options_default.dte_days).toFixed(2);
        $("#opt-iv").value = data.options_default.iv_used;
        $("#opt-iv-val").textContent = Number(data.options_default.iv_used).toFixed(1);
        renderOptions();
      }
      $("#footer-updated").textContent = `Updated ${data.updated_at}`;
      if (showToastMsg) toast("Live global & Indian data refreshed");
    } catch (e) {
      toast(`Failed to load brief: ${e.message}`);
    }
  }

  async function loadScreener() {
    try {
      const data = await fetchJSON("/api/screener");
      state.screener = data.stocks || [];
      populateSectorFilter();
      renderScreener();
    } catch (e) {
      $("#screener-body").innerHTML = `<tr><td colspan="11" class="bear" style="text-align:center;padding:24px;">Error loading screener: ${esc(e.message)}</td></tr>`;
    }
  }

  async function loadNews(force = false) {
    try {
      const data = await fetchJSON(`/api/news?force=${force ? 1 : 0}`);
      state.news = data;
      renderNews();
      if (force) toast("News feeds refreshed");
    } catch (e) {
      toast(`Error loading news: ${e.message}`);
    }
  }

  async function loadOptions(overrideParams = false) {
    const underlying = $("#opt-underlying").value;
    const dte = $("#opt-dte").value;
    const iv = $("#opt-iv").value;
    const qs = new URLSearchParams({ underlying });
    if (overrideParams) {
      qs.set("dte", dte);
      qs.set("iv", iv);
    }
    try {
      const data = await fetchJSON(`/api/options?${qs.toString()}`);
      state.options = data;
      if (!overrideParams) {
        $("#opt-dte").value = data.dte_days;
        $("#opt-dte-val").textContent = Number(data.dte_days).toFixed(2);
        $("#opt-iv").value = data.iv_used;
        $("#opt-iv-val").textContent = Number(data.iv_used).toFixed(1);
      }
      renderOptions();
    } catch (e) {
      toast(`Options error: ${e.message}`);
    }
  }

  // Rendering: Header & Strip
  function renderSession(session) {
    if (!session) return;
    $("#session-time").textContent = formatISTNow();
    const dot = $("#session-dot");
    dot.className = `session-dot ${session.status}`;
    $("#session-chip").title = `${session.ist_time} — ${session.label}`;
  }

  function renderTickerStrip(data) {
    const picks = [
      ["^NSEI", "NIFTY"],
      ["^NSEBANK", "BANKNIFTY"],
      ["^BSESN", "SENSEX"],
      ["^INDIAVIX", "VIX"],
      ["^GSPC", "S&P 500"],
      ["^IXIC", "NASDAQ"],
      ["INR=X", "USD/INR"],
      ["BZ=F", "BRENT"],
    ];
    const pool = [...(data.indices || []), ...(data.macro || [])];
    const items = picks
      .map(([sym, shortLbl]) => {
        const q = pool.find((x) => x.symbol === sym);
        return q ? { ...q, shortLbl } : null;
      })
      .filter(Boolean)
      .map((q) => {
        const cls = q.symbol === "^INDIAVIX" ? (q.change_pct > 0 ? "warn" : "bull") : chgClass(q.change_pct);
        const decimals = q.price > 5000 ? 0 : (q.symbol === "INR=X" ? 2 : (q.price > 500 ? 1 : 2));
        return `<div class="strip-item">
          <span class="strip-label">${esc(q.shortLbl)}</span>
          <span class="strip-val">${fmtNum(q.price, decimals)}</span>
          <span class="strip-chg ${cls}">${fmtPct(q.change_pct)}</span>
        </div>`;
      });
    $("#ticker-strip").innerHTML = items.join("");
  }

  // Plain-English Home View: Today's Intraday Trade Signals
  function renderSimpleSignals(data) {
    if (!data || !$("#simple-market-banner")) return;
    const cue = data.cue || {};
    const newsSum = data.news_summary || {};
    const session = data.session || {};
    const toneCls = cue.tone === "bullish" ? "bull" : (cue.tone === "bearish" ? "bear" : "warn");
    const marketMood = cue.tone === "bullish"
      ? "Global & US markets are supportive — look for BUY setups above key triggers."
      : (cue.tone === "bearish"
          ? "Global & macro cues are weak — stay cautious or trade SELL setups below support."
          : "Global markets are mixed — wait for 9:30 AM breakout levels before entering.");

    $("#simple-market-banner").innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;gap:16px;flex-wrap:wrap;">
        <div>
          <div class="dim" style="font-size:11.5px;text-transform:uppercase;letter-spacing:0.05em;">
            ${esc(session.label || "NSE Session")} · ${esc(session.ist_time || "")}
          </div>
          <div style="font-size:17px;font-weight:700;margin-top:4px;" class="${toneCls}">
            Market Mood: ${esc(cue.opening_bias || "Mixed")} (Global Score ${cue.score > 0 ? "+" : ""}${cue.score ?? 0})
          </div>
          <div class="muted" style="font-size:13px;margin-top:3px;">${esc(marketMood)}</div>
        </div>
        <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;">
          <div class="panel panel-tight" style="background:var(--bg-elev);min-width:130px;">
            <div class="dim" style="font-size:10.5px;">INDIA VIX (FEAR)</div>
            <div class="mono" style="font-size:17px;font-weight:700;">${Number(cue.india_vix || 14).toFixed(2)}</div>
          </div>
          <div class="panel panel-tight" style="background:var(--bg-elev);min-width:155px;">
            <div class="dim" style="font-size:10.5px;">NEWS SENTIMENT</div>
            <div class="mono ${(newsSum.overall_score || 0) >= 0 ? "bull" : "bear"}" style="font-size:17px;font-weight:700;">
              ${newsSum.bullish ?? 0} Up / ${newsSum.bearish ?? 0} Down
            </div>
          </div>
        </div>
      </div>
    `;

    const buildIndexCard = (plan, title, sym) => {
      if (!plan) return `<div class="panel muted">${esc(title)} loading...</div>`;
      const isBull = plan.bias.includes("Bull");
      const isBear = plan.bias.includes("Bear");
      const dirLabel = isBull ? "LIKELY UP (BUY)" : (isBear ? "LIKELY DOWN (SELL)" : "WAIT FOR BREAKOUT");
      const dirCls = isBull ? "tag-bull" : (isBear ? "tag-bear" : "tag-warn");
      const activePlan = isBear ? plan.bear_plan : plan.bull_plan;
      const entryLbl = isBear ? "Sell Below" : "Invest / Buy Above";
      const reason = isBear
        ? `Index is below key average structure. Consider downside trade only if it breaks below ${fmtNum(plan.bear_plan.entry, 0)}, targeting ${fmtNum(plan.bear_plan.t1, 0)}.`
        : `Wait for a firm 15-min candle above ${fmtNum(plan.bull_plan.entry, 0)} to enter, targeting ${fmtNum(plan.bull_plan.t1, 0)} with stop-loss at ${fmtNum(plan.bull_plan.sl, 0)}.`;

      return `<div class="signal-card" data-open-stock="${esc(plan.ticker)}">
        <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;">
          <div>
            <div class="dim" style="font-size:11px;font-weight:600;text-transform:uppercase;">${esc(title)}</div>
            <div style="display:flex;align-items:baseline;gap:10px;margin-top:3px;">
              <span class="mono" style="font-size:24px;font-weight:700;" data-live-price="${esc(sym)}">${fmtNum(plan.price, 1)}</span>
              <span class="mono ${chgClass(plan.change_pct)}" style="font-size:13px;font-weight:600;" data-live-chg="${esc(sym)}">${fmtPct(plan.change_pct)}</span>
            </div>
          </div>
          <span class="tag ${dirCls}">${dirLabel}</span>
        </div>
        <div class="signal-levels">
          <div>
            <div class="sig-lvl-label">${entryLbl}</div>
            <div class="sig-lvl-val ${isBear ? "bear" : "bull"}">${fmtNum(activePlan.entry, 0)}</div>
          </div>
          <div>
            <div class="sig-lvl-label">Exit / Target</div>
            <div class="sig-lvl-val">${fmtNum(activePlan.t1, 0)}</div>
          </div>
          <div>
            <div class="sig-lvl-label">Stop-Loss</div>
            <div class="sig-lvl-val warn">${fmtNum(activePlan.sl, 0)}</div>
          </div>
        </div>
        <div class="muted" style="font-size:12.5px;line-height:1.45;">${esc(reason)}</div>
      </div>`;
    };

    $("#simple-index-cards").innerHTML =
      buildIndexCard(data.nifty_plan, "NIFTY 50 Today", "^NSEI") +
      buildIndexCard(data.banknifty_plan, "BANK NIFTY Today", "^NSEBANK");

    // Top Stock Ideas Today (mix strongest setups + news-active names like Tata Motors/Reliance)
    const allStocks = state.screener || [];
    const newsTickers = new Set();
    ((state.news && state.news.articles) || []).forEach((a) => (a.tickers || []).forEach((t) => newsTickers.add(t)));

    const prioritized = allStocks.slice().sort((a, b) => {
      const aScore = Math.abs(a.conviction - 50) + (newsTickers.has(a.ticker) ? 14 : 0);
      const bScore = Math.abs(b.conviction - 50) + (newsTickers.has(b.ticker) ? 14 : 0);
      return bScore - aScore;
    }).slice(0, 6);

    if (!prioritized.length) {
      $("#simple-stock-cards").innerHTML = `<div class="panel muted">Loading stock signals...</div>`;
      return;
    }

    $("#simple-stock-cards").innerHTML = prioritized.map((s) => {
      const isBull = s.bias.includes("Bull");
      const isBear = s.bias.includes("Bear");
      const dirText = isBull ? "BUY CALL" : (isBear ? "SELL CALL" : "WAIT");
      const dirCls = isBull ? "tag-bull" : (isBear ? "tag-bear" : "tag-warn");
      const plan = isBear ? s.bear_plan : s.bull_plan;
      const entryText = isBear ? "Sell Below" : "Buy Above";
      const hasNews = newsTickers.has(s.ticker);
      const why = (s.notes && s.notes[0]) ? s.notes[0] : "Technical pivot setup ready.";

      return `<div class="signal-card" data-open-stock="${esc(s.ticker)}">
        <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;">
          <div>
            <div style="display:flex;align-items:center;gap:6px;">
              <strong class="mono" style="font-size:15px;">${esc(s.ticker)}</strong>
              ${hasNews ? `<span class="tag tag-accent" style="font-size:10px;padding:1px 6px;">IN NEWS</span>` : ""}
            </div>
            <div class="dim" style="font-size:11.5px;">${esc(s.name)}</div>
          </div>
          <div style="text-align:right;">
            <div class="mono" style="font-size:16px;font-weight:700;" data-live-price="${esc(s.symbol)}">${fmtINR(s.price)}</div>
            <div class="mono ${chgClass(s.change_pct)}" style="font-size:11.5px;font-weight:600;" data-live-chg="${esc(s.symbol)}">${fmtPct(s.change_pct)}</div>
          </div>
        </div>

        <div style="display:flex;justify-content:space-between;align-items:center;">
          <span class="tag ${dirCls}">${dirText}</span>
          <span class="mono muted" style="font-size:11.5px;">Confidence ${s.conviction}%</span>
        </div>

        <div class="signal-levels">
          <div>
            <div class="sig-lvl-label">${entryText}</div>
            <div class="sig-lvl-val ${isBear ? "bear" : "bull"}">${fmtINR(plan.entry)}</div>
          </div>
          <div>
            <div class="sig-lvl-label">Target</div>
            <div class="sig-lvl-val">${fmtINR(plan.t1)}</div>
          </div>
          <div>
            <div class="sig-lvl-label">Stop-Loss</div>
            <div class="sig-lvl-val warn">${fmtINR(plan.sl)}</div>
          </div>
        </div>

        <div class="muted" style="font-size:12px;line-height:1.4;">${esc(why)}</div>
      </div>`;
    }).join("");

    $$("[data-open-stock]").forEach((card) => {
      card.addEventListener("click", () => openStockDrawer(card.dataset.openStock));
    });
  }

  function formatISTNow() {
    return new Intl.DateTimeFormat("en-GB", {
      timeZone: "Asia/Kolkata",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    }).format(new Date()) + " IST";
  }

  function applyLiveTicks(payload) {
    if (!payload || !payload.ticks) return;
    if (payload.session) renderSession(payload.session);
    Object.entries(payload.ticks).forEach(([sym, q]) => {
      const dec = sym.startsWith("^") ? 1 : 2;
      $$(`[data-live-price="${sym}"]`).forEach((el) => {
        el.textContent = sym.startsWith("^") ? fmtNum(q.price, dec) : fmtINR(q.price);
      });
      $$(`[data-live-chg="${sym}"]`).forEach((el) => {
        el.textContent = fmtPct(q.change_pct);
        el.className = `mono ${chgClass(q.change_pct)}`;
      });
    });
    const foot = $("#footer-updated");
    if (foot) foot.textContent = `Live tick: ${formatISTNow()}`;
  }

  // Rendering: Morning Brief
  function renderBrief(data) {
    const cue = data.cue;
    const session = data.session;
    const thumbPct = Math.max(2, Math.min(98, (cue.score + 100) / 2));
    const toneClass = cue.tone === "bullish" ? "bull" : (cue.tone === "bearish" ? "bear" : "warn");
    const vixTagClass = cue.vix_tag === "low" || cue.vix_tag === "normal" ? "tag-bull" : (cue.vix_tag === "elevated" ? "tag-warn" : "tag-bear");
    const newsSum = data.news_summary || {};

    $("#brief-subtitle").textContent = `${session.label} · News Sentiment: ${newsSum.overall_score ?? 0} (${newsSum.bullish ?? 0} bullish / ${newsSum.bearish ?? 0} bearish headlines)`;
    const srcBadge = $("#brief-source-badge");
    if (srcBadge) {
      if (data.data_source === "groww") {
        srcBadge.className = "tag tag-bull";
        srcBadge.textContent = "Groww Live";
      } else {
        srcBadge.className = "tag";
        srcBadge.textContent = data.groww_configured ? "Public Fallback" : "Public Feed";
      }
    }

    const renderIndexPlan = (plan, title) => {
      if (!plan) return `<div class="panel"><span class="muted">${esc(title)} unavailable</span></div>`;
      const bCls = plan.bias.includes("Bull") ? "tag-bull" : (plan.bias.includes("Bear") ? "tag-bear" : "tag-warn");
      return `<div class="panel">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
          <div>
            <span class="dim" style="font-size:11px;font-weight:600;letter-spacing:0.05em;text-transform:uppercase;">${esc(title)}</span>
            <div style="display:flex;align-items:baseline;gap:8px;margin-top:2px;">
              <span class="mono" style="font-size:21px;font-weight:700;">${fmtNum(plan.price, 1)}</span>
              <span class="mono ${chgClass(plan.change_pct)}" style="font-size:12.5px;font-weight:600;">${fmtPct(plan.change_pct)}</span>
            </div>
          </div>
          <span class="tag ${bCls}">${esc(plan.cpr.width_pct < 0.35 ? "Narrow CPR" : plan.cpr.width_pct >= 0.75 ? "Wide CPR" : "Mod CPR")}</span>
        </div>
        <div class="plan-strip">
          <div class="plan-col">
            <div class="plan-label bull">Bullish Above</div>
            <div class="plan-entry">${fmtNum(plan.bull_plan.entry, 0)}</div>
            <div class="plan-meta">T1 ${fmtNum(plan.bull_plan.t1, 0)} · SL ${fmtNum(plan.bull_plan.sl, 0)}</div>
          </div>
          <div class="plan-col">
            <div class="plan-label bear">Bearish Below</div>
            <div class="plan-entry">${fmtNum(plan.bear_plan.entry, 0)}</div>
            <div class="plan-meta">T1 ${fmtNum(plan.bear_plan.t1, 0)} · SL ${fmtNum(plan.bear_plan.sl, 0)}</div>
          </div>
        </div>
        <div style="display:flex;justify-content:space-between;margin-top:10px;font-size:12px;" class="muted">
          <span>Pivot <strong class="mono">${fmtNum(plan.cpr.pivot, 0)}</strong></span>
          <span>ATR ±<strong class="mono">${fmtNum(plan.indicators.atr14, 0)}</strong> pts</span>
          <span>RSI <strong class="mono">${plan.indicators.rsi14}</strong></span>
        </div>
      </div>`;
    };

    $("#brief-hero").innerHTML = `
      <div class="panel cue-panel">
        <div class="cue-top">
          <div>
            <span class="dim" style="font-size:11px;font-weight:600;letter-spacing:0.06em;text-transform:uppercase;">Global-to-India Opening Cue</span>
            <div class="cue-bias ${toneClass}">${esc(cue.opening_bias)}</div>
            <div class="muted" style="font-size:12.5px;">Estimated opening range: <strong class="mono">${esc(cue.estimated_gap)}</strong></div>
          </div>
          <div class="cue-score-box">
            <span class="dim" style="font-size:10.5px;text-transform:uppercase;letter-spacing:0.05em;">Cue Score</span>
            <div class="cue-score-num ${toneClass}">${cue.score > 0 ? "+" : ""}${cue.score}</div>
          </div>
        </div>
        <div>
          <div class="meter-track"><div class="meter-thumb" style="left:${thumbPct}%;"></div></div>
          <div class="meter-labels"><span>-100 Risk-Off</span><span>0 Neutral</span><span>+100 Risk-On</span></div>
        </div>
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
          <span class="tag ${vixTagClass}">India VIX ${cue.india_vix.toFixed(2)}</span>
          <span class="muted" style="font-size:12px;">${esc(cue.vix_regime)}</span>
        </div>
      </div>
      ${renderIndexPlan(data.nifty_plan, "NIFTY 50 Intraday Plan")}
      ${renderIndexPlan(data.banknifty_plan, "BANK NIFTY Intraday Plan")}
    `;

    // Global & India Indices Grid
    $("#global-indices-grid").innerHTML = (data.indices || []).map((q) => {
      const cls = chgClass(q.change_pct);
      const stroke = q.change_pct >= 0 ? "var(--bull)" : "var(--bear)";
      return `<div class="m-tile">
        <div class="m-tile-top">
          <span class="m-name">${esc(q.label)}</span>
          <span class="m-region">${esc(q.region)}</span>
        </div>
        <div class="m-bottom">
          <div>
            <div class="m-price">${fmtNum(q.price, q.price > 500 ? 1 : 2)}</div>
            <div class="m-chg ${cls}">${fmtPct(q.change_pct)}</div>
          </div>
          ${svgSparkline(q.sparkline, stroke)}
        </div>
      </div>`;
    }).join("");

    // Macro & Commodities
    $("#macro-list").innerHTML = (data.macro || []).map((m) => {
      const formattedVal = m.unit === "%" ? `${fmtNum(m.price, 2)}%` : `${esc(m.unit)}${fmtNum(m.price, 2)}`;
      return `
      <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;padding:10px 12px;border:1px solid var(--border);border-radius:var(--radius-sm);background:var(--bg-elev);">
        <div>
          <div style="font-weight:600;font-size:13px;">${esc(m.label)}</div>
          <div class="dim" style="font-size:11.5px;">${esc(m.impact)}</div>
        </div>
        <div style="text-align:right;flex-shrink:0;">
          <div class="mono" style="font-weight:700;font-size:14.5px;">${formattedVal}</div>
          <div class="mono ${chgClass(m.change_pct)}" style="font-size:12px;font-weight:600;">${fmtPct(m.change_pct)}</div>
        </div>
      </div>
    `;
    }).join("");

    // Sector Impact Table
    $("#sector-impact-body").innerHTML = (cue.sector_impacts || []).map((s) => {
      const tagCls = s.signal === "Tailwind" ? "tag-bull" : (s.signal === "Headwind" ? "tag-bear" : "");
      return `<tr>
        <td style="font-weight:600;">${esc(s.sector)}</td>
        <td class="mono" style="font-size:12px;">${esc(s.driver)}</td>
        <td><span class="tag ${tagCls}">${esc(s.signal)}</span></td>
        <td class="mono muted" style="font-size:12px;">${esc(s.watchlist)}</td>
        <td class="muted" style="white-space:normal;min-width:220px;">${esc(s.note)}</td>
      </tr>`;
    }).join("");

    // NSE Sector Bars
    const maxAbs = Math.max(1.5, ...(data.sectors || []).map((s) => Math.abs(s.change_pct)));
    $("#nse-sectors-list").innerHTML = (data.sectors || []).map((s) => {
      const w = Math.min(48, (Math.abs(s.change_pct) / maxAbs) * 48);
      const isPos = s.change_pct >= 0;
      const left = isPos ? 50 : 50 - w;
      const color = isPos ? "var(--bull)" : "var(--bear)";
      return `<div class="score-row" style="grid-template-columns:105px 1fr 62px;">
        <span style="font-weight:500;">${esc(s.sector)}</span>
        <div class="score-track">
          <div class="score-center"></div>
          <div class="score-bar" style="left:${left}%;width:${w}%;background:${color};"></div>
        </div>
        <span class="mono ${isPos ? "bull" : "bear"}" style="text-align:right;font-weight:600;">${fmtPct(s.change_pct)}</span>
      </div>`;
    }).join("");

    // Top Headlines
    $("#brief-headlines").innerHTML = (data.top_headlines || []).slice(0, 5).map((h) => {
      const tCls = h.sentiment === "Bullish" ? "tag-bull" : (h.sentiment === "Bearish" ? "tag-bear" : "");
      return `<div style="padding-bottom:10px;border-bottom:1px solid var(--border);">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:3px;font-size:11.5px;">
          <span class="dim">${esc(h.source)} · ${esc(h.region)} · ${esc(h.time_ago)}</span>
          <span class="tag ${tCls}" style="font-size:10.5px;padding:1px 6px;">${esc(h.sentiment)}</span>
        </div>
        <a href="${esc(h.link)}" target="_blank" rel="noopener noreferrer" style="font-weight:500;font-size:13px;line-height:1.38;display:block;">${esc(h.title)}</a>
      </div>`;
    }).join("");
  }

  // Rendering: Screener
  function populateSectorFilter() {
    const sectors = Array.from(new Set(state.screener.map((s) => s.sector))).sort();
    const sel = $("#sector-filter");
    const cur = sel.value;
    sel.innerHTML = `<option value="ALL">All Sectors</option>` + sectors.map((s) => `<option value="${esc(s)}">${esc(s)}</option>`).join("");
    sel.value = sectors.includes(cur) ? cur : "ALL";
  }

  function renderScreener() {
    const f = state.screenerFilter;
    let rows = state.screener.slice();

    if (f.search) {
      const q = f.search.toLowerCase();
      rows = rows.filter((r) =>
        r.ticker.toLowerCase().includes(q) ||
        r.name.toLowerCase().includes(q) ||
        r.sector.toLowerCase().includes(q)
      );
    }
    if (f.sector !== "ALL") rows = rows.filter((r) => r.sector === f.sector);
    if (f.bias === "NARROW_CPR") {
      rows = rows.filter((r) => r.cpr.width_pct < 0.35);
    } else if (f.bias !== "ALL") {
      rows = rows.filter((r) => r.bias === f.bias);
    }

    const mult = f.dir === "asc" ? 1 : -1;
    rows.sort((a, b) => {
      const getVal = (obj) => {
        if (f.sort === "rsi") return obj.indicators.rsi14;
        return obj[f.sort];
      };
      const av = getVal(a), bv = getVal(b);
      if (typeof av === "string") return av.localeCompare(bv) * mult;
      return (av - bv) * mult;
    });

    if (!rows.length) {
      $("#screener-body").innerHTML = `<tr><td colspan="11" class="muted" style="text-align:center;padding:28px;">No stocks match your filters. Try searching any NSE symbol in the Analyze box above.</td></tr>`;
      return;
    }

    $("#screener-body").innerHTML = rows.map((r) => {
      const bCls = r.bias.includes("Bull") ? "tag-bull" : (r.bias.includes("Bear") ? "tag-bear" : "tag-warn");
      const convColor = r.conviction >= 64 ? "var(--bull)" : (r.conviction <= 38 ? "var(--bear)" : "var(--warn)");
      const cprCls = r.cpr.width_pct < 0.35 ? "tag-accent" : "";
      return `<tr class="clickable" data-ticker="${esc(r.ticker)}">
        <td>
          <div class="stk-cell">
            <span class="stk-ticker">${esc(r.ticker)}</span>
            <span class="stk-name">${esc(r.name)}</span>
          </div>
        </td>
        <td class="muted">${esc(r.sector)}</td>
        <td class="num mono" style="font-weight:600;">${fmtNum(r.price)}</td>
        <td class="num mono ${chgClass(r.change_pct)}" style="font-weight:600;">${fmtPct(r.change_pct)}</td>
        <td class="num mono ${r.indicators.rsi14 > 70 ? "warn" : (r.indicators.rsi14 < 30 ? "accent" : "")}">${r.indicators.rsi14}</td>
        <td class="num mono ${r.rvol >= 1.3 ? "bull" : "muted"}">${r.rvol.toFixed(2)}x</td>
        <td><span class="tag ${cprCls}">${r.cpr.width_pct.toFixed(2)}% · ${esc(r.cpr.width_pct < 0.35 ? "Narrow" : r.cpr.width_pct >= 0.75 ? "Wide" : "Mod")}</span></td>
        <td><span class="tag ${bCls}">${esc(r.setup_tag)}</span></td>
        <td class="num">
          <div class="conv-bar">
            <div class="conv-track"><div class="conv-fill" style="width:${r.conviction}%;background:${convColor};"></div></div>
            <span class="mono" style="font-weight:600;min-width:24px;">${r.conviction}</span>
          </div>
        </td>
        <td class="num mono bull">${fmtNum(r.bull_plan.entry)}</td>
        <td class="num mono bear">${fmtNum(r.bear_plan.entry)}</td>
      </tr>`;
    }).join("");

    $$("#screener-body tr.clickable").forEach((tr) => {
      tr.addEventListener("click", () => openStockDrawer(tr.dataset.ticker));
    });
  }

  // Drawer: Candlestick + Level Overlay Chart
  function renderCandlesSVG(stock) {
    const candles = stock.candles || [];
    if (candles.length < 2) return `<div class="muted">No candle data</div>`;
    const w = 576, h = 230, padL = 8, padR = 64, padT = 16, padB = 22;

    const levelLines = [
      { label: "R1", val: stock.pivots.r1, color: "#f43f5e", dash: "3,3" },
      { label: "Bull", val: stock.bull_plan.entry, color: "#10b981", dash: "5,3" },
      { label: "Pivot", val: stock.cpr.pivot, color: "#38bdf8", dash: "2,2" },
      { label: "Bear", val: stock.bear_plan.entry, color: "#fb7185", dash: "5,3" },
      { label: "S1", val: stock.pivots.s1, color: "#f59e0b", dash: "3,3" },
    ];

    const allVals = [
      ...candles.flatMap((c) => [c.h, c.l]),
      stock.bull_plan.entry,
      stock.bear_plan.entry,
    ];
    const minP = Math.min(...allVals) * 0.996;
    const maxP = Math.max(...allVals) * 1.004;
    const span = maxP - minP || 1;
    const plotW = w - padL - padR;
    const plotH = h - padT - padB;
    const yOf = (p) => padT + ((maxP - p) / span) * plotH;
    const stepX = plotW / candles.length;
    const bodyW = Math.max(3, Math.min(10, stepX * 0.62));

    const gridSvg = [0, 0.25, 0.5, 0.75, 1].map((t) => {
      const y = padT + t * plotH;
      const p = maxP - t * span;
      return `<line x1="${padL}" x2="${w - padR}" y1="${y}" y2="${y}" stroke="rgba(148,163,184,0.1)" />
        <text x="${w - padR + 6}" y="${y + 3}" fill="#667589" font-size="10" font-family="JetBrains Mono">${fmtNum(p, p > 500 ? 0 : 1)}</text>`;
    }).join("");

    // De-collide right-edge level labels so close levels never overlap
    const visibleLevels = levelLines
      .filter((lv) => lv.val >= minP && lv.val <= maxP)
      .map((lv) => ({ ...lv, y: yOf(lv.val), ly: yOf(lv.val) }))
      .sort((a, b) => a.y - b.y);
    for (let i = 1; i < visibleLevels.length; i++) {
      if (visibleLevels[i].ly - visibleLevels[i - 1].ly < 15) {
        visibleLevels[i].ly = visibleLevels[i - 1].ly + 15;
      }
    }
    const levelsSvg = visibleLevels.map((lv) => {
      return `<line x1="${padL}" x2="${w - padR}" y1="${lv.y}" y2="${lv.y}" stroke="${lv.color}" stroke-width="1" stroke-dasharray="${lv.dash}" opacity="0.78" />
        <rect x="${w - padR + 2}" y="${lv.ly - 7}" width="60" height="14" rx="3" fill="${lv.color}" opacity="0.18" />
        <text x="${w - padR + 5}" y="${lv.ly + 3.5}" fill="${lv.color}" font-size="9" font-weight="600" font-family="JetBrains Mono">${lv.label} ${fmtNum(lv.val, 0)}</text>`;
    }).join("");

    const barsSvg = candles.map((c, i) => {
      const cx = padL + i * stepX + stepX / 2;
      const up = c.c >= c.o;
      const col = up ? "#10b981" : "#f43f5e";
      const yH = yOf(c.h), yL = yOf(c.l), yO = yOf(c.o), yC = yOf(c.c);
      const top = Math.min(yO, yC);
      const bh = Math.max(1.5, Math.abs(yC - yO));
      return `<line x1="${cx}" x2="${cx}" y1="${yH}" y2="${yL}" stroke="${col}" stroke-width="1.2" />
        <rect x="${cx - bodyW / 2}" y="${top}" width="${bodyW}" height="${bh}" fill="${col}" rx="1" />`;
    }).join("");

    const firstDate = candles[0]?.date || "";
    const lastDate = candles[candles.length - 1]?.date || "";

    return `<svg viewBox="0 0 ${w} ${h}" width="100%" height="${h}" role="img" aria-label="Candlestick chart with intraday pivot levels">
      ${gridSvg}
      ${levelsSvg}
      ${barsSvg}
      <text x="${padL}" y="${h - 5}" fill="#667589" font-size="10" font-family="JetBrains Mono">${esc(firstDate)}</text>
      <text x="${w - padR}" y="${h - 5}" text-anchor="end" fill="#667589" font-size="10" font-family="JetBrains Mono">${esc(lastDate)} (Last ${candles.length} sessions)</text>
    </svg>`;
  }

  async function openStockDrawer(symbolOrTicker) {
    $("#drawer-backdrop").classList.add("open");
    $("#stock-drawer").classList.add("open");
    $("#drawer-ticker").textContent = symbolOrTicker.toUpperCase();
    $("#drawer-name").textContent = "Fetching live NSE analysis...";
    $("#drawer-body").innerHTML = `<div class="skeleton" style="height:220px;"></div><div class="skeleton" style="height:120px;"></div>`;

    try {
      const rawUpper = symbolOrTicker.trim().toUpperCase().replace(".NS", "").replace(".BO", "");
      const aliasMap = {
        "TATA MOTORS": "TMPV", "TATAMOTORS": "TMPV", "TATA MOTOR": "TMPV",
        "SBI": "SBIN", "STATE BANK": "SBIN", "HDFC": "HDFCBANK", "ICICI": "ICICIBANK",
        "AIRTEL": "BHARTIARTL", "INFOSYS": "INFY", "HUL": "HINDUNILVR", "L&T": "LT",
        "RIL": "RELIANCE", "ZOMATO": "ETERNAL", "NIFTY 50": "NIFTY", "NIFTY50": "NIFTY",
        "BANK NIFTY": "BANKNIFTY", "NIFTYBANK": "BANKNIFTY",
      };
      const upperKey = aliasMap[rawUpper] || rawUpper;
      let data = null;
      if (upperKey === "NIFTY" && state.brief?.nifty_plan) data = state.brief.nifty_plan;
      else if (upperKey === "BANKNIFTY" && state.brief?.banknifty_plan) data = state.brief.banknifty_plan;
      else data = state.screener.find((x) => x.ticker === upperKey || x.name.toUpperCase().includes(rawUpper));

      if (data) {
        const rel = ((state.news && state.news.articles) || []).filter(
          (a) => (a.tickers || []).includes(data.ticker) || (a.title || "").toLowerCase().includes(data.ticker.toLowerCase())
        ).slice(0, 6);
        data = { ...data, related_news: rel };
      } else {
        data = await fetchJSON(`/api/stock/${encodeURIComponent(symbolOrTicker)}`);
      }
      state.activeStock = data;
      const bCls = data.bias.includes("Bull") ? "tag-bull" : (data.bias.includes("Bear") ? "tag-bear" : "tag-warn");
      $("#drawer-ticker").textContent = data.ticker;
      $("#drawer-name").textContent = `${data.name} · ${data.sector} · Lot ${data.lot_size}`;
      $("#drawer-bias").className = `tag ${bCls}`;
      $("#drawer-bias").textContent = `${data.bias} (${data.conviction}/100)`;
      $("#drawer-price").textContent = fmtINR(data.price);
      $("#drawer-chg").className = `mono ${chgClass(data.change_pct)}`;
      $("#drawer-chg").textContent = `${data.change >= 0 ? "+" : ""}${fmtNum(data.change)} (${fmtPct(data.change_pct)})`;

      const sb = data.score_breakdown;
      const scoreRows = [
        ["Trend (EMAs)", sb.trend, 50],
        ["Momentum (RSI)", sb.momentum, 25],
        ["Rel. Volume", sb.volume, 15],
        ["Global Sector", sb.global_sector, 15],
        ["News Sentiment", sb.news, 25],
      ].map(([label, val, max]) => {
        const pct = Math.min(48, (Math.abs(val) / max) * 48);
        const pos = val >= 0;
        return `<div class="score-row">
          <span class="muted">${label}</span>
          <div class="score-track">
            <div class="score-center"></div>
            <div class="score-bar" style="left:${pos ? 50 : 50 - pct}%;width:${pct}%;background:${pos ? "var(--bull)" : "var(--bear)"};"></div>
          </div>
          <span class="mono ${pos ? "bull" : "bear"}" style="text-align:right;">${val >= 0 ? "+" : ""}${val}</span>
        </div>`;
      }).join("");

      const hasIntra = Boolean(data.intraday && data.intraday.intraday_candles && data.intraday.intraday_candles.length >= 2);
      const chartMode = hasIntra ? "intraday" : "daily";

      $("#drawer-body").innerHTML = `
        <div>
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:8px;flex-wrap:wrap;">
            <div class="chip-group" id="drawer-chart-tabs">
              <button class="chip ${chartMode === "intraday" ? "active" : ""}" data-cmode="intraday" id="btn-cmode-intra">5m Intraday (VWAP + ORB)</button>
              <button class="chip ${chartMode === "daily" ? "active" : ""}" data-cmode="daily" id="btn-cmode-daily">Daily 35d</button>
            </div>
            <div id="drawer-intra-pills" style="display:flex;gap:6px;flex-wrap:wrap;font-size:11.5px;">
              ${hasIntra ? `
                <span class="tag tag-accent mono">VWAP ${fmtNum(data.intraday.vwap)}</span>
                <span class="tag tag-bull mono">ORB H ${fmtNum(data.intraday.orb_high)}</span>
                <span class="tag tag-bear mono">ORB L ${fmtNum(data.intraday.orb_low)}</span>
              ` : `<span class="dim">Loading 5m intraday...</span>`}
            </div>
          </div>
          <div class="chart-box" id="drawer-chart-box">${renderCandlesSVG(data, chartMode)}</div>
        </div>

        <div class="grid-2" style="gap:10px;">
          <div class="panel panel-tight">
            <div class="plan-label bull">Conditional Long Setup</div>
            <div class="kv-row"><span class="kv-key">Buy Above</span><span class="kv-val bull">${fmtINR(data.bull_plan.entry)}</span></div>
            <div class="kv-row"><span class="kv-key">Stop-Loss</span><span class="kv-val bear">${fmtINR(data.bull_plan.sl)}</span></div>
            <div class="kv-row"><span class="kv-key">Target 1 / 2</span><span class="kv-val">${fmtNum(data.bull_plan.t1, 1)} / ${fmtNum(data.bull_plan.t2, 1)}</span></div>
            <div class="kv-row"><span class="kv-key">Risk : Reward</span><span class="kv-val">1 : ${data.bull_plan.rr}</span></div>
            <button class="btn btn-bull btn-sm mt-12" style="width:100%;" id="drawer-use-long">Send Long to Risk Calc</button>
          </div>
          <div class="panel panel-tight">
            <div class="plan-label bear">Conditional Short Setup</div>
            <div class="kv-row"><span class="kv-key">Sell Below</span><span class="kv-val bear">${fmtINR(data.bear_plan.entry)}</span></div>
            <div class="kv-row"><span class="kv-key">Stop-Loss</span><span class="kv-val bull">${fmtINR(data.bear_plan.sl)}</span></div>
            <div class="kv-row"><span class="kv-key">Target 1 / 2</span><span class="kv-val">${fmtNum(data.bear_plan.t1, 1)} / ${fmtNum(data.bear_plan.t2, 1)}</span></div>
            <div class="kv-row"><span class="kv-key">Risk : Reward</span><span class="kv-val">1 : ${data.bear_plan.rr}</span></div>
            <button class="btn btn-bear btn-sm mt-12" style="width:100%;" id="drawer-use-short">Send Short to Risk Calc</button>
          </div>
        </div>

        <div class="panel panel-tight">
          <div class="sub-head"><span>Key Technical &amp; CPR Levels</span><span class="tag">${esc(data.cpr.type)}</span></div>
          <div class="grid-2" style="gap:0 20px;">
            <div>
              <div class="kv-row"><span class="kv-key">Prev Day High (PDH)</span><span class="kv-val">${fmtINR(data.pdh)}</span></div>
              <div class="kv-row"><span class="kv-key">Prev Day Low (PDL)</span><span class="kv-val">${fmtINR(data.pdl)}</span></div>
              <div class="kv-row"><span class="kv-key">CPR TC / Pivot / BC</span><span class="kv-val" style="font-size:11.5px;">${fmtNum(data.cpr.tc, 0)} / ${fmtNum(data.cpr.pivot, 0)} / ${fmtNum(data.cpr.bc, 0)}</span></div>
              <div class="kv-row"><span class="kv-key">Classic R1 / R2</span><span class="kv-val">${fmtNum(data.pivots.r1, 0)} / ${fmtNum(data.pivots.r2, 0)}</span></div>
              <div class="kv-row"><span class="kv-key">Classic S1 / S2</span><span class="kv-val">${fmtNum(data.pivots.s1, 0)} / ${fmtNum(data.pivots.s2, 0)}</span></div>
            </div>
            <div>
              <div class="kv-row"><span class="kv-key">EMA 9 / 20 / 50</span><span class="kv-val" style="font-size:11.5px;">${fmtNum(data.indicators.ema9, 0)} / ${fmtNum(data.indicators.ema20, 0)} / ${fmtNum(data.indicators.ema50, 0)}</span></div>
              <div class="kv-row"><span class="kv-key">RSI (14)</span><span class="kv-val">${data.indicators.rsi14}</span></div>
              <div class="kv-row"><span class="kv-key">ATR (14)</span><span class="kv-val">${fmtINR(data.indicators.atr14)} (${data.indicators.atr_pct}%)</span></div>
              <div class="kv-row"><span class="kv-key">Expected Day Range</span><span class="kv-val" style="font-size:11.5px;">${fmtNum(data.indicators.expected_range_low, 0)} – ${fmtNum(data.indicators.expected_range_high, 0)}</span></div>
              <div class="kv-row"><span class="kv-key">Rel. Volume (20d)</span><span class="kv-val">${data.rvol}x</span></div>
            </div>
          </div>
        </div>

        <div class="panel panel-tight">
          <div class="sub-head"><span>Conviction Breakdown (${data.conviction}/100)</span></div>
          <div class="stack" style="gap:8px;">${scoreRows}</div>
          <ul style="margin:12px 0 0;padding-left:18px;font-size:12.5px;color:var(--text-muted);">
            ${data.notes.map((n) => `<li>${esc(n)}</li>`).join("")}
          </ul>
        </div>

        ${(data.related_news || []).length ? `
          <div class="panel panel-tight">
            <div class="sub-head"><span>Related Live Headlines</span></div>
            <div class="stack" style="gap:8px;">
              ${data.related_news.map((h) => `<a href="${esc(h.link)}" target="_blank" rel="noopener noreferrer" style="font-size:12.5px;border-bottom:1px solid var(--border);padding-bottom:6px;">
                <span class="dim mono" style="font-size:11px;">[${esc(h.sentiment)}] ${esc(h.source)} ·</span> ${esc(h.title)}
              </a>`).join("")}
            </div>
          </div>` : ""}

        <div style="display:flex; gap:10px;">
          <button class="btn btn-primary" style="flex:1;" id="drawer-log-trade">Log Setup in Paper Journal</button>
          <button class="btn" id="drawer-open-options">View Options</button>
        </div>
      `;

      const wireChartTabs = (stockObj) => {
        $$("#drawer-chart-tabs .chip").forEach((btn) => {
          btn.addEventListener("click", () => {
            $$("#drawer-chart-tabs .chip").forEach((x) => x.classList.remove("active"));
            btn.classList.add("active");
            $("#drawer-chart-box").innerHTML = renderCandlesSVG(stockObj, btn.dataset.cmode);
          });
        });
      };
      wireChartTabs(data);

      // If opened from pre-hydrated screener list, fetch 5m intraday candles + VWAP + ORB cleanly
      if (!hasIntra) {
        fetchJSON(`/api/stock/${encodeURIComponent(data.ticker)}`)
          .then((fresh) => {
            if (!state.activeStock || state.activeStock.ticker !== data.ticker) return;
            if (fresh.intraday && fresh.intraday.intraday_candles?.length >= 2) {
              data.intraday = fresh.intraday;
              state.activeStock = data;
              const pills = $("#drawer-intra-pills");
              if (pills) {
                pills.innerHTML = `
                  <span class="tag tag-accent mono">VWAP ${fmtNum(fresh.intraday.vwap)}</span>
                  <span class="tag tag-bull mono">ORB H ${fmtNum(fresh.intraday.orb_high)}</span>
                  <span class="tag tag-bear mono">ORB L ${fmtNum(fresh.intraday.orb_low)}</span>
                `;
              }
              $("#btn-cmode-intra")?.classList.add("active");
              $("#btn-cmode-daily")?.classList.remove("active");
              $("#drawer-chart-box").innerHTML = renderCandlesSVG(data, "intraday");
              wireChartTabs(data);
            } else {
              const pills = $("#drawer-intra-pills");
              if (pills) pills.innerHTML = `<span class="dim">Daily view (no 5m bars yet)</span>`;
            }
          })
          .catch(() => {
            const pills = $("#drawer-intra-pills");
            if (pills) pills.innerHTML = `<span class="dim">Daily 35d view</span>`;
          });
      }

      $("#drawer-use-long").addEventListener("click", () => sendToRiskCalc(data, "LONG"));
      $("#drawer-use-short").addEventListener("click", () => sendToRiskCalc(data, "SHORT"));
      $("#drawer-log-trade").addEventListener("click", () => {
        const side = data.bias.includes("Bear") ? "SHORT" : "LONG";
        const plan = side === "SHORT" ? data.bear_plan : data.bull_plan;
        openJournalModal({
          symbol: data.ticker,
          side,
          entry: plan.entry,
          sl: plan.sl,
          target: plan.t1,
          note: `${data.setup_tag} · Conviction ${data.conviction}/100`,
        });
      });
      $("#drawer-open-options").addEventListener("click", () => {
        closeDrawer();
        const sel = $("#opt-underlying");
        if (!Array.from(sel.options).some((o) => o.value === data.ticker)) {
          sel.add(new Option(data.ticker, data.ticker));
        }
        sel.value = data.ticker;
        switchTab("options");
        loadOptions(false);
      });
    } catch (e) {
      $("#drawer-body").innerHTML = `<div class="callout callout-warn">${esc(e.message)}</div>`;
    }
  }

  function closeDrawer() {
    $("#drawer-backdrop").classList.remove("open");
    $("#stock-drawer").classList.remove("open");
  }

  function sendToRiskCalc(stock, side) {
    const plan = side === "SHORT" ? stock.bear_plan : stock.bull_plan;
    $("#calc-segment").value = "equity_intraday";
    $("#calc-direction").value = side;
    $("#calc-entry").value = plan.entry;
    $("#calc-sl").value = plan.sl;
    $("#calc-target").value = plan.t1;
    $("#calc-qty-override").value = "";
    closeDrawer();
    switchTab("risk");
    toast(`Loaded ${stock.ticker} ${side} trigger into Risk Calculator`);
  }

  // Rendering: Options Desk
  function buildStrategyLegs(data, strat, offsetStrikes) {
    const chain = data.chain;
    const atmIdx = chain.findIndex((r) => r.is_atm);
    const getRow = (rel) => chain[Math.max(0, Math.min(chain.length - 1, atmIdx + rel))];

    if (strat === "long_ce") {
      const r = getRow(0);
      return [{ action: "BUY", type: "CE", strike: r.strike, ...r.ce }];
    }
    if (strat === "long_pe") {
      const r = getRow(0);
      return [{ action: "BUY", type: "PE", strike: r.strike, ...r.pe }];
    }
    if (strat === "bull_call") {
      const r1 = getRow(0), r2 = getRow(offsetStrikes);
      return [
        { action: "BUY", type: "CE", strike: r1.strike, ...r1.ce },
        { action: "SELL", type: "CE", strike: r2.strike, ...r2.ce },
      ];
    }
    if (strat === "bear_put") {
      const r1 = getRow(0), r2 = getRow(-offsetStrikes);
      return [
        { action: "BUY", type: "PE", strike: r1.strike, ...r1.pe },
        { action: "SELL", type: "PE", strike: r2.strike, ...r2.pe },
      ];
    }
    if (strat === "iron_condor") {
      const sp = getRow(-offsetStrikes), bp = getRow(-(offsetStrikes + 2));
      const sc = getRow(offsetStrikes), bc = getRow(offsetStrikes + 2);
      return [
        { action: "BUY", type: "PE", strike: bp.strike, ...bp.pe },
        { action: "SELL", type: "PE", strike: sp.strike, ...sp.pe },
        { action: "SELL", type: "CE", strike: sc.strike, ...sc.ce },
        { action: "BUY", type: "CE", strike: bc.strike, ...bc.ce },
      ];
    }
    // short_strangle
    const sp = getRow(-offsetStrikes), sc = getRow(offsetStrikes);
    return [
      { action: "SELL", type: "PE", strike: sp.strike, ...sp.pe },
      { action: "SELL", type: "CE", strike: sc.strike, ...sc.ce },
    ];
  }

  function legPayoffAtExpiry(leg, spotEnd) {
    const intrinsic = leg.type === "CE" ? Math.max(0, spotEnd - leg.strike) : Math.max(0, leg.strike - spotEnd);
    return leg.action === "BUY" ? intrinsic - leg.premium : leg.premium - intrinsic;
  }

  function renderOptions() {
    const d = state.options;
    if (!d) return;
    const strat = $("#opt-strategy").value;
    const lots = Math.max(1, parseInt($("#opt-lots").value, 10) || 1);
    const offset = parseInt($("#opt-offset").value, 10) || 2;
    const totalQty = lots * d.lot_size;

    $("#opt-summary-cards").innerHTML = `
      <div class="panel panel-tight">
        <div class="dim" style="font-size:11.5px;text-transform:uppercase;letter-spacing:0.05em;">Live Spot (${esc(d.underlying)})</div>
        <div class="mono" style="font-size:21px;font-weight:700;margin-top:2px;">${fmtNum(d.spot, 1)}</div>
        <div class="mono ${chgClass(d.change_pct)}" style="font-size:12px;">${fmtPct(d.change_pct)} · ATM ${d.atm_strike}</div>
      </div>
      <div class="panel panel-tight">
        <div class="dim" style="font-size:11.5px;text-transform:uppercase;letter-spacing:0.05em;">India VIX / IV Used</div>
        <div class="mono" style="font-size:21px;font-weight:700;margin-top:2px;">${d.india_vix.toFixed(2)} <span class="muted" style="font-size:13px;">/ ${d.iv_used}%</span></div>
        <div class="muted" style="font-size:12px;">Lot size: ${d.lot_size} · Qty: ${totalQty}</div>
      </div>
      <div class="panel panel-tight">
        <div class="dim" style="font-size:11.5px;text-transform:uppercase;letter-spacing:0.05em;">1-Sigma Expected Day Move</div>
        <div class="mono accent" style="font-size:21px;font-weight:700;margin-top:2px;">±${fmtNum(d.expected_day_move_pts, 1)}</div>
        <div class="mono muted" style="font-size:12px;">${fmtNum(d.expected_range[0], 0)} – ${fmtNum(d.expected_range[1], 0)}</div>
      </div>
      <div class="panel panel-tight">
        <div class="dim" style="font-size:11.5px;text-transform:uppercase;letter-spacing:0.05em;">Next Expiry</div>
        <div class="mono" style="font-size:21px;font-weight:700;margin-top:2px;">${esc(d.expiries[0]?.short || "-")}</div>
        <div class="muted" style="font-size:12px;">${d.dte_days} DTE modeled</div>
      </div>
    `;

    const legs = buildStrategyLegs(d, strat, offset);
    const netDelta = legs.reduce((a, l) => a + (l.action === "BUY" ? l.delta : -l.delta), 0) * totalQty;
    const netTheta = legs.reduce((a, l) => a + (l.action === "BUY" ? l.theta_day : -l.theta_day), 0) * totalQty;
    const netDebit = legs.reduce((a, l) => a + (l.action === "BUY" ? l.premium : -l.premium), 0) * totalQty;

    // Sample payoff curve across ±6.5 strikes
    const lowS = d.spot - d.step * 7;
    const highS = d.spot + d.step * 7;
    const pts = [];
    for (let i = 0; i <= 80; i++) {
      const s = lowS + ((highS - lowS) * i) / 80;
      const pnl = legs.reduce((a, l) => a + legPayoffAtExpiry(l, s), 0) * totalQty;
      pts.push({ s, pnl });
    }
    const maxPnl = Math.max(...pts.map((p) => p.pnl));
    const minPnl = Math.min(...pts.map((p) => p.pnl));
    const unlimitedLoss = strat === "short_strangle";
    const unlimitedProfit = strat === "long_ce" || strat === "long_pe";

    // Breakevens
    const breakevens = [];
    for (let i = 1; i < pts.length; i++) {
      if ((pts[i - 1].pnl <= 0 && pts[i].pnl >= 0) || (pts[i - 1].pnl >= 0 && pts[i].pnl <= 0)) {
        const ratio = Math.abs(pts[i - 1].pnl) / (Math.abs(pts[i - 1].pnl) + Math.abs(pts[i].pnl) || 1);
        breakevens.push(pts[i - 1].s + (pts[i].s - pts[i - 1].s) * ratio);
      }
    }

    $("#opt-legs-summary").innerHTML = legs.map((l) => `
      <div style="display:flex;justify-content:space-between;align-items:center;padding:8px 11px;border-radius:var(--radius-sm);background:var(--bg-elev);border:1px solid var(--border);">
        <div style="display:flex;align-items:center;gap:8px;">
          <span class="tag ${l.action === "BUY" ? "tag-bull" : "tag-bear"}">${l.action}</span>
          <span class="mono" style="font-weight:600;">${d.underlying} ${l.strike} ${l.type}</span>
        </div>
        <span class="mono" style="font-size:12.5px;">₹${fmtNum(l.premium)} · Δ ${l.delta} · Θ ${l.theta_day}</span>
      </div>
    `).join("");

    const maxRiskAllowed = state.settings.capital * (state.settings.riskPct / 100);
    const exceedsRisk = unlimitedLoss || Math.abs(minPnl) > maxRiskAllowed;
    const badge = $("#opt-risk-badge");
    badge.className = `tag ${exceedsRisk ? "tag-bear" : "tag-bull"}`;
    badge.textContent = unlimitedLoss ? "Unlimited Risk" : (exceedsRisk ? `Exceeds ${state.settings.riskPct}% Risk` : "Within Risk Rule");

    $("#opt-stats").innerHTML = `
      <div class="kv-row"><span class="kv-key">${netDebit >= 0 ? "Net Premium Paid (Debit)" : "Net Premium Credit"}</span><span class="kv-val">${fmtINR(Math.abs(netDebit), 0)}</span></div>
      <div class="kv-row"><span class="kv-key">Max Profit (Expiry)</span><span class="kv-val bull">${unlimitedProfit ? "Unlimited" : fmtINR(maxPnl, 0)}</span></div>
      <div class="kv-row"><span class="kv-key">Max Loss (Expiry)</span><span class="kv-val bear">${unlimitedLoss ? "Unlimited" : fmtINR(minPnl, 0)}</span></div>
      <div class="kv-row"><span class="kv-key">Breakeven(s)</span><span class="kv-val">${breakevens.length ? breakevens.map((b) => fmtNum(b, 0)).join(" / ") : "-"}</span></div>
      <div class="kv-row"><span class="kv-key">Net Theta Decay / Day</span><span class="kv-val ${netTheta < 0 ? "warn" : "bull"}">${fmtINR(netTheta, 0)}/day</span></div>
      <div class="kv-row"><span class="kv-key">Position Delta</span><span class="kv-val">${netDelta.toFixed(1)}</span></div>
    `;

    // Risk Warnings
    const warnings = [];
    if (d.dte_days <= 1.2) {
      warnings.push("Expiry-window alert: Theta decay accelerates sharply; option buyers lose time value fast during sideways hours.");
    }
    if (d.india_vix > 18) {
      warnings.push("Elevated India VIX: Option premiums are expensive — defined-risk spreads reduce IV crush exposure.");
    }
    if (unlimitedLoss) {
      warnings.push("Unhedged Short Strangle carries theoretically unlimited loss on sharp gap moves. Prefer Iron Condor for defined risk.");
    }
    if (!unlimitedLoss && Math.abs(minPnl) > maxRiskAllowed) {
      warnings.push(`Max loss (${fmtINR(Math.abs(minPnl), 0)}) exceeds your ${state.settings.riskPct}% per-trade budget (${fmtINR(maxRiskAllowed, 0)}). Reduce lots or widen hedge.`);
    }
    $("#opt-warnings").innerHTML = warnings.map((w) => `<div class="callout callout-warn" style="font-size:12px;">${esc(w)}</div>`).join("");

    // SVG Payoff Chart
    $("#opt-payoff-chart").innerHTML = renderPayoffSVG(pts, d.spot);

    // Chain Table & Source Badge (Live Groww OI/PCR vs BS theoretical model)
    const isGrowwLive = d.source === "groww_live";
    const srcB = $("#opt-source-badge");
    if (srcB) {
      srcB.className = `tag ${isGrowwLive ? "tag-bull" : ""}`;
      srcB.textContent = isGrowwLive ? "Groww Live Chain" : "BS Model";
    }
    const discEl = $("#opt-disclaimer");
    if (discEl && d.disclaimer) discEl.textContent = d.disclaimer;
    const titleEl = $("#opt-chain-title");
    if (titleEl) {
      titleEl.textContent = isGrowwLive
        ? `Live Exchange Option Chain — OI, IV & Greeks (ATM ±6 Strikes)`
        : `Theoretical Option Chain (ATM ±6 Strikes)`;
    }

    const oiStrip = $("#opt-oi-strip");
    if (oiStrip) {
      if (isGrowwLive && d.pcr !== undefined) {
        oiStrip.style.display = "grid";
        const pcrTone = d.pcr >= 1.15 ? "bull" : (d.pcr <= 0.75 ? "bear" : "warn");
        const fmtOI = (n) => (Number(n || 0) >= 100000 ? `${(n / 100000).toFixed(2)}L` : Number(n || 0).toLocaleString("en-IN"));
        oiStrip.innerHTML = `
          <div class="panel panel-tight">
            <div class="dim" style="font-size:11px;text-transform:uppercase;">Put-Call Ratio (PCR)</div>
            <div class="mono ${pcrTone}" style="font-size:20px;font-weight:700;">${d.pcr.toFixed(2)}</div>
            <div class="muted" style="font-size:11.5px;">PE OI ${fmtOI(d.total_pe_oi)} / CE OI ${fmtOI(d.total_ce_oi)}</div>
          </div>
          <div class="panel panel-tight">
            <div class="dim" style="font-size:11px;text-transform:uppercase;">Max Call OI (Resistance)</div>
            <div class="mono bear" style="font-size:20px;font-weight:700;">${fmtNum(d.max_ce_oi_strike, 0)}</div>
            <div class="muted" style="font-size:11.5px;">Heavy call writing zone</div>
          </div>
          <div class="panel panel-tight">
            <div class="dim" style="font-size:11px;text-transform:uppercase;">Max Put OI (Support)</div>
            <div class="mono bull" style="font-size:20px;font-weight:700;">${fmtNum(d.max_pe_oi_strike, 0)}</div>
            <div class="muted" style="font-size:11.5px;">Heavy put writing zone</div>
          </div>
        `;
      } else {
        oiStrip.style.display = "none";
      }
    }

    const headEl = $("#opt-chain-head");
    if (headEl) {
      headEl.innerHTML = isGrowwLive
        ? `<tr>
            <th class="num">CE OI</th>
            <th class="num">CE IV%</th>
            <th class="num">CE Delta</th>
            <th class="num">CE LTP (₹)</th>
            <th style="text-align:center;">Strike</th>
            <th class="num">PE LTP (₹)</th>
            <th class="num">PE Delta</th>
            <th class="num">PE IV%</th>
            <th class="num">PE OI</th>
          </tr>`
        : `<tr>
            <th class="num">CE Vega</th>
            <th class="num">CE Theta/d</th>
            <th class="num">CE Delta</th>
            <th class="num">CE Prem (₹)</th>
            <th style="text-align:center;">Strike</th>
            <th class="num">PE Prem (₹)</th>
            <th class="num">PE Delta</th>
            <th class="num">PE Theta/d</th>
            <th class="num">PE Vega</th>
          </tr>`;
    }

    $("#opt-chain-body").innerHTML = d.chain.map((r) => isGrowwLive
      ? `<tr class="${r.is_atm ? "atm-row" : ""}">
          <td class="num mono muted">${Number(r.ce.oi || 0).toLocaleString("en-IN")}</td>
          <td class="num mono warn">${Number(r.ce.iv || 0).toFixed(1)}%</td>
          <td class="num mono">${r.ce.delta.toFixed(2)}</td>
          <td class="num mono bull" style="font-weight:600;">${fmtNum(r.ce.premium)}</td>
          <td class="strike-col">${r.strike}${r.is_atm ? ' <span class="tag tag-accent" style="font-size:9px;padding:0 4px;">ATM</span>' : ""}</td>
          <td class="num mono bear" style="font-weight:600;">${fmtNum(r.pe.premium)}</td>
          <td class="num mono">${r.pe.delta.toFixed(2)}</td>
          <td class="num mono warn">${Number(r.pe.iv || 0).toFixed(1)}%</td>
          <td class="num mono muted">${Number(r.pe.oi || 0).toLocaleString("en-IN")}</td>
        </tr>`
      : `<tr class="${r.is_atm ? "atm-row" : ""}">
          <td class="num mono muted">${r.ce.vega.toFixed(2)}</td>
          <td class="num mono warn">${r.ce.theta_day.toFixed(2)}</td>
          <td class="num mono">${r.ce.delta.toFixed(2)}</td>
          <td class="num mono bull" style="font-weight:600;">${fmtNum(r.ce.premium)}</td>
          <td class="strike-col">${r.strike}${r.is_atm ? ' <span class="tag tag-accent" style="font-size:9px;padding:0 4px;">ATM</span>' : ""}</td>
          <td class="num mono bear" style="font-weight:600;">${fmtNum(r.pe.premium)}</td>
          <td class="num mono">${r.pe.delta.toFixed(2)}</td>
          <td class="num mono warn">${r.pe.theta_day.toFixed(2)}</td>
          <td class="num mono muted">${r.pe.vega.toFixed(2)}</td>
        </tr>`).join("");
  }

  function renderPayoffSVG(pts, spot) {
    const w = 540, h = 265, padL = 62, padR = 16, padT = 18, padB = 28;
    const minS = pts[0].s, maxS = pts[pts.length - 1].s;
    const pnls = pts.map((p) => p.pnl);
    const minY = Math.min(-500, ...pnls) * 1.12;
    const maxY = Math.max(500, ...pnls) * 1.12;
    const spanX = maxS - minS || 1;
    const spanY = maxY - minY || 1;
    const xOf = (s) => padL + ((s - minS) / spanX) * (w - padL - padR);
    const yOf = (p) => padT + ((maxY - p) / spanY) * (h - padT - padB);
    const y0 = yOf(0);
    const xSpot = xOf(spot);

    const linePts = pts.map((p) => `${xOf(p.s).toFixed(1)},${yOf(p.pnl).toFixed(1)}`).join(" ");
    const areaPts = `${xOf(minS).toFixed(1)},${y0.toFixed(1)} ${linePts} ${xOf(maxS).toFixed(1)},${y0.toFixed(1)}`;

    return `<svg viewBox="0 0 ${w} ${h}" width="100%" height="${h}" role="img" aria-label="Options payoff diagram">
      <line x1="${padL}" x2="${w - padR}" y1="${y0}" y2="${y0}" stroke="rgba(226,232,240,0.3)" stroke-width="1" />
      <line x1="${xSpot}" x2="${xSpot}" y1="${padT}" y2="${h - padB}" stroke="#38bdf8" stroke-width="1.2" stroke-dasharray="4,3" />
      <text x="${xSpot}" y="${padT - 4}" text-anchor="middle" fill="#38bdf8" font-size="10" font-family="JetBrains Mono">Spot ${fmtNum(spot, 0)}</text>
      <polygon points="${areaPts}" fill="rgba(56,189,248,0.08)" />
      <polyline fill="none" stroke="#10b981" stroke-width="2.2" stroke-linejoin="round" points="${linePts}" />
      <text x="${padL - 8}" y="${yOf(maxY * 0.9) + 4}" text-anchor="end" fill="#10b981" font-size="10" font-family="JetBrains Mono">${fmtINR(maxY * 0.9, 0)}</text>
      <text x="${padL - 8}" y="${y0 + 3}" text-anchor="end" fill="#93a1b3" font-size="10" font-family="JetBrains Mono">₹0</text>
      <text x="${padL - 8}" y="${yOf(minY * 0.9) + 4}" text-anchor="end" fill="#f43f5e" font-size="10" font-family="JetBrains Mono">${fmtINR(minY * 0.9, 0)}</text>
      <text x="${padL}" y="${h - 8}" fill="#667589" font-size="10" font-family="JetBrains Mono">${fmtNum(minS, 0)}</text>
      <text x="${(padL + w - padR) / 2}" y="${h - 8}" text-anchor="middle" fill="#667589" font-size="10" font-family="JetBrains Mono">${fmtNum((minS + maxS) / 2, 0)}</text>
      <text x="${w - padR}" y="${h - 8}" text-anchor="end" fill="#667589" font-size="10" font-family="JetBrains Mono">${fmtNum(maxS, 0)}</text>
    </svg>`;
  }

  // Rendering: News
  function renderNews() {
    const d = state.news;
    if (!d) return;
    const sum = d.sentiment_summary;
    const scoreCls = sum.overall_score > 5 ? "bull" : (sum.overall_score < -5 ? "bear" : "warn");

    $("#news-stats").innerHTML = `
      <div class="panel panel-tight">
        <div class="dim" style="font-size:11.5px;text-transform:uppercase;">Overall Sentiment</div>
        <div class="mono ${scoreCls}" style="font-size:22px;font-weight:700;">${sum.overall_score > 0 ? "+" : ""}${sum.overall_score}</div>
        <div class="muted" style="font-size:12px;">${d.count} live headlines</div>
      </div>
      <div class="panel panel-tight">
        <div class="dim" style="font-size:11.5px;text-transform:uppercase;">India Market Tone</div>
        <div class="mono ${chgClass(sum.india_score)}" style="font-size:22px;font-weight:700;">${sum.india_score > 0 ? "+" : ""}${sum.india_score}</div>
        <div class="muted" style="font-size:12px;">ET · Mint · Moneycontrol · GNews</div>
      </div>
      <div class="panel panel-tight">
        <div class="dim" style="font-size:11.5px;text-transform:uppercase;">Global Macro Tone</div>
        <div class="mono ${chgClass(sum.global_score)}" style="font-size:22px;font-weight:700;">${sum.global_score > 0 ? "+" : ""}${sum.global_score}</div>
        <div class="muted" style="font-size:12px;">CNBC · BBC Business</div>
      </div>
      <div class="panel panel-tight">
        <div class="dim" style="font-size:11.5px;text-transform:uppercase;">Headline Mix</div>
        <div class="mono" style="font-size:16px;font-weight:700;margin-top:4px;">
          <span class="bull">${sum.bullish}B</span> · <span class="bear">${sum.bearish}S</span> · <span class="muted">${sum.neutral}N</span>
        </div>
        <div class="muted" style="font-size:12px;">Updated ${esc(d.updated_at)}</div>
      </div>
    `;

    const f = state.newsFilter;
    const filtered = (d.articles || []).filter((a) => {
      if (f.region !== "ALL" && a.region !== f.region) return false;
      if (f.sent !== "ALL" && a.sentiment !== f.sent) return false;
      if (f.search) {
        const q = f.search.toLowerCase();
        const blob = `${a.title} ${a.summary} ${a.source} ${(a.sectors || []).join(" ")} ${(a.tickers || []).join(" ")}`.toLowerCase();
        if (!blob.includes(q)) return false;
      }
      return true;
    });

    if (!filtered.length) {
      $("#news-list").innerHTML = `<div class="panel muted">No headlines match your filters.</div>`;
      return;
    }

    $("#news-list").innerHTML = filtered.map((a) => {
      const sCls = a.sentiment === "Bullish" ? "tag-bull" : (a.sentiment === "Bearish" ? "tag-bear" : "");
      return `<article class="news-card">
        <div class="news-meta">
          <span>${esc(a.source)} · ${esc(a.region)} · ${esc(a.time_ago)}</span>
          <span class="tag ${sCls}">${esc(a.sentiment)}</span>
        </div>
        <a class="news-title" href="${esc(a.link)}" target="_blank" rel="noopener noreferrer">${esc(a.title)}</a>
        ${a.summary ? `<p class="news-summary">${esc(a.summary)}</p>` : ""}
        <div class="news-tags">
          ${(a.sectors || []).map((s) => `<span class="tag">${esc(s)}</span>`).join("")}
          ${(a.tickers || []).map((t) => `<span class="tag tag-accent mono">${esc(t)}</span>`).join("")}
          ${(a.bull_signals || []).slice(0, 1).map((w) => `<span class="dim" style="font-size:11px;align-self:center;">+${esc(w)}</span>`).join("")}
          ${(a.bear_signals || []).slice(0, 1).map((w) => `<span class="dim" style="font-size:11px;align-self:center;">-${esc(w)}</span>`).join("")}
        </div>
      </article>`;
    }).join("");
  }

  // Rendering: Risk Desk & Charges Calculator
  async function computeRiskCalc() {
    const seg = $("#calc-segment").value;
    const dir = $("#calc-direction").value;
    const capital = parseFloat($("#calc-capital").value) || 100000;
    const riskPct = parseFloat($("#calc-risk-pct").value) || 1;
    const entry = parseFloat($("#calc-entry").value) || 0;
    const sl = parseFloat($("#calc-sl").value) || 0;
    const target = parseFloat($("#calc-target").value) || 0;
    const qtyOverride = parseInt($("#calc-qty-override").value, 10);

    const riskRupees = capital * (riskPct / 100);
    const slDist = Math.abs(entry - sl);
    const autoQty = slDist > 0 ? Math.max(1, Math.floor(riskRupees / slDist)) : 0;
    const qty = qtyOverride > 0 ? qtyOverride : autoQty;

    const rewardDist = dir === "LONG" ? target - entry : entry - target;
    const rr = slDist > 0 ? rewardDist / slDist : 0;
    const buyPrice = dir === "LONG" ? entry : target;
    const sellPrice = dir === "LONG" ? target : entry;
    const capitalReq = seg === "equity_intraday" ? (entry * qty) / 5 : entry * qty;

    let chg = null;
    if (qty > 0 && buyPrice > 0 && sellPrice > 0) {
      const brokFlat = state.settings.brokerageFlat || 20;
      try {
        chg = await fetchJSON("/api/charges", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            segment: seg,
            buy_price: buyPrice,
            sell_price: sellPrice,
            quantity: qty,
            brokerage_flat: brokFlat,
          }),
        });
      } catch {
        // Local indicative fallback matching server.py rates
        const buyVal = buyPrice * qty;
        const sellVal = sellPrice * qty;
        const turnover = buyVal + sellVal;
        const grossPnl = sellVal - buyVal;
        let brokerage = 0, stt = 0, txn = 0, stamp = 0;
        if (seg === "equity_intraday") {
          brokerage = Math.min(brokFlat, buyVal * 0.0003) + Math.min(brokFlat, sellVal * 0.0003);
          stt = sellVal * 0.00025;
          txn = turnover * 0.0000297;
          stamp = buyVal * 0.00003;
        } else if (seg === "equity_delivery") {
          stt = turnover * 0.001;
          txn = turnover * 0.0000297;
          stamp = buyVal * 0.00015;
        } else if (seg === "futures") {
          brokerage = Math.min(brokFlat, buyVal * 0.0003) + Math.min(brokFlat, sellVal * 0.0003);
          stt = sellVal * 0.0002;
          txn = turnover * 0.0000173;
          stamp = buyVal * 0.00002;
        } else {
          brokerage = brokFlat * 2;
          stt = sellVal * 0.001;
          txn = turnover * 0.0003503;
          stamp = buyVal * 0.00003;
        }
        const sebi = turnover * 0.000001;
        const gst = 0.18 * (brokerage + txn + sebi);
        const total = brokerage + stt + txn + sebi + stamp + gst;
        chg = {
          gross_pnl: grossPnl,
          brokerage,
          stt,
          stamp_duty: stamp,
          exchange_txn: txn,
          sebi_charges: sebi,
          gst,
          total_charges: total,
          net_pnl: grossPnl - total,
          breakeven_points: qty > 0 ? total / qty : 0,
        };
      }
    }

    const rrTag = rr >= 1.8 ? "tag-bull" : (rr >= 1.2 ? "tag-warn" : "tag-bear");
    $("#calc-results").innerHTML = `
      <div class="grid-3 mb-16" style="gap:10px;">
        <div class="panel panel-tight" style="background:var(--bg-elev);">
          <div class="dim" style="font-size:11px;">Recommended Qty</div>
          <div class="mono" style="font-size:20px;font-weight:700;">${qty.toLocaleString("en-IN")}</div>
          <div class="muted" style="font-size:11.5px;">Risk ${fmtINR(qty * slDist, 0)}</div>
        </div>
        <div class="panel panel-tight" style="background:var(--bg-elev);">
          <div class="dim" style="font-size:11px;">Risk : Reward</div>
          <div class="mono" style="font-size:20px;font-weight:700;">1 : ${rr.toFixed(2)}</div>
          <span class="tag ${rrTag}" style="margin-top:2px;">${rr >= 1.5 ? "Healthy R:R" : "Tight R:R"}</span>
        </div>
        <div class="panel panel-tight" style="background:var(--bg-elev);">
          <div class="dim" style="font-size:11px;">Est. Margin Needed</div>
          <div class="mono" style="font-size:20px;font-weight:700;">${fmtINR(capitalReq, 0)}</div>
          <div class="muted" style="font-size:11.5px;">${seg === "equity_intraday" ? "~5x MIS approx" : "Full / approx"}</div>
        </div>
      </div>
      ${chg ? `
        <div class="kv-row"><span class="kv-key">Gross Target P&amp;L</span><span class="kv-val ${chgClass(chg.gross_pnl)}">${fmtINR(chg.gross_pnl)}</span></div>
        <div class="kv-row"><span class="kv-key">Brokerage</span><span class="kv-val">${fmtINR(chg.brokerage)}</span></div>
        <div class="kv-row"><span class="kv-key">STT + Stamp Duty</span><span class="kv-val">${fmtINR(chg.stt + chg.stamp_duty)}</span></div>
        <div class="kv-row"><span class="kv-key">Exchange Txn + SEBI + GST (18%)</span><span class="kv-val">${fmtINR(chg.exchange_txn + chg.sebi_charges + chg.gst)}</span></div>
        <div class="kv-row"><span class="kv-key">Total Charges / Breakeven</span><span class="kv-val warn">${fmtINR(chg.total_charges)} (${chg.breakeven_points.toFixed(2)} pts)</span></div>
        <div class="kv-row"><span class="kv-key"><strong>Net P&amp;L After Taxes</strong></span><span class="kv-val ${chgClass(chg.net_pnl)}" style="font-size:15px;">${fmtINR(chg.net_pnl)}</span></div>
      ` : `<div class="muted">Enter valid Entry, SL, and Target prices to compute exact Indian taxes.</div>`}
    `;
  }

  function renderChecklist() {
    $("#checklist-body").innerHTML = CHECKLIST_ITEMS.map((item) => {
      const checked = Boolean(state.checklist[item.id]);
      return `<label class="check-item ${checked ? "done" : ""}">
        <input type="checkbox" data-cid="${item.id}" ${checked ? "checked" : ""} />
        <span>${esc(item.text)}</span>
      </label>`;
    }).join("");

    $$("#checklist-body input[type=checkbox]").forEach((cb) => {
      cb.addEventListener("change", () => {
        state.checklist[cb.dataset.cid] = cb.checked;
        saveJSON("arthadesk_checklist", state.checklist);
        renderChecklist();
      });
    });
  }

  function renderJournal() {
    const todayStr = new Date().toLocaleDateString("en-IN");
    const closed = state.journal.filter((t) => t.status !== "OPEN");
    const wins = closed.filter((t) => (t.pnl || 0) > 0).length;
    const netPnl = closed.reduce((a, t) => a + (t.pnl || 0), 0);
    const todayPnl = closed.filter((t) => t.date === todayStr).reduce((a, t) => a + (t.pnl || 0), 0);
    const winRate = closed.length ? (wins / closed.length) * 100 : 0;

    // Daily Loss Circuit Breaker
    const limit = state.settings.dailyLimit || 2500;
    const used = Math.max(0, -todayPnl);
    const pct = Math.min(100, (used / limit) * 100);
    const breached = used >= limit;
    const bBadge = $("#breaker-badge");
    bBadge.className = `tag ${breached ? "tag-bear" : "tag-bull"}`;
    bBadge.textContent = breached ? "LOCKED — Stop Trading" : "Within Limit";

    $("#breaker-body").innerHTML = `
      <div class="kv-row"><span class="kv-key">Today's Realized P&amp;L</span><span class="kv-val ${chgClass(todayPnl)}">${fmtINR(todayPnl, 0)}</span></div>
      <div class="kv-row"><span class="kv-key">Daily Max Loss Limit</span><span class="kv-val">${fmtINR(limit, 0)}</span></div>
      <div class="conv-track" style="width:100%;height:8px;margin-top:10px;">
        <div class="conv-fill" style="width:${pct}%;background:${breached ? "var(--bear)" : (pct > 60 ? "var(--warn)" : "var(--bull)")};"></div>
      </div>
      <div class="muted" style="font-size:12px;margin-top:8px;">
        ${breached ? "Circuit breaker triggered. Close your terminal and review today's setups calmly." : `${fmtINR(limit - used, 0)} loss buffer remaining before mandatory stop.`}
      </div>
    `;

    $("#journal-stats").innerHTML = `
      <div class="panel panel-tight" style="background:var(--bg-elev);">
        <div class="dim" style="font-size:11px;">Total Trades</div>
        <div class="mono" style="font-size:19px;font-weight:700;">${state.journal.length}</div>
      </div>
      <div class="panel panel-tight" style="background:var(--bg-elev);">
        <div class="dim" style="font-size:11px;">Win Rate</div>
        <div class="mono" style="font-size:19px;font-weight:700;">${winRate.toFixed(1)}%</div>
      </div>
      <div class="panel panel-tight" style="background:var(--bg-elev);">
        <div class="dim" style="font-size:11px;">Open Trades</div>
        <div class="mono accent" style="font-size:19px;font-weight:700;">${state.journal.length - closed.length}</div>
      </div>
      <div class="panel panel-tight" style="background:var(--bg-elev);">
        <div class="dim" style="font-size:11px;">Cumulative Paper P&amp;L</div>
        <div class="mono ${chgClass(netPnl)}" style="font-size:19px;font-weight:700;">${fmtINR(netPnl, 0)}</div>
      </div>
    `;

    if (!state.journal.length) {
      $("#journal-body").innerHTML = `<tr><td colspan="9" class="muted" style="text-align:center;padding:24px;">No paper trades logged yet. Click any stock in the Screener or "+ Log Trade" to track setups.</td></tr>`;
      return;
    }

    $("#journal-body").innerHTML = state.journal.map((t, idx) => {
      const sTag = t.status === "OPEN" ? "tag-accent" : ((t.pnl || 0) >= 0 ? "tag-bull" : "tag-bear");
      return `<tr>
        <td class="mono dim">${esc(t.date)}</td>
        <td><strong class="mono">${esc(t.symbol)}</strong>${t.note ? `<div class="dim" style="font-size:11px;">${esc(t.note)}</div>` : ""}</td>
        <td><span class="tag ${t.side === "LONG" ? "tag-bull" : "tag-bear"}">${esc(t.side)}</span></td>
        <td class="num mono">${t.qty}</td>
        <td class="num mono">${fmtNum(t.entry)}</td>
        <td class="num mono bear">${fmtNum(t.sl)}</td>
        <td class="num mono bull">${fmtNum(t.target)}</td>
        <td class="num"><span class="tag ${sTag}">${esc(t.status)}${t.status !== "OPEN" ? ` · ${fmtINR(t.pnl, 0)}` : ""}</span></td>
        <td class="num">
          ${t.status === "OPEN" ? `
            <button class="btn btn-sm btn-bull" data-jact="tgt" data-idx="${idx}" style="padding:3px 7px;font-size:11px;">Target</button>
            <button class="btn btn-sm btn-bear" data-jact="sl" data-idx="${idx}" style="padding:3px 7px;font-size:11px;">SL</button>
          ` : ""}
          <button class="btn btn-sm" data-jact="del" data-idx="${idx}" style="padding:3px 7px;font-size:11px;">✕</button>
        </td>
      </tr>`;
    }).join("");

    $$("#journal-body button[data-jact]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const idx = parseInt(btn.dataset.idx, 10);
        const t = state.journal[idx];
        if (!t) return;
        if (btn.dataset.jact === "del") {
          state.journal.splice(idx, 1);
        } else if (btn.dataset.jact === "tgt") {
          t.status = "TARGET";
          t.pnl = Math.round(((t.side === "LONG" ? t.target - t.entry : t.entry - t.target) * t.qty));
        } else if (btn.dataset.jact === "sl") {
          t.status = "SL HIT";
          t.pnl = Math.round(((t.side === "LONG" ? t.sl - t.entry : t.entry - t.sl) * t.qty));
        }
        saveJSON("arthadesk_journal", state.journal);
        renderJournal();
      });
    });
  }

  function openJournalModal(prefill = {}) {
    $("#jf-symbol").value = prefill.symbol || "";
    $("#jf-side").value = prefill.side || "LONG";
    $("#jf-entry").value = prefill.entry || "";
    $("#jf-sl").value = prefill.sl || "";
    $("#jf-target").value = prefill.target || "";
    $("#jf-note").value = prefill.note || "";
    if (prefill.entry && prefill.sl) {
      const risk = state.settings.capital * (state.settings.riskPct / 100);
      const dist = Math.abs(prefill.entry - prefill.sl);
      $("#jf-qty").value = dist > 0 ? Math.max(1, Math.floor(risk / dist)) : 10;
    }
    $("#journal-modal").classList.add("open");
  }

  function copyBriefSummary() {
    if (!state.brief) return;
    const b = state.brief;
    const lines = [
      `ArthaDesk Morning Brief — ${b.session.ist_time}`,
      `Opening Cue: ${b.cue.opening_bias} (Score ${b.cue.score > 0 ? "+" : ""}${b.cue.score}/100 | Est. ${b.cue.estimated_gap})`,
      `India VIX: ${b.cue.india_vix.toFixed(2)} — ${b.cue.vix_regime}`,
      "",
      b.nifty_plan ? `NIFTY (${fmtNum(b.nifty_plan.price, 1)}): Bull above ${fmtNum(b.nifty_plan.bull_plan.entry, 0)} (T1 ${fmtNum(b.nifty_plan.bull_plan.t1, 0)}, SL ${fmtNum(b.nifty_plan.bull_plan.sl, 0)}) | Bear below ${fmtNum(b.nifty_plan.bear_plan.entry, 0)}` : "",
      b.banknifty_plan ? `BANKNIFTY (${fmtNum(b.banknifty_plan.price, 1)}): Bull above ${fmtNum(b.banknifty_plan.bull_plan.entry, 0)} | Bear below ${fmtNum(b.banknifty_plan.bear_plan.entry, 0)}` : "",
      "",
      "Sector Cues:",
      ...b.cue.sector_impacts.map((s) => `- ${s.sector}: ${s.signal} (${s.driver})`),
      "",
      "Disclaimer: Educational research notes only — NOT SEBI-registered investment advice.",
    ].filter(Boolean).join("\n");

    navigator.clipboard?.writeText(lines)
      .then(() => toast("Morning brief copied to clipboard"))
      .catch(() => toast("Clipboard unavailable in this browser context"));
  }

  // Wire Event Listeners
  function init() {
    applyTheme(state.settings.theme || "dark");
    $("#calc-capital").value = state.settings.capital;
    $("#calc-risk-pct").value = state.settings.riskPct;

    $$(".nav-tab").forEach((btn) => btn.addEventListener("click", () => switchTab(btn.dataset.tab)));
    $$("[data-goto]").forEach((btn) => btn.addEventListener("click", () => switchTab(btn.dataset.goto)));

    $("#btn-theme").addEventListener("click", () => applyTheme(state.settings.theme === "dark" ? "light" : "dark"));
    $("#btn-refresh").addEventListener("click", () => {
      loadBrief(true);
      if (state.tab === "screener") loadScreener();
      if (state.tab === "options") loadOptions(false);
      if (state.tab === "news") loadNews(true);
    });
    $("#btn-copy-brief").addEventListener("click", copyBriefSummary);

    // Drawer
    $("#drawer-close").addEventListener("click", closeDrawer);
    $("#drawer-backdrop").addEventListener("click", closeDrawer);

    // Screener controls
    $("#screener-search").addEventListener("input", (e) => {
      state.screenerFilter.search = e.target.value.trim();
      renderScreener();
    });
    $("#sector-filter").addEventListener("change", (e) => {
      state.screenerFilter.sector = e.target.value;
      renderScreener();
    });
    $$("#bias-filters .chip").forEach((c) => c.addEventListener("click", () => {
      $$("#bias-filters .chip").forEach((x) => x.classList.remove("active"));
      c.classList.add("active");
      state.screenerFilter.bias = c.dataset.bias;
      renderScreener();
    }));
    $$("#screener-table th.sortable").forEach((th) => th.addEventListener("click", () => {
      const s = th.dataset.sort;
      if (state.screenerFilter.sort === s) {
        state.screenerFilter.dir = state.screenerFilter.dir === "desc" ? "asc" : "desc";
      } else {
        state.screenerFilter.sort = s;
        state.screenerFilter.dir = s === "ticker" ? "asc" : "desc";
      }
      renderScreener();
    }));
    $("#custom-stock-form").addEventListener("submit", (e) => {
      e.preventDefault();
      const val = $("#custom-stock-input").value.trim().toUpperCase();
      if (val) openStockDrawer(val);
    });

    // Options controls
    $("#opt-underlying").addEventListener("change", () => loadOptions(false));
    $("#opt-strategy").addEventListener("change", () => renderOptions());
    $("#opt-lots").addEventListener("input", () => renderOptions());
    $("#opt-offset").addEventListener("change", () => renderOptions());
    $("#opt-reload").addEventListener("click", () => loadOptions(true));
    $("#opt-dte").addEventListener("input", (e) => { $("#opt-dte-val").textContent = Number(e.target.value).toFixed(2); });
    $("#opt-dte").addEventListener("change", () => loadOptions(true));
    $("#opt-iv").addEventListener("input", (e) => { $("#opt-iv-val").textContent = Number(e.target.value).toFixed(1); });
    $("#opt-iv").addEventListener("change", () => loadOptions(true));

    // News controls
    $("#btn-refresh-news").addEventListener("click", () => loadNews(true));
    $("#news-search").addEventListener("input", (e) => {
      state.newsFilter.search = e.target.value.trim();
      renderNews();
    });
    $$("#news-region-filters .chip").forEach((c) => c.addEventListener("click", () => {
      $$("#news-region-filters .chip").forEach((x) => x.classList.remove("active"));
      c.classList.add("active");
      state.newsFilter.region = c.dataset.region;
      renderNews();
    }));
    $$("#news-sent-filters .chip").forEach((c) => c.addEventListener("click", () => {
      $$("#news-sent-filters .chip").forEach((x) => x.classList.remove("active"));
      c.classList.add("active");
      state.newsFilter.sent = c.dataset.sent;
      renderNews();
    }));

    // Risk calc
    ["calc-segment", "calc-direction", "calc-capital", "calc-risk-pct", "calc-entry", "calc-sl", "calc-target", "calc-qty-override"]
      .forEach((id) => {
        const el = document.getElementById(id);
        el.addEventListener("input", () => computeRiskCalc());
        el.addEventListener("change", () => computeRiskCalc());
      });
    $("#btn-reset-checklist").addEventListener("click", () => {
      state.checklist = {};
      saveJSON("arthadesk_checklist", state.checklist);
      renderChecklist();
    });

    // Settings modal
    $("#btn-settings").addEventListener("click", async () => {
      $("#set-capital").value = state.settings.capital;
      $("#set-risk").value = state.settings.riskPct;
      $("#set-daily-limit").value = state.settings.dailyLimit;
      $("#set-brokerage").value = state.settings.brokerageFlat;
      $("#settings-modal").classList.add("open");
      const statusEl = $("#groww-status-text");
      if (statusEl) {
        statusEl.textContent = "Checking Groww API connection...";
        try {
          const st = await fetchJSON("/api/groww/status");
          statusEl.className = st.live_data_ok ? "bull" : (st.configured ? "warn" : "muted");
          statusEl.textContent = st.live_data_ok
            ? `Connected (mode: ${st.auth_mode}) · Live NIFTY LTP ₹${fmtNum(st.nifty_ltp)} · Checked ${st.checked_at}`
            : st.note + (st.last_error ? ` (${st.last_error_code}: ${st.last_error})` : "");
        } catch {
          statusEl.className = "muted";
          statusEl.textContent = state.brief?.data_source === "groww"
            ? "Connected — Groww Trade API live data active."
            : "Public fallback active. Add GROWW_ACCESS_TOKEN (or GROWW_API_KEY + GROWW_API_SECRET) in environment / Vercel Settings.";
        }
      }
    });
    $("#settings-close").addEventListener("click", () => $("#settings-modal").classList.remove("open"));
    $("#settings-save").addEventListener("click", () => {
      state.settings.capital = Math.max(1000, parseFloat($("#set-capital").value) || 100000);
      state.settings.riskPct = Math.max(0.1, Math.min(10, parseFloat($("#set-risk").value) || 1));
      state.settings.dailyLimit = Math.max(100, parseFloat($("#set-daily-limit").value) || 2500);
      state.settings.brokerageFlat = Math.max(0, parseFloat($("#set-brokerage").value) || 20);
      saveJSON("arthadesk_settings", state.settings);
      $("#calc-capital").value = state.settings.capital;
      $("#calc-risk-pct").value = state.settings.riskPct;
      $("#settings-modal").classList.remove("open");
      toast("Desk preferences saved");
      computeRiskCalc();
      renderJournal();
    });

    // Journal modal
    $("#btn-add-journal").addEventListener("click", () => openJournalModal());
    $("#journal-modal-close").addEventListener("click", () => $("#journal-modal").classList.remove("open"));
    $("#btn-clear-journal").addEventListener("click", () => {
      if (!state.journal.length) return;
      state.journal = [];
      saveJSON("arthadesk_journal", state.journal);
      renderJournal();
      toast("Paper journal cleared");
    });
    $("#journal-form").addEventListener("submit", (e) => {
      e.preventDefault();
      state.journal.unshift({
        date: new Date().toLocaleDateString("en-IN"),
        symbol: $("#jf-symbol").value.trim().toUpperCase(),
        side: $("#jf-side").value,
        qty: parseInt($("#jf-qty").value, 10) || 1,
        entry: parseFloat($("#jf-entry").value) || 0,
        sl: parseFloat($("#jf-sl").value) || 0,
        target: parseFloat($("#jf-target").value) || 0,
        note: $("#jf-note").value.trim(),
        status: "OPEN",
        pnl: 0,
      });
      saveJSON("arthadesk_journal", state.journal);
      $("#journal-modal").classList.remove("open");
      switchTab("risk");
      toast("Setup logged to Paper Journal");
    });

    // Escape closes modals/drawers
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        closeDrawer();
        $("#settings-modal").classList.remove("open");
        $("#journal-modal").classList.remove("open");
      }
    });

    // Simple home search bar (supports company names like "Tata Motors")
    const simpleSearchForm = $("#simple-search-form");
    if (simpleSearchForm) {
      simpleSearchForm.addEventListener("submit", (e) => {
        e.preventDefault();
        const val = $("#simple-search-input").value.trim();
        if (val) openStockDrawer(val);
      });
    }

    // Live 2.5s SSE price stream + 30s full brief refresh
    let livePollEnabled = true;
    let sseSource = null;
    const liveBtn = $("#btn-live-poll");
    const streamBadge = $("#simple-stream-badge");

    const syncLiveBtn = () => {
      if (liveBtn) {
        liveBtn.textContent = livePollEnabled ? "Live: ON" : "Live: OFF";
        liveBtn.style.color = livePollEnabled ? "var(--bull)" : "var(--text-muted)";
      }
      if (streamBadge) {
        streamBadge.className = `live-pill ${livePollEnabled ? "" : "paused"}`;
        streamBadge.innerHTML = livePollEnabled
          ? `<span class="live-dot"></span> Live Stream (1.5s)`
          : `<span class="live-dot"></span> Stream Paused`;
      }
    };

    // Exact-second live IST clock in header (zero lag)
    $("#session-time").textContent = formatISTNow();
    setInterval(() => {
      $("#session-time").textContent = formatISTNow();
    }, 1000);

    const getWatchedSymbols = () => {
      const syms = new Set(["^NSEI", "^NSEBANK", "^INDIAVIX", "RELIANCE.NS", "TMPV.NS", "HDFCBANK.NS", "INFY.NS", "TCS.NS", "SBIN.NS"]);
      $$("[data-live-price]").forEach((el) => syms.add(el.dataset.livePrice));
      return Array.from(syms).slice(0, 16).join(",");
    };

    const stopLiveStream = () => {
      if (sseSource) {
        sseSource.close();
        sseSource = null;
      }
    };

    const startLiveStream = () => {
      stopLiveStream();
      if (!livePollEnabled || typeof EventSource === "undefined") return;
      const url = `/api/stream/ticks?symbols=${encodeURIComponent(getWatchedSymbols())}`;
      sseSource = new EventSource(url);
      sseSource.onmessage = (evt) => {
        try {
          applyLiveTicks(JSON.parse(evt.data));
        } catch {}
      };
      sseSource.onerror = () => {
        stopLiveStream();
        if (livePollEnabled) {
          setTimeout(() => startLiveStream(), 5000);
        }
      };
    };

    window.__arthaEnsureStream = () => {
      if (livePollEnabled && !sseSource) startLiveStream();
    };

    syncLiveBtn();
    if (liveBtn) {
      liveBtn.addEventListener("click", () => {
        livePollEnabled = !livePollEnabled;
        syncLiveBtn();
        if (livePollEnabled) {
          startLiveStream();
          toast("Live 2.5s stream enabled");
        } else {
          stopLiveStream();
          toast("Live stream paused");
        }
      });
    }

    // Initial load + 30s full news/signal refresh while live SSE streams prices every 2.5s
    loadBrief(false);
    setInterval(() => {
      if (livePollEnabled && !document.hidden) loadBrief(false);
    }, 30000);
  }

  init();
})();
