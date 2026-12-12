# easy_GDTF_maker

ブラウザだけで **GDTF 1.2（DIN SPEC 15800）準拠の `.gdtf` ファイル** を直感的に作成できる静的 Web アプリです。
GDTF 独自の XML 構文や CIE xyY 色座標を意識せず、**マニュアルの DMX チャンネル表と外形サイズ（mm）**、または手持ちの `.glb` モデルから `.gdtf` を生成できます。

---

## ドキュメント一覧（用途に合わせてご覧ください）

| ドキュメント | 内容 |
|---|---|
| **[使い方ガイド（docs/USAGE.md）](./docs/USAGE.md)** | 画面の見方、3Dプレビュー操作（Blender 風）、Step 1〜4 の全機能、トラブルシューティング |
| **[実践チュートリアル（docs/TUTORIALS.md）](./docs/TUTORIALS.md)** | 汎用 LED パーライト / ムービングスポット / ピクセル制御 LED テープの具体的な作り方 |
| **[要件定義書（REQUIREMENTS.md）](./REQUIREMENTS.md)** | プロジェクトの目的、機能仕様、GDTF 出力ルール、開発フェーズ |
| **[アーキテクチャ解説（ARCHITECTURE.md）](./ARCHITECTURE.md)** | ファイル構成、データ構造、3D 座標系変換、将来の作り直し向け設計ガイド |

---

## 主な機能

* **機材テンプレート（3系統・4パターン）**:
  * 固定ライト（パー / スポット等）
  * ムービングヘッド（`Base` → `Yoke` → `Head` → `Beam`）
  * LEDテープライト（単一ゾーン / ピクセル制御 `GeometryReference` 自動展開）
* **3Dモデル（`.glb`）対応 & Blender 風 3D プレビュー**:
  * 基本 3D テンプレートの **全体 X/Y/Z サイズ（mm）** 指定による全パーツ同倍率スケーリング
  * 自作 `.glb` インポート（原点スナップ・XYZ オフセット・90°回転補正対応）
  * 中ドラッグ回転 / `Shift`+中ドラッグ移動 / ホイール拡大、ビーム角・発光色・Pan/Tilt 試運転、サムネイル撮影
* **ホイール（Color Wheel / Gobo Wheel）**:
  * Color Wheel：カラーコード（`#RRGGBB`）から CIE 1931 xyY へ自動変換
  * Gobo Wheel：画像アップロード、または画像なし時に**番号入り透過 PNG（256×256）を自動生成**して同梱
* **DMX チャンネル設定**:
  * 機能パレットからの追加 ＋ 279種の GDTF 標準属性辞書検索
  * 8bit / 16bit、1ch 内のレンジ分割、RGB 等追加時の `<Emitters>` 自動生成・紐づけ
  * **未使用 / 予備 ch（`NoFeature`）** の確保、空き ch の一括埋め
  * リアルタイムのチャンネル早見表 ＆ `description.xml` プレビュー

---

## 起動方法（ローカル確認）

本ツールは ES Modules（`<script type="module">`）を使用しているため、`index.html` をダブルクリックして直接開く（`file://`）とブラウザのセキュリティ制限（CORS）により動作しません。
以下のいずれかの簡易 HTTP サーバー経由で開いてください。

### Python を使う場合
```bash
cd easy_GDTF_maker
python -m http.server 8000
```
ブラウザで `http://localhost:8000` にアクセスします（終了時はターミナルで `Ctrl + C`）。

### VS Code を使う場合
拡張機能「Live Server」をインストールし、`index.html` を右クリック → `Open with Live Server` で開きます。

---

## GitHub Pages での公開方法

ビルド処理は不要なため、GitHub リポジトリの **Settings → Pages** から以下を設定するだけで公開できます。

* **Source**: `Deploy from a branch`
* **Branch**: `main` / `/ (root)`
