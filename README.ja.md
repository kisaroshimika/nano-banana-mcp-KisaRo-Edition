# nano-banana-mcp-KisaRo-Edition

[English README](README.md)

[daveremy/nano-banana-2-mcp](https://github.com/daveremy/nano-banana-2-mcp)（[ConechoAI/Nano-Banana-MCP](https://github.com/ConechoAI/Nano-Banana-MCP) 由来）をベースに、**Vertex AI（ADC 認証）対応・呼び出しごとの 5 モデル切り替え・日本語／英語通称（エイリアス）解決・SQLite 自動履歴記録**を独自拡張した、Google Nano Banana 画像生成・編集 MCP サーバー（`vertex-ai` ブランチ）です。

---

## ✨ KisaRo-Edition の主な強化ポイント（本家との比較）

本家 `daveremy/nano-banana-2-mcp` から、実運用で欲しくなる機能を大幅に拡張しています。

| 機能 | 本家 (`daveremy/nano-banana-2-mcp`) | **KisaRo-Edition (`vertex-ai` ブランチ)** |
| --- | --- | --- |
| **認証・バックエンド** | Gemini Developer API（API キー）のみ | **Vertex AI（ADC 認証）＋ Gemini Developer API の両対応** |
| **モデル切り替え** | 環境変数 `NANO_BANANA_MODEL` 固定（切替には再起動が必要） | **ツール呼び出しごとに `model` 引数で 5 モデルを自在に切り替え（再起動不要）** |
| **モデル名の指定** | 正式モデル ID のみ | **日本語・英語の通称（例：`ナノバナナ2`、`ばななぷろ`、`Nano Banana Pro`）＋表記揺れ自動吸収** |
| **事前バリデーション** | 汎用的な解像度・思考レベルチェックのみ | **モデルごとの対応ロケーション・解像度・アスペクト比・思考レベル・入力画像枚数／サイズを API 送信前に厳密検証** |
| **実行履歴の保存** | なし | **SQLite（`node:sqlite`）によるプロンプト全文・モデル・設定・参照画像順・出力パス・Safety ブロック理由の自動記録（オプトイン）** |
| **セキュリティ・省コンテキスト** | パス検証・サイズ上限・API キー非保存・パスのみ返却 | 本家の安全設計を継承しつつ、**SDK の生エラー本文・認証ヘッダー・Base64 を出力・DB・ログに一切残さない設計へ強化** |

### 4 大メリット

1. **Vertex AI (ADC) に完全対応**
   - API キー（Google AI Studio）だけでなく、Google Cloud の **Vertex AI（Application Default Credentials）** でそのまま動作します。クラウドクレジットの活用や IAM／クォータ管理環境でも安全に運用できます。
2. **チャットしながら「1 回ごと」に 5 種類のモデルを切り替え可能**
   - サーバーを再起動することなく、「下絵は **Nano Banana 2** で素早く」「仕上げは **Nano Banana Pro** の **4K** で」といった使い分けが会話の流れでそのまま行えます。
3. **日本語の通称・表記揺れを自動吸収**
   - `gemini-3.1-flash-image` などの長い ID を覚えなくても、「**ナノバナナ2**」「**なのばなな２**」「**ばななぷろ**」「**初代ナノバナナ**」など自然な日本語・全角／半角・ひらがな／カタカナで指定できます。
4. **SQLite による「完全なプロンプト＆生成履歴」の自動記録**
   - AI エージェントが組み立てた**実際に Google SDK へ渡した最終プロンプト全文**、使用モデル、設定、参照画像の送信順、保存先パスを SQLite に自動保存します。
   - Safety フィルター等で画像がブロックされ出力が 0 枚だった場合も、「どのプロンプトと入力画像で、どの理由コード（`IMAGE_SAFETY` 等）で弾かれたか」が残るため、試行錯誤が格段にやりやすくなります。

---

## 💬 使い方のイメージ（Codex / Claude Code 等）

MCP サーバーを登録すると、AI に自然な言葉で話しかけるだけで次のように動きます。

1. **既定モデルでサクッと新規生成**
   > 「夕暮れの古本屋の窓辺で微笑む黒髪ボブのアニメ風イラストを描いて」
   - `generate_image` が既定モデル（`gemini-3.1-flash-image`）で生成し、実際に送ったプロンプトと保存先を SQLite に自動記録します。
2. **サーバー再起動なしで上位モデルに切り替えて継続編集**
   > 「直前の画像を **ナノバナナプロ** の **2K** で描き込みを細かくして」
   - `continue_editing` が直前画像を引き継ぎつつ、`model: "ナノバナナプロ"`・`resolution: "2K"` で即座にモデルを切り替えて再生成します。
3. **複数画像を順番付きで参照して合成**
   > 「`chara.png` をベースに `bg.jpg` の画風で、**ばなな2.1** の **16:9** にして」
   - `edit_image` が 1 番目に編集対象、2 番目に参考画像を送って生成し、その送信順・絶対パス・MIME タイプを DB に残します。
4. **ブロックされて画像が出なかった原因も後から追跡**
   - 出力 0 枚で返ってきた場合も、SQLite 履歴を見れば送信プロンプトと構造化された理由コード（例：`promptFeedback.blockReason` や `candidates[].finishReason`）が確認できます。

---

## 🚀 セットアップ手順

### 動作要件

- **Node.js 18 以上**（基本機能のみ利用する場合）
- **Node.js 22.13 以上**（オプションの **SQLite 履歴機能** を有効にする場合）
  - 履歴機能（`NANO_BANANA_HISTORY_DB`）が無効のときは Node.js 組み込みの `node:sqlite` を読み込まないため、従来の Node.js 18+ 環境でもそのまま起動できます。

### 1. リポジトリの取得・ビルド・ローカルテスト

```powershell
git clone https://github.com/kisaroshimika/nano-banana-mcp-KisaRo-Edition.git C:\LLM\MCP\nano-banana-2-mcp
Set-Location -LiteralPath 'C:\LLM\MCP\nano-banana-2-mcp'
git branch --show-current
```

`vertex-ai` と表示されたら（異なる場合は `git switch vertex-ai` で切り替えてから）、依存パッケージのインストール・ビルド・テストを実行します（Windows PowerShell では `npm.cmd` を使用します）。

```powershell
npm.cmd ci
npm.cmd run build
npm.cmd test
```

> **補足**: `npm.cmd test` は Google API の認証（ADC / API キー）と応答をローカルで模擬（モック）して実行するため、Google Cloud や Gemini API への課金・通信は一切発生せずに、両バックエンド・モデル切り替え・通称解決・SQLite 履歴の全ケースを検証できます。

---

### 2A. Vertex AI (ADC) で使う（推奨・Windows / Codex 例）

Vertex AI API が有効で、請求設定が済んでいる既存の Google Cloud プロジェクトを用意してください。ADC でログインするアカウントには、対象プロジェクトで Vertex AI を利用する権限が必要です。

#### ADC を設定する

Google Cloud CLI をインストールし、Codex を実行する Windows アカウントで PowerShell を開いて以下を実行します（`YOUR_PROJECT_ID` は実際のプロジェクト ID に置き換えてください）。

```powershell
gcloud auth application-default login
gcloud auth application-default set-quota-project YOUR_PROJECT_ID
```

- クォータプロジェクトを設定するには、対象プロジェクトに対する `serviceusage.services.use` 権限が必要です。
- `gcloud auth application-default login` で作成した標準場所の ADC を使う場合は、環境変数 `GOOGLE_APPLICATION_CREDENTIALS` を**未設定**にしてください。
- サービスアカウント鍵などの認証ファイルを使う場合も、ファイルはリポジトリの外に保管してください。
- 参考: [Google Cloud のローカル ADC 設定手順](https://docs.cloud.google.com/docs/authentication/set-up-adc-local-dev-environment)

#### Codex の `config.toml` に登録する

Codex の `config.toml` に以下を追加します。`YOUR_PROJECT_ID` や Node.js・リポジトリ・保存先のパスは環境に合わせて変更してください。

```toml
[mcp_servers.nano_banana_2_vertex]
command = 'C:\Program Files\nodejs\node.exe'
args = ['C:\LLM\MCP\nano-banana-2-mcp\dist\index.js']
env_vars = ['APPDATA']
default_tools_approval_mode = 'prompt'

[mcp_servers.nano_banana_2_vertex.env]
NANO_BANANA_BACKEND = 'vertex'
GOOGLE_CLOUD_PROJECT = 'YOUR_PROJECT_ID'
GOOGLE_CLOUD_LOCATION = 'global'
NANO_BANANA_MODEL = 'gemini-3.1-flash-image'
NANO_BANANA_OUTPUT_DIR = 'C:\LLM\_Temp\nano-banana-2\generated_imgs'
# 任意: SQLite 履歴を有効にする場合のみ追加（Node.js 22.13 以上が必要）
NANO_BANANA_HISTORY_DB = 'C:\LLM\_LocalTools\MCP\nano-banana-2-mcp\history\nano-banana-history.sqlite3'

[mcp_servers.nano_banana_2_vertex.tools.get_configuration_status]
approval_mode = 'approve'
```

- Windows で `gcloud` の ADC ファイル（`%APPDATA%\gcloud\application_default_credentials.json`）を MCP サーバーから読めるよう、`env_vars = ['APPDATA']` を指定しています。
- 履歴機能が不要な場合は `NANO_BANANA_HISTORY_DB` の行を省略（または削除）してください。

---

### 2B. Gemini Developer API（API キー）で使う

`NANO_BANANA_BACKEND` が未設定、または `'gemini'` を指定した場合は、Gemini Developer API を使用します。[Google AI Studio](https://aistudio.google.com/apikey) で API キーを取得し、MCP サーバーの環境変数 `GEMINI_API_KEY` に設定してください（実際の API キーをリポジトリ内や Git 管理対象ファイルに保存しないでください）。

#### Codex で使う場合 (`config.toml`)

`GEMINI_API_KEY` を Windows の環境変数（または Codex の起動環境）に設定したうえで、以下を追加します。

```toml
[mcp_servers.nano_banana_2_gemini]
command = 'C:\Program Files\nodejs\node.exe'
args = ['C:\LLM\MCP\nano-banana-2-mcp\dist\index.js']
env_vars = ['GEMINI_API_KEY']
default_tools_approval_mode = 'prompt'

[mcp_servers.nano_banana_2_gemini.env]
NANO_BANANA_BACKEND = 'gemini'
NANO_BANANA_OUTPUT_DIR = 'C:\LLM\_Temp\nano-banana-2\generated_imgs'
```

#### Claude Code / 汎用 MCP クライアントで使う場合（ビルド済み `dist/index.js`）

KisaRo-Edition の独自機能を利用する場合は、本リポジトリをビルドした `dist/index.js` を直接指定します。

```json
{
  "mcpServers": {
    "nano-banana-2": {
      "command": "node",
      "args": ["/path/to/nano-banana-2-mcp/dist/index.js"],
      "env": {
        "NANO_BANANA_BACKEND": "gemini",
        "GEMINI_API_KEY": "your-api-key-here"
      }
    }
  }
}
```

> **注意**: `claude plugin add nano-banana-2-mcp` や `npx -y nano-banana-2-mcp` で取得されるのは本家（`daveremy/nano-banana-2-mcp`）の公開版であり、KisaRo-Edition の Vertex AI 対応・モデル切替・通称解決・SQLite 履歴機能は含まれません。KisaRo-Edition を使う場合は上記のようにビルド済みの `dist/index.js` を参照してください。

---

### 3. 設定を確認する

MCP クライアント（Codex や Claude Code）を再起動し、`get_configuration_status` を実行します。

以下が正しく表示されれば設定の反映は完了です。
- **Backend**: `Vertex AI` または `Gemini Developer API`
- **認証情報**: Vertex AI の場合は `Project`・`Location`・`ADC (not verified)`、Gemini の場合は `API key: configured`
- **Default model** および現在の設定で利用可能なモデル一覧
- **Output dir** / **Inline images** / **SQLite history**（`enabled (configured at ...)` または `disabled`）

> **注意**: `get_configuration_status` はローカル設定と組み込みカタログのみを参照するため、API 通信や課金は発生しません。ADC の有効性・Google Cloud プロジェクトへのアクセス権・対象モデルがプロジェクトで有効化されているかは、実際の画像生成・編集を実行した際に初めて検証されます。また、実際の画像生成・編集には API 利用料金が発生する場合があります。[Vertex AI Nano Banana 2 モデル仕様](https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/gemini/3-1-flash-image)

---

## 🎨 呼び出しごとのモデル切り替え＆日本語・英語通称（エイリアス）

`generate_image`・`edit_image`・`continue_editing` の **`model`** 引数を使うと、サーバーを再起動せずに呼び出し 1 回単位でモデルを切り替えられます。次の呼び出しで `model` を省略すると、`NANO_BANANA_MODEL`（未設定時は `gemini-3.1-flash-image`）に戻ります。

### 対応モデル一覧（組み込みカタログ全 5 モデル）

#### 1. 基本スペック（正式 ID・解像度・思考レベル）

| モデル名 | 正式 ID | 対応解像度 | 思考レベル (既定) |
| --- | --- | --- | --- |
| **Nano Banana 2** | `gemini-3.1-flash-image` | `512`, `1K`, `2K`, `4K` | `minimal` (既定), `high` |
| **Nano Banana 2.1** | `gemini-nano-banana-2.1` | `1K`, `2K`, `4K` | `minimal`, `medium` (既定), `high` |
| **Nano Banana 2 Lite** | `gemini-3.1-flash-lite-image` | `1K` | `minimal` (既定), `high` |
| **Nano Banana Pro** | `gemini-3-pro-image` | `1K`, `2K`, `4K` | `high` (既定) |
| **Nano Banana（初代）** | `gemini-2.5-flash-image` | `1K` 固定 | 非対応 (`thinking` を省略) |

#### 2. アスペクト比・入力上限・Vertex AI ロケーション

| モデル名 | アスペクト比 | 入力画像上限 | Vertex AI ロケーション |
| --- | --- | --- | --- |
| **Nano Banana 2** | 拡張 14 種 | 最大 14 枚 / 50 MB | `global`, `us`, `eu` |
| **Nano Banana 2.1** | 拡張 14 種 | 最大 14 枚 / 50 MB | `global` |
| **Nano Banana 2 Lite** | 拡張 14 種 | 最大 14 枚 / 50 MB | `global` |
| **Nano Banana Pro** | 拡張 14 種 | 最大 14 枚 / 50 MB | `global` |
| **Nano Banana（初代）** | 標準 10 種 | 最大 3 枚 / 7 MB | `global` ほか米国・欧州 13 リージョン※ |

※ `gemini-2.5-flash-image` が対応している Vertex AI リージョン：`global`, `us-central1`, `us-east1`, `us-east4`, `us-east5`, `us-south1`, `us-west1`, `us-west4`, `europe-central2`, `europe-north1`, `europe-southwest1`, `europe-west1`, `europe-west4`, `europe-west8`。

- **アスペクト比の種類**：
  - **標準 10 種**: `1:1`, `2:3`, `3:2`, `3:4`, `4:3`, `4:5`, `5:4`, `9:16`, `16:9`, `21:9`
  - **拡張 14 種**: 標準 10 種 ＋ `1:4`, `4:1`, `1:8`, `8:1`

#### 3. 登録済み通称（エイリアス）一覧

| モデル名 | 登録済み通称（日本語・英語） |
| --- | --- |
| **Nano Banana 2** | `Nano Banana 2`, `なのばなな2`, `ばなな2` |
| **Nano Banana 2.1** | `Nano Banana 2.1`, `なのばなな2.1`, `ばなな2.1` |
| **Nano Banana 2 Lite** | `Nano Banana 2 Lite`, `なのばなな2らいと`, `ばなな2らいと`, `なのばなな2lite`, `ばなな2lite` |
| **Nano Banana Pro** | `Nano Banana Pro`, `なのばななぷろ`, `ばななぷろ`, `なのばななpro`, `ばななpro` |
| **Nano Banana（初代）** | `Nano Banana`, `nano banana (初代)`, `nano banana 初代`, `なのばなな`, `なのばなな初代`, `なのばなな(初代)`, `初代なのばなな`, `ばなな初代`, `初代ばなな` |

### 表記揺れの吸収と事前バリデーションの仕様

- **正規化ルール**：モデルの通称照合では、**Unicode NFKC 正規化（全角・半角の統一）**、**英字の大文字・小文字の無視**、**空白の除去**、**カタカナ→ひらがなの変換**を自動で行います。
  - たとえば `なのばなな２`、`ナノバナナ２`、`ばなな２`、` ﾅﾉﾊﾞﾅﾅ ２ ` はすべて `gemini-3.1-flash-image`（Nano Banana 2）として認識されます。
  - 初代モデルは `Nano Banana` または `ナノバナナ初代` / `Nano Banana（初代）` 等で指定してください。
- **未登録・曖昧な指定の拒否**：`ばなな`、`最新版`、`ナノバナナスーパー`、空文字などの登録されていない名称は、API を呼ぶ前にエラーとし、その環境で利用可能なモデル名と正式 ID の一覧を返します。
- **API 送信前の厳密チェック**：
  - Vertex AI 利用時は、設定中の `GOOGLE_CLOUD_LOCATION` で利用できないモデル（例：`us` ロケーションで `gemini-3-pro-image` を指定）やカタログ外のモデルを API 呼び出し前に拒否します。
  - 各モデルの非対応な `resolution`、`aspectRatio`、`thinking`（例：`gemini-2.5-flash-image` に `thinking` を渡した場合や、`gemini-3-pro-image` に `minimal` を渡した場合）、入力画像枚数超過、ファイルサイズ超過も API 呼び出し前に拒否します。
  - `gemini-2.5-flash-image`（`fixedResolution`）では `imageSize` を API へ送信せず、`thinking` 未指定時は `thinkingConfig` も省略します。
- **Gemini Developer API でのカタログ外モデル互換**：`NANO_BANANA_BACKEND=gemini` のときに環境変数 `NANO_BANANA_MODEL` へカタログ外のモデル ID を指定した場合は、モデル ID が `-image` または `-image-preview` で終わるなら `imageConfig`（解像度 `1K` / `2K` / `4K`）を、さらに `gemini-3.` を含むなら `thinkingConfig`（`minimal` / `high`）を送信します。
- 公式仕様リファレンス：[Google の画像モデル一覧](https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/capabilities/image-generation) · [思考レベルの仕様](https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/thinking)

---

## 🗄️ SQLite による生成・編集履歴の自動記録

環境変数 `NANO_BANANA_HISTORY_DB` に絶対パスを設定すると、生成・編集の実行履歴を SQLite データベースへ自動記録できます。

### 有効化・無効化と注意点

- **前提**: Node.js 22.13 以上が必要です（Node.js 標準の `node:sqlite` を使用）。
- **有効化**: `config.toml` などの環境変数セクション（例：`[mcp_servers.nano_banana_2_vertex.env]`）に以下の 1 行を追加し、クライアントを再起動します（同名セクションを重複して作らないでください）。

  ```toml
  NANO_BANANA_HISTORY_DB = 'C:\LLM\_LocalTools\MCP\nano-banana-2-mcp\history\nano-banana-history.sqlite3'
  ```

- **パスの制約**: **絶対パスのみ有効**です（Windows でドライブレターのない `\foo.sqlite3` のようなパスや相対パスはエラーとなり、画像 API は呼ばれません）。
- **DB 作成タイミング**: `get_configuration_status` だけでは作成されず、**最初の画像リクエストが入力検証を通過して実行段階に入ったとき**に親ディレクトリごと自動作成されます。
- **Git 管理の注意**: DB にはプロンプト全文やローカルのファイルパスが含まれます。DB 本体（`*.sqlite3`）および SQLite が生成する WAL／共有メモリファイル（`*.sqlite3-wal`、`*.sqlite3-shm`）は**必ず Git の管理対象外（`.gitignore`）**に置いてください。
- **無効化**: `NANO_BANANA_HISTORY_DB` を削除（または空にして）クライアントを再起動すると記録が止まります。既存の DB ファイルは削除されずに残ります。

### 記録されるデータ構成（4 テーブル / `PRAGMA user_version = 1`）

SQLite は **WAL モード**（`journal_mode = WAL`）、**外部キー有効**（`foreign_keys = ON`）、**`busy_timeout = 3000` ms** で動作し、ネットワーク通信中はトランザクションを保持しないため、複数プロセスや外部の読み取り専用ビューアーと安全に併用できます。日時は UTC の ISO 8601 形式です。

| テーブル | 1 行の単位 | 役割 |
| --- | --- | --- |
| `runs` | MCP ツール呼び出し 1 回 | 実行されたツール、使用モデル、最終プロンプト、全体結果を記録 |
| `inputs` | 入力画像 1 枚 | 編集対象と参照画像の送信順・絶対パス・MIME タイプを記録 |
| `requests` | Google SDK `generateContent` 呼び出し 1 回 | 各 API リクエストの設定、HTTP ステータス、Safety ブロック理由を記録 |
| `outputs` | 保存対象の出力画像 1 枚 | 生成・保存された画像の絶対パス・ファイルサイズ・保存状態を記録 |

**各テーブルの主な列とステータス値**:
- **`runs`**: `id` (UUID), `tool` (`generate_image` / `edit_image` / `continue_editing`), `started_at`, `finished_at`, `status` (`running`, `success`, `partial_success`, `no_image`, `input_blocked`, `output_blocked`, `failed`), `backend`, `location`, `requested_model` (指定通称等), `model_id` (解決後 ID), `prompt` (SDK に渡した最終文字列), `requested_images`, `requested_options_json`, `error_kind` (`history_write`, `image_save`, `api_error`), `recording_incomplete`
- **`inputs`**: `run_id`, `position` (送信順: 1, 2, ...), `role` (1 番目は `target`、2 番目以降は `reference`), `file_path` (絶対パス), `mime_type`
- **`requests`**: `run_id`, `position` (呼び出し順), `started_at`, `finished_at`, `status` (`running`, `image_received`, `no_image`, `input_blocked`, `output_blocked`, `mixed_response`, `api_error`), `config_json` (実際に SDK へ渡した設定), `http_status`, `error_kind` (`http_error`, `sdk_error`), `block_reason` (`promptFeedback.blockReason`), `finish_reasons_json` (各候補の `finishReason` 配列)
- **`outputs`**: `run_id`, `request_position`, `position` (応答内出力順), `file_path` (絶対パス), `mime_type`, `file_size`, `status` (`writing`, `saved`, `save_failed`)

- **記録しない情報**: 画像データ本体（バイナリ／Base64）、API キー、ADC の中身、トークン、認証ヘッダー、Google SDK の生エラー本文や自由記述ブロックメッセージは DB に一切保存しません。
- **Safety ブロック等の識別**:
  - 入力段階でブロックされた場合は `promptFeedback.blockReason`（例：`IMAGE_SAFETY` 等）を記録し、`input_blocked` として保存します。
  - 応答候補がブロックされた場合は `candidates[].finishReason`（`SAFETY`, `PROHIBITED_CONTENT`, `BLOCKLIST`, `SPII`, `RECITATION`, `IMAGE_SAFETY`, `IMAGE_PROHIBITED_CONTENT`, `IMAGE_RECITATION`, `MODEL_ARMOR`）を記録し、画像とブロック候補が混在するときは `mixed_response`（`runs.status` は `partial_success`）として保存します。
  - ブロック理由がなく単に画像が含まれなかった場合は `no_image`（例：テキストのみの `STOP`）として区別します。

### 障害時のフェイルセーフ挙動

- **API 呼び出し前の DB 障害**: パス不正、権限不足、Node.js 22.13 未満、未対応の新しい `user_version`、空でない別 DB を指定した場合は、有料の API 呼び出しを行わずに中止します（複数枚生成の 2 回目以降で DB 書き込みに失敗した場合も、未送信で停止し、それまでに保存できた画像パスとエラーを返します）。
- **API 応答後の DB 障害**: すでに取得した画像のディスク保存を最優先し、保存できたファイルパスと `History recording was incomplete...` の警告を返します（履歴の穴を埋める目的での API 再送・二重課金は一切行いません）。
- **画像ファイルの保存失敗**: 先に `outputs` へ予定パスを `writing` で記録してから書き込み、失敗時は `save_failed`（`runs.error_kind = 'image_save'`）として記録を残します。すでに別リクエストで保存できた画像があればそのパスも返します。
- **処理の中断・クラッシュ**: `running` の行が残りますが、次回起動時に自動再送は行いません。

---

## 🛠️ MCP ツールリファレンス

### 提供ツール一覧

| ツール名 | 役割 |
| --- | --- |
| `generate_image` | テキストプロンプトから新しい画像を生成します。 |
| `edit_image` | `imagePath` で指定した既存画像を編集します。`referenceImages` で追加の参考画像（配列）を指定できます。 |
| `continue_editing` | 同じ MCP セッション内で最後に生成・編集した画像（複数生成時は 1 枚目）を引き続き編集します。`imagePath` の指定は不要で、履歴にも `continue_editing` として記録されます。直前画像がない状態で呼ぶとエラーになります。 |
| `get_configuration_status` | API 通信を行わず、バックエンド、認証設定、既定モデル、対応モデル一覧、保存先、インライン画像設定、SQLite 履歴設定をローカルで確認します。 |
| `get_last_image_info` | 同じ MCP セッションで最後に生成・編集した画像のファイルパスとファイルサイズを表示します。 |

### 画像生成・編集ツールの引数

| 引数 | 型 | 既定値 | 説明 |
| --- | --- | --- | --- |
| `prompt` | `string` | **必須** | 画像生成・編集の指示プロンプト（空文字不可）。 |
| `imagePath` | `string` | **必須** (`edit_image` のみ) | 編集対象となるメイン画像のファイルパス。 |
| `referenceImages` | `string[]` | `[]` | 追加の参照画像パスの配列（`edit_image` / `continue_editing` 用）。`imagePath` が 1 枚目、`referenceImages` が 2 枚目以降として送信・記録されます。 |
| `model` | `string` | `NANO_BANANA_MODEL` | 今回の呼び出しのみで使用するモデルの正式 ID または登録通称。 |
| `aspectRatio` | `string` | `"1:1"` | アスペクト比。モデルが対応する比率を指定できます。 |
| `resolution` | `string` | `"1K"` | 解像度（モデルにより `512`, `1K`, `2K`, `4K`）。 |
| `thinking` | `string` | モデルの既定値 | 思考レベル（モデルにより `minimal`, `medium`, `high`）。非対応モデルでは省略必須です。 |
| `numberOfImages` | `number` | `1` | `1`〜`4` に丸められます。`generate_image` では枚数分の API リクエストを順次送信し、ファイル名に `-1`, `-2`... を付けます（`edit_image` / `continue_editing` では API 呼び出しは 1 回のみ行われます）。 |
| `returnInlineImage` | `boolean` | `NANO_BANANA_INLINE_IMAGE`（既定 `true`） | `false` にすると Base64 画像データを返さず、ファイルパス等のテキストのみを返してコンテキスト消費を抑えます。 |

### ファイル入力・出力の仕様

- **対応入力拡張子**: `.png`, `.jpg`, `.jpeg`, `.webp`（これ以外やディレクトリ・存在しないパス・サイズ上限超過は事前エラー）。
- **入力サイズ上限**: 既定 `50 MB`（`gemini-2.5-flash-image` のみ `7,000,000` バイト）。
- **出力ファイル名**: `generated-<UTCタイムスタンプ>-<6文字ID>[-連番].(png|jpg)` または `edited-...`（MIME タイプが `image/jpeg` なら `.jpg`、それ以外は `.png`）。

---

## ⚙️ 環境変数一覧

| 変数名 | 既定値 | 説明 |
| --- | --- | --- |
| `NANO_BANANA_BACKEND` | `gemini` | `gemini` は Gemini Developer API、`vertex` は Vertex AI (ADC) を選択します。それ以外の値はエラーになります。 |
| `GEMINI_API_KEY` | (`gemini` 時に必須) | Gemini Developer API 用の API キー。 |
| `GOOGLE_CLOUD_PROJECT` | (`vertex` 時に必須) | Vertex AI リクエストに使用する Google Cloud プロジェクト ID。 |
| `GOOGLE_CLOUD_LOCATION` | `global` | Vertex AI エンドポイントのロケーション（例：`global`, `us`, `eu` など）。 |
| `NANO_BANANA_MODEL` | `gemini-3.1-flash-image` | `model` 引数省略時に使用される既定モデルの正式 ID。 |
| `NANO_BANANA_OUTPUT_DIR` | `./generated_imgs` | 生成・編集画像の保存ディレクトリ。相対パスは MCP プロセスの作業ディレクトリ基準です。 |
| `NANO_BANANA_INLINE_IMAGE` | `true` | ツール呼び出しで `returnInlineImage` を省略したときの既定値（`"true"` 以外は `false` 扱い）。 |
| `NANO_BANANA_HISTORY_DB` | 無効 | SQLite 履歴 DB ファイルの絶対パス。設定時のみ履歴モジュールを読み込んで記録します。 |

---

## 🧩 Claude Code プラグイン・開発・ライセンス

- **Claude Code プラグイン**: 本リポジトリにはプロンプト作成のベストプラクティスを提供する `generate-image` スキルを含む Claude Code プラグイン設定が同梱されています。ローカルにクローンしたディレクトリを Claude Code のプラグイン設定に追加して利用できます。
- **開発・テスト**: 開発手順やリリース手順は [CONTRIBUTING.md](CONTRIBUTING.md) を参照してください。
- **謝辞 (Attribution)**: 本リポジトリは [daveremy/nano-banana-2-mcp](https://github.com/daveremy/nano-banana-2-mcp)（およびそのベースとなった [ConechoAI/Nano-Banana-MCP](https://github.com/ConechoAI/Nano-Banana-MCP)）をフォーク・拡張したものです（いずれも MIT License）。
- **ライセンス**: [MIT](LICENSE)
