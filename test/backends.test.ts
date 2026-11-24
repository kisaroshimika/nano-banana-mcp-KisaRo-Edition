import assert from "node:assert/strict";
import { mkdtemp, readdir, rmdir, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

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
      assert.match(status, /Model: gemini-3\.1-flash-image/);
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
