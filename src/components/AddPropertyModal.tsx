import React, { useState } from 'react';
import { Loader2, Search, Sparkles, X } from 'lucide-react';
import type { LatLng, PropertyItem, StationMaster } from '../types';
import { enrichPropertyByAddress } from '../services/geoApi';
import { parseListingText } from '../services/listingParser';

interface Props {
  stations: StationMaster[];
  onClose: () => void;
  onAdd: (property: PropertyItem) => void;
}

export function AddPropertyModal({ stations, onClose, onAdd }: Props) {
  const [title, setTitle] = useState('');
  const [address, setAddress] = useState('');
  const [addressPrecision, setAddressPrecision] = useState<'exact' | 'chome'>('exact');
  const [stationId, setStationId] = useState(stations[1]?.id ?? stations[0].id);
  const [listedWalkMin, setListedWalkMin] = useState(6);
  const [signalCount, setSignalCount] = useState(2);
  const [crossingCount, setCrossingCount] = useState(0);
  const [elevationGainM, setElevationGainM] = useState(0);
  const [homeExitMin, setHomeExitMin] = useState(1.5);
  const [rentYen, setRentYen] = useState(120000);
  const [managementFeeYen, setManagementFeeYen] = useState(8000);
  const [layout, setLayout] = useState('1K');
  const [areaSqm, setAreaSqm] = useState(25);
  const [ageYears, setAgeYears] = useState(8);
  const [sourceUrl, setSourceUrl] = useState('');
  const [notes, setNotes] = useState('');
  const [geocodedLoc, setGeocodedLoc] = useState<LatLng | null>(null);
  const [geoStatus, setGeoStatus] = useState<string | null>(null);
  const [isEnriching, setIsEnriching] = useState(false);
  const [pasteText, setPasteText] = useState('');
  const [parseStatus, setParseStatus] = useState<string | null>(null);

  const handleParseText = () => {
    if (!pasteText.trim()) return;
    const parsed = parseListingText(pasteText, stations);
    if (parsed.title) setTitle(parsed.title);
    if (parsed.address) setAddress(parsed.address);
    if (parsed.addressPrecision) setAddressPrecision(parsed.addressPrecision);
    if (parsed.rentYen) setRentYen(parsed.rentYen);
    if (parsed.managementFeeYen !== undefined) setManagementFeeYen(parsed.managementFeeYen);
    if (parsed.layout) setLayout(parsed.layout);
    if (parsed.areaSqm) setAreaSqm(parsed.areaSqm);
    if (parsed.ageYears !== undefined) setAgeYears(parsed.ageYears);
    if (parsed.stationId) setStationId(parsed.stationId);
    if (parsed.listedWalkMin) setListedWalkMin(parsed.listedWalkMin);
    setParseStatus(
      parsed.matchedFields.length > 0
        ? `抽出完了: ${parsed.matchedFields.join(' / ')}`
        : '自動抽出できる項目が見つかりませんでした。'
    );
  };

  const handleAutoFetchGeo = async () => {
    if (!address.trim()) {
      setGeoStatus('先に住所を入力してください（例: 品川区東大井5丁目）');
      return;
    }
    const station = stations.find((s) => s.id === stationId) ?? stations[0];
    setIsEnriching(true);
    setGeoStatus('国土地理院API・OSRMから実測値を取得中…');
    try {
      const result = await enrichPropertyByAddress(address, station.location);
      if (!result) {
        setGeoStatus('住所が見つかりませんでした。表記を変えて試してください。');
        return;
      }
      setGeocodedLoc(result.location);
      setAddress(result.resolvedAddress);
      if (result.estimatedWalkMin !== null) {
        setListedWalkMin(Math.ceil(result.estimatedWalkMin));
      }
      setElevationGainM(Math.round(result.elevationGainToStationM));
      const srcNote =
        result.distanceSource === 'osrm'
          ? `OSRM道路距離 ${result.distanceM}m`
          : `推定道路距離 ${result.distanceM}m（OSRM異常値ガードで直線×1.28に補正）`;
      setGeoStatus(
        `取得完了: ${srcNote} / 標高 ${result.propertyElevationM ?? '?'}m→駅 ${
          result.stationElevationM ?? '?'
        }m（行き上り ${result.elevationGainToStationM}m・帰り上り ${
          result.elevationGainToHomeM
        }m）`
      );
    } catch {
      setGeoStatus('API取得に失敗しました。手入力で追加できます。');
    } finally {
      setIsEnriching(false);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const station = stations.find((s) => s.id === stationId) ?? stations[0];
    // ジオコーディング取得済みなら実座標、未取得なら駅近傍オフセット
    const angle = Math.random() * Math.PI * 2;
    const distDeg = listedWalkMin * 0.00075;
    const newItem: PropertyItem = {
      id: `custom-${Date.now()}`,
      title: title.trim() || `${station.name}の検討物件`,
      address: address.trim() || `${station.name}駅周辺`,
      addressPrecision,
      location: geocodedLoc ?? {
        lat: station.location.lat + Math.sin(angle) * distDeg * 0.85,
        lng: station.location.lng + Math.cos(angle) * distDeg,
      },
      rentYen: Number(rentYen),
      managementFeeYen: Number(managementFeeYen),
      layout,
      areaSqm: Number(areaSqm),
      ageYears: Number(ageYears),
      stationId,
      listedWalkMin: Number(listedWalkMin),
      signalCount: Number(signalCount),
      crossingCount: Number(crossingCount),
      elevationGainM: Number(elevationGainM),
      homeExitMin: Number(homeExitMin),
      sourceUrl: sourceUrl.trim() || undefined,
      sourceLabel: sourceUrl.trim() ? '登録URL' : '手入力',
      notes: notes.trim() || undefined,
      isCustom: true,
    };
    onAdd(newItem);
    onClose();
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div>
            <h2>検討物件を追加（ローカル保存）</h2>
            <p className="modal-sub">
              SUUMO / HOME&apos;S 等で見つけた物件を登録して、実質ドアトゥドアを比較できます
            </p>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="閉じる">
            <X size={18} />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="modal-form">
          <div className="paste-box">
            <div className="paste-box-head">
              <strong>物件ページのテキストを貼って一括入力（任意）</strong>
              <button
                type="button"
                className="btn-secondary compact"
                onClick={handleParseText}
              >
                <Sparkles size={13} />
                自動抽出
              </button>
            </div>
            <textarea
              rows={3}
              placeholder="SUUMO / HOME'S等の物件ページから、物件名・賃料・管理費・間取り・面積・築年数・住所・最寄駅徒歩をそのままコピペして「自動抽出」"
              value={pasteText}
              onChange={(e) => setPasteText(e.target.value)}
            />
            {parseStatus && <span className="geo-status">{parseStatus}</span>}
          </div>

          <div className="form-grid">
            <label className="span-2">
              物件名
              <input
                type="text"
                placeholder="例: ○○マンション大井町"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                required
              />
            </label>

            <label>
              最寄駅
              <select value={stationId} onChange={(e) => setStationId(e.target.value)}>
                {stations.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}（{s.commuteToWorkplace.routeLabel}）
                  </option>
                ))}
              </select>
            </label>

            <label>
              住所精度
              <select
                value={addressPrecision}
                onChange={(e) => setAddressPrecision(e.target.value as 'exact' | 'chome')}
              >
                <option value="exact">番地まで判明（±1分）</option>
                <option value="chome">町丁目まで（±3分）</option>
              </select>
            </label>

            <label className="span-2">
              住所（入力して「実測値を自動取得」を押せます）
              <div className="inline-input-row">
                <input
                  type="text"
                  placeholder="例: 品川区東大井5-18"
                  value={address}
                  onChange={(e) => setAddress(e.target.value)}
                />
                <button
                  type="button"
                  className="btn-secondary compact"
                  onClick={handleAutoFetchGeo}
                  disabled={isEnriching}
                >
                  {isEnriching ? <Loader2 size={14} className="spin" /> : <Search size={14} />}
                  実測値を自動取得
                </button>
              </div>
              {geoStatus && <span className="geo-status">{geoStatus}</span>}
            </label>

            <label>
              公称 駅徒歩（分）
              <input
                type="number"
                min={1}
                max={30}
                value={listedWalkMin}
                onChange={(e) => setListedWalkMin(Number(e.target.value))}
              />
            </label>

            <label>
              信号の数（個）
              <input
                type="number"
                min={0}
                max={20}
                value={signalCount}
                onChange={(e) => setSignalCount(Number(e.target.value))}
              />
            </label>

            <label>
              踏切の数（個）
              <input
                type="number"
                min={0}
                max={5}
                value={crossingCount}
                onChange={(e) => setCrossingCount(Number(e.target.value))}
              />
            </label>

            <label>
              行きの上り高低差（m）
              <input
                type="number"
                min={0}
                max={60}
                value={elevationGainM}
                onChange={(e) => setElevationGainM(Number(e.target.value))}
              />
            </label>

            <label>
              玄関〜エントランス（分）
              <input
                type="number"
                min={0.5}
                max={8}
                step={0.5}
                value={homeExitMin}
                onChange={(e) => setHomeExitMin(Number(e.target.value))}
              />
            </label>

            <label>
              家賃（円）
              <input
                type="number"
                min={40000}
                step={1000}
                value={rentYen}
                onChange={(e) => setRentYen(Number(e.target.value))}
              />
            </label>

            <label>
              管理費（円）
              <input
                type="number"
                min={0}
                step={1000}
                value={managementFeeYen}
                onChange={(e) => setManagementFeeYen(Number(e.target.value))}
              />
            </label>

            <label>
              間取り
              <input type="text" value={layout} onChange={(e) => setLayout(e.target.value)} />
            </label>

            <label>
              広さ（㎡）
              <input
                type="number"
                min={10}
                step={0.5}
                value={areaSqm}
                onChange={(e) => setAreaSqm(Number(e.target.value))}
              />
            </label>

            <label>
              築年数（年）
              <input
                type="number"
                min={0}
                max={60}
                value={ageYears}
                onChange={(e) => setAgeYears(Number(e.target.value))}
              />
            </label>

            <label className="span-2">
              物件ページURL（SUUMO / HOME&apos;S等・任意）
              <input
                type="url"
                placeholder="https://..."
                value={sourceUrl}
                onChange={(e) => setSourceUrl(e.target.value)}
              />
            </label>

            <label className="span-2">
              メモ（任意）
              <input
                type="text"
                placeholder="例: 駅前スーパーが近い、大通り沿い"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
              />
            </label>
          </div>

          <div className="modal-actions">
            <button type="button" className="btn-secondary" onClick={onClose}>
              キャンセル
            </button>
            <button type="submit" className="btn-primary">
              追加して計算する
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
