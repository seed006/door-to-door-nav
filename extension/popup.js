const DEFAULTS = {
  destStation: '東京',
  workplaceLabel: '勤務先',
  homeExitMin: 2,
  officeLobbyMin: 4,
  stationMode: 'standard',
  signalWaitSec: 40,
  maxMinFilter: 0,
  filterAction: 'hide',
  sortMode: 'none',
};

// datalist に 535 駅候補を展開
const datalist = document.getElementById('station-list');
if (window.D2D_GRAPH && datalist) {
  const frag = document.createDocumentFragment();
  for (const name of window.D2D_GRAPH.names) {
    const opt = document.createElement('option');
    opt.value = name;
    frag.appendChild(opt);
  }
  datalist.appendChild(frag);
}

chrome.storage.local.get(['d2dSettings'], (res) => {
  const s = { ...DEFAULTS, ...(res.d2dSettings || {}) };
  document.getElementById('destStation').value = s.destStation;
  document.getElementById('workplaceLabel').value = s.workplaceLabel;
  document.getElementById('homeExitMin').value = s.homeExitMin;
  document.getElementById('officeLobbyMin').value = s.officeLobbyMin;
  document.getElementById('stationMode').value = s.stationMode;
});

document.getElementById('save').addEventListener('click', () => {
  const rawDest = (document.getElementById('destStation').value || '東京').trim();
  const validDest =
    window.D2D_GRAPH && window.D2D_GRAPH.names.includes(rawDest) ? rawDest : null;
  if (!validDest) {
    document.getElementById('msg').style.color = '#dc2626';
    document.getElementById('msg').textContent = '候補にある駅名を入力してください';
    return;
  }

  const patch = {
    destStation: validDest,
    workplaceLabel: (document.getElementById('workplaceLabel').value || '勤務先').trim(),
    homeExitMin: Number(document.getElementById('homeExitMin').value),
    officeLobbyMin: Number(document.getElementById('officeLobbyMin').value),
    stationMode: document.getElementById('stationMode').value,
  };
  chrome.storage.local.get(['d2dSettings'], (res) => {
    chrome.storage.local.set(
      { d2dSettings: { ...DEFAULTS, ...(res.d2dSettings || {}), ...patch } },
      () => {
        document.getElementById('msg').style.color = '#059669';
        document.getElementById('msg').textContent = `保存しました（${validDest}駅）→ SUUMOをリロード`;
      }
    );
  });
});

document.getElementById('clear').addEventListener('click', () => {
  chrome.storage.local.remove(['d2dGeoCache', 'd2dSignalCache'], () => {
    document.getElementById('msg').style.color = '#059669';
    document.getElementById('msg').textContent = 'キャッシュをクリアしました';
  });
});
