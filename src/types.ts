export interface LatLng {
  lat: number;
  lng: number;
}

export type ArrivalStationId = 'hamamatsucho' | 'daimon' | 'takeshiba';

export interface WorkplaceStationAccess {
  stationId: ArrivalStationId;
  stationName: string;
  exitLabel: string;
  lineSummary: string;
  /** 駅ホーム着〜改札・出口〜オフィスエントランスまでの実測ベース徒歩（分） */
  platformToExitMin: number;
  exitToLobbyMin: number;
  /** 歩行者デッキ直結・信号なし等のメモ */
  routeNote: string;
}

export interface Workplace {
  id: string;
  name: string;
  building: string;
  address: string;
  location: LatLng;
  /** エレベーター・セキュリティゲート待ちの標準目安（分） */
  defaultLobbyWaitMin: number;
  accessStations: WorkplaceStationAccess[];
}

export interface StationMaster {
  id: string;
  name: string;
  lines: string[];
  location: LatLng;
  /** 地上出入口〜ホームまでの平均移動時間（分）。地下深い駅は大きめ */
  entranceToPlatformMin: number;
  /** 勤務先向けの朝通勤ルート */
  commuteToWorkplace: {
    arrivalStationId: ArrivalStationId;
    rideMin: number;
    transferCount: number;
    transferWalkAndWaitMin: number;
    routeLabel: string;
    headwayWaitMin: number;
  };
}

export interface PropertyItem {
  id: string;
  title: string;
  address: string;
  /** 町丁目止まりで番地が非公開か（精度レンジに反映） */
  addressPrecision: 'exact' | 'chome';
  location: LatLng;
  rentYen: number;
  managementFeeYen: number;
  layout: string;
  areaSqm: number;
  ageYears: number;
  stationId: string;
  /** 不動産ポータル公称の「駅徒歩◯分」（道路80m=1分） */
  listedWalkMin: number;
  /** 物件エントランス〜最寄駅出入口までの実態要素 */
  signalCount: number;
  crossingCount: number;
  /** 行き（物件→駅）の上り高低差（m）。下り中心なら0または負 */
  elevationGainM: number;
  /** マンション内のエントランス〜エレベーター等（分） */
  homeExitMin: number;
  sourceUrl?: string;
  sourceLabel?: string;
  notes?: string;
  isCustom?: boolean;
}

export type StationWalkMode = 'smooth' | 'standard' | 'crowded';

export interface CalcOptions {
  /** 1信号あたりの平均待ち時間（秒） */
  signalWaitSec: number;
  /** 踏切1箇所あたりの平均待ち時間（秒） */
  crossingWaitSec: number;
  /** 自宅のマンション玄関〜建物外までの時間（分）。null なら物件個別値を使用 */
  homeExitOverrideMin: number | null;
  /** 会社のエントランス〜自席までの館内移動・ゲート・EV待ち（分） */
  officeLobbyMin: number;
  /** 駅構内（改札・番線・ホーム深さ・朝ラッシュ混雑）の前提 */
  stationWalkMode: StationWalkMode;
  /** 歩行速度補正係数（1.0 = 標準 80m/分, 1.1 = ゆっくりめ） */
  walkSpeedFactor: number;
}

export interface DoorToDoorBreakdown {
  homeExitMin: number;
  walkBaseMin: number;
  signalDelayMin: number;
  crossingDelayMin: number;
  slopePenaltyMin: number;
  walkTotalMin: number;
  entranceToPlatformMin: number;
  headwayWaitMin: number;
  rideMin: number;
  transferMin: number;
  arrivalWalkMin: number;
  officeLobbyMin: number;
  totalMin: number;
  /** 番地非公開などによる想定誤差レンジ（±分） */
  uncertaintyMin: number;
  minRange: number;
  maxRange: number;
  /** 公称徒歩 + 単純乗車との乖離（分） */
  naiveTotalMin: number;
  diffFromNaiveMin: number;
  arrivalStationName: string;
  arrivalExitLabel: string;
  routeLabel: string;
  transferCount: number;
  /** 実測キャッシュ（国土地理院標高・OSRM実道路距離）の適用情報 */
  realData?: {
    osrmDistanceM: number | null;
    distanceFlaggedOutlier: boolean;
    directDistanceM: number;
    propertyElevationM: number | null;
    stationElevationM: number | null;
    elevationGainToHomeM: number | null;
    returnSlopeDiffMin: number;
    elevationSource?: string;
    fetchedAt?: string;
  };
}

export interface RealMetricEntry {
  propertyElevationM: number | null;
  stationElevationM: number | null;
  elevationSource: string;
  elevationGainToStationM: number | null;
  elevationGainToHomeM: number | null;
  osrmDistanceM: number | null;
  osmSignalsInBbox: number | null;
  osmCrossingsInBbox: number | null;
  fetchedAt: string;
}

export interface RealMetricsDataset {
  fetchedAt: string;
  sources: string[];
  stationElevations: Record<string, { elevationM: number | null; source: string }>;
  properties: Record<string, RealMetricEntry>;
}
