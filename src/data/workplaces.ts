import type { Workplace } from '../types';

export const WORKPLACES: Workplace[] = [
  {
    id: 'tokyo-central',
    name: '勤務先（サンプル）',
    building: '東京駅エリア（丸の内）',
    address: '東京都千代田区丸の内1丁目',
    location: { lat: 35.681236, lng: 139.767125 },
    defaultLobbyWaitMin: 3,
    accessStations: [
      {
        stationId: 'hamamatsucho',
        stationName: '東京駅',
        exitLabel: '丸の内口',
        lineSummary: 'JR各線・東京メトロ丸ノ内線',
        platformToExitMin: 2.5,
        exitToLobbyMin: 4.5,
        routeNote: 'サンプル設定（目的地駅は自由に変更可能）',
      },
      {
        stationId: 'daimon',
        stationName: '大手町駅',
        exitLabel: '主要地下出口',
        lineSummary: '東京メトロ各線・都営三田線',
        platformToExitMin: 3.5,
        exitToLobbyMin: 5.0,
        routeNote: '地下通路からアクセス可能',
      },
      {
        stationId: 'takeshiba',
        stationName: '有楽町駅',
        exitLabel: '国際フォーラム口',
        lineSummary: 'JR山手線・東京メトロ有楽町線',
        platformToExitMin: 2.0,
        exitToLobbyMin: 5.0,
        routeNote: '徒歩圏のサブアクセス駅',
      },
    ],
  },
];
