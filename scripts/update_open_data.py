#!/usr/bin/env python3
"""
Incremental open-data updater for Door-to-Door 賃貸ナビ.

Reads station names & coordinates from docs/assets/stationGraph.js and fetches
elevation data from the Geospatial Information Authority of Japan (GSI) API
(国土地理院 標高API). Uses Python stdlib only and caches results incrementally
in docs/assets/stationOpenData.json.

Optional: if REINFOLIB_API_KEY is set, fetches real estate transaction/contract
price points from MLIT's Real Estate Information Library API (不動産情報ライブラリ
API, XPT001 GeoJSON tile endpoint) and aggregates approximate
`pricePerSqmMedian` (yen) and `sampleCount` per station.
"""

from __future__ import annotations

import argparse
import datetime as dt
import gzip
import json
import math
import os
import re
import statistics
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parent.parent
STATION_GRAPH_PATH = REPO_ROOT / "docs" / "assets" / "stationGraph.js"
OUTPUT_PATH = REPO_ROOT / "docs" / "assets" / "stationOpenData.json"

GSI_ELEV_URL = "https://cyberjapandata2.gsi.go.jp/general/dem/scripts/getelevation.php"
REINFOLIB_XPT001_URL = "https://www.reinfolib.mlit.go.jp/ex-api/external/XPT001"
REINFOLIB_SOURCE_LABEL = "国土交通省 不動産情報ライブラリ API (https://www.reinfolib.mlit.go.jp/ex-api/external/XPT001)"
REINFOLIB_TILE_ZOOM = 13
REINFOLIB_MATCH_RADIUS_M = 1500.0
REINFOLIB_LAND_TYPE_CODE = "07"  # 中古マンション等

USER_AGENT = "door-to-door-nav-open-data-updater/1.0 (+https://github.com/seed006/door-to-door-nav)"
REQUEST_TIMEOUT_SEC = 10.0
REINFOLIB_TIMEOUT_SEC = 20.0
DEFAULT_SLEEP_SEC = 0.12

DEFAULT_SOURCES = [
    "国土地理院 標高API (https://cyberjapandata2.gsi.go.jp/general/dem/scripts/getelevation.php)",
]


def load_station_graph(path: Path) -> list[tuple[str, float, float]]:
    """Parse window.D2D_GRAPH from docs/assets/stationGraph.js and return unique (name, lat, lng)."""
    text = path.read_text(encoding="utf-8")
    match = re.search(r"window\.D2D_GRAPH\s*=\s*(\{.*\})\s*;?\s*$", text, re.DOTALL)
    if not match:
        raise ValueError(f"Could not find window.D2D_GRAPH JSON object in {path}")
    data = json.loads(match.group(1))
    names = data.get("names", [])
    coords = data.get("coords", [])
    if len(names) != len(coords):
        raise ValueError(f"Mismatch between names ({len(names)}) and coords ({len(coords)})")

    seen: set[str] = set()
    stations: list[tuple[str, float, float]] = []
    for name, coord in zip(names, coords):
        if name in seen:
            continue
        seen.add(name)
        lat, lng = float(coord[0]), float(coord[1])
        stations.append((name, lat, lng))
    return stations


def load_cache(path: Path) -> dict[str, Any]:
    """Load existing stationOpenData.json if present."""
    if not path.exists():
        return {
            "updatedAt": "",
            "sources": list(DEFAULT_SOURCES),
            "stations": {},
        }
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        if not isinstance(data, dict):
            raise ValueError("Root JSON must be an object")
        data.setdefault("sources", list(DEFAULT_SOURCES))
        data.setdefault("stations", {})
        return data
    except Exception as exc:
        print(f"[warn] Failed to read cache {path}: {exc}; starting fresh.", file=sys.stderr)
        return {
            "updatedAt": "",
            "sources": list(DEFAULT_SOURCES),
            "stations": {},
        }


def classify_terrain(elev_m: float | None) -> str:
    """Classify terrain into 低地 (<5m), 高台 (>=20m), or 標準."""
    if elev_m is None:
        return "標準"
    if elev_m < 5.0:
        return "低地"
    if elev_m >= 20.0:
        return "高台"
    return "標準"


def fetch_gsi_elevation(lat: float, lng: float) -> tuple[float | None, str]:
    """Fetch elevation (meters) and source label from GSI elevation API."""
    params = urllib.parse.urlencode({"lon": f"{lng:.6f}", "lat": f"{lat:.6f}", "outtype": "JSON"})
    url = f"{GSI_ELEV_URL}?{params}"
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    try:
        with urllib.request.urlopen(req, timeout=REQUEST_TIMEOUT_SEC) as resp:
            payload = json.loads(resp.read().decode("utf-8"))
    except (urllib.error.URLError, TimeoutError, json.JSONDecodeError, ValueError) as exc:
        print(f"[warn] GSI elevation fetch failed ({lat},{lng}): {exc}", file=sys.stderr)
        return None, ""

    raw_elev = payload.get("elevation")
    src = str(payload.get("hsrc") or "GSI DEM").strip()
    if raw_elev is None or str(raw_elev).strip() in ("", "-----", "null"):
        return None, src
    try:
        return round(float(raw_elev), 1), src
    except (TypeError, ValueError):
        return None, src


def latlng_to_tile(lat: float, lng: float, zoom: int) -> tuple[int, int]:
    """Convert WGS84 (lat, lng) to XYZ slippy-map tile coordinates (x, y)."""
    n = 1 << zoom
    lat_rad = math.radians(max(min(lat, 85.05112878), -85.05112878))
    x = int((lng + 180.0) / 360.0 * n)
    y = int((1.0 - math.log(math.tan(lat_rad) + 1.0 / math.cos(lat_rad)) / math.pi) / 2.0 * n)
    x = max(0, min(n - 1, x))
    y = max(0, min(n - 1, y))
    return x, y


def haversine_m(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    """Great-circle distance in meters between two WGS84 points."""
    r = 6371000.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lng2 - lng1)
    a = math.sin(dp / 2.0) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2.0) ** 2
    return 2.0 * r * math.asin(min(1.0, math.sqrt(a)))


def default_reinfolib_period(now: dt.datetime | None = None) -> tuple[str, str]:
    """Return a recent 4-quarter (from, to) range in YYYYN format."""
    ref = now or dt.datetime.now(dt.timezone.utc)
    year = ref.year
    quarter = (ref.month - 1) // 3 + 1
    # Step back 2 quarters so the end quarter is generally published in MLIT.
    end_idx = year * 4 + (quarter - 1) - 2
    start_idx = end_idx - 3
    from_year, from_q = divmod(start_idx, 4)
    to_year, to_q = divmod(end_idx, 4)
    return f"{from_year}{from_q + 1}", f"{to_year}{to_q + 1}"


def _parse_positive_number(raw: Any) -> float | None:
    if raw is None:
        return None
    if isinstance(raw, (int, float)):
        val = float(raw)
        return val if math.isfinite(val) and val > 0 else None
    text = str(raw).replace(",", "").strip()
    if not text:
        return None
    try:
        val = float(text)
    except ValueError:
        return None
    return val if math.isfinite(val) and val > 0 else None


def parse_price_per_sqm(props: dict[str, Any]) -> float | None:
    """Extract yen/m² from an XPT001 GeoJSON feature's properties."""
    unit = _parse_positive_number(props.get("UnitPrice"))
    if unit is not None:
        return unit
    trade_price = _parse_positive_number(props.get("TradePrice"))
    area = _parse_positive_number(props.get("Area"))
    if trade_price is not None and area is not None:
        return trade_price / area
    return None


def decode_response_body(raw: bytes, content_encoding: str | None) -> bytes:
    """Decompress gzip HTTP payloads if needed."""
    enc = (content_encoding or "").lower()
    if "gzip" in enc or raw[:2] == b"\x1f\x8b":
        return gzip.decompress(raw)
    return raw


def fetch_reinfolib_tile(
    api_key: str,
    z: int,
    x: int,
    y: int,
    period_from: str,
    period_to: str,
) -> tuple[list[tuple[float, float, float]] | None, bool]:
    """Fetch one XPT001 GeoJSON tile.

    Returns (points, fatal_auth_error), where points is a list of
    (lat, lng, price_per_sqm) or None on error.
    """
    params = urllib.parse.urlencode(
        {
            "response_format": "geojson",
            "z": str(z),
            "x": str(x),
            "y": str(y),
            "from": period_from,
            "to": period_to,
            "landTypeCode": REINFOLIB_LAND_TYPE_CODE,
        }
    )
    url = f"{REINFOLIB_XPT001_URL}?{params}"
    req = urllib.request.Request(
        url,
        headers={
            "Ocp-Apim-Subscription-Key": api_key,
            "Accept-Encoding": "gzip",
            "User-Agent": USER_AGENT,
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=REINFOLIB_TIMEOUT_SEC) as resp:
            raw = decode_response_body(resp.read(), resp.headers.get("Content-Encoding"))
            payload = json.loads(raw.decode("utf-8"))
    except urllib.error.HTTPError as exc:
        if exc.code in (401, 403):
            print(
                f"[warn] MLIT XPT001 auth error HTTP {exc.code} (check REINFOLIB_API_KEY); skipping remaining MLIT fetch.",
                file=sys.stderr,
            )
            return None, True
        if exc.code == 429:
            print(f"[warn] MLIT XPT001 rate limited (HTTP 429) for tile {z}/{x}/{y}.", file=sys.stderr)
            return None, False
        print(f"[warn] MLIT XPT001 HTTP {exc.code} for tile {z}/{x}/{y}: {exc.reason}", file=sys.stderr)
        return None, False
    except (urllib.error.URLError, TimeoutError, OSError, json.JSONDecodeError, ValueError) as exc:
        print(f"[warn] MLIT XPT001 fetch failed for tile {z}/{x}/{y}: {exc}", file=sys.stderr)
        return None, False

    features = payload.get("features") if isinstance(payload, dict) else None
    if not isinstance(features, list):
        return [], False

    points: list[tuple[float, float, float]] = []
    for feat in features:
        if not isinstance(feat, dict):
            continue
        geom = feat.get("geometry") or {}
        if geom.get("type") != "Point":
            continue
        coords = geom.get("coordinates")
        if not isinstance(coords, list) or len(coords) < 2:
            continue
        try:
            lng, lat = float(coords[0]), float(coords[1])
        except (TypeError, ValueError):
            continue
        props = feat.get("properties")
        if not isinstance(props, dict):
            continue
        price_per_sqm = parse_price_per_sqm(props)
        if price_per_sqm is not None:
            points.append((lat, lng, price_per_sqm))
    return points, False


def update_reinfolib_prices(
    api_key: str,
    stations: list[tuple[str, float, float]],
    station_data: dict[str, dict[str, Any]],
    limit: int,
    sleep_sec: float,
) -> int:
    """Fetch MLIT XPT001 tiles for target stations and aggregate median price/m².

    Never raises on HTTP/rate errors and preserves existing cached fields.
    Returns the number of stations updated with MLIT price stats.
    """
    if not api_key:
        print("[info] REINFOLIB_API_KEY not set; skipping MLIT Real Estate Information Library fetch.")
        return 0

    missing_mlit = [
        s
        for s in stations
        if s[0] not in station_data
        or "pricePerSqmMedian" not in station_data[s[0]]
        or "sampleCount" not in station_data[s[0]]
    ]
    targets = missing_mlit[:limit] if limit and limit > 0 else missing_mlit
    if not targets:
        print("[info] REINFOLIB_API_KEY set; all stations already have MLIT price data cached.")
        return 0

    period_from, period_to = default_reinfolib_period()
    unique_tiles = sorted({latlng_to_tile(lat, lng, REINFOLIB_TILE_ZOOM) for _, lat, lng in targets})
    print(
        f"[info] MLIT XPT001: fetching {len(unique_tiles)} unique z={REINFOLIB_TILE_ZOOM} tiles "
        f"for {len(targets)} stations (period {period_from}-{period_to}, landTypeCode={REINFOLIB_LAND_TYPE_CODE})."
    )

    all_points: list[tuple[float, float, float]] = []
    ok_tiles = 0
    for idx, (tx, ty) in enumerate(unique_tiles, start=1):
        pts, fatal_auth = fetch_reinfolib_tile(api_key, REINFOLIB_TILE_ZOOM, tx, ty, period_from, period_to)
        if pts is not None:
            all_points.extend(pts)
            ok_tiles += 1
        if fatal_auth:
            break
        if idx < len(unique_tiles) and sleep_sec > 0:
            time.sleep(sleep_sec)

    if ok_tiles == 0 or not all_points:
        print(f"[warn] MLIT XPT001: no usable price points collected ({ok_tiles}/{len(unique_tiles)} tiles succeeded).")
        return 0

    updated = 0
    for name, lat, lng in targets:
        matched = [
            price
            for pt_lat, pt_lng, price in all_points
            if haversine_m(lat, lng, pt_lat, pt_lng) <= REINFOLIB_MATCH_RADIUS_M
        ]
        if not matched:
            continue
        entry = station_data.setdefault(name, {})
        entry["pricePerSqmMedian"] = int(round(statistics.median(matched)))
        entry["sampleCount"] = len(matched)
        updated += 1

    print(
        f"[info] MLIT XPT001: {ok_tiles}/{len(unique_tiles)} tiles ok, "
        f"{len(all_points)} points loaded, {updated}/{len(targets)} stations updated."
    )
    return updated


def main() -> int:
    parser = argparse.ArgumentParser(description="Update docs/assets/stationOpenData.json from open APIs.")
    parser.add_argument(
        "--limit",
        type=int,
        default=0,
        help="Max number of missing stations to fetch this run (0 = all missing stations).",
    )
    parser.add_argument(
        "--sleep",
        type=float,
        default=DEFAULT_SLEEP_SEC,
        help=f"Polite delay in seconds between API requests (default: {DEFAULT_SLEEP_SEC}).",
    )
    args = parser.parse_args()

    stations = load_station_graph(STATION_GRAPH_PATH)
    cache = load_cache(OUTPUT_PATH)
    station_data: dict[str, dict[str, Any]] = cache["stations"]
    sources: list[str] = list(cache.get("sources") or DEFAULT_SOURCES)
    for src in DEFAULT_SOURCES:
        if src not in sources:
            sources.append(src)

    missing = [s for s in stations if s[0] not in station_data]
    if args.limit and args.limit > 0:
        targets = missing[: args.limit]
    else:
        targets = missing

    print(
        f"[info] Total unique stations: {len(stations)} | "
        f"Cached: {len(station_data)} | Missing: {len(missing)} | Fetching: {len(targets)}"
    )

    updated = 0
    for idx, (name, lat, lng) in enumerate(targets, start=1):
        elev_m, elev_src = fetch_gsi_elevation(lat, lng)
        entry = station_data.setdefault(name, {})
        entry["elevM"] = elev_m
        entry["elevSrc"] = elev_src
        entry["terrain"] = classify_terrain(elev_m)
        updated += 1
        if idx % 10 == 0 or idx == len(targets):
            print(f"[progress] {idx}/{len(targets)} ({name}: elevM={elev_m}, terrain={entry['terrain']})")
        if idx < len(targets) and args.sleep > 0:
            time.sleep(args.sleep)

    reinfolib_key = os.environ.get("REINFOLIB_API_KEY", "").strip()
    mlit_updated = update_reinfolib_prices(reinfolib_key, stations, station_data, args.limit, args.sleep)
    if mlit_updated > 0 and REINFOLIB_SOURCE_LABEL not in sources:
        sources.append(REINFOLIB_SOURCE_LABEL)

    if updated > 0 or mlit_updated > 0 or not OUTPUT_PATH.exists():
        now_iso = dt.datetime.now(dt.timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")
        output = {
            "updatedAt": now_iso,
            "sources": sources,
            "stations": station_data,
        }
        OUTPUT_PATH.parent.mkdir(parents=True, exist_ok=True)
        OUTPUT_PATH.write_text(json.dumps(output, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        print(
            f"[done] Wrote {OUTPUT_PATH} ({len(station_data)} stations cached, "
            f"{updated} elevation fetched, {mlit_updated} MLIT price stats updated)."
        )
    else:
        print("[done] All stations already cached; no changes written.")

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
