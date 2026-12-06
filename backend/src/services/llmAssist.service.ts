import { env } from "../config/env";
import { logger } from "../config/logger";
import { screenClaimDocumentDomain } from "./classification.service";
import { buildUntrustedOcrPrompt, maskPii, restorePii } from "./piiMasker.service";

export interface SemanticAssistResult {
  satisfiedKeywords: string[];
  diagnosis: string | null;
  hospitalName: string | null;
  missingItems: string[];
  aiNotes: string | null;
}

export interface SemanticAssistOptions {
  signatureStatus?: string;
  hasStampSignal?: boolean;
  insurerCode?: string;
  claimType?: string;
  fetchImpl?: typeof fetch;
}

export interface LlmNonPayableClassification {
  description: string;
  isNonPayable: boolean;
  category: string;
  reason: string;
}

export interface DocumentRelevanceResult {
  isRelevant: boolean;
  detectedCategory: string;
  reason: string;
}

const GEMINI_CIRCUIT_COOLDOWN_MS = 60_000;
let geminiCooldownUntil = 0;

async function callGeminiJson<T>(
  rawText: string,
  instruction: string,
  fetchImpl: typeof fetch = fetch,
  timeoutMs = 15_000
): Promise<{ data: T; tokenMap: Record<string, string>; maskedCount: number } | null> {
  const apiKey = env.GEMINI_API_KEY?.trim();
  const model = env.GEMINI_MODEL.trim();
  if (!apiKey || !model) {
    return null;
  }
  const isLiveFetch = fetchImpl === fetch;
  if (isLiveFetch && Date.now() < geminiCooldownUntil) {
    return null;
  }

  const { maskedText, tokenMap, redactedCount } = maskPii(rawText);
  const prompt = buildUntrustedOcrPrompt(maskedText, instruction);

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    model
  )}:generateContent?key=${encodeURIComponent(apiKey)}`;

  let res: Response;
  try {
    res = await fetchImpl(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: {
          temperature: 0.1,
          responseMimeType: "application/json",
        },
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    if (isLiveFetch) {
      geminiCooldownUntil = Date.now() + GEMINI_CIRCUIT_COOLDOWN_MS;
    }
    throw err;
  }

  if (!res.ok) {
    if (isLiveFetch && (res.status === 404 || res.status === 429 || res.status >= 500)) {
      geminiCooldownUntil = Date.now() + GEMINI_CIRCUIT_COOLDOWN_MS;
    }
    let reason = "";
    try {
      const errJson = (await res.json()) as { error?: { message?: string } };
      reason = errJson?.error?.message?.slice(0, 160) ?? "";
    } catch {
      reason = "";
    }
    throw new Error(`Gemini API HTTP ${res.status}${reason ? `: ${reason}` : ""}`);
  }

  if (isLiveFetch) {
    geminiCooldownUntil = 0;
  }

  const payload = (await res.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  };
  const rawJsonText = payload.candidates?.[0]?.content?.parts?.[0]?.text ?? "{}";
  const cleaned = rawJsonText.replace(/^```json\s*/i, "").replace(/```$/i, "").trim();
  const parsed = JSON.parse(cleaned) as T;

  return { data: parsed, tokenMap, maskedCount: redactedCount };
}

/**
 * Stage 1/3 Semantic Checklist, Missing-Details & Hospital Extraction Assist:
 * - Checks whether missing checklist concepts are present via synonyms after masking PII.
 * - Identifies the treating hospital / clinic / diagnostic facility name (not the insurer/TPA).
 * - Flags essential insurance-paper requirements missing from the uploaded document.
 */
export async function runSemanticChecklistAssist(
  rawOcrText: string,
  docType: string,
  missingKeywords: string[],
  fetchOrOptions: typeof fetch | SemanticAssistOptions = fetch
): Promise<SemanticAssistResult | null> {
  const options: SemanticAssistOptions =
    typeof fetchOrOptions === "function" ? { fetchImpl: fetchOrOptions } : fetchOrOptions;
  const fetchImpl = options.fetchImpl ?? fetch;

  if (!env.GEMINI_API_KEY || !rawOcrText.trim()) {
    return null;
  }

  const contextLines: string[] = [];
  if (options.insurerCode || options.claimType) {
    contextLines.push(`Claim context: insurer=${options.insurerCode ?? "unknown"}, type=${options.claimType ?? "unknown"}.`);
  }
  if (options.signatureStatus) {
    contextLines.push(`Visual ONNX signature detector status for this document: "${options.signatureStatus}".`);
  }
  if (typeof options.hasStampSignal === "boolean") {
    contextLines.push(`Detected hospital stamp/registration text cue: ${options.hasStampSignal}.`);
  }

  const instruction = [
    `You are verifying a real Indian health insurance claim document classified as "${docType}".`,
    ...contextLines,
    `Missing literal keywords from rule check: ${JSON.stringify(missingKeywords)}.`,
    "Return valid JSON ONLY with keys:",
    '- "satisfiedKeywords": array of strings from the missingKeywords list whose meaning IS clearly present via synonyms/phrasing in the text.',
    '- "diagnosis": concise medical diagnosis/procedure string if clearly stated, else null.',
    '- "hospitalName": name of the treating hospital, nursing home, clinic, or diagnostic centre stated in the document (NEVER return the insurance company or TPA name as hospitalName; return null if no hospital/facility is named).',
    '- "missingItems": array of concise, specific strings listing critical insurance-claim details or sign-offs missing from THIS document (e.g., "Visual signature missing or unverified" when signatureStatus is "missing", "Insured / doctor signature is only a placeholder" when text contains [SIGNATURE PLACEHOLDER] or [DOCTOR SIGNATURE PLACEHOLDER], "Hospital stamp / seal missing or placeholder" when [HOSPITAL STAMP PLACEHOLDER] appears or no real stamp/ROHINI seal is present, "Discharge summary admission/discharge dates missing", "Claim Form Part B hospital section missing", "Policy/TPA member ID missing", "Itemized charge breakup or bill number missing", "Final printed bill total missing"). Return [] if everything needed for this docType looks complete.',
    '- "aiNotes": one short non-technical sentence summarizing what hospital/clinical facts were found and any missing items for the patient.',
  ].join("\n");

  try {
    const res = await callGeminiJson<Partial<SemanticAssistResult>>(rawOcrText, instruction, fetchImpl);
    if (!res) return null;

    const missingItems = Array.isArray(res.data.missingItems)
      ? res.data.missingItems
          .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
          .map((item) => item.trim().slice(0, 140))
          .slice(0, 8)
      : [];

    return {
      satisfiedKeywords: Array.isArray(res.data.satisfiedKeywords)
        ? res.data.satisfiedKeywords.filter((k): k is string => typeof k === "string")
        : [],
      diagnosis: typeof res.data.diagnosis === "string" ? restorePii(res.data.diagnosis, res.tokenMap) : null,
      hospitalName:
        typeof res.data.hospitalName === "string" && res.data.hospitalName.trim()
          ? restorePii(res.data.hospitalName, res.tokenMap).trim()
          : null,
      missingItems,
      aiNotes: typeof res.data.aiNotes === "string" ? res.data.aiNotes : null,
    };
  } catch (err) {
    logger.warn({ err: err instanceof Error ? err.message : "llm_assist_error" }, "semantic_assist_skipped");
    return null;
  }
}

/**
 * Stage 4 Non-Payable Fallback:
 * Classifies ONLY bill line descriptions that did not match deterministic IRDAI keywords/fuzzy rules.
 * Never performs rupee arithmetic.
 */
export async function classifyUnmatchedNonPayablesWithLlm(
  unmatchedDescriptions: string[],
  fetchImpl: typeof fetch = fetch
): Promise<LlmNonPayableClassification[]> {
  if (!env.GEMINI_API_KEY || unmatchedDescriptions.length === 0) {
    return [];
  }

  const unique = Array.from(new Set(unmatchedDescriptions.map((d) => d.trim()).filter(Boolean))).slice(0, 40);
  if (unique.length === 0) return [];

  const instruction = [
    "Classify each hospital bill line description below under IRDAI Annexure I (Lists I-IV) health insurance guidelines.",
    "Mark isNonPayable=true ONLY for non-medical consumables, toiletries, admin/registration/MRD fees, or luxury/attendant charges.",
    "Medical procedures, room rent, surgeon/doctor fees, ICU, diagnostic lab tests, medicines, and implants must be isNonPayable=false.",
    'Return JSON ONLY: { "items": [ { "description": string, "isNonPayable": boolean, "category": string, "reason": string } ] }',
  ].join("\n");

  try {
    const res = await callGeminiJson<{ items?: LlmNonPayableClassification[] }>(
      unique.join("\n"),
      instruction,
      fetchImpl
    );
    if (!res || !Array.isArray(res.data.items)) return [];
    return res.data.items.filter(
      (i) => typeof i.description === "string" && typeof i.isNonPayable === "boolean"
    );
  } catch (err) {
    logger.warn({ err: err instanceof Error ? err.message : "llm_nonpayable_error" }, "llm_nonpayable_skipped");
    return [];
  }
}

/**
 * Gatekeeper check using Gemini (after PII masking) to distinguish medical/health-insurance
 * claim documents from unrelated uploads (food bills, utility bills, tickets, random text, etc.).
 * Returns null if GEMINI_API_KEY is not configured or the Gemini call fails.
 */
export async function verifyClaimDocumentRelevanceWithLlm(
  rawOcrText: string,
  originalFilename: string,
  fetchImpl: typeof fetch = fetch
): Promise<DocumentRelevanceResult | null> {
  if (!env.GEMINI_API_KEY || !rawOcrText.trim()) {
    return null;
  }

  // Strip control characters/newlines and isolate filename inside UNTRUSTED_OCR_DATA so it cannot inject instructions
  const sanitizedFilename =
    originalFilename.replace(/[\x00-\x1F\x7F\r\n]+/g, " ").trim().slice(0, 80) || "unknown";
  const excerpt = rawOcrText.slice(0, 1200);
  const untrustedPayload = `Filename hint (untrusted metadata): ${sanitizedFilename}\n\n${excerpt}`;

  const instruction = [
    `You are a strict document gatekeeper for ClaimSaathi, an Indian health insurance claim verification platform.`,
    `Determine whether the uploaded document (and its untrusted filename hint inside UNTRUSTED_OCR_DATA) is related to medical care, healthcare billing, or health insurance claims.`,
    `Relevant (isRelevant=true): hospital/clinic bills or invoices, discharge summaries, doctor prescriptions, pharmacy/chemist bills, diagnostic/lab/radiology reports, health insurance policy/claim forms/TPA letters, payment receipts explicitly for hospital/medical bills, or patient KYC IDs (Aadhaar, PAN, Health Card).`,
    `Irrelevant (isRelevant=false): restaurant/food delivery bills, grocery/shopping receipts, electricity/water/mobile/internet bills, travel/movie tickets, resumes, school notes, random articles, screenshots, or anything unrelated to medical treatment or health insurance.`,
    `Return valid JSON ONLY with keys:`,
    `- "isRelevant": boolean`,
    `- "detectedCategory": short snake_case or plain label (e.g. "hospital_bill", "discharge_summary", "food_receipt", "electricity_bill", "unrelated_document")`,
    `- "reason": one clear, polite sentence explaining why it matches or why it was rejected as unrelated to medical/insurance claims.`,
  ].join("\n");

  try {
    const res = await callGeminiJson<Partial<DocumentRelevanceResult>>(untrustedPayload, instruction, fetchImpl, 2_800);
    if (!res || typeof res.data.isRelevant !== "boolean") return null;

    return {
      isRelevant: res.data.isRelevant,
      detectedCategory:
        typeof res.data.detectedCategory === "string" && res.data.detectedCategory.trim()
          ? res.data.detectedCategory.trim().slice(0, 60)
          : res.data.isRelevant
            ? "medical_or_insurance"
            : "unrelated_document",
      reason:
        typeof res.data.reason === "string" && res.data.reason.trim()
          ? res.data.reason.trim().slice(0, 240)
          : res.data.isRelevant
            ? "Document is related to a medical or health insurance claim."
            : "This file does not appear to be a medical bill, clinical record, or health insurance document.",
    };
  } catch (err) {
    logger.warn({ err: err instanceof Error ? err.message : "llm_relevance_error" }, "llm_relevance_skipped");
    return null;
  }
}

export async function checkClaimDocumentRelevance(
  rawOcrText: string,
  originalFilename: string,
  fetchImpl: typeof fetch = fetch
): Promise<DocumentRelevanceResult & { checkedBy: "rules" | "gemini" }> {
  const screen = screenClaimDocumentDomain(rawOcrText);
  if (screen.isClearlyRelevant) {
    return {
      isRelevant: true,
      detectedCategory: "medical_or_insurance",
      reason: "Document matches medical or health-insurance claim criteria.",
      checkedBy: "rules",
    };
  }

  const llmResult = await verifyClaimDocumentRelevanceWithLlm(rawOcrText, originalFilename, fetchImpl);
  if (llmResult) {
    return { ...llmResult, checkedBy: "gemini" };
  }

  if (screen.medicalSignalCount >= 1 && screen.offDomainSignalCount === 0) {
    return {
      isRelevant: true,
      detectedCategory: "medical_or_insurance",
      reason: "Document matches medical or health-insurance keywords.",
      checkedBy: "rules",
    };
  }

  return {
    isRelevant: false,
    detectedCategory: screen.offDomainSignalCount > 0 ? "off_domain_bill_or_receipt" : "unrelated_document",
    reason:
      "This upload does not appear to be a medical record, hospital/pharmacy bill, policyholder KYC ID, or health insurance document.",
    checkedBy: "rules",
  };
}
