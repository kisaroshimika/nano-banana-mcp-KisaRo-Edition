# nano-banana-mcp-KisaRo-Edition

[日本語 README](README.ja.md)

An enhanced MCP server for Google's **Nano Banana** image generation and editing models (`vertex-ai` branch), forked from [daveremy/nano-banana-2-mcp](https://github.com/daveremy/nano-banana-2-mcp) (originally based on [ConechoAI/Nano-Banana-MCP](https://github.com/ConechoAI/Nano-Banana-MCP)).

This edition adds **Vertex AI (ADC) backend support**, **per-call switching across 5 Nano Banana models**, **English & Japanese alias resolution with typo/width/kana normalization**, **strict per-model validation**, and **optional SQLite execution & prompt history recording**.

---

## ✨ What's New in KisaRo-Edition (vs. Upstream)

| Feature | Upstream (`daveremy/nano-banana-2-mcp`) | **KisaRo-Edition (`vertex-ai` branch)** |
| --- | --- | --- |
| **Backends & Auth** | Gemini Developer API (API key) only | **Both Vertex AI (ADC) and Gemini Developer API** |
| **Model Switching** | Fixed via `NANO_BANANA_MODEL` (restart required) | **Switch between 5 image models per call via `model` parameter (no restart)** |
| **Model Names** | Official model IDs only | **English & Japanese aliases (e.g. `Nano Banana Pro`, `ナノバナナ2`, `ばななぷろ`) with normalization** |
| **Pre-flight Validation** | Generic resolution / thinking checks | **Strict per-model checks for location, resolution, aspect ratio, thinking level, max input count & file size before calling Google** |
| **History Recording** | None | **Opt-in SQLite (`node:sqlite`) log of exact prompts, models, SDK configs, ordered inputs, output paths, and safety reason codes** |
| **Security & Context Safety** | Path validation, size cap, file-path-only mode | Retains upstream hardening and ensures **no raw SDK error bodies, auth headers, credentials, or base64 data are written to DB, output, or logs** |

### Four Key Benefits

1. **Full Vertex AI (ADC) Support**
   - Run through Google Cloud Vertex AI using Application Default Credentials (ADC) in addition to standard Google AI Studio API keys—ideal for GCP credit usage, quota management, and enterprise-grade IAM controls.
2. **Switch Between 5 Models Mid-Conversation**
   - Draft quickly with **Nano Banana 2** (`gemini-3.1-flash-image`), then refine with **Nano Banana Pro** (`gemini-3-pro-image`) at `2K`/`4K` on the very next turn using `continue_editing`—no MCP server restart needed.
3. **Natural English & Japanese Aliases**
   - Pass human-friendly names like `Nano Banana Pro`, `ナノバナナ２`, or `ばななぷろ` instead of memorizing model IDs. Spaces, case, full-width/half-width characters, and hiragana/katakana differences are normalized automatically.
4. **Complete SQLite Prompt & Safety History**
   - Automatically records the **exact final prompt text sent to the Google SDK**, resolved model, request config, ordered input/reference image paths, and saved output paths. Even when Google blocks a request and produces zero images, the prompt, inputs, and structured reason code (such as `IMAGE_SAFETY`) remain in SQLite for fast iteration.

---

## 💬 Example Workflows (Codex / Claude Code)

- **Generate with the default model and log the prompt**
  > *"Draw an anime-style illustration of a young woman smiling by a bookstore window at dusk."*
  - `generate_image` uses the default model (`gemini-3.1-flash-image`), saves the PNG, and logs the exact prompt and SDK config to SQLite (when enabled).
- **Upgrade the model on the next turn without restarting**
  > *"Refine the previous image in 2K using Nano Banana Pro."*
  - `continue_editing` automatically targets the last image and switches to `gemini-3-pro-image` at `2K` (`thinking: high`).
- **Combine multiple reference images with explicit ordering**
  > *"Edit `chara.png` using `bg.jpg` as a style reference in 16:9 with Nano Banana 2.1."*
  - `edit_image` records `chara.png` at position 1 (`target`) and `bg.jpg` at position 2 (`reference`) in SQLite, preserving exact order.
- **Inspect zero-image / blocked attempts**
  - If a prompt is blocked by Google's safety filters, the run is preserved with its prompt, input order, and structured block reason (`promptFeedback.blockReason` or `candidates[].finishReason`).

---

## 🚀 Setup

### Requirements

- **Node.js 18+** for standard image generation and editing.
- **Node.js 22.13+** if you enable optional **SQLite history recording** (`NANO_BANANA_HISTORY_DB`).
  - When `NANO_BANANA_HISTORY_DB` is unset, the server never imports `node:sqlite`, preserving full compatibility with Node.js 18+.

### 1. Clone, Build, and Run Local Tests

```powershell
git clone https://github.com/kisaroshimika/nano-banana-mcp-KisaRo-Edition.git C:\LLM\MCP\nano-banana-2-mcp
Set-Location -LiteralPath 'C:\LLM\MCP\nano-banana-2-mcp'
git branch --show-current
```

Confirm the active branch is `vertex-ai` (if not, run `git switch vertex-ai`), then install dependencies, build, and run tests (`npm.cmd` on Windows PowerShell, `npm` on macOS/Linux):

```powershell
npm.cmd ci
npm.cmd run build
npm.cmd test
```

> **Note**: `npm test` mocks Google authentication and API responses locally, exercising both Vertex AI and Gemini backends, model switching, alias resolution, and SQLite history without making network calls or incurring charges.

---

### 2A. Vertex AI with ADC (Recommended / Windows Codex Example)

Prepare an existing Google Cloud project with the Vertex AI API enabled, billing configured, and Vertex AI permissions granted to your account.

#### Configure Local ADC

Install the Google Cloud CLI and set up [local Application Default Credentials](https://docs.cloud.google.com/docs/authentication/set-up-adc-local-dev-environment) from PowerShell under the same Windows account that runs Codex:

```powershell
gcloud auth application-default login
gcloud auth application-default set-quota-project YOUR_PROJECT_ID
```

- Setting the quota project requires `serviceusage.services.use` on `YOUR_PROJECT_ID`.
- Leave `GOOGLE_APPLICATION_CREDENTIALS` unset when using `gcloud` local ADC so the SDK resolves the standard Windows ADC path.
- Keep any credential files outside the repository.

#### Register in Codex (`config.toml`)

Add the following to your Codex `config.toml` and replace `YOUR_PROJECT_ID` and paths as needed:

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
# Optional: enable SQLite history recording (requires Node.js 22.13+)
NANO_BANANA_HISTORY_DB = 'C:\LLM\_LocalTools\MCP\nano-banana-2-mcp\history\nano-banana-history.sqlite3'

[mcp_servers.nano_banana_2_vertex.tools.get_configuration_status]
approval_mode = 'approve'
```

- `env_vars = ['APPDATA']` ensures the MCP server can locate `%APPDATA%\gcloud\application_default_credentials.json` on Windows.
- Omit `NANO_BANANA_HISTORY_DB` if you do not want SQLite history recording.

---

### 2B. Gemini Developer API (API Key)

When `NANO_BANANA_BACKEND` is unset or `'gemini'`, the server uses the Gemini Developer API. Obtain an API key from [Google AI Studio](https://aistudio.google.com/apikey) and provide it via `GEMINI_API_KEY` (never commit real keys to any file in the repository).

#### Codex (`config.toml`)

Ensure `GEMINI_API_KEY` is set in your environment, then add:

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

#### Claude Code / Generic MCP Clients (Built `dist/index.js`)

To use KisaRo-Edition features, point your MCP config at the built `dist/index.js` from this repository:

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

> **Note**: `claude plugin add nano-banana-2-mcp` and `npx -y nano-banana-2-mcp` install the upstream `daveremy/nano-banana-2-mcp` release, which does not include KisaRo-Edition's Vertex AI support, per-call model switching, alias resolution, or SQLite history. Build from this repository and point to `dist/index.js` to use those features.

---

### 3. Verify Configuration

Restart your MCP client and call `get_configuration_status`. Confirm it reports:
- **Backend** (`Vertex AI` or `Gemini Developer API`)
- **Authentication / Project / Location**
- **Default model** and the list of **Supported image models** for the configured location
- **Output dir**, **Inline images**, and **SQLite history** (`enabled (configured at ...)` or `disabled`)

> **Note**: `get_configuration_status` runs completely locally using the server's built-in catalog and never makes API calls or verifies GCP project access or ADC validity. Actual permissions and billing charges apply when running image generation or editing tools. See the [Vertex AI Nano Banana 2 model reference](https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/gemini/3-1-flash-image).

---

## 🎨 Choosing a Model Per Call & Aliases

Pass `model` to `generate_image`, `edit_image`, or `continue_editing` to override the model for that single call. Omitting `model` on the next call reverts to `NANO_BANANA_MODEL` (default: `gemini-3.1-flash-image`).

### Supported Models (Built-in Catalog)

#### 1. Core Specs (Official ID, Resolutions & Thinking Levels)

| Model Name | Official ID | Resolutions | Thinking Levels (Default) |
| --- | --- | --- | --- |
| **Nano Banana 2** | `gemini-3.1-flash-image` | `512`, `1K`, `2K`, `4K` | `minimal` (default), `high` |
| **Nano Banana 2.1** | `gemini-nano-banana-2.1` | `1K`, `2K`, `4K` | `minimal`, `medium` (default), `high` |
| **Nano Banana 2 Lite** | `gemini-3.1-flash-lite-image` | `1K` | `minimal` (default), `high` |
| **Nano Banana Pro** | `gemini-3-pro-image` | `1K`, `2K`, `4K` | `high` (default) |
| **Nano Banana (original)** | `gemini-2.5-flash-image` | `1K` (fixed) | Unsupported (omit `thinking`) |

#### 2. Aspect Ratios, Input Limits & Vertex AI Locations

| Model Name | Aspect Ratios | Max Input Images / Size | Vertex AI Locations |
| --- | --- | --- | --- |
| **Nano Banana 2** | Extended (14) | 14 / 50 MB | `global`, `us`, `eu` |
| **Nano Banana 2.1** | Extended (14) | 14 / 50 MB | `global` |
| **Nano Banana 2 Lite** | Extended (14) | 14 / 50 MB | `global` |
| **Nano Banana Pro** | Extended (14) | 14 / 50 MB | `global` |
| **Nano Banana (original)** | Standard (10) | 3 / 7 MB | `global` + 13 US/EU regions* |

\* `gemini-2.5-flash-image` Vertex AI regions: `global`, `us-central1`, `us-east1`, `us-east4`, `us-east5`, `us-south1`, `us-west1`, `us-west4`, `europe-central2`, `europe-north1`, `europe-southwest1`, `europe-west1`, `europe-west4`, `europe-west8`.

- **Aspect Ratio Sets**:
  - **Standard (10)**: `1:1`, `2:3`, `3:2`, `3:4`, `4:3`, `4:5`, `5:4`, `9:16`, `16:9`, `21:9`
  - **Extended (14)**: Standard (10) + `1:4`, `4:1`, `1:8`, `8:1`

#### 3. Registered Aliases

| Model Name | Registered Aliases |
| --- | --- |
| **Nano Banana 2** | `Nano Banana 2`, `なのばなな2`, `ばなな2` |
| **Nano Banana 2.1** | `Nano Banana 2.1`, `なのばなな2.1`, `ばなな2.1` |
| **Nano Banana 2 Lite** | `Nano Banana 2 Lite`, `なのばなな2らいと`, `ばなな2らいと`, `なのばなな2lite`, `ばなな2lite` |
| **Nano Banana Pro** | `Nano Banana Pro`, `なのばななぷろ`, `ばななぷろ`, `なのばななpro`, `ばななpro` |
| **Nano Banana (original)** | `Nano Banana`, `nano banana (初代)`, `nano banana 初代`, `なのばなな`, `なのばなな初代`, `なのばなな(初代)`, `初代なのばなな`, `ばなな初代`, `初代ばなな` |

### Normalization & Pre-flight Validation Rules

- **Alias Normalization**: Before matching aliases, the server applies **Unicode NFKC normalization** (full-width to half-width), **lowercasing**, **whitespace removal**, and **katakana-to-hiragana conversion**. For example, `なのばなな２`, `ナノバナナ２`, `ばなな２`, and ` ﾅﾉﾊﾞﾅﾅ ２ ` all resolve to `gemini-3.1-flash-image`.
- **Ambiguous / Unrecognized Names**: Ambiguous or unknown names (such as `ばなな`, `最新版`, `ナノバナナスーパー`, or empty strings) fail before any API call and return the list of available models for the current location.
- **Per-Model Validation**:
  - Under **Vertex AI**, models unavailable at `GOOGLE_CLOUD_LOCATION` or unlisted in the catalog are rejected locally before any API request.
  - Unsupported `resolution`, `aspectRatio`, `thinking` (e.g., passing `thinking` to `gemini-2.5-flash-image` or `minimal` to `gemini-3-pro-image`), input image counts, or input file sizes are rejected before any API request.
  - `gemini-2.5-flash-image` omits `imageSize` from `imageConfig` (fixed 1K) and omits `thinkingConfig` when `thinking` is omitted.
- **Custom Model IDs on Gemini Developer API**: When `NANO_BANANA_BACKEND=gemini` and `NANO_BANANA_MODEL` is set to an unlisted ID, IDs ending in `-image` or `-image-preview` receive `imageConfig` (`1K`, `2K`, `4K`), and IDs matching `gemini-3.` also receive `thinkingConfig` (`minimal`, `high`).
- Official references: [Google's image model list](https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/capabilities/image-generation) · [Thinking levels](https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/thinking)

---

## 🗄️ SQLite Image History

Set `NANO_BANANA_HISTORY_DB` to an absolute file path to automatically record generation and editing runs in SQLite.

### Activation & Configuration

- **Requirement**: **Node.js 22.13 or newer** (uses built-in `node:sqlite`).
- **Enable**: Add one line to your existing MCP server environment block (e.g., `[mcp_servers.nano_banana_2_vertex.env]`) and restart your client:

  ```toml
  NANO_BANANA_HISTORY_DB = 'C:\LLM\_LocalTools\MCP\nano-banana-2-mcp\history\nano-banana-history.sqlite3'
  ```

- **Absolute Path Required**: Relative paths or root-relative Windows paths without a drive letter (e.g., `\foo.sqlite3`) are rejected before any API call.
- **Lazy Initialization**: The database (and parent directory) is created when the first validated image request is ready to execute, not during `get_configuration_status`.
- **Keep Out of Git**: Because the DB contains full prompts and local paths, keep `*.sqlite3`, `*.sqlite3-wal`, and `*.sqlite3-shm` outside version control.
- **Disable**: Remove `NANO_BANANA_HISTORY_DB` and restart your client. The existing database file remains intact on disk.

### Database Schema (4 Tables / `PRAGMA user_version = 1`)

The database uses **WAL mode** (`journal_mode = WAL`), **foreign keys enabled** (`foreign_keys = ON`), and a **`3000 ms` busy timeout**. Write transactions are kept short and never held open across Google API network calls, allowing concurrent MCP servers and external read-only viewers to operate safely. Timestamps are stored in UTC ISO 8601 format.

| Table | Row Granularity | Purpose |
| --- | --- | --- |
| `runs` | 1 MCP tool invocation | Records the invoked tool, model, exact prompt, options, and overall outcome |
| `inputs` | 1 input image | Records ordered absolute paths and MIME types for target and reference images |
| `requests` | 1 Google SDK `generateContent` call | Records per-request SDK config, HTTP status, and structured safety reason codes |
| `outputs` | 1 output image target | Records planned/saved output file paths, file sizes, and write status |

**Key Columns & Status Values**:
- **`runs`**: `id` (UUID), `tool` (`generate_image`, `edit_image`, `continue_editing`), `started_at`, `finished_at`, `status` (`running`, `success`, `partial_success`, `no_image`, `input_blocked`, `output_blocked`, `failed`), `backend`, `location`, `requested_model` (user-passed alias/ID), `model_id` (resolved ID), `prompt` (exact text sent to SDK), `requested_images`, `requested_options_json`, `error_kind` (`history_write`, `image_save`, `api_error`), `recording_incomplete`
- **`inputs`**: `run_id`, `position` (1 = main target, 2+ = reference), `role` (`target`, `reference`), `file_path` (resolved absolute path), `mime_type`
- **`requests`**: `run_id`, `position` (call sequence), `started_at`, `finished_at`, `status` (`running`, `image_received`, `no_image`, `input_blocked`, `output_blocked`, `mixed_response`, `api_error`), `config_json` (actual SDK config), `http_status`, `error_kind` (`http_error`, `sdk_error`), `block_reason` (`promptFeedback.blockReason`), `finish_reasons_json` (array of candidate `finishReason` codes)
- **`outputs`**: `run_id`, `request_position`, `position` (output sequence), `file_path` (resolved absolute path), `mime_type`, `file_size`, `status` (`writing`, `saved`, `save_failed`)

- **Never Stored**: Raw image bytes/base64, API keys, ADC file contents, tokens, authorization headers, raw upstream SDK error messages, or free-form block reason prose.
- **Safety & Zero-Image Distinction**:
  - Input-stage blocks record `promptFeedback.blockReason` (e.g., `IMAGE_SAFETY`) and mark the request/run as `input_blocked`.
  - Candidate-stage blocks record `candidates[].finishReason` (`SAFETY`, `PROHIBITED_CONTENT`, `BLOCKLIST`, `SPII`, `RECITATION`, `IMAGE_SAFETY`, `IMAGE_PROHIBITED_CONTENT`, `IMAGE_RECITATION`, `MODEL_ARMOR`). When a response mixes valid images and blocked candidates, it is recorded as `mixed_response` (run status `partial_success`).
  - Zero-image responses with normal finish reasons (e.g., text-only `STOP`) are recorded distinctly as `no_image`.

### Failure & Edge-Case Behavior

- **DB failure before an API call** (bad path, permissions, Node < 22.13, unsupported newer `user_version`, non-empty unrelated DB): Aborts before sending that billable API request. If a failure happens on request 2+ of a multi-image call, previously saved images are still returned along with the error.
- **DB failure after an API response**: Saving the received image to disk takes priority; the saved path and an incomplete-history warning (`History recording was incomplete...`) are returned. The server never retries a billable API call to fill a DB gap.
- **Image file save failure**: `outputs` reserves the planned path as `writing` beforehand and marks it `save_failed` (`runs.error_kind = 'image_save'`) if disk write fails, while preserving paths of any images saved in earlier requests.
- **Interrupted process**: Leaves the row in `running` state and never auto-replays it on startup.

---

## 🛠️ MCP Tools Reference

### Available Tools

| Tool | Description |
| --- | --- |
| `generate_image` | Generate a new image from a text prompt. |
| `edit_image` | Edit an existing image specified by `imagePath`, optionally with `referenceImages`. |
| `continue_editing` | Continue editing the last generated or edited image in the current MCP session (uses the 1st image if multiple were generated). Recorded as `continue_editing` in SQLite history. Fails if no previous image exists in the session. |
| `get_configuration_status` | Inspect backend, auth config, default model, supported models at the current location, output dir, inline image default, and SQLite history status locally without calling Google APIs. |
| `get_last_image_info` | Get the file path and file size of the last generated or edited image in the session. |

### Image Tool Parameters

| Parameter | Type | Default | Description |
| --- | --- | --- | --- |
| `prompt` | `string` | **Required** | Prompt describing the image to create or edits to apply (non-empty string required). |
| `imagePath` | `string` | **Required** (`edit_image` only) | Path to the main image to edit. |
| `referenceImages` | `string[]` | `[]` | Additional reference image paths (`edit_image` / `continue_editing`). Sent and recorded after `imagePath`. |
| `model` | `string` | `NANO_BANANA_MODEL` | Official model ID or registered alias for this call only. |
| `aspectRatio` | `string` | `"1:1"` | Output aspect ratio (must be supported by the selected model). |
| `resolution` | `string` | `"1K"` | Output resolution (`512`, `1K`, `2K`, or `4K`, depending on model). |
| `thinking` | `string` | Model default | Thinking level (`minimal`, `medium`, or `high`, depending on model; omit for `gemini-2.5-flash-image`). |
| `numberOfImages` | `number` | `1` | Clamped to `1`–`4`. In `generate_image`, makes sequential API calls and appends `-1`, `-2`, etc. to filenames (`edit_image` and `continue_editing` always perform a single API request). |
| `returnInlineImage` | `boolean` | `NANO_BANANA_INLINE_IMAGE` (`true`) | Set to `false` to return only text file paths without base64 payloads, saving context window tokens. |

### Input & Output File Rules

- **Allowed input extensions**: `.png`, `.jpg`, `.jpeg`, `.webp`.
- **Max input file size**: `50 MB` by default (`7,000,000` bytes for `gemini-2.5-flash-image`).
- **Output filenames**: `generated-<UTC timestamp>-<6-char id>[-suffix].(png|jpg)` or `edited-...` (`.jpg` for `image/jpeg`, `.png` otherwise).

---

## ⚙️ Environment Variables

| Variable | Default | Description |
| --- | --- | --- |
| `NANO_BANANA_BACKEND` | `gemini` | `gemini` selects the Gemini Developer API; `vertex` selects Vertex AI with ADC. Any other value fails. |
| `GEMINI_API_KEY` | (required for `gemini`) | Google Gemini Developer API key. |
| `GOOGLE_CLOUD_PROJECT` | (required for `vertex`) | Google Cloud project ID for Vertex AI requests. |
| `GOOGLE_CLOUD_LOCATION` | `global` | Vertex AI endpoint location (e.g., `global`, `us`, `eu`). |
| `NANO_BANANA_MODEL` | `gemini-3.1-flash-image` | Default official model ID when `model` is omitted. |
| `NANO_BANANA_OUTPUT_DIR` | `./generated_imgs` | Directory for saved images (relative to the MCP server working directory). |
| `NANO_BANANA_INLINE_IMAGE` | `true` | Default for `returnInlineImage` when omitted (only `"true"` enables inline base64). |
| `NANO_BANANA_HISTORY_DB` | Disabled | Absolute path to the SQLite history file. Enables history recording only when set. |

---

## 🧩 Claude Code Plugin, Contributing & License

- **Claude Code Plugin**: This repository includes a Claude Code plugin with a `generate-image` skill providing best-practice prompting guidance. Add your local cloned path to your Claude Code plugins configuration to use it.
- **Contributing**: See [CONTRIBUTING.md](CONTRIBUTING.md) for development setup, testing, and release workflow.
- **Attribution**: Forked and extended from [daveremy/nano-banana-2-mcp](https://github.com/daveremy/nano-banana-2-mcp), which is based on [ConechoAI/Nano-Banana-MCP](https://github.com/ConechoAI/Nano-Banana-MCP) (MIT License).
- **License**: [MIT](LICENSE)
