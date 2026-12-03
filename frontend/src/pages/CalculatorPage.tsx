import React, { useState } from 'react';
import { 
  Building2, 
  ArrowRight,
  FileCheck
} from 'lucide-react';
import { PayoutCalculator, PayoutPreset } from '../components/PayoutCalculator';
import { Breadcrumb } from '../components/Breadcrumb';

interface CalculatorPageProps {
  onBackToHome: () => void;
  onNavigateToAudit: () => void;
}

interface InsurerPresetItem extends PayoutPreset {
  roomCapLabel: string;
  copayLabel: string;
  consumablesCoverLabel: string;
}

const INSURER_PRESETS: InsurerPresetItem[] = [
  {
    id: 'hdfc',
    name: 'HDFC ERGO Optima Secure',
    roomCapLabel: 'No Cap',
    copayLabel: '0%',
    consumablesCoverLabel: 'Covered',
    hasRoomCap: false,
    roomRentCap: 0,
    copayPercent: 0,
    consumablesCovered: true,
  },
  {
    id: 'star',
    name: 'Star Health Comprehensive',
    roomCapLabel: '1% SI',
    copayLabel: '10% (>60y)',
    consumablesCoverLabel: 'Non-payable',
    hasRoomCap: true,
    roomCapPercentOfSI: 1,
    roomRentCap: 5000,
    copayPercent: 10,
    consumablesCovered: false,
  },
  {
    id: 'niva',
    name: 'Niva Bupa ReAssure 2.0',
    roomCapLabel: 'No Cap',
    copayLabel: '0%',
    consumablesCoverLabel: 'Included',
    hasRoomCap: false,
    roomRentCap: 0,
    copayPercent: 0,
    consumablesCovered: true,
  },
  {
    id: 'care',
    name: 'Care Health Supreme',
    roomCapLabel: '1% SI',
    copayLabel: '20% Zone',
    consumablesCoverLabel: 'Non-payable',
    hasRoomCap: true,
    roomCapPercentOfSI: 1,
    roomRentCap: 5000,
    copayPercent: 20,
    consumablesCovered: false,
  },
  {
    id: 'icici',
    name: 'ICICI Lombard Elevate',
    roomCapLabel: 'Single Pvt',
    copayLabel: '0%',
    consumablesCoverLabel: 'Covered',
    hasRoomCap: false,
    roomRentCap: 0,
    copayPercent: 0,
    consumablesCovered: true,
  },
];

export const CalculatorPage: React.FC<CalculatorPageProps> = ({
  onBackToHome,
  onNavigateToAudit,
}) => {
  const [selectedPresetId, setSelectedPresetId] = useState<string>('hdfc');
  const activePreset = INSURER_PRESETS.find((preset) => preset.id === selectedPresetId) ?? INSURER_PRESETS[0];

  return (
    <div className="pt-18 md:pt-8 pb-24 md:pb-16 bg-[#F4FBF7] min-h-screen">
      <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 space-y-6">
        
        <Breadcrumb
          onBackToHome={onBackToHome}
          items={[{ label: 'Payout Calculator', active: true }]}
        />

        {/* Clean Header */}
        <div className="bg-white rounded-2xl border border-slate-200/90 p-5 sm:p-7 shadow-xs space-y-1.5">
          <h1 className="text-2xl sm:text-3xl font-bold font-heading text-slate-900 tracking-tight">
            Reimbursement Payout &amp; Co-pay Calculator
          </h1>
          <p className="text-xs sm:text-sm text-slate-600 max-w-2xl leading-relaxed">
            Pick a policy preset below or adjust room rent caps, co-pay percentages, and consumables to estimate your bank payout.
          </p>
        </div>

        {/* Mobile-friendly Insurer Preset Selector */}
        <div className="bg-white rounded-2xl p-4 sm:p-5 border border-slate-200/90 shadow-xs space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-xs sm:text-sm font-semibold text-slate-900 flex items-center gap-2">
              <Building2 className="w-4 h-4 text-emerald-700" />
              <span>Policy Presets</span>
            </h2>
            <span className="text-[11px] text-slate-500">Tap to apply defaults</span>
          </div>

          <div className="flex lg:grid lg:grid-cols-5 gap-2.5 overflow-x-auto pb-1">
            {INSURER_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                onClick={() => setSelectedPresetId(preset.id)}
                className={`min-w-[175px] lg:min-w-0 p-3 rounded-xl border text-left transition-colors cursor-pointer shrink-0 ${
                  selectedPresetId === preset.id
                    ? 'bg-emerald-50 border-emerald-500 text-emerald-950'
                    : 'bg-slate-50 border-slate-200 text-slate-700 hover:bg-slate-100'
                }`}
              >
                <p className="text-xs font-semibold truncate">{preset.name}</p>
                <p className="text-[11px] text-slate-500 mt-1">
                  Room: {preset.roomCapLabel} · Co-pay: {preset.copayLabel}
                </p>
              </button>
            ))}
          </div>
        </div>

        {/* Embedded Calculator Engine */}
        <PayoutCalculator activePreset={activePreset} embedded />

        {/* Compact Rules Reference */}
        <div className="bg-white rounded-2xl p-5 sm:p-6 border border-slate-200/90 shadow-xs space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <h2 className="text-base font-bold font-heading text-slate-900 flex items-center gap-2">
              <FileCheck className="w-4 h-4 text-emerald-700" />
              <span>Deduction Rules Summary</span>
            </h2>
            <button
              type="button"
              onClick={onNavigateToAudit}
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-700 hover:underline cursor-pointer self-start sm:self-auto"
            >
              <span>Check bill documents in Scanner</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs border-collapse min-w-[540px]">
              <thead>
                <tr className="bg-slate-50 text-slate-700 font-semibold border-y border-slate-200">
                  <th className="p-3">Clause</th>
                  <th className="p-3">Condition</th>
                  <th className="p-3">IRDAI Guideline</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-slate-600">
                <tr>
                  <td className="p-3 font-semibold text-slate-900">Room Rent Cap</td>
                  <td className="p-3">Daily room rent exceeds policy cap</td>
                  <td className="p-3 text-emerald-800">ICU &amp; fixed-MRP implants excluded from proportionate cuts</td>
                </tr>
                <tr>
                  <td className="p-3 font-semibold text-slate-900">Consumables</td>
                  <td className="p-3">Gloves, PPE, administrative fees</td>
                  <td className="p-3 text-emerald-800">Payable only with a Consumables Rider</td>
                </tr>
                <tr>
                  <td className="p-3 font-semibold text-slate-900">Co-payment</td>
                  <td className="p-3">Senior citizen or zone co-pay clause</td>
                  <td className="p-3 text-emerald-800">Applied after room &amp; non-payable deductions</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>

      </div>
    </div>
  );
};
