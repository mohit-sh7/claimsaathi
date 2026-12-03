import { SignatureRuleConfig } from "./signature.service";

export interface ChecklistDocRule {
  docType: string;
  label: string;
  required: boolean;
  order: number;
  requiredKeywords: string[];
  requireSignature: boolean;
  pagesToCheck: "any" | "first" | "last";
  foundMinConfidence: number;
  expectedRegion?: { page?: number; x: number; y: number; w: number; h: number };
}

export interface ClassificationResult {
  docType: string;
  missingKeywords: string[];
  hasStampSignal: boolean;
}

const DOC_TYPE_PATTERNS: Array<{ docType: string; patterns: RegExp[]; filenameHints: RegExp }> = [
  {
    docType: "discharge_summary",
    patterns: [/discharge\s*summary/i, /date\s*of\s*admission/i, /date\s*of\s*discharge/i, /course\s*in\s*hospital/i],
    filenameHints: /discharge/i,
  },
  {
    docType: "itemized_bill",
    patterns: [/itemized\s*bill/i, /final\s*bill/i, /room\s*(rent|charges)/i, /inpatient\s*bill/i, /bill\s*summary/i],
    filenameHints: /(bill|invoice|summary_bill)/i,
  },
  {
    docType: "pharmacy_receipt",
    patterns: [/pharmacy/i, /chemist/i, /drug\s*lic/i, /rx\b/i, /batch\s*no/i, /tablet|capsule|syrup/i],
    filenameHints: /(pharma|med|rx)/i,
  },
  {
    docType: "claim_form_part_a_b",
    patterns: [/claim\s*form/i, /part\s*[ab]\b/i, /tpa/i, /policy\s*number/i, /sum\s*insured/i],
    filenameHints: /claim.?form/i,
  },
  {
    docType: "payment_receipts",
    patterns: [/payment\s*receipt/i, /received\s*with\s*thanks/i, /advance\s*receipt/i, /upi|neft|card\s*payment/i],
    filenameHints: /receipt/i,
  },
  {
    docType: "lab_reports",
    patterns: [/pathology/i, /laboratory/i, /haemoglobin|cbc|creatinine|radiology|x-?ray|mri|ct\s*scan/i],
    filenameHints: /(lab|report|diag|test)/i,
  },
  {
    docType: "id_card",
    patterns: [/aadhaar|uidai/i, /permanent\s*account\s*number|income\s*tax/i, /health\s*card|uhid\s*card/i],
    filenameHints: /(id|kyc|aadhaar|pan|card)/i,
  },
];

export interface DocumentDomainScreen {
  isClearlyRelevant: boolean;
  needsAiCheck: boolean;
  medicalSignalCount: number;
  offDomainSignalCount: number;
  matchedSignals: string[];
}

const MEDICAL_INSURANCE_DOMAIN_PATTERNS: Array<{ label: string; rx: RegExp }> = [
  { label: "hospital_clinic", rx: /\b(hospital|clinic|nursing\s*home|medical\s*centre|medical\s*center|healthcare|infirmary|diagnostics?|sanatorium)\b/i },
  { label: "discharge_admission", rx: /\b(discharge\s*summary|date\s*of\s*admission|date\s*of\s*discharge|admission\s*date|discharge\s*date|hospitali[sz]ation|course\s*in\s*hospital|date\s*of\s*entry|date\s*released)\b/i },
  { label: "clinical_terms", rx: /\b(diagnosis|prognosis|primary\s*condition|chief\s*complaints?|clinical\s*notes?|symptoms|surgery|surgical|procedure\s*performed|appendicitis|appendectomy|treatment|therapy|ipd|opd|icu|nicu|ward\s*charges|ot\s*charges|anesthesia|anaesthesia|surgeon|physician|dr\.?\s+[a-z]{2,})\b/i },
  { label: "patient_ids", rx: /\b(patient\s*name|uhid|mrn|ip\s*no|inpatient|outpatient|attending\s*doctor|consulting\s*doctor|treament)\b/i },
  { label: "pharmacy", rx: /\b(pharmacy|chemist|druggist|drug\s*lic(?:ence|ense)?|rx\b|prescription|tablet|capsule|syrup|injection|vial|ointment|saline|iv\s*fluid|mg\b)\b/i },
  { label: "lab_diagnostics", rx: /\b(pathology|laboratory|ha?emoglobin|cbc|creatinine|bilirubin|radiology|x-?ray|ultrasound|sonography|mri|ct\s*scan|ecg|echo|biopsy|blood\s*test|urine\s*test|lipid\s*profile|hbA1c)\b/i },
  { label: "health_insurance", rx: /\b(health\s*insurance|mediclaim|claim\s*form|part\s*[ab]\b|tpa\b|policy\s*(?:no|number|id)|sum\s*insured|cashless|reimbursement|irdai|star\s*health|hdfc\s*ergo|icici\s*lombard|niva\s*bupa|new\s*india\s*assurance|network\s*hospital|room\s*rent|room\s*charges|nursing\s*charges|doctor\s*fee|surgeon\s*fee|itemized\s*bill|final\s*bill)\b/i },
  { label: "kyc_id", rx: /\b(aadhaar|uidai|permanent\s*account\s*number|income\s*tax\s*department|health\s*card|uhid\s*card|abha\s*(?:id|number))\b/i },
];

const OFF_DOMAIN_PATTERNS: Array<{ label: string; rx: RegExp }> = [
  { label: "food_restaurant", rx: /\b(swiggy|zomato|ubereats|dominos|pizza|burger|biryani|restaurant|cafe|dine[-\s]*in|takeaway|fssai|waiter|tip|beverages|menu\s*item)\b/i },
  { label: "utility_telecom", rx: /\b(electricity\s*bill|power\s*consumption|kwh|meter\s*reading|bescom|tata\s*power|water\s*bill|gas\s*cylinder|broadband|fiber\s*plan|recharge|airtel|jio|vodafone)\b/i },
  { label: "travel_transport", rx: /\b(pnr\b|boarding\s*pass|indigo|air\s*india|vistara|irctc|train\s*ticket|bus\s*ticket|uber|ola\s*cabs|rapido|petrol|diesel|fuel\s*pump|toll\s*plaza)\b/i },
  { label: "retail_entertainment", rx: /\b(amazon\.in|flipkart|myntra|bookmyshow|movie\s*ticket|cinema|seat\s*no|supermarket|grocery|vegetables|apparel|footwear)\b/i },
  { label: "resume_cv", rx: /\b(curriculum\s*vitae|work\s*experience|career\s*objective|linkedin\.com|github\.com|technical\s*skills|b\.?tech|bachelor\s*of\s*(?:technology|engineering|science)|cgpa)\b/i },
  { label: "banking_tax", rx: /\b(bank\s*statement|account\s*statement|opening\s*balance|closing\s*balance|ifsc\s*code|salary\s*slip|payslip|form\s*16|tds\s*certificate|gstin)\b/i },
  { label: "academic_legal", rx: /\b(question\s*paper|semester\s*exam|university|hall\s*ticket|marksheet|rental\s*agreement|lease\s*deed|tenancy|affidavit)\b/i },
  { label: "software_business", rx: /\b(project\s*brief|sprint\s*backlog|deliverables|api\s*endpoint|architecture\s*diagram|repository|meeting\s*minutes)\b/i },
];

/**
 * Fast deterministic pre-screen before deciding whether a document belongs to ClaimSaathi's
 * medical / health-insurance domain or needs Gemini verification.
 */
export function screenClaimDocumentDomain(ocrText: string): DocumentDomainScreen {
  const text = ocrText.trim();
  if (!text) {
    return {
      isClearlyRelevant: false,
      needsAiCheck: false,
      medicalSignalCount: 0,
      offDomainSignalCount: 0,
      matchedSignals: [],
    };
  }

  const medicalMatches: string[] = [];
  for (const item of MEDICAL_INSURANCE_DOMAIN_PATTERNS) {
    if (item.rx.test(text)) medicalMatches.push(item.label);
  }

  const offDomainMatches: string[] = [];
  for (const item of OFF_DOMAIN_PATTERNS) {
    if (item.rx.test(text)) offDomainMatches.push(item.label);
  }

  const medicalSignalCount = medicalMatches.length;
  const offDomainSignalCount = offDomainMatches.length;

  return {
    isClearlyRelevant: medicalSignalCount >= 2 && offDomainSignalCount === 0,
    needsAiCheck: medicalSignalCount < 2 || offDomainSignalCount > 0,
    medicalSignalCount,
    offDomainSignalCount,
    matchedSignals: [...medicalMatches, ...offDomainMatches.map((m) => `off_domain:${m}`)],
  };
}

export function classifyDocument(
  ocrText: string,
  originalFilename: string,
  explicitDocType?: string
): string {
  if (explicitDocType && explicitDocType !== "unknown" && explicitDocType !== "auto") {
    return explicitDocType;
  }

  let bestType = "other";
  let bestScore = 0;

  for (const candidate of DOC_TYPE_PATTERNS) {
    let score = 0;
    for (const rx of candidate.patterns) {
      if (rx.test(ocrText)) score += 2;
    }
    if (candidate.filenameHints.test(originalFilename)) {
      score += 1;
    }
    if (score > bestScore) {
      bestScore = score;
      bestType = candidate.docType;
    }
  }

  return bestType;
}

export function evaluateChecklistKeywords(
  ocrText: string,
  docType: string,
  requiredDocs: ChecklistDocRule[]
): ClassificationResult {
  const lower = ocrText.toLowerCase();
  const matchedRule = requiredDocs.find((r) => r.docType === docType);
  const missingKeywords: string[] = [];

  if (matchedRule && Array.isArray(matchedRule.requiredKeywords)) {
    for (const kw of matchedRule.requiredKeywords) {
      if (!lower.includes(kw.toLowerCase())) {
        missingKeywords.push(kw);
      }
    }
  }

  const cleanedForStamp = ocrText.replace(/\[[^\]]*(?:placeholder|blank|missing)[^\]]*\]/gi, "");
  const hasStampSignal = /(stamp|seal|registration\s*no|reg\.?\s*no)/i.test(cleanedForStamp);

  return {
    docType,
    missingKeywords,
    hasStampSignal,
  };
}

export function getSignatureRuleForDocType(
  docType: string,
  requiredDocs: ChecklistDocRule[],
  ruleVersion = "v1.0"
): SignatureRuleConfig {
  const found = requiredDocs.find((r) => r.docType === docType);
  if (!found) {
    return {
      requireSignature: docType !== "id_card",
      pagesToCheck: "any",
      foundMinConfidence: 0.6,
      ruleVersion,
    };
  }
  return {
    requireSignature: Boolean(found.requireSignature),
    pagesToCheck: found.pagesToCheck ?? "any",
    foundMinConfidence: Number(found.foundMinConfidence ?? 0.6),
    ruleVersion,
    expectedRegion: found.expectedRegion,
  };
}
