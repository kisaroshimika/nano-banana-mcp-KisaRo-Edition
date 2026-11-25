# nano-banana-2-mcp

[English README](README.md)

Google の **Nano Banana 2**（`gemini-3.1-flash-image`）で画像を生成・編集する MCP サーバーです。Gemini Developer API の API キー認証と、`vertex-ai` ブランチで追加した Vertex AI の ADC（アプリケーションのデフォルト認証情報）に対応しています。

## Windows で Vertex AI を使う（Codex）

Vertex AI API が有効で、請求設定が済んでいる既存の Google Cloud プロジェクトを用意してください。ADC でログインするアカウントには、そのプロジェクトで Vertex AI を利用する権限が必要です。

### 1. ADC を設定する

Google Cloud CLI をインストールし、Codex を使う Windows ユーザーで PowerShell を開きます。`YOUR_PROJECT_ID` は実際のプロジェクト ID に置き換えてください。

```powershell
gcloud auth application-default login
gcloud auth application-default set-quota-project YOUR_PROJECT_ID
```

クォータ プロジェクトを設定するには、対象プロジェクトの `serviceusage.services.use` 権限が必要です。上のログインで作成した ADC を使う場合は、`GOOGLE_APPLICATION_CREDENTIALS` を未設定にしてください。認証情報のファイルはリポジトリの外に置きます。 [Google Cloud の ADC 設定手順](https://docs.cloud.google.com/docs/authentication/set-up-adc-local-dev-environment)

### 2. MCP サーバーをビルドする

```powershell
Set-Location -LiteralPath 'C:\LLM\MCP\nano-banana-2-mcp'
git branch --show-current
```

`vertex-ai` と表示されたら、以下を実行します。

```powershell
npm.cmd ci
npm.cmd run build
npm.cmd test
```

テストでは Google API の応答を模擬し、両モードの生成・編集・継続編集を確認します。

### 3. Codex に登録する

Codex の `config.toml` に以下を追加します。`YOUR_PROJECT_ID` と、環境に応じて Node.js・リポジトリ・画像保存先のパスを変更してください。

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

[mcp_servers.nano_banana_2_vertex.tools.get_configuration_status]
approval_mode = 'approve'
```

### 4. 設定を確認する

Codex を再起動し、`get_configuration_status` を実行します。`Vertex AI`、指定したプロジェクト ID、`global`、`gemini-3.1-flash-image` が表示されれば、設定が反映されています。この確認はローカルで行うため、ADC の有効性やプロジェクトへのアクセス権は実際の接続時に確認されます。 [Vertex AI のモデル仕様](https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/gemini/3-1-flash-image)

この設定例では画像ツールの実行前に Codex が承認を求めます。実際の画像生成・編集には料金がかかる場合があります。

## Gemini Developer API を使う

`NANO_BANANA_BACKEND` が未設定、または `gemini` の場合は、Gemini Developer API を使います。[Google AI Studio](https://aistudio.google.com/apikey) で取得したキーを、MCP サーバーの環境変数 `GEMINI_API_KEY` に設定してください。実際のキーはリポジトリに保存しないでください。

Codex でビルド済みサーバーを使う場合は、以下を追加します。`GEMINI_API_KEY` は Codex の起動環境に設定しておきます。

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

Claude Code では公開版のプラグイン、`npx`、またはビルド済みの `dist/index.js` を使って登録できます。登録方法は [英語版の Setup](README.md#setup) を参照してください。

## MCP ツール

| ツール | 動作 |
| --- | --- |
| `generate_image` | テキストの指示から新しい画像を生成します。 |
| `edit_image` | `imagePath` で指定した既存画像を編集します。`referenceImages` で追加の参考画像のパスを配列として指定できます。 |
| `continue_editing` | 同じ MCP セッションで最後に生成・編集した画像を引き続き編集します。`imagePath` の指定は不要です。 |
| `get_configuration_status` | バックエンド、認証設定、既定モデル、選択できるモデル一覧、保存先をローカルで確認します。 |
| `get_last_image_info` | 同じ MCP セッションで最後に生成・編集した画像の保存先とファイルサイズを表示します。 |

### 画像ツールの主な引数

| 引数 | 既定値 | 説明 |
| --- | --- | --- |
| `prompt` | 必須 | 生成や編集の指示です。 |
| `model` | `NANO_BANANA_MODEL` | 今回の呼び出しで使う画像モデルの正式 ID または登録済みの通称です。 |
| `aspectRatio` | `1:1` | 縦横比です。`16:9` や `9:16` など、モデルが対応する比率を指定できます。 |
| `resolution` | `1K` | モデルに応じて `512`、`1K`、`2K`、`4K` から選べます。 |
| `thinking` | モデルの既定値 | モデルに応じて `minimal`、`medium`、`high` を指定できます。 |
| `numberOfImages` | `1` | `generate_image` で 1〜4 枚を生成します。複数枚を指定すると、枚数分の API リクエストを送ります。 |
| `returnInlineImage` | `true` | `false` にすると、画像データを返さず、保存先をテキストで返します。 |

## 環境変数

| 変数 | 既定値 | 説明 |
| --- | --- | --- |
| `NANO_BANANA_BACKEND` | `gemini` | `gemini` は Gemini Developer API、`vertex` は Vertex AI と ADC を使います。 |
| `GEMINI_API_KEY` | `gemini` で必須 | Gemini Developer API のキーです。 |
| `GOOGLE_CLOUD_PROJECT` | `vertex` で必須 | Vertex AI リクエストに使う Google Cloud プロジェクト ID です。 |
| `GOOGLE_CLOUD_LOCATION` | `global` | Vertex AI エンドポイントのロケーションです。 |
| `NANO_BANANA_MODEL` | `gemini-3.1-flash-image` | モデル ID を変更できます。 |
| `NANO_BANANA_OUTPUT_DIR` | `./generated_imgs` | 画像の保存先です。相対パスは MCP プロセスの作業ディレクトリが基準です。 |
| `NANO_BANANA_INLINE_IMAGE` | `true` | ツール呼び出しで `returnInlineImage` を省略した場合の既定値です。 |
| `NANO_BANANA_HISTORY_DB` | 無効 | 画像履歴を記録する SQLite ファイルの絶対パスです。 |

## 生成・編集の履歴を SQLite に残す

Node.js 22.13 以降で、Codex の `config.toml` にある既存の `[mcp_servers.nano_banana_2_vertex.env]` セクションに次の１行を追加し、Codex を開き直してください。

```toml
NANO_BANANA_HISTORY_DB = 'C:\LLM\_LocalTools\MCP\nano-banana-2-mcp\history\nano-banana-history.sqlite3'
```

`get_configuration_status` で設定した保存先を確認できます。DB が作られるのは、最初の画像リクエストが入力検証を通過したときです。送信プロンプト、モデル、生成設定、入力画像の順番とパス、出力画像のパスを記録します。画像が０枚だった実行も残り、安全性フィルターの理由コードが返った場合はそのコードも保存します。プロンプトとローカルのファイルパスを含むため、DB は Git の管理対象外に置いてください。

API を呼ぶ前に DB に書けない場合は、その回の画像処理を中止します。応答後に履歴の書き込みが失敗した場合は画像の保存を優先し、履歴が不完全であることを通知します。記録を止めるにはこの行を削除して Codex を開き直してください。作成済みの DB は残ります。

## 呼び出しごとにモデルを切り替える

たとえば Codex に「直前の画像をナノバナナプロの `2K` で編集して」と頼むと、`continue_editing` の `model` と `resolution` で指定できます。サーバーの再起動は不要です。次の呼び出しで `model` を省略すると、`NANO_BANANA_MODEL` の既定モデルが使われます。

| 通称 | 正式 ID | 解像度 | 思考レベル |
| --- | --- | --- | --- |
| Nano Banana 2 / ナノバナナ2 / ばなな2 | `gemini-3.1-flash-image` | `512`、`1K`、`2K`、`4K` | `minimal`、`high` |
| Nano Banana 2.1 / ナノバナナ2.1 / ばなな2.1 | `gemini-nano-banana-2.1` | `1K`、`2K`、`4K` | `minimal`、`medium`、`high` |
| Nano Banana 2 Lite / ナノバナナ2ライト | `gemini-3.1-flash-lite-image` | `1K` | `minimal`、`high` |
| Nano Banana Pro / ナノバナナプロ | `gemini-3-pro-image` | `1K`、`2K`、`4K` | `high` |
| Nano Banana / ナノバナナ / ナノバナナ初代 | `gemini-2.5-flash-image` | `1K` 固定 | `thinking` を省略 |

ひらがな・カタカナ、全角・半角、英字の大文字・小文字、空白の違いは吸収します。たとえば「なのばなな２」「ナノバナナ２」「ばなな２」はすべて Nano Banana 2 です。「ばなな」や「最新版」など、登録済みの通称に一致しない指定は画像 API を呼ぶ前に候補一覧を返します。

Vertex AI の `global` では表の5モデルを選べます。サーバーはロケーション、解像度、縦横比、思考レベル、編集に渡す画像の枚数を API 呼び出し前に確認します。`get_configuration_status` の一覧は公式資料に基づくもので、プロジェクトごとの利用権限は確認しません。 [Google の画像モデル一覧](https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/capabilities/image-generation) · [思考レベルの仕様](https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/thinking)

## 開発とライセンス

開発手順は [CONTRIBUTING.md](CONTRIBUTING.md) を参照してください。このプロジェクトは [ConechoAI/Nano-Banana-MCP](https://github.com/ConechoAI/Nano-Banana-MCP) をベースにしています。ライセンスは [MIT](LICENSE) です。
