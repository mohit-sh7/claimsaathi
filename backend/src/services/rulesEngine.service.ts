import { ParsedBillItem } from "./billParser.service";

export interface NonPayableRule {
  listNumber: number;
  slNo: number;
  itemName: string;
  category: string;
  keywords: string[];
  regexPattern?: string | null;
}

export interface PolicyRulesInput {
  sumInsuredPaise: bigint;
  inceptionDate: Date;
  roomRentCapPaise: bigint;
  copayPct: number;
  deductiblePaise: bigint;
  subLimitsJson: Record<string, unknown>;
  waitingPeriodsJson: Record<string, unknown>;
}

export interface FlaggedNonPayable {
  description: string;
  amountPaise: number;
  matchedRule: string;
  listNumber: number;
  category: string;
}

export interface AuditComputationResult {
  totalBilledPaise: bigint;
  nonPayableDeductionPaise: bigint;
  roomRentDeductionPaise: bigint;
  copayDeductionPaise: bigint;
  deductibleAppliedPaise: bigint;
  estimatedPayablePaise: bigint;
  proportionateCutRatio: number;
  nonPayableItems: FlaggedNonPayable[];
  waitingPeriodAlerts: string[];
  subLimitAlerts: string[];
  grievanceSummary: string;
}

function levenshtein(a: string, b: string): number {
  const dp: number[][] = Array.from({ length: a.length + 1 }, () =>
    new Array(b.length + 1).fill(0)
  );
  for (let i = 0; i <= a.length; i++) dp[i][0] = i;
  for (let j = 0; j <= b.length; j++) dp[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
    }
  }
  return dp[a.length][b.length];
}

export function matchNonPayableRule(
  description: string,
  rules: NonPayableRule[]
): NonPayableRule | null {
  const lower = description.toLowerCase();

  // 1. Deterministic keyword + regex pass first
  for (const rule of rules) {
    if (rule.regexPattern) {
      try {
        if (new RegExp(rule.regexPattern, "i").test(lower)) return rule;
      } catch {
        // Ignore invalid custom regex
      }
    }
    for (const kw of rule.keywords) {
      if (lower.includes(kw.toLowerCase())) {
        return rule;
      }
    }
  }

  // 2. Fuzzy token fallback for minor OCR typos (e.g. "syrnge" -> "syringe")
  const tokens = lower.split(/[^a-z0-9]+/).filter((t) => t.length >= 5);
  for (const rule of rules) {
    for (const kw of rule.keywords) {
      const kwLower = kw.toLowerCase();
      if (kwLower.includes(" ") || kwLower.length < 5) continue;
      for (const token of tokens) {
        if (levenshtein(token, kwLower) <= 1) {
          return rule;
        }
      }
    }
  }

  return null;
}

const PROPORTIONATE_ASSOCIATED_PATTERN =
  /(room|bed|icu|surgeon|doctor|consultant|visit|ot\b|operation\s*theatre|anaesth|anesthes|diagnostic|lab|pathology|x-?ray|imaging|nursing)/i;

export function runInsuranceRulesEngine(params: {
  lineItems: ParsedBillItem[];
  overrideTotalBilledPaise?: number;
  billedRoomRatePerDayPaise?: number | null;
  admissionDate?: Date | null;
  diagnosis?: string | null;
  policy: PolicyRulesInput | null;
  nonPayableRules: NonPayableRule[];
  llmNonPayableMatches?: Map<string, { category: string; reason: string }>;
}): AuditComputationResult {
  const {
    lineItems,
    overrideTotalBilledPaise,
    billedRoomRatePerDayPaise,
    admissionDate,
    diagnosis,
    policy,
    nonPayableRules,
    llmNonPayableMatches,
  } = params;

  const itemsSum = lineItems.reduce((sum, item) => sum + BigInt(item.amountPaise), 0n);
  const totalBilledPaise =
    overrideTotalBilledPaise && overrideTotalBilledPaise > 0
      ? BigInt(overrideTotalBilledPaise)
      : itemsSum;

  // 1. IRDAI Non-Payables Matching (deterministic rules first, optional LLM fallback on unmatched)
  const nonPayableItems: FlaggedNonPayable[] = [];
  let nonPayableDeductionPaise = 0n;
  const nonPayableSet = new Set<ParsedBillItem>();

  for (const item of lineItems) {
    const matched = matchNonPayableRule(item.description, nonPayableRules);
    if (matched) {
      nonPayableSet.add(item);
      nonPayableDeductionPaise += BigInt(item.amountPaise);
      nonPayableItems.push({
        description: item.description,
        amountPaise: item.amountPaise,
        matchedRule: matched.itemName,
        listNumber: matched.listNumber,
        category: matched.category,
      });
      continue;
    }

    const llmMatch = llmNonPayableMatches?.get(item.description.trim().toLowerCase());
    if (llmMatch) {
      nonPayableSet.add(item);
      nonPayableDeductionPaise += BigInt(item.amountPaise);
      nonPayableItems.push({
        description: item.description,
        amountPaise: item.amountPaise,
        matchedRule: `AI-suggested, verify: ${llmMatch.reason}`,
        listNumber: 0,
        category: llmMatch.category,
      });
    }
  }

  // 2. Room-Rent Proportionate Deduction
  let roomRentDeductionPaise = 0n;
  let proportionateCutRatio = 0;

  if (
    policy &&
    policy.roomRentCapPaise > 0n &&
    billedRoomRatePerDayPaise &&
    BigInt(billedRoomRatePerDayPaise) > policy.roomRentCapPaise
  ) {
    const cap = Number(policy.roomRentCapPaise);
    const billed = billedRoomRatePerDayPaise;
    proportionateCutRatio = Math.max(0, Math.min(1, 1 - cap / billed));

    const associatedItems = lineItems.filter(
      (i) => !nonPayableSet.has(i) && PROPORTIONATE_ASSOCIATED_PATTERN.test(i.description)
    );

    if (associatedItems.length > 0) {
      const associatedSum = associatedItems.reduce((s, i) => s + i.amountPaise, 0);
      roomRentDeductionPaise = BigInt(Math.round(associatedSum * proportionateCutRatio));
    } else {
      // Fallback if bill only gave aggregate total
      const remainingAfterNonPayables = Number(totalBilledPaise - nonPayableDeductionPaise);
      roomRentDeductionPaise = BigInt(
        Math.round(Math.max(0, remainingAfterNonPayables) * proportionateCutRatio)
      );
    }
  }

  // 3. Waiting Period & Sub-Limit Checks
  const waitingPeriodAlerts: string[] = [];
  const subLimitAlerts: string[] = [];

  if (policy && admissionDate) {
    const diffDays = Math.floor(
      (admissionDate.getTime() - policy.inceptionDate.getTime()) / (1000 * 60 * 60 * 24)
    );
    const wp = policy.waitingPeriodsJson ?? {};
    const initialDays = Number(wp.initialDays ?? 30);
    const namedMonths = Number(wp.namedAilmentMonths ?? 24);
    const pedMonths = Number(wp.pedMonths ?? 36);
    const namedAilments = Array.isArray(wp.namedAilments)
      ? (wp.namedAilments as string[])
      : ["cataract", "hernia", "piles", "gallstone", "hysterectomy"];

    if (diffDays < initialDays) {
      waitingPeriodAlerts.push(
        `Admission occurred ${Math.max(0, diffDays)} days after policy inception (under ${initialDays}-day initial waiting period; covered only if accidental emergency).`
      );
    }

    const diffMonths = diffDays / 30.4375;
    if (diagnosis) {
      const diagLower = diagnosis.toLowerCase();
      const matchedNamed = namedAilments.find((a) => diagLower.includes(a.toLowerCase()));
      if (matchedNamed && diffMonths < namedMonths) {
        waitingPeriodAlerts.push(
          `Diagnosis mentions '${matchedNamed}', which typically carries a ${namedMonths}-month named-ailment waiting period (policy age: ${Math.floor(diffMonths)} months).`
        );
      }
      if (/(pre-?existing|diabetes|hypertension|asthma|ped\b)/i.test(diagLower) && diffMonths < pedMonths) {
        waitingPeriodAlerts.push(
          `Possible pre-existing disease (PED) mentioned while policy age is ${Math.floor(diffMonths)} months (PED waiting period: ${pedMonths} months).`
        );
      }

      const subLimits = policy.subLimitsJson ?? {};
      if (/cataract/i.test(diagLower) && subLimits.cataractPerEyePaise) {
        const capRs = Math.round(Number(subLimits.cataractPerEyePaise) / 100);
        subLimitAlerts.push(`Cataract disease sub-limit applies: capped at ₹${capRs.toLocaleString("en-IN")} per eye.`);
      }
      if (/maternity|delivery|c-?section/i.test(diagLower) && subLimits.maternityNormalPaise) {
        const capRs = Math.round(Number(subLimits.maternityNormalPaise) / 100);
        subLimitAlerts.push(`Maternity sub-limit applies: ₹${capRs.toLocaleString("en-IN")}.`);
      }
    }
  }

  // 4. Deductible + Co-Pay + Sum Insured Cap
  let admissible = totalBilledPaise - nonPayableDeductionPaise - roomRentDeductionPaise;
  if (admissible < 0n) admissible = 0n;

  let deductibleAppliedPaise = 0n;
  if (policy && policy.deductiblePaise > 0n) {
    deductibleAppliedPaise =
      admissible > policy.deductiblePaise ? policy.deductiblePaise : admissible;
    admissible -= deductibleAppliedPaise;
  }

  let copayDeductionPaise = 0n;
  if (policy && policy.copayPct > 0) {
    copayDeductionPaise = BigInt(Math.round((Number(admissible) * policy.copayPct) / 100));
    admissible -= copayDeductionPaise;
  }

  if (policy && policy.sumInsuredPaise > 0n && admissible > policy.sumInsuredPaise) {
    admissible = policy.sumInsuredPaise;
  }

  const formatRs = (p: bigint) => `₹${Math.round(Number(p) / 100).toLocaleString("en-IN")}`;
  const summaryParts = [
    `Total Billed: ${formatRs(totalBilledPaise)}`,
    `IRDAI Non-Payables Flagged: ${formatRs(nonPayableDeductionPaise)} (${nonPayableItems.length} item(s))`,
    `Room-Rent Proportionate Risk: ${formatRs(roomRentDeductionPaise)}`,
    `Co-pay & Deductible: ${formatRs(copayDeductionPaise + deductibleAppliedPaise)}`,
    `Estimated Net Payable: ${formatRs(admissible)}`,
  ];

  return {
    totalBilledPaise,
    nonPayableDeductionPaise,
    roomRentDeductionPaise,
    copayDeductionPaise,
    deductibleAppliedPaise,
    estimatedPayablePaise: admissible,
    proportionateCutRatio: Math.round(proportionateCutRatio * 10000) / 10000,
    nonPayableItems,
    waitingPeriodAlerts,
    subLimitAlerts,
    grievanceSummary: summaryParts.join(" | "),
  };
}
