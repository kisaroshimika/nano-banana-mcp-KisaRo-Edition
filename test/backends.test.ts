import assert from "node:assert/strict";
import { mkdtemp, readdir, rmdir, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { resolveImageModelId } from "../src/image-models.js";

const mock = new URL("./mock-google.mjs", import.meta.url).href;
const server = fileURLToPath(new URL("../src/index.ts", import.meta.url));

function startServer(env: Record<string, string>) {
  return new StdioClientTransport({
    command: process.execPath,
    args: ["--import", "tsx", "--import", mock, server],
    env: { GOOGLE_VERTEX_BASE_URL: "", GOOGLE_GEMINI_BASE_URL: "", ...env },
    stderr: "pipe",
  });
}

for (const backend of ["vertex", "gemini"] as const) {
  it(`serves image tools through ${backend} without contacting Google`, async () => {
    const output = await mkdtemp(path.join(tmpdir(), "nano-banana-test-"));
    const client = new Client({ name: "backend-test", version: "1.0.0" });
    const transport = startServer({
      NANO_BANANA_BACKEND: backend === "vertex" ? "vertex" : "",
      GOOGLE_GENAI_USE_VERTEXAI: "true",
      GOOGLE_CLOUD_PROJECT: "test-project",
      GOOGLE_CLOUD_LOCATION: "",
      GEMINI_API_KEY: "fake-api-key",
      NANO_BANANA_OUTPUT_DIR: output,
    });
    let stderr = "";
    transport.stderr?.on("data", (data) => { stderr += data.toString(); });
    const protocolErrors: Error[] = [];
    client.onerror = (error) => protocolErrors.push(error);
    try {
      await client.connect(transport);
      const { tools } = await client.listTools();
      assert.deepEqual(tools.map((tool) => tool.name), [
        "generate_image", "edit_image", "continue_editing", "get_configuration_status", "get_last_image_info",
      ]);
      const status = JSON.stringify(await client.callTool({ name: "get_configuration_status" }));
      assert.match(status, /Default model: gemini-3\.1-flash-image/);
      assert.doesNotMatch(status, /fake-(api-key|adc)/);
      if (backend === "vertex") {
        assert.match(status, /Vertex AI.*test-project.*Location: global.*ADC, not verified/);
      } else {
        assert.match(status, /Gemini Developer API.*API key: configured/);
      }

      const generated = await client.callTool({ name: "generate_image", arguments: { prompt: "generate" } });
      assert.match(JSON.stringify(generated), /generated-.*"data":"AQID"/);
      const [filename] = await readdir(output);
      const edited = await client.callTool({
        name: "edit_image",
        arguments: { imagePath: path.join(output, filename), prompt: "edit", thinking: "high" },
      });
      assert.match(JSON.stringify(edited), /edited-.*"data":"AQID"/);
      const continued = await client.callTool({ name: "continue_editing", arguments: { prompt: "continue" } });
      assert.match(JSON.stringify(continued), /edited-.*"data":"AQID"/);
      assert.equal((await readdir(output)).length, 3);
      await assert.rejects(client.callTool({ name: "generate_image", arguments: { prompt: "fail" } }), (error: Error) => {
        assert.match(error.message, /Image request failed \(HTTP 403\)/);
        assert.doesNotMatch(error.message + stderr, /sensitive-upstream-error|fake-(api-key|adc)/);
        return true;
      });
      assert.deepEqual(protocolErrors, []);
    } catch (error) {
      assert.fail(`${error}\n${stderr}`);
    } finally {
      await client.close();
      for (const filename of await readdir(output)) await unlink(path.join(output, filename));
      await rmdir(output);
    }
  });
}

it("reports a missing Vertex project before attempting an image request", async () => {
  const client = new Client({ name: "missing-project-test", version: "1.0.0" });
  try {
    await client.connect(startServer({ NANO_BANANA_BACKEND: "vertex", GOOGLE_CLOUD_PROJECT: " " }));
    const status = await client.callTool({ name: "get_configuration_status" });
    assert.match(JSON.stringify(status), /NOT configured.*GOOGLE_CLOUD_PROJECT/);
    await assert.rejects(
      client.callTool({ name: "generate_image", arguments: { prompt: "generate" } }),
      /Set GOOGLE_CLOUD_PROJECT/,
    );
  } finally {
    await client.close();
  }
});

it("resolves registered model aliases and rejects ambiguous names", () => {
  for (const [id, aliases] of [
    ["gemini-2.5-flash-image", ["Nano Banana", "Ｎａｎｏ Ｂａｎａｎａ（初代）", "初代ナノバナナ"]],
    ["gemini-3-pro-image", ["Nano Banana Pro", "ナノバナナＰｒｏ", "ばななぷろ"]],
    ["gemini-3.1-flash-image", ["Nano Banana 2", "なのばなな２", "ナノバナナ２", "ばなな２", " ﾅﾉﾊﾞﾅﾅ ２ "]],
    ["gemini-3.1-flash-lite-image", ["Nano Banana 2 Lite", "ナノバナナ２ライト"]],
    ["gemini-nano-banana-2.1", ["Nano Banana 2.1", "ばなな２．１"]],
  ] as const) {
    for (const alias of [id, ...aliases]) assert.equal(resolveImageModelId(alias), id, alias);
  }
  for (const value of ["ばなな", "最新版", "ナノバナナスーパー", "ばなな２．１１", " "]) {
    assert.equal(resolveImageModelId(value), undefined, value);
  }
});

it("switches Vertex image models by alias or ID and validates model-specific settings", async () => {
  const output = await mkdtemp(path.join(tmpdir(), "nano-banana-models-"));
  const client = new Client({ name: "model-switch-test", version: "1.0.0" });
  const transport = startServer({
    NANO_BANANA_BACKEND: "vertex",
    GOOGLE_CLOUD_PROJECT: "test-project",
    GOOGLE_CLOUD_LOCATION: "global",
    NANO_BANANA_MODEL: "gemini-3.1-flash-lite-image",
    NANO_BANANA_OUTPUT_DIR: output,
  });
  let stderr = "";
  transport.stderr?.on("data", (data) => { stderr += data.toString(); });
  try {
    await client.connect(transport);
    const { tools } = await client.listTools();
    for (const name of ["generate_image", "edit_image", "continue_editing"]) {
      const schema = tools.find((tool) => tool.name === name)?.inputSchema;
      assert.ok(schema?.properties?.model);
      assert.ok(!schema.required?.includes("model"));
    }
    const status = JSON.stringify(await client.callTool({ name: "get_configuration_status" }));
    assert.match(status, /Default model: gemini-3\.1-flash-lite-image/);
    assert.match(status, /Nano Banana 2\.1 \(gemini-nano-banana-2\.1\) \| Resolution: 1K, 2K, 4K \| Thinking: minimal, medium, high/);

    await client.callTool({
      name: "generate_image",
      arguments: { prompt: "switch-generate", model: "ばなな２．１", resolution: "2K", aspectRatio: "1:8" },
    });
    const [filename] = await readdir(output);
    const imagePath = path.join(output, filename);
    await client.callTool({
      name: "edit_image",
      arguments: { prompt: "switch-edit", imagePath, model: "ナノバナナＰｒｏ", resolution: "4K" },
    });
    await client.callTool({
      name: "continue_editing",
      arguments: { prompt: "switch-continue", model: "Nano Banana（初代）" },
    });
    await client.callTool({ name: "continue_editing", arguments: { prompt: "switch-default" } });
    await client.callTool({
      name: "generate_image",
      arguments: { prompt: "switch-small", model: "gemini-3.1-flash-image", resolution: "512" },
    });

    await assert.rejects(client.callTool({
      name: "generate_image", arguments: { prompt: "invalid", model: "gemini-3.1-pro" },
    }), /Unsupported image model/);
    await assert.rejects(client.callTool({
      name: "generate_image", arguments: { prompt: "invalid", model: "ナノバナナスーパー" },
    }), /Unsupported image model.*Nano Banana 2 \(gemini-3\.1-flash-image\).*Nano Banana Pro \(gemini-3-pro-image\)/);
    await assert.rejects(client.callTool({
      name: "generate_image", arguments: { prompt: "invalid", model: "" },
    }), /Unsupported image model/);
    await assert.rejects(client.callTool({
      name: "generate_image", arguments: { prompt: "invalid", resolution: "2K" },
    }), /Unsupported resolution.*Use: 1K/);
    await assert.rejects(client.callTool({
      name: "continue_editing",
      arguments: { prompt: "invalid", model: "gemini-3-pro-image", thinking: "minimal" },
    }), /Unsupported thinking level.*Use: high/);
    await assert.rejects(client.callTool({
      name: "generate_image", arguments: { prompt: "invalid", model: "gemini-2.5-flash-image", aspectRatio: "1:8" },
    }), /Unsupported aspect ratio/);
    await assert.rejects(client.callTool({
      name: "edit_image",
      arguments: { prompt: "invalid", imagePath, model: "gemini-2.5-flash-image", referenceImages: [imagePath, imagePath, imagePath] },
    }), /accepts at most 3 input images/);
    assert.equal((await readdir(output)).length, 5);
    assert.equal(stderr, "");
  } catch (error) {
    assert.fail(`${error}\n${stderr}`);
  } finally {
    await client.close();
    for (const filename of await readdir(output)) await unlink(path.join(output, filename));
    await rmdir(output);
  }
});

it("filters the Vertex catalog by location and rejects an unavailable default", async () => {
  const client = new Client({ name: "model-location-test", version: "1.0.0" });
  try {
    await client.connect(startServer({
      NANO_BANANA_BACKEND: "vertex",
      NANO_BANANA_MODEL: "gemini-3-pro-image",
      GOOGLE_CLOUD_PROJECT: "test-project",
      GOOGLE_CLOUD_LOCATION: "us",
    }));
    const status = JSON.stringify(await client.callTool({ name: "get_configuration_status" }));
    assert.match(status, /Default model is unavailable/);
    assert.match(status, /- Nano Banana 2 \(gemini-3\.1-flash-image\)/);
    assert.doesNotMatch(status, /- Nano Banana Pro/);
    await assert.rejects(client.callTool({
      name: "generate_image", arguments: { prompt: "invalid" },
    }), /gemini-3-pro-image is unavailable at Vertex AI location us/);
    await assert.rejects(client.callTool({
      name: "generate_image", arguments: { prompt: "invalid", model: "Nano Banana Pro" },
    }), /gemini-3-pro-image is unavailable at Vertex AI location us/);
  } finally {
    await client.close();
  }
});
