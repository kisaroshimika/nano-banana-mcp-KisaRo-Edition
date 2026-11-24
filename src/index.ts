#!/usr/bin/env node

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  Tool,
  CallToolRequest,
  CallToolResult,
  ErrorCode,
  McpError,
} from "@modelcontextprotocol/sdk/types.js";
import { ApiError, GoogleGenAI, Modality, ThinkingLevel } from "@google/genai";
import type { ContentListUnion, GenerateContentConfig, Part } from "@google/genai";
import fs from "fs/promises";
import path from "path";
import { getImageModel, listImageModels, resolveImageModelId } from "./image-models.js";
import { VERSION } from "./version.js";

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const DEFAULT_MODEL = "gemini-3.1-flash-image";
const IMAGE_MODEL_PATTERN = /-image(-preview)?$/;
const GEMINI_3X_PATTERN = /gemini-3\./;

const LEGACY_RESOLUTIONS = ["1K", "2K", "4K"];
const LEGACY_THINKING = ["minimal", "high"];
const THINKING_LEVELS = new Map([
  ["minimal", ThinkingLevel.MINIMAL],
  ["medium", ThinkingLevel.MEDIUM],
  ["high", ThinkingLevel.HIGH],
]);
const ALLOWED_IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".webp"]);
const MAX_IMAGE_FILE_SIZE = 50 * 1024 * 1024; // 50 MB
const MAX_NUMBER_OF_IMAGES = 4;

interface SavedImage {
  filePath: string;
  fileSize: number;
  base64: string;
  mimeType: string;
}

interface ImageParams {
  modelId: string;
  aspectRatio: string;
  imageSize?: string;
  thinkingLevel?: ThinkingLevel;
  numberOfImages: number;
  returnInlineImage: boolean;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function getDefaultModelId(): string {
  return process.env.NANO_BANANA_MODEL || DEFAULT_MODEL;
}

function getBackend(): "gemini" | "vertex" {
  const backend = process.env.NANO_BANANA_BACKEND || "gemini";
  if (backend === "gemini" || backend === "vertex") return backend;
  throw new McpError(ErrorCode.InvalidRequest, "NANO_BANANA_BACKEND must be gemini or vertex.");
}

function getVertexProject(): string {
  return process.env.GOOGLE_CLOUD_PROJECT?.trim() || "";
}

function getVertexLocation(): string {
  return process.env.GOOGLE_CLOUD_LOCATION?.trim() || "global";
}

function isImageModel(modelId: string): boolean {
  return getImageModel(modelId) !== undefined || IMAGE_MODEL_PATTERN.test(modelId);
}

function supportsThinking(modelId: string): boolean {
  return isImageModel(modelId) && GEMINI_3X_PATTERN.test(modelId);
}

function getOutputDir(): string {
  return process.env.NANO_BANANA_OUTPUT_DIR || path.join(process.cwd(), "generated_imgs");
}

function resolveInlineImage(perCall: boolean | undefined): boolean {
  if (perCall !== undefined) return perCall;
  const env = process.env.NANO_BANANA_INLINE_IMAGE;
  if (env !== undefined) return env === "true";
  return true; // default
}

function extensionToMime(ext: string): string {
  if (ext === ".webp") return "image/webp";
  if (ext === ".png") return "image/png";
  return "image/jpeg";
}

function mimeToExtension(mime: string): string {
  return mime === "image/jpeg" ? ".jpg" : ".png";
}

function randomId(): string {
  return Math.random().toString(36).slice(2, 8);
}

function timestamp(): string {
  return new Date().toISOString().replace(/[:.]/g, "-");
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

async function validateImagePath(filePath: string, maxFileSize: number): Promise<void> {
  const ext = path.extname(filePath).toLowerCase();
  if (!ALLOWED_IMAGE_EXTENSIONS.has(ext)) {
    throw new McpError(
      ErrorCode.InvalidParams,
      `Invalid image extension "${ext}". Allowed: ${[...ALLOWED_IMAGE_EXTENSIONS].join(", ")}`,
    );
  }

  let stat;
  try {
    stat = await fs.stat(filePath);
  } catch {
    throw new McpError(ErrorCode.InvalidParams, `File not found: ${filePath}`);
  }

  if (!stat.isFile()) {
    throw new McpError(ErrorCode.InvalidParams, `Not a file: ${filePath}`);
  }

  if (stat.size > maxFileSize) {
    throw new McpError(
      ErrorCode.InvalidParams,
      `File too large (${formatBytes(stat.size)}). Max: ${formatBytes(maxFileSize)}`,
    );
  }
}

// ---------------------------------------------------------------------------
// Common image generation parameters (shared schema)
// ---------------------------------------------------------------------------

const imageParamProperties = {
  model: {
    type: "string" as const,
    description: "Image model for this call. Accepts an official ID or an English or Japanese alias (e.g. Nano Banana Pro, ナノバナナ２, ばなな２). Pass the user's model name here. If it is unrecognized, ask the user to choose from the returned options. Omit only when the user did not request a model.",
  },
  aspectRatio: {
    type: "string" as const,
    description: "Aspect ratio (e.g. 1:1, 16:9, 9:16). Supported ratios depend on the model.",
    default: "1:1",
  },
  resolution: {
    type: "string" as const,
    description: "Image resolution: 512, 1K, 2K, or 4K, depending on the model.",
    default: "1K",
  },
  thinking: {
    type: "string" as const,
    description: "Thinking level: minimal, medium, or high, depending on the model. Omit to use the model's default.",
  },
  numberOfImages: {
    type: "number" as const,
    description: "Number of images to generate (1–4). Multiple images saved with sequential suffixes.",
    default: 1,
  },
  returnInlineImage: {
    type: "boolean" as const,
    description: "If false, return only file path (no base64). Saves context window space.",
  },
};

// ---------------------------------------------------------------------------
// Server
// ---------------------------------------------------------------------------

class NanoBanana2MCP {
  private server: Server;
  private genAI: GoogleGenAI | null = null;
  private lastImagePath: string | null = null;

  constructor() {
    this.server = new Server(
      { name: "nano-banana-2", version: VERSION },
      { capabilities: { tools: {} } },
    );
    this.setupHandlers();
  }

  // -------------------------------------------------------------------------
  // Init
  // -------------------------------------------------------------------------

  private initGenAI(): GoogleGenAI {
    if (this.genAI) return this.genAI;
    if (getBackend() === "vertex") {
      const project = getVertexProject();
      if (!project) {
        throw new McpError(ErrorCode.InvalidRequest, "Set GOOGLE_CLOUD_PROJECT for the Vertex AI backend.");
      }
      // Explicit project and location take precedence over inherited API keys in the Node SDK.
      this.genAI = new GoogleGenAI({ vertexai: true, project, location: getVertexLocation(), apiVersion: "v1" });
      return this.genAI;
    }

    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      throw new McpError(
        ErrorCode.InvalidRequest,
        "GEMINI_API_KEY environment variable is required. Set it in your MCP server config.",
      );
    }
    this.genAI = new GoogleGenAI({ vertexai: false, apiKey });
    return this.genAI;
  }

  // -------------------------------------------------------------------------
  // Tool definitions
  // -------------------------------------------------------------------------

  private setupHandlers(): void {
    this.server.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: [
        {
          name: "generate_image",
          description:
            "Generate a NEW image from text prompt. Use this ONLY when creating a completely new image, not when modifying an existing one.",
          inputSchema: {
            type: "object",
            properties: {
              prompt: {
                type: "string",
                description: "Text prompt describing the NEW image to create from scratch",
              },
              ...imageParamProperties,
            },
            required: ["prompt"],
          },
        },
        {
          name: "edit_image",
          description:
            "Edit a SPECIFIC existing image file, optionally using additional reference images. Use this when you have the exact file path of an image to modify.",
          inputSchema: {
            type: "object",
            properties: {
              imagePath: {
                type: "string",
                description: "Full file path to the main image file to edit",
              },
              prompt: {
                type: "string",
                description: "Text describing the modifications to make to the existing image",
              },
              referenceImages: {
                type: "array",
                items: { type: "string" },
                description: "Optional array of file paths to additional reference images",
              },
              ...imageParamProperties,
            },
            required: ["imagePath", "prompt"],
          },
        },
        {
          name: "continue_editing",
          description:
            "Continue editing the LAST image that was generated or edited in this session, optionally using additional reference images.",
          inputSchema: {
            type: "object",
            properties: {
              prompt: {
                type: "string",
                description: "Text describing the modifications to the last image",
              },
              referenceImages: {
                type: "array",
                items: { type: "string" },
                description: "Optional array of file paths to additional reference images",
              },
              ...imageParamProperties,
            },
            required: ["prompt"],
          },
        },
        {
          name: "get_configuration_status",
          description: "Check the backend, authentication settings, default model, and supported image models without making an API request",
          inputSchema: { type: "object", properties: {}, additionalProperties: false },
        },
        {
          name: "get_last_image_info",
          description: "Get information about the last generated/edited image in this session",
          inputSchema: { type: "object", properties: {}, additionalProperties: false },
        },
      ] as Tool[],
    }));

    this.server.setRequestHandler(
      CallToolRequestSchema,
      async (request: CallToolRequest): Promise<CallToolResult> => {
        try {
          switch (request.params.name) {
            case "generate_image":
              return await this.generateImage(request);
            case "edit_image":
              return await this.editImage(request);
            case "continue_editing":
              return await this.continueEditing(request);
            case "get_configuration_status":
              return this.getConfigurationStatus();
            case "get_last_image_info":
              return await this.getLastImageInfo();
            default:
              throw new McpError(ErrorCode.MethodNotFound, `Unknown tool: ${request.params.name}`);
          }
        } catch (error) {
          if (error instanceof McpError) throw error;
          throw new McpError(
            ErrorCode.InternalError,
            "Tool execution failed.",
          );
        }
      },
    );
  }

  // -------------------------------------------------------------------------
  // Parameter extraction
  // -------------------------------------------------------------------------

  private extractImageParams(args: Record<string, unknown>): ImageParams {
    const location = getBackend() === "vertex" ? getVertexLocation() : undefined;
    if (args.model !== undefined && typeof args.model !== "string") {
      throw new McpError(ErrorCode.InvalidParams, "model must be an image model alias or ID string.");
    }
    const modelId = args.model === undefined ? getDefaultModelId() : resolveImageModelId(args.model);
    if (modelId === undefined) {
      const choices = listImageModels(location).map(([id, model]) => `${model.name} (${id})`).join(", ");
      const hint = choices ? `Choose a model: ${choices}.` : "No image models are available at the configured location.";
      throw new McpError(ErrorCode.InvalidParams, `Unsupported image model. ${hint}`);
    }
    const model = getImageModel(modelId);
    if (!model && location !== undefined) {
      throw new McpError(ErrorCode.InvalidParams, "Unsupported image model. See get_configuration_status for supported model IDs.");
    }
    if (location !== undefined && !model?.locations.includes(location)) {
      throw new McpError(ErrorCode.InvalidParams, `${modelId} is unavailable at Vertex AI location ${location}.`);
    }

    const aspectRatio = (args.aspectRatio === undefined ? "1:1" : args.aspectRatio) as string;
    const resolution = (args.resolution === undefined ? "1K" : args.resolution) as string;
    const defaultThinking = model ? model.defaultThinking : "minimal";
    const thinking = (args.thinking === undefined ? defaultThinking : args.thinking) as string | undefined;
    const raw = Math.round(Number(args.numberOfImages) || 1);
    const numberOfImages = Math.min(Math.max(raw, 1), MAX_NUMBER_OF_IMAGES);
    const returnInlineImage = resolveInlineImage(
      args.returnInlineImage === undefined ? undefined : Boolean(args.returnInlineImage),
    );

    const supportedResolutions = model?.resolutions ?? LEGACY_RESOLUTIONS;
    if (!supportedResolutions.includes(resolution)) {
      throw new McpError(ErrorCode.InvalidParams, `Unsupported resolution for ${modelId}. Use: ${supportedResolutions.join(", ")}.`);
    }
    if (model && !model.aspectRatios.includes(aspectRatio)) {
      throw new McpError(ErrorCode.InvalidParams, `Unsupported aspect ratio for ${modelId}. Use: ${model.aspectRatios.join(", ")}.`);
    }
    const supportedThinking = model?.thinkingLevels ?? LEGACY_THINKING;
    if (thinking !== undefined && !supportedThinking.includes(thinking)) {
      const hint = supportedThinking.length ? `Use: ${supportedThinking.join(", ")}.` : "Omit the thinking argument.";
      throw new McpError(ErrorCode.InvalidParams, `Unsupported thinking level for ${modelId}. ${hint}`);
    }
    const thinkingLevel = thinking && (model || supportsThinking(modelId)) ? THINKING_LEVELS.get(thinking) : undefined;

    return {
      modelId,
      aspectRatio,
      imageSize: model?.fixedResolution ? undefined : resolution,
      thinkingLevel,
      numberOfImages,
      returnInlineImage,
    };
  }

  // -------------------------------------------------------------------------
  // Gemini API call
  // -------------------------------------------------------------------------

  private async callGemini(
    contents: ContentListUnion,
    params: ImageParams,
  ) {
    const genAI = this.initGenAI();
    const { modelId, aspectRatio, imageSize, thinkingLevel } = params;
    const config: GenerateContentConfig = {
      responseModalities: [Modality.IMAGE],
      ...(isImageModel(modelId) && { imageConfig: { aspectRatio, imageSize } }),
      ...(thinkingLevel && { thinkingConfig: { thinkingLevel } }),
    };

    try {
      return await genAI.models.generateContent({ model: modelId, contents, config });
    } catch (error) {
      // SDK errors may contain headers, credential paths, or upstream response bodies.
      const status = error instanceof ApiError && Number.isInteger(error.status) ? ` (HTTP ${error.status})` : "";
      const hint = genAI.vertexai
        ? "Check ADC, project access, and model availability."
        : "Check the Gemini API key and model availability.";
      throw new McpError(ErrorCode.InternalError, `Image request failed${status}. ${hint}`);
    }
  }

  // -------------------------------------------------------------------------
  // Image saving
  // -------------------------------------------------------------------------

  private async ensureOutputDir(): Promise<string> {
    const dir = getOutputDir();
    await fs.mkdir(dir, { recursive: true });
    return dir;
  }

  private async saveImage(
    base64Data: string,
    mimeType: string,
    prefix: string,
    suffix?: string,
  ): Promise<{ filePath: string; fileSize: number }> {
    const dir = await this.ensureOutputDir();
    const ext = mimeToExtension(mimeType);
    const name = `${prefix}-${timestamp()}-${randomId()}${suffix || ""}${ext}`;
    const filePath = path.join(dir, name);
    const buffer = Buffer.from(base64Data, "base64");
    await fs.writeFile(filePath, buffer);
    return { filePath, fileSize: buffer.length };
  }

  // -------------------------------------------------------------------------
  // Response building
  // -------------------------------------------------------------------------

  private buildResponse(
    savedImages: SavedImage[],
    returnInlineImage: boolean,
  ): CallToolResult {
    const content: Array<{ type: string; text?: string; data?: string; mimeType?: string }> = [];

    // Text summary
    const lines = savedImages.map((img) => `${img.filePath} (${formatBytes(img.fileSize)})`);
    const target = savedImages.length === 1 ? "this image" : "the first image";
    lines.push(`Use continue_editing to refine ${target}.`);
    content.push({ type: "text", text: lines.join("\n") });

    // Inline images (if enabled)
    if (returnInlineImage) {
      for (const img of savedImages) {
        content.push({
          type: "image",
          data: img.base64,
          mimeType: img.mimeType,
        });
      }
    }

    return { content } as CallToolResult;
  }

  // -------------------------------------------------------------------------
  // Tools: generate_image
  // -------------------------------------------------------------------------

  private async generateImage(request: CallToolRequest): Promise<CallToolResult> {
    const args = request.params.arguments as Record<string, unknown>;
    const prompt = args.prompt as string;
    if (!prompt) throw new McpError(ErrorCode.InvalidParams, "prompt is required");

    const params = this.extractImageParams(args);

    // Make multiple API calls for numberOfImages > 1 (API doesn't support batch)
    const allSaved: SavedImage[] = [];
    for (let i = 0; i < params.numberOfImages; i++) {
      const response = await this.callGemini(prompt, params);
      const suffix = params.numberOfImages > 1 ? `-${i + 1}` : "";
      const saved = await this.processResponseSingle(response, "generated", suffix);
      allSaved.push(...saved);
    }

    if (allSaved.length === 0) {
      return { content: [{ type: "text", text: "No image was generated. Try rephrasing your prompt." }] };
    }

    this.lastImagePath = allSaved[0].filePath;
    return this.buildResponse(allSaved, params.returnInlineImage);
  }

  // -------------------------------------------------------------------------
  // Tools: edit_image
  // -------------------------------------------------------------------------

  private async editImage(request: CallToolRequest): Promise<CallToolResult> {
    const args = request.params.arguments as Record<string, unknown>;
    const imagePath = args.imagePath as string;
    const prompt = args.prompt as string;
    const referenceImages = (args.referenceImages as string[]) || [];

    if (!imagePath) throw new McpError(ErrorCode.InvalidParams, "imagePath is required");
    if (!prompt) throw new McpError(ErrorCode.InvalidParams, "prompt is required");

    const params = this.extractImageParams(args);
    const model = getImageModel(params.modelId);
    const allPaths = [imagePath, ...referenceImages];
    if (model && allPaths.length > model.maxInputImages) {
      throw new McpError(ErrorCode.InvalidParams, `${params.modelId} accepts at most ${model.maxInputImages} input images, including the image to edit.`);
    }
    const maxFileSize = model?.maxInputImageBytes ?? MAX_IMAGE_FILE_SIZE;
    for (const p of allPaths) {
      await validateImagePath(p, maxFileSize);
    }

    // Build parts: images first, then text prompt
    const parts: Part[] = [];
    for (const p of allPaths) {
      const data = await fs.readFile(p);
      const mime = extensionToMime(path.extname(p).toLowerCase());
      parts.push({
        inlineData: {
          data: data.toString("base64"),
          mimeType: mime,
        },
      });
    }
    parts.push({ text: prompt });

    const response = await this.callGemini([{ role: "user", parts }], params);

    const saved = await this.processResponseSingle(response, "edited", "");
    if (saved.length === 0) {
      return { content: [{ type: "text", text: "No edited image was produced. Try a different prompt." }] };
    }

    this.lastImagePath = saved[0].filePath;
    return this.buildResponse(saved, params.returnInlineImage);
  }

  // -------------------------------------------------------------------------
  // Tools: continue_editing
  // -------------------------------------------------------------------------

  private async continueEditing(request: CallToolRequest): Promise<CallToolResult> {
    if (!this.lastImagePath) {
      throw new McpError(
        ErrorCode.InvalidRequest,
        "No previous image in this session. Use generate_image or edit_image first.",
      );
    }

    const args = request.params.arguments as Record<string, unknown>;
    // Delegate to editImage with lastImagePath
    const editArgs = { ...args, imagePath: this.lastImagePath };
    const editRequest = {
      ...request,
      params: { ...request.params, arguments: editArgs },
    } as CallToolRequest;

    return this.editImage(editRequest);
  }

  // -------------------------------------------------------------------------
  // Tools: get_configuration_status
  // -------------------------------------------------------------------------

  private getConfigurationStatus(): CallToolResult {
    const backend = getBackend();
    const modelId = getDefaultModelId();
    const defaultModel = getImageModel(modelId);
    const models = listImageModels(backend === "vertex" ? getVertexLocation() : undefined);
    const authSettings = backend === "vertex"
      ? [
          `Project: ${getVertexProject() || "NOT configured — set GOOGLE_CLOUD_PROJECT in MCP server env"}`,
          `Location: ${getVertexLocation()}`,
          "Authentication: Application Default Credentials (ADC, not verified)",
        ]
      : [`API key: ${process.env.GEMINI_API_KEY ? "configured" : "NOT configured — set GEMINI_API_KEY in MCP server env"}`];
    const lines = [
      `Backend: ${backend === "vertex" ? "Vertex AI" : "Gemini Developer API"}`,
      ...authSettings,
      `Default model: ${modelId}${defaultModel ? ` (${defaultModel.name})` : ""}`,
      ...(backend === "vertex" && !models.some(([id]) => id === modelId)
        ? ["Default model is unavailable at the configured location. Set NANO_BANANA_MODEL or pass a supported model."]
        : []),
      "Supported image models for model overrides (project access not verified):",
      ...models.map(([id, model]) =>
        `- ${model.name} (${id}) | Resolution: ${model.resolutions.join(", ")} | Thinking: ${model.thinkingLevels.join(", ") || "unsupported"}`),
      ...(models.length ? [] : ["- None at the configured location."]),
      `Output dir: ${getOutputDir()}`,
      `Inline images: ${resolveInlineImage(undefined)}`,
    ];
    return { content: [{ type: "text", text: lines.join("\n") }] };
  }

  // -------------------------------------------------------------------------
  // Tools: get_last_image_info
  // -------------------------------------------------------------------------

  private async getLastImageInfo(): Promise<CallToolResult> {
    if (!this.lastImagePath) {
      return { content: [{ type: "text", text: "No image generated in this session yet." }] };
    }

    try {
      const stat = await fs.stat(this.lastImagePath);
      return {
        content: [
          {
            type: "text",
            text: `Last image: ${this.lastImagePath}\nSize: ${formatBytes(stat.size)}`,
          },
        ],
      };
    } catch {
      return {
        content: [
          {
            type: "text",
            text: `Last image path recorded: ${this.lastImagePath}\n(File may have been moved or deleted)`,
          },
        ],
      };
    }
  }

  // -------------------------------------------------------------------------
  // Process Gemini response → saved images
  // -------------------------------------------------------------------------

  private async processResponseSingle(
    response: Awaited<ReturnType<GoogleGenAI["models"]["generateContent"]>>,
    prefix: string,
    suffix: string,
  ): Promise<SavedImage[]> {
    const candidates = response.candidates || [];
    const saved: SavedImage[] = [];

    for (const candidate of candidates) {
      const parts = candidate.content?.parts || [];
      for (const part of parts) {
        if (part.inlineData?.data) {
          const mimeType = part.inlineData.mimeType || "image/png";
          const { filePath, fileSize } = await this.saveImage(
            part.inlineData.data,
            mimeType,
            prefix,
            suffix,
          );
          saved.push({
            filePath,
            fileSize,
            base64: part.inlineData.data,
            mimeType,
          });
        }
      }
    }

    return saved;
  }

  // -------------------------------------------------------------------------
  // Run
  // -------------------------------------------------------------------------

  public async run(): Promise<void> {
    const transport = new StdioServerTransport();
    await this.server.connect(transport);
  }
}

const server = new NanoBanana2MCP();
// The Gen AI SDK emits a debug message on stdout when project settings override an API key.
console.debug = console.error;
server.run().catch(() => {
  console.error("Could not start the Nano Banana 2 MCP server.");
  process.exitCode = 1;
});
