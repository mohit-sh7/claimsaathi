import { Hono } from "hono";
import { z } from "zod";
import { AppBindings } from "../types";
import { queryAll, withDb } from "../lib/db";
import { mapNonPayable } from "../lib/mappers";
import { callGeminiWithMaskedText } from "../services/piiAndLlm";

const POLICYHOLDER_RIGHTS = [
  {
    id: "timely-cashless-1hr-3hr",
    title: "Cashless Pre-Auth in 1 Hour & Final Discharge in 3 Hours",
    clause: "IRDAI Master Circular on Health Insurance (May 2024)",
    summary:
      "Insurers and TPAs must decide initial cashless requests within 1 hour and grant final discharge authorization within 3 hours of receiving the final bill from the hospital.",
    actionableTip:
      "Note timestamps of hospital bill upload and escalate via the insurer grievance portal if discharge is delayed beyond 3 hours.",
  },
  {
    id: "zero-deduction-beyond-3hr-delay",
    title: "No Extra Hospital Stay Cost Due to TPA Authorization Delay",
    clause: "IRDAI Master Circular on Health Insurance (May 2024)",
    summary:
      "If final discharge authorization takes longer than 3 hours, any additional hospital bed charges levied for the delay must be borne by the insurer from shareholders' funds.",
    actionableTip:
      "Attach timestamped discharge request & insurer approval mails if the hospital bills an extra day due to TPA delay.",
  },
  {
    id: "settlement-interest-15-days",
    title: "15-Day Reimbursement Settlement & Bank Rate + 2% Interest",
    clause: "IRDAI Protection of Policyholders' Interests Regulations, 2024",
    summary:
      "Reimbursement claims must be settled or rejected with reasons within 15 days of receiving the last necessary document, else the insurer pays Bank Rate + 2% interest.",
    actionableTip:
      "Cite the claim acknowledgement date and demand penal interest in your IGMS / Bima Bharosa escalation.",
  },
  {
    id: "moratorium-60-months",
    title: "Moratorium Period Protection After 5 Continuous Years",
    clause: "IRDAI Health Insurance Regulations (60-Month Moratorium)",
    summary:
      "After 60 continuous months of health coverage (including portability), claims cannot be repudiated on grounds of non-disclosure or pre-existing disease except proven fraud.",
    actionableTip:
      "Keep all prior policy schedules and portability certificates in your ClaimSaathi packet.",
  },
  {
    id: "proportionate-deduction-fairness",
    title: "Proportionate Deduction Clarity & Associated Charges",
    clause: "IRDAI Standardization Guidelines (Chapter V)",
    summary:
      "Pharmacy/implant MRP items and non-room-linked diagnostic consumables are generally excluded from room-rent proportionate cuts unless expressly contracted.",
    actionableTip:
      "Challenge flat proportionate cuts applied onto pharmacy implants or stents in your itemized bill breakdown.",
  },
  {
    id: "no-unilateral-repudiation",
    title: "Mandatory Review Committee & Ombudsman Escalation",
    clause: "Insurance Ombudsman Rules & Bima Bharosa (IGMS)",
    summary:
      "No claim may be repudiated without review by a qualified Claims Review Committee, and policyholders have free access to Bima Bharosa & the Insurance Ombudsman.",
    actionableTip:
      "File first with the insurer's Grievance Redressal Officer (GRO), then escalate after 15 days on bimabharosa.irdai.gov.in.",
  },
];

function buildDeterministicGrievanceDraft(input: {
  insurerName: string;
  claimRef: string;
  hospitalName: string;
  billedAmountRupees: number;
  approvedAmountRupees: number;
  delayDays: number;
  disputeReason: string;
  bankRatePct: number;
}) {
  const shortfall = Math.max(0, input.billedAmountRupees - input.approvedAmountRupees);
  const penalRate = Number((input.bankRatePct + 2).toFixed(2));
  const dailyRate = penalRate / 100 / 365;
  const delayInterestRupees =
    input.delayDays > 15 && shortfall > 0
      ? Math.round(shortfall * dailyRate * (input.delayDays - 15))
      : 0;

  const letterText = `To,
The Grievance Redressal Officer (GRO),
${input.insurerName}

Subject: Formal Grievance & Reconsideration Request for Health Claim Ref: ${input.claimRef}

Dear Sir/Madam,

I am writing to formally request a review of Claim Reference ${input.claimRef} pertaining to hospitalization at ${input.hospitalName}.
- Total Billed Amount: Rs. ${input.billedAmountRupees.toLocaleString("en-IN")}
- Approved / Settled Amount: Rs. ${input.approvedAmountRupees.toLocaleString("en-IN")}
- Disputed Shortfall: Rs. ${shortfall.toLocaleString("en-IN")}
- Days Elapsed Since Complete Document Submission: ${input.delayDays} day(s)

Grounds for Review:
${input.disputeReason}

In terms of the IRDAI Master Circular on Health Insurance Business (May 2024) and Protection of Policyholders' Interests Regulations, 2024:
1. Kindly provide a line-by-line itemized deduction sheet mapping any disallowed items to IRDAI Annexure I or exact policy clauses.
2. Under the 15-day claim settlement mandate, delays beyond 15 days attract penal interest at Bank Rate (${input.bankRatePct}%) + 2% = ${penalRate}% p.a. (Estimated penal interest for ${Math.max(0, input.delayDays - 15)} overdue days: Rs. ${delayInterestRupees.toLocaleString("en-IN")}).

Please resolve this grievance within 15 days of receipt, failing which I shall escalate this matter on IRDAI Bima Bharosa (IGMS) and before the Hon'ble Insurance Ombudsman.

Sincerely,
Policyholder / Authorized Claimant`;

  return {
    shortfallRupees: shortfall,
    penalInterestRatePct: penalRate,
    estimatedInterestRupees: delayInterestRupees,
    escalationLinks: {
      bimaBharosa: "https://bimabharosa.irdai.gov.in/",
      ombudsman: "https://www.cioins.co.in/",
    },
    letterText,
  };
}

export const irdaiRoutes = new Hono<AppBindings>();

irdaiRoutes.get("/rights", (c) => {
  return c.json({ rights: POLICYHOLDER_RIGHTS });
});

irdaiRoutes.get("/non-payables", async (c) => {
  const q = (c.req.query("q") || "").trim();
  const listParam = c.req.query("list");
  const listNumber = listParam ? Number(listParam) : null;

  const items = await withDb(c.env, c.executionCtx, (db) => {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (listNumber !== null && [1, 2, 3, 4].includes(listNumber)) {
      params.push(listNumber);
      clauses.push(`list_number = $${params.length}`);
    }
    if (q) {
      params.push(`%${q}%`);
      const p = `$${params.length}`;
      clauses.push(`(item_name ILIKE ${p} OR category ILIKE ${p})`);
    }
    const whereSql = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    return queryAll<Record<string, unknown>>(
      db,
      `SELECT * FROM irdai_non_payables ${whereSql} ORDER BY list_number ASC, sl_no ASC LIMIT 250`,
      params
    );
  });

  return c.json({ total: items.length, items: items.map(mapNonPayable) });
});

irdaiRoutes.post("/grievance-draft", async (c) => {
  const raw = await c.req.json();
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
    .parse(raw);

  const draft = buildDeterministicGrievanceDraft(body);

  if (body.enhanceWithAi) {
    try {
      const aiResult = await callGeminiWithMaskedText(
        c.env,
        draft.letterText,
        "Polish this IRDAI grievance letter to be crisp, polite, and legally accurate under IRDAI Master Circular 2024 without changing any rupee amounts or percentages."
      );
      if (aiResult) {
        return c.json({
          ...draft,
          letterText: aiResult.output,
          mode: "gemini-polished",
        });
      }
    } catch {
      // Fall through cleanly to deterministic draft
    }
  }

  return c.json({ ...draft, mode: "deterministic" });
});
