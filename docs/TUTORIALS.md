# 実践チュートリアル（マニュアルからの作り方）

照明マニュアルの DMX チャンネル表を見ながら `easy_GDTF_maker` で `.gdtf` を作る手順を、架空の汎用機材 3パターンで紹介します。
*(※ ヘッダーの「サンプル読込」から①・②の参考データを直接読み込んで構成を見ることもできます)*

---

## 例1：固定 RGB LED パーライトを作る（7ch モード）

### 想定する機器仕様
* **サイズ**: `120 × 100 × 90 mm` / **重量**: `0.4 kg` / **消費電力**: `20 W` / **ビーム角**: `15°`
* **7チャンネルモード**:
  * CH1: 赤 (`0-255`)
  * CH2: 緑 (`0-255`)
  * CH3: 青 (`0-255`)
  * CH4: マスターディマー (`0-255`)
  * CH5: ストロボ (`0-255`)
  * CH6: カラーマクロ / オートプログラム (`0-255`)
  * CH7: プログラムスピード (`0-255`)

### 操作手順
1. **Step 1（機材・基本情報）**
   * テンプレートで **「固定ライト（パー / スポット等）」** を選択。
   * メーカー名に `GenericMaker`、機種名に `SampleLedPar` を入力。
   * 全体サイズに `120` / `100` / `90` mm、重量 `0.4` kg、消費電力 `20` W を入力。
2. **Step 2（3Dモデル・光）**
   * 「基本テンプレートを使う（パーライト風）」のままで OK。
   * Beam 設定で `LampType: LED`、`BeamType: Wash`、`BeamAngle: 15`、`BeamRadius: 40` mm にする。
3. **Step 3（ホイール・DMX）**
   * ホイールは使わないのでそのまま下へ。
   * モード名を `7ch` に変更し、機能パレットから次の順に配置：
     * **CH1**: `Red` (`ColorAdd_R`)
     * **CH2**: `Green` (`ColorAdd_G`)
     * **CH3**: `Blue` (`ColorAdd_B`)
     * **CH4**: `Dimmer` (`Dimmer`)
     * **CH5**: `Strobe` (`Shutter1Strobe`)
     * **CH6**: `Color Macro / Program` (`ColorMacro1`)
     * **CH7**: `Speed / Rate` (`Effects1Rate`)
     * *(もし CH6・CH7 の内蔵プログラム等を使わない場合は、それぞれ **`未使用にする`** を押して `NoFeature` で ch 番号だけ確保しても OK です)*
4. **Step 4（確認・書き出し）**
   * エラーがないことを確認し、3Dビューからサムネイルを撮影して **`.gdtf を生成してダウンロード`**！

---

## 例2：ムービングスポットを作る（14ch モード）

### 想定する機器仕様
* **サイズ**: `295 × 290 × 485 mm` / **重量**: `7 kg` / **消費電力**: `150 W` / **ビーム角**: `16°`
* **ホイール**: カラーホイール（Open + 9色 + レインボー）、固定ゴボ（Open + 9種）、回転ゴボ（Open + 7種）
* **14チャンネル**: Pan(16bit), Tilt(16bit), PT Speed, Color, Fixed Gobo, Rotating Gobo, Gobo Rot, Prism, Focus, Dimmer, Strobe(レンジ分割), Control

### 操作手順
1. **Step 1**: **「ムービングヘッド」** を選択し、`GenericMaker` / `SampleMovingSpot`、サイズ `295 / 290 / 485` mm、重量 `7` kg、消費電力 `150` W を入力。
2. **Step 2**:
   * `Base` / `Yoke` / `Head` はテンプレートのまま（または自作 `.glb` を読み込み）。
   * `BeamType: Spot`、`BeamAngle: 16` に設定し、右下プレビューの **Pan / Tilt スライダー** で首振りを確認。
3. **Step 3**:
   * **ホイール追加**:
     * `+ Color Wheel` を追加し、Open＋各色をカラーコードで登録。
     * `+ Gobo Wheel` を 2つ追加（`FixedGobo` 用に Open + 9枠、`RotatingGobo` 用に Open + 7枠。画像を入れなければ自動で番号入り PNG が生成されます）。
   * **DMX チャンネル追加**:
     * `Pan` (16bit -> CH1,2)、`Tilt` (16bit -> CH3,4)、`Pan/Tilt Speed` (CH5) を追加。
     * CH6 (`Color Wheel`): `+ レンジ分割` で `0〜` を `Color1`（連動ホイール設定＋「スロット表を生成」で DMX 値入力）、`150〜` を `Color1WheelSpin` に分割。
     * CH7・CH8 (`Gobo Wheel`): 同様にそれぞれ `Gobo1` / `Gobo2` にホイールを連動させ、シェイク（`Gobo1SelectShake`）や回転（`Gobo1WheelSpin`）をレンジ分割で追加。
     * CH9〜14: `Gobo2Pos` / `Prism1` / `Focus1` / `Dimmer` / `Shutter1Strobe`（レンジ分割で Closed / Open / Strobe 等） / `Control1` を配置。
4. **Step 4**: サムネイルを撮影し、`.gdtf` を書き出して完了！

---

## 例3：ピクセル制御の LED テープライトを作る

### 操作手順
1. **Step 1**: **「LEDテープライト（ピクセル制御）」** を選択。サイズにテープ全長（例：幅 `X = 1000` mm、奥行 `Y = 16` mm、高さ `Z = 12` mm）を入力。
2. **Step 2**: ピクセル数（例：`10`）を入力すると、3D プレビュー上でテープ前面に 10 個の LED ドットが等間隔に並びます。`BeamType` は `Glow` のままで OK です。
3. **Step 3**:
   * 「LEDテープ ピクセル展開設定」で 1ピクセルの構成（例：`RGB (3ch)`）を選択。
   * 下のチャンネル一覧には**先頭の共通チャンネル**だけを入れます（例：CH1 に `Dimmer` があれば、合計 `1 + 10×3 = 31ch` に自動展開されます。共通 ch が無ければ削除して `0ch` にすると `CH1` から `RGB × 10` になります）。
4. **Step 4**: エラー・512ch 超過がないか確認して書き出します。
