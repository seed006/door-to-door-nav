# Chrome Web Store 申請メモ（審査用）

## 権限・host_permissions の利用理由

- `storage`: ユーザー設定（目的地駅・自宅退出時間・館内移動時間等）、標高/信号キャッシュ、閲覧済み物件のストック比較リストをブラウザ内（`chrome.storage.local`）に保存するため。外部サーバーへの送信は一切ありません。
- `https://suumo.jp/*`: 賃貸一覧・詳細ページ内にドアトゥドア所要時間バッジと操作バーを表示するため。
- `https://msearch.gsi.go.jp/*`: 物件の住所文字列から緯度・経度を取得するため（国土地理院 住所検索API）。
- `https://cyberjapandata2.gsi.go.jp/*`: 物件・駅周辺の標高を取得し、坂道負荷を計算するため（国土地理院 標高API）。
- `https://overpass-api.de/*`: 物件〜駅周辺の信号機・踏切ノード数を取得するため（OpenStreetMap Overpass API）。

## URL
- 紹介LP: `https://seed006.github.io/door-to-door-nav/`
- プライバシーポリシー: `https://seed006.github.io/door-to-door-nav/privacy.html`
- サポート/Issues: `https://github.com/seed006/door-to-door-nav/issues`

## 単一目的（Single Purpose）
不動産賃貸サイトの物件一覧・詳細ページ上に、ユーザーが指定した目的地駅までの実質ドアトゥドア所要時間と内訳を表示・比較できるようにすること。
