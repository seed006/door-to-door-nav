import 'leaflet/dist/leaflet.css';
import type { DoorToDoorBreakdown } from '../types';

interface Props {
  breakdown: DoorToDoorBreakdown;
  compact?: boolean;
}

export function BreakdownBar({ breakdown, compact = false }: Props) {
  const segments = [
    {
      label: '家出・エレベーター',
      value: breakdown.homeExitMin,
      color: '#94a3b8',
    },
    {
      label: '物件→駅（徒歩＋信号/坂/踏切）',
      value: breakdown.walkTotalMin,
      color: '#f59e0b',
    },
    {
      label: '駅構内・待ち',
      value: breakdown.entranceToPlatformMin + breakdown.headwayWaitMin,
      color: '#6366f1',
    },
    {
      label: '電車乗車',
      value: breakdown.rideMin,
      color: '#2563eb',
    },
    {
      label: '乗換',
      value: breakdown.transferMin,
      color: '#ec4899',
    },
    {
      label: '着駅→本社・ゲート',
      value: breakdown.arrivalWalkMin + breakdown.officeLobbyMin,
      color: '#059669',
    },
  ].filter((s) => s.value > 0);

  const total = Math.max(breakdown.totalMin, 1);

  return (
    <div className={compact ? 'breakdown-wrap compact' : 'breakdown-wrap'}>
      <div className="breakdown-bar" role="img" aria-label="所要時間の内訳">
        {segments.map((seg) => (
          <div
            key={seg.label}
            className="breakdown-seg"
            style={{
              width: `${(seg.value / total) * 100}%`,
              backgroundColor: seg.color,
            }}
            title={`${seg.label}: ${seg.value.toFixed(1)}分`}
          />
        ))}
      </div>
      {!compact && (
        <div className="breakdown-legend">
          {segments.map((seg) => (
            <span key={seg.label} className="legend-item">
              <span className="legend-dot" style={{ backgroundColor: seg.color }} />
              {seg.label} <strong>{seg.value.toFixed(1)}分</strong>
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
