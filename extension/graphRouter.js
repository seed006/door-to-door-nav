// ブラウザ側で任意の目的地駅（東京23区＋近郊 全535駅）への最短経路 & 直通0回代替を
// ダイクストラ法で高速計算し、window.D2D_WORKPLACE / window.D2D_STATIONS を構築するモジュール。
window.D2D_BUILD_ROUTES = function buildRoutes(destStationName, label) {
  const g = window.D2D_GRAPH;
  if (!g) return null;

  const targetName =
    destStationName && g.names.includes(destStationName) ? destStationName : '東京';
  const targetIdx = g.names.indexOf(targetName);
  const [tLat, tLng] = g.coords[targetIdx] || [35.681236, 139.767125];
  const destKey = 'dest-0';
  const destArrWalk = 7.0; // platformToExit 2.5 + exitToLobby 4.5

  // 目的地に該当する全ノードを始点に（浜松町指定時はモノレール浜松町も含める）
  const startNodes = [];
  for (let nid = 0; nid < g.nodes.length; nid++) {
    const sname = g.names[g.nodes[nid][0]];
    if (sname === targetName || (targetName === '浜松町' && sname === 'モノレール浜松町')) {
      startNodes.push(nid);
    }
  }

  function runDijkstra(allowTransfer) {
    const n = g.nodes.length;
    const eff = new Float64Array(n).fill(Infinity);
    const ride = new Float64Array(n);
    const xferSum = new Float64Array(n);
    const xfers = new Int16Array(n);
    const usedLine = new Int16Array(n).fill(-1);
    const visited = new Uint8Array(n);

    for (const s of startNodes) {
      eff[s] = destArrWalk;
      usedLine[s] = g.nodes[s][1];
    }

    // 781ノード規模なので単純優先度選択でも 1ms 未満で十分高速・ゼロ依存
    for (let iter = 0; iter < n; iter++) {
      let u = -1;
      let bestVal = Infinity;
      for (let i = 0; i < n; i++) {
        if (!visited[i] && eff[i] < bestVal) {
          bestVal = eff[i];
          u = i;
        }
      }
      if (u === -1) break;
      visited[u] = 1;

      const edges = g.adj[u];
      for (let k = 0; k < edges.length; k++) {
        const [v, cost, isXfer] = edges[k];
        if (!allowTransfer && isXfer) continue;
        const cand = eff[u] + cost;
        if (cand < eff[v] - 1e-9) {
          eff[v] = cand;
          ride[v] = ride[u] + (isXfer ? 0 : cost);
          xferSum[v] = xferSum[u] + (isXfer ? cost : 0);
          xfers[v] = xfers[u] + (isXfer ? 1 : 0);
          usedLine[v] = g.nodes[v][1];
        }
      }
    }
    return { eff, ride, xferSum, xfers, usedLine };
  }

  const best = runDijkstra(true);
  const direct = runDijkstra(false);

  // 駅名ごとに最良ノードを集約
  const stationsByName = new Map();
  for (let nid = 0; nid < g.nodes.length; nid++) {
    const nameIdx = g.nodes[nid][0];
    const sname = g.names[nameIdx];
    if (!stationsByName.has(sname)) stationsByName.set(sname, []);
    stationsByName.get(sname).push(nid);
  }

  const outStations = [];
  for (const [sname, nids] of stationsByName.entries()) {
    let bestNid = -1;
    let bestEff = Infinity;
    for (const nid of nids) {
      if (best.eff[nid] < bestEff) {
        bestEff = best.eff[nid];
        bestNid = nid;
      }
    }
    if (bestNid === -1) continue;

    const [nameIdx, , e2p] = g.nodes[bestNid];
    const [lat, lng] = g.coords[nameIdx];
    const rideOnly = Math.max(0, Math.round(best.ride[bestNid]));
    const xferMin = Math.round(best.xferSum[bestNid] * 10) / 10;
    const xferCount = best.xfers[bestNid];
    const lineName = g.lines[best.usedLine[bestNid]] || '';
    const isDirectWalk =
      (sname === targetName || (targetName === '浜松町' && sname === 'モノレール浜松町')) &&
      rideOnly === 0;

    const routeLabel = isDirectWalk
      ? `徒歩直行（${targetName}周辺）`
      : `${lineName}等 → ${targetName}（乗換${xferCount}回）`;

    let directAlt = null;
    if (xferCount > 0) {
      let dBest = -1;
      let dEff = Infinity;
      for (const nid of nids) {
        if (direct.eff[nid] < dEff) {
          dEff = direct.eff[nid];
          dBest = nid;
        }
      }
      if (dBest !== -1 && dEff < Infinity) {
        directAlt = {
          arr: destKey,
          ride: Math.max(0, Math.round(direct.ride[dBest])),
          extraMin: Math.round(Math.max(0, dEff - bestEff) * 10) / 10,
          route: `${g.lines[direct.usedLine[dBest]] || ''} → ${targetName}（直通0回）`,
        };
      }
    }

    const entry = {
      id: `st-${sname}`,
      name: sname,
      lat,
      lng,
      e2p,
      arr: destKey,
      ride: rideOnly,
      wait: isDirectWalk ? 0 : 2.5,
      xfer: xferCount,
      xferMin,
      route: routeLabel,
    };
    if (directAlt) entry.directAlt = directAlt;
    outStations.push(entry);
  }

  window.D2D_WORKPLACE = {
    id: 'custom-dest',
    name: label || `${targetName}周辺`,
    building: `${targetName}駅エリア`,
    lat: tLat,
    lng: tLng,
    accessStations: {
      [destKey]: {
        name: targetName,
        exit: '主要出口',
        platformToExitMin: 2.5,
        exitToLobbyMin: 4.5,
      },
    },
  };
  window.D2D_STATIONS = outStations;
  return { workplace: window.D2D_WORKPLACE, stations: outStations };
};
