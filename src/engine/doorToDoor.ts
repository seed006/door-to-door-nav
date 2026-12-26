import type {
  CalcOptions,
  DoorToDoorBreakdown,
  PropertyItem,
  RealMetricEntry,
  StationMaster,
  Workplace,
} from '../types';
import { haversineDistanceM } from '../services/geoApi';

export const DEFAULT_CALC_OPTIONS: CalcOptions = {
  signalWaitSec: 40,
  crossingWaitSec: 65,
  homeExitOverrideMin: 2,
  officeLobbyMin: 4,
  stationWalkMode: 'standard',
  walkSpeedFactor: 1.0,
};

const STATION_MODE_MULTIPLIER: Record<CalcOptions['stationWalkMode'], number> = {
  smooth: 0.75, // 最適車両＋改札に近い出口
  standard: 1.0, // 平均的なホーム〜改札移動
  crowded: 1.35, // 遠い改札・階段・朝ラッシュの詰まり
};

const STATION_MODE_UNCERTAINTY: Record<CalcOptions['stationWalkMode'], number> = {
  smooth: 1,
  standard: 1.5,
  crowded: 2.5,
};

const round1 = (value: number) => Math.round(value * 10) / 10;

/**
 * 物件の玄関 → 勤務先（指定目的地）のドアトゥドア所要時間を分解計算する。
 * 将来的には徒歩部分を Valhalla / OSRM + 国土地理院標高API、電車部分を駅すぱあと / NAVITIME API に差し替え可能。
 */
export function calculateDoorToDoor(
  property: PropertyItem,
  workplace: Workplace,
  stationMap: Record<string, StationMaster>,
  options: CalcOptions = DEFAULT_CALC_OPTIONS,
  realMetric?: RealMetricEntry
): DoorToDoorBreakdown {
  const station = stationMap[property.stationId];
  if (!station) {
    throw new Error(`Unknown stationId: ${property.stationId}`);
  }

  const commute = station.commuteToWorkplace;
  const arrivalAccess =
    workplace.accessStations.find((a) => a.stationId === commute.arrivalStationId) ??
    workplace.accessStations[0];

  // 1. 物件玄関〜マンション外（検索時の一律指定があればそれを優先）
  const homeExitMin =
    options.homeExitOverrideMin !== null
      ? options.homeExitOverrideMin
      : property.homeExitMin;

  // 2. 徒歩ベース + 信号待ち + 踏切待ち + 上り坂ペナルティ
  // 実測キャッシュ（国土地理院標高）があれば優先使用
  const effectiveElevationGainM =
    realMetric?.elevationGainToStationM !== null &&
    realMetric?.elevationGainToStationM !== undefined
      ? realMetric.elevationGainToStationM
      : property.elevationGainM;

  const walkBaseMin = property.listedWalkMin * options.walkSpeedFactor;
  const signalDelayMin = (property.signalCount * options.signalWaitSec) / 60;
  const crossingDelayMin = (property.crossingCount * options.crossingWaitSec) / 60;
  // トブラーの歩行速度則を簡略化: 上り高低差10mあたり約 +0.9分（平坦・下りは0）
  const slopePenaltyMin =
    effectiveElevationGainM > 0 ? (effectiveElevationGainM / 10) * 0.9 : 0;

  const walkTotalMin = walkBaseMin + signalDelayMin + crossingDelayMin + slopePenaltyMin;

  // 3. 駅入口〜ホーム、待ち時間、電車、乗換（改札・番線・混雑モードを反映）
  const stationFactor = STATION_MODE_MULTIPLIER[options.stationWalkMode];
  // 最寄駅と到着駅が同じ（浜松町など徒歩直行）なら駅構内・乗車時間は0
  const isDirectWalk = station.id === arrivalAccess.stationId && commute.rideMin === 0;
  const entranceToPlatformMin = isDirectWalk
    ? 0
    : station.entranceToPlatformMin * stationFactor;
  const headwayWaitMin = isDirectWalk ? 0 : commute.headwayWaitMin;
  const rideMin = commute.rideMin;
  const transferMin = commute.transferWalkAndWaitMin * (commute.transferCount > 0 ? stationFactor : 1);

  // 4. 到着駅ホーム → 出口 → オフィスエントランス
  const arrivalWalkMin = isDirectWalk
    ? arrivalAccess.exitToLobbyMin
    : arrivalAccess.platformToExitMin * stationFactor + arrivalAccess.exitToLobbyMin;

  // 5. オフィス内のゲート・高層エレベーター待ち・自席までの移動
  const officeLobbyMin = options.officeLobbyMin;

  const totalMin =
    homeExitMin +
    walkTotalMin +
    entranceToPlatformMin +
    headwayWaitMin +
    rideMin +
    transferMin +
    arrivalWalkMin +
    officeLobbyMin;

  // 住所精度（町丁目止まり）と駅構内（改札・番線差）の想定誤差レンジ
  const addressUncertainty = property.addressPrecision === 'chome' ? 2.5 : 0.5;
  const stationUncertainty = isDirectWalk
    ? 0
    : STATION_MODE_UNCERTAINTY[options.stationWalkMode];
  const uncertaintyMin = Math.round((addressUncertainty + stationUncertainty) * 10) / 10;

  // 比較用: よくある「公称駅徒歩 + 単純な電車乗車分」だけのざっくり計算
  const naiveTotalMin = property.listedWalkMin + commute.rideMin + (isDirectWalk ? 4 : 0);
  const diffFromNaiveMin = totalMin - naiveTotalMin;

  // 実測距離の異常値ガード（直線距離の2.5倍超はOSRM車ルート誤吸われと判定）
  const directDistanceM = haversineDistanceM(property.location, station.location);
  const rawOsrm = realMetric?.osrmDistanceM ?? null;
  const distanceFlaggedOutlier =
    rawOsrm !== null &&
    (rawOsrm < directDistanceM * 0.85 ||
      rawOsrm > Math.max(directDistanceM * 2.5, directDistanceM + 600));
  const elevToHome = realMetric?.elevationGainToHomeM ?? 0;
  const returnSlopePenaltyMin = elevToHome > 0 ? (elevToHome / 10) * 0.9 : 0;
  const returnSlopeDiffMin = round1(returnSlopePenaltyMin - slopePenaltyMin);

  return {
    homeExitMin: round1(homeExitMin),
    walkBaseMin: round1(walkBaseMin),
    signalDelayMin: round1(signalDelayMin),
    crossingDelayMin: round1(crossingDelayMin),
    slopePenaltyMin: round1(slopePenaltyMin),
    walkTotalMin: round1(walkTotalMin),
    entranceToPlatformMin: round1(entranceToPlatformMin),
    headwayWaitMin: round1(headwayWaitMin),
    rideMin: round1(rideMin),
    transferMin: round1(transferMin),
    arrivalWalkMin: round1(arrivalWalkMin),
    officeLobbyMin: round1(officeLobbyMin),
    totalMin: round1(totalMin),
    uncertaintyMin,
    minRange: Math.max(1, Math.floor(totalMin - uncertaintyMin)),
    maxRange: Math.ceil(totalMin + uncertaintyMin),
    naiveTotalMin: round1(naiveTotalMin),
    diffFromNaiveMin: round1(diffFromNaiveMin),
    arrivalStationName: arrivalAccess.stationName,
    arrivalExitLabel: arrivalAccess.exitLabel,
    routeLabel: commute.routeLabel,
    transferCount: commute.transferCount,
    realData: realMetric
      ? {
          osrmDistanceM: rawOsrm,
          distanceFlaggedOutlier,
          directDistanceM,
          propertyElevationM: realMetric.propertyElevationM,
          stationElevationM: realMetric.stationElevationM,
          elevationGainToHomeM: realMetric.elevationGainToHomeM,
          returnSlopeDiffMin,
          elevationSource: realMetric.elevationSource,
          fetchedAt: realMetric.fetchedAt,
        }
      : undefined,
  };
}

export function getCommuteBandColor(totalMin: number): string {
  if (totalMin <= 30) return '#059669'; // green
  if (totalMin <= 40) return '#2563eb'; // blue
  if (totalMin <= 50) return '#d97706'; // amber
  return '#dc2626'; // red
}
