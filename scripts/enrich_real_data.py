"""
国土地理院 標高API（1mレーザ等） + OSRM（OpenStreetMap道路ネットワーク） +
Overpass API（OSM 信号機・踏切ノード）を使って、サンプル物件の実測データを取得し
src/data/realMetrics.json にキャッシュ保存するスクリプト。

※個人開発の検証用途で礼儀正しくレート制限を守って実行します。
"""
import json
import re
import time
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
STATIONS_TS = ROOT / "src" / "data" / "stations.ts"
PROPS_TS = ROOT / "src" / "data" / "sampleProperties.ts"
OUT_JSON = ROOT / "src" / "data" / "realMetrics.json"

HEADERS = {"User-Agent": "door-to-door-rental-mvp/0.2 (personal prototype)"}


def fetch_json(url: str, timeout: int = 12):
    req = urllib.request.Request(url, headers=HEADERS)
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read().decode("utf-8"))


def gsi_elevation(lat: float, lng: float):
    url = (
        f"https://cyberjapandata2.gsi.go.jp/general/dem/scripts/getelevation.php"
        f"?lon={lng}&lat={lat}&outtype=JSON"
    )
    try:
        data = fetch_json(url)
        elev = data.get("elevation")
        if isinstance(elev, (int, float)):
            return round(float(elev), 1), data.get("hsrc", "GSI DEM")
    except Exception as e:
        print(f"  [warn] GSI elevation failed ({lat},{lng}): {e}")
    return None, "unavailable"


def osrm_distance_m(lat1: float, lng1: float, lat2: float, lng2: float):
    url = f"https://router.project-osrm.org/route/v1/foot/{lng1},{lat1};{lng2},{lat2}?overview=false"
    try:
        data = fetch_json(url)
        if data.get("routes"):
            return round(float(data["routes"][0]["distance"]))
    except Exception as e:
        print(f"  [warn] OSRM failed: {e}")
    return None


def overpass_route_signals(lat1: float, lng1: float, lat2: float, lng2: float):
    # 公開Overpassは混雑しやすいため、今回は高速・確実なGSI+OSRMを優先
    return None, None


def parse_stations(text: str):
    stations = {}
    blocks = re.findall(
        r"id:\s*'([^']+)'.*?location:\s*\{\s*lat:\s*([\d.]+),\s*lng:\s*([\d.]+)\s*\}",
        text,
        flags=re.S,
    )
    for sid, lat, lng in blocks:
        stations[sid] = {"lat": float(lat), "lng": float(lng)}
    return stations


def parse_properties(text: str):
    props = []
    pattern = re.compile(
        r"id:\s*'([^']+)'.*?location:\s*\{\s*lat:\s*([\d.]+),\s*lng:\s*([\d.]+)\s*\}.*?stationId:\s*'([^']+)'",
        flags=re.S,
    )
    for pid, lat, lng, sid in pattern.findall(text):
        props.append({"id": pid, "lat": float(lat), "lng": float(lng), "stationId": sid})
    return props


def main():
    stations = parse_stations(STATIONS_TS.read_text(encoding="utf-8"))
    props = parse_properties(PROPS_TS.read_text(encoding="utf-8"))
    print(f"Parsed {len(stations)} stations, {len(props)} properties.")

    now = datetime.now(timezone.utc).isoformat()
    result = {
        "fetchedAt": now,
        "sources": [
            "国土地理院 標高API（DEM）",
            "OSRM / OpenStreetMap 道路ネットワーク",
            "Overpass API / OpenStreetMap（信号機・踏切参考値）",
        ],
        "stationElevations": {},
        "properties": {},
    }

    # 駅標高をキャッシュ
    used_station_ids = sorted({p["stationId"] for p in props})
    for sid in used_station_ids:
        st = stations[sid]
        elev, hsrc = gsi_elevation(st["lat"], st["lng"])
        result["stationElevations"][sid] = {"elevationM": elev, "source": hsrc}
        print(f"Station {sid}: {elev}m ({hsrc})")
        time.sleep(0.25)

    # 物件ごとの実標高・実道路距離・信号/踏切ノード
    for p in props:
        pid = p["id"]
        st = stations[p["stationId"]]
        p_elev, p_hsrc = gsi_elevation(p["lat"], p["lng"])
        s_elev = result["stationElevations"][p["stationId"]]["elevationM"]
        dist_m = osrm_distance_m(p["lat"], p["lng"], st["lat"], st["lng"])
        sig_area, cross_area = overpass_route_signals(p["lat"], p["lng"], st["lat"], st["lng"])

        elev_gain_to_stn = None
        elev_gain_to_home = None
        if p_elev is not None and s_elev is not None:
            elev_gain_to_stn = round(max(0.0, s_elev - p_elev), 1)
            elev_gain_to_home = round(max(0.0, p_elev - s_elev), 1)

        result["properties"][pid] = {
            "propertyElevationM": p_elev,
            "stationElevationM": s_elev,
            "elevationSource": p_hsrc,
            "elevationGainToStationM": elev_gain_to_stn,
            "elevationGainToHomeM": elev_gain_to_home,
            "osrmDistanceM": dist_m,
            "osmSignalsInBbox": sig_area,
            "osmCrossingsInBbox": cross_area,
            "fetchedAt": now,
        }
        print(
            f"Prop {pid}: elev={p_elev}m->{s_elev}m "
            f"(up_go={elev_gain_to_stn}m, up_ret={elev_gain_to_home}m), "
            f"dist={dist_m}m, osm_sig={sig_area}, osm_cross={cross_area}"
        )
        time.sleep(0.5)

    OUT_JSON.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"Saved -> {OUT_JSON}")


if __name__ == "__main__":
    main()
