# easy_GDTF_maker

DIN SPEC 15800（GDTF 1.2）準拠の `.gdtf` ファイルをブラウザ上で生成する静的 Web アプリケーションです。

* **Web アプリ**: https://ssuzzukki.github.io/easy_GDTF_maker/

---

## 機能

### 1. 機材テンプレート
* 固定ライト（パー / スポット等）: `Body → Beam`
* ムービングヘッド: `Base → Yoke (Axis) → Head (Axis) → Beam`
* LEDテープライト（単一ゾーン）: `Body → Beam`
* LEDテープライト（ピクセル制御）: `Body` ＋ `Pixel` / `GeometryReference` による DMX オフセット自動展開
* LEDウォッシャーバー（多眼 / チルト対応）: `Body` または `Base → Head (Axis)` の多眼バー（全体一括 `Wash` / ピクセル個別 `GeometryReference` 切替対応）
* 自由構成（カスタム）: パーツ（`Geometry`）・回転軸（`Axis`）・光源（`Beam`）・映像面（`Display`）を自由に追加・配置して組める構成（`BeamType="Rectangle"` や発光なし構成にも対応）

### 2. 3D モデル・プレビュー（Three.js）
* **テンプレート形状**: 全体寸法（幅 X・奥行 Y・高さ Z `[mm]`）の指定により全パーツおよび接続位置を同倍率でスケーリングし、`.glb` として書き出し（薄型パネル形状・`Rectangle` 四角錐ビームのプレビューにも対応）
* **カスタム `.glb` インポート**: 原点スナップ（上面 / 中央 / 底面）、XYZ オフセット `[mm]`、90°回転補正、目標サイズへの正規化に対応
* **ビュー操作**: 中ドラッグで回転、`Shift` + 中ドラッグで平行移動、ホイールで拡大縮小（視点プリセット：正面 / 側面 / 上面 / 戻す）
* **動作確認・出力**: テスト発光色、Pan / Tilt 試運転（チルト付きウォッシャーバー時は Tilt のみ表示）、3D ビューからの `thumbnail.png` キャプチャ

### 3. ホイール（Color / Gobo）
* **Color Wheel**: `#RRGGBB` 指定から CIE 1931 xyY へ自動変換（`Open` スロット対応）
* **Gobo Wheel**: 任意画像の PNG（`256×256`〜`1024×1024`）変換格納。画像未設定スロットには連番付きの透過 PNG（`256×256`）を自動生成して `./wheels/` に同梱

### 4. DMX チャンネル設定・出力
* 複数 DMX モードの作成・切替
* 機能パレットおよび 279種の GDTF 標準属性辞書検索によるチャンネル追加
* 8bit / 16bit（Coarse + Fine、8bit: `0〜255` / 16bit: `0〜65535`）、1チャンネル内の DMX レンジ分割、ホイール連動（`Open` 除外・GOBO 番号画像のシェイク/回転での共通参照、`CW / Stop / CCW` 物理値生成、`ModeMaster` 連動条件）
* RGB 等追加時の `<Emitters>` 自動生成・紐づけ、`<AttributeDefinitions>` 自動構築
* 未使用 / 予備チャンネル（`NoFeature`）の確保および空きチャンネル一括埋め
* チャンネル重複・レンジ逆転・512ch 超過・`Name` 制約のバリデーション
* プロジェクトデータの `.json` エクスポート / インポート、`localStorage` 自動下書き保存

### 5. GDTF インポート確認ビューア（読み取り専用）
* 既存の `.gdtf` ファイルをヘッダーの **`GDTF確認(.gdtf)`** から読み取り専用モーダルで開いて検査可能（編集中のプロジェクトは上書きされません）
* 概要・自動仕様チェック（アセット欠損 / GLB 拡張 / DMX 重複 / Annex C）・`DMXMode`（`ChannelFunction` / `ChannelSet` / `ModeMaster` / `GeometryReference` 展開後アドレス表）・`Wheels`（CIE xyY 色見本 / ゴボ PNG 実画像）・`Models` / `Geometries` 階層 ＋ インタラクティブ 3D プレビュー・ZIP ファイル一覧・`description.xml` 原文検索に対応

---

## 基本的な使い方

1. **Step 1（機材・基本情報）**: テンプレートを選択し、メーカー名・機種名・外形寸法 `[mm]`・重量・消費電力を入力します。
2. **Step 2（3Dモデル・光）**: 3D 形状（基本テンプレートまたは `.glb` インポート）と `Beam` パラメータ（`LampType`, `BeamType`, `BeamAngle` 等）を設定します。
3. **Step 3（ホイール・DMX）**: 必要に応じて Color / Gobo ホイールを作成し、DMX モードごとにチャンネル（8bit/16bit、レンジ分割、ホイール連動、`NoFeature` 等）を割り当てます。
4. **Step 4（確認・書き出し）**: バリデーション結果を確認し、必要に応じてサムネイルを撮影して `.gdtf` をダウンロードします。

詳細な操作手順は [使い方ガイド（docs/USAGE.md）](./docs/USAGE.md)、実機マニュアル想定の作成例は [実践チュートリアル（docs/TUTORIALS.md）](./docs/TUTORIALS.md) を参照してください。

---

## ローカル実行

ES Modules を使用しているため、`file://` プロトコルでは動作しません。簡易 HTTP サーバー経由で起動してください。

```bash
git clone https://github.com/ssuzzukki/easy_GDTF_maker.git
cd easy_GDTF_maker
python -m http.server 8000
```

起動後、`http://localhost:8000` をブラウザで開きます。

### テスト実行

```bash
node --test tests/gdtf.test.mjs
```

---

## 構成・仕様ドキュメント

| ファイル | 内容 |
|---|---|
| [docs/USAGE.md](./docs/USAGE.md) | 画面構成、3D 操作、Step 1〜4 の詳細説明、トラブルシューティング |
| [docs/TUTORIALS.md](./docs/TUTORIALS.md) | 固定 LED パー / ムービングスポット / ピクセル LED テープの作成例 |
| [REQUIREMENTS.md](./REQUIREMENTS.md) | 要件定義書 |
| [ARCHITECTURE.md](./ARCHITECTURE.md) | モジュール構成、データフロー、3D 座標系ルール |

### 技術スタック
* HTML / CSS / JavaScript（ES Modules、ビルド工程なし）
* `vendor/three/`: Three.js r170（`OrbitControls`, `GLTFLoader`, `GLTFExporter`）
* `vendor/jszip/`: JSZip 3.10.1
