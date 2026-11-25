import assert from "node:assert/strict";
import { appendFileSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const sdkRequire = createRequire(require.resolve("@google/genai"));
const { GoogleAuth } = sdkRequire("google-auth-library");

GoogleAuth.prototype.getRequestHeaders = async () => new Headers({ authorization: "Bearer fake-adc" });

const modelRequests = {
  "switch-generate": { model: "gemini-nano-banana-2.1", size: "2K", ratio: "1:8", thinking: "MEDIUM" },
  "switch-edit": { model: "gemini-3-pro-image", size: "4K", thinking: "HIGH", edit: true },
  "switch-continue": { model: "gemini-2.5-flash-image", edit: true },
  "switch-default": { model: "gemini-3.1-flash-lite-image", size: "1K", thinking: "MINIMAL", edit: true },
  "switch-small": { model: "gemini-3.1-flash-image", size: "512", thinking: "MINIMAL" },
};

function imageCandidate() {
  return { finishReason: "STOP", content: { parts: [{ inlineData: { mimeType: "image/png", data: "AQID" } }] } };
}

const historyCalls = new Map();

async function mockHistoryResponse(prompt, parts, config) {
  appendFileSync(process.env.NANO_BANANA_TEST_HISTORY_CALLS, JSON.stringify({
    prompt, mimeTypes: parts.slice(0, -1).map((part) => part.inlineData.mimeType), config,
  }) + "\n");
  const count = (historyCalls.get(prompt) ?? 0) + 1;
  historyCalls.set(prompt, count);
  if (prompt === "history-input-block") {
    return Response.json({ promptFeedback: { blockReason: "IMAGE_SAFETY", blockReasonMessage: "test-private-block-message" } });
  }
  if (prompt === "history-output-block") {
    return Response.json({ candidates: [{ finishReason: "IMAGE_PROHIBITED_CONTENT" }] });
  }
  if (prompt === "history-no-image") {
    return Response.json({ candidates: [{ finishReason: "STOP", content: { parts: [{ text: "test-private-response" }] } }] });
  }
  if (prompt === "history-error" || (prompt === "history-partial" && count === 2)) {
    return Response.json({ error: { message: "test-private-api-error" } }, { status: 403 });
  }
  if (prompt === "history-mixed") {
    return Response.json({ candidates: [imageCandidate(), { finishReason: "IMAGE_SAFETY" }] });
  }
  if (prompt === "history-multiple-outputs") {
    return Response.json({ candidates: [imageCandidate(), imageCandidate()] });
  }
  if (prompt === "history-interrupted") return new Promise(() => {});
  if (prompt === "history-post-db-error" || prompt === "history-second-db-error") {
    const { DatabaseSync } = await import("node:sqlite");
    const db = new DatabaseSync(process.env.NANO_BANANA_HISTORY_DB);
    if (prompt === "history-post-db-error") {
      db.exec(`CREATE TRIGGER deny_output BEFORE INSERT ON outputs BEGIN SELECT RAISE(ABORT, 'test-private-db-error'); END;`);
    } else {
      db.exec(`CREATE TRIGGER deny_second BEFORE INSERT ON requests WHEN NEW.position > 1
        BEGIN SELECT RAISE(ABORT, 'test-private-db-error'); END;`);
    }
    db.close();
  }
  return Response.json({ candidates: [imageCandidate()] });
}

globalThis.fetch = async (url, request) => {
  const headers = new Headers(request.headers);
  const { contents, generationConfig } = JSON.parse(request.body);
  const { role, parts } = contents[0];
  const prompt = parts.at(-1).text;
  if (process.env.NANO_BANANA_TEST_HISTORY_CALLS) {
    return mockHistoryResponse(prompt, parts, generationConfig);
  }
  const expected = modelRequests[prompt] ?? {
    model: "gemini-3.1-flash-image",
    size: "1K",
    thinking: prompt === "edit" ? "HIGH" : "MINIMAL",
    edit: prompt === "edit" || prompt === "continue",
  };
  try {
    assert.equal(request.method, "POST");
    if (process.env.NANO_BANANA_BACKEND === "vertex") {
      assert.equal(url, `https://aiplatform.googleapis.com/v1/projects/test-project/locations/global/publishers/google/models/${expected.model}:generateContent`);
      assert.equal(headers.get("authorization"), "Bearer fake-adc");
      assert.equal(headers.has("x-goog-api-key"), false);
    } else {
      assert.equal(url, "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-image:generateContent");
      assert.equal(headers.has("authorization"), false);
      assert.equal(headers.get("x-goog-api-key"), "fake-api-key");
    }
    assert.equal(role, "user");
    assert.deepEqual(generationConfig.responseModalities, ["IMAGE"]);
    const imageConfig = { aspectRatio: expected.ratio ?? "1:1" };
    if (expected.size) imageConfig.imageSize = expected.size;
    assert.deepEqual(generationConfig.imageConfig, imageConfig);
    assert.deepEqual(generationConfig.thinkingConfig, expected.thinking ? { thinkingLevel: expected.thinking } : undefined);
    if (expected.edit) {
      assert.equal(parts[0].inlineData.mimeType, "image/png");
      assert.equal(parts[0].inlineData.data, "AQID");
    } else {
      assert.equal(parts.length, 1);
    }
  } catch (error) {
    // Make failed wire assertions visible even though server errors are sanitized.
    console.error(error);
    throw error;
  }

  if (parts.at(-1).text === "fail") {
    return Response.json({ error: { message: "sensitive-upstream-error" } }, { status: 403 });
  }
  return Response.json({ candidates: [{ content: { parts: [{ inlineData: { mimeType: "image/png", data: "AQID" } }] } }] });
};
