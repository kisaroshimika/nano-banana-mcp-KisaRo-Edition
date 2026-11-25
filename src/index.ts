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
import type { Candidate, ContentListUnion, GenerateContentConfig, Part } from "@google/genai";
import fs from "fs/promises";
import path from "path";
import type { HistoryInput, HistoryRun, HistoryStore, ImageResponseStatus, RunErrorKind, RunStatus } from "./history.js";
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

type ImageTool = "generate_image" | "edit_image" | "continue_editing";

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
  private historyStore?: Promise<HistoryStore>;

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

  private async startHistory(
    tool: ImageTool,
    args: Record<string, unknown>,
    prompt: string,
    params: ImageParams,
    inputs: readonly HistoryInput[],
  ): Promise<HistoryRun | undefined> {
    const dbPath = process.env.NANO_BANANA_HISTORY_DB?.trim();
    if (!dbPath) return;
    if (!path.isAbsolute(dbPath) || (process.platform === "win32" && path.parse(dbPath).root.length === 1)) {
      throw new McpError(ErrorCode.InvalidRequest, "Set NANO_BANANA_HISTORY_DB to an absolute SQLite file path.");
    }
    try {
      this.historyStore ??= import("./history.js")
        .then(({ openHistory }) => openHistory(path.normalize(dbPath)))
        .catch((error: unknown) => {
          this.historyStore = undefined;
          throw error;
        });
      const store = await this.historyStore;
      const backend = getBackend();
      return store.startRun({
        tool,
        backend,
        location: backend === "vertex" ? getVertexLocation() : undefined,
        requestedModel: typeof args.model === "string" ? args.model : undefined,
        modelId: params.modelId,
        prompt,
        requestedImages: typeof args.numberOfImages === "number" && Number.isFinite(args.numberOfImages)
          ? args.numberOfImages : params.numberOfImages,
        requestedOptions: JSON.stringify({
          aspectRatio: typeof args.aspectRatio === "string" ? args.aspectRatio : undefined,
          resolution: typeof args.resolution === "string" ? args.resolution : undefined,
          thinking: typeof args.thinking === "string" ? args.thinking : undefined,
          returnInlineImage: typeof args.returnInlineImage === "boolean" ? args.returnInlineImage : undefined,
        }),
        inputs,
      });
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === "ERR_UNKNOWN_BUILTIN_MODULE") {
        throw new McpError(ErrorCode.InternalError, "SQLite history requires Node.js 22.13 or newer. No image request was sent.");
      }
      throw new McpError(ErrorCode.InternalError,
        "Could not initialize or write image history. Check NANO_BANANA_HISTORY_DB, file permissions, and schema version. No image request was sent.");
    }
  }

  private async callGemini(
    genAI: GoogleGenAI,
    contents: ContentListUnion,
    modelId: string,
    config: GenerateContentConfig,
    history: HistoryRun | undefined,
    position: number,
  ) {
    try {
      return await genAI.models.generateContent({ model: modelId, contents, config });
    } catch (error) {
      // SDK errors may contain headers, credential paths, or upstream response bodies.
      const status = error instanceof ApiError && Number.isInteger(error.status) ? error.status : null;
      history?.recordApiError(position, status);
      const hint = genAI.vertexai
        ? "Check ADC, project access, and model availability."
        : "Check the Gemini API key and model availability.";
      throw new McpError(ErrorCode.InternalError, `Image request failed${status === null ? "" : ` (HTTP ${status})`}. ${hint}`);
    }
  }

  // -------------------------------------------------------------------------
  // Response building
  // -------------------------------------------------------------------------

  private buildResponse(
    savedImages: SavedImage[],
    returnInlineImage: boolean,
    warnings: string[],
  ): CallToolResult {
    const content: Array<{ type: string; text?: string; data?: string; mimeType?: string }> = [];

    // Text summary
    const lines = savedImages.map((img) => `${img.filePath} (${formatBytes(img.fileSize)})`);
    const target = savedImages.length === 1 ? "this image" : "the first image";
    lines.push(`Use continue_editing to refine ${target}.`);
    lines.push(...warnings);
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
    const args = request.params.arguments ?? {};
    const prompt = args.prompt;
    if (typeof prompt !== "string" || !prompt) throw new McpError(ErrorCode.InvalidParams, "prompt is required");
    return this.runImageRequests("generate_image", args, prompt, prompt, this.extractImageParams(args), []);
  }

  // -------------------------------------------------------------------------
  // Tools: edit_image
  // -------------------------------------------------------------------------

  private async editImage(request: CallToolRequest): Promise<CallToolResult> {
    const args = request.params.arguments ?? {};
    const imagePath = args.imagePath as string;
    const prompt = args.prompt;
    const referenceImages = (args.referenceImages as string[]) || [];

    if (!imagePath) throw new McpError(ErrorCode.InvalidParams, "imagePath is required");
    if (typeof prompt !== "string" || !prompt) throw new McpError(ErrorCode.InvalidParams, "prompt is required");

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
    const inputs = allPaths.map((p) => ({ filePath: path.resolve(p), mimeType: extensionToMime(path.extname(p).toLowerCase()) }));
    for (const { filePath, mimeType } of inputs) {
      const data = await fs.readFile(filePath);
      parts.push({
        inlineData: {
          data: data.toString("base64"),
          mimeType,
        },
      });
    }
    parts.push({ text: prompt });

    const tool = request.params.name === "continue_editing" ? "continue_editing" : "edit_image";
    return this.runImageRequests(tool, args, prompt, [{ role: "user", parts }], params, inputs);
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
    const historyPath = process.env.NANO_BANANA_HISTORY_DB?.trim();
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
      `SQLite history: ${historyPath ? `enabled (configured at ${historyPath})` : "disabled"}`,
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

  private async runImageRequests(
    tool: ImageTool,
    args: Record<string, unknown>,
    prompt: string,
    contents: ContentListUnion,
    params: ImageParams,
    inputs: readonly HistoryInput[],
  ): Promise<CallToolResult> {
    const genAI = this.initGenAI();
    const { modelId, aspectRatio, imageSize, thinkingLevel, returnInlineImage } = params;
    const config: GenerateContentConfig = {
      responseModalities: [Modality.IMAGE],
      ...(isImageModel(modelId) && { imageConfig: { aspectRatio, imageSize } }),
      ...(thinkingLevel && { thinkingConfig: { thinkingLevel } }),
    };
    const history = await this.startHistory(tool, args, prompt, params, inputs);
    const generate = tool === "generate_image";
    // Only generate_image repeats the API request for numberOfImages.
    const requestCount = generate ? params.numberOfImages : 1;
    const saved: SavedImage[] = [];
    const responseStatuses: ImageResponseStatus[] = [];
    let failure: McpError | undefined;
    let errorKind: RunErrorKind | undefined;

    for (let position = 1; position <= requestCount; position++) {
      try {
        errorKind = "history_write";
        history?.startRequest(position, JSON.stringify(config));
        errorKind = "api_error";
        const response = await this.callGemini(genAI, contents, modelId, config, history, position);
        const recorded = history?.recordResponse(position, response);
        if (recorded) responseStatuses.push(recorded.status);
        errorKind = "image_save";
        const suffix = requestCount > 1 ? `-${position}` : "";
        await this.saveResponseImages(recorded?.candidates ?? response.candidates ?? [], generate ? "generated" : "edited",
          suffix, saved, history, position);
        errorKind = undefined;
      } catch (error) {
        if (!history) throw error;
        if (error instanceof McpError) {
          failure = error;
        } else {
          const message = errorKind === "history_write"
            ? "Could not record image history. Check the SQLite database. This image request was not sent."
            : "Could not save an output image. Check the image output directory.";
          failure = new McpError(ErrorCode.InternalError, message);
        }
        break;
      }
    }

    const inputBlocked = responseStatuses.includes("input_blocked");
    const outputBlocked = responseStatuses.includes("output_blocked") || responseStatuses.includes("mixed_response");
    const issues = failure || responseStatuses.some((status) => status !== "image_received");
    let status: RunStatus = "no_image";
    if (saved.length) status = issues ? "partial_success" : "success";
    else if (failure) status = "failed";
    else if (inputBlocked) status = "input_blocked";
    else if (outputBlocked) status = "output_blocked";
    history?.finish(status, failure ? errorKind : undefined);

    const warnings = [
      ...(inputBlocked ? ["Google blocked an image request at the input stage."] : []),
      ...(outputBlocked ? ["Google blocked one or more response candidates."] : []),
    ];
    const historyWarning = history?.warning;
    if (historyWarning) warnings.push(historyWarning);
    if (failure && !saved.length) {
      if (!warnings.length) throw failure;
      throw new McpError(failure.code, [failure.message, ...warnings].join("\n"));
    }
    if (!saved.length) {
      const noImage = generate ? "No image was generated." : "No edited image was produced.";
      const message = inputBlocked || outputBlocked ? noImage : `${noImage} Try ${generate ? "rephrasing your prompt" : "a different prompt"}.`;
      return { content: [{ type: "text", text: [message, ...warnings].join("\n") }] };
    }
    if (failure) warnings.push(failure.message);
    this.lastImagePath = saved[0].filePath;
    return this.buildResponse(saved, returnInlineImage, warnings);
  }

  private async saveResponseImages(
    candidates: Candidate[],
    prefix: string,
    suffix: string,
    saved: SavedImage[],
    history: HistoryRun | undefined,
    requestPosition: number,
  ): Promise<void> {
    let position = 0;
    for (const candidate of candidates) {
      for (const part of candidate.content?.parts ?? []) {
        const base64 = part.inlineData?.data;
        if (!base64) continue;
        const mimeType = part.inlineData?.mimeType || "image/png";
        const dir = getOutputDir();
        const name = `${prefix}-${timestamp()}-${randomId()}${suffix}${mimeToExtension(mimeType)}`;
        const filePath = path.join(dir, name);
        position++;
        const reserved = history?.reserveOutput(requestPosition, position, filePath, mimeType);
        const buffer = Buffer.from(base64, "base64");
        try {
          await fs.mkdir(dir, { recursive: true });
          await fs.writeFile(filePath, buffer);
        } catch (error) {
          if (reserved) history?.finishOutput(requestPosition, position, null);
          throw error;
        }
        if (reserved) history?.finishOutput(requestPosition, position, buffer.length);
        saved.push({ filePath, fileSize: buffer.length, base64, mimeType });
      }
    }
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
