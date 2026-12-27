#!/usr/bin/env python3
"""Generate static SEO landing pages (docs/to/<slug>.html), sitemap.xml, and robots.txt.

Python stdlib only. Reads docs/assets/stationGraph.js directly and reproduces the
same Dijkstra routing + default door-to-door time model used in docs/stations.html.
"""

from __future__ import annotations

import datetime as dt
import html
import json
import math
import pathlib
import re
import urllib.parse

ROOT = pathlib.Path(__file__).resolve().parent.parent
DOCS_DIR = ROOT / "docs"
TO_DIR = DOCS_DIR / "to"
GRAPH_JS = DOCS_DIR / "assets" / "stationGraph.js"
SITE_BASE = "https://seed006.github.io/door-to-door-nav"

HUBS = [
    ("tokyo", "東京"),
    ("shinjuku", "新宿"),
    ("shibuya", "渋谷"),
    ("shinagawa", "品川"),
    ("ikebukuro", "池袋"),
    ("otemachi", "大手町"),
    ("roppongi", "六本木"),
    ("hamamatsucho", "浜松町"),
    ("shimbashi", "新橋"),
    ("akihabara", "秋葉原"),
    ("ueno", "上野"),
    ("osaki", "大崎"),
    ("gotanda", "五反田"),
    ("meguro", "目黒"),
    ("ebisu", "恵比寿"),
    ("ginza", "銀座"),
    ("nihombashi", "日本橋"),
    ("toyosu", "豊洲"),
    ("kamata", "蒲田"),
    ("kawasaki", "川崎"),
]

# Default premises matching docs/stations.html
HOME_EXIT_MIN = 2.0
WALK_MIN = 6.0
SIG_DELAY_MIN = round(WALK_MIN / 3.0) * (40.0 / 60.0)
OFFICE_TOTAL_MIN = 10.0
TOP_N = 25


def load_graph() -> dict:
    raw = GRAPH_JS.read_text(encoding="utf-8")
    m = re.search(r"window\.D2D_GRAPH\s*=\s*(\{.*\})\s*;", raw, flags=re.S)
    if not m:
        raise ValueError(f"Could not parse window.D2D_GRAPH from {GRAPH_JS}")
    return json.loads(m.group(1))


def run_dijkstra(graph: dict, start_nodes: list[int], allow_transfer: bool) -> dict:
    nodes = graph["nodes"]
    adj = graph["adj"]
    n = len(nodes)
    dest_arr_walk = 7.0

    eff = [math.inf] * n
    ride = [0.0] * n
    xfer_sum = [0.0] * n
    xfers = [0] * n
    used_line = [-1] * n
    visited = [False] * n

    for s in start_nodes:
        eff[s] = dest_arr_walk
        used_line[s] = nodes[s][1]

    for _ in range(n):
        u = -1
        best_val = math.inf
        for i in range(n):
            if not visited[i] and eff[i] < best_val:
                best_val = eff[i]
                u = i
        if u == -1:
            break
        visited[u] = True

        for v, cost, is_xfer in adj[u]:
            if not allow_transfer and is_xfer:
                continue
            cand = eff[u] + cost
            if cand < eff[v] - 1e-9:
                eff[v] = cand
                ride[v] = ride[u] + (0.0 if is_xfer else cost)
                xfer_sum[v] = xfer_sum[u] + (cost if is_xfer else 0.0)
                xfers[v] = xfers[u] + (1 if is_xfer else 0)
                used_line[v] = nodes[v][1]

    return {
        "eff": eff,
        "ride": ride,
        "xfer_sum": xfer_sum,
        "xfers": xfers,
        "used_line": used_line,
    }


def build_top_stations(graph: dict, target_name: str, top_n: int = TOP_N) -> list[dict]:
    names = graph["names"]
    lines = graph["lines"]
    nodes = graph["nodes"]

    if target_name not in names:
        raise ValueError(f"Station not found in graph: {target_name}")

    start_nodes = [
        nid
        for nid, node in enumerate(nodes)
        if names[node[0]] == target_name
        or (target_name == "浜松町" and names[node[0]] == "モノレール浜松町")
    ]
    best = run_dijkstra(graph, start_nodes, allow_transfer=True)
    direct = run_dijkstra(graph, start_nodes, allow_transfer=False)

    stations_by_name: dict[str, list[int]] = {}
    for nid, node in enumerate(nodes):
        sname = names[node[0]]
        stations_by_name.setdefault(sname, []).append(nid)

    rows = []
    for sname, nids in stations_by_name.items():
        best_nid = min(nids, key=lambda nid: best["eff"][nid])
        best_eff = best["eff"][best_nid]
        if math.isinf(best_eff):
            continue

        e2p = float(nodes[best_nid][2])
        ride_only = max(0, int(round(best["ride"][best_nid])))
        xfer_min = round(best["xfer_sum"][best_nid], 1)
        xfer_count = int(best["xfers"][best_nid])
        line_name = lines[best["used_line"][best_nid]] if best["used_line"][best_nid] >= 0 else ""

        is_direct_walk = (
            (sname == target_name or (target_name == "浜松町" and sname == "モノレール浜松町"))
            and ride_only == 0
        )
        wait = 0.0 if is_direct_walk else 2.5
        e2p_adj = 0.0 if is_direct_walk else e2p
        xfer_adj = 0.0 if is_direct_walk else xfer_min
        arr_office = (1.5 + min(4.0, OFFICE_TOTAL_MIN)) if is_direct_walk else OFFICE_TOTAL_MIN
        total = round(
            HOME_EXIT_MIN + WALK_MIN + SIG_DELAY_MIN + e2p_adj + wait + ride_only + xfer_adj + arr_office,
            1,
        )

        route_label = (
            f"徒歩直行（{target_name}周辺）"
            if is_direct_walk
            else f"{line_name}等 → {target_name}（乗換{xfer_count}回）"
        )

        direct_alt = None
        if xfer_count > 0:
            d_best = min(nids, key=lambda nid: direct["eff"][nid])
            d_eff = direct["eff"][d_best]
            if not math.isinf(d_eff):
                d_line = lines[direct["used_line"][d_best]] if direct["used_line"][d_best] >= 0 else ""
                direct_alt = {
                    "extra_min": round(max(0.0, d_eff - best_eff), 1),
                    "route": f"{d_line} → {target_name}（直通0回）",
                }

        rows.append(
            {
                "name": sname,
                "total": total,
                "ride": ride_only,
                "xfer": xfer_count,
                "route": route_label,
                "direct_alt": direct_alt,
            }
        )

    rows.sort(key=lambda r: (r["total"], r["ride"], r["name"]))
    return rows[:top_n]


def band_class(total: float) -> str:
    if total <= 30:
        return "green"
    if total <= 40:
        return "blue"
    if total <= 50:
        return "amber"
    return "red"


def render_page(slug: str, station_name: str, rows: list[dict], all_hubs: list[tuple[str, str]]) -> str:
    esc_name = html.escape(station_name)
    canonical = f"{SITE_BASE}/to/{slug}.html"
    map_url = f"../stations.html?to={urllib.parse.quote(station_name)}"
    title = f"{station_name}駅まで本当に近い駅ランキング（実質ドアトゥドア時間） | Door-to-Door 賃貸ナビ"
    desc = (
        f"{station_name}駅を勤務先に、自宅徒歩6分・自宅出る2分・信号待ち・駅構内・乗換・到着後10分まで含めた"
        f"実質ドアトゥドア時間の短い上位25駅を比較。東京23区＋近郊（計535駅・52路線）対応。"
    )

    tr_html = []
    for i, r in enumerate(rows, start=1):
        rounded = int(round(r["total"]))
        xfer_text = "直通0回" if r["xfer"] == 0 else f"{r['xfer']}回"
        alt_html = ""
        if r["direct_alt"]:
            alt_html = (
                f'<span class="alt">直通0回あり: {html.escape(r["direct_alt"]["route"])}'
                f'（+{r["direct_alt"]["extra_min"]}分）</span>'
            )
        tr_html.append(
            f"""            <tr>
              <td class="rank">{i}</td>
              <td><span class="min-badge {band_class(r['total'])}">{rounded}分</span></td>
              <td><strong>{html.escape(r['name'])}</strong></td>
              <td>{html.escape(r['route'])}{alt_html}</td>
              <td>{xfer_text}</td>
              <td>{r['ride']}分</td>
              <td><a class="link-btn" href="../simulator.html?newMin={rounded}">損得試算 →</a></td>
            </tr>"""
        )

    hub_links = "\n".join(
        f'          <a class="hub-pill{" active" if s == slug else ""}" href="{s}.html">{html.escape(n)}</a>'
        for s, n in all_hubs
    )

    json_ld_obj = {
        "@context": "https://schema.org",
        "@graph": [
            {
                "@type": "BreadcrumbList",
                "itemListElement": [
                    {"@type": "ListItem", "position": 1, "name": "トップ", "item": f"{SITE_BASE}/"},
                    {"@type": "ListItem", "position": 2, "name": "駅ランキング", "item": f"{SITE_BASE}/stations.html"},
                    {"@type": "ListItem", "position": 3, "name": f"{station_name}駅", "item": canonical},
                ],
            },
            {
                "@type": "ItemList",
                "name": f"{station_name}駅まで実質ドアトゥドア時間が短い駅（上位10駅）",
                "itemListElement": [
                    {"@type": "ListItem", "position": idx, "name": f"{r['name']}駅（約{int(round(r['total']))}分）"}
                    for idx, r in enumerate(rows[:10], start=1)
                ],
            },
            {
                "@type": "FAQPage",
                "mainEntity": [
                    {
                        "@type": "Question",
                        "name": f"{station_name}駅への実質ドアトゥドア時間はどのように計算していますか？",
                        "acceptedAnswer": {
                            "@type": "Answer",
                            "text": "標準モデルとして、自宅を出る時間2分・自宅から最寄駅までの徒歩6分・信号待ち推定（約1.3分）・駅構内と発車待ち・乗車時間と乗換・到着駅から職場までの徒歩7分・館内EVとゲート3分を合算しています。隣接駅など徒歩直行の方が早い場合は徒歩直行を採用します。",
                        },
                    },
                    {
                        "@type": "Question",
                        "name": "対象エリアとデータ出典は何ですか？",
                        "acceptedAnswer": {
                            "@type": "Answer",
                            "text": "東京23区および川崎・浦安・川口・三鷹などの近郊駅（計535駅・52路線）を対象とし、HeartRails Express API・国土地理院 標高API・OpenStreetMapのオープンデータをもとに算出しています。",
                        },
                    },
                ],
            },
        ],
    }
    json_ld_str = json.dumps(json_ld_obj, ensure_ascii=False, indent=2)

    return f"""<!doctype html>
<html lang="ja">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>{html.escape(title)}</title>
    <meta name="description" content="{html.escape(desc)}" />
    <meta name="theme-color" content="#0f62fe" />
    <link rel="manifest" href="../manifest.webmanifest" />
    <link rel="canonical" href="{canonical}" />
    <meta property="og:type" content="website" />
    <meta property="og:title" content="{html.escape(title)}" />
    <meta property="og:description" content="{html.escape(desc)}" />
    <meta property="og:url" content="{canonical}" />
    <meta property="og:image" content="{SITE_BASE}/assets/ogp.png" />
    <meta property="og:site_name" content="Door-to-Door 賃貸ナビ" />
    <meta name="twitter:card" content="summary_large_image" />
    <script type="application/ld+json">
{json_ld_str}
    </script>
    <style>
      :root {{ --bg: #f4f6f9; --surface: #fff; --border: #e2e8f0; --text: #0f172a; --muted: #475569; --primary: #0f62fe; }}
      * {{ box-sizing: border-box; }}
      body {{ margin: 0; font-family: -apple-system, BlinkMacSystemFont, 'Hiragino Kaku Gothic ProN', 'Yu Gothic UI', sans-serif; background: var(--bg); color: var(--text); line-height: 1.65; }}
      .wrap {{ max-width: 1020px; margin: 0 auto; padding: 0 18px; }}
      header {{ background: var(--surface); border-bottom: 1px solid var(--border); padding: 14px 0; }}
      .nav {{ display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 10px; }}
      .brand {{ font-weight: 800; font-size: 15px; color: var(--text); text-decoration: none; }}
      nav a {{ color: var(--muted); text-decoration: none; font-size: 13px; margin-left: 14px; font-weight: 500; }}
      main {{ padding: 26px 0 48px; }}
      .badge {{ display: inline-block; padding: 3px 10px; border-radius: 999px; background: #e0ecff; color: var(--primary); font-size: 11px; font-weight: 700; margin-bottom: 8px; }}
      h1 {{ margin: 0 0 8px; font-size: clamp(22px, 4vw, 30px); line-height: 1.3; }}
      .lead {{ margin: 0 0 14px; font-size: 14px; color: var(--muted); }}
      .cta-row {{ display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 16px; }}
      .cta {{ display: inline-block; padding: 10px 18px; border-radius: 9px; text-decoration: none; font-size: 13px; font-weight: 700; }}
      .cta-primary {{ background: var(--primary); color: #fff; }}
      .cta-secondary {{ background: var(--surface); color: var(--primary); border: 1px solid #93c5fd; }}
      .cta-dark {{ background: #0f172a; color: #fff; }}
      .assumption {{ background: #f8fafc; border: 1px solid var(--border); border-radius: 10px; padding: 10px 14px; font-size: 12.5px; color: var(--muted); margin-bottom: 14px; }}
      .table-wrap {{ background: var(--surface); border: 1px solid var(--border); border-radius: 12px; overflow-x: auto; }}
      table {{ width: 100%; border-collapse: collapse; font-size: 13px; min-width: 680px; }}
      th, td {{ padding: 10px 12px; text-align: left; border-bottom: 1px solid #f1f5f9; vertical-align: top; }}
      th {{ background: #f8fafc; font-size: 11px; color: var(--muted); font-weight: 700; }}
      td.rank {{ color: #64748b; font-weight: 700; width: 42px; }}
      .min-badge {{ display: inline-block; padding: 2px 9px; border-radius: 999px; font-weight: 800; font-size: 12.5px; color: #fff; white-space: nowrap; }}
      .green {{ background: #059669; }}
      .blue {{ background: #2563eb; }}
      .amber {{ background: #d97706; }}
      .red {{ background: #dc2626; }}
      .alt {{ display: block; font-size: 11px; color: #0369a1; margin-top: 2px; }}
      .link-btn {{ color: var(--primary); font-weight: 700; text-decoration: none; font-size: 12px; white-space: nowrap; }}
      .card {{ background: var(--surface); border: 1px solid var(--border); border-radius: 12px; padding: 18px 20px; margin-top: 18px; }}
      .card h2 {{ margin: 0 0 10px; font-size: 16px; }}
      .hub-grid {{ display: flex; flex-wrap: wrap; gap: 6px; }}
      .hub-pill {{ display: inline-block; padding: 5px 12px; border-radius: 999px; border: 1px solid var(--border); background: #f8fafc; color: #1e293b; text-decoration: none; font-size: 12.5px; font-weight: 600; }}
      .hub-pill.active {{ background: var(--primary); border-color: var(--primary); color: #fff; }}
      footer {{ border-top: 1px solid var(--border); padding: 20px 0 36px; font-size: 12px; color: var(--muted); text-align: center; }}
      footer a {{ color: var(--muted); margin: 0 8px; }}
    </style>
  </head>
  <body>
    <header>
      <div class="wrap nav">
        <a class="brand" href="../index.html">Door-to-Door 賃貸ナビ</a>
        <nav>
          <a href="../index.html">トップ</a>
          <a href="../stations.html">駅ランキング</a>
          <a href="../simulator.html">損得シミュレーター</a>
          <a href="../extension.html">Chrome拡張機能</a>
          <a href="../checklist.html">新生活チェック</a>
        </nav>
      </div>
    </header>

    <main class="wrap">
      <span class="badge">東京23区＋近郊（計535駅・52路線）</span>
      <h1>{esc_name}駅まで「本当に近い」駅ランキング（上位25駅）</h1>
      <p class="lead">
        電車の乗車時間だけでなく、<strong>自宅を出る時間・駅徒歩・信号待ち推定・駅構内・乗換・到着駅から職場まで</strong>を含めた実質ドアトゥドア時間で、{esc_name}駅に通いやすい駅を比較しています。
      </p>

      <div class="cta-row">
        <a class="cta cta-primary" href="{map_url}">地図・条件変更して全535駅を比較 →</a>
        <a class="cta cta-secondary" href="../extension.html">SUUMOで実測（Chrome拡張機能）</a>
        <a class="cta cta-dark" href="../checklist.html">引越し・固定費チェック</a>
      </div>

      <div class="assumption">
        試算前提（標準モデル）：自宅出る <strong>2分</strong> ＋ 駅徒歩 <strong>6分</strong> ＋ 信号待ち推定 <strong>約1.3分</strong> ＋ 駅構内・発車待ち ＋ 電車・乗換 ＋ 到着駅→職場・EV <strong>10分</strong>。条件を変えたり地図上で目的地ピンを指定したい場合は「地図・条件変更して全535駅を比較」から操作できます。
      </div>

      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>#</th>
              <th>実質時間</th>
              <th>駅名</th>
              <th>ルート</th>
              <th>乗換</th>
              <th>乗車</th>
              <th>損得試算</th>
            </tr>
          </thead>
          <tbody>
{chr(10).join(tr_html)}
          </tbody>
        </table>
      </div>

      <section class="card">
        <h2>計算前提・出典</h2>
        <p style="margin:0;font-size:13px;color:var(--muted);">
          標準モデル：自宅出る <strong>2分</strong> ＋ 駅徒歩 <strong>6分</strong> ＋ 信号待ち推定 <strong>約1.3分</strong> ＋ 駅構内・発車待ち・乗車・乗換 ＋ 到着駅→職場 <strong>7分</strong> ＋ 館内EV・ゲート <strong>3分</strong>。対象：東京23区＋近郊（計535駅・52路線）。<br />
          出典：HeartRails Express API / 国土地理院 標高API / OpenStreetMap（地図・経路データをもとにブラウザ側で試算）
        </p>
      </section>

      <section class="card">
        <h2>他の主要駅への実質ドアトゥドア時間を見る</h2>
        <div class="hub-grid">
{hub_links}
        </div>
      </section>
    </main>

    <footer>
      <div class="wrap">
        <a href="../index.html">トップ</a> |
        <a href="../stations.html">駅ランキング</a> |
        <a href="../simulator.html">損得シミュレーター</a> |
        <a href="../extension.html">Chrome拡張機能</a> |
        <a href="../checklist.html">新生活チェック</a> |
        <a href="../privacy.html">プライバシーポリシー</a>
      </div>
    </footer>
    <script>if ('serviceWorker' in navigator) navigator.serviceWorker.register('../sw.js').catch(() => {{}});</script>
  </body>
</html>
"""


def write_sitemap(today: str) -> None:
    urls = [
        f"{SITE_BASE}/",
        f"{SITE_BASE}/stations.html",
        f"{SITE_BASE}/simulator.html",
        f"{SITE_BASE}/extension.html",
        f"{SITE_BASE}/checklist.html",
        f"{SITE_BASE}/privacy.html",
    ] + [f"{SITE_BASE}/to/{slug}.html" for slug, _ in HUBS]

    body = "\n".join(
        f"""  <url>
    <loc>{u}</loc>
    <lastmod>{today}</lastmod>
  </url>"""
        for u in urls
    )
    xml = f"""<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
{body}
</urlset>
"""
    (DOCS_DIR / "sitemap.xml").write_text(xml, encoding="utf-8")


def write_robots() -> None:
    txt = f"""User-agent: *
Allow: /

Sitemap: {SITE_BASE}/sitemap.xml
"""
    (DOCS_DIR / "robots.txt").write_text(txt, encoding="utf-8")


def main() -> None:
    graph = load_graph()
    TO_DIR.mkdir(parents=True, exist_ok=True)
    for slug, station_name in HUBS:
        rows = build_top_stations(graph, station_name, TOP_N)
        out_path = TO_DIR / f"{slug}.html"
        out_path.write_text(render_page(slug, station_name, rows, HUBS), encoding="utf-8")
        print(f"Generated {out_path.relative_to(ROOT)} ({len(rows)} rows, #1={rows[0]['name']} {round(rows[0]['total'])}m)")

    today = dt.date.today().isoformat()
    write_sitemap(today)
    write_robots()
    print(f"Generated docs/sitemap.xml ({6 + len(HUBS)} URLs) and docs/robots.txt")


if __name__ == "__main__":
    main()
