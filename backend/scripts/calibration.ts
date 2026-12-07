import "dotenv/config";
import { OutcomeType } from "@prisma/client";
import { prisma } from "../src/db/prisma";

export const MIN_CALIBRATION_OUTCOMES = 200;

export interface CalibrationRow {
  outcome: OutcomeType;
  readinessTier: string;
  factorKeys: string[];
}

export interface LogisticModel {
  weights: number[];
  bias: number;
  featureNames: string[];
}

export interface PlattParams {
  a: number;
  b: number;
}

export interface CalibrationBin {
  binLabel: string;
  count: number;
  meanPredicted: number;
  observedRate: number;
}

export function sigmoid(z: number): number {
  if (z >= 0) {
    const expNeg = Math.exp(-z);
    return 1 / (1 + expNeg);
  }
  const expPos = Math.exp(z);
  return expPos / (1 + expPos);
}

export function buildFeatureMatrix(rows: CalibrationRow[]): {
  X: number[][];
  y: number[];
  featureNames: string[];
} {
  const factorSet = new Set<string>();
  for (const row of rows) {
    for (const key of row.factorKeys) {
      if (key) factorSet.add(key);
    }
  }
  const tierNames = ["tier:READY", "tier:FIX_FIRST", "tier:NOT_READY"];
  const factorNames = Array.from(factorSet).sort().map((k) => `factor:${k}`);
  const featureNames = [...tierNames, ...factorNames];

  const X = rows.map((row) => {
    const rowFactors = new Set(row.factorKeys);
    return featureNames.map((name) => {
      if (name.startsWith("tier:")) {
        return row.readinessTier === name.slice(5) ? 1 : 0;
      }
      return rowFactors.has(name.slice(7)) ? 1 : 0;
    });
  });
  const y = rows.map((row) => (row.outcome === OutcomeType.APPROVED ? 1 : 0));

  return { X, y, featureNames };
}

export function fitLogisticRegression(
  X: number[][],
  y: number[],
  featureNames: string[],
  options: { learningRate?: number; iterations?: number; l2?: number } = {}
): LogisticModel {
  const n = X.length;
  const d = featureNames.length;
  const lr = options.learningRate ?? 0.1;
  const iterations = options.iterations ?? 400;
  const l2 = options.l2 ?? 0.01;

  const weights = new Array<number>(d).fill(0);
  let bias = 0;

  for (let iter = 0; iter < iterations; iter++) {
    const gradW = new Array<number>(d).fill(0);
    let gradB = 0;

    for (let i = 0; i < n; i++) {
      let z = bias;
      const xi = X[i];
      for (let j = 0; j < d; j++) {
        z += weights[j] * xi[j];
      }
      const err = sigmoid(z) - y[i];
      gradB += err;
      for (let j = 0; j < d; j++) {
        gradW[j] += err * xi[j];
      }
    }

    bias -= lr * (gradB / n);
    for (let j = 0; j < d; j++) {
      weights[j] -= lr * (gradW[j] / n + l2 * weights[j]);
    }
  }

  return { weights, bias, featureNames };
}

export function predictLogit(model: LogisticModel, x: number[]): number {
  let z = model.bias;
  for (let j = 0; j < model.weights.length; j++) {
    z += model.weights[j] * x[j];
  }
  return z;
}

export function fitPlattCalibration(logits: number[], y: number[], iterations = 300): PlattParams {
  let a = 1;
  let b = 0;
  const n = logits.length;
  const lr = 0.05;

  for (let iter = 0; iter < iterations; iter++) {
    let gradA = 0;
    let gradB = 0;
    for (let i = 0; i < n; i++) {
      const p = sigmoid(a * logits[i] + b);
      const err = p - y[i];
      gradA += err * logits[i];
      gradB += err;
    }
    a -= lr * (gradA / n);
    b -= lr * (gradB / n);
  }

  return { a, b };
}

export function computeBrierScore(probs: number[], y: number[]): number {
  if (probs.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < probs.length; i++) {
    const diff = probs[i] - y[i];
    sum += diff * diff;
  }
  return sum / probs.length;
}

export function buildCalibrationBins(
  probs: number[],
  y: number[],
  numBins = 10
): CalibrationBin[] {
  const bins: Array<{ sumPred: number; sumObs: number; count: number }> = Array.from(
    { length: numBins },
    () => ({ sumPred: 0, sumObs: 0, count: 0 })
  );

  for (let i = 0; i < probs.length; i++) {
    const p = Math.min(0.999999, Math.max(0, probs[i]));
    const idx = Math.floor(p * numBins);
    bins[idx].count += 1;
    bins[idx].sumPred += probs[i];
    bins[idx].sumObs += y[i];
  }

  return bins.map((bin, idx) => {
    const lo = (idx / numBins).toFixed(1);
    const hi = ((idx + 1) / numBins).toFixed(1);
    return {
      binLabel: `${lo}-${hi}`,
      count: bin.count,
      meanPredicted: bin.count > 0 ? bin.sumPred / bin.count : 0,
      observedRate: bin.count > 0 ? bin.sumObs / bin.count : 0,
    };
  });
}

async function main() {
  try {
    const records = await prisma.claimOutcome.findMany({
      orderBy: { createdAt: "asc" },
      select: {
        outcome: true,
        readinessTier: true,
        factorKeysJson: true,
      },
    });

    if (records.length < MIN_CALIBRATION_OUTCOMES) {
      console.log(
        `Insufficient ClaimOutcome records for calibration: found ${records.length}, minimum required is ${MIN_CALIBRATION_OUTCOMES}.`
      );
      console.log(
        "Collect real insurer claim outcomes (APPROVED / QUERIED / REJECTED / PARTIAL) via POST /api/claims/:claimId/outcome before fitting a calibration model."
      );
      return;
    }

    const rows: CalibrationRow[] = records.map((r) => ({
      outcome: r.outcome,
      readinessTier: r.readinessTier,
      factorKeys: Array.isArray(r.factorKeysJson)
        ? r.factorKeysJson.filter((v): v is string => typeof v === "string")
        : [],
    }));

    const { X, y, featureNames } = buildFeatureMatrix(rows);
    const splitIdx = Math.floor(rows.length * 0.8);
    const trainX = X.slice(0, splitIdx);
    const trainY = y.slice(0, splitIdx);
    const calX = X.slice(splitIdx);
    const calY = y.slice(splitIdx);

    const model = fitLogisticRegression(trainX, trainY, featureNames);
    const calLogits = calX.map((xi) => predictLogit(model, xi));
    const platt = fitPlattCalibration(calLogits, calY);
    const calibratedProbs = calLogits.map((z) => sigmoid(platt.a * z + platt.b));
    const brier = computeBrierScore(calibratedProbs, calY);
    const bins = buildCalibrationBins(calibratedProbs, calY);

    console.log(`Calibration Summary (n=${rows.length}, train=${trainX.length}, eval=${calX.length})`);
    console.log(`Platt scaling params: a=${platt.a.toFixed(4)}, b=${platt.b.toFixed(4)}`);
    console.log(`Brier score (eval split): ${brier.toFixed(4)}\n`);
    console.log("Bin       | Count | Mean Pred | Observed Approval");
    console.log("----------|-------|-----------|------------------");
    for (const bin of bins) {
      if (bin.count === 0) continue;
      console.log(
        `${bin.binLabel.padEnd(9)} | ${String(bin.count).padEnd(5)} | ${bin.meanPredicted
          .toFixed(3)
          .padEnd(9)} | ${bin.observedRate.toFixed(3)}`
      );
    }
  } finally {
    await prisma.$disconnect();
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error("Calibration failed:", err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
