(() => {
  if (window.__D2D_SUUMO_LOADED__) return;
  window.__D2D_SUUMO_LOADED__ = true;

  const DEFAULT_SETTINGS = {
    destStation: '東京',
    workplaceLabel: '勤務先',
    homeExitMin: 2,
    officeLobbyMin: 4,
    stationMode: 'standard', // smooth | standard | crowded
    signalWaitSec: 40,
    maxMinFilter: 0, // 0 = off, else filter items over this min
    filterAction: 'hide', // hide | dim
    sortMode: 'none', // none | d2d | value
  };

  const MODE_MULT = { smooth: 0.75, standard: 1.0, crowded: 1.35 };
  const MODE_UNCERTAINTY = { smooth: 1.0, standard: 1.5, crowded: 2.5 };

  let settings = { ...DEFAULT_SETTINGS };
  let geoCache = {};
  let signalCache = {};
  let seenListings = {};
  let starredKeys = {};
  const stationElevCache = {};
  const renderedCards = [];

  let STATION_BY_NAME = new Map();

  function rebuildStationTable() {
    if (typeof window.D2D_BUILD_ROUTES === 'function') {
      window.D2D_BUILD_ROUTES(settings.destStation, settings.workplaceLabel);
    }
    STATION_BY_NAME = new Map((window.D2D_STATIONS || []).map((s) => [s.name, s]));
  }

  function loadState() {
    return new Promise((resolve) => {
      if (typeof chrome !== 'undefined' && chrome.storage?.local) {
        chrome.storage.local.get(
          ['d2dSettings', 'd2dGeoCache', 'd2dSignalCache', 'd2dSeenListings', 'd2dStarredKeys'],
          (res) => {
            if (res.d2dSettings) settings = { ...DEFAULT_SETTINGS, ...res.d2dSettings };
            if (res.d2dGeoCache) geoCache = res.d2dGeoCache;
            if (res.d2dSignalCache) signalCache = res.d2dSignalCache;
            if (res.d2dStarredKeys) starredKeys = res.d2dStarredKeys;
            if (res.d2dSeenListings) {
              // 過去バージョンの詳細ページ誤登録（「お気に入りに追加する」等）を自動掃除
              const cleaned = {};
              for (const [k, v] of Object.entries(res.d2dSeenListings)) {
                if (v && v.title && !v.title.includes('お気に入りに追加') && v.rent !== '') {
                  cleaned[k] = v;
                }
              }
              seenListings = cleaned;
            }
            resolve();
          }
        );
      } else {
        resolve();
      }
    });
  }

  function saveSettings() {
    if (typeof chrome !== 'undefined' && chrome.storage?.local) {
      chrome.storage.local.set({ d2dSettings: settings });
    }
  }

  function saveGeoCache() {
    if (typeof chrome !== 'undefined' && chrome.storage?.local) {
      chrome.storage.local.set({ d2dGeoCache: geoCache });
    }
  }

  function saveSignalCache() {
    if (typeof chrome !== 'undefined' && chrome.storage?.local) {
      chrome.storage.local.set({ d2dSignalCache: signalCache });
    }
  }

  function saveSeenListings() {
    if (typeof chrome !== 'undefined' && chrome.storage?.local) {
      chrome.storage.local.set({ d2dSeenListings: seenListings });
    }
  }

  function saveStarredKeys() {
    if (typeof chrome !== 'undefined' && chrome.storage?.local) {
      chrome.storage.local.set({ d2dStarredKeys: starredKeys });
    }
  }

  function findPaginationLink(label) {
    const links = document.querySelectorAll('.pagination_set-nav a, .pagination a');
    for (const a of links) {
      if ((a.innerText || '').trim().includes(label)) {
        return a;
      }
    }
    return null;
  }

  // 住所が番地・号まで判明しているか、町丁目止まりかを判定
  function detectAddressPrecision(address) {
    if (!address) return 'chome';
    // 例: "品川区東大井5-18" / "港区芝浦2丁目14-5" は exact
    if (/\d+[-−丁目]\d+[-−]\d+/.test(address) || /\d+[-−]\d+/.test(address)) {
      return 'exact';
    }
    return 'chome';
  }

  // SUUMOが検索結果カード内に出す「目的駅までの所要時間・乗換回数」を抽出
  function parseSuumoTargetCommute(fullText) {
    const accessStations = window.D2D_WORKPLACE?.accessStations || {};
    const names = Object.values(accessStations).map((a) => a.name).filter(Boolean);
    if (names.length === 0) return null;
    const regex = new RegExp(`(${names.join('|')})駅\\s*[（(]\\s*(\\d{1,3})\\s*分\\s*[・･]\\s*(\\d{1,2})\\s*回\\s*[）)]`);
    const m = fullText.match(regex);
    if (!m) return null;
    const arrName = m[1];
    const entry = Object.entries(accessStations).find(([, v]) => v.name === arrName);
    if (!entry) return null;
    return {
      arr: entry[0],
      arrName,
      rideAndXferMin: parseInt(m[2], 10),
      xferCount: parseInt(m[3], 10),
    };
  }

  function parseAnyStationWalk(text) {
    const list = [];
    const regex = /([^\s/／「」（）()]{1,14})駅\s*(?:歩|徒歩)\s*(\d{1,2})\s*分/g;
    let m;
    while ((m = regex.exec(text)) !== null) {
      const name = m[1].trim();
      const walkMin = parseInt(m[2], 10);
      if (walkMin > 0 && walkMin <= 35) {
        list.push({ name, walkMin });
      }
    }
    return list;
  }

  function parseStationCandidates(accessText, fullCardText) {
    const candidates = [];
    const rawList = parseAnyStationWalk(accessText);

    // 1. 登録済み駅マスタにマッチする候補
    for (const item of rawList) {
      const st = STATION_BY_NAME.get(item.name);
      if (st) {
        candidates.push({ station: st, walkMin: item.walkMin });
      }
    }

    // 2. マスタ未登録駅だけのカード（候補0件）の場合に限り、SUUMOの目的駅時間をフォールバック利用
    // （別駅の徒歩分とSUUMOの最短電車時間が混ざるのを防ぐため）
    if (candidates.length === 0) {
      const suumoTarget = parseSuumoTargetCommute(fullCardText);
      if (suumoTarget && rawList.length > 0) {
        const shortestWalk = [...rawList].sort((a, b) => a.walkMin - b.walkMin)[0];
        const syntheticStation = {
          id: `suumo-${shortestWalk.name}`,
          name: shortestWalk.name,
          lat: null,
          lng: null,
          e2p: 3.0,
          arr: suumoTarget.arr,
          ride: suumoTarget.rideAndXferMin,
          wait: 2.5,
          xfer: suumoTarget.xferCount,
          xferMin: suumoTarget.xferCount > 0 ? 2.5 * suumoTarget.xferCount : 0,
          route: `SUUMO参考（${suumoTarget.arrName}まで${suumoTarget.rideAndXferMin}分・乗換${suumoTarget.xferCount}回）`,
          isFallback: true,
        };
        candidates.push({ station: syntheticStation, walkMin: shortestWalk.walkMin });
      }
    }

    return candidates;
  }

  function estimateSignalsFromWalk(walkMin) {
    // 都心部の目安: 徒歩3分あたり約1信号（最低0、上限8）
    return Math.min(8, Math.max(0, Math.round(walkMin / 3)));
  }

  function parseRentMan(rentText) {
    if (!rentText) return null;
    const m = rentText.match(/(\d{1,2}(?:\.\d{1,2})?)\s*万/);
    return m ? parseFloat(m[1]) : null;
  }

  function parseYen(text) {
    if (!text) return 0;
    const t = text.replace(/,/g, '').trim();
    if (!t || t === '-') return 0;
    const mMan = t.match(/(\d+(?:\.\d+)?)\s*万/);
    if (mMan) return Math.round(parseFloat(mMan[1]) * 10000);
    const mYen = t.match(/(\d+)/);
    return mYen ? parseInt(mYen[1], 10) : 0;
  }

  function formatTotalMan(yen) {
    if (!yen || yen <= 0) return '-';
    return `${(yen / 10000).toFixed(2).replace(/\.?0+$/, '')}万`;
  }

  function normalizeListingKey(address, totalRentYen, walkMin) {
    const normAddr = (address || '').replace(/\s+/g, '').replace(/[０-９]/g, (ch) =>
      String.fromCharCode(ch.charCodeAt(0) - 0xfee0)
    );
    return `${normAddr}|${totalRentYen || ''}|${walkMin}`;
  }

  function calcCommute(station, walkMin, elevData, signalData, addressPrecision) {
    const wp = window.D2D_WORKPLACE;
    const arr = wp.accessStations[station.arr];
    const modeFactor = MODE_MULT[settings.stationMode] ?? 1.0;
    const isDirectWalk =
      (station.arr && station.name === arr.name && station.ride === 0) ||
      Boolean(station.directWalkToHqMin);

    const homeExitMin = Number(settings.homeExitMin);
    const walkBaseMin = station.directWalkToHqMin
      ? Math.max(walkMin, station.directWalkToHqMin)
      : walkMin;
    const hasRealSignal = Boolean(signalData);
    const sigCount = hasRealSignal
      ? signalData.estSignals
      : estimateSignalsFromWalk(walkBaseMin);
    const crossingCount = hasRealSignal ? signalData.crossings : 0;
    const sigDelayMin = (sigCount * settings.signalWaitSec) / 60;
    const crossDelayMin = (crossingCount * 65) / 60;

    const upGoM = elevData?.upGoM ?? 0;
    const upRetM = elevData?.upRetM ?? 0;
    const slopeGoMin = upGoM > 0 ? (upGoM / 10) * 0.9 : 0;
    const slopeRetMin = upRetM > 0 ? (upRetM / 10) * 0.9 : 0;

    const e2pMin = isDirectWalk ? 0 : station.e2p * modeFactor;
    const waitMin = isDirectWalk ? 0 : station.wait;
    const rideMin = isDirectWalk ? 0 : station.ride;
    const xferMin = isDirectWalk
      ? 0
      : station.xferMin * (station.xfer > 0 ? modeFactor : 1);
    // 徒歩直行圏では駅デッキ分を二重計上せず、最小の方向バッファ1.5分のみ
    const arrWalkMin = isDirectWalk
      ? 1.5
      : arr.platformToExitMin * modeFactor + arr.exitToLobbyMin;
    const officeMin = Number(settings.officeLobbyMin);

    const totalMin =
      homeExitMin +
      walkBaseMin +
      sigDelayMin +
      crossDelayMin +
      slopeGoMin +
      e2pMin +
      waitMin +
      rideMin +
      xferMin +
      arrWalkMin +
      officeMin;

    const naiveMin = walkMin + rideMin + (isDirectWalk ? 0 : 0);
    // 町丁目止まりの住所は代表点誤差が大きいためレンジを正直に広げる
    const addrUncertainty = addressPrecision === 'chome' ? 3.5 : 1.0;
    const uncertainty = (isDirectWalk ? 1.5 : MODE_UNCERTAINTY[settings.stationMode]) + addrUncertainty;

    return {
      totalMin: Math.round(totalMin * 10) / 10,
      minRange: Math.max(1, Math.floor(totalMin - uncertainty)),
      maxRange: Math.ceil(totalMin + uncertainty),
      diffMin: Math.round((totalMin - naiveMin) * 10) / 10,
      homeExitMin,
      walkBaseMin,
      sigCount,
      crossingCount,
      hasRealSignal,
      sigDelayMin: Math.round(sigDelayMin * 10) / 10,
      crossDelayMin: Math.round(crossDelayMin * 10) / 10,
      slopeGoMin: Math.round(slopeGoMin * 10) / 10,
      slopeRetMin: Math.round(slopeRetMin * 10) / 10,
      upGoM,
      upRetM,
      e2pMin: Math.round(e2pMin * 10) / 10,
      waitMin,
      rideMin,
      xferMin: Math.round(xferMin * 10) / 10,
      arrWalkMin: Math.round(arrWalkMin * 10) / 10,
      officeMin,
      arrName: arr.name,
      arrExit: isDirectWalk ? '徒歩直行（二重計上なし）' : arr.exit,
      route: station.route,
      directAlt: station.directAlt || null,
      stationName: station.name,
      walkMin,
      hasElev: Boolean(elevData),
      addressPrecision,
    };
  }

  function getBandClass(min) {
    if (min <= 30) return 'd2d-green';
    if (min <= 40) return 'd2d-blue';
    if (min <= 50) return 'd2d-amber';
    return 'd2d-red';
  }

  async function fetchElevation(lat, lng) {
    try {
      const res = await fetch(
        `https://cyberjapandata2.gsi.go.jp/general/dem/scripts/getelevation.php?lon=${lng}&lat=${lat}&outtype=JSON`
      );
      if (!res.ok) return null;
      const data = await res.json();
      return typeof data.elevation === 'number' ? data.elevation : null;
    } catch {
      return null;
    }
  }

  async function fetchElevationPair(address, station) {
    if (station.lat === null || station.lng === null) return null;
    const cacheKey = `${address}|${station.id}`;
    if (geoCache[cacheKey]) return geoCache[cacheKey];

    try {
      const geoRes = await fetch(
        `https://msearch.gsi.go.jp/address-search/AddressSearch?q=${encodeURIComponent(address)}`
      );
      if (!geoRes.ok) return null;
      const geoData = await geoRes.json();
      if (!Array.isArray(geoData) || geoData.length === 0) return null;
      const [lng, lat] = geoData[0].geometry.coordinates;

      const propElev = await fetchElevation(lat, lng);
      if (stationElevCache[station.id] === undefined) {
        stationElevCache[station.id] = await fetchElevation(station.lat, station.lng);
      }
      const stnElev = stationElevCache[station.id];

      if (propElev === null || stnElev === null) return null;
      const entry = {
        lat,
        lng,
        propElev: Math.round(propElev * 10) / 10,
        stnElev: Math.round(stnElev * 10) / 10,
        upGoM: Math.max(0, Math.round((stnElev - propElev) * 10) / 10),
        upRetM: Math.max(0, Math.round((propElev - stnElev) * 10) / 10),
        fetchedAt: Date.now(),
      };
      geoCache[cacheKey] = entry;
      saveGeoCache();
      return entry;
    } catch {
      return null;
    }
  }

  // OpenStreetMap Overpass API から物件〜駅間の信号機・踏切ノード数を取得
  // 成功キャッシュ＋失敗時のネガティブキャッシュ（30分間リトライ抑止）で安定化
  async function fetchSignalsOverpass(propLat, propLng, station) {
    if (!propLat || !propLng || station.lat === null || station.lng === null) return null;
    const key = `${propLat.toFixed(4)},${propLng.toFixed(4)}|${station.id}`;
    const cached = signalCache[key];
    if (cached) {
      if (cached.failed) {
        if (Date.now() - (cached.fetchedAt || 0) < 30 * 60 * 1000) return null;
      } else {
        return cached;
      }
    }

    const pad = 0.0005;
    const s = Math.min(propLat, station.lat) - pad;
    const n = Math.max(propLat, station.lat) + pad;
    const w = Math.min(propLng, station.lng) - pad;
    const e = Math.max(propLng, station.lng) + pad;
    const query =
      `[out:json][timeout:4];(` +
      `node["highway"="traffic_signals"](${s},${w},${n},${e});` +
      `node["railway"="level_crossing"](${s},${w},${n},${e});` +
      `);out body;`;
    try {
      const res = await fetch(
        `https://overpass-api.de/api/interpreter?data=${encodeURIComponent(query)}`
      );
      if (!res.ok) {
        signalCache[key] = { failed: true, fetchedAt: Date.now() };
        saveSignalCache();
        return null;
      }
      const data = await res.json();
      const els = data.elements || [];
      const rawSignals = els.filter((x) => x.tags?.highway === 'traffic_signals').length;
      const rawCrossings = els.filter((x) => x.tags?.railway === 'level_crossing').length;
      const entry = {
        rawSignals,
        estSignals: Math.min(12, Math.max(0, Math.round(rawSignals * 0.35))),
        crossings: rawCrossings > 0 ? 1 : 0,
        fetchedAt: Date.now(),
      };
      signalCache[key] = entry;
      saveSignalCache();
      return entry;
    } catch {
      signalCache[key] = { failed: true, fetchedAt: Date.now() };
      saveSignalCache();
      return null;
    }
  }

  function renderBadge(cardObj) {
    const { container, hostEl, candidates, elevData, signalData, addressPrecision, listingMeta } =
      cardObj;
    let best = null;
    for (const c of candidates) {
      const calc = calcCommute(c.station, c.walkMin, elevData, signalData, addressPrecision);
      if (!best || calc.totalMin < best.totalMin) best = calc;
    }
    if (!best) return;

    // ページ横断ストック用に最新計算結果を名寄せ（住所・総家賃・徒歩分）で自動保存
    if (listingMeta) {
      const totalRentYen =
        listingMeta.totalRentYen > 0
          ? listingMeta.totalRentYen
          : Math.round((parseRentMan(listingMeta.rent) ?? 0) * 10000);
      const dedupKey = normalizeListingKey(cardObj.address, totalRentYen, best.walkMin);
      seenListings[dedupKey] = {
        key: dedupKey,
        title: listingMeta.title,
        address: cardObj.address,
        rent: listingMeta.rent,
        adminFeeYen: listingMeta.adminFeeYen || 0,
        totalRentYen,
        rentMan: totalRentYen > 0 ? totalRentYen / 10000 : parseRentMan(listingMeta.rent),
        url: listingMeta.url,
        totalMin: best.totalMin,
        minRange: best.minRange,
        maxRange: best.maxRange,
        stationName: best.stationName,
        walkMin: best.walkMin,
        route: best.route,
        seenAt: Date.now(),
      };
    }

    const band = getBandClass(best.totalMin);
    cardObj.lastTotalMin = best.totalMin;
    cardObj.lastTotalRentYen =
      listingMeta?.totalRentYen > 0
        ? listingMeta.totalRentYen
        : Math.round((parseRentMan(listingMeta?.rent) ?? 0) * 10000);
    cardObj.lastRentMan =
      cardObj.lastTotalRentYen > 0 ? cardObj.lastTotalRentYen / 10000 : parseRentMan(listingMeta?.rent);
    const isOver = settings.maxMinFilter > 0 && best.totalMin > settings.maxMinFilter;
    if (hostEl) {
      if (isOver && settings.filterAction === 'hide') {
        hostEl.style.display = 'none';
        hostEl.classList.remove('d2d-dimmed');
      } else {
        hostEl.style.display = '';
        hostEl.classList.toggle('d2d-dimmed', isOver && settings.filterAction === 'dim');
      }
    }

    const slopeTag =
      best.upGoM >= 5
        ? `<span class="d2d-tag warn">行き坂+${best.upGoM}m</span>`
        : best.upRetM >= 5
          ? `<span class="d2d-tag info">帰り坂+${best.upRetM}m</span>`
          : '';

    const elevTag = best.hasElev
      ? `<span class="d2d-tag ok">標高実測</span>`
      : `<span class="d2d-tag">標高推定</span>`;

    const sigTag = best.hasRealSignal
      ? `<span class="d2d-tag ok">OSM信号${best.sigCount}</span>`
      : `<span class="d2d-tag">信号推定${best.sigCount}</span>`;

    const crossTag =
      best.crossingCount > 0 ? `<span class="d2d-tag warn">踏切あり</span>` : '';

    const precTag =
      best.addressPrecision === 'chome'
        ? `<span class="d2d-tag warn">町丁目誤差±</span>`
        : '';

    const wpLabel = settings.workplaceLabel || window.D2D_WORKPLACE?.name || '勤務先';
    container.className = `d2d-badge-box ${band}`;
    container.innerHTML = `
      <div class="d2d-badge-row">
        <div class="d2d-score-block">
          <span class="d2d-hq-label">🏢 ${wpLabel}まで</span>
          <strong class="d2d-total">${Math.round(best.totalMin)}<span>分</span></strong>
          <span class="d2d-range">（${best.minRange}〜${best.maxRange}分）</span>
        </div>
        <div class="d2d-meta-block">
          <span class="d2d-gap">単純計算+${best.diffMin.toFixed(1)}分</span>
          ${slopeTag}
          ${crossTag}
          ${sigTag}
          ${elevTag}
          ${precTag}
          <button type="button" class="d2d-detail-toggle">内訳 ▾</button>
        </div>
      </div>
      <div class="d2d-detail-panel" hidden>
        <div class="d2d-route-line">
          <strong>${best.stationName}</strong>（公称歩${best.walkMin}分）→ ${best.route} → <strong>${best.arrName}</strong> ${best.arrExit}
          ${best.directAlt ? `<br/><span style="color:#0369a1;">直通0回あり: ${best.directAlt.route}（+${best.directAlt.extraMin}分）</span>` : ''}
        </div>
        <div class="d2d-grid">
          <span>自宅出るまで</span><strong>${best.homeExitMin}分</strong>
          <span>徒歩ベース</span><strong>${best.walkBaseMin}分</strong>
          <span>信号待ち（${best.hasRealSignal ? 'OSM' : '推定'}${best.sigCount}回）</span><strong>+${best.sigDelayMin}分</strong>
          <span>踏切待ち</span><strong>+${best.crossDelayMin}分</strong>
          <span>坂道ペナルティ（行き）</span><strong>+${best.slopeGoMin}分</strong>
          <span>駅構内＋待ち</span><strong>${(best.e2pMin + best.waitMin).toFixed(1)}分</strong>
          <span>乗車＋乗換</span><strong>${(best.rideMin + best.xferMin).toFixed(1)}分</strong>
          <span>${best.arrName}→本社＋EV</span><strong>${(best.arrWalkMin + best.officeMin).toFixed(1)}分</strong>
        </div>
      </div>
    `;

    const toggleBtn = container.querySelector('.d2d-detail-toggle');
    const panel = container.querySelector('.d2d-detail-panel');
    if (toggleBtn && panel) {
      toggleBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const isHidden = panel.hasAttribute('hidden');
        if (isHidden) {
          panel.removeAttribute('hidden');
          toggleBtn.textContent = '内訳 ▴';
        } else {
          panel.setAttribute('hidden', '');
          toggleBtn.textContent = '内訳 ▾';
        }
      });
    }
  }

  function applySortAndCount() {
    const listCards = renderedCards.filter((c) => c.hostEl);
    if (listCards.length === 0) return;

    // 同一親要素ごとにDOM並び替え
    const parent = listCards[0].hostEl.parentElement;
    if (parent) {
      const sorted = [...listCards].sort((a, b) => {
        if (settings.sortMode === 'd2d') {
          return (a.lastTotalMin ?? 999) - (b.lastTotalMin ?? 999);
        }
        if (settings.sortMode === 'value') {
          // 簡易コスパ: 家賃(万円)×10 + 実質時間×2.2（低いほど優秀）
          const va = (a.lastRentMan ?? 15) * 10 + (a.lastTotalMin ?? 60) * 2.2;
          const vb = (b.lastRentMan ?? 15) * 10 + (b.lastTotalMin ?? 60) * 2.2;
          return va - vb;
        }
        return (a.originalIndex ?? 0) - (b.originalIndex ?? 0);
      });
      for (const c of sorted) {
        if (c.hostEl.parentElement === parent) {
          parent.appendChild(c.hostEl);
        }
      }
    }

    const visibleCount = listCards.filter((c) => c.hostEl.style.display !== 'none').length;
    const countEl = document.getElementById('d2d-match-count');
    if (countEl) {
      countEl.textContent = `${visibleCount} / ${listCards.length}件`;
    }
  }

  function rerenderAll() {
    for (const c of renderedCards) renderBadge(c);
    applySortAndCount();
  }

  // SUUMO 物件一覧（.cassetteitem）への埋め込み
  async function scanListPage() {
    const items = document.querySelectorAll('.cassetteitem');
    for (const item of items) {
      if (item.dataset.d2dInjected) continue;
      const addrEl = item.querySelector('.cassetteitem_detail-col1');
      const accessEl = item.querySelector('.cassetteitem_detail-col2');
      const detailContainer = item.querySelector('.cassetteitem_detail');
      if (!accessEl || !detailContainer) continue;

      const fullCardText = item.innerText || '';
      const candidates = parseStationCandidates(accessEl.innerText || '', fullCardText);
      if (candidates.length === 0) continue;

      item.dataset.d2dInjected = '1';
      const address = (addrEl?.innerText || '').trim();
      const titleEl = item.querySelector('.cassetteitem_content-title');
      const rentEl = item.querySelector('.cassetteitem_price--rent');
      const adminEl = item.querySelector('.cassetteitem_price--administration');
      const linkEl = item.querySelector('.js-cassette_link_href');
      const title = (titleEl?.innerText || address || '物件').trim();
      const rent = (rentEl?.innerText || '').trim();
      const adminText = (adminEl?.innerText || '').trim();
      const baseRentYen = parseYen(rent);
      const adminFeeYen = parseYen(adminText);
      const totalRentYen = baseRentYen + adminFeeYen;
      const url = linkEl ? new URL(linkEl.getAttribute('href'), location.origin).href : location.href;
      const listingMeta = {
        key: `${title}|${address}|${totalRentYen}`,
        title,
        rent,
        adminFeeYen,
        totalRentYen,
        url,
      };
      const addressPrecision = detectAddressPrecision(address);

      const box = document.createElement('div');
      // display: table の .cassetteitem_detail の中に入れると4列目に潰れるため、直後に横幅100%で挿入する
      detailContainer.insertAdjacentElement('afterend', box);

      const cardObj = {
        container: box,
        hostEl: item,
        address,
        addressPrecision,
        listingMeta,
        candidates,
        elevData: null,
        signalData: null,
        originalIndex: renderedCards.length,
        lastTotalMin: null,
      };
      renderedCards.push(cardObj);
      renderBadge(cardObj);
    }
    saveSeenListings();
  }

  // SUUMO 物件詳細ページへの埋め込み（ストックには追加しない＋アクセス欄に限定して誤爆防止）
  async function scanDetailPage() {
    const header = document.querySelector('.section_h1-header, .section_h1-header-title');
    if (!header || header.dataset.d2dInjected) return;

    // ページ全体ではなく「詳細の駅・交通欄」を優先して抽出（他物件の有楽町等への誤爆を防ぐ）
    const accessNodes = document.querySelectorAll('.property_view_note-emphasis, .property_view_detail-body, .property_view_table');
    let accessText = '';
    accessNodes.forEach((el) => {
      const t = el.innerText || '';
      if (t.includes('駅') && (t.includes('歩') || t.includes('徒歩'))) {
        accessText += t + '\n';
      }
    });
    if (!accessText) {
      accessText = (document.body.innerText || '').slice(0, 2000);
    }

    const candidates = parseStationCandidates(accessText, accessText);
    if (candidates.length === 0) return;

    const addrMatch = accessText.match(/((?:東京都|神奈川県|埼玉県|千葉県)[^\s\n]{4,30})/);
    const address = addrMatch ? addrMatch[1] : '';
    const addressPrecision = detectAddressPrecision(address);

    header.dataset.d2dInjected = '1';
    const box = document.createElement('div');
    header.insertAdjacentElement('afterend', box);

    const cardObj = {
      container: box,
      hostEl: null,
      address,
      addressPrecision,
      // 詳細ページからはストックに重複・ノイズ追加しない
      listingMeta: null,
      candidates,
      elevData: null,
      signalData: null,
    };
    renderedCards.push(cardObj);
    renderBadge(cardObj);
  }

  // バックグラウンドで国土地理院の標高＋OSM信号・踏切データを順次取得（429回避のため上限付き）
  async function enrichElevationsGradually() {
    let overpassCalls = 0;
    const MAX_OVERPASS_PER_PAGE = 8;
    for (const cardObj of renderedCards) {
      if (!cardObj.address || cardObj.candidates.length === 0) continue;
      const stationWithCoord = cardObj.candidates.find(
        (c) => c.station.lat !== null && c.station.lng !== null
      );
      if (!stationWithCoord) continue;

      if (!cardObj.elevData) {
        const elev = await fetchElevationPair(cardObj.address, stationWithCoord.station);
        if (elev) {
          cardObj.elevData = elev;
          renderBadge(cardObj);
        }
      }
      if (
        !cardObj.signalData &&
        cardObj.elevData?.lat &&
        cardObj.elevData?.lng &&
        overpassCalls < MAX_OVERPASS_PER_PAGE
      ) {
        overpassCalls += 1;
        const sig = await fetchSignalsOverpass(
          cardObj.elevData.lat,
          cardObj.elevData.lng,
          stationWithCoord.station
        );
        if (sig) {
          cardObj.signalData = sig;
          renderBadge(cardObj);
        }
      }
      await new Promise((r) => setTimeout(r, 350));
    }
    saveSeenListings();
  }

  function openStockModal() {
    const existing = document.getElementById('d2d-stock-modal');
    if (existing) existing.remove();

    const rows = Object.values(seenListings);

    // 5,000円刻みの総家賃（管理費・共益費込）フィルタ選択肢を生成
    const rentStepOptions = ['<option value="0">総家賃: 上限なし</option>'];
    for (let yen = 70000; yen <= 250000; yen += 5000) {
      rentStepOptions.push(`<option value="${yen}">${(yen / 10000).toFixed(1)}万以下</option>`);
    }

    const adsCfg = window.D2D_ADS_CONFIG || { enabled: false, railAds: [], inlineAd: null };
    const railAdsHtml = adsCfg.enabled && Array.isArray(adsCfg.railAds)
      ? adsCfg.railAds
          .map((ad) =>
            ad.url
              ? `<a href="${ad.url}" target="_blank" rel="noopener noreferrer sponsored" class="d2d-ad-card d2d-ad-link">
                  <div class="d2d-ad-label">${ad.label || 'PR'}</div>
                  <div class="d2d-ad-title">${ad.title}</div>
                  <div class="d2d-ad-desc">${ad.desc}</div>
                </a>`
              : `<div class="d2d-ad-card">
                  <div class="d2d-ad-label">${ad.label || 'PR'}</div>
                  <div class="d2d-ad-title">${ad.title}</div>
                  <div class="d2d-ad-desc">${ad.desc}</div>
                </div>`
          )
          .join('')
      : `<div class="d2d-ad-card">
          <div class="d2d-ad-label">PR / 広告枠</div>
          <div class="d2d-ad-title">引越し見積もり比較</div>
          <div class="d2d-ad-desc">adsConfig.js にASP URLを設定すると有効化</div>
        </div>
        <div class="d2d-ad-card">
          <div class="d2d-ad-label">PR / 広告枠</div>
          <div class="d2d-ad-title">光回線・電力まとめ</div>
          <div class="d2d-ad-desc">adsConfig.js にASP URLを設定すると有効化</div>
        </div>`;

    const modal = document.createElement('div');
    modal.id = 'd2d-stock-modal';
    modal.innerHTML = `
      <div class="d2d-modal-card">
        <div class="d2d-modal-head">
          <strong id="d2d-stock-heading">ストック比較（全${rows.length}件）</strong>
          <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
            <input id="d2d-stock-filter" type="text" placeholder="駅名・物件名" style="padding:3px 8px;border:1px solid #cbd5e1;border-radius:6px;font-size:11px;width:110px;" />
            <select id="d2d-stock-maxrent" style="padding:3px 6px;border:1px solid #cbd5e1;border-radius:6px;font-size:11px;">
              ${rentStepOptions.join('')}
            </select>
            <select id="d2d-stock-maxmin" style="padding:3px 6px;border:1px solid #cbd5e1;border-radius:6px;font-size:11px;">
              <option value="0">時間: すべて</option>
              <option value="35">35分以内</option>
              <option value="40">40分以内</option>
              <option value="45">45分以内</option>
              <option value="50">50分以内</option>
            </select>
            <select id="d2d-stock-sort" style="padding:3px 6px;border:1px solid #cbd5e1;border-radius:6px;font-size:11px;">
              <option value="d2d">実質時間順</option>
              <option value="value">コスパ順（込）</option>
              <option value="rent">総家賃が安い順（込）</option>
            </select>
            <label style="font-size:11px;display:inline-flex;align-items:center;gap:3px;cursor:pointer;">
              <input id="d2d-stock-star-only" type="checkbox" />⭐のみ
            </label>
            <button id="d2d-stock-ai-copy" type="button" class="d2d-ai-copy-btn">AI判定用にコピー</button>
            <button id="d2d-stock-clear" type="button">全消去</button>
            <button id="d2d-stock-close" type="button">閉じる</button>
          </div>
        </div>
        <div class="d2d-modal-layout">
          <div class="d2d-modal-body" id="d2d-stock-body"></div>
          <aside class="d2d-ad-rail" aria-label="スポンサー枠">
            ${railAdsHtml}
          </aside>
        </div>
      </div>
    `;
    document.body.appendChild(modal);

    const bodyEl = modal.querySelector('#d2d-stock-body');
    const headingEl = modal.querySelector('#d2d-stock-heading');
    const filterEl = modal.querySelector('#d2d-stock-filter');
    const maxRentEl = modal.querySelector('#d2d-stock-maxrent');
    const maxMinEl = modal.querySelector('#d2d-stock-maxmin');
    const sortEl = modal.querySelector('#d2d-stock-sort');
    const starOnlyEl = modal.querySelector('#d2d-stock-star-only');
    const aiCopyBtn = modal.querySelector('#d2d-stock-ai-copy');
    let currentFiltered = [];

    const getTotalYen = (r) =>
      r.totalRentYen > 0 ? r.totalRentYen : Math.round((r.rentMan ?? 0) * 10000);

    const renderRows = () => {
      const kw = filterEl.value.trim();
      const maxRentYen = Number(maxRentEl.value);
      const maxMin = Number(maxMinEl.value);
      const sortMode = sortEl.value;
      const starOnly = starOnlyEl.checked;

      let filtered = rows.filter((r) => {
        const totalYen = getTotalYen(r);
        if (starOnly && !starredKeys[r.key]) return false;
        if (maxMin > 0 && r.totalMin > maxMin) return false;
        if (maxRentYen > 0 && totalYen > maxRentYen) return false;
        if (
          kw &&
          !(r.title || '').includes(kw) &&
          !(r.stationName || '').includes(kw) &&
          !(r.address || '').includes(kw)
        ) {
          return false;
        }
        return true;
      });

      filtered = filtered.sort((a, b) => {
        if (sortMode === 'rent') return (getTotalYen(a) || 9999999) - (getTotalYen(b) || 9999999);
        if (sortMode === 'value') {
          const ya = (getTotalYen(a) || 150000) / 10000;
          const yb = (getTotalYen(b) || 150000) / 10000;
          return ya * 10 + a.totalMin * 2.2 - (yb * 10 + b.totalMin * 2.2);
        }
        return a.totalMin - b.totalMin;
      });

      currentFiltered = filtered;
      headingEl.textContent = `ストック比較（${filtered.length} / ${rows.length}件）`;
      bodyEl.innerHTML = filtered
        .map((r, idx) => {
          const starred = Boolean(starredKeys[r.key]);
          const totalYen = getTotalYen(r);
          const rentLabel = totalYen > 0 ? `${formatTotalMan(totalYen)}(込)` : r.rent || '-';
          const inlineCfg = adsCfg.inlineAd;
          const inlineAd =
            idx > 0 && idx % 15 === 0
              ? adsCfg.enabled && inlineCfg?.url
                ? `<a href="${inlineCfg.url}" target="_blank" rel="noopener noreferrer sponsored" class="d2d-inline-ad d2d-ad-link">[${inlineCfg.label || 'PR'}] ${inlineCfg.text}</a>`
                : `<div class="d2d-inline-ad">PR枠（引越し見積もり・光回線などのインライン広告スロット）</div>`
              : '';
          return `
        ${inlineAd}
        <div class="d2d-stock-row-ext">
          <button type="button" class="d2d-star-btn ${starred ? 'on' : ''}" data-key="${encodeURIComponent(
            r.key
          )}">${starred ? '★' : '☆'}</button>
          <strong class="d2d-stock-min">${Math.round(r.totalMin)}分</strong>
          <span class="d2d-stock-range">${r.minRange}〜${r.maxRange}</span>
          <span class="d2d-stock-rent">${rentLabel}</span>
          <a href="${r.url}" target="_blank" rel="noreferrer" class="d2d-stock-title">${r.title}</a>
          <span class="d2d-stock-sub">${r.stationName} 歩${r.walkMin}分</span>
        </div>`;
        })
        .join('');

      bodyEl.querySelectorAll('.d2d-star-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          const key = decodeURIComponent(btn.dataset.key);
          if (starredKeys[key]) {
            delete starredKeys[key];
          } else {
            starredKeys[key] = true;
          }
          saveStarredKeys();
          renderRows();
        });
      });
    };
    renderRows();

    filterEl.addEventListener('input', renderRows);
    maxRentEl.addEventListener('change', renderRows);
    maxMinEl.addEventListener('change', renderRows);
    sortEl.addEventListener('change', renderRows);
    starOnlyEl.addEventListener('change', renderRows);
    aiCopyBtn.addEventListener('click', async () => {
      const top = currentFiltered.slice(0, 30);
      const lines = top.map((r, i) => {
        const totalYen = getTotalYen(r);
        const rentLabel = totalYen > 0 ? `${formatTotalMan(totalYen)}(管理費込)` : r.rent || '-';
        return `${i + 1}. ${r.title} | 総家賃 ${rentLabel} | 実質 ${Math.round(r.totalMin)}分（${r.minRange}〜${r.maxRange}分） | ${r.stationName} 歩${r.walkMin}分 | ${r.route}`;
      });
      const prompt = [
        '以下の賃貸候補リストと、私の「今の住み方」「理想の住み方」を比較し、',
        '引越し初期費用・労力に見合う物件があるか、それとも「無理に引っ越さない方がいいか」を中立に判定してください。',
        '',
        '【今の住み方（ここを書き換え）】',
        '- 総家賃（管理費込）: 例 11.5万円',
        '- 実質ドアトゥドア: 例 38分',
        '- 満足点・不満点: ',
        '',
        '【理想の住み方（ここを書き換え）】',
        '- 譲れない条件: ',
        '- 妥協できる条件: ',
        '',
        `【候補リスト（上位${top.length}件）】`,
        ...lines,
      ].join('\n');
      try {
        await navigator.clipboard.writeText(prompt);
        const orig = aiCopyBtn.textContent;
        aiCopyBtn.textContent = `コピー完了 (${top.length}件)`;
        setTimeout(() => {
          aiCopyBtn.textContent = orig;
        }, 1800);
      } catch {
        window.prompt('以下をコピーしてAIに貼り付けてください', prompt);
      }
    });
    modal.querySelector('#d2d-stock-close').addEventListener('click', () => modal.remove());
    modal.addEventListener('click', (e) => {
      if (e.target === modal) modal.remove();
    });
    modal.querySelector('#d2d-stock-clear').addEventListener('click', () => {
      seenListings = {};
      starredKeys = {};
      saveSeenListings();
      saveStarredKeys();
      modal.remove();
      updateStockBtn();
    });
  }

  function updateStockBtn() {
    const btn = document.getElementById('d2d-open-stock');
    if (btn) {
      btn.textContent = `ストック比較 (${Object.keys(seenListings).length}件)`;
    }
  }

  // 右下フローティング操作バー
  function mountFloatingBar() {
    if (document.getElementById('d2d-float-bar')) return;
    const bar = document.createElement('div');
    bar.id = 'd2d-float-bar';
    const wpLabel = settings.workplaceLabel || window.D2D_WORKPLACE?.name || '勤務先';
    bar.innerHTML = `
      <div class="d2d-fb-head">
        <span class="d2d-fb-title">🏢 ${wpLabel} D2D</span>
        <span id="d2d-match-count" class="d2d-fb-count"></span>
      </div>
      <div class="d2d-fb-row">
        <label>自宅出る <input id="d2d-home-exit" type="number" min="0" max="15" step="0.5" value="${settings.homeExitMin}">分</label>
        <label>館内EV <input id="d2d-office-exit" type="number" min="0" max="15" step="0.5" value="${settings.officeLobbyMin}">分</label>
      </div>
      <div class="d2d-fb-row">
        <select id="d2d-station-mode">
          <option value="smooth" ${settings.stationMode === 'smooth' ? 'selected' : ''}>駅構内: スムーズ</option>
          <option value="standard" ${settings.stationMode === 'standard' ? 'selected' : ''}>駅構内: 標準</option>
          <option value="crowded" ${settings.stationMode === 'crowded' ? 'selected' : ''}>駅構内: 混雑・遠改札</option>
        </select>
        <select id="d2d-max-filter">
          <option value="0" ${settings.maxMinFilter === 0 ? 'selected' : ''}>上限: なし</option>
          <option value="30" ${settings.maxMinFilter === 30 ? 'selected' : ''}>30分以内</option>
          <option value="35" ${settings.maxMinFilter === 35 ? 'selected' : ''}>35分以内</option>
          <option value="40" ${settings.maxMinFilter === 40 ? 'selected' : ''}>40分以内</option>
          <option value="45" ${settings.maxMinFilter === 45 ? 'selected' : ''}>45分以内</option>
          <option value="50" ${settings.maxMinFilter === 50 ? 'selected' : ''}>50分以内</option>
          <option value="60" ${settings.maxMinFilter === 60 ? 'selected' : ''}>60分以内</option>
        </select>
      </div>
      <div class="d2d-fb-row">
        <select id="d2d-sort-mode" style="flex:1;">
          <option value="none" ${settings.sortMode === 'none' ? 'selected' : ''}>並替: SUUMO順</option>
          <option value="d2d" ${settings.sortMode === 'd2d' ? 'selected' : ''}>並替: 実質時間順</option>
          <option value="value" ${settings.sortMode === 'value' ? 'selected' : ''}>並替: コスパ順（込）</option>
        </select>
        <select id="d2d-filter-action" style="flex:1;">
          <option value="hide" ${settings.filterAction === 'hide' ? 'selected' : ''}>超過を非表示</option>
          <option value="dim" ${settings.filterAction === 'dim' ? 'selected' : ''}>超過を薄く</option>
        </select>
      </div>
      <div class="d2d-fb-row">
        <button id="d2d-open-stock" type="button" class="d2d-stock-btn" style="flex:1;">ストック比較 (${Object.keys(seenListings).length}件)</button>
      </div>
      <div class="d2d-fb-row">
        <button id="d2d-prev-page" type="button" class="d2d-nav-btn">◀ 前のページ</button>
        <button id="d2d-next-page" type="button" class="d2d-nav-btn">次のページ ▶</button>
      </div>
    `;
    document.body.appendChild(bar);
    bar.querySelector('#d2d-open-stock').addEventListener('click', openStockModal);

    const prevLink = findPaginationLink('前へ');
    const nextLink = findPaginationLink('次へ');
    const prevBtn = bar.querySelector('#d2d-prev-page');
    const nextBtn = bar.querySelector('#d2d-next-page');
    if (!prevLink) prevBtn.disabled = true;
    if (!nextLink) nextBtn.disabled = true;
    prevBtn.addEventListener('click', () => {
      if (prevLink) prevLink.click();
    });
    nextBtn.addEventListener('click', () => {
      if (nextLink) nextLink.click();
    });

    // ← / → キーでサッとページ送り（入力欄フォーカス時やモーダル表示中は無効）
    document.addEventListener('keydown', (e) => {
      const tag = document.activeElement?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (document.getElementById('d2d-stock-modal')) return;
      if (e.key === 'ArrowRight' && nextLink) nextLink.click();
      if (e.key === 'ArrowLeft' && prevLink) prevLink.click();
    });

    bar.querySelector('#d2d-home-exit').addEventListener('change', (e) => {
      settings.homeExitMin = Number(e.target.value);
      saveSettings();
      rerenderAll();
    });
    bar.querySelector('#d2d-office-exit').addEventListener('change', (e) => {
      settings.officeLobbyMin = Number(e.target.value);
      saveSettings();
      rerenderAll();
    });
    bar.querySelector('#d2d-station-mode').addEventListener('change', (e) => {
      settings.stationMode = e.target.value;
      saveSettings();
      rerenderAll();
    });
    bar.querySelector('#d2d-max-filter').addEventListener('change', (e) => {
      settings.maxMinFilter = Number(e.target.value);
      saveSettings();
      rerenderAll();
    });
    bar.querySelector('#d2d-sort-mode').addEventListener('change', (e) => {
      settings.sortMode = e.target.value;
      saveSettings();
      applySortAndCount();
    });
    bar.querySelector('#d2d-filter-action').addEventListener('change', (e) => {
      settings.filterAction = e.target.value;
      saveSettings();
      rerenderAll();
    });
    applySortAndCount();
  }

  async function init() {
    await loadState();
    rebuildStationTable();
    await scanListPage();
    await scanDetailPage();
    if (renderedCards.length > 0) {
      mountFloatingBar();
      enrichElevationsGradually();
    } else if (document.querySelector('.cassetteitem')) {
      console.info('[Door-to-Door] 一覧カードはありましたが、対象駅が見つかりませんでした。');
    }
  }

  init();
})();
