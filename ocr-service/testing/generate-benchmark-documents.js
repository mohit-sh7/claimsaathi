import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "benchmark-documents");
await mkdir(dir, { recursive: true });

const pages = [
  {
    name: "policy-summary-clean.png",
    kind: "clean scan",
    lines: [
      "CLAIMSAATHI SAMPLE POLICY SUMMARY",
      "Policy number: CS-2048-7316",
      "Member name: Asha Mehta",
      "Date of birth: 14 March 1988",
      "Plan: Health Secure Silver",
      "Coverage start: 01 January 2026",
      "Coverage limit: INR 500000",
      "Insurer: Example Health Insurance",
      "Customer care: 1800 555 0142",
    ],
    fields: {
      policyNumber: "CS-2048-7316",
      memberName: "Asha Mehta",
      dateOfBirth: "14 March 1988",
      coverageStart: "01 January 2026",
      coverageLimit: "INR 500000",
    },
  },
  {
    name: "hospital-bill-clean.png",
    kind: "clean scan",
    lines: [
      "SAMPLE HOSPITAL - ITEMIZED BILL",
      "Patient: Rohan Iyer",
      "Admission: 12 August 2026",
      "Discharge: 16 August 2026",
      "Room charges: INR 12000",
      "Consultation: INR 4500",
      "Laboratory tests: INR 2750",
      "Medicines: INR 6380",
      "Total amount: INR 25630",
      "Bill number: HSP-2608-119",
    ],
    fields: {
      patient: "Rohan Iyer",
      admission: "12 August 2026",
      discharge: "16 August 2026",
      totalAmount: "INR 25630",
      billNumber: "HSP-2608-119",
    },
  },
  {
    name: "claim-form-phone.jpg",
    kind: "phone photo",
    lines: [
      "HEALTH INSURANCE CLAIM FORM",
      "Claim number: CLM-2608-00421",
      "Policy number: CS-9921-6305",
      "Patient name: Kavya Rao",
      "Hospital: Sunrise Sample Hospital",
      "Admission date: 21 August 2026",
      "Claimed amount: INR 48200",
      "Documents attached: Bill and discharge summary",
      "Declaration: Information provided is correct",
      "Signature: Kavya Rao",
    ],
    fields: {
      claimNumber: "CLM-2608-00421",
      policyNumber: "CS-9921-6305",
      patientName: "Kavya Rao",
      admissionDate: "21 August 2026",
      claimedAmount: "INR 48200",
    },
  },
];

const truth = [];
for (const page of pages) {
  const isPhoto = page.kind === "phone photo";
  const width = 1400;
  const height = 1800;
  const heading = `<text x="110" y="155" font-family="Arial" font-size="42" font-weight="700">${escapeXml(page.lines[0])}</text>`;
  const body = page.lines
    .slice(1)
    .map((line, i) => `<text x="120" y="${275 + i * 125}" font-family="Arial" font-size="37">${escapeXml(line)}</text>`)
    .join("");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="#fff"/><rect x="55" y="55" width="1290" height="1690" fill="none" stroke="#222" stroke-width="3"/>${heading}<line x1="110" y1="195" x2="1290" y2="195" stroke="#555" stroke-width="2"/>${body}</svg>`;
  let image = sharp(Buffer.from(svg));
  if (isPhoto) image = image.rotate(1.2, { background: "#eee" }).modulate({ brightness: 0.94, saturation: 0.9 }).jpeg({ quality: 78 });
  else image = image.png();
  await image.toFile(path.join(dir, page.name));
  truth.push({
    name: page.name,
    kind: page.kind,
    image: `benchmark-documents/${page.name}`,
    language: "English",
    truth: page.lines.join("\n"),
    fields: page.fields,
  });
}

await writeFile(
  path.join(path.dirname(dir), "benchmark-manifest.json"),
  `${JSON.stringify({ description: "Small synthetic English OCR benchmark. Ground truth is the authored visible page text; footer labels are excluded.", documents: truth }, null, 2)}\n`,
);
console.log(`Generated ${pages.length} benchmark images and ground-truth manifest in ${dir}`);

function escapeXml(value) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&apos;");
}
