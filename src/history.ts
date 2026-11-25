import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { BlockedReason, FinishReason } from "@google/genai";
import type { GenerateContentResponse } from "@google/genai";
import { DatabaseSync } from "node:sqlite";

const SCHEMA_VERSION = 1;
const SCHEMA = `
  CREATE TABLE runs (
    id TEXT PRIMARY KEY,
    tool TEXT NOT NULL,
    started_at TEXT NOT NULL,
    finished_at TEXT,
    status TEXT NOT NULL,
    backend TEXT NOT NULL,
    location TEXT,
    requested_model TEXT,
    model_id TEXT NOT NULL,
    prompt TEXT NOT NULL,
    requested_images INTEGER NOT NULL,
    requested_options_json TEXT NOT NULL,
    error_kind TEXT,
    recording_incomplete INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE inputs (
    run_id TEXT NOT NULL REFERENCES runs(id),
    position INTEGER NOT NULL,
    role TEXT NOT NULL,
    file_path TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    PRIMARY KEY (run_id, position)
  );
  CREATE TABLE requests (
    run_id TEXT NOT NULL REFERENCES runs(id),
    position INTEGER NOT NULL,
    started_at TEXT NOT NULL,
    finished_at TEXT,
    status TEXT NOT NULL,
    config_json TEXT NOT NULL,
    http_status INTEGER,
    error_kind TEXT,
    block_reason TEXT,
    finish_reasons_json TEXT,
    PRIMARY KEY (run_id, position)
  );
  CREATE TABLE outputs (
    run_id TEXT NOT NULL,
    request_position INTEGER NOT NULL,
    position INTEGER NOT NULL,
    file_path TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    file_size INTEGER,
    status TEXT NOT NULL,
    PRIMARY KEY (run_id, request_position, position),
    FOREIGN KEY (run_id, request_position) REFERENCES requests(run_id, position)
  );
  CREATE INDEX runs_started_at ON runs(started_at);
  CREATE INDEX outputs_file_path ON outputs(file_path);
`;

export interface HistoryInput {
  filePath: string;
  mimeType: string;
}

interface RunDetails {
  tool: "generate_image" | "edit_image" | "continue_editing";
  backend: "gemini" | "vertex";
  location?: string;
  requestedModel?: string;
  modelId: string;
  prompt: string;
  requestedImages: number;
  requestedOptions: string;
  inputs: readonly HistoryInput[];
}

export type ImageResponseStatus = "image_received" | "no_image" | "input_blocked" | "output_blocked" | "mixed_response";
export type RunStatus = "success" | "partial_success" | "no_image" | "input_blocked" | "output_blocked" | "failed";
export type RunErrorKind = "history_write" | "image_save" | "api_error";

const inputReasons = new Set(Object.values(BlockedReason));
const finishReasons = new Set(Object.values(FinishReason));
const blockedFinishReasons = new Set([
  FinishReason.SAFETY, FinishReason.PROHIBITED_CONTENT, FinishReason.BLOCKLIST, FinishReason.SPII,
  FinishReason.RECITATION, FinishReason.IMAGE_SAFETY, FinishReason.IMAGE_PROHIBITED_CONTENT,
  FinishReason.IMAGE_RECITATION, "MODEL_ARMOR",
]);

function now(): string {
  return new Date().toISOString();
}

function transaction(db: DatabaseSync, write: () => void): void {
  db.exec("BEGIN IMMEDIATE");
  try {
    write();
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export async function openHistory(dbPath: string): Promise<HistoryStore> {
  await mkdir(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  try {
    db.exec("PRAGMA busy_timeout = 3000; PRAGMA foreign_keys = ON;");
    const schemaVersion = db.prepare("PRAGMA user_version");
    const initialVersion = schemaVersion.get()?.user_version;
    if (initialVersion !== 0 && initialVersion !== SCHEMA_VERSION) throw new Error("Unsupported history schema version");
    db.exec("PRAGMA journal_mode = WAL;");
    transaction(db, () => {
      const version = schemaVersion.get()?.user_version;
      if (version === SCHEMA_VERSION) return;
      if (version !== 0) throw new Error("Unsupported history schema version");
      if (db.prepare("SELECT 1 FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' LIMIT 1").get()) {
        throw new Error("Not an empty history database");
      }
      db.exec(SCHEMA);
      db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
    });
    return new HistoryStore(db);
  } catch (error) {
    db.close();
    throw error;
  }
}

export class HistoryStore {
  constructor(private readonly db: DatabaseSync) {}

  startRun(details: RunDetails): HistoryRun {
    const id = randomUUID();
    transaction(this.db, () => {
      this.db.prepare(`
        INSERT INTO runs (id, tool, started_at, status, backend, location, requested_model, model_id, prompt,
                          requested_images, requested_options_json)
        VALUES (?, ?, ?, 'running', ?, ?, ?, ?, ?, ?, ?)
      `).run(id, details.tool, now(), details.backend, details.location ?? null, details.requestedModel ?? null,
        details.modelId, details.prompt, details.requestedImages, details.requestedOptions);
      const input = this.db.prepare(
        "INSERT INTO inputs (run_id, position, role, file_path, mime_type) VALUES (?, ?, ?, ?, ?)",
      );
      details.inputs.forEach(({ filePath, mimeType }, index) => {
        input.run(id, index + 1, index === 0 ? "target" : "reference", filePath, mimeType);
      });
    });
    return new HistoryRun(this.db, id);
  }
}

export class HistoryRun {
  private writeFailed = false;

  constructor(private readonly db: DatabaseSync, private readonly id: string) {}

  get warning(): string | undefined {
    if (this.writeFailed) return `History recording was incomplete for run ${this.id}. Check the SQLite history database.`;
  }

  // A request must be recorded before making a potentially billable SDK call.
  startRequest(position: number, configJson: string): void {
    this.db.prepare(`
      INSERT INTO requests (run_id, position, started_at, status, config_json) VALUES (?, ?, ?, 'running', ?)
    `).run(this.id, position, now(), configJson);
  }

  recordResponse(position: number, response: GenerateContentResponse) {
    const candidates = response.candidates ?? [];
    const reason = response.promptFeedback?.blockReason;
    const blockReason = reason && inputReasons.has(reason) ? reason : null;
    const inputBlocked = blockReason !== null && blockReason !== BlockedReason.BLOCKED_REASON_UNSPECIFIED;
    const allowed = inputBlocked ? [] : candidates.filter(
      (candidate) => !candidate.finishReason || !blockedFinishReasons.has(candidate.finishReason),
    );
    const hasImage = allowed.some((candidate) => candidate.content?.parts?.some((part) => part.inlineData?.data));
    const outputBlocked = allowed.length < candidates.length;
    let status: ImageResponseStatus = "no_image";
    if (inputBlocked) status = "input_blocked";
    else if (outputBlocked) status = hasImage ? "mixed_response" : "output_blocked";
    else if (hasImage) status = "image_received";

    const reasons = candidates.map(({ finishReason }) =>
      finishReason && (finishReasons.has(finishReason) || blockedFinishReasons.has(finishReason)) ? finishReason : null);
    this.tryWrite(() => {
      this.db.prepare(`
        UPDATE requests SET finished_at = ?, status = ?, block_reason = ?, finish_reasons_json = ?
        WHERE run_id = ? AND position = ?
      `).run(now(), status, blockReason, JSON.stringify(reasons), this.id, position);
    });
    return { status, candidates: allowed };
  }

  recordApiError(position: number, httpStatus: number | null): void {
    this.tryWrite(() => {
      this.db.prepare(`
        UPDATE requests SET finished_at = ?, status = 'api_error', http_status = ?, error_kind = ?
        WHERE run_id = ? AND position = ?
      `).run(now(), httpStatus, httpStatus === null ? "sdk_error" : "http_error", this.id, position);
    });
  }

  reserveOutput(request: number, position: number, filePath: string, mimeType: string): boolean {
    return this.tryWrite(() => {
      this.db.prepare(`
        INSERT INTO outputs (run_id, request_position, position, file_path, mime_type, status)
        VALUES (?, ?, ?, ?, ?, 'writing')
      `).run(this.id, request, position, path.resolve(filePath), mimeType);
    });
  }

  finishOutput(request: number, position: number, size: number | null): void {
    this.tryWrite(() => {
      this.db.prepare(`
        UPDATE outputs SET status = ?, file_size = ? WHERE run_id = ? AND request_position = ? AND position = ?
      `).run(size === null ? "save_failed" : "saved", size, this.id, request, position);
    });
  }

  finish(status: RunStatus, errorKind?: RunErrorKind): void {
    this.tryWrite(() => {
      this.db.prepare("UPDATE runs SET finished_at = ?, status = ?, error_kind = ?, recording_incomplete = ? WHERE id = ?")
        .run(now(), status, errorKind ?? null, this.writeFailed ? 1 : 0, this.id);
    });
  }

  // Once the SDK has been called, SQLite failures must not discard a response.
  private tryWrite(write: () => void): boolean {
    try {
      write();
      return true;
    } catch {
      this.writeFailed = true;
      return false;
    }
  }
}
