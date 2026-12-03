import { normalizeConfidence } from "./resultService.js";

const CRITICAL_LINE_RE =
  /\b(?:policy|claim|total|amount|bill|patient|member|admission|discharge|diagnosis|uhid|inr|rs\.?)\b|₹/i;

const DOMAIN_HEADER_LEXICON = new Set([
  "admission",
  "amount",
  "balance",
  "bill",
  "charges",
  "claim",
  "claimed",
  "consultation",
  "coverage",
  "date",
  "diagnosis",
  "discharge",
  "discount",
  "grand",
  "hospital",
  "insurance",
  "insurer",
  "laboratory",
  "medicines",
  "member",
  "net",
  "number",
  "patient",
  "payable",
  "policy",
  "room",
  "subtotal",
  "summary",
  "total",
]);

function applyWordCase(template, canonicalLower) {
  if (template === template.toUpperCase() && /[A-Z]/.test(template)) {
    return canonicalLower.toUpperCase();
  }
  if (/^[A-Z]/.test(template)) {
    return canonicalLower[0].toUpperCase() + canonicalLower.slice(1);
  }
  return canonicalLower;
}

/**
 * Resolve OCR digit-in-word lookalikes (0->o, 5->s, 8->b, 9->g, 1->i/l) strictly against
 * a curated domain header lexicon. Pure numbers and alphanumeric IDs are never altered.
 */
export function resolveLexiconToken(token) {
  if (!token || token.length < 3) return token;
  if (!/[A-Za-z]/.test(token) || !/[01589]/.test(token)) return token;
  if (/^1NR$/i.test(token)) return token[0] === "1" && token === token.toUpperCase() ? "INR" : applyWordCase(token, "inr");

  // Skip short tokens and anything containing non-alphabetic/non-lookalike digits (e.g. A123, CS2048).
  if (token.length < 4 || /[^A-Za-z01589]/.test(token)) return token;

  const base = token
    .toLowerCase()
    .replaceAll("0", "o")
    .replaceAll("5", "s")
    .replaceAll("8", "b")
    .replaceAll("9", "g");

  if (!base.includes("1")) {
    return DOMAIN_HEADER_LEXICON.has(base) ? applyWordCase(token, base) : token;
  }

  const onePositions = [];
  for (let i = 0; i < base.length; i++) {
    if (base[i] === "1") onePositions.push(i);
  }
  if (onePositions.length > 3) return token;

  const totalVariants = 1 << onePositions.length;
  for (let mask = 0; mask < totalVariants; mask++) {
    const chars = base.split("");
    for (let bit = 0; bit < onePositions.length; bit++) {
      chars[onePositions[bit]] = (mask & (1 << bit)) === 0 ? "i" : "l";
    }
    const candidate = chars.join("");
    if (DOMAIN_HEADER_LEXICON.has(candidate)) {
      return applyWordCase(token, candidate);
    }
  }
  return token;
}

/**
 * Apply WordBeamSearch-inspired safe lexicon normalization to OCR text:
 * fixes lookalike digits inside known header words without ever altering IDs, dates, or numbers.
 */
export function normalizeDomainLexiconText(text) {
  return String(text ?? "").replace(/\b[A-Za-z0-9]{3,}\b/g, (token) => resolveLexiconToken(token));
}

export function applyDomainLexiconToResult(result) {
  if (!result) return result;
  const lines = Array.isArray(result.lines)
    ? result.lines.map((line) => ({ ...line, text: normalizeDomainLexiconText(line.text) }))
    : result.lines;
  const text = normalizeDomainLexiconText(result.text ?? "");
  return { ...result, text, lines };
}

/** Conservative OCR triage; thresholds are configurable until calibrated on a labelled corpus. */
export function evaluateOCRQuality(result, options = {}) {
  const minConfidence = options.minConfidence ?? Number(process.env.OCR_MIN_CONFIDENCE ?? 0.5);
  const minCharacters = options.minCharacters ?? Number(process.env.OCR_MIN_CHARACTERS ?? 8);
  const text = String(result?.text ?? "").trim();
  const confidence = normalizeConfidence(result?.confidence);
  const usefulCharacters = (text.match(/[\p{L}\p{N}]/gu) ?? []).length;
  // Exclude \p{M} combining marks so Indic vowel matras (e.g. Devanagari) are not flagged as garbage.
  const suspiciousCharacters = (text.match(/[^\p{L}\p{M}\p{N}\s.,:;!?()\[\]\\/%₹$&@#+=*{}'"-]/gu) ?? []).length;
  const garbageRatio = text.length ? suspiciousCharacters / text.length : 1;

  let reason = "OCR quality acceptable";
  if (!usefulCharacters) reason = "No useful text detected";
  else if (usefulCharacters < minCharacters) reason = "Too little text detected";
  else if (garbageRatio > 0.2) reason = "High amount of suspicious characters";
  else if (confidence !== null && confidence < minConfidence) reason = "Low OCR confidence";

  return { good: reason === "OCR quality acceptable", reason, confidence, garbageRatio, usefulCharacters };
}

/**
 * Deterministic bill-total sanity check: if the text has a clear printed total line
 * and 2+ itemized monetary amounts, verify whether line items sum close to the total.
 */
export function checkBillArithmetic(text) {
  const lines = String(text ?? "")
    .split(/\r?\n/)
    .map((l) => normalizeDomainLexiconText(l.trim()))
    .filter(Boolean);

  const totalLineRe =
    /\b(?:grand\s+total|net\s+(?:payable|amount)|total\s+(?:amount|payable|bill|charges)|bill\s+total|amount\s+payable)\b[:\s-]*(?:INR|Rs\.?|₹)?\s*([\d,]+(?:\.\d{1,2})?)/i;
  const subtotalRe = /\b(?:sub\s*-?\s*total)\b/i;
  const itemAmountRe = /(?:(?:INR|Rs\.?|₹)\s*([\d,]+(?:\.\d{1,2})?)|(?<=^|[\s:])([\d,]+(?:\.\d{1,2})?))\s*$/i;
  const nonItemHintRe = /\b(?:policy|claim|bill\s*(?:no|number)|uhid|phone|tel|mobile|customer\s+care|date|dob|year)\b/i;

  let total = null;
  let totalIndex = -1;
  for (let i = 0; i < lines.length; i++) {
    const match = lines[i].match(totalLineRe);
    if (match) {
      const parsed = Number(match[1].replaceAll(",", ""));
      if (Number.isFinite(parsed) && parsed > 0) {
        total = parsed;
        totalIndex = i;
      }
    }
  }

  if (total === null) return { checked: false };

  const itemAmounts = [];
  for (let i = 0; i < lines.length; i++) {
    if (i === totalIndex || totalLineRe.test(lines[i]) || subtotalRe.test(lines[i])) continue;
    if (nonItemHintRe.test(lines[i])) continue;
    const match = lines[i].match(itemAmountRe);
    if (!match) continue;
    const raw = (match[1] ?? match[2] ?? "").replaceAll(",", "");
    const value = Number(raw);
    const hasCurrency = /(?:INR|Rs\.?|₹)/i.test(lines[i]);
    // Avoid mistaking trailing dates/years/4-digit codes on non-currency lines as amounts.
    if (!hasCurrency && (!raw.includes(".") && (value >= 1900 && value <= 2100))) continue;
    if (Number.isFinite(value) && value > 0) itemAmounts.push(value);
  }

  if (itemAmounts.length < 2) return { checked: false };

  const itemsSum = itemAmounts.reduce((sum, v) => sum + v, 0);
  const matches = Math.abs(itemsSum - total) <= 1.0;
  return { checked: true, total, itemsSum, itemCount: itemAmounts.length, matches };
}

/** Detect localized low-confidence lines (e.g. handwritten fields) masked by high page-mean confidence. */
export function analyzeLineConfidences(lines, lineMinConfidence) {
  if (!Array.isArray(lines) || !lines.length) {
    return { scoredCount: 0, lowCount: 0, criticalLowCount: 0, minLineConfidence: null, flagged: false };
  }

  let scoredCount = 0;
  let lowCount = 0;
  let criticalLowCount = 0;
  let minLineConfidence = null;

  for (const line of lines) {
    const conf = normalizeConfidence(line?.confidence);
    if (conf === null) continue;
    scoredCount++;
    if (minLineConfidence === null || conf < minLineConfidence) {
      minLineConfidence = conf;
    }
    if (conf < lineMinConfidence) {
      lowCount++;
      if (CRITICAL_LINE_RE.test(String(line?.text ?? ""))) {
        criticalLowCount++;
      }
    }
  }

  const flagged =
    criticalLowCount > 0 ||
    lowCount >= 2 ||
    (scoredCount >= 3 && lowCount / scoredCount >= 0.2);

  return { scoredCount, lowCount, criticalLowCount, minLineConfidence, flagged };
}

/** Produce actionable review signals for downstream claim review or human confirmation. */
export function evaluateReviewNeeds(result, quality, options = {}) {
  const reviewConfidence = options.reviewConfidence ?? Number(process.env.OCR_REVIEW_CONFIDENCE ?? 0.75);
  const reviewMinChars = options.reviewMinCharacters ?? Number(process.env.OCR_REVIEW_MIN_CHARACTERS ?? 25);
  const lineMinConfidence = options.lineMinConfidence ?? Number(process.env.OCR_LINE_MIN_CONFIDENCE ?? 0.55);
  const reasons = [];

  if (!quality?.good) reasons.push("quality_check_failed");
  if (quality?.confidence !== null && quality?.confidence !== undefined && quality.confidence < reviewConfidence) {
    reasons.push("borderline_confidence");
  }
  if (quality?.usefulCharacters > 0 && quality.usefulCharacters < reviewMinChars) {
    reasons.push("sparse_text");
  }

  const lineStats = analyzeLineConfidences(result?.lines, lineMinConfidence);
  if (lineStats.flagged) {
    reasons.push("low_confidence_lines");
  }

  const billCheck = checkBillArithmetic(result?.text);
  if (billCheck.checked && !billCheck.matches) {
    reasons.push("bill_total_mismatch");
  }

  return {
    needsReview: reasons.length > 0,
    reviewReasons: reasons,
    ...(billCheck.checked ? { billCheck } : {}),
  };
}
