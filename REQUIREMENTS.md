# easy_GDTF_maker 要件定義書（v1.1 完全確定版）

## 1. プロジェクト概要

`easy_GDTF_maker` は、**3Dモデル（`.glb`）のテンプレート選択／インポートと直感的なフォーム入力だけで、DIN SPEC 15800（GDTF 1.2）準拠の `.gdtf` ファイルを生成できる Web アプリケーション** である。

まずは**動くものを素早く作る**ことを優先し、ビルド不要の**素の HTML + 素の CSS + JavaScript（ES Modules）** で構築する。GitHub Pages にそのまま公開でき、将来の別言語・別フレームワークでの作り直しも見据えて、GDTF 生成ロジックと UI を綺麗に分離して設計する。

---

## 2. 背景と目的

公式の GDTF Fixture Builder は高機能である一方、初心者や一般的な照明ユーザーにとって以下のハードルがある。

- UI が英語中心で、専門用語（`ColorCIE (xyY)`, `ChannelFunction`, `0/1` 表記, `Geometry` 階層など）の理解が求められる
- 3D モデルと光軸（`Beam`）・回転軸（`Yoke` / `Head`）の関係を視覚的に確認しながら組みづらい
- ホイール設定や複数モードを直感的かつ素早く入力しづらい

本ツールでは、**「マニュアルの DMX チャンネル表と大まかな寸法があれば、GDTF の内部仕様を意識せず誰でも作れる UI/UX」** を最優先に設計する。

---

## 3. ターゲットユーザーと利用前提

- **想定ユーザー**:
  - 照明機器のマニュアル（DMX チャート）を見てチャンネルの役割を理解できる人
  - ただし GDTF の XML 構造や光学定義（CIE xyY 等）の専門知識は持たない（または簡略化したい）人
- **出力先の前提**:
  - 特定の照明卓・ビジュアライザに依存せず、**GDTF 1.2 仕様に準拠した汎用的な `.gdtf` ファイル**を出力する

---

## 4. UI/UX・設計方針

1. **専門用語を裏側に隠す**
   - `ColorCIE`, `0/1`, `ChannelFunction`, `AttributeDefinitions`, `Emitter` リンクなどの仕様上の記述は裏側で自動生成する
2. **日本語 UI ＋ 照明名詞の英語併用**
   - 操作説明・ガイド・ボタン類は**日本語のみ**で統一する
   - 照明パラメータや機能名（`Dimmer`, `Color`, `Red`, `Green`, `Blue`, `Pan`, `Tilt`, `Strobe`, `Gobo`, `Zoom`, `Focus` など）は照明卓・マニュアルと一致させやすいため適宜英語表記を使う
3. **2ペイン構成（左：ステップ入力 ／ 右：リアルタイム 3D プレビュー）**
   - 入力内容（`mm` サイズ、ビーム位置・角度、光の色・向き、Pan/Tilt テスト動作など）を即座に 3D 上で確認できる
   - 任意で展開できる「生成される `description.xml` プレビュー」を用意し、入力と GDTF 出力の対応関係を把握しやすくする
4. **理解しやすさと将来移植しやすい構造**
   - 複雑なビルド環境や外部フレームワークは使わず、**素の HTML + 素の CSS + ES Modules JS** で組む
   - **「1ファイル＝1役割」**（状態データ / XML生成 / 色変換 / 3Dモデル生成 / ホイール画像生成 / ZIP出力 / 画面UI）に分離する
   - 主要処理には日本語コメントを記載し、ファイル構成とデータフローを解説した `ARCHITECTURE.md` をリポジトリに同梱する

---

## 5. 機能要件

### 5.1 機材タイプテンプレート（Step 1）

新規作成時に、代表的な照明タイプをカード形式で選択できる。選んだタイプに応じて `Geometries` 構造と定番の初期設定を自動構築する。
*(※ Phase 1 では以下の 3系統・4パターンに絞り、自由構成（カスタム）は Phase 2 送りとする)*

| テンプレート | 想定機材の例 | 基本 `Geometry` 構造 | デフォルト `BeamType` |
|---|---|---|---|
| **固定ライト（パー / スポット等）** | 一般的な LED パーライト | `Body` → `Beam` | `Wash` / `Spot` |
| **ムービングヘッド** | 一般的なスポット型ムービングヘッド | `Base` → `Yoke(Axis)` → `Head(Axis)` → `Beam` | `Spot` / `Wash` |
| **LEDテープライト（単一ゾーン）** | 単色 / 1ゾーン RGB テープ | `Body` → `Beam` | `Glow` / `Wash` |
| **LEDテープライト（ピクセル制御）** | アドレサブル LED テープ | `Body` + `Pixel` + `GeometryReference`（自動展開） | `Glow` |

### 5.2 基本メタデータ入力 & `Name` 制約対策（Step 1）

- 入力項目: メーカー名（`Manufacturer`）、機種名（`Name`）、詳細名（`LongName` / 任意）、短縮名（`ShortName` / 自動提案）、説明（任意）、重量（kg）、消費電力（W）
- `FixtureTypeID`（GUID）は自動生成する
- サイズ入力単位はすべて **`mm`（ミリメートル）** で統一し、内部で GDTF 仕様の **`m`（メートル）** へ自動変換する
- **XML `Name` 型文字制限への対応**:
  - GDTF 仕様（Annex C）上、`Name` 型属性（`FixtureType/@Name`, `Model/@Name`, `Geometry/@Name`, `DMXMode/@Name`, `Wheel/@Name`, `Slot/@Name` 等）は **ASCII 英数字と一部記号のみ許可され、日本語およびピリオド `.` は禁止** されている
  - `LongName` / `Manufacturer` / `Description`（`String` 型）は自由入力を許可しつつ、`Name` 型となる欄では入力バリデーションおよび安全な英数字への自動サニタイズを行う

### 5.3 3D モデル（`.glb`）テンプレート・インポート & 座標系（Step 2）

- **全機種共通の「テンプレート vs 自作インポート」選択**:
  - ムービングヘッドに限らず**すべての機材タイプ**で、3D 形状の用意方法を「**基本テンプレートを使う**」か「**自作 `.glb` をインポートする**」か選択できる
  - ムービングヘッド時は `Base` / `Yoke` / `Head` のパーツ単位でそれぞれテンプレートまたはカスタム `.glb` を割り当て可能とする
- **基本 3D モデルテンプレート & 全体 X/Y/Z 同倍率スケーリング**:
  - アプリ側に基本 3D モデルテンプレート（パーライト風、箱型、円柱、ムービングヘッド用 `Base`/`Yoke`/`Head`、LEDテープ用バー形状など）を用意する
  - テンプレート選択時は、**機材全体の X（幅）・Y（奥行）・Z（高さ）[mm]** を入力するだけで、**全パーツおよび親子間の接続位置（`Position` 行列）に同じ倍率を一括適用**し、実機の全体寸法に合わせる
  - 基準原点は「吊り下げ時の取付面中心 `(0, 0, 0)`」とし、`-Z` 方向へ配置する。`Yoke`（Z軸 Pan）・`Head`（X軸 Tilt）・`Beam`（`-Z` 照射）の回転軸と接続オフセットは倍率に応じて自動追従するため、パーツ間の隙間やズレが発生しない
- **カスタム `.glb` インポート & 原点補正**:
  - ユーザーが手持ちの `.glb`（glTF 2.0 バイナリ）をドラッグ＆ドロップで読み込んで割り当てられる
  - 読み込み時にバウンディングボックス（幅・奥行・高さ [mm]）と頂点数を自動取得する
  - インポートモデルの原点や向きが GDTF 基準とズレている場合に備え、**原点スナップ（底面中心 / 上面中心 / 中央）**、**位置オフセット（X/Y/Z mm）**、**90°回転補正**、**X/Y/Z リサイズ** をプレビューを見ながら調整できる
  - 書き出し時は目標サイズ（mm → m）を `.glb` メッシュへ正規化して焼き込み、`<Model Length/Width/Height>` と同じ寸法を出力する
- **座標系・glTF 2.0 準拠ルール**:
  - アプリ内部の論理座標と XML 出力は **GDTF 座標系（右手系 Z-up、吊り下げ・`-Z` 照射、Pan=Z軸・Tilt=X軸）** で統一し、Three.js 表示側（Y-up）で座標軸変換を吸収する
  - 書き出す `.glb` は **glTF 2.0 バイナリ（拡張なし・アニメーションなし・頂点属性 `GL_FLOAT`）** に準拠させる
  - 1機種合計の頂点数が仕様の推奨上限（1,200 頂点）を超える場合は警告メッセージを表示する（書き出し自体は許可）
- **発光部（`Beam`）調整 & 動作確認プレビュー**:
  - 3D ビュー上で半透明のビーム（円錐 / 発光面）を表示しながら、座標・向き・ビーム角（`BeamAngle` / `FieldAngle`）・`BeamType`（`Wash` / `Spot` / `Glow` 等）を調整できる
  - ムービングヘッド時は Pan / Tilt テストスライダーで 3D 上の回転軸と可動範囲を確認できる

### 5.4 DMX モード・チャンネル設定（Step 3）

- **複数モード対応**: `3ch` / `A7ch` / `B7ch` のように 1 ファイルに複数の DMX モードを追加・切り替え可能
- **機能パレットからの追加**:
  - `Dimmer`, `Red`, `Green`, `Blue`, `White`, `Amber`, `UV`, `Pan`, `Tilt`, `Strobe`, `Zoom`, `Focus`, `Color Wheel`, `Gobo Wheel`, `ColorMacro`, `Effect`, `Speed`, `Control` などの定番機能をワンクリックで追加
  - 親ディレクトリの仕様書から抽出した軽量 GDTF 標準属性辞書（JSON）による検索追加にも対応
- **自動補完**:
  - `Red` / `Green` / `Blue` 等を追加した場合、`PhysicalDescriptions` の `<Emitters>`（標準 sRGB 相当の CIE xyY 座標）を自動生成して `ChannelFunction` に紐づける
  - `Default` / `Highlight` 値を分かりやすく設定可能
- **範囲分割・詳細設定**:
  - 1チャンネル内で DMX 値（0〜255）によって機能が切り替わる場合、隙間や重複が出ないようガイド付きでレンジ分割できる
  - 8bit / 16bit（Coarse + Fine、`Offset="1,2"` および `/1`, `/2` 値表記）に対応
- **LED テープ（ピクセル制御）の自動展開**:
  - Step 1〜2 で入力したテープ全長 X（`mm`）に沿って、X 軸方向に等間隔の 1列で `Pixel1` 〜 `PixelN` を自動配置する
  - `<Beam Name="Pixel">` と `<Geometry Name="Body">` を作成し、`Body` 配下に `<GeometryReference>` をピクセル数ぶん生成する
  - DMX 設定では「**共通チャンネル（任意・0ch可：`Body` に紐づけ）**」＋「**1ピクセル分のチャンネル（`RGB` / `RGBW` / `Dimmer` 等：`Pixel` に紐づけ）**」を指定するだけで、`Break` の `DMXOffset` を連番で自動展開する（例：共通 2ch＋RGB なら `3, 6, 9, ...`）
  - 総チャンネル数が 1ユニバース（512ch）を超える場合は警告表示を行う

### 5.5 ホイール設定（カラー / ゴボ）※ Phase 1 必須

- **`Open` スロット対応**:
  - カラーホイール・ゴボホイールともに、先頭（またはボタン追加）で **`Open`（素通し・白）スロット** を設定できる
  - 自動連番は `Open` を除いた通常スロットに対して振る
- **カラーホイール（Color Wheel）**:
  - スロットごとに**カラーコード（`#RRGGBB` / カラーピッカー）**とスロット名を指定できる
  - 内部で GDTF 仕様の CIE xyY 座標へ自動変換して `<Wheels>` に書き出す（`Open` は `0.3127, 0.3290, 100.0`）
- **ゴボホイール（Gobo Wheel）**:
  - スロットごとに画像ファイル（`.png` 等）を**任意でアップロード**でき、Canvas 等で GDTF 推奨の **透過 PNG（`256×256`、最大 `1024×1024`）** に整形して `./wheels/` に格納する
  - **画像を追加しないスロットは自動で連番（`Gobo 1`, `Gobo 2` ...）を振り、Canvas で番号入りの透過 PNG 画像（`256×256`、背景透明・黒円・白抜き番号）を自動生成して `./wheels/` に同梱**する（ビジュアライザ上で番号が投影されるようにするため）
- **DMX チャンネルとの連動**:
  - DMX タブで `Color Wheel` / `Gobo Wheel` 系を追加した際、作成したホイールを選ぶプルダウンを表示する
  - 各スロットの DMX 範囲を割り当てる表と「均等自動分割ボタン」を用意し、`ChannelFunction` の `Wheel` 参照と `ChannelSet` の `WheelSlotIndex`（1始まり）および隙間埋めを自動生成する
  - 同一チャンネル内の連続回転（`WheelSpin` 等）とのレンジ分割にも対応する

### 5.6 GDTF 1.2 XML 出力要件・検証・サムネイル・書き出し（Step 4）

- **GDTF 1.2 XML 準拠出力**:
  - **`<AttributeDefinitions>` の自動生成**: 使用された全属性を自動集計し、属性辞書 JSON から `<ActivationGroups>`, `<FeatureGroups>`, `<Attributes>` を重複なく自動生成する
  - **`<DMXChannel>` / `<ChannelFunction>` 構造**: GDTF 1.2 仕様に従い、`Default` は `<ChannelFunction>` に、`InitialFunction` と `Highlight` は `<DMXChannel>` に出力する
  - **`<FixtureType>` 子要素の順序固定**: `<AttributeDefinitions>` → `<Wheels>` → `<PhysicalDescriptions>` → `<Models>` → `<Geometries>` → `<DMXModes>` → `<Revisions>` の順で出力する
- **バリデーション**:
  - DMX チャンネル番号の重複・未設定・0〜255 レンジの隙間・512ch 超過・`Name` 禁止文字を日本語メッセージで警告表示する
- **サムネイル生成**:
  - 3D プレビュー画面の現在のアングルから `thumbnail.png` を自動キャプチャして同梱できる（任意で画像アップロードも可）
- **`.gdtf` エクスポート**:
  - ブラウザ内で ZIP 圧縮を行い、`Manufacturer@FixtureName.gdtf` としてダウンロードする
  - ZIP 内部構成:
    - `description.xml`（UTF-8, `<GDTF DataVersion="1.2">`）
    - `models/gltf/*.glb`
    - `wheels/*.png`（ゴボ画像設定時・自動生成番号PNG含む）
    - `thumbnail.png`（任意）

### 5.7 プロジェクト保存・読込

- 作業途中の状態を `.json` としてローカル保存・再読み込みできる機能（ブラウザの `localStorage` 自動下書き保存も検討）

---

## 6. 非機能要件・技術構成

- **動作環境**: モダンブラウザ（Chrome / Edge / Firefox / Safari 最新版）
- **ホスティング**: **GitHub Pages**（ビルド不要・静的ファイルのまま公開）
- **ローカル開発・動作確認の前提**:
  - ES Modules（`<script type="module">`）を使用するため、HTML の直接ダブルクリック（`file://`）では CORS 制約により動作しない
  - ローカル確認時は簡易 HTTP サーバー（`python -m http.server` や VS Code Live Server 等）経由で起動する（手順を `README.md` に明記）
- **プライバシー / セキュリティ**: 読み込んだ `.glb` や画像・マニュアル情報は外部サーバーに送信せず、すべてブラウザのメモリ上で完結させる
- **技術スタック（確定）**:
  - 言語 / UI: **素の HTML + 素の CSS + JavaScript（ES Modules）**
  - 外部ライブラリ（**`vendor/` 同梱**）:
    - **Three.js**（`GLTFLoader`, `OrbitControls`, `GLTFExporter`）
    - **JSZip**
    - *(CDN 非依存とし、オフライン環境のローカルサーバーでも確実に動作させる)*
  - 解説ドキュメント: `ARCHITECTURE.md`（ファイル構成・責務・将来の作り直しポイントの日本語解説）

---

## 7. 開発フェーズ & 受け入れ基準

### Phase 1（MVP：素の HTML/CSS/JS で動く初期リリース）
- 機材タイプテンプレート 3系統（固定ライト・ムービングヘッド・LEDテープライト単一/ピクセル）
- 基本情報入力（寸法 `mm` 入力・`Name` 制約チェック）
- 全機種での「基本 3D モデルテンプレート（全体 X/Y/Z 同倍率リサイズ）vs カスタム `.glb` インポート（原点/向き/サイズ補正）」＋ 3D プレビュー ＋ `Beam` 調整 ＋ Pan/Tilt テスト
- DMX モード / チャンネル編集（8bit / 16bit、標準属性辞書、RGB Emitter 自動紐づけ、レンジ分割、ピクセル自動展開）
- **ホイール機能（カラーコード指定のカラーホイール / 画像任意＆番号入り透過PNG自動生成のゴボホイール / DMX 連動）**
- GDTF 1.2 XML 自動生成（`<AttributeDefinitions>` 含む）＋ 3D サムネイル自動生成 ＋ XML プレビュー ＋ `.gdtf` ダウンロード
- JSON プロジェクト保存・読込 ＋ `ARCHITECTURE.md` ＋ `vendor/` 同梱 ＋ GitHub Pages 公開

#### Phase 1 受け入れ基準（Acceptance Criteria）
本ツールを使って以下の 3パターンの機材を生成し、**公式 GDTF Fixture Builder にインポートしてエラーなしで読み込めること**（および展開した ZIP 内に `description.xml`・`models/gltf/*.glb`・`wheels/*.png`・`thumbnail.png` が仕様通り格納されていること）：
1. **固定ライト**: 汎用 RGB LED パーライト（7ch モード）
2. **ムービングヘッド**: 汎用ムービングスポット（14ch モード：カラーホイール＋ゴボホイール＋番号PNG＋Pan/Tilt）
3. **LEDテープライト（ピクセル制御）**: 共通チャンネル＋RGB ピクセル展開

### Phase 2（拡張・実装済み・将来課題）
- **LEDウォッシャーバーテンプレート**（実装済み：チルト可動有無、全体一括/ピクセル個別制御、多眼レンズプレビュー対応）
- **自由構成（カスタム）テンプレート**（実装済み：任意の `Geometry` / `Axis` / `Beam` / `Display` 追加・親子配置・向き指定、`Rectangle` / `ThrowRatio` / `RectangleRatio`、Beam 0個構成対応）
- **別言語・フレームワークでの再構築**（TypeScript / React 等での本格実装）
- **既存 `.gdtf` ファイルのインポート編集**: 他で作った `.gdtf` を読み込んで編集・再出力する機能
- **詳細編集モード**: `Measurement`、カスタム `DMXProfile`（調光カーブ）、`ColorSpace` などの高度な設定
- **512ch 超過時のマルチ `DMXBreak` 自動分割**: ピクセル展開等で 1ユニバース（512ch）を超える場合、複数の `DMXBreak` へ自動振り分けして出力する対応

---

## 8. 仕様書・リポジトリ運用方針（確定事項）

- **仕様参考資料（`spec-main/`）の扱い**:
  - 親ディレクトリの `spec-main/` は `easy_GDTF_maker` リポジトリには含めない
  - 作業時は親ディレクトリの `../spec-main/` を参照し、アプリ本体に必要な最小限のデータ（[gdtf_attributes_with_description.json](file:///c:/Users/yuga3/yuga_project/gdtf_maker/spec-main/gdtf_attributes_with_description.json) から抽出した軽量属性辞書 JSON 等）のみを取り込む
- **GitHub 運用**:
  - `docs/requirements` ブランチで本要件定義を確定したのち、`main` への統合・リモート push を行って開発フェーズへ進む
