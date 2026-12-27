#!/usr/bin/env python3
"""
Incremental open-data updater for Door-to-Door 賃貸ナビ.

Reads station names & coordinates from docs/assets/stationGraph.js and fetches
elevation data from the Geospatial Information Authority of Japan (GSI) API
(国土地理院 標高API). Uses Python stdlib only and caches results incrementally
in docs/assets/stationOpenData.json.

Optional: if REINFOLIB_API_KEY is set, logs a ready-to-enable integration stub
for MLIT's Real Estate Information Library (不動産情報ライブラリ).
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import re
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
USER_AGENT = "door-to-door-nav-open-data-updater/1.0 (+https://github.com/seed006/door-to-door-nav)"
REQUEST_TIMEOUT_SEC = 10.0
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


def check_reinfolib_stub(api_key: str) -> bool:
    """Optional MLIT Real Estate Information Library integration stub.

    Never fails the pipeline if unset or on HTTP error.
    """
    if not api_key:
        print("[info] REINFOLIB_API_KEY not set; skipping MLIT Real Estate Information Library fetch.")
        return False
    print("[info] REINFOLIB_API_KEY detected; MLIT Real Estate Information Library stub is ready to enable.")
    # Placeholder for future XIT001 / transaction price lookup:
    # url = "https://www.reinfolib.mlit.go.jp/ex-api/external/XIT001?..."
    # headers = {"Ocp-Apim-Subscription-Key": api_key, "User-Agent": USER_AGENT}
    return True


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

    reinfolib_key = os.environ.get("REINFOLIB_API_KEY", "").strip()
    check_reinfolib_stub(reinfolib_key)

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
        station_data[name] = {
            "elevM": elev_m,
            "elevSrc": elev_src,
            "terrain": classify_terrain(elev_m),
        }
        updated += 1
        if idx % 10 == 0 or idx == len(targets):
            print(f"[progress] {idx}/{len(targets)} ({name}: elevM={elev_m}, terrain={station_data[name]['terrain']})")
        if idx < len(targets) and args.sleep > 0:
            time.sleep(args.sleep)

    if updated > 0 or not OUTPUT_PATH.exists():
        now_iso = dt.datetime.now(dt.timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")
        output = {
            "updatedAt": now_iso,
            "sources": list(DEFAULT_SOURCES),
            "stations": station_data,
        }
        OUTPUT_PATH.parent.mkdir(parents=True, exist_ok=True)
        OUTPUT_PATH.write_text(json.dumps(output, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        print(f"[done] Wrote {OUTPUT_PATH} ({len(station_data)} stations cached, {updated} newly fetched).")
    else:
        print("[done] All stations already cached; no changes written.")

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
