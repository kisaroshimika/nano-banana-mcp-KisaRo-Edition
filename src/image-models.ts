interface ImageModel {
  locations: readonly string[];
  resolutions: readonly string[];
  aspectRatios: readonly string[];
  thinkingLevels: readonly string[];
  defaultThinking?: string;
  maxInputImages: number;
  maxInputImageBytes?: number;
  fixedResolution?: boolean;
}

const standardRatios = ["1:1", "2:3", "3:2", "3:4", "4:3", "4:5", "5:4", "9:16", "16:9", "21:9"];
const extendedRatios = [...standardRatios, "1:4", "4:1", "1:8", "8:1"];
const standardResolutions = ["1K", "2K", "4K"];
const flashThinking = ["minimal", "high"];

// Vertex AI's Gemini generateContent image models and thinking levels:
// https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/capabilities/image-generation
// https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/thinking
const imageModels = new Map<string, ImageModel>([
  ["gemini-3.1-flash-image", {
    locations: ["global", "us", "eu"],
    resolutions: ["512", ...standardResolutions],
    aspectRatios: extendedRatios,
    thinkingLevels: flashThinking,
    defaultThinking: "minimal",
    maxInputImages: 14,
  }],
  ["gemini-nano-banana-2.1", {
    locations: ["global"],
    resolutions: standardResolutions,
    aspectRatios: extendedRatios,
    thinkingLevels: ["minimal", "medium", "high"],
    defaultThinking: "medium",
    maxInputImages: 14,
  }],
  ["gemini-3.1-flash-lite-image", {
    locations: ["global"],
    resolutions: ["1K"],
    aspectRatios: extendedRatios,
    thinkingLevels: flashThinking,
    defaultThinking: "minimal",
    maxInputImages: 14,
  }],
  ["gemini-3-pro-image", {
    locations: ["global"],
    resolutions: standardResolutions,
    aspectRatios: extendedRatios,
    thinkingLevels: ["high"],
    defaultThinking: "high",
    maxInputImages: 14,
  }],
  ["gemini-2.5-flash-image", {
    locations: [
      "global",
      "us-central1", "us-east1", "us-east4", "us-east5", "us-south1", "us-west1", "us-west4",
      "europe-central2", "europe-north1", "europe-southwest1", "europe-west1", "europe-west4", "europe-west8",
    ],
    resolutions: ["1K"],
    aspectRatios: standardRatios,
    thinkingLevels: [],
    maxInputImages: 3,
    maxInputImageBytes: 7_000_000,
    fixedResolution: true,
  }],
]);

export function getImageModel(modelId: string): ImageModel | undefined {
  return imageModels.get(modelId);
}

export function listImageModels(location?: string): [string, ImageModel][] {
  return [...imageModels].filter(([, model]) => location === undefined || model.locations.includes(location));
}
