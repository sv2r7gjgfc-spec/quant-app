# -*- coding: utf-8 -*-
"""公共仓库定时自动刷新公开基金权重、重仓股与技术均线骨架（绝对不含任何个人资金信息）。"""
import json
import re
from datetime import datetime, timedelta, timezone
from pathlib import Path
import numpy as np
import pandas as pd
import requests

BASE_DIR = Path(__file__).resolve().parent.parent
MODEL_PATH = BASE_DIR / "data" / "market_model.json"
HEADERS = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0.0.0 Safari/537.36",
    "Referer": "https://fund.eastmoney.com/",
}
BJ_TZ = timezone(timedelta(hours=8))

def _to_tx(code: str) -> str:
    c = code.strip()
    if c.startswith(("sh", "sz", "bj")):
        return c
    if c.startswith(("5", "6", "9")):
        return f"sh{c}"
    return f"sz{c}"

def _fetch_pz(code: str) -> dict:
    r = requests.get(f"https://fund.eastmoney.com/pingzhongdata/{code}.js", headers=HEADERS, timeout=12)
    r.raise_for_status()
    t = r.text
    def ex(vn, dfv):
        m = re.search(rf"var\s+{vn}\s*=\s*(.*?);\s*(?:var|/\*|$)", t, re.S) or re.search(rf"var\s+{vn}\s*=\s*(.*?);", t)
        if not m:
            return dfv
        try:
            return json.loads(m.group(1).strip())
        except Exception:
            return dfv
    ac = ex("Data_ACWorthTrend", [])
    alloc = ex("Data_assetAllocation", {})
    eq_r, bd_r = 0.0, 0.0
    if isinstance(alloc, dict) and alloc.get("series"):
        for s in alloc["series"]:
            vals = s.get("data") or []
            if vals:
                lv = vals[-1]
                v = float(lv) if not isinstance(lv, dict) else float(lv.get("y", 0))
                if "股票" in s.get("name", ""):
                    eq_r = v / 100.0
                elif "债券" in s.get("name", ""):
                    bd_r = v / 100.0
    pts = []
    for it in ac:
        if isinstance(it, list) and len(it) >= 2 and it[1] is not None:
            pts.append((pd.to_datetime(datetime.fromtimestamp(it[0] / 1000.0).strftime("%Y-%m-%d")), float(it[1])))
    s = pd.Series({d: v for d, v in pts}, dtype=float).sort_index()
    return {"eq_ratio": round(eq_r, 4), "bond_ratio": round(bd_r, 4), "series": s}

def _fetch_top10(code: str) -> list:
    r = requests.get(
        f"https://fundf10.eastmoney.com/FundArchivesDatas.aspx?type=jjcc&code={code}&topline=10",
        headers={"User-Agent": HEADERS["User-Agent"], "Referer": "https://fundf10.eastmoney.com/"},
        timeout=10,
    )
    r.raise_for_status()
    tbl = r.text.split("</table>")[0] if "</table>" in r.text else r.text
    rows = re.findall(r"<td><a[^>]*>(\d{6})</a></td>\s*<td[^>]*><a[^>]*>([^<]+)</a></td>.*?<td[^>]*>([\d\.]+)%</td>", tbl, re.S)
    return [{"code": c, "symbol": _to_tx(c), "name": n.strip(), "weight": round(float(w)/100.0, 4)} for c, n, w in rows[:10]]

def _fetch_kline(sym: str) -> pd.Series:
    pairs = {}
    for yr in range(2018, datetime.now(BJ_TZ).year + 1, 2):
        ye = min(yr + 1, datetime.now(BJ_TZ).year)
        try:
            r = requests.get(f"https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param={sym},day,{yr}-01-01,{ye}-12-31,640,qfq", timeout=10)
            p = r.json().get("data", {}).get(sym, {})
            for row in (p.get("qfqday") or p.get("day") or []):
                if len(row) >= 3:
                    pairs[row[0]] = float(row[2])
        except Exception:
            continue
    s = pd.Series({pd.to_datetime(d): v for d, v in sorted(pairs.items())}, dtype=float).sort_index()
    return s

def _splice(base_s: pd.Series, target_s: pd.Series) -> pd.Series:
    if base_s.empty:
        return target_s
    if target_s.empty:
        return base_s
    early = base_s[base_s.index < target_s.index.min()]
    if early.empty:
        return target_s
    norm = target_s / float(target_s.iloc[0]) * float(early.iloc[-1])
    return pd.concat([early, norm]).sort_index()

def _rsi(s: pd.Series, w: int = 14) -> pd.Series:
    d = s.diff()
    g = d.clip(lower=0.0).ewm(alpha=1.0/w, min_periods=w, adjust=False).mean()
    l = (-d.clip(upper=0.0)).ewm(alpha=1.0/w, min_periods=w, adjust=False).mean()
    rs = g / l.replace(0.0, np.nan)
    return (100.0 - 100.0 / (1.0 + rs)).fillna(50.0)

def main():
    model = json.loads(MODEL_PATH.read_text(encoding="utf-8"))
    pz_008163 = _fetch_pz("008163")
    pz_100032 = _fetch_pz("100032")
    pz_002849 = _fetch_pz("002849")
    pz_003376 = _fetch_pz("003376")
    pz_001122 = _fetch_pz("001122")
    pz_110017 = _fetch_pz("110017")
    s_cjdl = _fetch_kline("sh600900")
    s_hl = _splice(pz_100032["series"], pz_008163["series"])
    s_ndx = _splice(_fetch_pz("160213")["series"], _fetch_pz("016452")["series"])
    s_sp = _splice(_fetch_pz("050025")["series"], _fetch_pz("017641")["series"])
    series_map = {
        "a_hongli50": s_hl,
        "a_jinxin": pz_002849["series"],
        "a_cjdl": s_cjdl,
        "a_guokai_bond": pz_003376["series"],
        "a_penghua": pz_001122["series"],
        "a_yifangda_bond": pz_110017["series"],
        "us_sp500": s_sp,
        "us_ndx100": s_ndx,
    }
    for k, s in series_map.items():
        s = s[s.index >= pd.to_datetime("2018-01-01")].dropna()
        if len(s) < 30:
            continue
        ma10 = s.rolling(10, min_periods=5).mean()
        ma20 = s.rolling(20, min_periods=10).mean()
        ma250 = s.rolling(250, min_periods=60).mean()
        std250 = s.rolling(250, min_periods=60).std().replace(0.0, np.nan)
        z250 = ((s - ma250) / std250).fillna(0.0)
        ratio250 = (s / ma250 - 1.0).fillna(0.0)
        vp = (0.5 * (z250.rolling(1260, min_periods=120).rank(pct=True) * 100.0) + 0.5 * (ratio250.rolling(1260, min_periods=120).rank(pct=True) * 100.0)).fillna(50.0)
        r14 = _rsi(s, 14)
        h20 = s.rolling(20, min_periods=5).max()
        h60 = s.rolling(60, min_periods=10).max()
        h250 = s.rolling(250, min_periods=20).max()
        vol14 = s.pct_change().abs().rolling(14, min_periods=5).mean().fillna(0.01) * 100.0

        am = model["assets_meta"][k]
        cur_px = float(s.iloc[-1])
        ma250_v = float(ma250.iloc[-1])
        h60_v = float(h60.iloc[-1])
        am.update({
            "last_price": round(cur_px, 4),
            "ma10": round(float(ma10.iloc[-1]), 4),
            "ma20": round(float(ma20.iloc[-1]), 4),
            "ma250": round(ma250_v, 4),
            "high20": round(float(h20.iloc[-1]), 4),
            "high60": round(h60_v, 4),
            "high250": round(float(h250.iloc[-1]), 4),
            "val_pct": round(float(vp.iloc[-1]), 1),
            "val_pct_max15": round(float(vp.rolling(15, min_periods=1).max().iloc[-1]), 1),
            "rsi14": round(float(r14.iloc[-1]), 1),
            "rsi_max15": round(float(r14.rolling(15, min_periods=1).max().iloc[-1]), 1),
            "dd20": round(float((cur_px / float(h20.iloc[-1]) - 1.0) * 100.0), 2),
            "dd60": round(float((cur_px / h60_v - 1.0) * 100.0), 2),
            "dd250": round(float((cur_px / float(h250.iloc[-1]) - 1.0) * 100.0), 2),
            "vol14_pct": round(float(vol14.iloc[-1]), 2),
            "below_ma20": bool(cur_px < float(ma20.iloc[-1])),
        })
        if k == "a_cjdl":
            dps = float(am.get("dividend_per_share", 1.0))
            bt = round(max(dps / 0.0345, min(ma250_v * 0.985, h60_v * 0.94)), 2)
            am["buy_trigger_price"] = bt
            am["deep_buy_trigger_price"] = round(min(bt * 0.94, dps / 0.0375), 2)
            am["sell_trigger_price"] = round(max(ma250_v * 1.18, dps / 0.0285), 2)

    model["funds_meta"]["a_hongli50"] = {"eq_ratio": pz_008163["eq_ratio"] or 0.94, "bond_ratio": pz_008163["bond_ratio"], "top10": _fetch_top10("008163")}
    model["funds_meta"]["a_jinxin"] = {"eq_ratio": pz_002849["eq_ratio"], "bond_ratio": pz_002849["bond_ratio"], "top10": _fetch_top10("002849")}
    model["funds_meta"]["a_guokai_bond"] = {"eq_ratio": 0.0, "bond_ratio": pz_003376["bond_ratio"] or 0.95, "top10": []}
    model["funds_meta"]["a_penghua"] = {"eq_ratio": pz_001122["eq_ratio"], "bond_ratio": pz_001122["bond_ratio"], "top10": _fetch_top10("001122")}
    model["funds_meta"]["a_yifangda_bond"] = {"eq_ratio": pz_110017["eq_ratio"], "bond_ratio": pz_110017["bond_ratio"], "top10": _fetch_top10("110017")}

    # 晚间同步校准公开预估模型（只涉及公开基金净值涨跌与系数）
    try:
        jj_map = {
            "a_hongli50": "jj008163", "a_jinxin": "jj002849", "a_guokai_bond": "jj003376",
            "a_penghua": "jj001122", "a_yifangda_bond": "jj110017", "us_sp500": "jj017641", "us_ndx100": "jj016452",
        }
        bond_keys = {"a_guokai_bond", "a_yifangda_bond"}
        mixed_keys = {"a_jinxin", "a_penghua", "a_yifangda_bond"}
        syms = ["sh000300", "sh515450", "sh511260", "sh511010", "usINX", "usNDX"] + list(jj_map.values())
        for fk_t in ("a_jinxin", "a_penghua", "a_yifangda_bond"):
            for h_t in model["funds_meta"].get(fk_t, {}).get("top10", []):
                if h_t.get("symbol") and h_t["symbol"] not in syms:
                    syms.append(h_t["symbol"])
        qmap = {}
        for i_b in range(0, len(syms), 45):
            resp_q = requests.get("https://qt.gtimg.cn/q=" + ",".join(syms[i_b : i_b + 45]), headers={"User-Agent": HEADERS["User-Agent"]}, timeout=10)
            for ln in resp_q.text.strip().split(";"):
                if "=" not in ln:
                    continue
                lf, rg = ln.split("=", 1)
                sy = lf.replace("v_", "").strip()
                pts_q = rg.strip().strip('"').split("~")
                if sy.startswith("jj") and len(pts_q) > 8:
                    qmap[sy] = {"pct": round(float(pts_q[7] or 0), 2), "nav_date": pts_q[8].strip()}
                elif len(pts_q) > 32:
                    px_q = float(pts_q[3] or 0)
                    pv_q = float(pts_q[4] or px_q)
                    pct_q = float(pts_q[32]) if pts_q[32] else ((px_q - pv_q) / pv_q * 100.0 if pv_q else 0.0)
                    qmap[sy] = {"price": px_q, "pct": round(pct_q, 2), "time": pts_q[30] if len(pts_q) > 30 else ""}

        est_m = model.setdefault("estimation_model", {"version": "1.0.0", "updated_at": "", "assets": {}})
        est_assets = est_m.setdefault("assets", {})
        hs_p = float(qmap.get("sh000300", {}).get("pct", 0.0))
        bd_10y = float(qmap.get("sh511260", {}).get("pct", 0.0))
        bd_etf = float(qmap.get("sh511010", {}).get("pct", 0.0))
        sh_ts = str(qmap.get("sh000300", {}).get("time", ""))
        sh_dt = f"{sh_ts[:4]}-{sh_ts[4:6]}-{sh_ts[6:8]}" if len(sh_ts) >= 8 else ""
        us_dt = str(qmap.get("usINX", {}).get("time", "")).split(" ")[0]

        def _est_raw(fk_e):
            if fk_e == "a_hongli50" and float(qmap.get("sh515450", {}).get("price", 0)) > 0:
                return round(float(qmap["sh515450"]["pct"]) * 0.95, 2)
            if fk_e == "a_guokai_bond":
                anc = bd_10y if float(qmap.get("sh511260", {}).get("price", 0)) > 0 else bd_etf
                bdr = float(model["funds_meta"].get("a_guokai_bond", {}).get("bond_ratio", 0.95))
                return round(anc * min(1.0, max(0.88, bdr)), 2)
            if fk_e == "us_sp500":
                return round(float(qmap.get("usINX", {}).get("pct", 0.0)), 2)
            if fk_e == "us_ndx100":
                return round(float(qmap.get("usNDX", {}).get("pct", 0.0)), 2)
            fm_e = model["funds_meta"].get(fk_e, {})
            eq_r = float(fm_e.get("eq_ratio", 0.0))
            bd_r = float(fm_e.get("bond_ratio", 0.0))
            t10 = fm_e.get("top10", [])
            tw, tc, vp = 0.0, 0.0, []
            for h_e in t10:
                hq = qmap.get(h_e.get("symbol", ""))
                if hq:
                    w_e = float(h_e.get("weight", 0))
                    tw += w_e
                    tc += w_e * float(hq["pct"])
                    vp.append(float(hq["pct"]))
            avg_t = float(np.mean(vp)) if vp else hs_p
            return round(tc + max(0.0, eq_r - tw) * (0.5 * avg_t + 0.5 * hs_p) + bd_r * bd_etf, 2)

        for fk_u, jj_u in jj_map.items():
            ent = est_assets.setdefault(fk_u, {"beta": 1.0, "hs300_adj": 0.0, "alpha": 0.0, "ema_abs_err": 0.0, "auto_tuned_count": 0, "last_calibrated_date": "", "last_tuned_date": "", "last_tune_note": "", "pending": {}, "history": []})
            pending_u = ent.setdefault("pending", {})
            hist_u = ent.setdefault("history", [])
            h_dates = {str(x.get("date", "")) for x in hist_u}
            ref_d = us_dt if fk_u.startswith("us_") else sh_dt
            raw_v = _est_raw(fk_u)
            b_v = float(ent.get("beta", 1.0))
            hs_v = float(ent.get("hs300_adj", 0.0)) if fk_u in mixed_keys else 0.0
            a_v = float(ent.get("alpha", 0.0))
            cal_v = round(b_v * raw_v + hs_v * hs_p + a_v, 2)
            if ref_d and ref_d not in h_dates:
                pending_u[ref_d] = {"raw_est": raw_v, "est_pct": cal_v, "hs300_pct": hs_p, "bond_pct": bd_10y or bd_etf}
            jj_info = qmap.get(jj_u) or {}
            act_dt = str(jj_info.get("nav_date", ""))
            if act_dt and len(act_dt) == 10 and act_dt not in h_dates and (act_dt in pending_u or act_dt == ref_d):
                src_u = pending_u.pop(act_dt, None) or {"raw_est": raw_v, "est_pct": cal_v, "hs300_pct": hs_p, "bond_pct": bd_10y or bd_etf}
                act_p = round(float(jj_info.get("pct", 0.0)), 2)
                err_v = round(float(src_u["est_pct"]) - act_p, 2)
                rec_u = {"date": act_dt, "raw_est": float(src_u["raw_est"]), "est_pct": float(src_u["est_pct"]), "actual_pct": act_p, "error": err_v, "hs300_pct": float(src_u["hs300_pct"]), "bond_pct": float(src_u["bond_pct"]), "tuned": False}
                hist_u.append(rec_u)
                del hist_u[:-30]
                ent["last_calibrated_date"] = act_dt
                th_v, a_lim = (0.05, 0.08) if fk_u in bond_keys else (0.20, 0.15)
                r5 = [abs(float(x.get("error", 0))) for x in hist_u[-5:]]
                if abs(err_v) >= th_v or (len(hist_u) >= 5 and sum(r5) / len(r5) >= th_v * 0.75):
                    ob, ohs, oa = b_v, hs_v, a_v
                    if len(hist_u) >= 5:
                        nn = len(hist_u)
                        ww = np.array([0.92 ** (nn - 1 - idx) for idx in range(nn)], dtype=float)
                        yv = np.array([float(x["actual_pct"]) for x in hist_u], dtype=float)
                        rv = np.array([float(x["raw_est"]) for x in hist_u], dtype=float)
                        if fk_u in mixed_keys:
                            hv = np.array([float(x.get("hs300_pct", 0)) for x in hist_u], dtype=float)
                            Xm = np.column_stack([rv, hv, np.ones(nn)])
                            reg = np.diag([2.5, 4.0, 8.0])
                            cf = np.linalg.solve(Xm.T @ np.diag(ww) @ Xm + reg, Xm.T @ np.diag(ww) @ yv + reg @ np.array([1.0, 0.0, 0.0]))
                            b_v = round(max(0.45, min(1.45, float(cf[0]))), 3)
                            hs_v = round(max(-0.35, min(0.35, float(cf[1]))), 3)
                            a_v = round(max(-a_lim, min(a_lim, float(cf[2]))), 3)
                        else:
                            Xm = np.column_stack([rv, np.ones(nn)])
                            reg = np.diag([2.5, 8.0])
                            cf = np.linalg.solve(Xm.T @ np.diag(ww) @ Xm + reg, Xm.T @ np.diag(ww) @ yv + reg @ np.array([1.0, 0.0]))
                            b_v = round(max(0.45, min(1.45, float(cf[0]))), 3)
                            a_v = round(max(-a_lim, min(a_lim, float(cf[1]))), 3)
                    else:
                        ey = act_p - float(src_u["est_pct"])
                        cr = 0.03 if fk_u in bond_keys else 0.35
                        ur = float(src_u["raw_est"])
                        uh = float(src_u["hs300_pct"])
                        b_v = round(max(0.45, min(1.45, b_v + 0.55 * ey * ur / (ur * ur + cr))), 3)
                        if fk_u in mixed_keys and abs(uh) >= 0.2:
                            hs_v = round(max(-0.35, min(0.35, hs_v + 0.20 * ey * uh / (uh * uh + 0.5))), 3)
                        a_v = round(max(-a_lim, min(a_lim, a_v + 0.15 * ey)), 3)
                    ent["beta"], ent["hs300_adj"], ent["alpha"] = b_v, hs_v, a_v
                    ent["auto_tuned_count"] = int(ent.get("auto_tuned_count", 0)) + 1
                    ent["last_tuned_date"] = act_dt
                    ent["last_tune_note"] = f"{act_dt[5:]} 偏差 {err_v:+.2f}% → 已自动校准 β: {ob:.2f}→{b_v:.2f}, α: {a_v:+.2f}%（次日生效）"
                    rec_u["tuned"] = True
        est_m["updated_at"] = datetime.now(BJ_TZ).strftime("%Y-%m-%d %H:%M:%S")
    except Exception as _ce:
        print("Estimation calibrate skip:", _ce)

    model["updated_at"] = datetime.now(BJ_TZ).strftime("%Y-%m-%d %H:%M:%S")
    model["history_end"] = s_cjdl.index[-1].strftime("%Y-%m-%d")
    MODEL_PATH.write_text(json.dumps(model, ensure_ascii=False, indent=2), encoding="utf-8")
    print("Updated public market_model.json:", model["updated_at"])

if __name__ == "__main__":
    main()
