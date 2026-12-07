import type { PayoutEstimateDto } from './api';

export interface LocalPayoutInput {
  totalBill: number;
  sumInsured: number;
  hasRoomCap: boolean;
  roomRentCap: number;
  actualRoomRent: number;
  hospitalStayDays: number;
  copayPercent: number;
  consumablesAmount: number;
  consumablesCovered: boolean;
  deductibleRupees: number;
}

export function computeLocalPayoutEstimate(input: LocalPayoutInput): PayoutEstimateDto {
  const totalBill = Math.max(0, Number(input.totalBill) || 0);
  const sumInsured = Math.max(0, Number(input.sumInsured) || 0);
  const effectiveStayDays = Math.max(1, Math.trunc(input.hospitalStayDays || 1));
  const roomRentCap = input.hasRoomCap ? Math.max(0, Number(input.roomRentCap) || 0) : 0;
  const actualRoomRent = Math.max(0, Number(input.actualRoomRent) || 0);
  const consumables = input.consumablesCovered
    ? 0
    : Math.min(totalBill, Math.max(0, Number(input.consumablesAmount) || 0));
  const deductibleInput = Math.max(0, Number(input.deductibleRupees) || 0);
  const copayPercent = Math.min(100, Math.max(0, Number(input.copayPercent) || 0));

  const remainingAfterConsumables = Math.max(0, totalBill - consumables);
  const actualRoomRentTotal = Math.min(actualRoomRent * effectiveStayDays, remainingAfterConsumables);
  const maxRoomRentAllowed = roomRentCap * effectiveStayDays;

  const isRoomCapped = roomRentCap > 0 && actualRoomRent > roomRentCap;
  const roomRatio = isRoomCapped ? roomRentCap / actualRoomRent : 1;
  const proportionateCutRatio = isRoomCapped ? Math.max(0, Math.min(1, 1 - roomRatio)) : 0;

  const totalRoomDeduction = isRoomCapped
    ? Math.round(remainingAfterConsumables * proportionateCutRatio)
    : 0;
  const rawRoomRentExcess = isRoomCapped
    ? Math.min(totalRoomDeduction, Math.max(0, actualRoomRentTotal - maxRoomRentAllowed))
    : 0;
  const roomRentExcessRupees = Math.round(rawRoomRentExcess);
  const roomRentDeductionRupees = Math.max(0, totalRoomDeduction - roomRentExcessRupees);

  const admissibleBeforeDeductible = Math.max(
    0,
    totalBill - consumables - totalRoomDeduction
  );
  const deductibleApplied = Math.min(admissibleBeforeDeductible, deductibleInput);
  const subtotalAfterDeductible = Math.max(0, admissibleBeforeDeductible - deductibleApplied);

  const copayDeduction = Math.round((subtotalAfterDeductible * copayPercent) / 100);
  const rawApprovedPayout = Math.max(0, subtotalAfterDeductible - copayDeduction);
  const netApprovedPayoutRupees =
    sumInsured > 0 ? Math.min(rawApprovedPayout, sumInsured) : 0;
  const sumInsuredCapDeductionRupees = Math.max(
    0,
    rawApprovedPayout - netApprovedPayoutRupees
  );
  const totalOutOfPocketRupees = Math.max(0, totalBill - netApprovedPayoutRupees);
  const coveragePercent =
    totalBill > 0 ? Math.round((netApprovedPayoutRupees / totalBill) * 100) : 0;

  return {
    totalHospitalBillRupees: totalBill,
    netApprovedPayoutRupees,
    roomRentExcessRupees,
    roomRentDeductionRupees,
    consumablesDeductionRupees: consumables,
    copayDeductionRupees: copayDeduction,
    deductibleDeductionRupees: deductibleApplied,
    sumInsuredCapDeductionRupees,
    totalOutOfPocketRupees,
    coveragePercent,
    expectedNetBankCreditRupees: netApprovedPayoutRupees,
    roomRentProportionateDeductionRupees: totalRoomDeduction,
    nonPayableConsumablesRupees: consumables,
    copayShareRupees: copayDeduction,
    deductibleRupees: deductibleApplied,
    proportionateCutRatio: Math.round(proportionateCutRatio * 10000) / 10000,
  };
}
