import React, { useEffect, useState } from 'react';
import { Calculator, CheckCircle2 } from 'lucide-react';
import { apiJson } from '../lib/api';

interface PayoutEstimateApiResponse {
  netApprovedPayoutRupees?: number;
  estimatedPayableRupees?: number;
  estimatedPayablePaise?: number;
  totalOutOfPocketRupees?: number;
  outOfPocketRupees?: number;
  roomRentExcessRupees?: number;
  roomRentDeductionRupees?: number;
  roomDeductionRupees?: number;
  consumablesDeductionRupees?: number;
  copayDeductionRupees?: number;
  deductibleDeductionRupees?: number;
  sumInsuredCapDeductionRupees?: number;
  coveragePercent?: number;
  note?: string;
}

export interface PayoutPreset {
  id: string;
  name: string;
  hasRoomCap: boolean;
  roomCapPercentOfSI?: number;
  roomRentCap: number;
  copayPercent: number;
  consumablesCovered: boolean;
}

interface PayoutCalculatorProps {
  activePreset?: PayoutPreset | null;
  embedded?: boolean;
}

const sanitizeNonNegative = (value: string): number => {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
};

export const PayoutCalculator: React.FC<PayoutCalculatorProps> = ({
  activePreset,
  embedded = false,
}) => {
  const [totalBill, setTotalBill] = useState<number>(250000);
  const [sumInsured, setSumInsured] = useState<number>(500000);
  const [hasRoomCap, setHasRoomCap] = useState<boolean>(true);
  const [roomRentCap, setRoomRentCap] = useState<number>(5000); // Daily limit
  const [actualRoomRent, setActualRoomRent] = useState<number>(8000); // Daily actual
  const [hospitalStayDays, setHospitalStayDays] = useState<number>(4);
  const [copayPercent, setCopayPercent] = useState<number>(10);
  const [consumablesAmount, setConsumablesAmount] = useState<number>(18000);
  const [consumablesCovered, setConsumablesCovered] = useState<boolean>(false);
  const [deductibleRupees, setDeductibleRupees] = useState<number>(0);
  const [apiEstimate, setApiEstimate] = useState<PayoutEstimateApiResponse | null>(null);

  useEffect(() => {
    if (!activePreset) return;
    setHasRoomCap(activePreset.hasRoomCap);
    if (activePreset.hasRoomCap) {
      const cap = activePreset.roomCapPercentOfSI
        ? Math.round((sumInsured * activePreset.roomCapPercentOfSI) / 100)
        : activePreset.roomRentCap;
      setRoomRentCap(cap);
    }
    setCopayPercent(activePreset.copayPercent);
    setConsumablesCovered(activePreset.consumablesCovered);
    // Only re-apply preset defaults when the selected preset changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activePreset?.id]);

  // Local instant calculations (immediate UI baseline + offline fallback)
  const effectiveStayDays = Math.max(1, hospitalStayDays);
  const effectiveConsumables = consumablesCovered ? 0 : Math.min(consumablesAmount, totalBill);
  const actualRoomRentTotal = Math.min(actualRoomRent * effectiveStayDays, totalBill);
  const maxRoomRentAllowed = hasRoomCap ? roomRentCap * effectiveStayDays : actualRoomRentTotal;

  // Fetch live server payout estimate with 250ms debounce
  useEffect(() => {
    let cancelled = false;
    const timer = window.setTimeout(() => {
      apiJson<PayoutEstimateApiResponse>(
        '/api/payout-estimate',
        {
          method: 'POST',
          body: JSON.stringify({
            totalHospitalBillRupees: totalBill,
            sumInsuredRupees: sumInsured,
            policyRoomCapPerDayRupees: hasRoomCap ? roomRentCap : 0,
            actualRoomRentPerDayRupees: actualRoomRent,
            hospitalStayDays: effectiveStayDays,
            copayPct: copayPercent,
            consumablesRupees: effectiveConsumables,
            deductibleRupees,
          }),
        },
        { skipUnauthorizedCallback: true }
      )
        .then((res) => {
          if (!cancelled && res && typeof res === 'object') {
            setApiEstimate(res);
          }
        })
        .catch(() => {
          if (!cancelled) {
            setApiEstimate(null);
          }
        });
    }, 250);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [
    totalBill,
    sumInsured,
    hasRoomCap,
    roomRentCap,
    actualRoomRent,
    effectiveStayDays,
    copayPercent,
    effectiveConsumables,
    deductibleRupees,
  ]);

  // 1. Room rent excess
  const localRoomRentExcess = hasRoomCap ? Math.max(0, actualRoomRentTotal - maxRoomRentAllowed) : 0;

  // 2. Proportionate deduction multiplier if room rent capped and actual > cap
  const isRoomCapped = hasRoomCap && actualRoomRent > roomRentCap && actualRoomRent > 0;
  const roomRatio = isRoomCapped ? roomRentCap / actualRoomRent : 1;
  const associatedMedicalCharges = Math.max(0, totalBill - effectiveConsumables - actualRoomRentTotal);
  const localRoomDeductionAmount = isRoomCapped
    ? Math.round(associatedMedicalCharges * (1 - roomRatio))
    : 0;

  // 3. Consumables deduction (0 if covered via rider/policy)
  const localConsumablesDeduction = effectiveConsumables;

  // 4. Co-pay & deductible calculation on remaining eligible bill
  const subtotalAfterRoom = Math.max(
    0,
    totalBill - localRoomRentExcess - localRoomDeductionAmount - localConsumablesDeduction - deductibleRupees
  );
  const localCopayDeduction = Math.round(subtotalAfterRoom * (copayPercent / 100));

  // 5. Final Approved Payout (capped by Policy Sum Insured)
  const rawApprovedPayout = Math.max(0, subtotalAfterRoom - localCopayDeduction);
  const localNetApprovedPayout = sumInsured > 0 ? Math.min(rawApprovedPayout, sumInsured) : 0;
  const localSumInsuredCapDeduction = Math.max(0, rawApprovedPayout - localNetApprovedPayout);

  const serverNetRupees =
    apiEstimate?.netApprovedPayoutRupees ??
    apiEstimate?.estimatedPayableRupees ??
    (typeof apiEstimate?.estimatedPayablePaise === 'number'
      ? Math.round(apiEstimate.estimatedPayablePaise / 100)
      : undefined);

  const roomRentExcess = apiEstimate?.roomRentExcessRupees ?? localRoomRentExcess;
  const roomDeductionAmount =
    apiEstimate?.roomDeductionRupees ??
    apiEstimate?.roomRentDeductionRupees ??
    localRoomDeductionAmount;
  const consumablesDeduction = apiEstimate?.consumablesDeductionRupees ?? localConsumablesDeduction;
  const copayDeduction = apiEstimate?.copayDeductionRupees ?? localCopayDeduction;
  const sumInsuredCapDeduction =
    apiEstimate?.sumInsuredCapDeductionRupees ?? localSumInsuredCapDeduction;
  const netApprovedPayout =
    typeof serverNetRupees === 'number' ? serverNetRupees : localNetApprovedPayout;
  const totalOutofPocket =
    apiEstimate?.totalOutOfPocketRupees ??
    apiEstimate?.outOfPocketRupees ??
    Math.max(0, Math.round(totalBill - netApprovedPayout));
  const coveragePercent =
    apiEstimate?.coveragePercent ??
    (totalBill > 0 ? Math.round((netApprovedPayout / totalBill) * 100) : 0);
  const payoutBarPercent = totalBill > 0 ? (netApprovedPayout / totalBill) * 100 : 0;
  const copayBarPercent = totalBill > 0 ? (copayDeduction / totalBill) * 100 : 0;
  const deductionBarPercent = Math.max(0, 100 - payoutBarPercent - copayBarPercent);

  const content = (
    <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 space-y-6">
      {!embedded && (
        <div className="max-w-2xl space-y-2">
          <p className="text-xs font-semibold text-teal-700 uppercase tracking-wider">
            Payout Estimator
          </p>
          <h2 className="text-2xl sm:text-3xl font-bold text-slate-900 font-heading tracking-tight">
            Estimate net claim payout &amp; out-of-pocket share
          </h2>
        </div>
      )}

      {/* Mobile Top Payout Summary Strip */}
      <div className="lg:hidden bg-gradient-to-br from-emerald-950 to-emerald-900 text-white rounded-2xl p-4 shadow-md border border-emerald-800/70 flex items-center justify-between gap-3">
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-wider text-emerald-300">
            Est. Net Payout ({coveragePercent}%)
          </p>
          <p className="text-xl font-bold font-heading tracking-tight">
            ₹{netApprovedPayout.toLocaleString('en-IN')}
          </p>
        </div>
        <div className="text-right">
          <p className="text-[11px] font-medium text-emerald-200/80">
            Out-of-pocket
          </p>
          <p className="text-sm font-bold text-amber-300">
            ₹{totalOutofPocket.toLocaleString('en-IN')}
          </p>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        
        {/* Controls Panel */}
        <div className="lg:col-span-7 bg-white rounded-2xl border border-slate-200/90 p-5 sm:p-6 shadow-xs space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
            <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
              <Calculator className="w-4 h-4 text-emerald-700" />
              <span>Claim &amp; Policy Inputs</span>
            </h3>
            {activePreset && (
              <span className="text-[11px] font-semibold text-emerald-800 bg-emerald-50 border border-emerald-200 px-2.5 py-0.5 rounded-full">
                {activePreset.name}
              </span>
            )}
          </div>

          {/* Total Bill & Sum Insured */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-slate-700">Total Hospital Bill (₹)</label>
              <input
                type="number"
                min="0"
                step="5000"
                value={totalBill}
                onChange={(e) => setTotalBill(sanitizeNonNegative(e.target.value))}
                className="w-full bg-slate-50 border border-slate-200 font-mono font-semibold text-sm rounded-xl p-2.5 outline-none focus:ring-2 focus:ring-emerald-600 focus:bg-white"
              />
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-slate-700">Policy Sum Insured (₹)</label>
              <input
                type="number"
                min="0"
                step="50000"
                value={sumInsured}
                onChange={(e) => setSumInsured(sanitizeNonNegative(e.target.value))}
                className="w-full bg-slate-50 border border-slate-200 font-mono font-semibold text-sm rounded-xl p-2.5 outline-none focus:ring-2 focus:ring-emerald-600 focus:bg-white"
              />
            </div>
          </div>

          {/* Room Rent Daily Limit vs Actual */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label className="text-xs font-semibold text-slate-700">Room Cap / Day</label>
                <button
                  type="button"
                  onClick={() => setHasRoomCap((prev) => !prev)}
                  className={`text-[10px] font-semibold px-2 py-0.5 rounded-full border cursor-pointer transition-colors ${
                    !hasRoomCap
                      ? 'bg-emerald-700 text-white border-emerald-700'
                      : 'bg-slate-100 text-slate-600 border-slate-200 hover:bg-slate-200'
                  }`}
                >
                  {hasRoomCap ? 'No Cap' : 'Uncapped'}
                </button>
              </div>
              <input
                type="number"
                min="0"
                step="500"
                disabled={!hasRoomCap}
                value={hasRoomCap ? roomRentCap : 0}
                onChange={(e) => setRoomRentCap(sanitizeNonNegative(e.target.value))}
                className="w-full bg-slate-50 disabled:bg-slate-100 disabled:text-slate-400 border border-slate-200 font-mono text-xs font-semibold rounded-xl p-2.5 outline-none focus:ring-2 focus:ring-emerald-600 focus:bg-white"
              />
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-slate-700">Actual Rent / Day</label>
              <input
                type="number"
                min="0"
                step="500"
                value={actualRoomRent}
                onChange={(e) => setActualRoomRent(sanitizeNonNegative(e.target.value))}
                className="w-full bg-slate-50 border border-slate-200 font-mono text-xs font-semibold rounded-xl p-2.5 outline-none focus:ring-2 focus:ring-emerald-600 focus:bg-white"
              />
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-slate-700">Stay (Days)</label>
              <input
                type="number"
                min="1"
                max="60"
                value={hospitalStayDays}
                onChange={(e) => setHospitalStayDays(Math.max(1, sanitizeNonNegative(e.target.value)))}
                className="w-full bg-slate-50 border border-slate-200 font-mono text-xs font-semibold rounded-xl p-2.5 outline-none focus:ring-2 focus:ring-emerald-600 focus:bg-white"
              />
            </div>
          </div>

          {/* Co-pay, Consumables & Deductible */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-slate-700">Co-pay Clause (%)</label>
              <div className="flex gap-1.5">
                {[0, 10, 20].map((val) => (
                  <button
                    key={val}
                    type="button"
                    onClick={() => setCopayPercent(val)}
                    className={`flex-1 py-2 text-xs font-semibold rounded-xl border transition-colors cursor-pointer ${
                      copayPercent === val
                        ? 'bg-emerald-700 text-white border-emerald-700'
                        : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-emerald-50/60'
                    }`}
                  >
                    {val}%
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label className="text-xs font-semibold text-slate-700">Consumables (₹)</label>
                <button
                  type="button"
                  onClick={() => setConsumablesCovered((prev) => !prev)}
                  className={`text-[10px] font-semibold px-2 py-0.5 rounded-full border cursor-pointer transition-colors ${
                    consumablesCovered
                      ? 'bg-emerald-700 text-white border-emerald-700'
                      : 'bg-slate-100 text-slate-600 border-slate-200 hover:bg-slate-200'
                  }`}
                >
                  {consumablesCovered ? 'Covered' : 'Non-Payable'}
                </button>
              </div>
              <input
                type="number"
                min="0"
                step="1000"
                value={consumablesAmount}
                onChange={(e) => setConsumablesAmount(sanitizeNonNegative(e.target.value))}
                className="w-full bg-slate-50 border border-slate-200 font-mono text-xs font-semibold rounded-xl p-2.5 outline-none focus:ring-2 focus:ring-emerald-600 focus:bg-white"
              />
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-slate-700">Deductible (₹)</label>
              <input
                type="number"
                min="0"
                step="1000"
                value={deductibleRupees}
                onChange={(e) => setDeductibleRupees(sanitizeNonNegative(e.target.value))}
                className="w-full bg-slate-50 border border-slate-200 font-mono text-xs font-semibold rounded-xl p-2.5 outline-none focus:ring-2 focus:ring-emerald-600 focus:bg-white"
              />
            </div>
          </div>

        </div>

        {/* Results Summary Card */}
        <div className="lg:col-span-5 bg-white border border-slate-200/90 rounded-2xl p-5 sm:p-6 shadow-xs space-y-5">
          
          <div className="border-b border-slate-100 pb-3 flex items-center justify-between">
            <h3 className="font-semibold text-sm text-slate-900">Settlement Estimate</h3>
            <span
              className={`text-[11px] px-2.5 py-0.5 rounded-full font-medium ${
                apiEstimate
                  ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                  : 'bg-slate-100 text-slate-700'
              }`}
            >
              {apiEstimate ? 'Live Server Calc' : 'IRDAI Rules'}
            </span>
          </div>

          {/* Main Net Payout Hero */}
          <div className="bg-slate-50 border border-slate-200/80 rounded-xl p-4 text-center space-y-2">
            <p className="text-[11px] text-slate-500 font-semibold uppercase tracking-wider">
              Expected Bank Credit
            </p>
            <p className="text-3xl sm:text-4xl font-bold font-heading text-emerald-700 tabular-nums">
              ₹{netApprovedPayout.toLocaleString('en-IN')}
            </p>
            <p className="text-[11px] font-medium text-slate-600 tabular-nums">
              {coveragePercent}% of total hospital bill covered
            </p>

            {/* Visual Payout Breakdown Bar */}
            <div className="pt-1.5 space-y-1.5">
              <div className="h-2 w-full rounded-full bg-slate-200 overflow-hidden flex">
                <div
                  className="h-full bg-emerald-600 transition-all duration-300"
                  style={{ width: `${payoutBarPercent}%` }}
                  title="Insurer Payout"
                />
                <div
                  className="h-full bg-amber-400 transition-all duration-300"
                  style={{ width: `${copayBarPercent}%` }}
                  title="Co-pay Share"
                />
                <div
                  className="h-full bg-rose-400 transition-all duration-300"
                  style={{ width: `${deductionBarPercent}%` }}
                  title="Deductions & Excess"
                />
              </div>
              <div className="flex items-center justify-center gap-4 text-[10px] font-medium text-slate-500">
                <span className="flex items-center gap-1">
                  <span className="w-2 h-2 rounded-full bg-emerald-600" /> Payout
                </span>
                <span className="flex items-center gap-1">
                  <span className="w-2 h-2 rounded-full bg-amber-400" /> Co-pay
                </span>
                <span className="flex items-center gap-1">
                  <span className="w-2 h-2 rounded-full bg-rose-400" /> Deductions
                </span>
              </div>
            </div>
          </div>

          {/* Deduction Items Breakdown */}
          <div className="space-y-2 text-xs text-slate-700 tabular-nums">
            <div className="flex justify-between items-center py-1 border-b border-slate-100">
              <span className="text-slate-500">Total Hospital Bill</span>
              <span className="font-semibold text-slate-900">₹{totalBill.toLocaleString('en-IN')}</span>
            </div>

            {roomRentExcess > 0 && (
              <div className="flex justify-between items-center py-1 border-b border-slate-100 text-rose-700">
                <span>Excess Room Rent</span>
                <span className="font-semibold">- ₹{roomRentExcess.toLocaleString('en-IN')}</span>
              </div>
            )}

            {roomDeductionAmount > 0 && (
              <div className="flex justify-between items-center py-1 border-b border-slate-100 text-rose-700">
                <span>Proportionate Deduction</span>
                <span className="font-semibold">- ₹{roomDeductionAmount.toLocaleString('en-IN')}</span>
              </div>
            )}

            {consumablesDeduction > 0 && (
              <div className="flex justify-between items-center py-1 border-b border-slate-100 text-rose-700">
                <span>Non-Payable Consumables</span>
                <span className="font-semibold">- ₹{consumablesDeduction.toLocaleString('en-IN')}</span>
              </div>
            )}

            {consumablesCovered && effectiveConsumables > 0 && (
              <div className="flex justify-between items-center py-1 border-b border-slate-100 text-emerald-700">
                <span>Consumables (Rider Covered)</span>
                <span className="font-semibold">₹0 deducted</span>
              </div>
            )}

            {copayDeduction > 0 && (
              <div className="flex justify-between items-center py-1 border-b border-slate-100 text-amber-700">
                <span>Co-pay Share ({copayPercent}%)</span>
                <span className="font-semibold">- ₹{copayDeduction.toLocaleString('en-IN')}</span>
              </div>
            )}

            {sumInsuredCapDeduction > 0 && (
              <div className="flex justify-between items-center py-1 border-b border-slate-100 text-rose-700">
                <span>Above Sum Insured Limit</span>
                <span className="font-semibold">- ₹{sumInsuredCapDeduction.toLocaleString('en-IN')}</span>
              </div>
            )}

            <div className="flex justify-between items-center pt-1.5 font-bold text-slate-900 text-sm">
              <span>Your Out-of-Pocket Share</span>
              <span className="text-rose-700">₹{totalOutofPocket.toLocaleString('en-IN')}</span>
            </div>
          </div>

          <div className="p-3 bg-emerald-50 border border-emerald-200/80 rounded-xl text-xs text-emerald-900 space-y-1">
            <p className="font-semibold flex items-center gap-1.5">
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-700" />
              <span>Note</span>
            </p>
            <p className="text-[11px] leading-relaxed text-emerald-900/85">
              {consumablesCovered
                ? isRoomCapped
                  ? `Consumables are covered, but staying above room cap triggers a ₹${roomDeductionAmount.toLocaleString('en-IN')} proportionate cut.`
                  : 'Consumables are covered and room rent stays within your limit.'
                : `A Consumables Rider can save up to ₹${consumablesDeduction.toLocaleString('en-IN')} on gloves, syringes, and non-medical items.`}
            </p>
          </div>

        </div>

      </div>
    </div>
  );

  if (embedded) {
    return content;
  }

  return (
    <section id="payout-calculator" className="scroll-mt-20 py-14 sm:py-16 bg-white">
      {content}
    </section>
  );
};
