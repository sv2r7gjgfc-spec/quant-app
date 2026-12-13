(function (global) {
  "use strict";

  const SECTOR_META = [
    { key: "us_equity", name: "🇺🇸 美股成长双核", target_pct: 38.0, keys: ["us_sp500", "us_ndx100"] },
    { key: "a_dividend", name: "🇨🇳 A股红利现金牛", target_pct: 30.0, keys: ["a_jinxin", "a_cjdl"] },
    { key: "a_fixed", name: "🛡️ A股固收防弹衣", target_pct: 32.0, keys: ["a_yifangda_bond", "a_penghua"] },
  ];

  function getBeijingNow() {
    const d = new Date(Date.now() + 8 * 3600 * 1000);
    const pad = (n) => String(n).padStart(2, "0");
    const year = d.getUTCFullYear();
    const month = pad(d.getUTCMonth() + 1);
    const day = pad(d.getUTCDate());
    const hh = pad(d.getUTCHours());
    const mm = pad(d.getUTCMinutes());
    const ss = pad(d.getUTCSeconds());
    const weekday = d.getUTCDay(); // 0=Sun, 6=Sat
    return {
      year,
      dateStr: `${year}-${month}-${day}`,
      timeStr: `${hh}:${mm}:${ss}`,
      fullStr: `${year}-${month}-${day} ${hh}:${mm}:${ss}`,
      hh: d.getUTCHours(),
      mm: d.getUTCMinutes(),
      ss: d.getUTCSeconds(),
      weekday,
      isWeekend: weekday === 0 || weekday === 6,
    };
  }

  function b64ToBytes(b64) {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  async function decryptVault(encJson, pin) {
    if (!global.crypto || !global.crypto.subtle) {
      throw new Error("当前浏览器不支持 Web Crypto AES 解密（请使用 HTTPS 或现代 Safari/Chrome）");
    }
    const enc = new TextEncoder();
    const salt = b64ToBytes(encJson.salt_b64);
    const iv = b64ToBytes(encJson.iv_b64);
    const ct = b64ToBytes(encJson.ct_b64);
    const baseKey = await global.crypto.subtle.importKey("raw", enc.encode(pin), "PBKDF2", false, ["deriveKey"]);
    const aesKey = await global.crypto.subtle.deriveKey(
      { name: "PBKDF2", salt, iterations: encJson.iterations || 100000, hash: "SHA-256" },
      baseKey,
      { name: "AES-GCM", length: 256 },
      false,
      ["decrypt"]
    );
    const plainBuf = await global.crypto.subtle.decrypt({ name: "AES-GCM", iv }, aesKey, ct);
    const plainText = new TextDecoder("utf-8").decode(plainBuf);
    return JSON.parse(plainText);
  }

  function _parseGtimgEntry(sym, valStr) {
    if (!valStr) return null;
    const parts = String(valStr).split("~");
    if (parts.length < 5) return null;
    if (sym === "whUSDCNY") {
      const price = parseFloat(parts[3]);
      const prev = parts[7] ? parseFloat(parts[7]) : price;
      const pct = prev ? ((price - prev) / prev) * 100.0 : 0.0;
      if (isNaN(price)) return null;
      return { name: "美元兑人民币(USDCNY)", price, pct: Number(pct.toFixed(3)), time: parts[5] || "" };
    }
    const name = parts[1] || sym;
    const price = parts[3] ? parseFloat(parts[3]) : 0.0;
    const prevClose = parts[4] ? parseFloat(parts[4]) : price;
    let pct = null;
    if (parts.length > 32 && parts[32] !== "" && !isNaN(parseFloat(parts[32]))) {
      pct = parseFloat(parts[32]);
    }
    if (pct === null) {
      pct = prevClose ? ((price - prevClose) / prevClose) * 100.0 : 0.0;
    }
    return {
      name,
      price: isNaN(price) ? 0.0 : price,
      prev_close: isNaN(prevClose) ? 0.0 : prevClose,
      pct: Number((isNaN(pct) ? 0.0 : pct).toFixed(3)),
      time: parts.length > 30 ? parts[30] : "",
    };
  }

  function _parseGtimgText(rawText) {
    const out = {};
    const lines = String(rawText || "").split(";");
    for (const rawLine of lines) {
      const line = rawLine.trim();
      const idx = line.indexOf("=");
      if (idx < 0) continue;
      const sym = line.slice(0, idx).replace("v_", "").trim();
      const valStr = line.slice(idx + 1).trim().replace(/^"|"$/g, "");
      const parsed = _parseGtimgEntry(sym, valStr);
      if (parsed) out[sym] = parsed;
    }
    return out;
  }

  function _fetchGtimgViaScript(batch) {
    return new Promise((resolve) => {
      const s = document.createElement("script");
      s.charset = "gbk";
      s.async = true;
      s.src = `https://qt.gtimg.cn/q=${batch.join(",")}`;
      const timer = setTimeout(() => {
        s.remove();
        resolve({});
      }, 6500);
      s.onload = () => {
        clearTimeout(timer);
        const out = {};
        for (const sym of batch) {
          const varName = "v_" + sym;
          if (typeof global[varName] === "string") {
            const parsed = _parseGtimgEntry(sym, global[varName]);
            if (parsed) out[sym] = parsed;
          }
        }
        s.remove();
        resolve(out);
      };
      s.onerror = () => {
        clearTimeout(timer);
        s.remove();
        resolve({});
      };
      document.head.appendChild(s);
    });
  }

  async function fetchTencentQuotes(symbols) {
    const uniq = Array.from(new Set((symbols || []).filter(Boolean)));
    const allQuotes = {};
    const batches = [];
    for (let i = 0; i < uniq.length; i += 40) {
      batches.push(uniq.slice(i, i + 40));
    }
    await Promise.all(
      batches.map(async (batch) => {
        const url = `https://qt.gtimg.cn/q=${batch.join(",")}`;
        try {
          const ctrl = new AbortController();
          const t = setTimeout(() => ctrl.abort(), 6500);
          const resp = await fetch(url, { cache: "no-store", signal: ctrl.signal });
          clearTimeout(t);
          if (!resp.ok) throw new Error("HTTP " + resp.status);
          const buf = await resp.arrayBuffer();
          let text = "";
          try {
            text = new TextDecoder("gbk").decode(buf);
          } catch (_) {
            text = new TextDecoder("utf-8").decode(buf);
          }
          Object.assign(allQuotes, _parseGtimgText(text));
        } catch (_) {
          const fallback = await _fetchGtimgViaScript(batch);
          Object.assign(allQuotes, fallback);
        }
      })
    );
    return allQuotes;
  }

  function _jsonp(url, cbParamName, timeoutMs = 6000) {
    return new Promise((resolve) => {
      const cbName = "qpCb" + Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
      const sep = url.includes("?") ? "&" : "?";
      const fullUrl = `${url}${sep}${cbParamName}=${cbName}`;
      const s = document.createElement("script");
      s.async = true;
      let done = false;
      const cleanup = () => {
        if (s.parentNode) s.parentNode.removeChild(s);
        try {
          delete global[cbName];
        } catch (_) {
          global[cbName] = undefined;
        }
      };
      const timer = setTimeout(() => {
        if (done) return;
        done = true;
        cleanup();
        resolve(null);
      }, timeoutMs);
      global[cbName] = (payload) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        cleanup();
        resolve(payload);
      };
      s.onerror = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        cleanup();
        resolve(null);
      };
      s.src = fullUrl;
      document.head.appendChild(s);
    });
  }

  async function fetchEastmoneyMacro() {
    const url =
      "https://push2.eastmoney.com/api/qt/ulist.np/get?fltt=2&fields=f12,f14,f2,f3&secids=103.NQ00Y,103.ES00Y,101.GC00Y,102.CL00Y,133.USDCNH";
    const data = await _jsonp(url, "cb", 6000);
    const out = {};
    const rows = data?.data?.diff || [];
    const keyMap = {
      NQ00Y: { sym: "hf_NQ", name: "纳指100期指(24h)" },
      ES00Y: { sym: "hf_ES", name: "标普500期指(24h)" },
      GC00Y: { sym: "hf_GC", name: "纽约黄金期货" },
      CL00Y: { sym: "hf_CL", name: "纽约原油期货" },
      USDCNH: { sym: "fx_susdcnh", name: "离岸人民币(CNH)" },
    };
    for (const r of rows) {
      const m = keyMap[r.f12];
      if (!m) continue;
      const px = Number(r.f2);
      const pct = Number(r.f3);
      out[m.sym] = {
        name: m.name,
        price: !isNaN(px) && px > 0 ? px : 0,
        pct: !isNaN(pct) ? Number(pct.toFixed(2)) : 0,
      };
    }
    return out;
  }

  function _classifyNewsCategory(text, tagsStr) {
    const joined = `${tagsStr} ${text}`;
    if (/美股|纳斯达克|纳指|标普|道指|美联储|英伟达|苹果|微软|亚马逊|谷歌|特斯拉|Meta/.test(joined)) return "美股";
    if (/A股|沪指|深成指|创业板|科创板|北向资金|证监会|沪深300|上证|港股|高股息/.test(joined)) return "A股";
    if (/央行|CPI|PPI|GDP|利率|降息|降准|国债|汇率|人民币|非农|通胀|关税/.test(joined)) return "宏观";
    return "快讯";
  }

  function _parseSinaItem(it, fallbackIdx) {
    const ctime = String(it.create_time || "");
    const txt = String(it.rich_text || "").replace(/<[^>]+>/g, "").trim();
    if (!txt) return null;
    const rawTags = Array.isArray(it.tag) ? it.tag : [];
    const tags = rawTags
      .map((tg) => (typeof tg === "object" && tg?.name ? String(tg.name).trim() : typeof tg === "string" ? tg.trim() : ""))
      .filter(Boolean)
      .slice(0, 4);

    const images = [];
    const mm = it.multimedia;
    const mmList = Array.isArray(mm) ? mm : mm && typeof mm === "object" ? [mm] : [];
    for (const mObj of mmList) {
      if (!mObj || typeof mObj !== "object") continue;
      for (const kName of ["img_url", "url", "thumb_url", "src"]) {
        let u = String(mObj[kName] || "").trim();
        if (u.startsWith("//")) u = "https:" + u;
        else if (u.startsWith("http://")) u = "https://" + u.slice(7);
        if (u.startsWith("https://") && !images.includes(u)) {
          images.push(u);
          break;
        }
      }
    }

    const stocks = [];
    if (it.ext) {
      try {
        const extObj = typeof it.ext === "string" ? JSON.parse(it.ext) : it.ext;
        for (const st of extObj?.stocks || []) {
          const lbl = String(st?.key || st?.name || st?.symbol || "").trim();
          if (lbl && !stocks.includes(lbl)) stocks.push(lbl);
        }
      } catch (_) {}
    }

    let docurl = String(it.docurl || "").trim();
    if (docurl.startsWith("http://")) docurl = "https://" + docurl.slice(7);
    if (!docurl) docurl = "https://finance.sina.com.cn/7x24/";

    const FOCUS_REGEX = /重磅|突发|央行|美联储|降息|加息|降准|证监会|国务院|财政部|国家发改委|非农|CPI|PPI|GDP|英伟达|苹果|微软|特斯拉|标普|纳斯达克|沪深300|上证指数|创历史新高|暴涨|暴跌|涨停|跌停|关税|黄金|国债|长江电力|A股|港股|分红|回购/;
    const isOfficialFocus = it.is_focus === 1 || it.is_focus === "1" || it.is_focus === true || it.top_value === 1 || it.top_value === "1";
    const focusHay = `${tags.join(" ")} ${stocks.join(" ")} ${txt}`;
    const isFocus = isOfficialFocus || FOCUS_REGEX.test(focusHay);
    return {
      id: String(it.id || fallbackIdx + 1),
      time: ctime.length >= 16 ? ctime.slice(11, 16) : ctime,
      date: ctime.slice(0, 10),
      datetime: ctime,
      text: txt.length > 85 ? txt.slice(0, 85) + "..." : txt,
      full_text: txt,
      docurl,
      category: _classifyNewsCategory(txt, tags.join(" ")),
      tags,
      is_focus: isFocus,
      is_official_focus: isOfficialFocus,
      images: images.slice(0, 4),
      stocks: stocks.slice(0, 6),
    };
  }

  async function fetchSinaNews(limit = 100) {
    const pageSize = Math.min(100, Math.max(50, limit));
    const url = `https://zhibo.sina.com.cn/api/zhibo/feed?page=1&page_size=${pageSize}&zhibo_id=152`;
    const data = await _jsonp(url, "callback", 6000);
    const feed = data?.result?.data?.feed?.list || [];
    const newsList = [];
    for (let i = 0; i < feed.length; i++) {
      const parsed = _parseSinaItem(feed[i], i);
      if (parsed) newsList.push(parsed);
      if (newsList.length >= limit) break;
    }
    if (newsList.length) return newsList;

    // 兜底备用：东方财富 7x24 财经快讯 JSONP
    const emUrl = `https://np-listapi.eastmoney.com/comm/web/getFastNewsList?client=web&biz=web_724&fastColumn=102&sortEnd=&pageSize=${Math.min(100, limit)}&req_trace=1`;
    const emData = await _jsonp(emUrl, "callback", 6000);
    const emList = emData?.data?.fastNewsList || [];
    for (const it of emList) {
      const ctime = String(it.showTime || "");
      const title = String(it.title || "").trim();
      const summary = String(it.summary || "").trim();
      const fullTxt = title && summary && !summary.startsWith(title) ? `${title}：${summary}` : (summary || title);
      if (!fullTxt) continue;
      newsList.push({
        id: String(it.code || newsList.length + 1),
        time: ctime.length >= 16 ? ctime.slice(11, 16) : ctime,
        date: ctime.slice(0, 10),
        datetime: ctime,
        text: fullTxt.length > 85 ? fullTxt.slice(0, 85) + "..." : fullTxt,
        full_text: fullTxt,
        docurl: `https://finance.eastmoney.com/a/${it.code || ""}.html`,
        category: _classifyNewsCategory(fullTxt, ""),
        tags: [],
        is_focus: /重磅|突发|央行|美联储|降息|加息|降准|证监会|国务院|财政部|国家发改委|非农|CPI|PPI|GDP|英伟达|苹果|微软|特斯拉|标普|纳斯达克|沪深300|上证指数|创历史新高|暴涨|暴跌|涨停|跌停|关税|黄金|国债|长江电力|A股|港股|分红|回购/.test(fullTxt),
        is_official_focus: false,
        images: [],
        stocks: [],
      });
    }
    return newsList;
  }

  async function fetchAllTodayNews(onProgress) {
    const todayPrefix = getBeijingNow().dateStr;
    const seen = new Set();
    const items = [];
    const maxPages = 15;
    for (let page = 1; page <= maxPages; page++) {
      const url = `https://zhibo.sina.com.cn/api/zhibo/feed?page=${page}&page_size=100&zhibo_id=152`;
      const data = await _jsonp(url, "callback", 7000);
      const feed = data?.result?.data?.feed?.list || [];
      if (!feed.length) break;
      let reachedYesterday = false;
      for (let i = 0; i < feed.length; i++) {
        const it = feed[i];
        const ctime = String(it.create_time || "");
        if (!ctime.startsWith(todayPrefix)) {
          if (ctime.slice(0, 10) < todayPrefix) reachedYesterday = true;
          continue;
        }
        const parsed = _parseSinaItem(it, items.length + i);
        if (parsed && !seen.has(parsed.id)) {
          seen.add(parsed.id);
          items.push(parsed);
        }
      }
      if (typeof onProgress === "function") onProgress(items.length, page);
      if (reachedYesterday) break;
    }
    return items;
  }

  function normalizeCustomSymbol(rawCode) {
    const code = String(rawCode || "").trim();
    if (!code) return "";
    const low = code.toLowerCase();
    if (/^(sh|sz|bj)\d{6}$/.test(low)) return low;
    if (/^\d{6}$/.test(code)) {
      return code.startsWith("5") || code.startsWith("6") || code.startsWith("9")
        ? `sh${code}`
        : code.startsWith("4") || code.startsWith("8")
        ? `bj${code}`
        : `sz${code}`;
    }
    if (low.startsWith("us")) {
      const body = code.slice(2).replace(/^\./, "").toUpperCase();
      return code.startsWith("us.") ? `us.${body}` : `us${body}`;
    }
    const cleanUs = code.replace(/[^A-Za-z0-9.\-]/g, "").toUpperCase();
    return cleanUs ? `us${cleanUs}` : "";
  }

  async function fetchSingleQuotePreview(rawCode) {
    const sym = normalizeCustomSymbol(rawCode);
    if (!sym) return null;
    const quotes = await fetchTencentQuotes([sym]);
    const q = quotes[sym];
    if (!q || Number(q.price || 0) <= 0) return null;
    return {
      symbol: sym,
      code: rawCode.trim().toUpperCase(),
      name: q.name || sym,
      price: Number(Number(q.price || 0).toFixed(3)),
      pct: Number(Number(q.pct || 0).toFixed(2)),
      market: sym.startsWith("us") ? "US" : "A",
    };
  }

  function computeLiveSnapshot(model, quotes, macro, newsList) {
    const bj = getBeijingNow();
    const hs300 = quotes["sh000300"] || { price: 0, pct: 0, time: "" };
    const bondEtf = quotes["sh511010"] || { price: 0, pct: 0 };
    const hs300Pct = Number(hs300.pct || 0);
    const bondEtfPct = Number(bondEtf.pct || 0);

    const fundsMeta = model.funds_meta || {};
    function estFund(fkey) {
      const fm = fundsMeta[fkey] || {};
      const eqR = Number(fm.eq_ratio || 0);
      const bdR = Number(fm.bond_ratio || 0);
      const top10 = fm.top10 || [];
      let top10W = 0;
      let top10Contrib = 0;
      const validPcts = [];
      for (const h of top10) {
        const q = quotes[h.symbol];
        const w = Number(h.weight || 0);
        const p = q ? Number(q.pct || 0) : 0;
        if (q) {
          top10W += w;
          top10Contrib += w * p;
          validPcts.push(p);
        }
      }
      const remEq = Math.max(0, eqR - top10W);
      const avgTop = validPcts.length ? validPcts.reduce((a, b) => a + b, 0) / validPcts.length : hs300Pct;
      const remEqProxy = 0.5 * avgTop + 0.5 * hs300Pct;
      const estPct = top10Contrib + remEq * remEqProxy + bdR * bondEtfPct;
      return { est_pct: Number(estPct.toFixed(2)) };
    }

    const shTs = String(hs300.time || "");
    const shDateStr = shTs.length >= 8 ? `${shTs.slice(0, 4)}-${shTs.slice(4, 6)}-${shTs.slice(6, 8)}` : "";
    const aMarketOpenToday = !bj.isWeekend && shDateStr === bj.dateStr;

    let calendarStatus = "";
    if (bj.isWeekend) {
      calendarStatus = "今日周末休市 · 不做隔日预判，待交易日 14:50 现场决策";
    } else if (shDateStr !== bj.dateStr) {
      calendarStatus = `今日非A股开盘时段（最新交易日 ${shDateStr || model.history_end || "--"}）`;
    } else {
      calendarStatus = `中国交易日实时运行中（${bj.dateStr}）`;
    }

    const nqFut = macro["hf_NQ"] || { price: 0, pct: quotes["sh513100"]?.pct || 0 };
    const esFut = macro["hf_ES"] || { price: 0, pct: quotes["sh513500"]?.pct || 0 };
    const usdcny = quotes["whUSDCNY"] || { price: macro["fx_susdcnh"]?.price || 7.0, pct: macro["fx_susdcnh"]?.pct || 0 };
    const cjdlQ = quotes["sh600900"] || {};

    return {
      fetched_at: bj.fullStr,
      a_quote_date: shDateStr,
      is_weekend: bj.isWeekend,
      a_market_open_today: aMarketOpenToday,
      calendar_status: calendarStatus,
      usdcny,
      us_futures: { hf_NQ: nqFut, hf_ES: esFut },
      today_news: newsList || [],
      benchmarks: {
        sh000300: hs300,
        sh511010: bondEtf,
        usINX: quotes["us.INX"] || quotes["usINX"] || { price: 0, pct: 0 },
        usNDX: quotes["us.IXIC"] || quotes["usNDX"] || { price: 0, pct: 0 },
        hf_NQ: nqFut,
        hf_ES: esFut,
        sh513100: quotes["sh513100"] || { price: 0, pct: 0 },
        sh513500: quotes["sh513500"] || { price: 0, pct: 0 },
      },
      assets_live: {
        a_jinxin: estFund("a_jinxin"),
        a_penghua: estFund("a_penghua"),
        a_yifangda_bond: estFund("a_yifangda_bond"),
        a_cjdl: {
          price: Number(cjdlQ.price || model.assets_meta?.a_cjdl?.last_price || 0),
          prev_close: Number(cjdlQ.prev_close || 0),
          est_pct: Number(cjdlQ.pct || 0),
        },
        us_sp500: { est_pct: Number(Number(esFut.pct || 0).toFixed(2)), futures_pct: Number(esFut.pct || 0) },
        us_ndx100: { est_pct: Number(Number(nqFut.pct || 0).toFixed(2)), futures_pct: Number(nqFut.pct || 0) },
      },
    };
  }

  function _lampFromPct(pct) {
    if (pct < 20) return { color: "blue", label: "蓝灯 · 极度低估黄金区", emoji: "🔵" };
    if (pct < 40) return { color: "cyan", label: "黄蓝灯 · 偏低估收集区", emoji: "🩵" };
    if (pct < 70) return { color: "green", label: "绿灯 · 估值合理区间", emoji: "🟢" };
    if (pct < 88) return { color: "orange", label: "黄红灯 · 偏热不追高", emoji: "🟠" };
    return { color: "red", label: "红灯 · 大周期泡沫警戒", emoji: "🔴" };
  }

  function _roundStep10(v) {
    return Math.round(v / 10.0) * 10.0;
  }

  function computeDailyPlan(vault, model, snap) {
    const order = model.asset_order || Object.keys(model.assets_meta);
    const metaAssets = model.assets_meta || {};
    const vAssets = vault.assets || {};
    const liveAssets = snap.assets_live || {};
    const usdcnyPrice = Number(snap.usdcny?.price || 7.0);

    let totalValue = 0;
    for (const k of order) {
      const va = vAssets[k] || {};
      totalValue += Number(va.long_amount || 0) + Number(va.short_amount || 0);
    }
    const safeTotal = Math.max(totalValue, 1.0);

    const assetMetrics = {};
    for (const k of order) {
      const ma = metaAssets[k] || {};
      const va = vAssets[k] || {};
      const liveInfo = liveAssets[k] || {};

      const longAmt = Number(va.long_amount || 0);
      const shortAmt = Number(va.short_amount || 0);
      const curVal = longAmt + shortAmt;
      const curW = curVal / safeTotal;
      const optW = Number(ma.target_total || 0);
      const longOptW = Number(ma.target_long || 0);
      const shortOptW = Number(ma.target_short || 0);
      const longGapPct = Number(((longOptW - longAmt / safeTotal) * 100.0).toFixed(2));
      const shortGapPct = Number(((shortOptW - shortAmt / safeTotal) * 100.0).toFixed(2));

      let dayPct = Number(liveInfo.est_pct || 0);
      if (k === "us_sp500") dayPct = Number(snap.us_futures?.hf_ES?.pct ?? dayPct);
      if (k === "us_ndx100") dayPct = Number(snap.us_futures?.hf_NQ?.pct ?? dayPct);

      const valPct = Number(ma.val_pct ?? 50);
      const valMax15 = Number(ma.val_pct_max15 ?? valPct);
      const rsi14 = Number(ma.rsi14 ?? 50);
      const rsiMax15 = Number(ma.rsi_max15 ?? rsi14);
      const dd20 = Number(ma.dd20 ?? 0);
      const dd60 = Number(ma.dd60 ?? 0);
      const dd250 = Number(ma.dd250 ?? 0);
      const vol14Pct = Number(ma.vol14_pct ?? 1.0);
      const belowMa20 = Boolean(ma.below_ma20);
      const lamp = _lampFromPct(valPct);

      const isEquity = k !== "a_penghua" && k !== "a_yifangda_bond";
      const isBigBubble = valMax15 >= 90 || rsiMax15 >= 78;
      const dropThresh = Math.max(3.0, 2.0 * vol14Pct);
      const isTrendBroken = belowMa20 && dd20 <= -dropThresh;

      let action = "HOLD";
      let sellShortAmt = 0;
      let sellRatioPct = 0;
      const signalReasons = [];

      if (isEquity && k !== "a_cjdl" && shortAmt >= 300 && isBigBubble && isTrendBroken) {
        action = "SELL";
        sellRatioPct = valMax15 >= 95 ? 50.0 : 35.0;
        sellShortAmt = _roundStep10(shortAmt * (sellRatioPct / 100.0));
        signalReasons.push(
          `近15日冲入 ${valMax15}% 大周期泡沫区后跌破20日均线（20日回撤 ${dd20}%），仅卖出免赎回费波段仓 ${sellRatioPct.toFixed(0)}%，A类底仓锁死不动。`
        );
      } else if (isEquity && (valPct >= 76 || rsi14 >= 72)) {
        action = "HOLD_WAIT";
        signalReasons.push(`阶段估值偏高（${valPct}% 分位 / RSI ${rsi14}），不追高定投、持有待涨防卖飞。`);
      }

      let cjdlExtra = null;
      if (k === "a_cjdl") {
        const livePx = Number(liveAssets.a_cjdl?.price || ma.last_price || 0);
        const divPs = Number(ma.dividend_per_share || 1.0);
        const buyTrig = Number(ma.buy_trigger_price || 28.99);
        const deepTrig = Number(ma.deep_buy_trigger_price || 26.67);
        const sellTrig = Number(ma.sell_trigger_price || 35.09);
        const divYield = livePx > 0 ? Number(((divPs / livePx) * 100.0).toFixed(2)) : 0;
        const gapToBuyPct = buyTrig > 0 ? Number(((livePx / buyTrig - 1.0) * 100.0).toFixed(2)) : 0;
        let suggestedLots = 0;
        let hitZone = false;
        if (livePx > 0 && livePx <= deepTrig) {
          suggestedLots = 2;
          hitZone = true;
        } else if (livePx > 0 && livePx <= buyTrig) {
          suggestedLots = 1;
          hitZone = true;
        }
        cjdlExtra = {
          live_price: livePx,
          buy_trigger_price: buyTrig,
          deep_buy_trigger_price: deepTrig,
          sell_trigger_price: sellTrig,
          gap_to_buy_pct: gapToBuyPct,
          suggested_lots: suggestedLots,
          suggested_shares: suggestedLots * 100,
          suggested_buy_cost: Number((livePx * suggestedLots * 100).toFixed(2)),
          lot_cost_100: Number((livePx * 100).toFixed(2)),
          div_yield_pct: divYield,
          hit_zone: hitZone,
        };
      }

      assetMetrics[k] = {
        key: k,
        name: ma.name,
        market: ma.market,
        category: ma.category,
        long_code: ma.long_code,
        short_code: ma.short_code,
        cur_amount: Number(curVal.toFixed(2)),
        long_amount: Number(longAmt.toFixed(2)),
        short_amount: Number(shortAmt.toFixed(2)),
        cur_weight_pct: Number((curW * 100.0).toFixed(2)),
        opt_weight_pct: Number((optW * 100.0).toFixed(1)),
        long_opt_pct: Number((longOptW * 100.0).toFixed(1)),
        short_opt_pct: Number((shortOptW * 100.0).toFixed(1)),
        long_gap_pct: longGapPct,
        short_gap_pct: shortGapPct,
        day_pct: Number(dayPct.toFixed(2)),
        val_pct: valPct,
        rsi14,
        dd20,
        dd60,
        dd250,
        lamp_color: lamp.color,
        lamp_label: lamp.label,
        lamp_emoji: lamp.emoji,
        action,
        sell_short_amount: sellShortAmt,
        sell_amount: sellShortAmt,
        sell_ratio_pct: sellRatioPct,
        signal_reasons: signalReasons,
        cjdl_extra: cjdlExtra,
      };
    }

    const isOpen = Boolean(snap.a_market_open_today);
    const bm = snap.benchmarks || {};
    const hs300Pct = Number(bm.sh000300?.pct || 0);
    const esFutPct = Number(snap.us_futures?.hf_ES?.pct || 0);
    const nqFutPct = Number(snap.us_futures?.hf_NQ?.pct || 0);

    if (!isOpen) {
      const closedDecisions = order.map((k) => ({
        ...assetMetrics[k],
        action: "MARKET_CLOSED",
        buy_long_amount: 0,
        buy_short_amount: 0,
        buy_amount: 0,
        sell_short_amount: 0,
        sell_amount: 0,
        sell_ratio_pct: 0,
        long_action_text: "休市 ¥0",
        short_action_text: "休市 ¥0",
        fee_tip: "非中国交易日，待开盘日 14:50 依据当天实时状况现场决策。",
        signal_reasons: ["今日休市，不做任何隔日预判或买卖指令。"],
      }));
      const ce = assetMetrics["a_cjdl"].cjdl_extra;
      const closedSummary = [
        `⏸️ ${snap.calendar_status}。今日买入 ¥0、卖出 ¥0，不做任何操作。`,
        `当前 6 核策略有效持仓 ¥${totalValue.toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}（交易日新增定投将重点补齐美股 38% 与固收 32%）。`,
        `长江电力（600900）已预设好云端买点：≤ ¥${ce.buy_trigger_price.toFixed(2)} 买 1 手 / ≤ ¥${ce.deep_buy_trigger_price.toFixed(2)} 买 2 手（当前 ¥${ce.live_price.toFixed(2)}）。`,
      ];
      return {
        generated_at: snap.fetched_at,
        calendar_status: snap.calendar_status,
        a_market_open_today: false,
        total_portfolio_value: Number(totalValue.toFixed(2)),
        total_buy_today: 0,
        total_buy_long: 0,
        total_buy_short: 0,
        total_sell_today: 0,
        executive_summary: closedSummary,
        decisions: closedDecisions,
        benchmarks: bm,
        us_futures: snap.us_futures,
        today_news: snap.today_news,
        usdcny: snap.usdcny,
      };
    }

    const decisions = [];
    let totalBuyLong = 0;
    let totalBuyShort = 0;
    let totalSell = 0;
    let cjdlNote = "";

    for (const k of order) {
      const m = assetMetrics[k];
      const cfg = metaAssets[k] || {};
      if (m.action === "SELL") {
        const sAmt = m.sell_short_amount;
        totalSell += sAmt;
        decisions.push({
          ...m,
          buy_long_amount: 0,
          buy_short_amount: 0,
          buy_amount: 0,
          long_action_text: "底仓锁死不动（¥0）",
          short_action_text: `🔴 卖出 ${cfg.short_code} ¥${Math.round(sAmt).toLocaleString("zh-CN")} (-${m.sell_ratio_pct.toFixed(0)}%)`,
          fee_tip: `仅卖出免赎回费的 ${cfg.short_code} 波段仓，资金转入 110018 债基备用，15年 A 类底仓不动。`,
        });
        continue;
      }
      if (m.action === "HOLD_WAIT") {
        if (k === "a_cjdl" && m.cjdl_extra) {
          cjdlNote = `现价 ¥${m.cjdl_extra.live_price.toFixed(2)} 偏热，不追高`;
        }
        decisions.push({
          ...m,
          buy_long_amount: 0,
          buy_short_amount: 0,
          buy_amount: 0,
          long_action_text: "偏热停投（¥0）",
          short_action_text: "持有待涨（¥0）",
          fee_tip: "当前处于偏热区间但未破位，停止追高买入、继续持有防卖飞。",
        });
        continue;
      }

      const { val_pct: valPct, dd60, dd250, rsi14, day_pct: dayPct, long_gap_pct: longGap, short_gap_pct: shortGap } = m;
      let buyLong = 0;
      let buyShort = 0;
      const reasons = [];

      if (k === "a_cjdl") {
        const ce = m.cjdl_extra;
        let longTxt = "未到触发价 · 今日 ¥0";
        if (ce.hit_zone && ce.suggested_lots > 0) {
          buyLong = Math.round(ce.suggested_buy_cost);
          m.action = "BUY";
          reasons.push(`盘中实时股价 ¥${ce.live_price.toFixed(2)} 跌破触发价 ¥${ce.buy_trigger_price.toFixed(2)}（股息率 ${ce.div_yield_pct}%）`);
          longTxt = `🟢 买入 ${ce.suggested_lots} 手（${ce.suggested_shares}股 ≈ ¥${buyLong.toLocaleString("zh-CN")}）`;
          cjdlNote = `⚡ 已触达买点，建议买入 ${ce.suggested_lots} 手（约 ¥${buyLong.toLocaleString("zh-CN")}）`;
        } else {
          m.action = "HOLD";
          reasons.push(`盘中实时价 ¥${ce.live_price.toFixed(2)} 未跌破触发价 ¥${ce.buy_trigger_price.toFixed(2)}（差 ${ce.gap_to_buy_pct >= 0 ? "+" : ""}${ce.gap_to_buy_pct.toFixed(2)}%）`);
          cjdlNote = `现价 ¥${ce.live_price.toFixed(2)}（买点 ≤ ¥${ce.buy_trigger_price.toFixed(2)}）`;
        }
        totalBuyLong += buyLong;
        decisions.push({
          ...m,
          buy_long_amount: buyLong,
          buy_short_amount: 0,
          buy_amount: buyLong,
          long_action_text: longTxt,
          short_action_text: "股票无C类",
          fee_tip: "个股按盘中实时价格挂单买入整手（100股起）。",
          signal_reasons: reasons,
        });
        continue;
      }

      if (k === "a_jinxin") {
        if (valPct < 22 || dd60 <= -10) {
          buyLong = 100;
          buyShort = 150;
          m.action = "BUY";
          reasons.push(`阶段位置极佳（${valPct}%分位 / 60日回撤 ${dd60}% / 14:50估值 ${dayPct >= 0 ? "+" : ""}${dayPct.toFixed(2)}%），A类加底仓 + C类做波段双买`);
        } else if (valPct < 38 || dd60 <= -5 || (dd60 <= -3.5 && dayPct <= -0.8)) {
          buyShort = 120;
          m.action = "BUY";
          reasons.push(`阶段调整到位（${valPct}%分位 / 60日回撤 ${dd60}% / 14:50估值 ${dayPct >= 0 ? "+" : ""}${dayPct.toFixed(2)}%），小幅买入 C 类 020435 做波段`);
        } else {
          m.action = "HOLD";
          reasons.push(`当前位置 ${valPct}% 分位（60日回撤 ${dd60}%）尚未出现明显折扣，现有 002849 底仓保留不动`);
        }
        totalBuyLong += buyLong;
        totalBuyShort += buyShort;
        decisions.push({
          ...m,
          buy_long_amount: buyLong,
          buy_short_amount: buyShort,
          buy_amount: buyLong + buyShort,
          long_action_text: buyLong > 0 ? `🟢 买 002849(A类) ¥${buyLong}` : "底仓不动（¥0）",
          short_action_text: buyShort > 0 ? `🟢 买 020435(C类) ¥${buyShort}` : "暂不买（¥0）",
          fee_tip: "14:50 准收盘定格确认位置；波段仓买 020435（满30天免赎回费），深跌黄金区才加 002849 A类。",
          signal_reasons: reasons,
        });
        continue;
      }

      if (k === "a_penghua" || k === "a_yifangda_bond") {
        const isGoodBondSpot = valPct < 48 || dayPct <= -0.02 || rsi14 <= 52;
        if ((longGap >= 2.0 || shortGap >= 1.5) && isGoodBondSpot) {
          if (longGap >= 2.0) buyLong = _roundStep10(Math.min(220, Math.max(80, safeTotal * (longGap / 100.0) * 0.015)));
          if (shortGap >= 1.5) buyShort = _roundStep10(Math.min(150, Math.max(50, safeTotal * (shortGap / 100.0) * 0.014)));
          m.action = "BUY";
          reasons.push(`固收压舱石缺口较大（当前占比 ${m.cur_weight_pct}% → 目标 ${m.opt_weight_pct}%），14:50 估值 ${dayPct >= 0 ? "+" : ""}${dayPct.toFixed(2)}% 处于舒适配置区`);
        } else {
          m.action = "HOLD";
          reasons.push(`今日固收估值 ${valPct}% 分位偏高或缺口已足，暂不追投`);
        }
        totalBuyLong += buyLong;
        totalBuyShort += buyShort;
        decisions.push({
          ...m,
          buy_long_amount: buyLong,
          buy_short_amount: buyShort,
          buy_amount: buyLong + buyShort,
          long_action_text: buyLong > 0 ? `🟢 买 ${cfg.long_code}(A类) ¥${buyLong}` : "今日不买（¥0）",
          short_action_text: buyShort > 0 ? `🟢 买 ${cfg.short_code}(${k === "a_yifangda_bond" ? "B" : "C"}类) ¥${buyShort}` : "今日不买（¥0）",
          fee_tip: "A类作15年稳健债底；B/C类满30天0赎回费，留作股市大跌抄底弹药库。",
          signal_reasons: reasons,
        });
        continue;
      }

      const futuresSurgeBlock = dayPct >= 1.5 && valPct >= 18.0;
      if (!futuresSurgeBlock) {
        if (longGap >= 1.5 && valPct <= 65.0) {
          let stageMult = valPct < 20 ? 1.45 : valPct < 40 ? 1.2 : 0.9;
          if (dayPct <= -1.2) stageMult += 0.25;
          if (usdcnyPrice > 7.2) stageMult *= 0.85;
          buyLong = _roundStep10(Math.min(500, Math.max(80, safeTotal * (longGap / 100.0) * 0.024 * stageMult)));
          reasons.push(`A类底仓缺口 ${longGap >= 0 ? "+" : ""}${longGap.toFixed(1)}% 且处于 ${valPct}% 合理偏低阶段位置`);
        }
        const isDipStage = valPct < 25 || dd60 <= -6 || dd250 <= -12;
        if (isDipStage && shortGap > -2.0) {
          let dipStr = 1.0 + (dd60 <= -12 ? 0.6 : 0) + (valPct < 15 ? 0.4 : 0) + (dayPct <= -1.2 ? 0.25 : 0);
          if (usdcnyPrice > 7.2) dipStr *= 0.85;
          const gapShort = Math.max(0.03, shortGap / 100.0);
          buyShort = _roundStep10(Math.min(600, Math.max(80, safeTotal * gapShort * 0.035 * dipStr)));
          reasons.push(`已跌出黄金坑（60日回撤 ${dd60}% / 估值 ${valPct}% 分位），额外加买 C类做反弹波段`);
        }
      } else {
        reasons.push(`14:50 美股期指盘前急涨 ${dayPct >= 0 ? "+" : ""}${dayPct.toFixed(2)}%，今晚建仓性价比下降，暂缓追高`);
      }

      if (buyLong > 0 || buyShort > 0) {
        m.action = "BUY";
        reasons.push(`14:50 实时美股期指 ${dayPct >= 0 ? "+" : ""}${dayPct.toFixed(2)}% 已确认无异常暴涨风险`);
      } else {
        m.action = "HOLD";
        if (!reasons.length) reasons.push("阶段位置尚不便宜，今日保持观望等待更好买点");
      }
      totalBuyLong += buyLong;
      totalBuyShort += buyShort;
      decisions.push({
        ...m,
        buy_long_amount: buyLong,
        buy_short_amount: buyShort,
        buy_amount: buyLong + buyShort,
        long_action_text: buyLong > 0 ? `🟢 买 A类 ¥${buyLong}` : "今日不买（¥0）",
        short_action_text: buyShort > 0 ? `🟢 买 C类 ¥${buyShort}` : "今日不买（¥0）",
        fee_tip: "15:00前下单按今晚美股收盘净值成交；A类长抱15年，C类满7天0赎回费留作大周期高点止盈。",
        signal_reasons: reasons,
      });
    }

    const totalBuy = Math.round(totalBuyLong + totalBuyShort);
    const buyItems = decisions.filter((d) => d.action === "BUY");
    const sellItems = decisions.filter((d) => d.action === "SELL");
    let verdict = "";
    if (totalBuy === 0 && totalSell === 0) {
      verdict = "今日市场无高性价比买点且未触发大周期止盈，最佳操作是：空手观望（买入 ¥0 / 卖出 ¥0）。";
    } else if (totalBuy === 0 && totalSell > 0) {
      verdict = `今日不新增买入（¥0），触发大周期止盈信号，建议卖出 C/B 类波段仓合计 ¥${totalSell.toLocaleString("zh-CN")}。`;
    } else {
      const parts = buyItems.map((d) => `${d.name}(A类¥${d.buy_long_amount}/C·B类¥${d.buy_short_amount})`);
      verdict = `今日建议合计买入 ¥${totalBuy.toLocaleString("zh-CN")}（其中 A类长期底仓 ¥${totalBuyLong.toLocaleString("zh-CN")}，C/B类波段机动 ¥${totalBuyShort.toLocaleString("zh-CN")}）：${parts.join("、")}`;
    }

    const summaryLines = [
      verdict,
      `当前 6 核总持仓 ¥${totalValue.toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}｜14:50 现场切片：沪深300 ${hs300Pct >= 0 ? "+" : ""}${hs300Pct.toFixed(2)}%、标普期货(ES) ${esFutPct >= 0 ? "+" : ""}${esFutPct.toFixed(2)}%、纳指期货(NQ) ${nqFutPct >= 0 ? "+" : ""}${nqFutPct.toFixed(2)}%、汇率 ${usdcnyPrice.toFixed(4)}。`,
    ];
    if (sellItems.length) {
      summaryLines.push(`🔴 大周期高点止盈：${sellItems.map((d) => `${d.name}(卖¥${d.sell_short_amount})`).join("、")} 破位触发止盈。`);
    }
    if (cjdlNote) summaryLines.push(`⚡ 长江电力（600900）：${cjdlNote}。`);

    return {
      generated_at: snap.fetched_at,
      calendar_status: snap.calendar_status,
      a_market_open_today: true,
      total_portfolio_value: Number(totalValue.toFixed(2)),
      total_buy_today: totalBuy,
      total_buy_long: Math.round(totalBuyLong),
      total_buy_short: Math.round(totalBuyShort),
      total_sell_today: Math.round(totalSell),
      executive_summary: summaryLines,
      decisions,
      benchmarks: bm,
      us_futures: snap.us_futures,
      today_news: snap.today_news,
      usdcny: snap.usdcny,
    };
  }

  function recordDailySnapshotInVault(vault, model, snap) {
    if (!snap.a_market_open_today || !snap.a_quote_date) return;
    const hist = vault.profit_history || (vault.profit_history = { daily_snapshots: [], transactions: [] });
    const snaps = hist.daily_snapshots || (hist.daily_snapshots = []);
    const order = model.asset_order || Object.keys(model.assets_meta);

    let totalVal = 0;
    let totalCost = 0;
    let totalRealized = 0;
    let todayPnlSum = 0;

    for (const k of order) {
      const a = vault.assets[k] || {};
      const la = Number(a.long_amount || 0);
      const sa = Number(a.short_amount || 0);
      const lc = Number(a.long_cost ?? la);
      const sc = Number(a.short_cost ?? sa);
      const val = la + sa;
      totalVal += val;
      totalCost += lc + sc;
      totalRealized += Number(a.realized_profit || 0);
      const estPct = Number(snap.assets_live?.[k]?.est_pct || 0);
      const denom = 1.0 + estPct / 100.0;
      const prevVal = Math.abs(denom) > 0.2 ? val / denom : val;
      todayPnlSum += val - prevVal;
    }

    const holdingProfit = Number((totalVal - totalCost).toFixed(2));
    const totalProfit = Number((holdingProfit + totalRealized).toFixed(2));
    const retPct = totalCost > 0 ? Number(((totalProfit / totalCost) * 100.0).toFixed(2)) : 0;

    const prevSnaps = snaps.filter((s) => s.date < snap.a_quote_date).sort((a, b) => a.date.localeCompare(b.date));
    let dailyPnl = Number(todayPnlSum.toFixed(2));
    let dailyPnlPct = totalVal > 0 ? Number(((dailyPnl / totalVal) * 100.0).toFixed(2)) : 0;
    if (prevSnaps.length) {
      const prev = prevSnaps[prevSnaps.length - 1];
      const diff = Number((totalProfit - Number(prev.total_profit || 0)).toFixed(2));
      dailyPnl = Math.abs(diff) >= 0.01 ? diff : Number(todayPnlSum.toFixed(2));
      const baseV = Number(prev.total_value || totalVal) || totalVal;
      dailyPnlPct = baseV > 0 ? Number(((dailyPnl / baseV) * 100.0).toFixed(2)) : 0;
    }

    const entry = {
      date: snap.a_quote_date,
      total_value: Number(totalVal.toFixed(2)),
      total_cost: Number(totalCost.toFixed(2)),
      holding_profit: holdingProfit,
      realized_profit: Number(totalRealized.toFixed(2)),
      total_profit: totalProfit,
      total_return_pct: retPct,
      daily_pnl: dailyPnl,
      daily_pnl_pct: dailyPnlPct,
      note: "交易日实时快照",
    };

    const idx = snaps.findIndex((s) => s.date === snap.a_quote_date);
    if (idx >= 0) snaps[idx] = entry;
    else snaps.push(entry);
    snaps.sort((a, b) => a.date.localeCompare(b.date));
  }

  function computeReturnsReport(vault, model, snap) {
    const order = model.asset_order || Object.keys(model.assets_meta);
    const metaAssets = model.assets_meta || {};
    const vAssets = vault.assets || {};
    const isOpen = Boolean(snap.a_market_open_today);

    let totalVal = 0;
    let totalCost = 0;
    let totalRealized = 0;
    let todayEstPnlSum = 0;
    const rawAssets = [];

    for (const k of order) {
      const ma = metaAssets[k] || {};
      const va = vAssets[k] || {};
      const la = Number(va.long_amount || 0);
      const sa = Number(va.short_amount || 0);
      const lc = Number(va.long_cost ?? la);
      const sc = Number(va.short_cost ?? sa);
      const rp = Number(va.realized_profit || 0);

      const val = Number((la + sa).toFixed(2));
      const cost = Number((lc + sc).toFixed(2));
      const lProfit = Number((la - lc).toFixed(2));
      const sProfit = Number((sa - sc).toFixed(2));
      const hProfit = Number((val - cost).toFixed(2));
      const tProfit = Number((hProfit + rp).toFixed(2));
      const rawPct = Number(snap.assets_live?.[k]?.est_pct || 0);
      let todayPnl = 0;
      if (isOpen && val > 0) {
        const denom = 1.0 + rawPct / 100.0;
        todayPnl = Number((val - (Math.abs(denom) > 0.2 ? val / denom : val)).toFixed(2));
      }

      totalVal += val;
      totalCost += cost;
      totalRealized += rp;
      todayEstPnlSum += todayPnl;

      rawAssets.push({
        key: k,
        name: ma.name || k,
        market: ma.market || "A",
        category: ma.category || "",
        target_weight_pct: Number(((ma.target_total || 0) * 100.0).toFixed(1)),
        today_est_pct: Number(rawPct.toFixed(2)),
        today_est_pnl: todayPnl,
        long_amount: Number(la.toFixed(2)),
        long_cost: Number(lc.toFixed(2)),
        long_profit: lProfit,
        short_amount: Number(sa.toFixed(2)),
        short_cost: Number(sc.toFixed(2)),
        short_profit: sProfit,
        total_value: val,
        total_cost: cost,
        holding_profit: hProfit,
        holding_ret_pct: cost > 0 ? Number(((hProfit / cost) * 100.0).toFixed(2)) : 0,
        realized_profit: Number(rp.toFixed(2)),
        total_profit: tProfit,
        total_ret_pct: cost > 0 ? Number(((tProfit / cost) * 100.0).toFixed(2)) : 0,
      });
    }

    const holdingProfit = Number((totalVal - totalCost).toFixed(2));
    const totalProfit = Number((holdingProfit + totalRealized).toFixed(2));
    const totalRetPct = totalCost > 0 ? Number(((totalProfit / totalCost) * 100.0).toFixed(2)) : 0;
    const absBase = rawAssets.reduce((s, a) => s + Math.abs(a.total_profit), 0);

    for (const a of rawAssets) {
      a.cur_weight_pct = totalVal > 0 ? Number(((a.total_value / totalVal) * 100.0).toFixed(2)) : 0;
      if (Math.abs(totalProfit) >= 1) a.profit_contrib_pct = Number(((a.total_profit / Math.abs(totalProfit)) * 100.0).toFixed(1));
      else if (absBase > 0) a.profit_contrib_pct = Number(((a.total_profit / absBase) * 100.0).toFixed(1));
      else a.profit_contrib_pct = 0;
    }

    const assetMap = Object.fromEntries(rawAssets.map((a) => [a.key, a]));
    const bySector = SECTOR_META.map((sm) => {
      const mem = sm.keys.map((k) => assetMap[k]).filter(Boolean);
      const sv = Number(mem.reduce((s, x) => s + x.total_value, 0).toFixed(2));
      const sc = Number(mem.reduce((s, x) => s + x.total_cost, 0).toFixed(2));
      const sp = Number(mem.reduce((s, x) => s + x.total_profit, 0).toFixed(2));
      return {
        key: sm.key,
        name: sm.name,
        target_pct: sm.target_pct,
        cur_weight_pct: totalVal > 0 ? Number(((sv / totalVal) * 100.0).toFixed(2)) : 0,
        total_value: sv,
        total_cost: sc,
        total_profit: sp,
        ret_pct: sc > 0 ? Number(((sp / sc) * 100.0).toFixed(2)) : 0,
      };
    });

    const aClassVal = rawAssets.reduce((s, x) => s + x.long_amount, 0);
    const aClassCost = rawAssets.reduce((s, x) => s + x.long_cost, 0);
    const cbClassVal = rawAssets.reduce((s, x) => s + x.short_amount, 0);
    const cbClassCost = rawAssets.reduce((s, x) => s + x.short_cost, 0);

    const snaps = [...(vault.profit_history?.daily_snapshots || [])].sort((a, b) => a.date.localeCompare(b.date));
    let last7d = 0, monthPnl = 0, ytdPnl = 0, maxDdPct = 0, maxDdYuan = 0, latestSnapDate = "";
    if (snaps.length) {
      const latest = snaps[snaps.length - 1];
      latestSnapDate = latest.date;
      const dLatest = new Date(latestSnapDate + "T00:00:00Z");
      const cut7 = new Date(dLatest.getTime() - 7 * 86400000).toISOString().slice(0, 10);
      const base7 = [...snaps].reverse().find((s) => s.date <= cut7) || snaps[0];
      last7d = Number((totalProfit - Number(base7.total_profit || 0)).toFixed(2));
      const baseMonth = [...snaps].reverse().find((s) => s.date.slice(0, 7) < latestSnapDate.slice(0, 7)) || snaps[0];
      monthPnl = Number((totalProfit - Number(baseMonth.total_profit || 0)).toFixed(2));
      const baseYtd = [...snaps].reverse().find((s) => s.date.slice(0, 4) < latestSnapDate.slice(0, 4)) || snaps[0];
      ytdPnl = Number((totalProfit - Number(baseYtd.total_profit || 0)).toFixed(2));

      let peak = -Infinity;
      for (const s of snaps) {
        const p = Number(s.total_profit || 0);
        const v = Number(s.total_value || s.total_cost || 1);
        if (p > peak) peak = p;
        const ddY = p - peak;
        if (ddY < maxDdYuan) {
          maxDdYuan = ddY;
          maxDdPct = v > 0 ? (ddY / v) * 100.0 : 0;
        }
      }
    }

    const legacy = vault.ignored_legacy_holdings || {};
    const legacyTotal = Number(legacy.total || 0);

    return {
      ok: true,
      generated_at: snap.fetched_at,
      a_market_open_today: isOpen,
      calendar_status: snap.calendar_status,
      summary: {
        total_value: Number(totalVal.toFixed(2)),
        total_cost: Number(totalCost.toFixed(2)),
        holding_profit: holdingProfit,
        holding_ret_pct: totalCost > 0 ? Number(((holdingProfit / totalCost) * 100.0).toFixed(2)) : 0,
        realized_profit: Number(totalRealized.toFixed(2)),
        total_profit: totalProfit,
        total_ret_pct: totalRetPct,
        today_est_pnl: Number(todayEstPnlSum.toFixed(2)),
        today_est_pct: isOpen && totalVal > 0 ? Number(((todayEstPnlSum / totalVal) * 100.0).toFixed(2)) : 0,
        a_class_profit: Number((aClassVal - aClassCost).toFixed(2)),
        cb_class_profit: Number((cbClassVal - cbClassCost + totalRealized).toFixed(2)),
        legacy_total: Number(legacyTotal.toFixed(2)),
        all_accounts_value: Number((totalVal + legacyTotal).toFixed(2)),
        last_7d_pnl: last7d,
        month_pnl: monthPnl,
        ytd_pnl: ytdPnl,
        max_dd_pct: Number(maxDdPct.toFixed(2)),
        max_dd_yuan: Number(maxDdYuan.toFixed(2)),
        latest_snap_date: latestSnapDate,
      },
      by_asset: rawAssets,
      by_sector: bySector,
      daily_snapshots: snaps,
      transactions: [...(vault.profit_history?.transactions || [])].reverse().slice(0, 80),
      legacy_holdings: legacy,
    };
  }

  const RADAR_SPECS = {
    a_indices: [
      ["sh000001", "上证指数", "A股总览"],
      ["sh000300", "沪深300", "A股核心权重"],
      ["sz399006", "创业板指", "成长赛道"],
      ["sh000688", "科创50", "硬科技芯片"],
      ["sh000922", "中证红利", "高股息防御"],
    ],
    us_indices: [
      ["us.INX", "标普500指数", "美股大盘基石"],
      ["us.IXIC", "纳斯达克综合", "美股科技成长"],
      ["us.DJI", "道琼斯工业", "美股蓝筹工业"],
    ],
    bond_etfs: [
      ["sh511260", "十年国债ETF", "国内债市风向"],
      ["sh511090", "30年国债ETF", "长端利率温度"],
    ],
    mag7: [
      ["usNVDA", "英伟达 NVDA", "AI算力总龙头"],
      ["usAAPL", "苹果 AAPL", "消费电子生态"],
      ["usMSFT", "微软 MSFT", "云与企业AI"],
      ["usAMZN", "亚马逊 AMZN", "北美云计算+电商"],
      ["usGOOGL", "谷歌 GOOGL", "搜索与大模型"],
      ["usMETA", "Meta META", "社交广告+AI"],
      ["usTSLA", "特斯拉 TSLA", "智能驾驶/新能源"],
    ],
    us_core: [
      ["usAVGO", "博通 AVGO", "定制AI芯片龙头"],
      ["usTSM", "台积电 TSM", "全球晶圆代工"],
      ["usBRK.B", "伯克希尔 BRK.B", "巴菲特价值压舱"],
      ["usJPM", "摩根大通 JPM", "美国银行业心脏"],
      ["usLLY", "礼来 LLY", "全球医药生物龙头"],
    ],
    a_dividend: [
      ["sh600900", "长江电力", "唯一盯盘个股"],
      ["sh601088", "中国神华", "煤炭高股息龙头"],
      ["sh601398", "工商银行", "国有大行防御"],
      ["sh600036", "招商银行", "零售银行标杆"],
      ["sh600941", "中国移动", "运营商现金牛"],
    ],
    a_leaders: [
      ["sh600519", "贵州茅台", "消费白马风向"],
      ["sz300750", "宁德时代", "锂电创业板核心"],
      ["sz002594", "比亚迪", "新能源整车龙头"],
      ["sh688981", "中芯国际", "国产芯片风向"],
      ["sh601318", "中国平安", "大金融保险龙头"],
    ],
  };

  function getAllRequiredSymbols(model, vault) {
    const syms = new Set([
      "sh000300", "sh511010", "sh513100", "sh513500", "usINX", "usNDX", "whUSDCNY",
    ]);
    for (const group of Object.values(RADAR_SPECS)) {
      for (const [sym] of group) syms.add(sym);
    }
    const fMeta = model.funds_meta || {};
    for (const fk of ["a_jinxin", "a_penghua", "a_yifangda_bond"]) {
      for (const h of fMeta[fk]?.top10 || []) {
        if (h.symbol) syms.add(h.symbol);
      }
    }
    for (const w of vault?.custom_watchlist || []) {
      if (w.symbol) syms.add(w.symbol);
    }
    return Array.from(syms);
  }

  function computeMarketRadar(model, vault, quotes, macro, cjdlExtra) {
    const buildRows = (spec, currency) =>
      spec.map(([sym, name, tag]) => {
        const q = quotes[sym] || {};
        const px = Number(Number(q.price || 0).toFixed(sym.startsWith("sh511") ? 3 : 2));
        const pct = Number(Number(q.pct || 0).toFixed(2));
        return { symbol: sym, name, tag, currency, price: px, pct, is_volatile: Math.abs(pct) >= 2.5 };
      });

    const aIndices = buildRows(RADAR_SPECS.a_indices, "");
    const usIndices = buildRows(RADAR_SPECS.us_indices, "");
    for (const [fSym, fTag, fDefName] of [
      ["hf_ES", "24h实时先导", "标普500期指(24h)"],
      ["hf_NQ", "24h实时先导", "纳指100期指(24h)"],
    ]) {
      const fq = macro[fSym] || {};
      const pct = Number(Number(fq.pct || 0).toFixed(2));
      usIndices.push({
        symbol: fSym,
        name: fq.name || fDefName,
        tag: fTag,
        currency: "",
        price: Number(Number(fq.price || 0).toFixed(2)),
        pct,
        is_volatile: Math.abs(pct) >= 2.5,
      });
    }

    const macroItems = buildRows(RADAR_SPECS.bond_etfs, "¥");
    for (const [mSym, mTag, mCur, mDefName] of [
      ["fx_susdcnh", "QDII汇率锚", "", "离岸人民币(CNH)"],
      ["hf_GC", "全球避险情绪", "$", "纽约黄金期货"],
      ["hf_CL", "能源通胀信号", "$", "纽约原油期货"],
    ]) {
      let mq = macro[mSym] || {};
      if (mSym === "fx_susdcnh" && (!mq.price || mq.price <= 0) && quotes["whUSDCNY"]) {
        mq = { ...quotes["whUSDCNY"], name: mDefName };
      }
      const pct = Number(Number(mq.pct || 0).toFixed(2));
      macroItems.push({
        symbol: mSym,
        name: mq.name || mDefName,
        tag: mTag,
        currency: mCur,
        price: Number(Number(mq.price || 0).toFixed(mSym === "fx_susdcnh" ? 4 : 2)),
        pct,
        is_volatile: Math.abs(pct) >= 2.5,
      });
    }

    const mag7 = buildRows(RADAR_SPECS.mag7, "$");
    const usCore = buildRows(RADAR_SPECS.us_core, "$");
    const aDividend = buildRows(RADAR_SPECS.a_dividend, "¥");
    const aLeaders = buildRows(RADAR_SPECS.a_leaders, "¥");

    const cjRow = aDividend.find((x) => x.symbol === "sh600900");
    if (cjRow && cjdlExtra) {
      Object.assign(cjRow, {
        buy_trigger_price: cjdlExtra.buy_trigger_price,
        deep_buy_trigger_price: cjdlExtra.deep_buy_trigger_price,
        sell_trigger_price: cjdlExtra.sell_trigger_price,
        gap_to_buy_pct: cjdlExtra.gap_to_buy_pct,
        div_yield_pct: cjdlExtra.div_yield_pct,
      });
    }

    const jinxinTop10 = (model.funds_meta?.a_jinxin?.top10 || []).map((h) => {
      const q = quotes[h.symbol] || {};
      const pct = Number(Number(q.pct || 0).toFixed(2));
      return {
        symbol: h.symbol,
        code: h.code,
        name: h.name,
        weight_pct: Number((Number(h.weight || 0) * 100.0).toFixed(2)),
        price: Number(Number(q.price || 0).toFixed(2)),
        pct,
        is_volatile: Math.abs(pct) >= 2.5,
      };
    });

    const customWatchlist = (vault?.custom_watchlist || []).map((item) => {
      const q = quotes[item.symbol] || {};
      const pct = Number(Number(q.pct || 0).toFixed(2));
      return {
        symbol: item.symbol,
        code: item.code,
        name: item.name || q.name || item.symbol,
        market: item.market || (item.symbol.startsWith("us") ? "US" : "A"),
        currency: item.symbol.startsWith("us") ? "$" : "¥",
        price: Number(Number(q.price || 0).toFixed(2)),
        pct,
        is_volatile: Math.abs(pct) >= 2.5,
      };
    });

    const shPct = aIndices.find((x) => x.symbol === "sh000001")?.pct || 0;
    const kcPct = aIndices.find((x) => x.symbol === "sh000688")?.pct || 0;
    const divPct = aIndices.find((x) => x.symbol === "sh000922")?.pct || 0;
    const bondPct = macroItems.find((x) => x.symbol === "sh511260")?.pct || 0;
    const nqPct = usIndices.find((x) => x.symbol === "us.IXIC")?.pct || 0;
    const nqFutPct = usIndices.find((x) => x.symbol === "hf_NQ")?.pct || 0;

    const pulseParts = [];
    if (kcPct - divPct <= -1.0) {
      pulseParts.push(`A股呈「红利防御占优、硬科技调整」分化（科创50 ${kcPct.toFixed(2)}% vs 中证红利 ${divPct.toFixed(2)}%）`);
    } else if (kcPct - divPct >= 1.0) {
      pulseParts.push(`A股成长科技风格领涨（科创50 ${kcPct.toFixed(2)}% vs 上证 ${shPct.toFixed(2)}%）`);
    } else {
      pulseParts.push(`A股大盘与红利整体稳健波动（上证 ${shPct.toFixed(2)}%，中证红利 ${divPct.toFixed(2)}%）`);
    }
    if (bondPct > 0 && shPct < 0) pulseParts.push(`十年国债ETF（+${bondPct.toFixed(2)}%）发挥股债跷跷板压舱石作用`);
    const usLead = Math.abs(nqFutPct) > 0.05 ? nqFutPct : nqPct;
    if (usLead >= 0.8) pulseParts.push(`美股科技算力情绪偏强（纳指方向 +${usLead.toFixed(2)}%）`);
    else if (usLead <= -0.8) pulseParts.push(`美股科技线承压回调（纳指方向 ${usLead.toFixed(2)}%），留意14:50 QDII低吸机会`);
    else pulseParts.push(`美股大盘与期指平稳震荡（纳指方向 ${usLead >= 0 ? "+" : ""}${usLead.toFixed(2)}%）`);

    const volatiles = [...mag7, ...usCore, ...aDividend, ...aLeaders, ...customWatchlist]
      .filter((x) => x.is_volatile)
      .map((x) => `${x.name}(${x.pct >= 0 ? "+" : ""}${x.pct.toFixed(2)}%)`);
    if (volatiles.length) pulseParts.push("⚡剧烈波动标的：" + volatiles.slice(0, 6).join("、"));

    return {
      ok: true,
      fetched_at: getBeijingNow().fullStr,
      market_pulse: pulseParts.join("；") + "。",
      a_indices: aIndices,
      us_indices: usIndices,
      macro_items: macroItems,
      mag7,
      us_core: usCore,
      a_dividend: aDividend,
      a_leaders: aLeaders,
      jinxin_top10: jinxinTop10,
      custom_watchlist: customWatchlist,
    };
  }

  global.QuantEngine = {
    getBeijingNow,
    decryptVault,
    fetchTencentQuotes,
    fetchEastmoneyMacro,
    fetchSinaNews,
    fetchAllTodayNews,
    fetchSingleQuotePreview,
    getAllRequiredSymbols,
    computeLiveSnapshot,
    computeDailyPlan,
    computeReturnsReport,
    computeMarketRadar,
    recordDailySnapshotInVault,
  };
})(window);
