import { runInsuranceRulesEngine } from "./rulesEngine.service";

export interface PayoutEstimateInput {
  totalHospitalBillRupees: number;
  sumInsuredRupees: number;
  policyRoomCapPerDayRupees: number;
  actualRoomRentPerDayRupees: number;
  hospitalStayDays: number;
  copayPct: number;
  consumablesRupees: number;
  deductibleRupees: number;
}

export interface PayoutEstimateResponse {
  // Primary frontend PayoutCalculator contract fields
  totalHospitalBillRupees: number;
  netApprovedPayoutRupees: number;
  roomRentExcessRupees: number;
  roomRentDeductionRupees: number;
  consumablesDeductionRupees: number;
  copayDeductionRupees: number;
  deductibleDeductionRupees: number;
  sumInsuredCapDeductionRupees: number;
  totalOutOfPocketRupees: number;
  coveragePercent: number;
  // Backwards-compatible aliases kept for InteractiveAuditWidget and legacy callers
  expectedNetBankCreditRupees: number;
  roomRentProportionateDeductionRupees: number;
  nonPayableConsumablesRupees: number;
  copayShareRupees: number;
  deductibleRupees: number;
  proportionateCutRatio: number;
}

export function computePayoutEstimate(input: PayoutEstimateInput): PayoutEstimateResponse {
  const effectiveStayDays = Math.max(1, Math.trunc(input.hospitalStayDays || 1));
  const totalBillRupees = Math.max(0, Number(input.totalHospitalBillRupees) || 0);
  const sumInsuredRupees = Math.max(0, Number(input.sumInsuredRupees) || 0);
  const capPerDayRupees = Math.max(0, Number(input.policyRoomCapPerDayRupees) || 0);
  const actualRoomPerDayRupees = Math.max(0, Number(input.actualRoomRentPerDayRupees) || 0);
  const consumablesRupees = Math.min(totalBillRupees, Math.max(0, Number(input.consumablesRupees) || 0));
  const deductibleInputRupees = Math.max(0, Number(input.deductibleRupees) || 0);
  const copayPct = Math.min(100, Math.max(0, Number(input.copayPct) || 0));

  const totalPaise = Math.round(totalBillRupees * 100);
  const consumablesPaise = Math.round(consumablesRupees * 100);
  const remainingPaise = Math.max(0, totalPaise - consumablesPaise);

  const result = runInsuranceRulesEngine({
    lineItems: [
      ...(consumablesPaise > 0
        ? [
            {
              page: 1,
              description: "Medical Consumables / Gloves / Syringes",
              qty: 1,
              ratePaise: consumablesPaise,
              amountPaise: consumablesPaise,
              minConfidence: 1,
              rowText: "Consumables",
            },
          ]
        : []),
      {
        page: 1,
        description: "Hospital Room & Associated Treatment Charges",
        qty: effectiveStayDays,
        ratePaise: Math.round(remainingPaise / effectiveStayDays),
        amountPaise: remainingPaise,
        minConfidence: 1,
        rowText: "Hospitalization",
      },
    ],
    overrideTotalBilledPaise: totalPaise,
    billedRoomRatePerDayPaise: Math.round(actualRoomPerDayRupees * 100),
    policy: {
      sumInsuredPaise: BigInt(Math.round(sumInsuredRupees * 100)),
      inceptionDate: new Date("2020-01-01"),
      roomRentCapPaise: BigInt(Math.round(capPerDayRupees * 100)),
      copayPct,
      deductiblePaise: BigInt(Math.round(deductibleInputRupees * 100)),
      subLimitsJson: {},
      waitingPeriodsJson: {},
    },
    nonPayableRules: [
      {
        listNumber: 2,
        slNo: 1,
        itemName: "Non-Payable Consumables",
        category: "Consumables",
        keywords: ["consumables", "gloves", "syringes"],
      },
    ],
  });

  // Split single engine roomRentDeductionPaise cleanly into excess + proportionate parts without double counting
  const totalRoomDeductionPaise = Number(result.roomRentDeductionPaise);
  const totalRoomDeductionRupees = Math.round(totalRoomDeductionPaise / 100);
  let roomRentExcessRupees = 0;
  let roomRentDeductionRupees = 0;

  if (totalRoomDeductionPaise > 0 && capPerDayRupees > 0 && actualRoomPerDayRupees > capPerDayRupees) {
    const actualRoomTotalPaise = Math.min(
      Math.round(actualRoomPerDayRupees * 100) * effectiveStayDays,
      remainingPaise
    );
    const allowedRoomPaise = Math.round(capPerDayRupees * 100) * effectiveStayDays;
    const rawExcessPaise = Math.min(totalRoomDeductionPaise, Math.max(0, actualRoomTotalPaise - allowedRoomPaise));
    roomRentExcessRupees = Math.min(totalRoomDeductionRupees, Math.round(rawExcessPaise / 100));
    roomRentDeductionRupees = totalRoomDeductionRupees - roomRentExcessRupees;
  }

  const preCapAdmissiblePaise = Math.max(
    0,
    Number(
      result.totalBilledPaise -
        result.nonPayableDeductionPaise -
        result.roomRentDeductionPaise -
        result.deductibleAppliedPaise -
        result.copayDeductionPaise
    )
  );
  const netApprovedPaise = Number(result.estimatedPayablePaise);
  const sumInsuredCapDeductionPaise = Math.max(0, preCapAdmissiblePaise - netApprovedPaise);

  const totalHospitalBillOut = Math.round(Number(result.totalBilledPaise) / 100);
  const netApprovedPayoutRupees = Math.round(netApprovedPaise / 100);
  const consumablesDeductionRupees = Math.round(Number(result.nonPayableDeductionPaise) / 100);
  const copayDeductionRupees = Math.round(Number(result.copayDeductionPaise) / 100);
  const deductibleDeductionRupees = Math.round(Number(result.deductibleAppliedPaise) / 100);
  const sumInsuredCapDeductionRupees = Math.round(sumInsuredCapDeductionPaise / 100);
  const totalOutOfPocketRupees = Math.max(0, totalHospitalBillOut - netApprovedPayoutRupees);
  const coveragePercent =
    totalHospitalBillOut > 0
      ? Math.round((netApprovedPayoutRupees / totalHospitalBillOut) * 100)
      : 0;

  return {
    totalHospitalBillRupees: totalHospitalBillOut,
    netApprovedPayoutRupees,
    roomRentExcessRupees,
    roomRentDeductionRupees,
    consumablesDeductionRupees,
    copayDeductionRupees,
    deductibleDeductionRupees,
    sumInsuredCapDeductionRupees,
    totalOutOfPocketRupees,
    coveragePercent,
    expectedNetBankCreditRupees: netApprovedPayoutRupees,
    roomRentProportionateDeductionRupees: totalRoomDeductionRupees,
    nonPayableConsumablesRupees: consumablesDeductionRupees,
    copayShareRupees: copayDeductionRupees,
    deductibleRupees: deductibleDeductionRupees,
    proportionateCutRatio: result.proportionateCutRatio,
  };
}
