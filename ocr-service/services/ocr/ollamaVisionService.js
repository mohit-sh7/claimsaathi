import { promises as fs } from "node:fs";

const DEFAULT_PROMPT = [
  "Transcribe all visible text in this document image verbatim, preserving line breaks.",
  "Do not summarize, interpret, or invent missing characters or numbers.",
  "Mark any genuinely illegible span as [?]. Output only the transcribed text.",
].join(" ");

const LINE_PROMPT = [
  "Transcribe the single printed or handwritten text line in this cropped image verbatim on one line.",
  "Preserve numbers, punctuation, and spelling exactly; do not guess illegible characters—output [?] instead.",
  "Output only the transcribed line text with no commentary.",
].join(" ");

/** Optional local VLM fallback via Ollama (e.g., qwen3-vl:4b) for degraded/handwritten pages or cropped lines. */
export async function extractTextWithOllamaVision(imagePath, options = {}) {
  const baseUrl = (options.baseUrl ?? process.env.OLLAMA_BASE_URL ?? "http://127.0.0.1:11434").replace(/\/+$/, "");
  const model = options.model ?? process.env.OLLAMA_VISION_MODEL ?? "qwen3-vl:4b";
  const timeoutMs = options.timeoutMs ?? Number(process.env.OLLAMA_TIMEOUT_MS ?? 60000);
  const prompt = options.prompt ?? (options.mode === "line" ? LINE_PROMPT : DEFAULT_PROMPT);

  const imageBytes = await fs.readFile(imagePath);
  const imageBase64 = imageBytes.toString("base64");

  const response = await fetch(`${baseUrl}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    signal: AbortSignal.timeout(timeoutMs),
    body: JSON.stringify({
      model,
      stream: false,
      options: { temperature: 0 },
      messages: [
        {
          role: "user",
          content: prompt,
          images: [imageBase64],
        },
      ],
    }),
  });

  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new Error(`Ollama VLM failed (${response.status}): ${body.slice(0, 200)}`);
  }

  const data = await response.json();
  const text = String(data?.message?.content ?? "").trim();
  return {
    text,
    confidence: null,
    source: "ollama-vlm",
  };
}
