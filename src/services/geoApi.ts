import type { LatLng } from '../types';

export interface GeoEnrichResult {
  location: LatLng;
  resolvedAddress: string;
  propertyElevationM: number | null;
  stationElevationM: number | null;
  elevationGainToStationM: number;
  elevationGainToHomeM: number;
  directDistanceM: number;
  osrmDistanceM: number | null;
  /** 異常値ガードを通過した採用距離(m) */
  distanceM: number;
  distanceSource: 'osrm' | 'detour_fallback';
  estimatedWalkMin: number;
  fetchedAt: string;
}

/** 2点間の直線距離（m）を Haversine 式で計算 */
export function haversineDistanceM(a: LatLng, b: LatLng): number {
  const R = 6371000;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return Math.round(2 * R * Math.asin(Math.sqrt(h)));
}

/**
 * 国土地理院 住所検索API（無料・APIキー不要）で住所から座標を取得する。
 */
export async function geocodeAddressGSI(
  query: string
): Promise<{ location: LatLng; title: string } | null> {
  const trimmed = query.trim();
  if (!trimmed) return null;

  const url = `https://msearch.gsi.go.jp/address-search/AddressSearch?q=${encodeURIComponent(
    trimmed
  )}`;
  const res = await fetch(url);
  if (!res.ok) return null;
  const data = (await res.json()) as Array<{
    geometry: { coordinates: [number, number] };
    properties: { title: string };
  }>;
  if (!Array.isArray(data) || data.length === 0) return null;

  const [lng, lat] = data[0].geometry.coordinates;
  return {
    location: { lat, lng },
    title: data[0].properties.title,
  };
}

/**
 * 国土地理院 標高API（1mレーザ DEM 等・無料・APIキー不要）
 */
export async function fetchElevationGSI(point: LatLng): Promise<number | null> {
  const url = `https://cyberjapandata2.gsi.go.jp/general/dem/scripts/getelevation.php?lon=${point.lng}&lat=${point.lat}&outtype=JSON`;
  const res = await fetch(url);
  if (!res.ok) return null;
  const data = (await res.json()) as { elevation?: number | string };
  if (typeof data.elevation === 'number') {
    return Math.round(data.elevation * 10) / 10;
  }
  return null;
}

/**
 * OSRM（OpenStreetMap道路ネットワーク）で2点間の道路距離(m)を取得する。
 */
export async function fetchRoadDistanceOSRM(
  from: LatLng,
  to: LatLng
): Promise<number | null> {
  const url = `https://router.project-osrm.org/route/v1/foot/${from.lng},${from.lat};${to.lng},${to.lat}?overview=false`;
  const res = await fetch(url);
  if (!res.ok) return null;
  const data = (await res.json()) as {
    routes?: Array<{ distance: number }>;
  };
  if (data.routes && data.routes.length > 0) {
    return Math.round(data.routes[0].distance);
  }
  return null;
}

/**
 * 住所と最寄駅座標から、実座標・実高低差・実道路距離を一括取得する（将来のキャッシュDB投入の原型）。
 */
export async function enrichPropertyByAddress(
  address: string,
  stationLocation: LatLng
): Promise<GeoEnrichResult | null> {
  const geocoded = await geocodeAddressGSI(address);
  if (!geocoded) return null;

  const [propElev, stnElev, roadDistM] = await Promise.all([
    fetchElevationGSI(geocoded.location),
    fetchElevationGSI(stationLocation),
    fetchRoadDistanceOSRM(geocoded.location, stationLocation),
  ]);

  const elevationGainToStationM =
    propElev !== null && stnElev !== null ? Math.max(0, Math.round((stnElev - propElev) * 10) / 10) : 0;
  const elevationGainToHomeM =
    propElev !== null && stnElev !== null ? Math.max(0, Math.round((propElev - stnElev) * 10) / 10) : 0;

  // 異常値ガード: OSRM公開デモが車ルート（一方通行等）に吸われて直線距離の2.5倍超になった場合は弾く
  const directDistanceM = haversineDistanceM(geocoded.location, stationLocation);
  const isOsrmSane =
    roadDistM !== null &&
    roadDistM >= directDistanceM * 0.9 &&
    roadDistM <= Math.max(directDistanceM * 2.5, directDistanceM + 600);
  const distanceM = isOsrmSane ? roadDistM : Math.round(directDistanceM * 1.28);
  const distanceSource = isOsrmSane ? 'osrm' : 'detour_fallback';

  return {
    location: geocoded.location,
    resolvedAddress: geocoded.title,
    propertyElevationM: propElev,
    stationElevationM: stnElev,
    elevationGainToStationM,
    elevationGainToHomeM,
    directDistanceM,
    osrmDistanceM: roadDistM,
    distanceM,
    distanceSource,
    // 不動産基準 80m/分 で換算
    estimatedWalkMin: Math.max(1, Math.round((distanceM / 80) * 10) / 10),
    fetchedAt: new Date().toISOString(),
  };
}
