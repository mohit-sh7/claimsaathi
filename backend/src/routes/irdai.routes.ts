import { Router } from "express";
import { z } from "zod";
import { prisma } from "../db/prisma";
import { callGeminiWithMaskedText } from "../services/piiMasker.service";

export const irdaiRouter = Router();

export const IRDAI_POLICYHOLDER_RIGHTS = [
  {
    id: "IRDAI-RIGHT-01",
    title: "30-Day Mandatory Claim Settlement Rule",
    circularRef: "IRDAI Master Circular on Health Insurance Business (2024)",
    summary:
      "Insurers and TPAs must settle or decide reimbursement claims within 30 days of receiving all required documents (and cashless pre-auth within 1–3 hours at discharge).",
    penaltyRule:
      "Delay beyond 30 days attracts mandatory penal interest at 2% per annum above the prevailing bank rate.",
  },
  {
    id: "IRDAI-RIGHT-02",
    title: "Standardized Non-Payables (Annexure I Lists I–IV)",
    circularRef: "IRDAI Guidelines on Standardization in Health Insurance",
    summary:
      "Only items explicitly listed under IRDAI Annexure I Lists I–IV (toiletries, non-medical consumables, admin/registration fees) can be deducted as non-payables unless covered by a consumables rider.",
    penaltyRule:
      "Insurers cannot arbitrarily classify core medical procedures, implants, or prescribed medicines as non-medical consumables.",
  },
  {
    id: "IRDAI-RIGHT-03",
    title: "Proportionate Deduction Transparency",
    circularRef: "IRDAI Master Circular — Associate Medical Expenses",
    summary:
      "If you choose a room higher than your policy's room-rent cap, proportionate cuts apply only to associated charges (doctor, OT, diagnostics)—not to pharmacy, implants, or fixed consumables.",
    penaltyRule:
      "Ask the TPA for a line-by-line deduction sheet verifying pharmacy and implant bills were excluded from proportionate cuts.",
  },
  {
    id: "IRDAI-RIGHT-04",
    title: "5-Year Moratorium Period",
    circularRef: "IRDAI Health Insurance Regulations 2024",
    summary:
      "After 60 continuous months (5 years) of coverage, no health insurance claim can be contested or rejected on grounds of non-disclosure or pre-existing disease (except proven fraud).",
    penaltyRule: "Any rejection citing old non-disclosure beyond 60 months is invalid under IRDAI rules.",
  },
  {
    id: "IRDAI-RIGHT-05",
    title: "Bima Bharosa & Insurance Ombudsman Escalation",
    circularRef: "Insurance Ombudsman Rules & IRDAI IGMS (Bima Bharosa)",
    summary:
      "If your claim is unfairly rejected, underpaid, or unanswered after 15–30 days from filing a grievance with the insurer, you can escalate for free to the Insurance Ombudsman for claims up to ₹50 Lakhs.",
    penaltyRule: "Zero filing fee; awards up to ₹50 Lakhs are binding on the insurer.",
  },
];

export function buildDeterministicGrievanceDraft(input: {
  insurerName: string;
  claimRef: string;
  hospitalName: string;
  billedAmountRupees: number;
  approvedAmountRupees: number;
  delayDays: number;
  disputeReason: string;
  bankRatePct: number;
}): {
  subject: string;
  interestRateAppliedPct: number;
  estimatedPenaltyInterestRupees: number;
  letterText: string;
} {
  const unpaidRupees = Math.max(0, input.billedAmountRupees - input.approvedAmountRupees);
  const interestRateAppliedPct = input.bankRatePct + 2; // IRDAI mandatory bank rate + 2%
  const estimatedPenaltyInterestRupees =
    input.delayDays > 30
      ? Math.round((unpaidRupees * (interestRateAppliedPct / 100) * (input.delayDays - 30)) / 365)
      : 0;

  const subject = `Formal Grievance & IRDAI Master Circular Escalation — Claim ${input.claimRef} (${input.insurerName})`;

  const lines = [
    `To: The Grievance Redressal Officer (GRO), ${input.insurerName}`,
    `Subject: ${subject}`,
    "",
    "Dear Sir/Madam,",
    "",
    `I am writing regarding Health Insurance Claim Reference ${input.claimRef} for hospitalization at ${input.hospitalName}.`,
    `Total Billed Amount: ₹${input.billedAmountRupees.toLocaleString("en-IN")} | Approved/Offered Amount: ₹${input.approvedAmountRupees.toLocaleString("en-IN")} | Disputed/Pending Balance: ₹${unpaidRupees.toLocaleString("en-IN")}.`,
    "",
    `Grounds of Dispute: ${input.disputeReason}`,
    "",
  ];

  if (input.delayDays > 30) {
    lines.push(
      `1. Statutory Delay Interest: As ${input.delayDays} days have elapsed since complete document submission (exceeding the 30-day IRDAI settlement limit), I request mandatory penal interest at ${interestRateAppliedPct}% p.a. (Bank Rate + 2%), estimated at ₹${estimatedPenaltyInterestRupees.toLocaleString("en-IN")} so far.`
    );
  }

  lines.push(
    "2. Itemized Justification Request: Under IRDAI Guidelines on Standardization in Health Insurance, please provide a clause-by-clause itemized deduction statement referencing exact policy wordings and IRDAI Annexure I items.",
    "",
    "If this grievance is not resolved satisfactorily within 15 days, I will escalate this matter to the IRDAI Bima Bharosa Portal (IGMS) and the jurisdictional Insurance Ombudsman.",
    "",
    "Sincerely,",
    "[Policyholder Name / Signature]"
  );

  return {
    subject,
    interestRateAppliedPct,
    estimatedPenaltyInterestRupees,
    letterText: lines.join("\n"),
  };
}

irdaiRouter.get("/rights", (_req, res) => {
  res.json({ rights: IRDAI_POLICYHOLDER_RIGHTS });
});

irdaiRouter.get("/non-payables", async (req, res, next) => {
  try {
    const listNumber = req.query.listNumber ? Number(req.query.listNumber) : undefined;
    const q = typeof req.query.q === "string" ? req.query.q.trim().toLowerCase() : "";

    const items = await prisma.irdaiNonPayable.findMany({
      where: {
        ...(listNumber && [1, 2, 3, 4].includes(listNumber) ? { listNumber } : {}),
      },
      orderBy: [{ listNumber: "asc" }, { slNo: "asc" }],
    });

    const filtered = q
      ? items.filter(
          (i) =>
            i.itemName.toLowerCase().includes(q) ||
            i.category.toLowerCase().includes(q) ||
            i.keywords.some((k) => k.toLowerCase().includes(q))
        )
      : items;

    res.json({ count: filtered.length, items: filtered });
  } catch (err) {
    next(err);
  }
});

irdaiRouter.post("/grievance-draft", async (req, res, next) => {
  try {
    const body = z
      .object({
        insurerName: z.string().min(2).max(120),
        claimRef: z.string().min(2).max(60),
        hospitalName: z.string().min(2).max(120),
        billedAmountRupees: z.number().positive(),
        approvedAmountRupees: z.number().nonnegative().default(0),
        delayDays: z.number().int().nonnegative().default(0),
        disputeReason: z.string().min(5).max(800),
        bankRatePct: z.number().min(1).max(15).default(6.5),
        enhanceWithAi: z.boolean().default(false),
      })
      .parse(req.body);

    const draft = buildDeterministicGrievanceDraft(body);

    if (body.enhanceWithAi) {
      try {
        const aiResult = await callGeminiWithMaskedText(
          draft.letterText,
          "Polish this IRDAI grievance letter to be crisp, polite, and legally accurate under IRDAI Master Circular 2024 without changing any rupee amounts or percentages."
        );
        if (aiResult) {
          res.json({
            ...draft,
            letterText: aiResult.output,
            mode: "gemini-polished",
          });
          return;
        }
      } catch {
        // Fall through cleanly to deterministic draft when Gemini is unavailable
      }
    }

    res.json({ ...draft, mode: "deterministic" });
  } catch (err) {
    next(err);
  }
});
