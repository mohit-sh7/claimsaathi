export function normalizeBenchmarkText(text) {
  return String(text ?? "").normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
}

export function levenshteinDistance(a, b) {
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) {
      current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    previous = current;
  }
  return previous[b.length];
}

/** Compute word-level accuracy (1 - WER, clamped to 0..1) inspired by SimpleHTR's CER + WordAcc reporting. */
export function evaluateWordAccuracy(ocrText, truthText) {
  const normOcr = normalizeBenchmarkText(ocrText);
  const normTruth = normalizeBenchmarkText(truthText);
  const ocrWords = normOcr ? normOcr.split(" ") : [];
  const truthWords = normTruth ? normTruth.split(" ") : [];
  if (!truthWords.length) {
    return { wordErrors: 0, referenceWords: 0, accuracy: null };
  }
  const wordErrors = levenshteinDistance(ocrWords, truthWords);
  return {
    wordErrors,
    referenceWords: truthWords.length,
    accuracy: Math.max(0, 1 - wordErrors / truthWords.length),
  };
}

function normalizeCompactNumbers(text) {
  return normalizeBenchmarkText(text).replace(/(?<=\d),(?=\d)/g, "");
}

/** Extract critical IDs, dates, and monetary amounts when explicit manifest fields are absent. */
export function extractCriticalTokens(truthText) {
  const source = String(truthText ?? "");
  const patterns = [
    /\b[A-Z]{2,}-\d[\w-]*\b/g,
    /(?:INR|Rs\.?|₹)\s*\d[\d,]*(?:\.\d+)?/gi,
    /\b\d{1,2}\s+(?:January|February|March|April|May|June|July|August|September|October|November|December)\s+\d{4}\b/gi,
    /\b\d{1,2}[/-]\d{1,2}[/-]\d{2,4}\b/g,
  ];
  const seen = new Set();
  const tokens = [];
  for (const pattern of patterns) {
    for (const match of source.matchAll(pattern)) {
      const token = match[0].trim();
      const key = normalizeCompactNumbers(token);
      if (token && !seen.has(key)) {
        seen.add(key);
        tokens.push(token);
      }
    }
  }
  return tokens;
}

/** Score whether expected key fields (or auto-extracted critical tokens) appear accurately in OCR text. */
export function evaluateFieldAccuracy(ocrText, truthText, explicitFields = null) {
  const entries =
    explicitFields && typeof explicitFields === "object" && Object.keys(explicitFields).length
      ? Object.entries(explicitFields)
      : extractCriticalTokens(truthText).map((token, idx) => [`token_${idx + 1}`, token]);

  if (!entries.length) {
    return { matched: 0, total: 0, accuracy: null, missed: [] };
  }

  const normalizedOcr = normalizeBenchmarkText(ocrText);
  const compactOcr = normalizeCompactNumbers(ocrText);
  const missed = [];
  let matched = 0;

  for (const [field, rawExpected] of entries) {
    const expected = normalizeBenchmarkText(rawExpected);
    const compactExpected = normalizeCompactNumbers(rawExpected);
    if ((expected && normalizedOcr.includes(expected)) || (compactExpected && compactOcr.includes(compactExpected))) {
      matched++;
    } else {
      missed.push({ field, expected: String(rawExpected) });
    }
  }

  return {
    matched,
    total: entries.length,
    accuracy: matched / entries.length,
    missed,
  };
}
