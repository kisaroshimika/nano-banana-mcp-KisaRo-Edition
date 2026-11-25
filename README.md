# nano-banana-2-mcp

[日本語 README](README.ja.md)

MCP server for generating and editing images with **Nano Banana 2** (`gemini-3.1-flash-image`).

A fork/rewrite of [ConechoAI/Nano-Banana-MCP](https://github.com/ConechoAI/Nano-Banana-MCP) with:

- **Nano Banana 2 model** — better text rendering, thinking modes, resolution control
- **Resolution control** — 1K, 2K, 4K
- **Aspect ratio** — any ratio the API supports (1:1, 16:9, 9:16, 4:3, etc.)
- **Thinking modes** — minimal or high
- **Multiple images** — generate 1–4 variations per call
- **File-path-only mode** — no inline base64, fixes context window overflow in Claude Code
- **Security hardening** — path validation, file size caps, no plaintext API key storage

## Setup

### 1. Get a Gemini API key

Get one from [Google AI Studio](https://aistudio.google.com/apikey).

### 2. Install

**Via Claude Code plugin (recommended):**

```bash
claude plugin add nano-banana-2-mcp
```

**Or manually via npx** — add to your Claude Code MCP settings:

```json
{
  "mcpServers": {
    "nano-banana-2": {
      "command": "npx",
      "args": ["-y", "nano-banana-2-mcp"],
      "env": {
        "GEMINI_API_KEY": "your-api-key-here"
      }
    }
  }
}
```

**Or from source** for development:

```bash
git clone https://github.com/daveremy/nano-banana-2-mcp.git
cd nano-banana-2-mcp
npm install
npm run build
```

Then point your MCP config at `dist/index.js`:

```json
{
  "mcpServers": {
    "nano-banana-2": {
      "command": "node",
      "args": ["/path/to/nano-banana-2-mcp/dist/index.js"],
      "env": {
        "GEMINI_API_KEY": "your-api-key-here"
      }
    }
  }
}
```

### 3. Restart Claude Code

The tools will be available after restart.

### Vertex AI with ADC on Windows (Codex)

Use an existing Google Cloud project with the Vertex AI API enabled, billing configured, and permission to use Vertex AI. Install the Google Cloud CLI and set up [local Application Default Credentials](https://docs.cloud.google.com/docs/authentication/set-up-adc-local-dev-environment) from PowerShell under the same Windows account that runs Codex:

```powershell
gcloud auth application-default login
gcloud auth application-default set-quota-project YOUR_PROJECT_ID
```

Setting the quota project in local ADC requires `serviceusage.services.use` on that project. For credentials created by `gcloud`, leave `GOOGLE_APPLICATION_CREDENTIALS` unset so ADC can use its standard Windows location. Keep credential files outside the repository.

Run `npm ci` and `npm run build` in the cloned `vertex-ai` checkout. Add the following to your Codex `config.toml` and replace the project ID and paths as needed. The image tools ask for approval in Codex.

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

Restart Codex and call `get_configuration_status` to check that the server reports Vertex AI, your project, `global`, and the [Nano Banana 2 model ID](https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/gemini/3-1-flash-image). This check runs locally and does not validate ADC or project access. `npm test` exercises both backends with mocked credentials and responses.

## Tools

### `generate_image`

Generate a new image from a text prompt.

| Parameter | Type | Default | Description |
|-----------|------|---------|-------------|
| `prompt` | string | (required) | Text prompt for the image |
| `model` | string | `NANO_BANANA_MODEL` | Optional official model ID or registered alias for this call |
| `aspectRatio` | string | `"1:1"` | Aspect ratio (e.g. "16:9", "9:16") |
| `resolution` | string | `"1K"` | Model-dependent: `512`, `1K`, `2K`, or `4K` |
| `thinking` | string | Model default | Model-dependent: `minimal`, `medium`, or `high` |
| `numberOfImages` | number | `1` | 1–4 |
| `returnInlineImage` | boolean | `true` | If false, return only file path |

### `edit_image`

Edit an existing image file.

Same parameters as `generate_image`, plus:

| Parameter | Type | Description |
|-----------|------|-------------|
| `imagePath` | string | (required) Path to the image to edit |
| `referenceImages` | string[] | Optional additional reference images |

### `continue_editing`

Continue editing the last generated/edited image. Same parameters as `edit_image` minus `imagePath` (uses the last image automatically).

### `get_configuration_status`

Check the backend, authentication settings, default model, supported model overrides, and output settings locally.

### `get_last_image_info`

Get path and size of the last generated image.

## Environment Variables

| Variable | Default | Description |
|----------|---------|-------------|
| `NANO_BANANA_BACKEND` | `gemini` | `gemini` selects the Gemini Developer API and `vertex` selects Vertex AI with ADC |
| `GEMINI_API_KEY` | (required in `gemini`) | Google Gemini API key |
| `GOOGLE_CLOUD_PROJECT` | (required in `vertex`) | Google Cloud project ID for Vertex AI requests |
| `GOOGLE_CLOUD_LOCATION` | `global` | Vertex AI endpoint location |
| `NANO_BANANA_MODEL` | `gemini-3.1-flash-image` | Model ID override for either backend |
| `NANO_BANANA_OUTPUT_DIR` | `./generated_imgs` | Image save directory |
| `NANO_BANANA_INLINE_IMAGE` | `true` | Default for `returnInlineImage` |
| `NANO_BANANA_HISTORY_DB` | Disabled | Absolute SQLite file path for optional image history |

## SQLite image history

With Node.js 22.13 or newer, add the following line to the existing `[mcp_servers.nano_banana_2_vertex.env]` section in Codex's `config.toml`, then restart Codex.

```toml
NANO_BANANA_HISTORY_DB = 'C:\LLM\_LocalTools\MCP\nano-banana-2-mcp\history\nano-banana-history.sqlite3'
```

`get_configuration_status` reports the configured path. The server creates the database when the first validated image request is ready to run. The database records the exact prompt, model, request settings, ordered input paths, and saved output paths. It also keeps zero-image requests and any structured safety reason codes Google provides. Keep the database outside version control because it contains prompts and local paths.

If SQLite cannot record the request, the server stops before that API call. If a history write fails after the API returns, the server still tries to save the image and reports any incomplete history. Remove the variable and restart Codex to disable recording. The existing database stays on disk.

## Choosing a model per call

Pass `model` to `generate_image`, `edit_image`, or `continue_editing`. For example, `{"prompt":"Refine the lettering","model":"Nano Banana Pro","resolution":"2K"}` edits the last image when passed to `continue_editing`. Omitting `model` on the next call uses `NANO_BANANA_MODEL` again.

| Model name | Official ID | Resolutions | Thinking levels |
| --- | --- | --- | --- |
| Nano Banana 2 | `gemini-3.1-flash-image` | `512`, `1K`, `2K`, `4K` | `minimal`, `high` |
| Nano Banana 2.1 | `gemini-nano-banana-2.1` | `1K`, `2K`, `4K` | `minimal`, `medium`, `high` |
| Nano Banana 2 Lite | `gemini-3.1-flash-lite-image` | `1K` | `minimal`, `high` |
| Nano Banana Pro | `gemini-3-pro-image` | `1K`, `2K`, `4K` | `high` |
| Nano Banana (original) | `gemini-2.5-flash-image` | `1K` (fixed) | Omit `thinking` |

Use `Nano Banana` for the original model. Registered Japanese aliases such as `なのばなな２`, `ナノバナナ２`, and `ばなな２` resolve to Nano Banana 2. The server normalizes spaces, letter case, character width, and hiragana/katakana before matching aliases. An unrecognized name returns the available names and IDs before any image request.

All five are available at Vertex AI's `global` endpoint. The server checks the documented location, resolution, aspect ratio, thinking level, and edit image count before calling Google. `get_configuration_status` uses the server's built-in catalog and does not test whether your project can access a model. [Google's image model list](https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/capabilities/image-generation) · [Thinking levels](https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/thinking)

## Claude Code Plugin

This repo includes a Claude Code plugin with a `generate-image` skill that provides best-practice prompting guidance. Install via `claude plugin add nano-banana-2-mcp` or add the repo path to your Claude Code plugins config.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for development setup, testing, and release process.

## Attribution

Based on [ConechoAI/Nano-Banana-MCP](https://github.com/ConechoAI/Nano-Banana-MCP) (MIT License).

## License

MIT
