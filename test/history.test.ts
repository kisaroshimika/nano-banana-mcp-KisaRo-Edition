import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { it } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

const sqlite = await import("node:sqlite").catch((error: NodeJS.ErrnoException) => {
  if (error.code !== "ERR_UNKNOWN_BUILTIN_MODULE") throw error;
  return undefined;
});
const options = { skip: sqlite ? false : "Requires node:sqlite" };
const mock = new URL("./mock-google.mjs", import.meta.url).href;
const server = fileURLToPath(new URL("../src/index.ts", import.meta.url));

async function fixture() {
  const root = path.resolve(process.env.NANO_BANANA_TEST_TMPDIR || tmpdir());
  await mkdir(root, { recursive: true });
  const directory = await mkdtemp(path.join(root, "nano-banana-history-"));
  const dbPath = path.join(directory, "history", "test.sqlite3");
  const output = path.join(directory, "images");
  const callsFile = path.join(directory, "calls.jsonl");
  const clients: Client[] = [];
  let stderr = "";
  return {
    directory, dbPath, output,
    async connect(env: Record<string, string> = {}, nodeOptions: string[] = []) {
      const client = new Client({ name: "history-test", version: "1.0.0" });
      const transport = new StdioClientTransport({
        command: process.execPath,
        args: [...nodeOptions, "--import", "tsx", "--import", mock, server],
        env: {
          NANO_BANANA_BACKEND: "vertex", GOOGLE_CLOUD_PROJECT: "test-project",
          GOOGLE_CLOUD_LOCATION: "global", GOOGLE_VERTEX_BASE_URL: "",
          NANO_BANANA_HISTORY_DB: dbPath, NANO_BANANA_OUTPUT_DIR: output, NANO_BANANA_TEST_HISTORY_CALLS: callsFile,
          ...env,
        },
        stderr: "pipe",
      });
      transport.stderr?.on("data", (chunk) => { stderr += chunk.toString(); });
      clients.push(client);
      await client.connect(transport);
      return client;
    },
    rows(sql: string, ...args: (string | number)[]) {
      const db = new sqlite!.DatabaseSync(dbPath);
      try {
        return db.prepare(sql).all(...args).map((row) => ({ ...row }));
      } finally {
        db.close();
      }
    },
    async calls() {
      const contents = await readFile(callsFile, "utf8").catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
        return "";
      });
      return contents.trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
    },
    async cleanup() {
      await Promise.all(clients.map((client) => client.close()));
      assert.doesNotMatch(stderr, /test-private-|fake-adc|fake-api-key/);
      assert.equal(path.dirname(directory), root);
      assert.match(path.basename(directory), /^nano-banana-history-/);
      await rm(directory, { recursive: true, force: true });
    },
  };
}

async function call(client: Client, name: string, args: Record<string, unknown> = {}): Promise<string> {
  const result = await client.callTool({ name, arguments: args }) as CallToolResult;
  const first = result.content[0];
  assert.equal(first.type, "text");
  return first.text;
}

it("records the exact SDK prompt and settings with inputs and files for all three tools", options, async () => {
  const f = await fixture();
  try {
    const client = await f.connect();
    assert.match(await call(client, "get_configuration_status"), /SQLite history: enabled/);
    await assert.rejects(readFile(f.dbPath), { code: "ENOENT" });
    const prompt = ' 日本語 🌸 「引用」 "quotes"\r\n@img1を@img2の画風にしてください\n';
    await call(client, "generate_image", {
      prompt, model: "ばなな２．１", resolution: "2K", numberOfImages: 2, returnInlineImage: false,
    });
    const generate = f.rows("SELECT * FROM runs WHERE tool = 'generate_image'")[0];
    const generated = f.rows("SELECT * FROM outputs WHERE run_id = ? ORDER BY request_position", generate.id as string);
    assert.equal(generate.status, "success");
    assert.equal(generate.prompt, prompt);
    assert.equal(generate.requested_model, "ばなな２．１");
    assert.equal(generate.model_id, "gemini-nano-banana-2.1");
    assert.equal(generate.requested_images, 2);
    assert.equal(generate.backend, "vertex");
    assert.equal(generate.location, "global");
    assert.deepEqual(JSON.parse(generate.requested_options_json as string), { resolution: "2K", returnInlineImage: false });
    assert.deepEqual(generated.map((row) => [row.request_position, row.position, row.status, row.file_size]),
      [[1, 1, "saved", 3], [2, 1, "saved", 3]]);
    for (const row of generated) assert.deepEqual(await readFile(row.file_path as string), Buffer.from([1, 2, 3]));

    const reference = path.join(f.directory, "参照.jpg");
    await writeFile(reference, Buffer.from([4, 5, 6]));
    await call(client, "edit_image", {
      prompt, imagePath: generated[0].file_path, referenceImages: [reference], numberOfImages: 4, model: "Nano Banana",
    });
    const edit = f.rows("SELECT * FROM runs WHERE tool = 'edit_image'")[0];
    const edited = f.rows("SELECT file_path FROM outputs WHERE run_id = ?", edit.id as string)[0];
    await call(client, "continue_editing", { prompt, referenceImages: [reference] });
    const continued = f.rows("SELECT * FROM runs WHERE tool = 'continue_editing'")[0];
    assert.equal(f.rows("SELECT id FROM runs").length, 3);
    assert.equal(edit.requested_images, 4);
    for (const [id, main] of [[edit.id, generated[0].file_path], [continued.id, edited.file_path]]) {
      assert.deepEqual(f.rows("SELECT position, role, file_path, mime_type FROM inputs WHERE run_id = ? ORDER BY position", id as string), [
        { position: 1, role: "target", file_path: main, mime_type: "image/png" },
        { position: 2, role: "reference", file_path: reference, mime_type: "image/jpeg" },
      ]);
      assert.equal(f.rows("SELECT position FROM requests WHERE run_id = ?", id as string).length, 1);
    }
    const calls = await f.calls();
    assert.equal(calls.length, 4);
    assert.ok(calls.every((row) => row.prompt === prompt));
    assert.deepEqual(calls[2].mimeTypes, ["image/png", "image/jpeg"]);
    for (const [id, config] of [[generate.id, calls[0].config], [edit.id, calls[2].config], [continued.id, calls[3].config]]) {
      const row = f.rows("SELECT config_json FROM requests WHERE run_id = ? AND position = 1", id as string)[0];
      assert.deepEqual(JSON.parse(row.config_json as string), config);
    }
    assert.deepEqual(f.rows("PRAGMA foreign_key_check"), []);
    assert.deepEqual(f.rows("PRAGMA user_version"), [{ user_version: 1 }]);
    assert.deepEqual(f.rows("PRAGMA journal_mode"), [{ journal_mode: "wal" }]);
  } finally {
    await f.cleanup();
  }
});

it("keeps zero-output histories and distinguishes safety codes, missing images, and HTTP errors", options, async () => {
  const f = await fixture();
  try {
    const client = await f.connect();
    const target = path.join(f.directory, "target.png");
    await writeFile(target, Buffer.from([1, 2, 3]));
    assert.match(await call(client, "edit_image", { prompt: "history-input-block", imagePath: target }), /blocked.*input stage/);
    assert.match(await call(client, "generate_image", { prompt: "history-output-block" }), /blocked.*response candidates/);
    assert.match(await call(client, "generate_image", { prompt: "history-no-image" }), /No image was generated/);
    await assert.rejects(call(client, "generate_image", { prompt: "history-error" }), /HTTP 403/);
    assert.deepEqual(f.rows(`
      SELECT runs.prompt, runs.status AS run_status, requests.status, block_reason, finish_reasons_json, http_status
      FROM runs JOIN requests ON runs.id = requests.run_id ORDER BY runs.prompt
    `), [
      { prompt: "history-error", run_status: "failed", status: "api_error", block_reason: null, finish_reasons_json: null, http_status: 403 },
      { prompt: "history-input-block", run_status: "input_blocked", status: "input_blocked", block_reason: "IMAGE_SAFETY", finish_reasons_json: "[]", http_status: null },
      { prompt: "history-no-image", run_status: "no_image", status: "no_image", block_reason: null, finish_reasons_json: '["STOP"]', http_status: null },
      { prompt: "history-output-block", run_status: "output_blocked", status: "output_blocked", block_reason: null, finish_reasons_json: '["IMAGE_PROHIBITED_CONTENT"]', http_status: null },
    ]);
    assert.deepEqual(f.rows("SELECT file_path FROM inputs"), [{ file_path: target }]);
    assert.equal(f.rows("SELECT * FROM outputs").length, 0);
    const dbBytes = Buffer.concat(await Promise.all(["", "-wal"].map((suffix) => readFile(f.dbPath + suffix))));
    assert.doesNotMatch(dbBytes.toString("utf8"), /test-private-|fake-adc|AQID/);
  } finally {
    await f.cleanup();
  }
});

it("records Gemini Developer API history without persisting the API key", options, async () => {
  const f = await fixture();
  try {
    const client = await f.connect({ NANO_BANANA_BACKEND: "gemini", GEMINI_API_KEY: "fake-api-key" });
    await call(client, "generate_image", { prompt: "history-gemini" });
    assert.deepEqual(f.rows("SELECT backend, location, prompt, status FROM runs"), [
      { backend: "gemini", location: null, prompt: "history-gemini", status: "success" },
    ]);
    assert.doesNotMatch((await readFile(f.dbPath + "-wal")).toString("utf8"), /fake-api-key/);
  } finally {
    await f.cleanup();
  }
});

it("records mixed candidates, multiple outputs, and images saved before a later API error", options, async () => {
  const f = await fixture();
  try {
    const client = await f.connect();
    assert.match(await call(client, "generate_image", { prompt: "history-mixed" }), /blocked.*response candidates/);
    await call(client, "generate_image", { prompt: "history-multiple-outputs" });
    assert.match(await call(client, "generate_image", { prompt: "history-partial", numberOfImages: 3 }), /\.png.*[\s\S]*HTTP 403/);
    const mixed = f.rows("SELECT id, status FROM runs WHERE prompt = 'history-mixed'")[0];
    assert.equal(mixed.status, "partial_success");
    assert.deepEqual(f.rows("SELECT status, finish_reasons_json FROM requests WHERE run_id = ?", mixed.id as string),
      [{ status: "mixed_response", finish_reasons_json: '["STOP","IMAGE_SAFETY"]' }]);
    const partial = f.rows("SELECT id, status, error_kind FROM runs WHERE prompt = 'history-partial'")[0];
    assert.equal(partial.status, "partial_success");
    assert.equal(partial.error_kind, "api_error");
    assert.deepEqual(f.rows("SELECT status FROM requests WHERE run_id = ? ORDER BY position", partial.id as string),
      [{ status: "image_received" }, { status: "api_error" }]);
    assert.equal((await f.calls()).length, 4);
    assert.equal((await readdir(f.output)).length, 4);
    assert.deepEqual(f.rows(`SELECT outputs.position FROM outputs JOIN runs ON runs.id = outputs.run_id
      WHERE runs.prompt = 'history-multiple-outputs' ORDER BY outputs.position`), [{ position: 1 }, { position: 2 }]);
  } finally {
    await f.cleanup();
  }
});

it("creates no history when disabled and stops before SDK calls if the DB cannot be opened", options, async () => {
  const f = await fixture();
  try {
    const disabled = await f.connect({ NANO_BANANA_HISTORY_DB: "" }, ["--no-experimental-sqlite"]);
    assert.match(await call(disabled, "get_configuration_status"), /SQLite history: disabled/);
    await call(disabled, "generate_image", { prompt: "history-disabled" });
    await assert.rejects(readFile(f.dbPath), { code: "ENOENT" });
    const invalidPath = await f.connect({ NANO_BANANA_HISTORY_DB: "relative.sqlite3" });
    await assert.rejects(call(invalidPath, "generate_image", { prompt: "history-relative" }), /absolute SQLite file path/);
    const isDirectory = await f.connect({ NANO_BANANA_HISTORY_DB: f.directory });
    await assert.rejects(call(isDirectory, "generate_image", { prompt: "history-unwritable" }), /No image request was sent/);
    const noSqlite = await f.connect({}, ["--no-experimental-sqlite"]);
    await assert.rejects(call(noSqlite, "generate_image", { prompt: "history-runtime" }), /SQLite history requires Node.js.*No image request was sent/);
    await mkdir(path.dirname(f.dbPath));
    const db = new sqlite!.DatabaseSync(f.dbPath);
    db.exec("PRAGMA user_version = 999");
    db.close();
    const future = await f.connect();
    await assert.rejects(call(future, "generate_image", { prompt: "history-newer-schema" }), /No image request was sent/);
    assert.deepEqual(f.rows("PRAGMA user_version"), [{ user_version: 999 }]);
    assert.equal((await f.calls()).length, 1);
  } finally {
    await f.cleanup();
  }
});

it("retains known image results across DB write errors without submitting another request", options, async () => {
  for (const prompt of ["history-post-db-error", "history-second-db-error"]) {
    const f = await fixture();
    try {
      const client = await f.connect();
      const post = prompt === "history-post-db-error";
      const response = await call(client, "generate_image", { prompt, numberOfImages: post ? 1 : 2 });
      assert.match(response, post ? /History recording was incomplete/ : /This image request was not sent/);
      assert.match(response, /\.png/);
      assert.equal((await readdir(f.output)).length, 1);
      assert.equal((await f.calls()).length, 1);
      assert.deepEqual(f.rows("SELECT status, error_kind, recording_incomplete FROM runs"), [post
        ? { status: "success", error_kind: null, recording_incomplete: 1 }
        : { status: "partial_success", error_kind: "history_write", recording_incomplete: 0 }]);
    } finally {
      await f.cleanup();
    }
  }
});

it("reports an output write failure and keeps the planned path", options, async () => {
  const f = await fixture();
  try {
    await writeFile(f.output, "This is a file instead of an output directory.");
    const client = await f.connect();
    await assert.rejects(call(client, "generate_image", { prompt: "history-save-error" }), /Could not save an output image/);
    const rows = f.rows("SELECT status, file_path, file_size FROM outputs");
    assert.equal(rows.length, 1);
    assert.equal(rows[0].status, "save_failed");
    assert.equal(path.dirname(rows[0].file_path as string), f.output);
    assert.equal(rows[0].file_size, null);
    assert.deepEqual(f.rows("SELECT status, error_kind FROM runs"), [{ status: "failed", error_kind: "image_save" }]);
    assert.equal((await f.calls()).length, 1);
  } finally {
    await f.cleanup();
  }
});

it("keeps separate runs across concurrent MCP processes and never replays an interrupted request", options, async () => {
  const f = await fixture();
  try {
    const first = await f.connect();
    const second = await f.connect();
    await Promise.all([
      call(first, "generate_image", { prompt: "history-concurrent-one" }),
      call(second, "generate_image", { prompt: "history-concurrent-two" }),
    ]);
    const controller = new AbortController();
    const interrupted = first.callTool(
      { name: "generate_image", arguments: { prompt: "history-interrupted" } },
      undefined,
      { signal: controller.signal, timeout: 5_000 },
    ).catch(() => undefined);
    for (let i = 0; i < 100 && (await f.calls()).length < 3; i++) await delay(25);
    assert.equal((await f.calls()).length, 3);
    controller.abort();
    await interrupted;
    await first.close();
    const restarted = await f.connect();
    await call(restarted, "get_configuration_status");
    await call(restarted, "generate_image", { prompt: "history-after-restart" });
    const rows = f.rows("SELECT id, status, prompt FROM runs");
    assert.equal(new Set(rows.map((row) => row.id)).size, 4);
    assert.equal(rows.filter((row) => row.status === "success").length, 3);
    assert.equal(rows.find((row) => row.prompt === "history-interrupted")?.status, "running");
    assert.equal((await f.calls()).filter((call) => call.prompt === "history-interrupted").length, 1);
  } finally {
    await f.cleanup();
  }
});
