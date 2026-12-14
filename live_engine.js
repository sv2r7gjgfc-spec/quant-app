(function (global) {
  "use strict";

  const SECTOR_META = [
    { key: "us_equity", name: "🇺🇸 美股成长双核", target_pct: 20.0, keys: ["us_sp500", "us_ndx100"] },
    { key: "a_dividend", name: "🇨🇳 A股红利现金牛", target_pct: 30.0, keys: ["a_hongli50", "a_jinxin", "a_cjdl"] },
    { key: "a_fixed", name: "🛡️ A股固收防弹衣", target_pct: 50.0, keys: ["a_guokai_bond", "a_penghua", "a_yifangda_bond"] },
  ];
  const EQUITY_KEYS = ["a_hongli50", "a_jinxin", "a_cjdl", "us_sp500", "us_ndx100"];
  const BOND_KEYS = ["a_guokai_bond", "a_penghua", "a_yifangda_bond"];
  const A_FUND_KEYS = ["a_hongli50", "a_jinxin", "a_guokai_bond", "a_penghua", "a_yifangda_bond"];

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
    if (sym.startsWith("jj")) {
      const name = parts[1] || sym;
      const unitNav = parts[5] ? parseFloat(parts[5]) : 0.0;
      const acNav = parts[6] ? parseFloat(parts[6]) : unitNav;
      const pct = parts[7] !== undefined && parts[7] !== "" ? parseFloat(parts[7]) : 0.0;
      const navDate = (parts[8] || "").trim();
      return {
        name,
        price: isNaN(unitNav) ? 0.0 : unitNav,
        ac_nav: isNaN(acNav) ? 0.0 : acNav,
        pct: Number((isNaN(pct) ? 0.0 : pct).toFixed(2)),
        nav_date: navDate,
        time: navDate,
      };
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

  // ==================== 自适应估值校准引擎（预估涨跌 vs 官方实际涨跌闭环学习） ====================
  const FUND_JJ_MAP = {
    a_hongli50: "jj008163",
    a_jinxin: "jj002849",
    a_guokai_bond: "jj003376",
    a_penghua: "jj001122",
    a_yifangda_bond: "jj110017",
    us_sp500: "jj017641",
    us_ndx100: "jj016452",
  };
  const BOND_CAL_KEYS = ["a_guokai_bond", "a_yifangda_bond"];
  const MIXED_CAL_KEYS = ["a_jinxin", "a_penghua", "a_yifangda_bond"];
  const EST_STORAGE_KEY = "quant_est_model_v1";

  function _defaultEstEntry() {
    return {
      beta: 1.0,
      hs300_adj: 0.0,
      alpha: 0.0,
      ema_abs_err: 0.0,
      auto_tuned_count: 0,
      last_calibrated_date: "",
      last_tuned_date: "",
      last_tune_note: "",
      pending: {},
      history: [],
    };
  }

  function _solveLinearSystem(A, b) {
    const n = b.length;
    const M = A.map((row, i) => [...row, b[i]]);
    for (let i = 0; i < n; i++) {
      let maxRow = i;
      for (let k = i + 1; k < n; k++) {
        if (Math.abs(M[k][i]) > Math.abs(M[maxRow][i])) maxRow = k;
      }
      const tmp = M[i];
      M[i] = M[maxRow];
      M[maxRow] = tmp;
      if (Math.abs(M[i][i]) < 1e-12) return null;
      for (let k = i + 1; k < n; k++) {
        const factor = M[k][i] / M[i][i];
        for (let j = i; j <= n; j++) M[k][j] -= factor * M[i][j];
      }
    }
    const x = new Array(n).fill(0);
    for (let i = n - 1; i >= 0; i--) {
      let sum = M[i][n];
      for (let j = i + 1; j < n; j++) sum -= M[i][j] * x[j];
      x[i] = sum / M[i][i];
    }
    return x;
  }

  function loadMergedEstModel(model) {
    const serverAssets = (model.estimation_model && model.estimation_model.assets) || {};
    let localAssets = {};
    try {
      const raw = global.localStorage ? global.localStorage.getItem(EST_STORAGE_KEY) : null;
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object" && parsed.assets) localAssets = parsed.assets;
      }
    } catch (_e) {}

    const out = { version: "1.0.0", updated_at: "", assets: {} };
    for (const k of Object.keys(FUND_JJ_MAP)) {
      const srv = serverAssets[k] ? JSON.parse(JSON.stringify(serverAssets[k])) : null;
      const loc = localAssets[k] ? JSON.parse(JSON.stringify(localAssets[k])) : null;
      let picked = _defaultEstEntry();
      if (srv && loc) {
        const sDt = String(srv.last_calibrated_date || "");
        const lDt = String(loc.last_calibrated_date || "");
        const sLen = (srv.history || []).length;
        const lLen = (loc.history || []).length;
        picked = (lDt > sDt || (lDt === sDt && lLen >= sLen)) ? { ...picked, ...loc } : { ...picked, ...srv };
      } else if (srv) {
        picked = { ...picked, ...srv };
      } else if (loc) {
        picked = { ...picked, ...loc };
      }
      if (!picked.pending || typeof picked.pending !== "object") picked.pending = {};
      if (!Array.isArray(picked.history)) picked.history = [];
      out.assets[k] = picked;
    }
    return out;
  }

  function saveEstModelLocal(estModel) {
    try {
      if (!global.localStorage) return;
      estModel.updated_at = getBeijingNow().fullStr;
      global.localStorage.setItem(EST_STORAGE_KEY, JSON.stringify(estModel));
    } catch (_e) {}
  }

  function applyEstCalibration(entry, key, rawEst, hs300Pct) {
    const beta = Number(entry?.beta ?? 1.0);
    const alpha = Number(entry?.alpha ?? 0.0);
    const hsAdj = MIXED_CAL_KEYS.includes(key) ? Number(entry?.hs300_adj ?? 0.0) : 0.0;
    return Number((beta * Number(rawEst || 0) + hsAdj * Number(hs300Pct || 0) + alpha).toFixed(2));
  }

  function reconcileAndTuneEstModel(estModel, key, refDate, rawEst, calEst, hs300Pct, bondPct, actualPct, actualNavDate) {
    if (!estModel.assets[key]) estModel.assets[key] = _defaultEstEntry();
    const entry = estModel.assets[key];
    let changed = false;
    const pending = entry.pending || (entry.pending = {});
    const history = entry.history || (entry.history = []);
    const histByDate = {};
    for (const h of history) {
      if (h && h.date) histByDate[String(h.date)] = h;
    }

    if (refDate && !histByDate[refDate]) {
      const nextP = {
        raw_est: Number(Number(rawEst || 0).toFixed(2)),
        est_pct: Number(Number(calEst || 0).toFixed(2)),
        hs300_pct: Number(Number(hs300Pct || 0).toFixed(2)),
        bond_pct: Number(Number(bondPct || 0).toFixed(2)),
      };
      const curP = pending[refDate];
      if (!curP || curP.raw_est !== nextP.raw_est || curP.est_pct !== nextP.est_pct) {
        pending[refDate] = nextP;
        const pKeys = Object.keys(pending).sort();
        while (pKeys.length > 7) delete pending[pKeys.shift()];
        changed = true;
      }
    }

    const isBond = BOND_CAL_KEYS.includes(key);
    const isMixed = MIXED_CAL_KEYS.includes(key);
    const threshold = isBond ? 0.05 : 0.20;
    const alphaLim = isBond ? 0.08 : 0.15;
    let beta = Number(entry.beta ?? 1.0);
    let hsAdj = isMixed ? Number(entry.hs300_adj ?? 0.0) : 0.0;
    let alpha = Number(entry.alpha ?? 0.0);

    const navDt = String(actualNavDate || "").trim();
    if (actualPct !== null && actualPct !== undefined && navDt.length === 10 && !histByDate[navDt] && (pending[navDt] || navDt === refDate)) {
      const src = pending[navDt];
      if (src) delete pending[navDt];
      const usedRaw = src ? Number(src.raw_est) : Number(Number(rawEst || 0).toFixed(2));
      const usedEst = src ? Number(src.est_pct) : Number(Number(calEst || 0).toFixed(2));
      const usedHs = src ? Number(src.hs300_pct) : Number(Number(hs300Pct || 0).toFixed(2));
      const usedBd = src ? Number(src.bond_pct) : Number(Number(bondPct || 0).toFixed(2));
      const actVal = Number(Number(actualPct).toFixed(2));
      const err = Number((usedEst - actVal).toFixed(2));
      const absErr = Math.abs(err);

      const rec = {
        date: navDt,
        raw_est: usedRaw,
        est_pct: usedEst,
        actual_pct: actVal,
        error: err,
        hs300_pct: usedHs,
        bond_pct: usedBd,
        tuned: false,
      };
      history.push(rec);
      if (history.length > 30) history.splice(0, history.length - 30);
      histByDate[navDt] = rec;

      entry.last_calibrated_date = navDt;
      const prevEma = Number(entry.ema_abs_err ?? absErr);
      entry.ema_abs_err = Number((history.length > 1 ? 0.7 * prevEma + 0.3 * absErr : absErr).toFixed(3));

      const r5 = history.slice(-5).map((h) => Math.abs(Number(h.error || 0)));
      const mae5 = r5.reduce((a, b) => a + b, 0) / Math.max(1, r5.length);
      const triggerSingle = absErr >= threshold;
      const triggerMae5 = history.length >= 5 && mae5 >= threshold * 0.75;

      if (triggerSingle || triggerMae5) {
        const oldB = beta, oldHs = hsAdj;
        if (history.length >= 5) {
          const n = history.length;
          const cols = isMixed ? 3 : 2;
          const A = Array.from({ length: cols }, () => new Array(cols).fill(0));
          const bVec = new Array(cols).fill(0);
          for (let i = 0; i < n; i++) {
            const w = Math.pow(0.92, n - 1 - i);
            const h = history[i];
            const row = isMixed ? [Number(h.raw_est || 0), Number(h.hs300_pct || 0), 1.0] : [Number(h.raw_est || 0), 1.0];
            const y = Number(h.actual_pct || 0);
            for (let r = 0; r < cols; r++) {
              bVec[r] += w * row[r] * y;
              for (let c = 0; c < cols; c++) A[r][c] += w * row[r] * row[c];
            }
          }
          if (isMixed) {
            A[0][0] += 2.5; A[1][1] += 4.0; A[2][2] += 8.0;
            bVec[0] += 2.5 * 1.0;
          } else {
            A[0][0] += 2.5; A[1][1] += 8.0;
            bVec[0] += 2.5 * 1.0;
          }
          const coef = _solveLinearSystem(A, bVec);
          if (coef) {
            beta = Number(Math.max(0.45, Math.min(1.45, coef[0])).toFixed(3));
            if (isMixed) {
              hsAdj = Number(Math.max(-0.35, Math.min(0.35, coef[1])).toFixed(3));
              alpha = Number(Math.max(-alphaLim, Math.min(alphaLim, coef[2])).toFixed(3));
            } else {
              hsAdj = 0.0;
              alpha = Number(Math.max(-alphaLim, Math.min(alphaLim, coef[1])).toFixed(3));
            }
          }
        } else {
          const errY = actVal - usedEst;
          const cReg = isBond ? 0.03 : 0.35;
          beta = Number(Math.max(0.45, Math.min(1.45, beta + (0.55 * errY * usedRaw) / (usedRaw * usedRaw + cReg))).toFixed(3));
          if (isMixed && Math.abs(usedHs) >= 0.2) {
            hsAdj = Number(Math.max(-0.35, Math.min(0.35, hsAdj + (0.20 * errY * usedHs) / (usedHs * usedHs + 0.5))).toFixed(3));
          }
          alpha = Number(Math.max(-alphaLim, Math.min(alphaLim, alpha + 0.15 * errY)).toFixed(3));
        }

        entry.beta = beta;
        entry.hs300_adj = hsAdj;
        entry.alpha = alpha;
        entry.auto_tuned_count = Number(entry.auto_tuned_count || 0) + 1;
        entry.last_tuned_date = navDt;

        const shortDt = navDt.length >= 10 ? navDt.slice(5) : navDt;
        const head = triggerSingle
          ? `${shortDt} 偏差 ${err >= 0 ? "+" : ""}${err.toFixed(2)}% 超阈值(${threshold.toFixed(2)}%)`
          : `近5日均误差 ${mae5.toFixed(2)}% 偏高`;
        const parts = [`β: ${oldB.toFixed(2)}→${beta.toFixed(2)}`];
        if (isMixed && (Math.abs(hsAdj) > 0.005 || Math.abs(oldHs) > 0.005)) {
          parts.push(`沪深系数: ${oldHs >= 0 ? "+" : ""}${oldHs.toFixed(2)}→${hsAdj >= 0 ? "+" : ""}${hsAdj.toFixed(2)}`);
        }
        parts.push(`α: ${alpha >= 0 ? "+" : ""}${alpha.toFixed(2)}%`);
        entry.last_tune_note = `${head} → 已自动校准 ${parts.join(", ")}（次日生效）`;
        rec.tuned = true;
      }
      changed = true;
    }

    const r15 = history.slice(-15).map((h) => Math.abs(Number(h.error || 0)));
    const mae15 = r15.length ? Number((r15.reduce((a, b) => a + b, 0) / r15.length).toFixed(2)) : 0.0;
    const todayRec = histByDate[refDate];
    let displayEst, displayRaw, actualIsToday, dispActual, dispNavDt, dispErr, calTunedToday;
    if (todayRec) {
      displayEst = Number(Number(todayRec.est_pct).toFixed(2));
      displayRaw = Number(Number(todayRec.raw_est ?? rawEst).toFixed(2));
      actualIsToday = true;
      dispActual = Number(Number(todayRec.actual_pct).toFixed(2));
      dispNavDt = String(todayRec.date);
      dispErr = Number(Number(todayRec.error).toFixed(2));
      calTunedToday = Boolean(todayRec.tuned);
    } else {
      displayEst = Number(Number(calEst).toFixed(2));
      displayRaw = Number(Number(rawEst).toFixed(2));
      actualIsToday = Boolean(actualPct !== null && actualPct !== undefined && navDt === refDate);
      dispActual = actualPct !== null && actualPct !== undefined ? Number(Number(actualPct).toFixed(2)) : null;
      dispNavDt = navDt;
      dispErr = actualIsToday && dispActual !== null ? Number((displayEst - dispActual).toFixed(2)) : null;
      calTunedToday = false;
    }

    return {
      res: {
        est_pct: displayEst,
        raw_est_pct: displayRaw,
        actual_pct: dispActual,
        actual_nav_date: dispNavDt,
        actual_is_today: actualIsToday,
        est_error: dispErr,
        cal_beta: Number(Number(entry.beta ?? 1.0).toFixed(2)),
        cal_hs300_adj: Number(Number(entry.hs300_adj ?? 0.0).toFixed(2)),
        cal_alpha: Number(Number(entry.alpha ?? 0.0).toFixed(2)),
        cal_mae: mae15,
        cal_sample_count: history.length,
        cal_tuned_today: calTunedToday,
        cal_note: calTunedToday ? String(entry.last_tune_note || "") : "",
      },
      changed,
    };
  }

  function computeLiveSnapshot(model, quotes, macro, newsList) {
    const bj = getBeijingNow();
    const hs300 = quotes["sh000300"] || { price: 0, pct: 0, time: "" };
    const etf515450 = quotes["sh515450"] || { price: 0, pct: 0 };
    const etf511260 = quotes["sh511260"] || { price: 0, pct: 0 };
    const bondEtf = quotes["sh511010"] || { price: 0, pct: 0 };
    const hs300Pct = Number(hs300.pct || 0);
    const bond10yPct = Number(etf511260.pct || 0);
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

    const hl50Live = estFund("a_hongli50");
    if (Number(etf515450.price || 0) > 0) {
      hl50Live.est_pct = Number((Number(etf515450.pct || 0) * 0.95).toFixed(2));
    }
    const gkAnchor = Number(etf511260.price || 0) > 0 ? bond10yPct : bondEtfPct;
    const gkBdR = Math.min(1.0, Math.max(0.88, Number(fundsMeta.a_guokai_bond?.bond_ratio || 0.95)));
    const gkLive = { est_pct: Number((gkAnchor * gkBdR).toFixed(2)) };

    const shTs = String(hs300.time || "");
    const shDateStr = shTs.length >= 8 ? `${shTs.slice(0, 4)}-${shTs.slice(4, 6)}-${shTs.slice(6, 8)}` : "";
    const hhmm = bj.hh * 100 + bj.mm;
    const aMarketOpenToday = !bj.isWeekend && shDateStr === bj.dateStr;
    const inTradingWindow = hhmm >= 930 && hhmm <= 1500;
    const tradingWindowOpen = aMarketOpenToday && inTradingWindow;

    const usHolMap = model.us_holidays || {};
    const usHolidayReason = bj.isWeekend ? "周末休市" : String(usHolMap[bj.dateStr] || "");
    const usOpenTonight = !bj.isWeekend && !usHolidayReason;

    let closedReason = "";
    if (!aMarketOpenToday) closedReason = "休市";
    else if (hhmm < 930) closedReason = "未开盘";
    else if (hhmm > 1500) closedReason = "已收盘";

    let calendarStatus = "";
    if (bj.isWeekend) {
      calendarStatus = "今日周末休市 · 仅交易日 09:30~15:00 生成操作建议";
    } else if (shDateStr !== bj.dateStr) {
      calendarStatus = `今日非A股交易日（最新交易日 ${shDateStr || model.history_end || "--"} · 当前建议 ¥0）`;
    } else if (hhmm < 930) {
      calendarStatus = `今日盘前未开盘（${bj.timeStr.slice(0, 5)} · 09:30 开盘后生成建议）`;
    } else if (hhmm > 1500) {
      calendarStatus = `今日 15:00 已收盘（${bj.timeStr.slice(0, 5)} · 明日 09:30 更新建议）`;
    } else if (!usOpenTonight) {
      calendarStatus = `中国交易时段运行中（${bj.dateStr}｜🇺🇸今晚${usHolidayReason}休市）`;
    } else {
      calendarStatus = `中国交易时段运行中（${bj.dateStr} 09:30~15:00）`;
    }

    const nqFut = macro["hf_NQ"] || { price: 0, pct: quotes["sh513100"]?.pct || 0 };
    const esFut = macro["hf_ES"] || { price: 0, pct: quotes["sh513500"]?.pct || 0 };
    const usInxQ = quotes["us.INX"] || quotes["usINX"] || { price: 0, pct: 0 };
    const usNdxQ = quotes["us.IXIC"] || quotes["usNDX"] || { price: 0, pct: 0 };
    const usdcny = quotes["whUSDCNY"] || { price: macro["fx_susdcnh"]?.price || 7.0, pct: macro["fx_susdcnh"]?.pct || 0 };
    const cjdlQ = quotes["sh600900"] || {};

    // 7只基金自适应模型核对与参数校准
    const estModel = loadMergedEstModel(model);
    let estModelChanged = false;
    const jinxinLive = estFund("a_jinxin");
    const penghuaLive = estFund("a_penghua");
    const yfdLive = estFund("a_yifangda_bond");
    const usInxDt = String(usInxQ.time || "").split(" ")[0];
    const spRawEst = Number((0.55 * Number(esFut.pct || 0) + 0.45 * Number(usInxQ.pct || 0)).toFixed(2));
    const nqRawEst = Number((0.55 * Number(nqFut.pct || 0) + 0.45 * Number(usNdxQ.pct || 0)).toFixed(2));
    const spLive = {
      prev_close_pct: Number(usInxQ.pct || 0),
      futures_pct: Number(esFut.pct || 0),
      est_pct: spRawEst,
    };
    const nqLive = {
      prev_close_pct: Number(usNdxQ.pct || 0),
      futures_pct: Number(nqFut.pct || 0),
      est_pct: nqRawEst,
    };
    const fundLiveMap = {
      a_hongli50: hl50Live,
      a_jinxin: jinxinLive,
      a_guokai_bond: gkLive,
      a_penghua: penghuaLive,
      a_yifangda_bond: yfdLive,
      us_sp500: spLive,
      us_ndx100: nqLive,
    };
    const refDateA = shDateStr || bj.dateStr;
    const refDateUs = usInxDt || bj.dateStr;
    const bondRefPct = Number(etf511260.price || 0) > 0 ? bond10yPct : bondEtfPct;

    for (const [fk, liveObj] of Object.entries(fundLiveMap)) {
      const rawE = Number(liveObj.est_pct || 0);
      const calE = applyEstCalibration(estModel.assets[fk], fk, rawE, hs300Pct);
      const jjQ = quotes[FUND_JJ_MAP[fk]] || {};
      const actPct = jjQ.nav_date ? jjQ.pct : null;
      const actDt = String(jjQ.nav_date || "");
      const refDt = fk.startsWith("us_") ? refDateUs : refDateA;
      const out = reconcileAndTuneEstModel(estModel, fk, refDt, rawE, calE, hs300Pct, bondRefPct, actPct, actDt);
      if (out.changed) estModelChanged = true;
      Object.assign(liveObj, out.res);
    }
    if (estModelChanged) saveEstModelLocal(estModel);

    const cjdlPct = Number(Number(cjdlQ.pct || 0).toFixed(2));
    const cjdlClosedToday = shDateStr === bj.dateStr && !tradingWindowOpen;
    const cjdlLive = {
      price: Number(cjdlQ.price || model.assets_meta?.a_cjdl?.last_price || 0),
      prev_close: Number(cjdlQ.prev_close || 0),
      est_pct: cjdlPct,
      raw_est_pct: cjdlPct,
      actual_pct: cjdlClosedToday ? cjdlPct : null,
      actual_nav_date: shDateStr,
      actual_is_today: cjdlClosedToday,
      est_error: cjdlClosedToday ? 0.0 : null,
      cal_beta: 1.0,
      cal_hs300_adj: 0.0,
      cal_alpha: 0.0,
      cal_mae: 0.0,
      cal_sample_count: 0,
      cal_tuned_today: false,
      cal_note: "",
    };

    return {
      fetched_at: bj.fullStr,
      a_quote_date: shDateStr,
      is_weekend: bj.isWeekend,
      a_market_open_today: aMarketOpenToday,
      in_trading_window: inTradingWindow,
      trading_window_open: tradingWindowOpen,
      closed_reason: closedReason,
      us_market_open_tonight: usOpenTonight,
      us_holiday_reason: usHolidayReason,
      calendar_status: calendarStatus,
      usdcny,
      us_futures: { hf_NQ: nqFut, hf_ES: esFut },
      today_news: newsList || [],
      benchmarks: {
        sh000300: hs300,
        sh515450: etf515450,
        sh511260: etf511260,
        sh511010: bondEtf,
        usINX: usInxQ,
        usNDX: usNdxQ,
        hf_NQ: nqFut,
        hf_ES: esFut,
        sh513100: quotes["sh513100"] || { price: 0, pct: 0 },
        sh513500: quotes["sh513500"] || { price: 0, pct: 0 },
      },
      assets_live: {
        a_hongli50: hl50Live,
        a_jinxin: jinxinLive,
        a_guokai_bond: gkLive,
        a_penghua: penghuaLive,
        a_yifangda_bond: yfdLive,
        a_cjdl: cjdlLive,
        us_sp500: spLive,
        us_ndx100: nqLive,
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

  function _clamp(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
  }

  function analyzeNewsMacroPulse(todayNews) {
    const items = (todayNews || []).slice(0, 80);
    const posKws = ["降息", "降准", "宽松", "刺激", "财政发力", "超预期", "回购", "分红", "增持", "净流入", "利好", "高股息", "创历史新高"];
    const negKws = ["加息", "鹰派", "关税", "贸易战", "制裁", "暴跌", "熔断", "衰退", "通胀反弹", "违约", "地缘冲突", "避险", "跌停", "下调评级"];
    let posHits = 0, negHits = 0;
    const matched = [];
    for (const it of items) {
      const txt = String(it.full_text || it.text || "");
      if (!txt) continue;
      const w = it.is_focus ? 1.5 : 1.0;
      for (const kw of posKws) {
        if (txt.includes(kw)) {
          posHits += w;
          if (!matched.includes(kw) && matched.length < 4) matched.push(kw);
        }
      }
      for (const kw of negKws) {
        if (txt.includes(kw)) {
          negHits += w;
          if (!matched.includes(kw) && matched.length < 4) matched.push(kw);
        }
      }
    }
    const tot = posHits + negHits;
    const raw = tot > 0 ? (posHits - negHits) / Math.max(6.0, tot) : 0.0;
    const score = Number(_clamp(raw, -1.0, 1.0).toFixed(3));
    const label = score >= 0.18 ? "偏暖宽松" : score <= -0.18 ? "避险升温" : "中性均衡";
    return { score, label, keywords: matched.slice(0, 3), pos_hits: posHits, neg_hits: negHits };
  }

  function computeDynamicTargetWeights(model, indLatest, usdcnyPrice, newsPulse) {
    const order = model.asset_order || Object.keys(model.assets_meta);
    const metaAssets = model.assets_meta || {};
    const dyn = {};
    for (const k of order) dyn[k] = Number(metaAssets[k]?.target_total || 0);

    const eqVals = [];
    for (const k of EQUITY_KEYS) {
      if (!(k in dyn)) continue;
      const il = indLatest[k] || {};
      const vp = Number(il.val_pct ?? 50);
      const dd60 = Number(il.dd60 ?? 0);
      eqVals.push(vp);
      let delta = 0;
      if (vp < 25) delta = dd60 <= -10 ? 0.030 : 0.024;
      else if (vp < 40) delta = 0.012;
      else if (vp > 82) delta = -0.028;
      else if (vp > 70) delta = -0.016;
      if (k === "us_sp500" || k === "us_ndx100") {
        if (usdcnyPrice < 7.05) delta += 0.008;
        else if (usdcnyPrice > 7.25) delta -= 0.010;
      }
      dyn[k] = Math.max(0.04, dyn[k] + delta);
    }

    const avgEqVal = eqVals.length ? eqVals.reduce((a, b) => a + b, 0) / eqVals.length : 50;
    const nScore = Number(newsPulse.score || 0);
    let macroEqShift = 0;
    let macroMode = `快讯${newsPulse.label || "中性均衡"}`;
    if (nScore <= -0.2 && avgEqVal < 35) {
      macroEqShift = 0.018;
      macroMode = "恐慌低估逆向加配";
    } else {
      macroEqShift = _clamp(nScore * 0.022, -0.022, 0.022);
    }
    const perEqShift = macroEqShift / EQUITY_KEYS.length;
    for (const k of EQUITY_KEYS) {
      if (k in dyn) dyn[k] = Math.max(0.04, dyn[k] + perEqShift);
    }

    let eqSum = EQUITY_KEYS.reduce((s, k) => s + (dyn[k] || 0), 0);
    const clampedEqSum = _clamp(eqSum, 0.35, 0.65);
    if (eqSum > 1e-6) {
      const scEq = clampedEqSum / eqSum;
      for (const k of EQUITY_KEYS) {
        if (k in dyn) dyn[k] = Math.max(0.035, dyn[k] * scEq);
      }
    }
    eqSum = EQUITY_KEYS.reduce((s, k) => s + (dyn[k] || 0), 0);

    const bondTargetSum = Math.max(0.35, 1.0 - eqSum);
    const gkVp = Number(indLatest.a_guokai_bond?.val_pct ?? 50);
    const baseBondSum = BOND_KEYS.reduce((s, k) => s + Number(metaAssets[k]?.target_total || 0), 0) || 0.5;
    for (const k of BOND_KEYS) {
      dyn[k] = (Number(metaAssets[k]?.target_total || 0) / baseBondSum) * bondTargetSum;
    }
    if (gkVp > 82) {
      const sh = Math.min(0.045, dyn.a_guokai_bond * 0.20);
      dyn.a_guokai_bond -= sh;
      dyn.a_penghua += sh * 0.55;
      dyn.a_yifangda_bond += sh * 0.45;
    } else if (gkVp < 35) {
      const sh = Math.min(0.035, dyn.a_penghua * 0.25);
      dyn.a_guokai_bond += sh;
      dyn.a_penghua -= sh * 0.60;
      dyn.a_yifangda_bond -= sh * 0.40;
    }

    const tot = order.reduce((s, k) => s + (dyn[k] || 0), 0) || 1.0;
    const weights = {};
    let wSum = 0;
    for (const k of order) {
      weights[k] = Number((dyn[k] / tot).toFixed(4));
      wSum += weights[k];
    }
    const diff = Number((1.0 - wSum).toFixed(4));
    if (Math.abs(diff) > 0) {
      const maxK = order.reduce((a, b) => (weights[a] >= weights[b] ? a : b));
      weights[maxK] = Number((weights[maxK] + diff).toFixed(4));
    }

    const sub_weights = {};
    for (const k of order) {
      const bt = Number(metaAssets[k]?.target_total || 0);
      const longShare = bt > 0 ? Number(metaAssets[k]?.target_long || 0) / bt : 1.0;
      const wTot = weights[k];
      const wLong = Number((wTot * longShare).toFixed(4));
      sub_weights[k] = { total: wTot, long: wLong, short: Number(Math.max(0, wTot - wLong).toFixed(4)) };
    }

    const usPct = Number((((weights.us_sp500 || 0) + (weights.us_ndx100 || 0)) * 100).toFixed(1));
    const aDivPct = Number((((weights.a_hongli50 || 0) + (weights.a_jinxin || 0) + (weights.a_cjdl || 0)) * 100).toFixed(1));
    const aFixedPct = Number((((weights.a_guokai_bond || 0) + (weights.a_penghua || 0) + (weights.a_yifangda_bond || 0)) * 100).toFixed(1));
    const eqPct = Number((usPct + aDivPct).toFixed(1));
    const eqShift = Number((eqPct - 50.0).toFixed(1));
    const kwStr = newsPulse.keywords?.length ? newsPulse.keywords.join(" / ") : "常态均衡";
    const shiftTxt = eqShift >= 1.5 ? `偏进攻 +${eqShift}%` : eqShift <= -1.5 ? `偏防御 ${eqShift}%` : "围绕50/50均衡呼吸";

    return {
      weights,
      sub_weights,
      regime: {
        us_pct: usPct,
        a_div_pct: aDivPct,
        a_fixed_pct: aFixedPct,
        eq_pct: eqPct,
        bond_pct: aFixedPct,
        eq_shift_vs_50: eqShift,
        news_label: newsPulse.label || "中性均衡",
        news_score: newsPulse.score || 0,
        news_keywords: newsPulse.keywords || [],
        bond_temp_pct: Number(gkVp.toFixed(1)),
        summary_text: `今日动态目标：美股 ${usPct}% ＋ A股红利 ${aDivPct}% ＋ 固收 ${aFixedPct}%（股债 ${eqPct}/${aFixedPct}，较中枢${shiftTxt}｜${macroMode}：${kwStr}）`,
      },
    };
  }

  function _calcFreeShortAmounts(vault, model, todayStr) {
    const order = model.asset_order || Object.keys(model.assets_meta);
    const metaAssets = model.assets_meta || {};
    const vAssets = vault.assets || {};
    const lots = vault.short_lots || [];
    const todayMs = Date.parse(todayStr + "T00:00:00Z");
    const locked = {};
    for (const lot of lots) {
      const k = lot.asset_key;
      const amt = Number(lot.amount || 0);
      if (!k || amt <= 0) continue;
      const freeDays = Number(lot.free_days ?? metaAssets[k]?.fee_rules?.short_redeem_free_days ?? 7);
      const lotMs = Date.parse(String(lot.date || todayStr).slice(0, 10) + "T00:00:00Z");
      if (!isNaN(todayMs) && !isNaN(lotMs) && (todayMs - lotMs) / 86400000 < freeDays) {
        locked[k] = (locked[k] || 0) + amt;
      }
    }
    const out = {};
    for (const k of order) {
      const sa = Number(vAssets[k]?.short_amount || 0);
      out[k] = Number(Math.max(0, sa - (locked[k] || 0)).toFixed(2));
    }
    return out;
  }

  function _splitAFundLongShort(totalAmt, m) {
    if (totalAmt < 10) return [0, 0];
    if (totalAmt < 60 || Number(m.short_gap_pct || 0) <= 0) return [totalAmt, 0];
    const bShort = _roundStep10(totalAmt * 0.30);
    if (bShort < 20) return [totalAmt, 0];
    return [Math.max(0, totalAmt - bShort), bShort];
  }

  function computeDailyPlan(vault, model, snap) {
    const order = model.asset_order || Object.keys(model.assets_meta);
    const metaAssets = model.assets_meta || {};
    const vAssets = vault.assets || {};
    const liveAssets = snap.assets_live || {};
    const usdcnyPrice = Number(snap.usdcny?.price || 7.0);
    const cashPool = vault.cash_pool || { dca_cash_remaining: 43500, cjdl_cash_remaining: 11500 };
    const dcaCashRem = Number(cashPool.dca_cash_remaining ?? 43500);
    const cjdlCashRem = Number(cashPool.cjdl_cash_remaining ?? 11500);

    // 1. 盘中实时投影指标 + 动态呼吸目标配比
    const isOpen = Boolean(snap.a_market_open_today);
    const indLatest = {};
    for (const k of order) {
      const ma = metaAssets[k] || {};
      const liveInfo = liveAssets[k] || {};
      let effPct = Number(liveInfo.est_pct || 0);
      if ((k === "us_sp500" || k === "us_ndx100") && liveInfo.est_pct === undefined) {
        const fp = Number(liveInfo.futures_pct ?? 0);
        const pp = Number(liveInfo.prev_close_pct ?? 0);
        effPct = Number((0.55 * fp + 0.45 * pp).toFixed(2));
      }
      const lastPx = Number(ma.last_price || 1);
      const projPx = isOpen && lastPx > 0 ? lastPx * (1.0 + effPct / 100.0) : lastPx;
      const ma20 = Number(ma.ma20 || projPx);
      const high20 = Math.max(Number(ma.high20 || projPx), projPx);
      const high60 = Math.max(Number(ma.high60 || projPx), projPx);
      const high250 = Math.max(Number(ma.high250 || projPx), projPx);
      const valShift = isOpen ? _clamp(effPct * 1.8, -10, 10) : 0;
      const valPct = Number(_clamp(Number(ma.val_pct ?? 50) + valShift, 0, 100).toFixed(1));
      indLatest[k] = {
        eff_pct: effPct,
        proj_px: projPx,
        val_pct: valPct,
        val_max15: Math.max(Number(ma.val_pct_max15 ?? valPct), valPct),
        rsi14: Number(_clamp(Number(ma.rsi14 ?? 50) + (isOpen ? effPct * 2.2 : 0), 5, 95).toFixed(1)),
        rsi_max15: Number(ma.rsi_max15 ?? 50),
        dd20: Number(((projPx / high20 - 1.0) * 100.0).toFixed(2)),
        dd60: Number(((projPx / high60 - 1.0) * 100.0).toFixed(2)),
        dd250: Number(((projPx / high250 - 1.0) * 100.0).toFixed(2)),
        vol14_pct: Number(ma.vol14_pct ?? 1.0),
        below_ma20: projPx < ma20,
      };
    }

    const newsPulse = analyzeNewsMacroPulse(snap.today_news);
    const dynPack = computeDynamicTargetWeights(model, indLatest, usdcnyPrice, newsPulse);
    const dynWeights = dynPack.weights;
    const dynSubWeights = dynPack.sub_weights;
    const dynamicRegime = dynPack.regime;

    let totalValue = 0;
    for (const k of order) {
      const va = vAssets[k] || {};
      totalValue += Number(va.long_amount || 0) + Number(va.short_amount || 0);
    }
    const safeTotal = Math.max(totalValue, 1.0);
    const bjToday = getBeijingNow().dateStr;
    const freeShortMap = _calcFreeShortAmounts(vault, model, bjToday);

    const assetMetrics = {};
    for (const k of order) {
      const ma = metaAssets[k] || {};
      const va = vAssets[k] || {};
      const il = indLatest[k];

      const longAmt = Number(va.long_amount || 0);
      const shortAmt = Number(va.short_amount || 0);
      const curVal = longAmt + shortAmt;
      const curW = curVal / safeTotal;
      const optW = Number(dynWeights[k] || 0);
      const longOptW = Number(dynSubWeights[k]?.long || 0);
      const shortOptW = Number(dynSubWeights[k]?.short || 0);
      const longGapPct = Number(((longOptW - longAmt / safeTotal) * 100.0).toFixed(2));
      const shortGapPct = Number(((shortOptW - shortAmt / safeTotal) * 100.0).toFixed(2));

      const dayPct = il.eff_pct;
      const valPct = il.val_pct;
      const valMax15 = il.val_max15;
      const rsi14 = il.rsi14;
      const rsiMax15 = il.rsi_max15;
      const dd20 = il.dd20;
      const dd60 = il.dd60;
      const dd250 = il.dd250;
      const vol14Pct = il.vol14_pct;
      const belowMa20 = il.below_ma20;
      const lamp = _lampFromPct(valPct);

      const isEquity = EQUITY_KEYS.includes(k);
      const isBigBubble = valMax15 >= 90 || rsiMax15 >= 78;
      const dropThresh = Math.max(3.0, 2.0 * vol14Pct);
      const isTrendBroken = belowMa20 && dd20 <= -dropThresh;
      const freeShortAmt = freeShortMap[k] || 0;

      let action = "HOLD";
      let sellShortAmt = 0;
      let sellRatioPct = 0;
      const signalReasons = [];

      if (isEquity && k !== "a_cjdl" && freeShortAmt >= 200 && isBigBubble && isTrendBroken) {
        action = "SELL";
        sellRatioPct = valMax15 >= 95 ? 50.0 : 35.0;
        const rawSell = _roundStep10(shortAmt * (sellRatioPct / 100.0));
        sellShortAmt = Math.min(rawSell, _roundStep10(freeShortAmt));
        if (sellShortAmt >= 100) {
          signalReasons.push(
            `近15日冲入 ${valMax15}% 大周期泡沫区后跌破20日均线（20日回撤 ${dd20}%），仅卖出已满期免赎回费波段仓 ¥${Math.round(sellShortAmt).toLocaleString("zh-CN")}（转入110018债基B蓄水），A类底仓锁死不动。`
          );
        } else {
          action = "HOLD_WAIT";
          sellShortAmt = 0;
          signalReasons.push("触发泡沫警戒，但波段仓尚未满免赎回费期，暂持有避开1.5%惩罚手续费。");
        }
      } else if (isEquity && (valPct >= 76 || rsi14 >= 72)) {
        action = "HOLD_WAIT";
        signalReasons.push(`阶段估值偏高（${valPct}% 分位 / RSI ${rsi14}），停止追高定投、持有待涨防卖飞。`);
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
        const lotCost100 = Number((livePx * 100).toFixed(2));
        let suggestedLots = 0;
        let hitZone = false;
        if (livePx > 0 && livePx <= deepTrig && cjdlCashRem >= lotCost100 * 2) {
          suggestedLots = 2;
          hitZone = true;
        } else if (livePx > 0 && livePx <= buyTrig && cjdlCashRem >= lotCost100) {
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
          lot_cost_100: lotCost100,
          div_yield_pct: divYield,
          hit_zone: hitZone,
          cjdl_cash_remaining: Number(cjdlCashRem.toFixed(2)),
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
        free_short_amount: freeShortAmt,
        cur_weight_pct: Number((curW * 100.0).toFixed(2)),
        opt_weight_pct: Number((optW * 100.0).toFixed(1)),
        long_opt_pct: Number((longOptW * 100.0).toFixed(1)),
        short_opt_pct: Number((shortOptW * 100.0).toFixed(1)),
        long_gap_pct: longGapPct,
        short_gap_pct: shortGapPct,
        day_pct: Number(dayPct.toFixed(2)),
        est_pct: Number(Number(liveAssets[k]?.est_pct ?? dayPct).toFixed(2)),
        raw_est_pct: Number(Number(liveAssets[k]?.raw_est_pct ?? dayPct).toFixed(2)),
        actual_pct: liveAssets[k]?.actual_pct ?? null,
        actual_nav_date: String(liveAssets[k]?.actual_nav_date || ""),
        actual_is_today: Boolean(liveAssets[k]?.actual_is_today),
        est_error: liveAssets[k]?.est_error ?? null,
        cal_beta: Number(Number(liveAssets[k]?.cal_beta ?? 1.0).toFixed(2)),
        cal_alpha: Number(Number(liveAssets[k]?.cal_alpha ?? 0.0).toFixed(2)),
        cal_mae: Number(Number(liveAssets[k]?.cal_mae ?? 0.0).toFixed(2)),
        cal_sample_count: Number(liveAssets[k]?.cal_sample_count || 0),
        cal_tuned_today: Boolean(liveAssets[k]?.cal_tuned_today),
        cal_note: String(liveAssets[k]?.cal_note || ""),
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
        intraday_tag: "",
        split_plan_text: "",
        cjdl_extra: cjdlExtra,
      };
    }

    const usOpenTonight = snap.us_market_open_tonight !== false;
    const usHolidayReason = String(snap.us_holiday_reason || "");
    const bm = snap.benchmarks || {};
    const hs300Pct = Number(bm.sh000300?.pct || 0);
    const esFutPct = Number(snap.us_futures?.hf_ES?.pct || 0);
    const nqFutPct = Number(snap.us_futures?.hf_NQ?.pct || 0);

    const canTradeNow = snap.trading_window_open !== undefined ? Boolean(snap.trading_window_open) : isOpen;
    const closedReason = String(snap.closed_reason || (!isOpen ? "休市" : "已收盘"));

    if (!canTradeNow) {
      const splitClosed =
        closedReason === "未开盘"
          ? "盘前未开盘 · 09:30 开盘后生成建议（¥0）"
          : `当前${closedReason} · 仅交易日 09:30~15:00 有效（¥0）`;
      const closedDecisions = order.map((k) => ({
        ...assetMetrics[k],
        action: "MARKET_CLOSED",
        buy_long_amount: 0,
        buy_short_amount: 0,
        buy_amount: 0,
        sell_short_amount: 0,
        sell_amount: 0,
        sell_ratio_pct: 0,
        long_action_text: `${closedReason} ¥0`,
        short_action_text: `${closedReason} ¥0`,
        split_plan_text: splitClosed,
        intraday_tag: "",
        fee_tip: "仅在中国交易日 09:30~15:00 基金可当日净值成交窗口内生成买入指令。",
        signal_reasons: [`当前处于${closedReason}时段，不做隔日或盘外买入建议（¥0）。`],
      }));
      const ce = assetMetrics["a_cjdl"].cjdl_extra;
      const closedSummary = [
        `⏸️ ${snap.calendar_status}。今日建议总买入 ¥0、卖出 ¥0。`,
        dynamicRegime.summary_text,
        `长江电力（600900）参考触发价：≤ ¥${ce.buy_trigger_price.toFixed(2)} 买 1 手 / ≤ ¥${ce.deep_buy_trigger_price.toFixed(2)} 买 2 手（最新 ¥${ce.live_price.toFixed(2)}｜狙击池 ¥${Math.round(cjdlCashRem).toLocaleString("zh-CN")}）。`,
      ];
      return {
        generated_at: snap.fetched_at,
        window_label: "09:30~15:00",
        calendar_status: snap.calendar_status,
        a_market_open_today: isOpen,
        trading_window_open: false,
        closed_reason: closedReason,
        us_market_open_tonight: usOpenTonight,
        us_holiday_reason: usHolidayReason,
        total_portfolio_value: Number(totalValue.toFixed(2)),
        total_buy_today: 0,
        total_buy_long: 0,
        total_buy_short: 0,
        total_sell_today: 0,
        dynamic_regime: dynamicRegime,
        cash_pool: {
          dca_cash_remaining: Number(dcaCashRem.toFixed(2)),
          cjdl_cash_remaining: Number(cjdlCashRem.toFixed(2)),
          total_cash_remaining: Number((dcaCashRem + cjdlCashRem).toFixed(2)),
        },
        executive_summary: closedSummary,
        decisions: closedDecisions,
        benchmarks: bm,
        us_futures: snap.us_futures,
        today_news: snap.today_news,
        usdcny: snap.usdcny,
      };
    }

    // 5A. A股 5 只基金智能预算（常温 <= 200；急跌 <= 280）+ 精选前 2 只
    const hl50Pct = assetMetrics["a_hongli50"]?.day_pct ?? 0;
    const minAMktPct = Math.min(hs300Pct, hl50Pct);
    const isADip = minAMktPct <= -1.5;
    let aCap = isADip ? 280 : 200;
    let rawABudget = isADip ? 240 + _roundStep10((-minAMktPct - 1.5) * 40) : 160 + _roundStep10(-hs300Pct * 50);
    if (!isADip && hs300Pct >= 1.2) rawABudget = Math.min(rawABudget, 80);
    if (dcaCashRem < 5000) aCap = Math.min(aCap, 120);
    if (dcaCashRem < 100) aCap = 0;
    const aBudget = _clamp(_roundStep10(rawABudget), 0, aCap);

    const aScores = {};
    const aSkipReasons = {};
    const jinxinW = assetMetrics["a_jinxin"]?.cur_weight_pct ?? 0;
    for (const ak of A_FUND_KEYS) {
      const m = assetMetrics[ak];
      if (!m) continue;
      if (m.action === "SELL" || m.action === "HOLD_WAIT") {
        aSkipReasons[ak] = m.signal_reasons[0] || "暂不买入";
        continue;
      }
      const dp = m.day_pct;
      const vp = m.val_pct;
      const gap = Math.max(0, m.opt_weight_pct - m.cur_weight_pct);
      if (ak === "a_jinxin" && jinxinW > 35.0) {
        if (!(dp <= -1.2 && vp < 42.0)) {
          aSkipReasons[ak] = `当前占比达 ${jinxinW.toFixed(1)}%，优先补齐国开长债/红利50，7.54万底仓锁死不动`;
          continue;
        }
      }
      const isBond = BOND_KEYS.includes(ak);
      if ((!isBond && dp >= 0.80) || (isBond && dp >= 0.25)) {
        aSkipReasons[ak] = `今日预估上涨 ${dp >= 0 ? "+" : ""}${dp.toFixed(2)}%（性价比走低），今日不追高`;
        continue;
      }
      const sc = isBond
        ? gap * 1.45 + (-dp) * 55.0 + Math.max(0, 55.0 - vp) * 0.22
        : gap * 1.40 + (-dp) * 20.0 + Math.max(0, 60.0 - vp) * 0.25;
      if (sc > 0.5) aScores[ak] = sc;
      else aSkipReasons[ak] = "今日缺口与折扣有限，优先把预算留给更具性价比的标的";
    }

    const rankedA = Object.entries(aScores).sort((a, b) => b[1] - a[1]).slice(0, 2);
    const aAllocMap = {};
    if (rankedA.length === 1 && aBudget >= 20) {
      const [k1] = rankedA[0];
      aAllocMap[k1] = _splitAFundLongShort(aBudget, assetMetrics[k1]);
    } else if (rankedA.length >= 2 && aBudget >= 20) {
      const [[k1, s1], [k2, s2]] = rankedA;
      const r1 = _clamp(s1 / Math.max(s1 + s2, 1e-6), 0.35, 0.65);
      const amt1 = _clamp(_roundStep10(aBudget * r1), 10, aBudget - 10);
      const amt2 = Math.max(0, aBudget - amt1);
      aAllocMap[k1] = _splitAFundLongShort(amt1, assetMetrics[k1]);
      if (amt2 >= 10) aAllocMap[k2] = _splitAFundLongShort(amt2, assetMetrics[k2]);
    }

    // 5B. 组装全部 8 核卡片
    const decisions = [];
    let totalBuyLong = 0;
    let totalBuyShort = 0;
    let totalSell = 0;
    let cjdlNote = "";
    const newsAdj = newsPulse.score >= 0.25 || (newsPulse.score <= -0.2 && dynamicRegime.eq_shift_vs_50 > 0) ? 10 : newsPulse.score <= -0.3 ? -10 : 0;
    const fxAdj = usdcnyPrice > 7.25 ? -10 : usdcnyPrice < 7.05 ? 10 : 0;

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
          short_action_text: `🔴 卖出 ${cfg.short_code || "C类"} ¥${Math.round(sAmt).toLocaleString("zh-CN")} (-${m.sell_ratio_pct.toFixed(0)}%)`,
          split_plan_text: `🔴 赎回免手续费波段仓 ¥${Math.round(sAmt).toLocaleString("zh-CN")} → 转入 110018 债基B 蓄水`,
          intraday_tag: "",
          fee_tip: "仅卖出已满期免赎回费波段仓，资金转入 110018 债基B备用，A类底仓不动。",
        });
        continue;
      }
      if (m.action === "HOLD_WAIT") {
        if (k === "a_cjdl" && m.cjdl_extra) cjdlNote = `现价 ¥${m.cjdl_extra.live_price.toFixed(2)} 偏热，不追高`;
        decisions.push({
          ...m,
          buy_long_amount: 0,
          buy_short_amount: 0,
          buy_amount: 0,
          long_action_text: "偏热停投（¥0）",
          short_action_text: "持有待涨（¥0）",
          split_plan_text: "🟡 估值偏热停投（¥0），持有待涨不追高",
          intraday_tag: "",
          fee_tip: "当前处于偏热区间但未破位，停止追高买入、继续持有防卖飞。",
        });
        continue;
      }

      if (k === "a_cjdl") {
        const ce = m.cjdl_extra;
        let buyLong = 0;
        let longTxt = "未到触发价 · 今日 ¥0";
        let splitTxt = `👀 等待买点（触发价 ≤ ¥${ce.buy_trigger_price.toFixed(2)}｜狙击池 ¥${Math.round(cjdlCashRem).toLocaleString("zh-CN")}）`;
        let intradayTag = "";
        const reasons = [];
        if (ce.hit_zone && ce.suggested_lots > 0) {
          buyLong = Math.round(ce.suggested_buy_cost);
          m.action = "BUY";
          reasons.push(`实时股价 ¥${ce.live_price.toFixed(2)} 触及触发价 ¥${ce.buy_trigger_price.toFixed(2)}（动态股息率 ${ce.div_yield_pct}%）`);
          longTxt = `🟢 买入 ${ce.suggested_lots} 手（${ce.suggested_shares}股 ≈ ¥${buyLong.toLocaleString("zh-CN")}）`;
          splitTxt = `⚡ 证券账户买 ${ce.suggested_lots} 手（${ce.suggested_shares}股 ≈ ¥${buyLong.toLocaleString("zh-CN")}，从狙击池扣除）`;
          intradayTag = "";
          cjdlNote = `⚡ 已触达买点，建议买入 ${ce.suggested_lots} 手（约 ¥${buyLong.toLocaleString("zh-CN")}）`;
        } else {
          m.action = "HOLD";
          reasons.push(`当前股价 ¥${ce.live_price.toFixed(2)} 未跌破触发价 ¥${ce.buy_trigger_price.toFixed(2)}（差 ${ce.gap_to_buy_pct >= 0 ? "+" : ""}${ce.gap_to_buy_pct.toFixed(2)}%）`);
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
          split_plan_text: splitTxt,
          intraday_tag: intradayTag,
          fee_tip: "个股不占每日基金预算，触价买整手（100股起）。",
          signal_reasons: reasons,
        });
        continue;
      }

      if (A_FUND_KEYS.includes(k)) {
        const [buyLong, buyShort] = aAllocMap[k] || [0, 0];
        const buyTot = buyLong + buyShort;
        const dp = m.day_pct;
        const reasons = [];
        let splitTxt, intradayTag, longTxt, shortTxt;
        if (buyTot > 0) {
          m.action = "BUY";
          reasons.push(`8核智选精选（预算池 ¥${aBudget}｜占比 ${m.cur_weight_pct}%→动态目标 ${m.opt_weight_pct}%｜预估 ${dp >= 0 ? "+" : ""}${dp.toFixed(2)}%）`);
          const sCls = k === "a_yifangda_bond" ? "B" : "C";
          const parts = [];
          if (buyLong > 0) parts.push(`${cfg.long_code}(A类) ¥${buyLong}`);
          if (buyShort > 0) parts.push(`${cfg.short_code}(${sCls}类) ¥${buyShort}`);
          splitTxt = `🎯 今日买入：${parts.join(" ＋ ")}`;
          intradayTag = "";
          longTxt = buyLong > 0 ? `🟢 买 ${cfg.long_code}(A) ¥${buyLong}` : "今日不买（¥0）";
          shortTxt = buyShort > 0 ? `🟢 买 ${cfg.short_code}(${sCls}) ¥${buyShort}` : "今日不买（¥0）";
        } else {
          m.action = "HOLD";
          reasons.push(aSkipReasons[k] || "今日优先把 A 股预算集中给更有性价比的 1~2 只标的，本基今日休整。");
          splitTxt = "⚪ 今日轮休不买（¥0，聚焦前 2 只更优标的）";
          intradayTag = "";
          longTxt = "今日不买（¥0）";
          shortTxt = "今日不买（¥0）";
        }
        totalBuyLong += buyLong;
        totalBuyShort += buyShort;
        decisions.push({
          ...m,
          buy_long_amount: buyLong,
          buy_short_amount: buyShort,
          buy_amount: buyTot,
          long_action_text: longTxt,
          short_action_text: shortTxt,
          split_plan_text: splitTxt,
          intraday_tag: intradayTag,
          fee_tip: cfg.fee_rules?.long_redeem_note || "15:00前按今日收盘净值成交，系统已自动聚焦最省心单品。",
          signal_reasons: reasons,
        });
        continue;
      }

      // 美股双核（标普500 & 纳指100）：4账户精准拆单 + 昨夜/期指双层实时调仓 + 休市门控
      if (!usOpenTonight) {
        m.action = "HOLD";
        decisions.push({
          ...m,
          buy_long_amount: 0,
          buy_short_amount: 0,
          buy_amount: 0,
          long_action_text: "美股休市（¥0）",
          short_action_text: "美股休市（¥0）",
          split_plan_text: `🇺🇸 今晚${usHolidayReason}休市 · QDII停申购 ¥0`,
          intraday_tag: "",
          fee_tip: "自动识别美股法定节假日，避免在 4 个 App 白操作下单失败。",
          signal_reasons: [`🇺🇸 今晚美股因【${usHolidayReason}】休市，今日美股买入 ¥0。`],
        });
        continue;
      }

      const effPct = m.day_pct;
      const valPct = m.val_pct;
      const futP = Number(liveAssets[k]?.futures_pct ?? effPct);
      const prevP = Number(liveAssets[k]?.prev_close_pct ?? 0);
      let baseAmt, totalUs, buyLong = 0, buyShort = 0, splitTxt, longTxt, shortTxt;

      if (k === "us_sp500") {
        baseAmt = 50;
        const delta = _roundStep10(-effPct * 35);
        const valAdj = valPct < 25 ? 20 : valPct < 40 ? 10 : valPct > 70 ? -20 : 0;
        totalUs = (effPct >= 1.2 && valPct >= 20) || valPct >= 76 || dcaCashRem < 100
          ? 0
          : _clamp(_roundStep10(baseAmt + delta + valAdj + fxAdj + newsAdj), 0, 80);
        if ((effPct <= -0.5 || valPct < 30) && totalUs >= 40) {
          buyLong = Math.min(40, Math.max(20, _roundStep10(totalUs * 0.6)));
          buyShort = Math.min(40, totalUs - buyLong);
        } else {
          buyLong = Math.min(40, totalUs);
          buyShort = Math.min(40, totalUs - buyLong);
        }
        const aCnt = Math.floor(buyLong / 10);
        const cCnt = Math.floor(buyShort / 10);
        const pts = [];
        if (aCnt > 0) pts.push(`摩根标普A(017641) ${aCnt}户×¥10=¥${buyLong}`);
        if (cCnt > 0) pts.push(`摩根标普C(019305) ${cCnt}户×¥10=¥${buyShort}`);
        splitTxt = pts.length ? `🎯 4账户拆单：${pts.join(" ＋ ")}` : "⚪ 今日暂停追高（4账户全 ¥0）";
        longTxt = buyLong > 0 ? `🟢 摩根A ${aCnt}户×¥10 = ¥${buyLong}` : "今日不买（¥0）";
        shortTxt = buyShort > 0 ? `🟢 摩根C ${cCnt}户×¥10 = ¥${buyShort}` : "今日不买（¥0）";
      } else {
        baseAmt = 70;
        const delta = _roundStep10(-effPct * 50);
        const valAdj = valPct < 25 ? 30 : valPct < 40 ? 10 : valPct > 70 ? -30 : 0;
        totalUs = (effPct >= 1.2 && valPct >= 20) || valPct >= 76 || dcaCashRem < 100
          ? 0
          : _clamp(_roundStep10(baseAmt + delta + valAdj + fxAdj + newsAdj), 0, 120);
        if ((effPct <= -0.5 || valPct < 30) && totalUs >= 60) {
          buyShort = Math.min(40, Math.max(20, _roundStep10(totalUs * 0.35)));
          buyLong = Math.min(80, totalUs - buyShort);
        } else {
          buyLong = Math.min(80, totalUs);
          buyShort = Math.min(40, totalUs - buyLong);
        }
        let southA = Math.min(40, _roundStep10(buyLong / 2.0));
        const guotaiA = Math.min(40, buyLong - southA);
        if (southA + guotaiA < buyLong) southA = Math.min(40, buyLong - guotaiA);
        const saCnt = Math.floor(southA / 10);
        const gtCnt = Math.floor(guotaiA / 10);
        const scCnt = Math.floor(buyShort / 10);
        const pts = [];
        if (saCnt > 0) pts.push(`南方纳指A(016452) ${saCnt}户×¥10=¥${southA}`);
        if (gtCnt > 0) pts.push(`国泰纳指(160213) ${gtCnt}户×¥10=¥${guotaiA}`);
        if (scCnt > 0) pts.push(`南方纳指C(016453) ${scCnt}户×¥10=¥${buyShort}`);
        splitTxt = pts.length ? `🎯 4账户拆单：${pts.join(" ＋ ")}` : "⚪ 今日暂停追高（4账户全 ¥0）";
        longTxt = buyLong > 0 ? `🟢 南方A ¥${southA} ＋ 国泰 ¥${guotaiA}` : "今日不买（¥0）";
        shortTxt = buyShort > 0 ? `🟢 南方C ${scCnt}户×¥10 = ¥${buyShort}` : "今日不买（¥0）";
      }

      const buyTot = buyLong + buyShort;
      const reasons = [];
      let intradayTag;
      if (buyTot > 0) {
        m.action = "BUY";
        intradayTag = "";
        reasons.push(`美股参考估值（昨夜收盘 ${prevP >= 0 ? "+" : ""}${prevP.toFixed(2)}% ＋ 期指 ${futP >= 0 ? "+" : ""}${futP.toFixed(2)}% → 综合 ${effPct >= 0 ? "+" : ""}${effPct.toFixed(2)}%｜分位 ${valPct}%｜汇率 ${usdcnyPrice.toFixed(2)}），按 4 账户限购拆单买入 A类 ¥${buyLong} / C类 ¥${buyShort}。`);
      } else {
        m.action = "HOLD";
        intradayTag = "";
        reasons.push(`美股综合参考 ${effPct >= 0 ? "+" : ""}${effPct.toFixed(2)}% 偏贵或处于 ${valPct}% 高位区，今日暂停追高。`);
      }

      totalBuyLong += buyLong;
      totalBuyShort += buyShort;
      decisions.push({
        ...m,
        buy_long_amount: buyLong,
        buy_short_amount: buyShort,
        buy_amount: buyTot,
        long_action_text: longTxt,
        short_action_text: shortTxt,
        split_plan_text: splitTxt,
        intraday_tag: intradayTag,
        fee_tip: "15:00前下单按今晚美股收盘成交；A类长拿15年，C类满7天0赎回费做波段。",
        signal_reasons: reasons,
      });
    }

    const totalBuy = Math.round(totalBuyLong + totalBuyShort);
    const buyItems = decisions.filter((d) => d.action === "BUY");
    const sellItems = decisions.filter((d) => d.action === "SELL");
    let verdict = "";
    if (totalBuy === 0 && totalSell === 0) {
      verdict = "今日市场估值偏贵且未触发大周期止盈，建议空手观望（买入 ¥0 / 卖出 ¥0）。";
    } else if (totalBuy === 0 && totalSell > 0) {
      verdict = `今日不新增买入（¥0），触发大周期止盈信号，建议卖出已满期 C/B 类波段仓合计 ¥${totalSell.toLocaleString("zh-CN")}。`;
    } else {
      const parts = buyItems.map((d) => `${d.name}(¥${d.buy_amount})`);
      verdict = `今日建议合计买入 ¥${totalBuy.toLocaleString("zh-CN")}（A类长期底仓 ¥${totalBuyLong.toLocaleString("zh-CN")} ＋ C/B类波段 ¥${totalBuyShort.toLocaleString("zh-CN")}）：${parts.join("、")}`;
    }

    const summaryLines = [
      verdict,
      dynamicRegime.summary_text,
      `8核有效持仓 ¥${totalValue.toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}（剩余定投子弹 ¥${Math.round(dcaCashRem).toLocaleString("zh-CN")}｜长电狙击池 ¥${Math.round(cjdlCashRem).toLocaleString("zh-CN")}）｜参考行情：沪深300 ${hs300Pct >= 0 ? "+" : ""}${hs300Pct.toFixed(2)}%、标普ES ${esFutPct >= 0 ? "+" : ""}${esFutPct.toFixed(2)}%、纳指NQ ${nqFutPct >= 0 ? "+" : ""}${nqFutPct.toFixed(2)}%、汇率 ${usdcnyPrice.toFixed(4)}。`,
    ];
    if (sellItems.length) {
      summaryLines.push(`🔴 大周期高点止盈：${sellItems.map((d) => `${d.name}(卖¥${d.sell_short_amount})`).join("、")} 破位触发止盈，建议赎回转入 110018 债基B。`);
    }
    if (cjdlNote) summaryLines.push(`⚡ 长江电力（600900）：${cjdlNote}。`);

    return {
      generated_at: snap.fetched_at,
      window_label: "09:30~15:00",
      calendar_status: snap.calendar_status,
      a_market_open_today: isOpen,
      trading_window_open: true,
      closed_reason: "",
      us_market_open_tonight: usOpenTonight,
      us_holiday_reason: usHolidayReason,
      total_portfolio_value: Number(totalValue.toFixed(2)),
      total_buy_today: totalBuy,
      total_buy_long: Math.round(totalBuyLong),
      total_buy_short: Math.round(totalBuyShort),
      total_sell_today: Math.round(totalSell),
      dynamic_regime: dynamicRegime,
      cash_pool: {
        dca_cash_remaining: Number(dcaCashRem.toFixed(2)),
        cjdl_cash_remaining: Number(cjdlCashRem.toFixed(2)),
        total_cash_remaining: Number((dcaCashRem + cjdlCashRem).toFixed(2)),
      },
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

  function computeReturnsReport(vault, model, snap, planOpt) {
    const order = model.asset_order || Object.keys(model.assets_meta);
    const metaAssets = model.assets_meta || {};
    const vAssets = vault.assets || {};
    const isOpen = Boolean(snap.a_market_open_today);
    const dynMap = Object.fromEntries((planOpt?.decisions || []).map((d) => [d.key, d.opt_weight_pct]));
    const dynReg = planOpt?.dynamic_regime || {};
    const dynSecTarget = {
      us_equity: dynReg.us_pct,
      a_dividend: dynReg.a_div_pct,
      a_fixed: dynReg.a_fixed_pct,
    };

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
        target_weight_pct: dynMap[k] !== undefined ? Number(dynMap[k]) : Number(((ma.target_total || 0) * 100.0).toFixed(1)),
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
        target_pct: dynSecTarget[sm.key] ?? sm.target_pct,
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
      ["sh515450", "红利低波50ETF", "008163实时锚"],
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
      "sh000300", "sh515450", "sh511260", "sh511010", "sh513100", "sh513500", "usINX", "usNDX", "whUSDCNY",
      "jj008163", "jj002849", "jj003376", "jj001122", "jj110017", "jj017641", "jj016452",
    ]);
    for (const group of Object.values(RADAR_SPECS)) {
      for (const [sym] of group) syms.add(sym);
    }
    const fMeta = model.funds_meta || {};
    for (const fk of ["a_hongli50", "a_jinxin", "a_penghua", "a_yifangda_bond"]) {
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
    const divPct = aIndices.find((x) => x.symbol === "sh515450")?.pct || 0;
    const bondPct = macroItems.find((x) => x.symbol === "sh511260")?.pct || 0;
    const nqPct = usIndices.find((x) => x.symbol === "us.IXIC")?.pct || 0;
    const nqFutPct = usIndices.find((x) => x.symbol === "hf_NQ")?.pct || 0;

    const pulseParts = [];
    if (kcPct - divPct <= -1.0) {
      pulseParts.push(`A股呈「红利防御占优、硬科技调整」分化（科创50 ${kcPct.toFixed(2)}% vs 红利低波50 ${divPct.toFixed(2)}%）`);
    } else if (kcPct - divPct >= 1.0) {
      pulseParts.push(`A股成长科技风格领涨（科创50 ${kcPct.toFixed(2)}% vs 上证 ${shPct.toFixed(2)}%）`);
    } else {
      pulseParts.push(`A股大盘与红利整体稳健波动（上证 ${shPct.toFixed(2)}%，红利低波50 ${divPct.toFixed(2)}%）`);
    }
    if (bondPct > 0 && shPct < 0) pulseParts.push(`十年国债ETF（+${bondPct.toFixed(2)}%）发挥股债跷跷板压舱石作用`);
    const usLead = Math.abs(nqFutPct) > 0.05 ? nqFutPct : nqPct;
    if (usLead >= 0.8) pulseParts.push(`美股科技算力情绪偏强（纳指方向 +${usLead.toFixed(2)}%）`);
    else if (usLead <= -0.8) pulseParts.push(`美股科技线承压回调（纳指方向 ${usLead.toFixed(2)}%），留意14:40 QDII定投节奏`);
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
