"""
HeartRails Express API から東京23区＋近郊の主要53路線・駅座標・隣接エッジ・
異名近接駅乗換エッジを取得し、ブラウザ側で「任意の目的地駅」へ高速ダイクストラ
探索できる軽量グラフ JS（extension/stationGraph.js）を生成するスクリプト。
"""
import json
import math
import time
import urllib.parse
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT_JS = ROOT / "extension" / "stationGraph.js"
HEADERS = {"User-Agent": "door-to-door-nav/1.0"}

TARGET_LINES = [
    "JR山手線", "JR京浜東北線", "JR東海道本線", "JR上野東京ライン", "JR横須賀線",
    "JR総武線", "JR中央線", "JR総武線快速", "JR埼京線", "JR湘南新宿ライン",
    "JR京葉線", "JR常磐線", "JR常磐線各駅停車",
    "都営浅草線", "都営大江戸線", "都営三田線", "都営新宿線",
    "東京メトロ銀座線", "東京メトロ丸ノ内線", "東京メトロ丸ノ内分岐線",
    "東京メトロ日比谷線", "東京メトロ東西線", "東京メトロ千代田線",
    "東京メトロ有楽町線", "東京メトロ半蔵門線", "東京メトロ南北線",
    "東京メトロ副都心線",
    "新交通ゆりかもめ", "東京りんかい線", "東京モノレール羽田線", "日暮里・舎人ライナー",
    "東急大井町線", "東急池上線", "東急目黒線", "東急東横線", "東急田園都市線", "東急世田谷線",
    "京浜急行本線", "京浜急行空港線", "小田急小田原線", "京王線", "京王新線", "京王井の頭線",
    "西武新宿線", "西武池袋線", "東武伊勢崎線", "東武亀戸線", "東武大師線", "東武東上本線",
    "京成本線", "京成押上線", "京成金町線", "つくばエクスプレス線",
]

LINE_SPEED_M_PER_MIN = {
    "JR東海道本線": 880.0, "JR上野東京ライン": 820.0, "JR横須賀線": 800.0,
    "JR湘南新宿ライン": 820.0, "JR総武線快速": 800.0, "JR中央線": 720.0,
    "JR埼京線": 680.0, "JR京葉線": 720.0, "つくばエクスプレス線": 780.0,
    "東京モノレール羽田線": 780.0, "JR山手線": 560.0, "JR京浜東北線": 580.0,
    "都営浅草線": 580.0, "都営大江戸線": 540.0, "東急世田谷線": 320.0,
    "新交通ゆりかもめ": 480.0,
}

DEEP_LINE_E2P = {
    "都営大江戸線": 4.5, "都営三田線": 3.5, "都営新宿線": 3.5,
    "東京メトロ副都心線": 4.0, "東京メトロ有楽町線": 3.5, "東京メトロ半蔵門線": 3.5,
    "東京メトロ南北線": 4.0, "東京メトロ千代田線": 3.5, "りんかい線": 4.0,
}

LARGE_STATION_E2P_BONUS = {
    "新宿": 1.5, "渋谷": 1.5, "池袋": 1.5, "東京": 1.5, "大手町": 1.5,
    "品川": 1.0, "新橋": 1.0, "上野": 1.0, "秋葉原": 1.0, "北千住": 1.0,
    "横浜": 1.5, "大崎": 0.5, "目黒": 0.5, "五反田": 0.5,
}

NEARBY_TRANSFERS = [
    ("モノレール浜松町", "浜松町", 1.5), ("大門", "浜松町", 5.5),
    ("淡路町", "新御茶ノ水", 4.0), ("淡路町", "小川町", 3.0), ("新御茶ノ水", "小川町", 4.0),
    ("御茶ノ水", "新御茶ノ水", 5.0), ("溜池山王", "国会議事堂前", 4.0), ("赤坂見附", "永田町", 4.5),
    ("銀座", "日比谷", 5.0), ("銀座", "有楽町", 5.0), ("銀座", "銀座一丁目", 5.0),
    ("日比谷", "有楽町", 4.5), ("有楽町", "銀座一丁目", 4.5),
    ("三越前", "日本橋", 6.0), ("三越前", "新日本橋", 4.0), ("東銀座", "築地", 6.0),
    ("春日", "後楽園", 4.0), ("人形町", "水天宮前", 5.5), ("人形町", "浜町", 6.5),
    ("虎ノ門", "虎ノ門ヒルズ", 5.0), ("上野", "京成上野", 5.5), ("上野", "上野御徒町", 6.0),
    ("御徒町", "上野御徒町", 3.5), ("御徒町", "仲御徒町", 4.5), ("上野御徒町", "仲御徒町", 3.5),
    ("蔵前", "浅草橋", 8.0), ("国際展示場", "有明", 4.5), ("品川", "北品川", 8.0),
    ("新橋", "内幸町", 7.0), ("汐留", "新橋", 5.5), ("飯田橋", "牛込神楽坂", 7.0),
    ("馬喰町", "馬喰横山", 4.5), ("馬喰横山", "東日本橋", 3.5), ("馬喰町", "東日本橋", 5.0),
    ("本郷三丁目", "水道橋", 8.0), ("京橋", "宝町", 4.5), ("東京", "大手町", 6.5),
    ("東京", "二重橋前", 6.0), ("新宿", "新宿西口", 4.5), ("新宿", "都庁前", 7.0),
    ("中野坂上", "西新宿五丁目", 8.0), ("住吉", "菊川", 8.0), ("神保町", "竹橋", 7.5),
    ("大井町", "下神明", 8.0), ("中延", "荏原中延", 6.5), ("戸越", "戸越銀座", 3.5),
    ("五反田", "大崎広小路", 5.0), ("東新宿", "新宿三丁目", 7.5), ("西早稲田", "高田馬場", 8.0),
    ("雑司が谷", "鬼子母神前", 3.0),
]


def haversine_m(lat1, lng1, lat2, lng2):
    R = 6371000.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    a = math.sin(math.radians(lat2 - lat1) / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(math.radians(lng2 - lng1) / 2) ** 2
    return 2 * R * math.asin(math.sqrt(a))


def fetch_line_stations(line_name: str):
    url = "https://express.heartrails.com/api/json?method=getStations&line=" + urllib.parse.quote(line_name)
    req = urllib.request.Request(url, headers=HEADERS)
    with urllib.request.urlopen(req, timeout=12) as r:
        return json.loads(r.read().decode("utf-8")).get("response", {}).get("station", [])


def in_box(lat: float, lng: float) -> bool:
    return 35.51 <= lat <= 35.84 and 139.55 <= lng <= 139.96


def main():
    lines_idx = []
    line_to_id = {}
    node_map = {}  # (station_name, line_id) -> node_id
    nodes = []     # [nameIdx, lineId, e2p]
    station_names = []
    name_to_idx = {}
    station_coords = {}  # nameIdx -> [lat, lng]
    station_lines = {}   # name -> list of node_ids
    edges = {}           # node_id -> list of [to_id, cost_10, is_xfer(0/1)]

    def get_line_id(line_name):
        if line_name not in line_to_id:
            line_to_id[line_name] = len(lines_idx)
            lines_idx.append(line_name)
        return line_to_id[line_name]

    def get_name_idx(sname, lat, lng):
        if sname not in name_to_idx:
            idx = len(station_names)
            name_to_idx[sname] = idx
            station_names.append(sname)
            station_coords[idx] = [round(lat, 5), round(lng, 5)]
        return name_to_idx[sname]

    def get_node_id(sname, line_name, lat, lng):
        lid = get_line_id(line_name)
        key = (sname, lid)
        if key not in node_map:
            nidx = get_name_idx(sname, lat, lng)
            e2p = round(DEEP_LINE_E2P.get(line_name, 2.5) + LARGE_STATION_E2P_BONUS.get(sname, 0.0), 1)
            nid = len(nodes)
            node_map[key] = nid
            nodes.append([nidx, lid, e2p])
            station_lines.setdefault(sname, []).append(nid)
        return node_map[key]

    def add_edge(u, v, cost, is_xfer):
        edges.setdefault(u, []).append([v, round(cost, 1), 1 if is_xfer else 0])

    for line in TARGET_LINES:
        try:
            st_list = fetch_line_stations(line)
        except Exception as e:
            print(f"[skip] {line}: {e}")
            continue
        if not st_list:
            continue
        print(f"[ok] {line}: {len(st_list)}")
        # 東京ボックス内の駅のみノード化（軽量化）
        line_nids = []
        for s in st_list:
            lat, lng = float(s["y"]), float(s["x"])
            if not in_box(lat, lng):
                line_nids.append(None)
                continue
            nid = get_node_id(s["name"], line, lat, lng)
            line_nids.append((nid, lat, lng))

        speed = LINE_SPEED_M_PER_MIN.get(line, 600.0)
        for i in range(len(line_nids) - 1):
            a, b = line_nids[i], line_nids[i + 1]
            if a is None or b is None:
                continue
            dist = haversine_m(a[1], a[2], b[1], b[2])
            if dist > 12000:
                continue
            seg = max(1.1, dist / speed + 0.55)
            add_edge(a[0], b[0], seg, False)
            add_edge(b[0], a[0], seg, False)

        if line == "JR山手線" and line_nids[0] and line_nids[-1]:
            a, b = line_nids[0], line_nids[-1]
            dist = haversine_m(a[1], a[2], b[1], b[2])
            if dist < 4000:
                seg = max(1.1, dist / speed + 0.55)
                add_edge(a[0], b[0], seg, False)
                add_edge(b[0], a[0], seg, False)
        time.sleep(0.06)

    # 同名駅乗換
    for sname, nids in station_lines.items():
        uniq = list(dict.fromkeys(nids))
        for i in range(len(uniq)):
            for j in range(i + 1, len(uniq)):
                u, v = uniq[i], uniq[j]
                l1, l2 = lines_idx[nodes[u][1]], lines_idx[nodes[v][1]]
                xfer = 10.5 if "ゆりかもめ" in (l1 + l2) else 6.5
                add_edge(u, v, xfer, True)
                add_edge(v, u, xfer, True)

    # 異名近接駅乗換
    for a_name, b_name, walk_min in NEARBY_TRANSFERS:
        for u in station_lines.get(a_name, []):
            for v in station_lines.get(b_name, []):
                if {a_name, b_name} == {"モノレール浜松町", "浜松町"}:
                    add_edge(u, v, walk_min, False)
                    add_edge(v, u, walk_min, False)
                else:
                    add_edge(u, v, walk_min + 2.0, True)
                    add_edge(v, u, walk_min + 2.0, True)

    adj_list = [edges.get(i, []) for i in range(len(nodes))]
    coords_list = [station_coords[i] for i in range(len(station_names))]

    graph = {
        "lines": lines_idx,
        "names": station_names,
        "coords": coords_list,
        "nodes": nodes,       # [nameIdx, lineId, e2p]
        "adj": adj_list,      # adj[nodeId] = [[toNodeId, costMin, isXfer], ...]
    }
    js = (
        "// 自動生成: scripts/build_tokyo_graph.py（HeartRails Express オープンAPIベース）\n"
        "// ブラウザ側で任意の目的地駅（東京23区＋近郊 全駅）への最短経路を高速計算するグラフ\n"
        f"window.D2D_GRAPH = {json.dumps(graph, ensure_ascii=False, separators=(',', ':'))};\n"
    )
    OUT_JS.write_text(js, encoding="utf-8")
    size_kb = round(OUT_JS.stat().st_size / 1024, 1)
    print(f"Done! {len(station_names)} stations, {len(nodes)} nodes -> {OUT_JS} ({size_kb} KB)")


if __name__ == "__main__":
    main()
