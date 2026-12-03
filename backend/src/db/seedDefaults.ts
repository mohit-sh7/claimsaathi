import { ClaimType, PrismaClient, UserRole } from "@prisma/client";
import bcrypt from "bcryptjs";
import { logger } from "../config/logger";

const DEFAULT_REQUIRED_DOCS = [
  {
    docType: "discharge_summary",
    label: "Discharge Summary",
    required: true,
    order: 1,
    requiredKeywords: ["discharge", "admission", "diagnosis"],
    requireSignature: true,
    pagesToCheck: "last",
    foundMinConfidence: 0.6,
    expectedRegion: { page: 1, x: 0.45, y: 0.78, w: 0.5, h: 0.19 },
  },
  {
    docType: "itemized_bill",
    label: "Final Itemized Hospital Bill",
    required: true,
    order: 2,
    requiredKeywords: ["bill", "total", "room"],
    requireSignature: true,
    pagesToCheck: "last",
    foundMinConfidence: 0.6,
    expectedRegion: { page: 1, x: 0.45, y: 0.78, w: 0.5, h: 0.19 },
  },
  {
    docType: "payment_receipts",
    label: "Payment Receipts",
    required: true,
    order: 3,
    requiredKeywords: ["receipt", "paid"],
    requireSignature: false,
    pagesToCheck: "any",
    foundMinConfidence: 0.6,
  },
  {
    docType: "claim_form_part_a_b",
    label: "Claim Form Part A & B",
    required: true,
    order: 4,
    requiredKeywords: ["claim", "policy"],
    requireSignature: true,
    pagesToCheck: "any",
    foundMinConfidence: 0.6,
    expectedRegion: { page: 1, x: 0.45, y: 0.78, w: 0.5, h: 0.19 },
  },
  {
    docType: "pharmacy_receipt",
    label: "Pharmacy Bills & Prescriptions",
    required: true,
    order: 5,
    requiredKeywords: ["pharmacy", "rx"],
    requireSignature: false,
    pagesToCheck: "any",
    foundMinConfidence: 0.6,
  },
  {
    docType: "lab_reports",
    label: "Diagnostic & Lab Reports",
    required: false,
    order: 6,
    requiredKeywords: ["report", "test"],
    requireSignature: true,
    pagesToCheck: "last",
    foundMinConfidence: 0.6,
  },
  {
    docType: "id_card",
    label: "Policyholder KYC / Health ID Card",
    required: true,
    order: 7,
    requiredKeywords: ["name"],
    requireSignature: false,
    pagesToCheck: "any",
    foundMinConfidence: 0.6,
  },
];

const INSURERS = [
  { code: "STAR_HEALTH", name: "Star Health and Allied Insurance" },
  { code: "HDFC_ERGO", name: "HDFC ERGO General Insurance" },
  { code: "ICICI_LOMBARD", name: "ICICI Lombard General Insurance" },
  { code: "NIVA_BUPA", name: "Niva Bupa Health Insurance" },
  { code: "NEW_INDIA", name: "The New India Assurance Co. Ltd." },
];

const IRDAI_NON_PAYABLES = [
  { listNumber: 1, slNo: 1, itemName: "Baby Food / Formula", category: "Toiletries & Consumables", keywords: ["baby food", "lactogen", "cerelac", "infant formula"] },
  { listNumber: 1, slNo: 2, itemName: "Baby Utilities Charges", category: "Toiletries & Consumables", keywords: ["baby utility", "pampers", "baby wipes"] },
  { listNumber: 1, slNo: 3, itemName: "Beauty Services / Grooming", category: "Non-Medical", keywords: ["beauty", "haircut", "shaving kit", "razor"] },
  { listNumber: 1, slNo: 4, itemName: "Belts / Braces (Non-Surgical)", category: "Support Wear", keywords: ["abdominal belt", "lumbar belt", "cervical collar", "knee cap", "arm sling", "crepe belt"] },
  { listNumber: 1, slNo: 5, itemName: "Buds / Cotton Swabs", category: "Toiletries & Consumables", keywords: ["cotton buds", "ear buds", "swabs"] },
  { listNumber: 1, slNo: 6, itemName: "Carry Bag", category: "Admin & Misc", keywords: ["carry bag", "polybag", "shopping bag"] },
  { listNumber: 1, slNo: 7, itemName: "Diapers of Any Type", category: "Toiletries & Consumables", keywords: ["diaper", "adult diaper", "underpad", "mamy poko"] },
  { listNumber: 1, slNo: 8, itemName: "Attendant / Visitor Charges", category: "Hospitality", keywords: ["attendant", "extra bed", "guest meal", "visitor pass", "bystander"] },
  { listNumber: 1, slNo: 9, itemName: "Sanitary Pad / Napkins", category: "Toiletries & Consumables", keywords: ["sanitary pad", "sanitary napkin", "maternity pad"] },
  { listNumber: 1, slNo: 10, itemName: "Tissue Paper / Towel", category: "Toiletries & Consumables", keywords: ["tissue", "paper towel", "face mask box", "wet wipes"] },
  { listNumber: 1, slNo: 11, itemName: "Toothpaste / Toothbrush / Soap", category: "Toiletries & Consumables", keywords: ["toothpaste", "toothbrush", "soap", "shampoo", "lotion", "talcum", "mouthwash"] },
  { listNumber: 1, slNo: 12, itemName: "Mineral Water / Beverages", category: "Hospitality", keywords: ["mineral water", "bisleri", "juice", "tea", "coffee", "packaged water"] },
  { listNumber: 1, slNo: 13, itemName: "Spectacles / Contact Lens / Hearing Aid", category: "External Appliances", keywords: ["spectacles", "eyeglasses", "contact lens", "hearing aid"] },
  { listNumber: 1, slNo: 14, itemName: "Walking Stick / Crutches / Wheelchair Rental", category: "External Appliances", keywords: ["crutches", "walker", "walking stick", "wheelchair hire"] },
  { listNumber: 1, slNo: 15, itemName: "Air Mattress / Water Bed", category: "Hospitality", keywords: ["air bed", "air mattress", "water bed", "alpha bed"] },
  { listNumber: 1, slNo: 16, itemName: "Slippers / Footwear / Socks", category: "Apparel", keywords: ["slippers", "hospital socks", "compression stockings", "ted stocking"] },
  { listNumber: 1, slNo: 17, itemName: "Nutritional Supplements / Protein Powder", category: "Supplements", keywords: ["protein powder", "ensure", "protinex", "horlicks", "multivitamin syrup"] },

  { listNumber: 2, slNo: 1, itemName: "Gloves (Examination / Disposable)", category: "Consumables", keywords: ["gloves", "surgical gloves", "latex gloves", "examination gloves", "nitrile gloves"] },
  { listNumber: 2, slNo: 2, itemName: "Syringes & Needles (Non-Implant)", category: "Consumables", keywords: ["syringe", "disposable syringe", "needle", "hypodermic", "insulin syringe"] },
  { listNumber: 2, slNo: 3, itemName: "Bandages / Gauze / Cotton / Dressing", category: "Consumables", keywords: ["bandage", "crepe bandage", "gauze", "cotton roll", "micropore", "dynaplast", "tegaderm"] },
  { listNumber: 2, slNo: 4, itemName: "Thermometer / Urine Pot / Bedpan", category: "Consumables", keywords: ["thermometer", "urine pot", "bedpan", "kidney tray", "spirometer", "spittoon"] },
  { listNumber: 2, slNo: 5, itemName: "PPE Kit / Apron / Gown / Cap / Mask", category: "Consumables", keywords: ["ppe kit", "apron", "patient gown", "shoe cover", "bouffant cap", "n95 mask", "surgical mask", "ot gown"] },
  { listNumber: 2, slNo: 6, itemName: "Spirit / Betadine / Sanitizer / Swabs", category: "Consumables", keywords: ["spirit swab", "alcohol swab", "betadine", "hand sanitizer", "sterillium", "chlorhexidine"] },
  { listNumber: 2, slNo: 7, itemName: "ECG Electrodes / Leads", category: "Consumables", keywords: ["ecg electrode", "chest lead", "ecg gel"] },
  { listNumber: 2, slNo: 8, itemName: "Blade / Razor / Scalpel Blade", category: "Consumables", keywords: ["surgical blade", "scalpel blade", "skin preparation"] },
  { listNumber: 2, slNo: 9, itemName: "Apron / Drapes / Macintosh Sheet", category: "Consumables", keywords: ["drape sheet", "macintosh", "disposable sheet", "draw sheet"] },
  { listNumber: 2, slNo: 10, itemName: "Nebulizer Kit / Oxygen Mask / Nasal Cannula", category: "Consumables", keywords: ["oxygen mask", "nasal cannula", "nebulizer kit", "venturi mask"] },
  { listNumber: 2, slNo: 11, itemName: "Urine Bag / Foley Catheter / Ryles Tube", category: "Consumables", keywords: ["urobag", "urine bag", "foley", "ryles tube", "suction catheter"] },
  { listNumber: 2, slNo: 12, itemName: "IV Cannula / Venflon / Three-Way Stopcock", category: "Consumables", keywords: ["venflon", "iv cannula", "intracath", "three way", "extension line", "iv set"] },

  { listNumber: 3, slNo: 1, itemName: "Admission / Registration Charges", category: "Admin & Registration", keywords: ["admission fee", "admission charges", "registration charges", "file charges"] },
  { listNumber: 3, slNo: 2, itemName: "MRD / Medical Records Charges", category: "Admin & Registration", keywords: ["mrd", "medical record", "documentation charges", "photocopy"] },
  { listNumber: 3, slNo: 3, itemName: "Discharge / Certificate Charges", category: "Admin & Registration", keywords: ["discharge fee", "fitness certificate", "medical certificate", "birth certificate"] },
  { listNumber: 3, slNo: 4, itemName: "Dietitian / Dietary Consultation Fee", category: "Room Subsumed", keywords: ["dietitian", "dietary charges", "nutritionist fee"] },
  { listNumber: 3, slNo: 5, itemName: "Housekeeping / Linen / Laundry Charges", category: "Room Subsumed", keywords: ["linen charges", "laundry", "housekeeping"] },
  { listNumber: 3, slNo: 6, itemName: "Pulse Oximeter / Monitor Usage (Ward)", category: "Room Subsumed", keywords: ["spo2 probe", "pulse oximeter", "bp cuff", "cardiac monitor"] },

  { listNumber: 4, slNo: 1, itemName: "Telephone / WiFi / TV / AC Luxury Charges", category: "Administrative & Luxury", keywords: ["telephone", "wifi", "television", "luxury tax", "service charge", "surcharge"] },
  { listNumber: 4, slNo: 2, itemName: "Bio-Medical Waste Charges", category: "Administrative & Luxury", keywords: ["biomedical waste", "bio waste", "bmw charges"] },
  { listNumber: 4, slNo: 3, itemName: "Mortuary / Ambulance (Non-Emergency)", category: "Administrative & Misc", keywords: ["mortuary", "body bag", "embalming"] },
  { listNumber: 4, slNo: 4, itemName: "TPA / Insurance Processing / Coordination Fee", category: "Administrative & Misc", keywords: ["tpa processing", "insurance handling", "cashless processing fee", "admin fee"] },
  { listNumber: 4, slNo: 5, itemName: "Courier / Postage / Fax Charges", category: "Administrative & Misc", keywords: ["courier", "postage", "fax charges", "xerox"] },
];

export async function seedReferenceData(
  prisma: PrismaClient,
  options: { includeDemoUsers?: boolean } = {}
): Promise<void> {
  const includeDemoUsers = options.includeDemoUsers ?? process.env.NODE_ENV !== "production";

  for (const ins of INSURERS) {
    for (const claimType of [ClaimType.REIMBURSEMENT, ClaimType.CASHLESS]) {
      const docs = DEFAULT_REQUIRED_DOCS.map((d) => ({
        ...d,
        required: claimType === ClaimType.CASHLESS && d.docType === "payment_receipts" ? false : d.required,
      }));
      const packetOrder = docs.sort((a, b) => a.order - b.order).map((d) => d.docType);

      await prisma.insurerChecklist.upsert({
        where: { insurerCode_claimType: { insurerCode: ins.code, claimType } },
        update: { insurerName: ins.name, requiredDocsJson: docs, packetOrderJson: packetOrder },
        create: {
          insurerCode: ins.code,
          insurerName: ins.name,
          claimType,
          ruleVersion: "v1.0",
          requiredDocsJson: docs,
          packetOrderJson: packetOrder,
        },
      });
    }
  }

  for (const item of IRDAI_NON_PAYABLES) {
    await prisma.irdaiNonPayable.upsert({
      where: { listNumber_slNo: { listNumber: item.listNumber, slNo: item.slNo } },
      update: { itemName: item.itemName, category: item.category, keywords: item.keywords },
      create: item,
    });
  }

  if (includeDemoUsers) {
    const adminHash = await bcrypt.hash("Admin@ClaimSaathi123", 10);
    const patientHash = await bcrypt.hash("Patient@ClaimSaathi123", 10);

    await prisma.user.upsert({
      where: { email: "admin@claimsaathi.local" },
      update: {},
      create: {
        email: "admin@claimsaathi.local",
        phone: "+919999900001",
        name: "ClaimSaathi Admin",
        passwordHash: adminHash,
        role: UserRole.ADMIN,
      },
    });

    const patient = await prisma.user.upsert({
      where: { email: "sharma.family@claimsaathi.local" },
      update: {},
      create: {
        email: "sharma.family@claimsaathi.local",
        phone: "+919876543210",
        name: "Rajesh Sharma",
        passwordHash: patientHash,
        role: UserRole.PATIENT,
      },
    });

    const existingPolicy = await prisma.policy.findFirst({ where: { userId: patient.id } });
    if (!existingPolicy) {
      await prisma.policy.create({
        data: {
          userId: patient.id,
          insurerCode: "STAR_HEALTH",
          policyNumberMasked: "SH-XXXX-9012",
          sumInsuredPaise: BigInt(500000 * 100),
          inceptionDate: new Date("2023-04-01"),
          roomRentLimitType: "pct_si",
          roomRentCapPaise: BigInt(5000 * 100),
          copayPct: 10,
          deductiblePaise: BigInt(0),
          subLimitsJson: {
            cataractPerEyePaise: 40000 * 100,
            maternityNormalPaise: 50000 * 100,
            modernTreatmentPct: 50,
          },
          waitingPeriodsJson: {
            initialDays: 30,
            namedAilmentMonths: 24,
            pedMonths: 36,
            namedAilments: ["cataract", "hernia", "piles", "gallstone", "hysterectomy", "knee replacement"],
          },
        },
      });
    }
  }
}

export async function ensureReferenceDataSeeded(prisma: PrismaClient): Promise<void> {
  const [checklistCount, nonPayableCount] = await Promise.all([
    prisma.insurerChecklist.count(),
    prisma.irdaiNonPayable.count(),
  ]);
  if (checklistCount === 0 || nonPayableCount === 0) {
    await seedReferenceData(prisma);
    logger.info("auto_seeded_reference_data");
  }
}
