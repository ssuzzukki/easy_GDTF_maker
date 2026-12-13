# easy_GDTF_maker アーキテクチャ解説

このドキュメントは、`easy_GDTF_maker` の内部構造とデータフローを解説した開発者・メンテナンス向けガイドです。
将来 TypeScript / React などで本格的に作り直す際も、**`js/gdtf/` 配下の純粋な GDTF 生成ロジックをそのまま移植できる構成** になっています。

---

## 1. ディレクトリ構成と「1ファイル＝1役割」

```text
easy_GDTF_maker/
├── index.html                    # アプリ本体 HTML（importmap と 2ペイン骨格）
├── css/style.css                 # 素の CSS（フラット＆角丸最小限）
├── data/gdtf-attributes.json     # 279個の GDTF 標準属性辞書
├── vendor/                       # 外部ライブラリ同梱（オフライン・GitHub Pages対応）
│   ├── three/                    # Three.js r170 + OrbitControls / GLTFLoader / GLTFExporter
│   └── jszip/jszip.min.js        # JSZip 3.10.1
└── js/
    ├── main.js                   # 全体制御（状態保持・UI描画・3D更新・下書き保存）
    ├── state/
    │   ├── presets.js            # 機材テンプレート初期値・DMX機能パレット・ピクセルプリセット
    │   └── projectState.js       # プロジェクト生成・サンプル読込・JSON保存/読込・localStorage
    ├── gdtf/                     # ★ GDTF 仕様に閉じた純粋ロジック群（UI非依存）
    │   ├── sanitize.js           # Annex C Name制約サニタイズ / UUID / Matrix / DMXValue
    │   ├── color.js              # #RRGGBB <-> CIE 1931 xyY 変換 / 標準 Emitter 定義
    │   ├── attributeResolver.js  # 属性辞書検索・(n)展開・<AttributeDefinitions> 自動構築
    │   ├── goboGenerator.js      # 画像なしゴボの番号入り透過PNG(256x256)自動生成
    │   ├── modelBuilder.js       # 3Dテンプレート生成・全体XYZ同倍率スケール・GLB補正＆出力
    │   ├── xmlBuilder.js         # プロジェクトデータ -> GDTF 1.2 description.xml 生成
    │   ├── validator.js          # 日本語エラー/警告チェック（重複・範囲・512ch・頂点数）
    │   └── exporter.js           # JSZip で .gdtf パッケージ組み立て＆ダウンロード
    ├── viewer/
    │   └── preview3d.js          # Three.js 3Dビューア（吊り下げ表示・ビーム・Pan/Tilt・撮影）
    └── ui/
        ├── step1Basic.js         # Step 1 UI（テンプレート選択・基本情報・全体mm寸法）
        ├── step2Models.js        # Step 2 UI（3Dテンプレート vs .glb読込・原点補正・Beam設定）
        ├── step3DmxWheels.js     # Step 3 UI（Color/Goboホイール・DMXチャンネル・ピクセル設定）
        └── step4Export.js        # Step 4 UI（検証表示・サムネイル撮影・.gdtf 書き出し）
```

---

## 2. データの流れ

1. **入力データ (`project`)**:
   - `js/state/projectState.js` が管理する 1つのプレーンな JavaScript オブジェクト（そのまま `.json` として保存・復元可能）。
   - 画面上の寸法はすべて **`mm`**、DMX 値入力は解像度に応じて **`0〜255`（8bit） / `0〜65535`（16bit）** で保持します（旧 `v1` データ読み込み時は自動マイグレーション）。
2. **プレビュー (`preview3d.js` / `main.js`)**:
   - Step 1〜3 の変更時に `computeFixtureLayout(project)` で各パーツのサイズ `[m]` と接続座標を算出し、Three.js でリアルタイム描画します。
   - 右下インスペクタは `buildGdtfDescriptionXml(project)` を呼び出し、いつでも生成される XML を確認できます。
3. **書き出し (`exporter.js`)**:
   - `xmlBuilder.js` が `description.xml` を生成（同時に `<AttributeDefinitions>` や `<Emitters>` を自動構築）。
   - `modelBuilder.js` が各パーツ（またはカスタム `.glb`）を `GLTFExporter` で `.glb` バイナリ化し、`models/gltf/` へ格納。
   - `goboGenerator.js` がアップロード済みゴボ画像（または未指定時の番号入り `256×256` 透過 PNG）を `wheels/` へ格納。
   - `JSZip` で ZIP 圧縮し、`Manufacturer@Name.gdtf` としてダウンロードします。

---

## 3. 3D 座標系の変換ルール（重要）

Three.js / glTF 2.0 と GDTF 1.2 では上下軸が異なりますが、本アプリでは以下のルールで統一しています。

* **Three.js / glTF 2.0**: 右手系 **Y-up**（`+Y` が上、`+Z` が手前、吊り下げ灯体は `-Y` 方向に伸びる）
* **GDTF XML (`description.xml`)**: 右手系 **Z-up**（`+Z` が上、`-Y` が手前、吊り下げ灯体は `-Z` 方向に伸びる）
  * Three.js 座標 `(x, y, z)` → GDTF XML 座標 `(x, -z, y)` に対応します。
  * `<Model Length="X" Width="Y_gdtf" Height="Z_gdtf" />` として出力します。
  * Three.js の `GLTFExporter` で出力される `.glb` は標準 glTF (Y-up) のため、Blender（`+Y Up` 有効）から書き出した `.glb` や他の GDTF 対応ビューアと軸が一致します。

---

## 4. 将来の他言語／フレームワークでの再実装ポイント

TypeScript + React / Vue / Rust(Tauri) 等で作り直す場合は、以下の順で移植するとスムーズです。

1. `js/state/projectState.js` の `project` オブジェクト構造をそのまま TypeScript の `interface FixtureProject` に定義する。
2. `js/gdtf/` 配下（`sanitize.js`, `color.js`, `attributeResolver.js`, `xmlBuilder.js`, `validator.js`）は DOM に依存していないため、ほぼそのまま純粋関数モジュールとして移植する。
3. UI 層（`js/ui/`）のみ新しいフレームワークのコンポーネントに置き換える。
