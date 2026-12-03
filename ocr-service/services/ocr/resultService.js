function stripNullBytes(value) {
  return String(value ?? "").replace(/\u0000/g, "").trim();
}

/** Normalize provider output to one contract. Confidence is always 0..1 or null. */
export function normalizeOCRResult(result, source, options = {}) {
  const includeBbox = Boolean(options.includeBbox);
  const lines = Array.isArray(result?.lines)
    ? result.lines
        .map((line) => {
          const entry = {
            text: stripNullBytes(line.text),
            confidence: normalizeConfidence(line.confidence),
          };
          if (includeBbox) entry.bbox = normalizeBbox(line.bbox);
          return entry;
        })
        .filter((line) => line.text)
    : stripNullBytes(result?.text)
        .split(/\r?\n/)
        .map((text) => {
          const entry = {
            text: text.trim(),
            confidence: normalizeConfidence(result?.confidence),
          };
          if (includeBbox) entry.bbox = null;
          return entry;
        })
        .filter((line) => line.text);

  const text = stripNullBytes(result?.text ?? lines.map((line) => line.text).join("\n"));
  const confidence = normalizeConfidence(result?.confidence) ?? average(lines.map((line) => line.confidence));
  return { text, lines, confidence, source };
}

export function normalizeBbox(bbox) {
  if (!bbox) return null;
  if (Array.isArray(bbox) && bbox.length === 4) {
    const nums = bbox.map(Number);
    if (nums.every(Number.isFinite)) {
      return { x0: nums[0], y0: nums[1], x1: nums[2], y1: nums[3] };
    }
    return null;
  }
  if (typeof bbox === "object") {
    const x0 = Number(bbox.x0);
    const y0 = Number(bbox.y0);
    const x1 = Number(bbox.x1);
    const y1 = Number(bbox.y1);
    if ([x0, y0, x1, y1].every(Number.isFinite)) {
      return { x0, y0, x1, y1 };
    }
  }
  return null;
}

export function normalizeConfidence(value) {
  if (value === null || value === undefined || value === "") return null;
  const number = Number(value);
  if (!Number.isFinite(number)) return null;
  return Math.max(0, Math.min(1, number > 1 ? number / 100 : number));
}

function average(values) {
  const known = values.filter((value) => value !== null && value !== undefined);
  return known.length ? known.reduce((sum, value) => sum + value, 0) / known.length : null;
}
