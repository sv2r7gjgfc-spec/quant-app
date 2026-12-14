(function () {
  "use strict";

  const LS_VAULT_KEY = "quant_pwa_vault_v8";
  const LS_BASELINE_KEY = "quant_pwa_baseline_v8";

  let marketModel = null;
  let encVault = null;
  let vaultData = null;
  let lastQuotes = {};
  let lastMacro = {};
  let lastNews = [];
  let lastPlan = null;
  let lastReturns = null;
  let lastRadar = null;

  let activeTabId = "tab-today";
  let newsFilterCat = "全部";
  let newsExpanded = false;
  let allTodayNews = null;
  let newsSearchQuery = "";
  let newsVisibleLimit = 80;
  let newsLoadingAll = false;
  let currentModalItem = null;
  let currentFilteredNews = [];
  let currentModalIdx = -1;
  let radarTimer = null;

  const charts = { curve: null, contrib: null, sector: null };

  function showToast(msg) {
    const el = document.getElementById("toast");
    el.textContent = msg;
    el.classList.add("show");
    setTimeout(() => el.classList.remove("show"), 3500);
  }

  function escapeHtml(s) {
    return String(s || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function fmtMoney(v) {
    return "¥" + Number(v || 0).toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  function fmtSignedMoney(v) {
    const n = Number(v || 0);
    return (n > 0 ? "+" : n < 0 ? "-" : "") + "¥" + Math.abs(n).toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  function fmtIntMoney(v) {
    return "¥" + Math.round(Number(v || 0)).toLocaleString("zh-CN");
  }

  function fmtPct(v) {
    const num = Number(v || 0);
    return (num >= 0 ? "+" : "") + num.toFixed(2) + "%";
  }

  function pctClass(v) {
    return Number(v || 0) >= 0 ? "pct-up" : "pct-down";
  }

  function updateClock() {
    const bj = QuantEngine.getBeijingNow();
    document.getElementById("live-clock").textContent = bj.timeStr;
    let label = "";
    if (bj.isWeekend) {
      label = "休市 · 周一 14:40";
    } else {
      const nowSec = bj.hh * 3600 + bj.mm * 60 + bj.ss;
      const targetSec = 14 * 3600 + 40 * 60;
      if (nowSec < targetSec) {
        const diff = targetSec - nowSec;
        const h = Math.floor(diff / 3600);
        const m = Math.floor((diff % 3600) / 60);
        const s = diff % 60;
        label = `${h}时${String(m).padStart(2, "0")}分${String(s).padStart(2, "0")}秒`;
      } else if (bj.hh === 14 && bj.mm >= 40) {
        label = "⚡ 黄金下单窗口 (15:00前)";
      } else {
        label = "今日已收盘";
      }
    }
    document.getElementById("countdown-1450").textContent = label;
  }
  setInterval(updateClock, 1000);
  updateClock();

  function resizeCharts() {
    Object.values(charts).forEach((inst) => {
      if (inst && typeof inst.resize === "function") inst.resize();
    });
  }
  window.addEventListener("resize", resizeCharts);

  function switchTab(tabId) {
    activeTabId = tabId;
    document.querySelectorAll(".tab-btn, .m-tab-btn").forEach((b) => {
      b.classList.toggle("active", b.dataset.tab === tabId);
    });
    document.querySelectorAll(".tab-panel").forEach((p) => {
      p.classList.toggle("active", p.id === tabId);
    });
    window.scrollTo({ top: 0, behavior: "instant" });

    if (tabId === "tab-returns" && lastReturns) {
      setTimeout(() => {
        renderReturnsCharts(lastReturns);
        resizeCharts();
      }, 40);
    }
  }

  document.querySelectorAll(".tab-btn, .m-tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => switchTab(btn.dataset.tab));
  });

  function saveVaultLocal() {
    if (!vaultData) return;
    try {
      if (document.getElementById("chk-auth-remember").checked || localStorage.getItem(LS_VAULT_KEY)) {
        localStorage.setItem(LS_VAULT_KEY, JSON.stringify(vaultData));
      }
    } catch (_) {}
  }

  function ensureVaultMigrated(v) {
    if (!v || !v.assets) return v;
    const defaults = ["a_hongli50", "a_guokai_bond"];
    for (const k of defaults) {
      if (!v.assets[k]) {
        v.assets[k] = { long_amount: 0, long_cost: 0, short_amount: 0, short_cost: 0, realized_profit: 0 };
      }
      if (v.initial_holdings_backup?.assets && !v.initial_holdings_backup.assets[k]) {
        v.initial_holdings_backup.assets[k] = { long_amount: 0, long_cost: 0, short_amount: 0, short_cost: 0, realized_profit: 0 };
      }
    }
    if (!v.cash_pool) {
      v.cash_pool = { dca_cash_total: 43500, dca_cash_remaining: 43500, cjdl_cash_total: 11500, cjdl_cash_remaining: 11500 };
    }
    if (!Array.isArray(v.short_lots)) v.short_lots = [];
    return v;
  }

  function renderAllFromCurrentState() {
    if (!vaultData || !marketModel) return;
    ensureVaultMigrated(vaultData);
    const snap = QuantEngine.computeLiveSnapshot(marketModel, lastQuotes, lastMacro, lastNews);
    QuantEngine.recordDailySnapshotInVault(vaultData, marketModel, snap);
    saveVaultLocal();

    lastPlan = QuantEngine.computeDailyPlan(vaultData, marketModel, snap);
    lastReturns = QuantEngine.computeReturnsReport(vaultData, marketModel, snap, lastPlan);
    const cjdlExtra = lastPlan.decisions.find((d) => d.key === "a_cjdl")?.cjdl_extra || {};
    lastRadar = QuantEngine.computeMarketRadar(marketModel, vaultData, lastQuotes, lastMacro, cjdlExtra);

    renderDashboard(lastPlan);
    renderMarketRadar(lastRadar);
    renderReturns(lastReturns);
    renderHoldingsEditor();
    document.getElementById("model-updated-line").innerHTML = `<strong>策略模型骨架更新：</strong>${escapeHtml(marketModel.updated_at || "--")}（技术均线日频自动刷新）`;
  }

  async function refreshAllLiveData(showNotice = false) {
    if (!vaultData || !marketModel) return;
    try {
      const syms = QuantEngine.getAllRequiredSymbols(marketModel, vaultData);
      const [quotes, macro, news] = await Promise.all([
        QuantEngine.fetchTencentQuotes(syms),
        QuantEngine.fetchEastmoneyMacro(),
        QuantEngine.fetchSinaNews(20),
      ]);
      if (quotes && Object.keys(quotes).length) {
        Object.assign(lastQuotes, quotes);
      }
      if (macro && Object.keys(macro).length) {
        for (const [mk, mv] of Object.entries(macro)) {
          if (mv && Number(mv.price || 0) > 0) lastMacro[mk] = mv;
        }
      }
      if (news && news.length) {
        lastNews = news;
        allTodayNews = null;
      }
      renderAllFromCurrentState();
      if (showNotice) showToast("已直连拉取最新实时行情！");
    } catch (e) {
      showToast("拉取实时行情遇到波动：" + e.message);
    }
  }

  /* ==================== TAB 1: 今日指令 + 可点击快讯 ==================== */
  function getActionBadge(action, closedReason) {
    if (action === "BUY") return `<span class="badge badge-BUY">🟢 建议买入</span>`;
    if (action === "SELL") return `<span class="badge badge-SELL">🔴 高点卖出</span>`;
    if (action === "HOLD_WAIT") return `<span class="badge badge-HOLD_WAIT">🟡 不追高观望</span>`;
    if (action === "MARKET_CLOSED") return `<span class="badge badge-MARKET_CLOSED">⏸️ ${escapeHtml(closedReason || "非交易时段")}无操作</span>`;
    return `<span class="badge badge-HOLD">⚪ 今日不买</span>`;
  }

  function renderDecisionCard(d, closedReason) {
    const estLabel = d.market === "US" ? "美股预估涨跌" : "今日预估涨跌";
    const actLabel = d.key === "a_cjdl" ? "收盘实际涨跌" : "晚间实际涨跌";
    const estVal = d.est_pct !== undefined && d.est_pct !== null ? Number(d.est_pct) : Number(d.day_pct || 0);
    const shortNavDt = d.actual_nav_date && d.actual_nav_date.length >= 10 ? d.actual_nav_date.slice(5) : (d.actual_nav_date || "");

    let actHtml = `<strong class="muted">待更新</strong><small class="m-sub">${d.key === "a_cjdl" ? "收盘确定" : "晚间公布"}</small>`;
    if (d.actual_is_today && d.actual_pct !== null && d.actual_pct !== undefined) {
      const actNum = Number(d.actual_pct);
      actHtml = `<strong class="${pctClass(actNum)}">${fmtPct(actNum)}</strong><small class="m-sub">${escapeHtml(shortNavDt || "今日")}已出</small>`;
    } else if (d.actual_pct !== null && d.actual_pct !== undefined && shortNavDt) {
      const prevNum = Number(d.actual_pct);
      const prevStr = (prevNum >= 0 ? "+" : "") + prevNum.toFixed(2) + "%";
      actHtml = `<strong class="muted">待更新</strong><small class="m-sub">上期${escapeHtml(shortNavDt)} ${prevStr}</small>`;
    }

    let calBarHtml = "";
    if (d.key !== "a_cjdl") {
      if (d.cal_tuned_today && d.cal_note) {
        calBarHtml = `<div class="est-cal-bar is-tuned">🔧 ${escapeHtml(d.cal_note)}</div>`;
      } else if (d.actual_is_today && d.est_error !== null && d.est_error !== undefined) {
        const errNum = Number(d.est_error);
        const errStr = (errNum >= 0 ? "+" : "") + errNum.toFixed(2) + "%";
        calBarHtml = `<div class="est-cal-bar is-accurate">🎯 估值核对(${escapeHtml(shortNavDt)})：偏差 ${errStr}（精准匹配｜模型 β=${Number(d.cal_beta ?? 1).toFixed(2)}）</div>`;
      } else if (Number(d.cal_sample_count || 0) > 0) {
        calBarHtml = `<div class="est-cal-bar">📐 自适应预估模型（近${Number(d.cal_sample_count)}日均误差 ${Number(d.cal_mae || 0).toFixed(2)}%｜β=${Number(d.cal_beta ?? 1).toFixed(2)}｜晚间出净值后自动核对校准）</div>`;
      }
    }

    const mutedCls = d.action === "HOLD" ? "is-muted" : "";
    const splitHtml = d.split_plan_text ? `<div class="split-plan-bar">${escapeHtml(d.split_plan_text)}</div>` : "";
    return `
      <div class="d-card action-${d.action} ${mutedCls}">
        <div class="d-top">
          <div>
            <div class="d-title">${escapeHtml(d.name)}</div>
            <div class="d-cat">${escapeHtml(d.category)} ｜ 当前 ${fmtMoney(d.cur_amount)}（${d.cur_weight_pct}% → 动态目标 ${d.opt_weight_pct}%）</div>
          </div>
          ${getActionBadge(d.action, closedReason)}
        </div>
        ${splitHtml}
        <div class="dual-track-box">
          <div class="track-cell">
            <span>【A类 · 15年长期底仓】</span>
            <strong>${escapeHtml(d.long_action_text || "-")}</strong>
          </div>
          <div class="track-cell">
            <span>【C/B类 · 波段机动仓】</span>
            <strong>${escapeHtml(d.short_action_text || "-")}</strong>
          </div>
        </div>
        <div class="d-metrics-row">
          <div class="m-cell"><span>${estLabel}</span><strong class="${pctClass(estVal)}">${fmtPct(estVal)}</strong></div>
          <div class="m-cell"><span>${actLabel}</span>${actHtml}</div>
          <div class="m-cell"><span>60日高点回撤</span><strong class="pct-down">${d.dd60}%</strong></div>
          <div class="m-cell"><span>阶段位置</span><strong>${d.lamp_emoji} ${d.val_pct}%分位</strong></div>
        </div>
        ${calBarHtml}
        <div class="d-reasons"><strong>判断依据：</strong>${escapeHtml((d.signal_reasons || []).join("；"))} ${escapeHtml(d.fee_tip)}</div>
      </div>
    `;
  }

  function renderCjdlPanel(d) {
    if (!d) return "";
    const ce = d.cjdl_extra || {};
    const hitBadge =
      d.action === "MARKET_CLOSED"
        ? `<span class="badge badge-MARKET_CLOSED">⏸️ 休市 · 交易日实时盯盘</span>`
        : ce.hit_zone
        ? `<span class="badge badge-BUY">🟢 已触及买点 · 买入 ${ce.suggested_lots} 手</span>`
        : `<span class="badge badge-HOLD_WAIT">👀 盯盘等待中 · 跌破触发价提醒</span>`;

    const actionLine =
      d.action === "MARKET_CLOSED"
        ? `当前休市，已预设好买点条件：交易日只要跌破 <strong>¥${(ce.buy_trigger_price || 0).toFixed(2)}</strong>，建议买入 <strong>1手（100股，约 ${fmtIntMoney(ce.lot_cost_100)}）</strong>。`
        : ce.hit_zone
        ? `⚡ 现价已触发买点！建议买入 <strong>${ce.suggested_lots} 手（${ce.suggested_shares} 股，约 ${fmtIntMoney(ce.suggested_buy_cost)}）</strong>。`
        : `现价 ¥${(ce.live_price || 0).toFixed(2)} 暂高于触发价 ¥${(ce.buy_trigger_price || 0).toFixed(2)}（差 ${ce.gap_to_buy_pct >= 0 ? "+" : ""}${ce.gap_to_buy_pct}%），暂不追高。`;

    return `
      <div class="cjdl-card">
        <div class="d-top">
          <div>
            <div class="d-title">长江电力（600900）— 唯一A股个股实时触发盯盘</div>
            <div class="d-cat">当前持仓 ${fmtMoney(d.cur_amount)} ｜ 实时动态股息率约 ${ce.div_yield_pct || "--"}%</div>
          </div>
          ${hitBadge}
        </div>
        <div class="cjdl-grid">
          <div class="m-cell"><span>最新股价 / 涨跌</span><strong>¥${(ce.live_price || 0).toFixed(2)} (<span class="${pctClass(d.day_pct)}">${fmtPct(d.day_pct)}</span>)</strong></div>
          <div class="m-cell"><span>1手买入触发价</span><strong style="color:#059669;">≤ ¥${(ce.buy_trigger_price || 0).toFixed(2)}</strong></div>
          <div class="m-cell"><span>2手深跌加码价</span><strong style="color:#0284c7;">≤ ¥${(ce.deep_buy_trigger_price || 0).toFixed(2)}</strong></div>
          <div class="m-cell"><span>高点卖出警戒价</span><strong style="color:#dc2626;">≥ ¥${(ce.sell_trigger_price || 0).toFixed(2)}</strong></div>
          <div class="m-cell"><span>1手 (100股) 需资金</span><strong>${fmtIntMoney(ce.lot_cost_100)}</strong></div>
          <div class="m-cell"><span>距买入触发价</span><strong>${ce.gap_to_buy_pct >= 0 ? "+" : ""}${ce.gap_to_buy_pct || 0}%</strong></div>
        </div>
        <div class="d-reasons">${actionLine}</div>
      </div>
    `;
  }

  function openNewsModal(item, idx = -1) {
    currentModalItem = item;
    if (idx >= 0) currentModalIdx = idx;
    const focusTag = item.is_focus ? " ｜ 🔥重点" : "";
    const posLabel = currentModalIdx >= 0 && currentFilteredNews.length ? ` ｜ 第 ${currentModalIdx + 1}/${currentFilteredNews.length} 条` : "";
    document.getElementById("news-modal-meta").textContent = `${item.datetime || (item.date + " " + item.time)} ｜ 分类：${item.category || "快讯"}${focusTag}${posLabel}`;
    document.getElementById("news-modal-tags").innerHTML = (item.tags || []).map((t) => `<span class="tag-muted">#${escapeHtml(t)}</span>`).join("");
    document.getElementById("news-modal-stocks").innerHTML = (item.stocks || []).map((s) => `<span class="stock-chip">相关：${escapeHtml(s)}</span>`).join("");
    document.getElementById("news-modal-body").textContent = item.full_text || item.text || "";
    document.getElementById("news-modal-images").innerHTML = (item.images || [])
      .map((u) => `<img class="news-modal-img" src="${escapeHtml(u)}" alt="快讯配图" loading="lazy" />`)
      .join("");

    document.getElementById("btn-news-prev").disabled = currentModalIdx <= 0;
    document.getElementById("btn-news-next").disabled = currentModalIdx < 0 || currentModalIdx >= currentFilteredNews.length - 1;
    document.getElementById("news-modal").style.display = "flex";
  }

  function closeNewsModal() {
    document.getElementById("news-modal").style.display = "none";
    currentModalItem = null;
    currentModalIdx = -1;
  }
  document.getElementById("news-modal-close").addEventListener("click", closeNewsModal);
  document.getElementById("news-modal-ok").addEventListener("click", closeNewsModal);
  document.getElementById("news-modal").addEventListener("click", (e) => {
    if (e.target.id === "news-modal") closeNewsModal();
  });
  document.getElementById("btn-news-prev").addEventListener("click", () => {
    if (currentModalIdx > 0 && currentFilteredNews[currentModalIdx - 1]) {
      openNewsModal(currentFilteredNews[currentModalIdx - 1], currentModalIdx - 1);
    }
  });
  document.getElementById("btn-news-next").addEventListener("click", () => {
    if (currentModalIdx >= 0 && currentModalIdx + 1 < currentFilteredNews.length) {
      openNewsModal(currentFilteredNews[currentModalIdx + 1], currentModalIdx + 1);
    }
  });
  document.getElementById("btn-news-copy").addEventListener("click", async () => {
    if (!currentModalItem) return;
    const text = `[${currentModalItem.datetime || currentModalItem.time}] ${currentModalItem.full_text || currentModalItem.text || ""}`;
    try {
      await navigator.clipboard.writeText(text);
      showToast("快讯完整正文已复制！");
    } catch (_) {
      window.prompt("请复制下面正文：", text);
    }
  });

  function renderNewsList() {
    const q = newsSearchQuery.trim().toLowerCase();
    const isFiltering = newsFilterCat !== "全部" || Boolean(q);
    const useFullView = newsExpanded || isFiltering;
    const baseList = Array.isArray(allTodayNews) && allTodayNews.length ? allTodayNews : (lastPlan?.today_news || []);
    const filtered = baseList.filter((n) => {
      if (newsFilterCat === "重点" && !n.is_focus) return false;
      if (newsFilterCat !== "全部" && newsFilterCat !== "重点" && n.category !== newsFilterCat) return false;
      if (q) {
        const hay = `${n.full_text || ""} ${n.text || ""} ${(n.stocks || []).join(" ")} ${(n.tags || []).join(" ")}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    currentFilteredNews = filtered;

    const limit = useFullView ? newsVisibleLimit : 5;
    const visible = filtered.slice(0, limit);
    const container = document.getElementById("today-news-strip");
    const moreRow = document.getElementById("news-load-more-row");
    const countBadge = document.getElementById("news-count-badge");

    container.classList.toggle("expanded", useFullView);
    document.getElementById("btn-clear-news-search").style.display = q ? "inline-flex" : "none";

    if (newsLoadingAll) {
      countBadge.textContent = `正在加载今日全部 (${allTodayNews ? allTodayNews.length : 0}条)...`;
    } else if (Array.isArray(allTodayNews)) {
      countBadge.textContent = `今日全量 ${allTodayNews.length} 条｜匹配 ${filtered.length} 条`;
    } else if (isFiltering) {
      countBadge.textContent = `已抓 ${baseList.length} 条｜匹配 ${filtered.length} 条`;
    } else {
      countBadge.textContent = `已抓最新 ${baseList.length} 条`;
    }

    if (!visible.length) {
      container.innerHTML = `<div class="muted" style="padding:8px 0;">${newsLoadingAll ? "正在翻页拉取今日全部快讯，请稍候..." : "暂无符合条件的快讯，请尝试更换筛选标签或搜索词。"}</div>`;
      moreRow.style.display = "none";
    } else {
      container.innerHTML = visible
        .map(
          (n, idx) => `
          <div class="news-item ${n.is_focus ? "is-focus" : ""}" data-idx="${idx}">
            <div class="news-item-left">
              <span class="news-time">[${escapeHtml(n.time)}]</span>
              ${n.is_focus ? `<span class="focus-badge">重点</span>` : ""}
              <span class="news-cat cat-${escapeHtml(n.category || "快讯")}">${escapeHtml(n.category || "快讯")}</span>
              <span class="news-text">${escapeHtml(n.text)}</span>
            </div>
            <span class="news-arrow">页内看全文 ›</span>
          </div>
        `
        )
        .join("");
      container.querySelectorAll(".news-item").forEach((row) => {
        row.addEventListener("click", () => {
          const idx = Number(row.dataset.idx);
          openNewsModal(visible[idx], idx);
        });
      });

      const rem = filtered.length - visible.length;
      if (useFullView && rem > 0) {
        moreRow.style.display = "flex";
        moreRow.innerHTML = `
          <button id="btn-news-more-80" class="btn-link">继续加载 +80 条（剩余 ${rem} 条）</button>
          <button id="btn-news-show-all" class="btn-link">显示全部 ${filtered.length} 条</button>
        `;
        document.getElementById("btn-news-more-80").addEventListener("click", () => {
          newsVisibleLimit += 80;
          renderNewsList();
        });
        document.getElementById("btn-news-show-all").addEventListener("click", () => {
          newsVisibleLimit = filtered.length;
          renderNewsList();
        });
      } else {
        moreRow.style.display = "none";
      }
    }

    const toggleBtn = document.getElementById("btn-toggle-news");
    if (newsLoadingAll) {
      toggleBtn.textContent = "加载今日全量中...";
    } else {
      toggleBtn.textContent = newsExpanded ? "收起精简视图" : "展开今日全部快讯";
    }
  }

  let allNewsPromise = null;
  async function ensureAllTodayNewsLoaded() {
    if (Array.isArray(allTodayNews)) return;
    if (allNewsPromise) return allNewsPromise;
    newsLoadingAll = true;
    allTodayNews = [...(lastPlan?.today_news || [])];
    renderNewsList();
    allNewsPromise = (async () => {
      try {
        const full = await QuantEngine.fetchAllTodayNews((cnt) => {
          document.getElementById("news-count-badge").textContent = `正在拉取今日全部 (${cnt}条)...`;
        });
        if (full && full.length) allTodayNews = full;
      } catch (e) {
        allTodayNews = null;
        showToast("拉取全量快讯遇网络波动：" + e.message);
      } finally {
        newsLoadingAll = false;
        allNewsPromise = null;
        renderNewsList();
      }
    })();
    return allNewsPromise;
  }

  document.querySelectorAll("#news-filter-pills .pill-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      newsFilterCat = btn.dataset.cat;
      newsVisibleLimit = 80;
      document.querySelectorAll("#news-filter-pills .pill-btn").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      renderNewsList();
      if (newsFilterCat !== "全部") ensureAllTodayNewsLoaded();
    });
  });

  let isComposingNews = false;
  const newsSearchInp = document.getElementById("inp-news-search");
  function applyNewsSearch(triggerFull) {
    newsSearchQuery = newsSearchInp.value || "";
    newsVisibleLimit = 80;
    if (newsSearchQuery.trim()) newsExpanded = true;
    renderNewsList();
    if (triggerFull && newsSearchQuery.trim()) ensureAllTodayNewsLoaded();
  }
  newsSearchInp.addEventListener("compositionstart", () => { isComposingNews = true; });
  newsSearchInp.addEventListener("compositionend", () => { isComposingNews = false; applyNewsSearch(true); });
  newsSearchInp.addEventListener("input", () => { if (!isComposingNews) applyNewsSearch(true); });
  newsSearchInp.addEventListener("search", () => applyNewsSearch(true));
  newsSearchInp.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      newsSearchInp.blur();
      applyNewsSearch(true);
    }
  });
  document.getElementById("btn-do-news-search").addEventListener("click", () => {
    newsSearchInp.blur();
    applyNewsSearch(true);
  });
  document.getElementById("btn-clear-news-search").addEventListener("click", () => {
    newsSearchQuery = "";
    newsSearchInp.value = "";
    renderNewsList();
  });

  document.getElementById("btn-toggle-news").addEventListener("click", async () => {
    newsExpanded = !newsExpanded;
    newsVisibleLimit = 80;
    renderNewsList();
    if (newsExpanded) await ensureAllTodayNewsLoaded();
  });

  function renderDashboard(plan) {
    document.getElementById("loading-banner").style.display = "none";
    document.getElementById("calendar-status").textContent = plan.calendar_status;
    document.getElementById("fetched-at-tag").textContent = `实时直连：${plan.generated_at}`;

    document.getElementById("kpi-total-val").textContent = fmtMoney(plan.total_portfolio_value);
    const dyn = plan.dynamic_regime || {};
    const cp = plan.cash_pool || {};
    document.getElementById("kpi-total-sub").textContent = `动态目标：美${dyn.us_pct ?? 20}% / 红${dyn.a_div_pct ?? 30}% / 固${dyn.a_fixed_pct ?? 50}% ｜ 剩余子弹 ${fmtIntMoney(cp.total_cash_remaining ?? 55000)}`;
    document.getElementById("kpi-total-buy").textContent = fmtIntMoney(plan.total_buy_today);
    document.getElementById("kpi-buy-split").textContent = `A类底仓 ${fmtIntMoney(plan.total_buy_long)} ｜ C/B类波段 ${fmtIntMoney(plan.total_buy_short)}`;
    document.getElementById("kpi-total-sell").textContent = fmtIntMoney(plan.total_sell_today);

    const dynBannerEl = document.getElementById("dyn-regime-banner");
    if (dynBannerEl) dynBannerEl.textContent = "🧭 " + (dyn.summary_text || "正在按8核动态呼吸中枢测算...");

    const bjToday = QuantEngine.getBeijingNow().dateStr;
    const alreadyApplied = vaultData.last_applied_date === bjToday;
    const hasOrders = plan.total_buy_today > 0 || plan.total_sell_today > 0;
    const winOpen = plan.trading_window_open !== undefined ? Boolean(plan.trading_window_open) : Boolean(plan.a_market_open_today);
    const canApply = winOpen && hasOrders && !alreadyApplied;

    const applyBtn = document.getElementById("btn-apply-today");
    const undoBtn = document.getElementById("btn-undo-apply");
    if (!winOpen) {
      applyBtn.disabled = true;
      const cr = plan.closed_reason || "休市";
      applyBtn.textContent = cr === "已收盘" ? "⏸️ 15:00已收盘 · 明日09:30更新" : cr === "未开盘" ? "⏸️ 盘前未开盘 · 09:30更新" : "⏸️ 今日休市 · 无需跟单";
    } else if (alreadyApplied) {
      applyBtn.disabled = true;
      applyBtn.textContent = "✓ 今日已记账";
    } else if (canApply) {
      applyBtn.disabled = false;
      applyBtn.textContent = "✓ 一键确认今日已跟单";
    } else {
      applyBtn.disabled = true;
      applyBtn.textContent = "⚪ 今日无需买卖操作";
    }
    undoBtn.style.display = vaultData.pre_apply_backup ? "inline-block" : "none";

    document.getElementById("executive-summary-list").innerHTML = plan.executive_summary.map((l) => `<li>${escapeHtml(l)}</li>`).join("");

    const bm = plan.benchmarks || {};
    const bmItems = [
      ["沪深300", bm.sh000300],
      ["红利低波50", bm.sh515450],
      ["十年国债ETF", bm.sh511260 || bm.sh511010],
      ["标普期货(ES)", bm.hf_ES],
      ["纳指期货(NQ)", bm.hf_NQ],
      ["美元/人民币", plan.usdcny ? { pct: plan.usdcny.pct, price: plan.usdcny.price } : null],
    ];
    document.getElementById("benchmarks-strip").innerHTML = bmItems
      .map(([lbl, q]) => {
        if (!q) return "";
        if (lbl === "美元/人民币") return `<div class="bm-pill"><span>${lbl}</span><strong>${Number(q.price || 0).toFixed(4)}</strong></div>`;
        return `<div class="bm-pill"><span>${lbl}</span><strong class="${pctClass(q.pct)}">${fmtPct(q.pct)}</strong></div>`;
      })
      .join("");

    renderNewsList();
    const actRank = { BUY: 0, SELL: 0, HOLD_WAIT: 1, HOLD: 2, MARKET_CLOSED: 3 };
    const aShareList = plan.decisions
      .filter((d) => d.market === "A" && d.key !== "a_cjdl")
      .sort((a, b) => (actRank[a.action] ?? 9) - (actRank[b.action] ?? 9));
    document.getElementById("us-share-cards").innerHTML = plan.decisions.filter((d) => d.market === "US").map((d) => renderDecisionCard(d, plan.closed_reason)).join("");
    document.getElementById("a-share-cards").innerHTML = aShareList.map((d) => renderDecisionCard(d, plan.closed_reason)).join("");
    document.getElementById("cjdl-panel").innerHTML = renderCjdlPanel(plan.decisions.find((d) => d.key === "a_cjdl"));
  }

  /* ==================== TAB 2: 市场风向标 ==================== */
  function renderStockTiles(rows, allowRemove) {
    if (!rows || !rows.length) return `<div class="muted">暂无数据</div>`;
    return rows
      .map((r) => {
        const curPrefix = r.currency || "";
        const digits = r.symbol === "fx_susdcnh" ? 4 : r.symbol.startsWith("sh511") ? 3 : 2;
        const priceStr =
          Number(r.price || 0) > 0
            ? `${curPrefix}${Number(r.price).toLocaleString("zh-CN", { minimumFractionDigits: digits, maximumFractionDigits: digits })}`
            : "--";
        const volBadge = r.is_volatile ? `<span class="volatile-badge">⚡剧烈波动</span>` : "";
        const rmBtn = allowRemove ? `<button class="remove-wl-btn" data-sym="${escapeHtml(r.symbol)}" title="移除观察">✕</button>` : "";
        return `
          <div class="stock-tile ${r.is_volatile ? "is-volatile" : ""}">
            <div class="tile-top">
              <div>
                <div class="tile-name">${escapeHtml(r.name)}</div>
                <div class="tile-tag">${escapeHtml(r.tag || r.code || r.symbol)}</div>
              </div>
              <div style="display:flex;gap:4px;align-items:center;">${volBadge}${rmBtn}</div>
            </div>
            <div class="tile-bottom">
              <span class="tile-price">${priceStr}</span>
              <span class="tile-pct ${pctClass(r.pct)}">${fmtPct(r.pct)}</span>
            </div>
          </div>
        `;
      })
      .join("");
  }

  function renderMarketRadar(data) {
    document.getElementById("radar-updated-at").textContent = `直连刷新于 ${data.fetched_at || "--"}`;
    document.getElementById("radar-pulse-box").textContent = "🧭 市场脉搏诊断：" + (data.market_pulse || "--");

    document.getElementById("radar-a-indices").innerHTML = renderStockTiles(data.a_indices, false);
    document.getElementById("radar-us-indices").innerHTML = renderStockTiles(data.us_indices, false);
    document.getElementById("radar-macro").innerHTML = renderStockTiles(data.macro_items, false);
    document.getElementById("radar-mag7").innerHTML = renderStockTiles(data.mag7, false);
    document.getElementById("radar-us-core").innerHTML = renderStockTiles(data.us_core, false);

    const cjRow = (data.a_dividend || []).find((x) => x.symbol === "sh600900");
    if (cjRow) {
      document.getElementById("radar-cjdl-spot").innerHTML = `
        <div class="cjdl-card">
          <div class="d-top">
            <div>
              <div class="d-title">⚡ 长江电力（600900）盘中实时坐标</div>
              <div class="d-cat">动态股息率约 ${cjRow.div_yield_pct || "--"}% ｜ 1手买入触发价 ≤ ¥${(cjRow.buy_trigger_price || 0).toFixed(2)}</div>
            </div>
            <strong class="${pctClass(cjRow.pct)}" style="font-size:18px;">¥${Number(cjRow.price || 0).toFixed(2)} (${fmtPct(cjRow.pct)})</strong>
          </div>
          <div class="d-reasons" style="margin-top:6px;">
            距离一手买入线还差 <strong>${cjRow.gap_to_buy_pct >= 0 ? "+" : ""}${cjRow.gap_to_buy_pct || 0}%</strong> ｜ 2手深跌线 ≤ ¥${(cjRow.deep_buy_trigger_price || 0).toFixed(2)} ｜ 止盈警戒 ≥ ¥${(cjRow.sell_trigger_price || 0).toFixed(2)}
          </div>
        </div>
      `;
    }

    document.getElementById("radar-a-dividend").innerHTML = renderStockTiles(data.a_dividend, false);
    document.getElementById("radar-a-leaders").innerHTML = renderStockTiles(data.a_leaders, false);

    const top10Tiles = (data.jinxin_top10 || []).map((h) => ({
      symbol: h.symbol,
      name: h.name,
      tag: `${h.code} · 占比 ${h.weight_pct}%`,
      currency: "¥",
      price: h.price,
      pct: h.pct,
      is_volatile: h.is_volatile,
    }));
    document.getElementById("radar-jinxin-top10").innerHTML = renderStockTiles(top10Tiles, false);

    const wlContainer = document.getElementById("radar-custom-watchlist");
    if (data.custom_watchlist && data.custom_watchlist.length) {
      wlContainer.innerHTML = renderStockTiles(data.custom_watchlist, true);
      wlContainer.querySelectorAll(".remove-wl-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
          const sym = btn.dataset.sym;
          vaultData.custom_watchlist = (vaultData.custom_watchlist || []).filter((x) => x.symbol !== sym);
          saveVaultLocal();
          renderAllFromCurrentState();
          showToast("已移除自选观察");
        });
      });
    } else {
      wlContainer.innerHTML = `<div class="muted">暂无自选股，可在上方输入代码添加（如 601899 或 NVDA、AMD）。</div>`;
    }
  }

  document.getElementById("btn-refresh-radar").addEventListener("click", () => refreshAllLiveData(true));
  document.getElementById("btn-add-watchlist").addEventListener("click", async () => {
    const inp = document.getElementById("inp-watchlist-code");
    const code = inp.value.trim();
    if (!code) return showToast("请先输入股票代码");
    const preview = await QuantEngine.fetchSingleQuotePreview(code);
    if (!preview) return showToast(`未查询到代码 ${code} 的实时行情，请检查后重试`);
    vaultData.custom_watchlist = vaultData.custom_watchlist || [];
    if (vaultData.custom_watchlist.some((x) => x.symbol === preview.symbol)) {
      return showToast(`${preview.name} 已在您的观察列表中`);
    }
    vaultData.custom_watchlist.push({
      symbol: preview.symbol,
      code: preview.code,
      name: preview.name,
      market: preview.market,
    });
    inp.value = "";
    saveVaultLocal();
    await refreshAllLiveData(false);
    showToast(`已添加自选：${preview.name}`);
  });

  if (radarTimer) clearInterval(radarTimer);
  radarTimer = setInterval(() => {
    const autoOn = document.getElementById("chk-radar-auto")?.checked;
    if (!vaultData || !autoOn) return;
    if (activeTabId === "tab-market" || (activeTabId === "tab-today" && lastPlan?.trading_window_open)) {
      refreshAllLiveData(false);
    }
  }, 30000);

  /* ==================== TAB 3: 收益明细 ==================== */
  function renderReturnsCharts(data) {
    if (typeof window.echarts === "undefined") return;
    const curveEl = document.getElementById("chart-profit-curve");
    const contribEl = document.getElementById("chart-asset-contrib");
    const sectorEl = document.getElementById("chart-sector-compare");
    if (!curveEl || !contribEl || !sectorEl) return;

    if (!charts.curve) charts.curve = echarts.init(curveEl);
    if (!charts.contrib) charts.contrib = echarts.init(contribEl);
    if (!charts.sector) charts.sector = echarts.init(sectorEl);

    const isNarrow = window.innerWidth < 520;
    const snaps = data.daily_snapshots || [];
    charts.curve.setOption({
      tooltip: { trigger: "axis" },
      legend: { data: ["累计收益(元)", "累计收益率(%)"], top: 0, itemGap: isNarrow ? 8 : 16, textStyle: { fontSize: isNarrow ? 10 : 12 } },
      grid: { left: isNarrow ? 6 : 12, right: isNarrow ? 6 : 12, top: 44, bottom: 26, containLabel: true },
      xAxis: { type: "category", data: snaps.map((s) => s.date), axisLabel: { fontSize: isNarrow ? 10 : 11 } },
      yAxis: [
        { type: "value", axisLabel: { formatter: "¥{value}", fontSize: isNarrow ? 10 : 11 } },
        { type: "value", axisLabel: { formatter: "{value}%", fontSize: isNarrow ? 10 : 11 } },
      ],
      series: [
        { name: "累计收益(元)", type: "line", smooth: true, symbolSize: 8, data: snaps.map((s) => s.total_profit), itemStyle: { color: "#dc2626" }, areaStyle: { color: "rgba(220,38,38,0.08)" } },
        { name: "累计收益率(%)", type: "line", yAxisIndex: 1, smooth: true, symbolSize: 7, data: snaps.map((s) => s.total_return_pct), itemStyle: { color: "#2563eb" } },
      ],
    });

    const assets = data.by_asset || [];
    charts.contrib.setOption({
      tooltip: { trigger: "axis" },
      grid: { left: 4, right: isNarrow ? 64 : 60, top: 14, bottom: 22, containLabel: true },
      xAxis: { type: "value", axisLabel: { formatter: "¥{value}", fontSize: isNarrow ? 10 : 11 } },
      yAxis: { type: "category", axisLabel: { interval: 0, fontSize: isNarrow ? 10 : 11 }, data: assets.map((a) => a.name).reverse() },
      series: [
        {
          name: "累计盈亏(元)",
          type: "bar",
          barWidth: 16,
          data: assets.map((a) => ({ value: a.total_profit, itemStyle: { color: a.total_profit >= 0 ? "#dc2626" : "#059669", borderRadius: 4 } })).reverse(),
          label: { show: true, position: "right", fontSize: isNarrow ? 10 : 11, formatter: (p) => (p.value >= 0 ? "+" : "") + "¥" + p.value },
        },
      ],
    });

    const sectors = data.by_sector || [];
    charts.sector.setOption({
      tooltip: { trigger: "axis" },
      legend: { data: ["当前仓位%", "目标仓位%", "板块收益率%"], top: 0 },
      grid: { left: 10, right: 10, top: 46, bottom: 28, containLabel: true },
      xAxis: { type: "category", axisLabel: { interval: 0, fontSize: 11 }, data: sectors.map((s) => s.name.replace(/^[^\s]+\s/, "")) },
      yAxis: [
        { type: "value", axisLabel: { formatter: "{value}%" } },
        { type: "value", axisLabel: { formatter: "{value}%" } },
      ],
      series: [
        { name: "当前仓位%", type: "bar", data: sectors.map((s) => s.cur_weight_pct), itemStyle: { color: "#3b82f6" } },
        { name: "目标仓位%", type: "bar", data: sectors.map((s) => s.target_pct), itemStyle: { color: "#cbd5e1" } },
        { name: "板块收益率%", type: "line", yAxisIndex: 1, data: sectors.map((s) => s.ret_pct), itemStyle: { color: "#dc2626" }, symbolSize: 8 },
      ],
    });
  }

  function renderReturns(data) {
    const s = data.summary || {};
    document.getElementById("ret-total-val").textContent = fmtMoney(s.total_value);
    document.getElementById("ret-total-cost").textContent = `累计投入本金 ${fmtMoney(s.total_cost)}`;

    const profEl = document.getElementById("ret-total-profit");
    profEl.textContent = `${fmtSignedMoney(s.total_profit)} (${fmtPct(s.total_ret_pct)})`;
    profEl.className = "kpi-value " + pctClass(s.total_profit);
    document.getElementById("ret-holding-split").textContent = `持有浮盈 ${fmtSignedMoney(s.holding_profit)} ｜ 已落袋 ${fmtSignedMoney(s.realized_profit)}`;

    const todayEl = document.getElementById("ret-today-pnl");
    todayEl.textContent = data.a_market_open_today ? `${fmtSignedMoney(s.today_est_pnl)} (${fmtPct(s.today_est_pct)})` : "¥0.00 (休市)";
    todayEl.className = "kpi-value " + (data.a_market_open_today ? pctClass(s.today_est_pnl) : "");
    document.getElementById("ret-today-sub").textContent = data.a_market_open_today ? "交易日盘中实时估算中" : data.calendar_status;

    document.getElementById("ret-7d-month").innerHTML = `<span class="${pctClass(s.last_7d_pnl)}">${fmtSignedMoney(s.last_7d_pnl)}</span> / <span class="${pctClass(s.month_pnl)}">${fmtSignedMoney(s.month_pnl)}</span>`;
    document.getElementById("ret-ytd").textContent = `今年以来累计：${fmtSignedMoney(s.ytd_pnl)}`;
    document.getElementById("ret-max-dd").textContent = `${Number(s.max_dd_pct || 0).toFixed(2)}% (${fmtSignedMoney(s.max_dd_yuan)})`;
    document.getElementById("ret-snap-date").textContent = `最新快照日：${s.latest_snap_date || "--"}`;
    document.getElementById("ret-class-split-main").innerHTML = `<span style="white-space:nowrap;">A类 <span class="${pctClass(s.a_class_profit)}">${fmtSignedMoney(s.a_class_profit)}</span></span> <span style="color:#cbd5e1;">｜</span> <span style="white-space:nowrap;">C·B <span class="${pctClass(s.cb_class_profit)}">${fmtSignedMoney(s.cb_class_profit)}</span></span>`;
    document.getElementById("ret-all-accounts").textContent = `含已剔除老仓(${fmtMoney(s.legacy_total)})合计：${fmtMoney(s.all_accounts_value)}`;

    const snapsDesc = [...(data.daily_snapshots || [])].reverse().slice(0, 31);
    document.getElementById("returns-calendar-grid").innerHTML = snapsDesc
      .map((item) => {
        const dp = Number(item.daily_pnl || 0);
        const cls = dp > 0 ? "cal-up" : dp < 0 ? "cal-down" : "";
        return `
          <div class="cal-cell ${cls}">
            <span class="cal-date">${escapeHtml(item.date)}</span>
            <strong class="cal-pnl ${pctClass(dp)}">${fmtSignedMoney(dp)}</strong>
            <span class="cal-pct ${pctClass(item.daily_pnl_pct)}">${fmtPct(item.daily_pnl_pct)}</span>
          </div>
        `;
      })
      .join("");

    document.getElementById("returns-asset-tbody").innerHTML = (data.by_asset || [])
      .map((a) => {
        const todayStr = data.a_market_open_today
          ? `<span class="${pctClass(a.today_est_pnl)}">${fmtSignedMoney(a.today_est_pnl)}<br><small>(${fmtPct(a.today_est_pct)})</small></span>`
          : `<span class="muted">¥0.00<br><small>(参考 ${fmtPct(a.today_est_pct)})</small></span>`;
        return `
          <tr>
            <td><strong>${escapeHtml(a.name)}</strong><br><small class="muted">${escapeHtml(a.category)}</small></td>
            <td>${fmtMoney(a.total_cost)}</td>
            <td><strong>${fmtMoney(a.total_value)}</strong></td>
            <td>${todayStr}</td>
            <td class="${pctClass(a.holding_profit)}"><strong>${fmtSignedMoney(a.holding_profit)}</strong><br><small>${fmtPct(a.holding_ret_pct)}</small></td>
            <td class="${pctClass(a.long_profit)}">${fmtSignedMoney(a.long_profit)}<br><small class="muted">本金 ${fmtIntMoney(a.long_cost)}</small></td>
            <td class="${pctClass(a.short_profit)}">${fmtSignedMoney(a.short_profit)}<br><small class="muted">本金 ${fmtIntMoney(a.short_cost)}</small></td>
            <td class="${pctClass(a.profit_contrib_pct)}">${a.profit_contrib_pct >= 0 ? "+" : ""}${a.profit_contrib_pct}%</td>
            <td><strong>${a.cur_weight_pct}%</strong> → ${a.target_weight_pct}%</td>
          </tr>
        `;
      })
      .join("");

    const txs = data.transactions || [];
    document.getElementById("returns-tx-tbody").innerHTML = txs.length
      ? txs
          .map(
            (t) => `
          <tr>
            <td>${escapeHtml(t.date)}<br><small class="muted">${escapeHtml(t.time || "")}</small></td>
            <td><strong>${escapeHtml(t.asset_name)}</strong></td>
            <td>${escapeHtml(t.share_class || "-")}</td>
            <td><span class="tag-muted">${escapeHtml(t.action)}</span></td>
            <td class="${t.action === "SELL" ? "pct-up" : ""}"><strong>${fmtMoney(t.amount)}</strong></td>
            <td class="muted">${escapeHtml(t.note || "")}</td>
          </tr>
        `
          )
          .join("")
      : `<tr><td colspan="6" class="muted">暂无流水记录</td></tr>`;

    document.getElementById("legacy-holdings-list").innerHTML = (data.legacy_holdings?.items || [])
      .map((x) => `<div class="legacy-item"><strong>${escapeHtml(x.name)}</strong> (${escapeHtml(x.code)})：<strong>${fmtMoney(x.amount)}</strong><div class="muted">${escapeHtml(x.note || "")}</div></div>`)
      .join("");

    if (activeTabId === "tab-returns") {
      setTimeout(() => {
        renderReturnsCharts(data);
        resizeCharts();
      }, 30);
    }
  }

  /* ==================== TAB 4: 持仓账本 ==================== */
  function renderHoldingsEditor() {
    const order = marketModel.asset_order || Object.keys(marketModel.assets_meta);
    document.getElementById("holdings-editor").innerHTML = order
      .map((k) => {
        const ma = marketModel.assets_meta[k] || {};
        const va = vaultData.assets[k] || {};
        const isCjdl = k === "a_cjdl";
        const lAmt = Number(va.long_amount || 0);
        const lCost = Number(va.long_cost ?? lAmt);
        const sAmt = Number(va.short_amount || 0);
        const sCost = Number(va.short_cost ?? sAmt);
        const rProf = Number(va.realized_profit || 0);
        const curProfit = lAmt + sAmt - (lCost + sCost);
        return `
          <div class="edit-row-5" data-key="${k}">
            <div>
              <strong>${escapeHtml(ma.name)}</strong>
              <div class="muted">${escapeHtml(ma.long_code)}${ma.short_code !== ma.long_code ? " / " + escapeHtml(ma.short_code) : ""}</div>
              <div class="${pctClass(curProfit)}" style="font-size:12px;font-weight:700;margin-top:3px;">浮盈：${fmtSignedMoney(curProfit)}</div>
            </div>
            <div><label class="muted">${isCjdl ? "股票市值(元)" : "A类市值(元)"}</label><input type="number" step="0.01" class="inp-long" value="${lAmt}" /></div>
            <div><label class="muted">${isCjdl ? "股票本金(元)" : "A类本金(元)"}</label><input type="number" step="0.01" class="inp-long-cost" value="${lCost}" /></div>
            <div><label class="muted">${isCjdl ? "保留(元)" : "C/B类市值(元)"}</label><input type="number" step="0.01" class="inp-short" value="${sAmt}" ${isCjdl ? "disabled" : ""} /></div>
            <div><label class="muted">${isCjdl ? "保留本金" : "C/B类本金(元)"}</label><input type="number" step="0.01" class="inp-short-cost" value="${sCost}" ${isCjdl ? "disabled" : ""} /></div>
            <div><label class="muted">已落袋盈亏(元)</label><input type="number" step="0.01" class="inp-realized" value="${rProf}" /></div>
          </div>
        `;
      })
      .join("");
  }

  document.getElementById("btn-refresh").addEventListener("click", () => refreshAllLiveData(true));

  document.getElementById("btn-save-holdings").addEventListener("click", () => {
    const bj = QuantEngine.getBeijingNow();
    const txs = vaultData.profit_history?.transactions || (vaultData.profit_history = { daily_snapshots: [], transactions: [] }).transactions;
    document.querySelectorAll(".edit-row-5").forEach((row) => {
      const k = row.dataset.key;
      const cfg = vaultData.assets[k];
      const oldVal = Number(cfg.long_amount || 0) + Number(cfg.short_amount || 0);
      const oldCost = Number(cfg.long_cost ?? cfg.long_amount) + Number(cfg.short_cost ?? cfg.short_amount);
      cfg.long_amount = Math.max(0, Number(Number(row.querySelector(".inp-long").value || 0).toFixed(2)));
      cfg.long_cost = Math.max(0, Number(Number(row.querySelector(".inp-long-cost").value || 0).toFixed(2)));
      cfg.short_amount = Math.max(0, Number(Number(row.querySelector(".inp-short").value || 0).toFixed(2)));
      cfg.short_cost = Math.max(0, Number(Number(row.querySelector(".inp-short-cost").value || 0).toFixed(2)));
      cfg.realized_profit = Number(Number(row.querySelector(".inp-realized").value || 0).toFixed(2));
      const newVal = cfg.long_amount + cfg.short_amount;
      const newCost = cfg.long_cost + cfg.short_cost;
      if (Math.abs(newVal - oldVal) >= 0.01 || Math.abs(newCost - oldCost) >= 0.01) {
        txs.push({
          id: `tx-${Date.now()}-${k}`,
          date: bj.dateStr,
          time: bj.timeStr,
          asset_key: k,
          asset_name: marketModel.assets_meta[k]?.name || k,
          share_class: "A类+C/B类",
          action: "CALIBRATE",
          amount: Number((newVal - oldVal).toFixed(2)),
          cost_delta: Number((newCost - oldCost).toFixed(2)),
          note: `手机校准持仓：市值 ¥${oldVal.toFixed(2)}→¥${newVal.toFixed(2)}，本金 ¥${oldCost.toFixed(2)}→¥${newCost.toFixed(2)}`,
        });
      }
    });
    renderAllFromCurrentState();
    showToast("持仓与本金已保存到本手机并重算！");
  });

  document.getElementById("btn-apply-today").addEventListener("click", () => {
    const winOpen = lastPlan?.trading_window_open !== undefined ? Boolean(lastPlan.trading_window_open) : Boolean(lastPlan?.a_market_open_today);
    if (!lastPlan || !winOpen) return;
    const bj = QuantEngine.getBeijingNow();
    if (vaultData.last_applied_date === bj.dateStr) return;
    if (!window.confirm(`确认您已完成今日跟单（买入 ¥${lastPlan.total_buy_today} / 卖出 ¥${lastPlan.total_sell_today}）？\n确认后将同步更新本手机持仓与收益账本。`)) return;

    const backupAssets = JSON.parse(JSON.stringify(vaultData.assets));
    const backupCashPool = JSON.parse(JSON.stringify(vaultData.cash_pool || { dca_cash_total: 43500, dca_cash_remaining: 43500, cjdl_cash_total: 11500, cjdl_cash_remaining: 11500 }));
    const backupShortLots = JSON.parse(JSON.stringify(vaultData.short_lots || []));
    if (!vaultData.cash_pool) vaultData.cash_pool = { ...backupCashPool };
    if (!Array.isArray(vaultData.short_lots)) vaultData.short_lots = [];

    const addedIds = [];
    const txs = vaultData.profit_history?.transactions || [];
    for (const d of lastPlan.decisions) {
      const cfg = vaultData.assets[d.key];
      if (d.action === "BUY" && d.buy_amount > 0) {
        const bTot = Number((d.buy_long_amount + d.buy_short_amount).toFixed(2));
        if (d.key === "a_cjdl") {
          vaultData.cash_pool.cjdl_cash_remaining = Math.max(0, Number((vaultData.cash_pool.cjdl_cash_remaining - bTot).toFixed(2)));
        } else {
          vaultData.cash_pool.dca_cash_remaining = Math.max(0, Number((vaultData.cash_pool.dca_cash_remaining - bTot).toFixed(2)));
        }
        if (d.buy_long_amount > 0) {
          cfg.long_amount = Number((cfg.long_amount + d.buy_long_amount).toFixed(2));
          cfg.long_cost = Number((cfg.long_cost + d.buy_long_amount).toFixed(2));
          const id = `tx-${Date.now()}-${d.key}-L`;
          addedIds.push(id);
          txs.push({ id, date: bj.dateStr, time: bj.timeStr, asset_key: d.key, asset_name: d.name, share_class: "A类底仓", action: "BUY", amount: d.buy_long_amount, cost_delta: d.buy_long_amount, note: d.split_plan_text || d.long_action_text });
        }
        if (d.buy_short_amount > 0) {
          cfg.short_amount = Number((cfg.short_amount + d.buy_short_amount).toFixed(2));
          cfg.short_cost = Number((cfg.short_cost + d.buy_short_amount).toFixed(2));
          const freeDays = Number(marketModel.assets_meta?.[d.key]?.fee_rules?.short_redeem_free_days ?? 7);
          vaultData.short_lots.push({ date: bj.dateStr, asset_key: d.key, amount: d.buy_short_amount, free_days: freeDays });
          const id = `tx-${Date.now()}-${d.key}-S`;
          addedIds.push(id);
          txs.push({ id, date: bj.dateStr, time: bj.timeStr, asset_key: d.key, asset_name: d.name, share_class: "C/B类波段", action: "BUY", amount: d.buy_short_amount, cost_delta: d.buy_short_amount, note: d.short_action_text });
        }
      } else if (d.action === "SELL" && d.sell_amount > 0) {
        const sellAmt = d.sell_short_amount || d.sell_amount;
        const fromShort = Math.min(cfg.short_amount, sellAmt);
        if (fromShort > 0) {
          const cs = cfg.short_amount > 0 ? Number((cfg.short_cost * (fromShort / cfg.short_amount)).toFixed(2)) : fromShort;
          cfg.short_amount = Number((cfg.short_amount - fromShort).toFixed(2));
          cfg.short_cost = Number(Math.max(0, cfg.short_cost - cs).toFixed(2));
          cfg.realized_profit = Number((cfg.realized_profit + (fromShort - cs)).toFixed(2));
        }
        vaultData.assets.a_yifangda_bond.short_amount = Number((vaultData.assets.a_yifangda_bond.short_amount + sellAmt).toFixed(2));
        vaultData.assets.a_yifangda_bond.short_cost = Number((vaultData.assets.a_yifangda_bond.short_cost + sellAmt).toFixed(2));
        vaultData.short_lots.push({ date: bj.dateStr, asset_key: "a_yifangda_bond", amount: sellAmt, free_days: 30 });
        const id = `tx-${Date.now()}-${d.key}-SELL`;
        addedIds.push(id);
        txs.push({ id, date: bj.dateStr, time: bj.timeStr, asset_key: d.key, asset_name: d.name, share_class: "C/B类止盈", action: "SELL", amount: sellAmt, cost_delta: -sellAmt, note: "高点止盈转入易方达债B备用" });
      }
    }
    vaultData.pre_apply_backup = { assets: backupAssets, cash_pool: backupCashPool, short_lots: backupShortLots, tx_ids: addedIds };
    vaultData.last_applied_date = bj.dateStr;
    renderAllFromCurrentState();
    showToast("已同步记入手机持仓与收益账本！");
  });

  document.getElementById("btn-undo-apply").addEventListener("click", () => {
    if (!vaultData.pre_apply_backup || !window.confirm("确认撤销最近一次跟单记账吗？")) return;
    vaultData.assets = vaultData.pre_apply_backup.assets;
    if (vaultData.pre_apply_backup.cash_pool) vaultData.cash_pool = vaultData.pre_apply_backup.cash_pool;
    if (vaultData.pre_apply_backup.short_lots) vaultData.short_lots = vaultData.pre_apply_backup.short_lots;
    const ids = new Set(vaultData.pre_apply_backup.tx_ids || []);
    if (vaultData.profit_history?.transactions) {
      vaultData.profit_history.transactions = vaultData.profit_history.transactions.filter((t) => !ids.has(t.id));
    }
    vaultData.pre_apply_backup = null;
    vaultData.last_applied_date = "";
    renderAllFromCurrentState();
    showToast("已撤销最近一次跟单记账！");
  });

  document.getElementById("btn-reset-initial").addEventListener("click", () => {
    const baseStr = localStorage.getItem(LS_BASELINE_KEY);
    if (!baseStr) return showToast("未找到初始基线");
    if (!window.confirm("确认恢复为初始截图持仓（市值 ¥82,702.43 / 本金 ¥80,411.52）吗？")) return;
    vaultData = ensureVaultMigrated(JSON.parse(baseStr));
    vaultData.cash_pool = { dca_cash_total: 43500, dca_cash_remaining: 43500, cjdl_cash_total: 11500, cjdl_cash_remaining: 11500 };
    vaultData.short_lots = [];
    saveVaultLocal();
    renderAllFromCurrentState();
    showToast("已恢复为初始截图持仓基线！");
  });

  document.getElementById("btn-export-vault").addEventListener("click", async () => {
    const text = JSON.stringify(vaultData);
    try {
      await navigator.clipboard.writeText(text);
      showToast("账本 JSON 备份已复制到剪贴板！");
    } catch (_) {
      window.prompt("请复制下面整段账本备份保存：", text);
    }
  });

  document.getElementById("btn-import-vault").addEventListener("click", () => {
    const raw = window.prompt("请粘贴此前复制的账本 JSON 备份：");
    if (!raw) return;
    try {
      const parsed = JSON.parse(raw);
      if (!parsed.assets || !parsed.assets.a_jinxin) throw new Error("格式无效");
      vaultData = ensureVaultMigrated(parsed);
      saveVaultLocal();
      renderAllFromCurrentState();
      showToast("账本备份导入成功！");
    } catch (e) {
      showToast("导入失败：" + e.message);
    }
  });

  document.getElementById("btn-lock-app").addEventListener("click", () => {
    if (!window.confirm("确认上锁并清除本手机浏览器里的已解锁持仓缓存吗？\n（下次打开需重新输入解锁密码）")) return;
    localStorage.removeItem(LS_VAULT_KEY);
    localStorage.removeItem(LS_BASELINE_KEY);
    vaultData = null;
    document.getElementById("inp-auth-pin").value = "";
    document.getElementById("auth-modal").style.display = "flex";
    showToast("已安全上锁！");
  });

  /* ==================== 解锁与启动入口 ==================== */
  async function unlockWithPin(pin) {
    const errEl = document.getElementById("auth-error-msg");
    errEl.textContent = "";
    if (!pin) {
      errEl.textContent = "请输入解锁密码";
      return;
    }
    try {
      const decrypted = await QuantEngine.decryptVault(encVault, pin);
      vaultData = decrypted;
      try {
        localStorage.setItem(LS_BASELINE_KEY, JSON.stringify(decrypted));
        if (document.getElementById("chk-auth-remember").checked) {
          localStorage.setItem(LS_VAULT_KEY, JSON.stringify(decrypted));
        }
      } catch (_) {}
      document.getElementById("auth-modal").style.display = "none";
      document.getElementById("loading-banner").textContent = "解锁成功，正在直连拉取 A股 / 美股实时行情...";
      await refreshAllLiveData(false);
    } catch (e) {
      errEl.textContent = "解锁密码不正确或浏览器不支持解密：" + e.message;
    }
  }

  document.getElementById("btn-auth-submit").addEventListener("click", () => {
    unlockWithPin(document.getElementById("inp-auth-pin").value.trim());
  });
  document.getElementById("inp-auth-pin").addEventListener("keydown", (e) => {
    if (e.key === "Enter") unlockWithPin(e.target.value.trim());
  });

  async function bootstrap() {
    try {
      const cacheBust = Date.now();
      const [mRes, vRes] = await Promise.all([
        fetch(`./data/market_model.json?t=${cacheBust}`, { cache: "no-store" }),
        fetch(`./data/vault.enc.json?t=${cacheBust}`, { cache: "no-store" }),
      ]);
      marketModel = await mRes.json();
      encVault = await vRes.json();

      const savedStr = localStorage.getItem(LS_VAULT_KEY);
      if (savedStr) {
        try {
          const parsed = JSON.parse(savedStr);
          if (parsed && parsed.assets && parsed.assets.a_jinxin) {
            vaultData = ensureVaultMigrated(parsed);
            if (!localStorage.getItem(LS_BASELINE_KEY)) {
              localStorage.setItem(LS_BASELINE_KEY, savedStr);
            }
            await refreshAllLiveData(false);
            return;
          }
        } catch (_) {}
      }
      document.getElementById("auth-modal").style.display = "flex";
    } catch (e) {
      document.getElementById("loading-banner").textContent = "初始化加载模型失败：" + e.message;
    }
  }

  if ("serviceWorker" in navigator) {
    window.addEventListener("load", () => {
      navigator.serviceWorker.register("./sw.js").catch(() => {});
    });
  }

  bootstrap();
})();
