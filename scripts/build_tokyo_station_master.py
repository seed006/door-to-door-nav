"""
HeartRails Express API（無料・APIキー不要）から東京都23区を通る全主要路線の
駅座標・隣接関係を取得し、ダイクストラ法で全駅 → 指定目的地（デフォルト: 東京駅エリア）
への最短所要時間・乗換回数を一括計算して extension/stationData.js を生成する汎用スクリプト。

使い方:
  python scripts/build_tokyo_station_master.py
  python scripts/build_tokyo_station_master.py --label "勤務先" --targets "渋谷:6.0,表参道:8.0"
"""
import argparse
import heapq
import json
import math
import time
import urllib.parse
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT_JS = ROOT / "extension" / "stationData.js"

HEADERS = {"User-Agent": "door-to-door-rental-nav/0.2"}

TARGET_LINES = [
    # JR
    "JR山手線",
    "JR京浜東北線",
    "JR東海道本線",
    "JR上野東京ライン",
    "JR横須賀線",
    "JR総武線",
    "JR中央線",
    "JR総武線快速",
    "JR埼京線",
    "JR湘南新宿ライン",
    "JR京葉線",
    "JR常磐線",
    "JR常磐線各駅停車",
    # 都営
    "都営浅草線",
    "都営大江戸線",
    "都営三田線",
    "都営新宿線",
    # 東京メトロ
    "東京メトロ銀座線",
    "東京メトロ丸ノ内線",
    "東京メトロ丸ノ内分岐線",
    "東京メトロ日比谷線",
    "東京メトロ東西線",
    "東京メトロ千代田線",
    "東京メトロ有楽町線",
    "東京メトロ半蔵門線",
    "東京メトロ南北線",
    "東京メトロ副都心線",
    # 臨海・新交通
    "新交通ゆりかもめ",
    "東京りんかい線",
    "東京モノレール羽田線",
    "日暮里・舎人ライナー",
    # 私鉄（23区乗入）
    "東急大井町線",
    "東急池上線",
    "東急目黒線",
    "東急東横線",
    "東急田園都市線",
    "東急世田谷線",
    "京浜急行本線",
    "京浜急行空港線",
    "小田急小田原線",
    "京王線",
    "京王新線",
    "京王井の頭線",
    "西武新宿線",
    "西武池袋線",
    "東武伊勢崎線",
    "東武亀戸線",
    "東武大師線",
    "東武東上本線",
    "京成本線",
    "京成押上線",
    "京成金町線",
    "つくばエクスプレス線",
]

# 朝ラッシュ時に実際に速い幹線・快速系のみ表定速度（m/分）を現実寄りに設定
LINE_SPEED_M_PER_MIN = {
    "JR東海道本線": 880.0,
    "JR上野東京ライン": 820.0,
    "JR横須賀線": 800.0,
    "JR湘南新宿ライン": 820.0,
    "JR総武線快速": 800.0,
    "JR中央線": 720.0,
    "JR埼京線": 680.0,
    "JR京葉線": 720.0,
    "つくばエクスプレス線": 780.0,
    "東京モノレール羽田線": 780.0,
    "JR山手線": 560.0,
    "JR京浜東北線": 580.0,
    "都営浅草線": 580.0,
    "都営大江戸線": 540.0,
    "東急世田谷線": 320.0,
    "新交通ゆりかもめ": 480.0,
}

DEEP_LINE_E2P = {
    "都営大江戸線": 4.5,
    "都営三田線": 3.5,
    "都営新宿線": 3.5,
    "東京メトロ副都心線": 4.0,
    "東京メトロ有楽町線": 3.5,
    "東京メトロ半蔵門線": 3.5,
    "東京メトロ南北線": 4.0,
    "東京メトロ千代田線": 3.5,
    "りんかい線": 4.0,
}

LARGE_STATION_E2P_BONUS = {
    "新宿": 1.5,
    "渋谷": 1.5,
    "池袋": 1.5,
    "東京": 1.5,
    "大手町": 1.5,
    "品川": 1.0,
    "新橋": 1.0,
    "上野": 1.0,
    "秋葉原": 1.0,
    "北千住": 1.0,
    "横浜": 1.5,
    "大崎": 0.5,
    "目黒": 0.5,
    "五反田": 0.5,
}

NEARBY_TRANSFERS = [
    ("モノレール浜松町", "浜松町", 1.5),
    ("大門", "浜松町", 5.5),
    ("淡路町", "新御茶ノ水", 4.0),
    ("淡路町", "小川町", 3.0),
    ("新御茶ノ水", "小川町", 4.0),
    ("御茶ノ水", "新御茶ノ水", 5.0),
    ("溜池山王", "国会議事堂前", 4.0),
    ("赤坂見附", "永田町", 4.5),
    ("銀座", "日比谷", 5.0),
    ("銀座", "有楽町", 5.0),
    ("銀座", "銀座一丁目", 5.0),
    ("日比谷", "有楽町", 4.5),
    ("有楽町", "銀座一丁目", 4.5),
    ("三越前", "日本橋", 6.0),
    ("三越前", "新日本橋", 4.0),
    ("東銀座", "築地", 6.0),
    ("春日", "後楽園", 4.0),
    ("人形町", "水天宮前", 5.5),
    ("人形町", "浜町", 6.5),
    ("虎ノ門", "虎ノ門ヒルズ", 5.0),
    ("上野", "京成上野", 5.5),
    ("上野", "上野御徒町", 6.0),
    ("御徒町", "上野御徒町", 3.5),
    ("御徒町", "仲御徒町", 4.5),
    ("上野御徒町", "仲御徒町", 3.5),
    ("蔵前", "浅草橋", 8.0),
    ("国際展示場", "有明", 4.5),
    ("品川", "北品川", 8.0),
    ("新橋", "内幸町", 7.0),
    ("汐留", "新橋", 5.5),
    ("飯田橋", "牛込神楽坂", 7.0),
    ("馬喰町", "馬喰横山", 4.5),
    ("馬喰横山", "東日本橋", 3.5),
    ("馬喰町", "東日本橋", 5.0),
    ("本郷三丁目", "水道橋", 8.0),
    ("京橋", "宝町", 4.5),
    ("東京", "大手町", 6.5),
    ("東京", "二重橋前", 6.0),
    ("新宿", "新宿西口", 4.5),
    ("新宿", "都庁前", 7.0),
    ("中野坂上", "西新宿五丁目", 8.0),
    ("住吉", "菊川", 8.0),
    ("神保町", "竹橋", 7.5),
    ("大井町", "下神明", 8.0),
    ("中延", "荏原中延", 6.5),
    ("戸越", "戸越銀座", 3.5),
    ("五反田", "大崎広小路", 5.0),
    ("東新宿", "新宿三丁目", 7.5),
    ("西早稲田", "高田馬場", 8.0),
    ("雑司が谷", "鬼子母神前", 3.0),
]


def haversine_m(lat1, lng1, lat2, lng2):
    R = 6371000.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lng2 - lng1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * R * math.asin(math.sqrt(a))


def fetch_line_stations(line_name: str):
    url = "https://express.heartrails.com/api/json?method=getStations&line=" + urllib.parse.quote(line_name)
    req = urllib.request.Request(url, headers=HEADERS)
    with urllib.request.urlopen(req, timeout=12) as r:
        data = json.loads(r.read().decode("utf-8"))
    return data.get("response", {}).get("station", [])


def in_tokyo_target_box(lat: float, lng: float) -> bool:
    return 35.51 <= lat <= 35.84 and 139.55 <= lng <= 139.96


def parse_targets(raw: str):
    targets = {}
    for idx, part in enumerate(raw.split(",")):
        part = part.strip()
        if not part:
            continue
        if ":" in part:
            name, walk_str = part.split(":", 1)
            walk_min = float(walk_str)
        else:
            name, walk_min = part, 7.0
        key = f"dest-{idx}"
        targets[key] = (name.strip(), walk_min)
    return targets


def main():
    parser = argparse.ArgumentParser(description="Build Tokyo 23-ward station master JS")
    parser.add_argument("--label", default="勤務先（東京駅エリア）", help="UI表示ラベル")
    parser.add_argument(
        "--targets",
        default="東京:7.0,大手町:8.5,有楽町:8.0",
        help="目的駅:到着後徒歩分 をカンマ区切りで指定",
    )
    args = parser.parse_args()
    target_defs = parse_targets(args.targets)

    nodes = {}
    stations_by_name = {}
    adj = {}

    def add_edge(u, v, cost, is_xfer):
        adj.setdefault(u, []).append((v, cost, is_xfer))

    fetched_lines = 0
    for line in TARGET_LINES:
        try:
            st_list = fetch_line_stations(line)
        except Exception as e:
            print(f"[skip] {line}: {e}")
            continue
        if not st_list:
            continue
        fetched_lines += 1
        print(f"[ok] {line}: {len(st_list)} stations")

        line_nodes = []
        for s in st_list:
            name = s["name"]
            lat = float(s["y"])
            lng = float(s["x"])
            node = (name, line)
            nodes[node] = {"lat": lat, "lng": lng}
            stations_by_name.setdefault(name, []).append(line)
            line_nodes.append(node)

        speed_m_per_min = LINE_SPEED_M_PER_MIN.get(line, 600.0)
        for i in range(len(line_nodes) - 1):
            u, v = line_nodes[i], line_nodes[i + 1]
            dist = haversine_m(nodes[u]["lat"], nodes[u]["lng"], nodes[v]["lat"], nodes[v]["lng"])
            if dist > 12000:
                continue
            seg_min = max(1.1, dist / speed_m_per_min + 0.55)
            add_edge(u, v, seg_min, False)
            add_edge(v, u, seg_min, False)

        if len(line_nodes) > 10 and line == "JR山手線":
            u, v = line_nodes[0], line_nodes[-1]
            dist = haversine_m(nodes[u]["lat"], nodes[u]["lng"], nodes[v]["lat"], nodes[v]["lng"])
            if dist < 4000:
                seg_min = max(1.1, dist / speed_m_per_min + 0.55)
                add_edge(u, v, seg_min, False)
                add_edge(v, u, seg_min, False)

        time.sleep(0.08)

    for sname, lines in stations_by_name.items():
        uniq = list(dict.fromkeys(lines))
        if len(uniq) < 2:
            continue
        for i in range(len(uniq)):
            for j in range(i + 1, len(uniq)):
                l1, l2 = uniq[i], uniq[j]
                u, v = (sname, l1), (sname, l2)
                is_yurikamome = "ゆりかもめ" in (l1 + l2)
                xfer_cost = 10.5 if is_yurikamome else 6.5
                add_edge(u, v, xfer_cost, True)
                add_edge(v, u, xfer_cost, True)

    for a_name, b_name, walk_min in NEARBY_TRANSFERS:
        a_lines = list(dict.fromkeys(stations_by_name.get(a_name, [])))
        b_lines = list(dict.fromkeys(stations_by_name.get(b_name, [])))
        for l1 in a_lines:
            for l2 in b_lines:
                u, v = (a_name, l1), (b_name, l2)
                if {a_name, b_name} == {"モノレール浜松町", "浜松町"}:
                    add_edge(u, v, walk_min, False)
                    add_edge(v, u, walk_min, False)
                else:
                    cost = walk_min + 2.0
                    add_edge(u, v, cost, True)
                    add_edge(v, u, cost, True)

    pq = []
    best = {}
    for arr_key, (arr_name, arr_walk) in target_defs.items():
        for line in stations_by_name.get(arr_name, []):
            start = (arr_name, line)
            state = (arr_walk, 0.0, 0.0, 0, arr_key, line)
            best[start] = state
            heapq.heappush(pq, (*state, start))
        # 浜松町指定時はモノレール浜松町も同駅始点として含める
        if arr_name == "浜松町":
            for line in stations_by_name.get("モノレール浜松町", []):
                start = ("モノレール浜松町", line)
                state = (arr_walk, 0.0, 0.0, 0, arr_key, line)
                best[start] = state
                heapq.heappush(pq, (*state, start))

    pq_dir = []
    best_dir = {}
    for start, state in best.items():
        best_dir[start] = state
        heapq.heappush(pq_dir, (*state, start))

    while pq_dir:
        eff, ride_only_sum, _, _, arr_key, _, u = heapq.heappop(pq_dir)
        if u in best_dir and best_dir[u][0] < eff - 1e-9:
            continue
        for v, cost, is_xfer in adj.get(u, []):
            if is_xfer:
                continue
            new_eff = eff + cost
            new_ride = ride_only_sum + cost
            prev = best_dir.get(v)
            if prev is None or new_eff < prev[0] - 1e-9:
                best_dir[v] = (new_eff, new_ride, 0.0, 0, arr_key, v[1])
                heapq.heappush(pq_dir, (new_eff, new_ride, 0.0, 0, arr_key, v[1], v))

    while pq:
        eff, ride_only_sum, xfer_sum, xfers, arr_key, _, u = heapq.heappop(pq)
        if u in best and best[u][0] < eff - 1e-9:
            continue
        for v, cost, is_xfer in adj.get(u, []):
            new_eff = eff + cost
            new_ride = ride_only_sum + (0.0 if is_xfer else cost)
            new_xfer_sum = xfer_sum + (cost if is_xfer else 0.0)
            new_xfers = xfers + (1 if is_xfer else 0)
            prev_best = best.get(v)
            if prev_best is None or new_eff < prev_best[0] - 1e-9:
                best[v] = (new_eff, new_ride, new_xfer_sum, new_xfers, arr_key, v[1])
                heapq.heappush(pq, (new_eff, new_ride, new_xfer_sum, new_xfers, arr_key, v[1], v))

    target_station_names = {v[0] for v in target_defs.values()}
    access_stations_js = {}
    for arr_key, (arr_name, arr_walk) in target_defs.items():
        platform_to_exit = 2.5
        access_stations_js[arr_key] = {
            "name": arr_name,
            "exit": "主要出口",
            "platformToExitMin": platform_to_exit,
            "exitToLobbyMin": round(max(1.5, arr_walk - platform_to_exit), 1),
        }

    # 代表座標は最初の目的駅
    first_arr_name = next(iter(target_defs.values()))[0]
    first_lines = stations_by_name.get(first_arr_name, [])
    rep_lat, rep_lng = (35.681236, 139.767125)  # 東京駅フォールバック
    if first_lines:
        rep_info = nodes[(first_arr_name, first_lines[0])]
        rep_lat, rep_lng = rep_info["lat"], rep_info["lng"]

    out_stations = []
    for sname in sorted(stations_by_name.keys()):
        lines = list(dict.fromkeys(stations_by_name[sname]))
        best_choice = None
        best_node = None
        for line in lines:
            node = (sname, line)
            if node not in best:
                continue
            cand = best[node]
            if best_choice is None or cand[0] < best_choice[0]:
                best_choice = cand
                best_node = node
        if best_choice is None or best_node is None:
            continue

        info = nodes[best_node]
        if not in_tokyo_target_box(info["lat"], info["lng"]):
            continue

        eff, ride_only_sum, xfer_sum, xfers, arr_key, ride_line = best_choice
        arr_name = target_defs[arr_key][0]
        ride_only = max(0, round(ride_only_sum))
        xfer_min = round(xfer_sum, 1)
        e2p = DEEP_LINE_E2P.get(ride_line, 2.5) + LARGE_STATION_E2P_BONUS.get(sname, 0.0)
        is_direct_walk = sname in target_station_names and ride_only == 0

        route_label = (
            f"徒歩直行（{arr_name}周辺）"
            if is_direct_walk
            else f"{ride_line}等 → {arr_name}（乗換{xfers}回）"
        )

        direct_alt = None
        if xfers > 0:
            best_d = None
            for line in lines:
                node = (sname, line)
                if node in best_dir:
                    c = best_dir[node]
                    if best_d is None or c[0] < best_d[0]:
                        best_d = c
            if best_d is not None:
                d_eff, d_ride, _, _, d_arr, d_line = best_d
                direct_alt = {
                    "arr": d_arr,
                    "ride": max(0, round(d_ride)),
                    "extraMin": round(max(0.0, d_eff - eff), 1),
                    "route": f"{d_line} → {target_defs[d_arr][0]}（直通0回）",
                }

        entry = {
            "id": f"st-{sname}",
            "name": sname,
            "lat": round(info["lat"], 6),
            "lng": round(info["lng"], 6),
            "e2p": round(e2p, 1),
            "arr": arr_key,
            "ride": ride_only,
            "wait": 0 if is_direct_walk else 2.5,
            "xfer": xfers,
            "xferMin": xfer_min,
            "route": route_label,
        }
        if direct_alt:
            entry["directAlt"] = direct_alt
        out_stations.append(entry)

    workplace_obj = {
        "id": "default-office",
        "name": args.label,
        "building": f"{first_arr_name}駅周辺",
        "lat": round(rep_lat, 6),
        "lng": round(rep_lng, 6),
        "accessStations": access_stations_js,
    }

    js_content = (
        "// 自動生成: scripts/build_tokyo_station_master.py（HeartRails Express オープンAPIベース）\n"
        "// 東京23区＋近郊 全駅 → 指定目的地 最短ルート事前計算テーブル\n"
        f"window.D2D_WORKPLACE = {json.dumps(workplace_obj, ensure_ascii=False, indent=2)};\n\n"
        f"window.D2D_STATIONS = {json.dumps(out_stations, ensure_ascii=False)};\n"
    )
    OUT_JS.write_text(js_content, encoding="utf-8")
    print(f"Done! Fetched {fetched_lines} lines, wrote {len(out_stations)} stations -> {OUT_JS}")


if __name__ == "__main__":
    main()
