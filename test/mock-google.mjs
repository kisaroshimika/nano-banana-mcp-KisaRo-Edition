import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const sdkRequire = createRequire(require.resolve("@google/genai"));
const { GoogleAuth } = sdkRequire("google-auth-library");

GoogleAuth.prototype.getRequestHeaders = async () => new Headers({ authorization: "Bearer fake-adc" });

globalThis.fetch = async (url, request) => {
  const headers = new Headers(request.headers);
  const { contents, generationConfig } = JSON.parse(request.body);
  const { role, parts } = contents[0];
  try {
    assert.equal(request.method, "POST");
    if (process.env.NANO_BANANA_BACKEND === "vertex") {
      assert.equal(url, "https://aiplatform.googleapis.com/v1/projects/test-project/locations/global/publishers/google/models/gemini-3.1-flash-image:generateContent");
      assert.equal(headers.get("authorization"), "Bearer fake-adc");
      assert.equal(headers.has("x-goog-api-key"), false);
    } else {
      assert.equal(url, "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-image:generateContent");
      assert.equal(headers.has("authorization"), false);
      assert.equal(headers.get("x-goog-api-key"), "fake-api-key");
    }
    assert.equal(role, "user");
    assert.deepEqual(generationConfig.responseModalities, ["IMAGE"]);
    assert.deepEqual(generationConfig.imageConfig, { imageSize: "1K", aspectRatio: "1:1" });
    const prompt = parts.at(-1).text;
    assert.equal(generationConfig.thinkingConfig.thinkingLevel, prompt === "edit" ? "HIGH" : "MINIMAL");
    if (prompt === "edit" || prompt === "continue") {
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
