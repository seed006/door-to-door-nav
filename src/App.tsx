import { useEffect, useMemo, useState } from 'react';
import {
  Building2,
  Clock,
  ExternalLink,
  MapPin,
  Plus,
  RotateCcw,
  SlidersHorizontal,
  Trash2,
  Train,
  AlertTriangle,
} from 'lucide-react';
import { WORKPLACES } from './data/workplaces';
import { STATIONS, STATION_MAP } from './data/stations';
import { SAMPLE_PROPERTIES } from './data/sampleProperties';
import realMetricsRaw from './data/realMetrics.json';
import {
  calculateDoorToDoor,
  DEFAULT_CALC_OPTIONS,
  getCommuteBandColor,
} from './engine/doorToDoor';
import type {
  CalcOptions,
  PropertyItem,
  RealMetricsDataset,
  StationWalkMode,
} from './types';

const REAL_METRICS = realMetricsRaw as RealMetricsDataset;
import { BreakdownBar } from './components/BreakdownBar';
import { MapView } from './components/MapView';
import { AddPropertyModal } from './components/AddPropertyModal';

type SortKey = 'doorToDoor' | 'rent' | 'value' | 'smallestGap';

const STORAGE_KEY = 'd2d-rental-custom-properties-v1';
const LAYOUT_OPTIONS = ['1K', '1DK', '1LDK'] as const;

function formatMan(yen: number): string {
  return `${(yen / 10000).toFixed(1)}万`;
}

export function App() {
  const workplace = WORKPLACES[0];

  const [customProperties, setCustomProperties] = useState<PropertyItem[]>(() => {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      return raw ? (JSON.parse(raw) as PropertyItem[]) : [];
    } catch {
      return [];
    }
  });

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(customProperties));
    } catch {
      // ignore storage errors
    }
  }, [customProperties]);

  const [maxCommuteMin, setMaxCommuteMin] = useState<number>(55);
  const [maxRentMan, setMaxRentMan] = useState<number>(18);
  const [directOnly, setDirectOnly] = useState<boolean>(false);
  const [selectedLayouts, setSelectedLayouts] = useState<string[]>([]);
  const [minAreaSqm, setMinAreaSqm] = useState<number>(20);
  const [maxAgeYears, setMaxAgeYears] = useState<number>(30);
  const [sortBy, setSortBy] = useState<SortKey>('doorToDoor');
  const [calcOptions, setCalcOptions] = useState<CalcOptions>(DEFAULT_CALC_OPTIONS);
  const [showAddModal, setShowAddModal] = useState<boolean>(false);
  const [selectedId, setSelectedId] = useState<string | null>(SAMPLE_PROPERTIES[1].id);
  const [showCalcSettings, setShowCalcSettings] = useState<boolean>(false);

  const allProperties = useMemo(
    () => [...customProperties, ...SAMPLE_PROPERTIES],
    [customProperties]
  );

  const calculated = useMemo(() => {
    return allProperties.map((property) => {
      const realMetric = REAL_METRICS.properties[property.id];
      const breakdown = calculateDoorToDoor(
        property,
        workplace,
        STATION_MAP,
        calcOptions,
        realMetric
      );
      const totalRent = property.rentYen + property.managementFeeYen;
      const station = STATION_MAP[property.stationId];
      // 簡易コスパ指標: 1分あたりの家賃換算コスト（低いほど優秀）
      const valueScore = totalRent / 1000 + breakdown.totalMin * 2.2;
      return { property, breakdown, totalRent, station, valueScore };
    });
  }, [allProperties, workplace, calcOptions]);

  const filtered = useMemo(() => {
    return calculated
      .filter((item) => {
        if (item.breakdown.totalMin > maxCommuteMin) return false;
        if (item.totalRent > maxRentMan * 10000) return false;
        if (directOnly && item.breakdown.transferCount > 0) return false;
        if (selectedLayouts.length > 0 && !selectedLayouts.includes(item.property.layout))
          return false;
        if (item.property.areaSqm < minAreaSqm) return false;
        if (item.property.ageYears > maxAgeYears) return false;
        return true;
      })
      .sort((a, b) => {
        if (sortBy === 'doorToDoor') return a.breakdown.totalMin - b.breakdown.totalMin;
        if (sortBy === 'rent') return a.totalRent - b.totalRent;
        if (sortBy === 'smallestGap')
          return a.breakdown.diffFromNaiveMin - b.breakdown.diffFromNaiveMin;
        return a.valueScore - b.valueScore;
      });
  }, [
    calculated,
    maxCommuteMin,
    maxRentMan,
    directOnly,
    selectedLayouts,
    minAreaSqm,
    maxAgeYears,
    sortBy,
  ]);

  const selectedItem = useMemo(() => {
    const found = filtered.find((i) => i.property.id === selectedId);
    return found ?? filtered[0] ?? null;
  }, [filtered, selectedId]);

  const handleAddProperty = (item: PropertyItem) => {
    setCustomProperties((prev) => [item, ...prev]);
    setSelectedId(item.id);
  };

  const handleDeleteCustom = (id: string) => {
    setCustomProperties((prev) => prev.filter((p) => p.id !== id));
    if (selectedId === id) {
      setSelectedId(SAMPLE_PROPERTIES[0].id);
    }
  };

  const toggleLayout = (layout: string) => {
    setSelectedLayouts((prev) =>
      prev.includes(layout) ? prev.filter((l) => l !== layout) : [...prev, layout]
    );
  };

  const handleResetFilters = () => {
    setMaxCommuteMin(55);
    setMaxRentMan(18);
    setDirectOnly(false);
    setSelectedLayouts([]);
    setMinAreaSqm(20);
    setMaxAgeYears(30);
    setSortBy('doorToDoor');
    setCalcOptions(DEFAULT_CALC_OPTIONS);
  };

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand-block">
          <div className="brand-title">
            <Clock size={20} className="brand-icon" />
            <h1>Door-to-Door 賃貸比較</h1>
            <span className="badge-mvp">MVP</span>
          </div>
          <p className="brand-sub">
            信号待ち・踏切・坂道・駅ホームの深さ・オフィスゲート込みで実質通勤時間を計算
          </p>
        </div>

        <div className="topbar-right">
          <div className="workplace-pill" title={workplace.address}>
            <Building2 size={16} />
            <div>
              <div className="wp-label">勤務先（固定）</div>
              <div className="wp-name">
                {workplace.name} / {workplace.building}
              </div>
            </div>
          </div>
          <button
            type="button"
            className="btn-primary"
            onClick={() => setShowAddModal(true)}
          >
            <Plus size={16} />
            物件を追加
          </button>
        </div>
      </header>

      <section className="filter-bar">
        <div className="filter-group">
          <label>
            <span className="filter-label">
              実質ドアトゥドア上限: <strong>{maxCommuteMin}分</strong>
            </span>
            <input
              type="range"
              min={20}
              max={75}
              step={1}
              value={maxCommuteMin}
              onChange={(e) => setMaxCommuteMin(Number(e.target.value))}
            />
          </label>
        </div>

        <div className="filter-group">
          <label>
            <span className="filter-label">
              家賃＋管理費上限: <strong>{maxRentMan}万円</strong>
            </span>
            <input
              type="range"
              min={9}
              max={20}
              step={0.5}
              value={maxRentMan}
              onChange={(e) => setMaxRentMan(Number(e.target.value))}
            />
          </label>
        </div>

        <div className="filter-group">
          <label>
            <span className="filter-label">
              自宅出るまで:{' '}
              <strong>
                {calcOptions.homeExitOverrideMin === null
                  ? '物件個別値'
                  : `${calcOptions.homeExitOverrideMin}分`}
              </strong>
            </span>
            <input
              type="range"
              min={0.5}
              max={10}
              step={0.5}
              value={calcOptions.homeExitOverrideMin ?? 2}
              onChange={(e) =>
                setCalcOptions((prev) => ({
                  ...prev,
                  homeExitOverrideMin: Number(e.target.value),
                }))
              }
            />
          </label>
        </div>

        <div className="filter-group">
          <label>
            <span className="filter-label">
              会社館内移動・EV: <strong>{calcOptions.officeLobbyMin}分</strong>
            </span>
            <input
              type="range"
              min={0}
              max={15}
              step={0.5}
              value={calcOptions.officeLobbyMin}
              onChange={(e) =>
                setCalcOptions((prev) => ({
                  ...prev,
                  officeLobbyMin: Number(e.target.value),
                }))
              }
            />
          </label>
        </div>

        <div className="filter-group inline right">
          <select
            className="sort-select"
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as SortKey)}
            aria-label="並び替え"
          >
            <option value="doorToDoor">実質ドアトゥドアが短い順</option>
            <option value="value">家賃×時間コスパ順</option>
            <option value="rent">総家賃が安い順</option>
            <option value="smallestGap">公称とのズレが小さい順</option>
          </select>

          <button
            type="button"
            className={`btn-secondary compact ${showCalcSettings ? 'active' : ''}`}
            onClick={() => setShowCalcSettings((v) => !v)}
          >
            <SlidersHorizontal size={14} />
            構内・係数
          </button>

          <button
            type="button"
            className="btn-secondary compact"
            onClick={handleResetFilters}
            title="条件をリセット"
          >
            <RotateCcw size={14} />
          </button>
        </div>
      </section>

      <section className="subfilter-bar">
        <div className="subfilter-group">
          <span className="subfilter-label">間取り:</span>
          {LAYOUT_OPTIONS.map((layout) => {
            const active = selectedLayouts.includes(layout);
            return (
              <button
                key={layout}
                type="button"
                className={`pill-btn ${active ? 'active' : ''}`}
                onClick={() => toggleLayout(layout)}
              >
                {layout}
              </button>
            );
          })}
        </div>

        <div className="subfilter-group">
          <label className="inline-select">
            広さ
            <select
              value={minAreaSqm}
              onChange={(e) => setMinAreaSqm(Number(e.target.value))}
            >
              <option value={20}>20㎡以上</option>
              <option value={25}>25㎡以上</option>
              <option value={28}>28㎡以上</option>
              <option value={30}>30㎡以上</option>
            </select>
          </label>
        </div>

        <div className="subfilter-group">
          <label className="inline-select">
            築年数
            <select
              value={maxAgeYears}
              onChange={(e) => setMaxAgeYears(Number(e.target.value))}
            >
              <option value={30}>指定なし</option>
              <option value={5}>築5年以内</option>
              <option value={10}>築10年以内</option>
              <option value={15}>築15年以内</option>
            </select>
          </label>
        </div>

        <div className="subfilter-group">
          <label className="checkbox-label">
            <input
              type="checkbox"
              checked={directOnly}
              onChange={(e) => setDirectOnly(e.target.checked)}
            />
            乗換なしのみ
          </label>
        </div>

        <div className="subfilter-group right">
          <span className="subfilter-label">駅構内（改札・番線差）:</span>
          <select
            className="sort-select"
            value={calcOptions.stationWalkMode}
            onChange={(e) =>
              setCalcOptions((prev) => ({
                ...prev,
                stationWalkMode: e.target.value as StationWalkMode,
              }))
            }
          >
            <option value="smooth">スムーズ（最適車両・近い改札）</option>
            <option value="standard">標準（平均的なホーム移動）</option>
            <option value="crowded">混雑（遠い改札・朝ラッシュ）</option>
          </select>
        </div>
      </section>

      {showCalcSettings && (
        <section className="settings-drawer">
          <label>
            信号待ち（秒/回）: <strong>{calcOptions.signalWaitSec}秒</strong>
            <input
              type="range"
              min={15}
              max={75}
              step={5}
              value={calcOptions.signalWaitSec}
              onChange={(e) =>
                setCalcOptions((prev) => ({
                  ...prev,
                  signalWaitSec: Number(e.target.value),
                }))
              }
            />
          </label>
          <label>
            踏切待ち（秒/回）: <strong>{calcOptions.crossingWaitSec}秒</strong>
            <input
              type="range"
              min={20}
              max={150}
              step={5}
              value={calcOptions.crossingWaitSec}
              onChange={(e) =>
                setCalcOptions((prev) => ({
                  ...prev,
                  crossingWaitSec: Number(e.target.value),
                }))
              }
            />
          </label>
          <label>
            歩行ペース係数: <strong>{calcOptions.walkSpeedFactor.toFixed(2)}x</strong>
            <input
              type="range"
              min={0.85}
              max={1.3}
              step={0.05}
              value={calcOptions.walkSpeedFactor}
              onChange={(e) =>
                setCalcOptions((prev) => ({
                  ...prev,
                  walkSpeedFactor: Number(e.target.value),
                }))
              }
            />
          </label>
          <p className="settings-note">
            ※将来は徒歩部分を OSRM/Valhalla＋国土地理院標高、電車部分を駅すぱあと/NAVITIME APIへ差し替える設計です。
          </p>
        </section>
      )}

      <main className="workspace-grid">
        <section className="list-pane">
          <div className="list-header">
            <span>
              条件一致: <strong>{filtered.length}</strong> / {allProperties.length}件
            </span>
            <span className="legend-bands">
              <span className="dot green" /> ≤30分
              <span className="dot blue" /> ≤40分
              <span className="dot amber" /> ≤50分
              <span className="dot red" /> 50分超
            </span>
          </div>

          <div className="property-list">
            {filtered.length === 0 ? (
              <div className="empty-state">
                条件に合う物件がありません。上限時間や家賃を少し緩めてみてください。
              </div>
            ) : (
              filtered.map(({ property, breakdown, totalRent, station }) => {
                const isSelected = selectedItem?.property.id === property.id;
                const bandColor = getCommuteBandColor(breakdown.totalMin);
                return (
                  <article
                    key={property.id}
                    className={`property-card ${isSelected ? 'selected' : ''}`}
                    onClick={() => setSelectedId(property.id)}
                  >
                    <div className="card-top">
                      <div>
                        <div className="card-badges">
                          {property.isCustom && <span className="chip custom">追加物件</span>}
                          <span className="chip station">{station.name}駅</span>
                          <span className="chip listed">公称徒歩{property.listedWalkMin}分</span>
                          {property.elevationGainM >= 8 && (
                            <span className="chip warn">坂+{property.elevationGainM}m</span>
                          )}
                          {property.crossingCount > 0 && (
                            <span className="chip warn">踏切{property.crossingCount}</span>
                          )}
                        </div>
                        <h3 className="card-title">{property.title}</h3>
                      </div>

                      <div className="commute-score" style={{ color: bandColor }}>
                        <div className="score-main">
                          {breakdown.totalMin.toFixed(0)}
                          <span>分</span>
                        </div>
                        <div className="score-range">
                          {breakdown.minRange}〜{breakdown.maxRange}分
                        </div>
                      </div>
                    </div>

                    <div className="card-meta">
                      <span className="rent-strong">総家賃 {formatMan(totalRent)}</span>
                      <span>
                        {property.layout} / {property.areaSqm}㎡ / 築{property.ageYears}年
                      </span>
                      <span className="gap-text">
                        単純計算より <strong>+{breakdown.diffFromNaiveMin.toFixed(1)}分</strong>
                      </span>
                    </div>

                    <BreakdownBar breakdown={breakdown} compact />
                  </article>
                );
              })
            )}
          </div>
        </section>

        <section className="detail-pane">
          <div className="map-card">
            <MapView
              workplace={workplace}
              items={filtered}
              selectedId={selectedItem?.property.id ?? null}
              onSelect={setSelectedId}
            />
          </div>

          {selectedItem && (
            <div className="detail-card">
              <div className="detail-header">
                <div>
                  <div className="detail-subline">
                    <MapPin size={14} />
                    <span>{selectedItem.property.address}</span>
                    {selectedItem.property.addressPrecision === 'chome' && (
                      <span className="precision-badge">
                        <AlertTriangle size={12} />
                        番地非公開（誤差±{selectedItem.breakdown.uncertaintyMin}分）
                      </span>
                    )}
                  </div>
                  <h2>{selectedItem.property.title}</h2>
                </div>

                <div className="detail-actions">
                  {selectedItem.property.sourceUrl && (
                    <a
                      href={selectedItem.property.sourceUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="btn-secondary compact"
                    >
                      <ExternalLink size={14} />
                      元ページ
                    </a>
                  )}
                  {selectedItem.property.isCustom && (
                    <button
                      type="button"
                      className="btn-danger compact"
                      onClick={() => handleDeleteCustom(selectedItem.property.id)}
                    >
                      <Trash2 size={14} />
                      削除
                    </button>
                  )}
                </div>
              </div>

              <div className="detail-kpi-row">
                <div className="kpi-box highlight">
                  <div className="kpi-label">実質ドアトゥドア（朝出社）</div>
                  <div
                    className="kpi-value"
                    style={{
                      color: getCommuteBandColor(selectedItem.breakdown.totalMin),
                    }}
                  >
                    {selectedItem.breakdown.totalMin.toFixed(1)}分
                  </div>
                  <div className="kpi-sub">
                    想定レンジ: {selectedItem.breakdown.minRange}〜
                    {selectedItem.breakdown.maxRange}分
                  </div>
                </div>

                <div className="kpi-box">
                  <div className="kpi-label">単純計算とのズレ</div>
                  <div className="kpi-value warn">
                    +{selectedItem.breakdown.diffFromNaiveMin.toFixed(1)}分
                  </div>
                  <div className="kpi-sub">
                    公称徒歩＋乗車のみ {selectedItem.breakdown.naiveTotalMin.toFixed(1)}分
                  </div>
                </div>

                <div className="kpi-box">
                  <div className="kpi-label">家賃＋管理費</div>
                  <div className="kpi-value">{formatMan(selectedItem.totalRent)}</div>
                  <div className="kpi-sub">
                    {selectedItem.property.layout} / {selectedItem.property.areaSqm}㎡
                  </div>
                </div>
              </div>

              <BreakdownBar breakdown={selectedItem.breakdown} />

              <div className="route-summary">
                <Train size={15} />
                <span>
                  {selectedItem.breakdown.routeLabel}（
                  {selectedItem.breakdown.transferCount === 0
                    ? '乗換なし'
                    : `乗換${selectedItem.breakdown.transferCount}回`}
                  ）→ <strong>{selectedItem.breakdown.arrivalStationName}</strong>{' '}
                  {selectedItem.breakdown.arrivalExitLabel}
                </span>
              </div>

              <div className="breakdown-table">
                <div>
                  <span>玄関〜マンション外（EV等）</span>
                  <strong>{selectedItem.breakdown.homeExitMin.toFixed(1)}分</strong>
                </div>
                <div>
                  <span>
                    徒歩ベース（公称{selectedItem.property.listedWalkMin}分）
                  </span>
                  <strong>{selectedItem.breakdown.walkBaseMin.toFixed(1)}分</strong>
                </div>
                <div>
                  <span>
                    信号待ち（{selectedItem.property.signalCount}箇所）
                  </span>
                  <strong>+{selectedItem.breakdown.signalDelayMin.toFixed(1)}分</strong>
                </div>
                <div>
                  <span>
                    踏切待ち（{selectedItem.property.crossingCount}箇所）
                  </span>
                  <strong>+{selectedItem.breakdown.crossingDelayMin.toFixed(1)}分</strong>
                </div>
                <div>
                  <span>
                    坂道ペナルティ（上り{selectedItem.property.elevationGainM}m）
                  </span>
                  <strong>+{selectedItem.breakdown.slopePenaltyMin.toFixed(1)}分</strong>
                </div>
                <div>
                  <span>最寄駅入口〜ホーム＋発車待ち</span>
                  <strong>
                    {(
                      selectedItem.breakdown.entranceToPlatformMin +
                      selectedItem.breakdown.headwayWaitMin
                    ).toFixed(1)}
                    分
                  </strong>
                </div>
                <div>
                  <span>電車乗車＋乗換移動</span>
                  <strong>
                    {(
                      selectedItem.breakdown.rideMin +
                      selectedItem.breakdown.transferMin
                    ).toFixed(1)}
                    分
                  </strong>
                </div>
                <div>
                  <span>着駅ホーム〜本社入口＋ゲート/EV</span>
                  <strong>
                    {(
                      selectedItem.breakdown.arrivalWalkMin +
                      selectedItem.breakdown.officeLobbyMin
                    ).toFixed(1)}
                    分
                  </strong>
                </div>
              </div>

              {selectedItem.breakdown.realData && (
                <div className="real-data-box">
                  <strong>実測オープンデータ（キャッシュ済み）</strong>
                  <span>
                    国土地理院標高: 物件{' '}
                    {selectedItem.breakdown.realData.propertyElevationM ?? '-'}m / 駅{' '}
                    {selectedItem.breakdown.realData.stationElevationM ?? '-'}m
                    （{selectedItem.breakdown.realData.elevationSource}）
                  </span>
                  <span>
                    帰り道（駅→自宅）の上り高低差:{' '}
                    {selectedItem.breakdown.realData.elevationGainToHomeM ?? 0}m
                    {selectedItem.breakdown.realData.returnSlopeDiffMin > 0 &&
                      `（帰り +${selectedItem.breakdown.realData.returnSlopeDiffMin.toFixed(
                        1
                      )}分重い）`}
                  </span>
                  {selectedItem.breakdown.realData.osrmDistanceM !== null && (
                    <span>
                      {selectedItem.breakdown.realData.distanceFlaggedOutlier
                        ? `⚠ OSRM異常値検出 (${selectedItem.breakdown.realData.osrmDistanceM}m vs 直線${selectedItem.breakdown.realData.directDistanceM}m) → 自動ガード済み`
                        : `OSRM実道路距離: ${selectedItem.breakdown.realData.osrmDistanceM}m（直線${selectedItem.breakdown.realData.directDistanceM}m）`}
                    </span>
                  )}
                </div>
              )}

              {selectedItem.property.notes && (
                <p className="detail-note">メモ: {selectedItem.property.notes}</p>
              )}
            </div>
          )}
        </section>
      </main>

      {showAddModal && (
        <AddPropertyModal
          stations={STATIONS}
          onClose={() => setShowAddModal(false)}
          onAdd={handleAddProperty}
        />
      )}
    </div>
  );
}

export default App;
