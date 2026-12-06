import { existsSync, promises as fs } from "node:fs";
import path from "node:path";
import { IRDAI_NON_PAYABLES } from "../backend/src/db/seedDefaults";
import { classifyUnmatchedNonPayablesWithLlm } from "../backend/src/services/llmAssist.service";
import { NonPayableRule, matchNonPayableRule } from "../backend/src/services/rulesEngine.service";
import { updateEvalResults } from "./resultsWriter.mjs";

interface LabelledBillLine {
  description: string;
  isNonPayable: boolean;
  expectedListNumber?: number | null;
  expectedItemName?: string | null;
}

interface EvalManifest {
  documents?: Array<{
    id?: string;
    billLines?: LabelledBillLine[];
  }>;
  billLines?: LabelledBillLine[];
}

function calcMetrics(
  lines: LabelledBillLine[],
  predictedPositive: Set<string>
) {
  let tp = 0;
  let fp = 0;
  let fn = 0;
  let tn = 0;
  const falsePositives: string[] = [];
  const falseNegatives: string[] = [];

  for (const item of lines) {
    const pred = predictedPositive.has(item.description);
    const gt = Boolean(item.isNonPayable);

    if (gt && pred) {
      tp += 1;
    } else if (!gt && pred) {
      fp += 1;
      falsePositives.push(item.description);
    } else if (gt && !pred) {
      fn += 1;
      falseNegatives.push(item.description);
    } else {
      tn += 1;
    }
  }

  const precision = tp + fp > 0 ? tp / (tp + fp) : 0;
  const recall = tp + fn > 0 ? tp / (tp + fn) : 0;
  const f1 = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;

  return {
    tp,
    fp,
    fn,
    tn,
    precision: Number(precision.toFixed(4)),
    recall: Number(recall.toFixed(4)),
    f1: Number(f1.toFixed(4)),
    falsePositives,
    falseNegatives,
  };
}

function collectBillLines(manifest: EvalManifest): LabelledBillLine[] {
  const fromTop = Array.isArray(manifest.billLines) ? manifest.billLines : [];
  const fromDocs = Array.isArray(manifest.documents)
    ? manifest.documents.flatMap((d) => (Array.isArray(d.billLines) ? d.billLines : []))
    : [];
  return [...fromTop, ...fromDocs].filter((x) => typeof x.description === "string" && x.description.trim().length > 0);
}

async function evaluateManifest(manifestPath: string, label: string) {
  const raw = await fs.readFile(manifestPath, "utf8");
  const manifest = JSON.parse(raw) as EvalManifest;
  const lines = collectBillLines(manifest);
  if (lines.length === 0) {
    return null;
  }

  const rules: NonPayableRule[] = IRDAI_NON_PAYABLES.map((item) => ({
    listNumber: item.listNumber,
    slNo: item.slNo,
    itemName: item.itemName,
    category: item.category,
    keywords: item.keywords,
    regexPattern: null,
  }));

  const ruleMatched = new Set<string>();
  const unmatchedDescriptions: string[] = [];

  for (const line of lines) {
    const match = matchNonPayableRule(line.description, rules);
    if (match) {
      ruleMatched.add(line.description);
    } else {
      unmatchedDescriptions.push(line.description);
    }
  }

  const rulesOnly = calcMetrics(lines, ruleMatched);
  console.log(`\n[${label}] Rules Only evaluated ${lines.length} bill line(s):`);
  console.log(
    `  TP=${rulesOnly.tp} FP=${rulesOnly.fp} FN=${rulesOnly.fn} TN=${rulesOnly.tn} | P=${rulesOnly.precision} R=${rulesOnly.recall} F1=${rulesOnly.f1}`
  );
  if (rulesOnly.falsePositives.length > 0) {
    console.log(`  False Positives: ${rulesOnly.falsePositives.join("; ")}`);
  }
  if (rulesOnly.falseNegatives.length > 0) {
    console.log(`  False Negatives: ${rulesOnly.falseNegatives.join("; ")}`);
  }

  let rulesPlusLlm: ReturnType<typeof calcMetrics> | null = null;
  if (process.env.GEMINI_API_KEY?.trim()) {
    const llmMatches = await classifyUnmatchedNonPayablesWithLlm(unmatchedDescriptions);
    const combinedMatched = new Set(ruleMatched);
    for (const item of llmMatches) {
      if (item.isNonPayable) {
        combinedMatched.add(item.description);
      }
    }
    rulesPlusLlm = calcMetrics(lines, combinedMatched);
    console.log(`[${label}] Rules + LLM evaluated ${lines.length} bill line(s):`);
    console.log(
      `  TP=${rulesPlusLlm.tp} FP=${rulesPlusLlm.fp} FN=${rulesPlusLlm.fn} TN=${rulesPlusLlm.tn} | P=${rulesPlusLlm.precision} R=${rulesPlusLlm.recall} F1=${rulesPlusLlm.f1}`
    );
  } else {
    console.log(
      `[${label}] GEMINI_API_KEY not configured — skipping Rules + LLM pass without fabricating results.`
    );
  }

  return {
    lineCount: lines.length,
    rulesOnly,
    rulesPlusLlm,
  };
}

async function main() {
  const realOnly = process.argv.includes("--real-only");
  const evalDir = path.resolve(process.cwd(), "eval");
  const syntheticManifest = path.join(evalDir, "synthetic", "manifest.json");
  const realManifest = path.join(evalDir, "real", "manifest.json");

  let syntheticResult = null;
  let realResult = null;

  if (!realOnly && existsSync(syntheticManifest)) {
    syntheticResult = await evaluateManifest(
      syntheticManifest,
      "SYNTHETIC DATA — CI SMOKE TEST ONLY"
    );
  }

  if (existsSync(realManifest)) {
    realResult = await evaluateManifest(realManifest, "REAL DATASET");
  }

  if (!realResult) {
    console.log(
      "\n[eval:nonpayable] No real dataset found at eval/real/manifest.json (supply 50-100 redacted, permission-cleared documents per eval/README.md). Exiting cleanly without fabricating real-data results."
    );
  }

  if (!realOnly || realResult) {
    await updateEvalResults("nonpayable", {
      synthetic: syntheticResult,
      real: realResult,
    });
    console.log("Updated eval/RESULTS.md");
  }
}

main().catch((err) => {
  console.error("Non-payable evaluation failed:", err);
  process.exit(1);
});
