import { spawn } from "node:child_process";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { normalizeOCRResult } from "./resultService.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(here, "../..");
let activeWorker = null;
let jobQueue = Promise.resolve();

function defaultPythonPath() {
  return process.platform === "win32"
    ? path.join(projectRoot, ".venv", "Scripts", "python.exe")
    : path.join(projectRoot, ".venv", "bin", "python");
}

function sendWorkerRequest(payload, options = {}) {
  const run = () =>
    new Promise((resolve, reject) => {
      const state = getWorker(options.pythonPath, options.workerScript);
      const id = randomUUID();
      const timeoutMs = options.timeoutMs ?? Number(process.env.PADDLE_TIMEOUT_MS ?? 90000);

      const timer = setTimeout(() => {
        state.pending.delete(id);
        reject(new Error(`PaddleOCR worker timed out after ${timeoutMs} ms`));
        if (activeWorker === state) activeWorker = null;
        if (!state.proc.killed) state.proc.kill();
      }, timeoutMs);

      state.pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });

      state.proc.stdin.write(`${JSON.stringify({ id, ...payload })}\n`, (error) => {
        if (!error) return;
        const entry = state.pending.get(id);
        state.pending.delete(id);
        entry?.reject(error);
      });
    });

  // Serialize OCR and signature inference on the single persistent worker (concurrency = 1).
  const task = jobQueue.then(run, run);
  jobQueue = task.catch(() => {});
  return task;
}

/** Persistent worker keeps Paddle's CPU model warm for later pages and requests. */
export async function extractTextWithPaddle(imagePath, options = {}) {
  const includeBbox = Boolean(options.includeBbox);
  const raw = await sendWorkerRequest({ task: "ocr", imagePath, includeBbox }, options);
  return normalizeOCRResult(raw, "paddle", { includeBbox });
}

/** Run ONNX signature detection inside the same persistent Python worker (accepts file path or Buffer). */
export async function detectSignaturesWithPaddle(input, options = {}) {
  const payload = { task: "signature" };
  if (Buffer.isBuffer(input) || input instanceof Uint8Array) {
    payload.imageBase64 = Buffer.from(input).toString("base64");
  } else {
    payload.imagePath = input;
  }
  if (options.minConfidence !== undefined && options.minConfidence !== null) {
    payload.minConfidence = Number(options.minConfidence);
  }
  if (options.nmsIou !== undefined && options.nmsIou !== null) {
    payload.nmsIou = Number(options.nmsIou);
  }
  return sendWorkerRequest(payload, options);
}

export function shutdownPaddleWorker() {
  const state = activeWorker;
  activeWorker = null;
  if (!state) return;
  if (!state.proc.killed) state.proc.kill();
  failWorkerState(state, new Error("PaddleOCR worker shut down"));
}

function getWorker(pythonOverride, workerScriptOverride) {
  if (activeWorker && !activeWorker.proc.killed && !activeWorker.closed) {
    return activeWorker;
  }

  const python = pythonOverride ?? process.env.PADDLE_PYTHON ?? defaultPythonPath();
  const script = workerScriptOverride ?? path.join(here, "paddle_worker.py");
  const proc = spawn(python, ["-u", script], {
    windowsHide: true,
    stdio: ["pipe", "pipe", "pipe"],
  });

  const state = { proc, pending: new Map(), buffer: "", closed: false };
  activeWorker = state;

  proc.stdout.setEncoding("utf8").on("data", (chunk) => {
    state.buffer += chunk;
    let newline;
    while ((newline = state.buffer.indexOf("\n")) >= 0) {
      const line = state.buffer.slice(0, newline).trim();
      state.buffer = state.buffer.slice(newline + 1);
      if (!line) continue;
      try {
        const message = JSON.parse(line);
        const entry = state.pending.get(message.id);
        if (!entry) continue;
        state.pending.delete(message.id);
        if (message.error) entry.reject(new Error(message.error));
        else entry.resolve(message.result);
      } catch {
        /* Ignore non-protocol output from a provider runtime. */
      }
    }
    if (state.buffer.length > 1024 * 1024) state.buffer = "";
  });

  proc.stderr.setEncoding("utf8").on("data", (chunk) => {
    process.stderr.write(`[PaddleOCR] ${chunk.slice(-4096)}`);
  });
  proc.on("error", (error) => failWorkerState(state, error));
  proc.on("close", (code) => failWorkerState(state, new Error(`PaddleOCR worker exited (${code})`)));

  return state;
}

function failWorkerState(state, error) {
  state.closed = true;
  if (activeWorker === state) activeWorker = null;
  for (const [id, entry] of state.pending) {
    state.pending.delete(id);
    entry.reject(error);
  }
}
