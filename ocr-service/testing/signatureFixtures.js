import { promises as fs } from "node:fs";
import path from "node:path";
import sharp from "sharp";

export function computeBoxIoU(a, b) {
  const ix0 = Math.max(a.x0, b.x0);
  const iy0 = Math.max(a.y0, b.y0);
  const ix1 = Math.min(a.x1, b.x1);
  const iy1 = Math.min(a.y1, b.y1);
  const inter = Math.max(0, ix1 - ix0) * Math.max(0, iy1 - iy0);
  if (inter <= 0) return 0;
  const areaA = Math.max(0, a.x1 - a.x0) * Math.max(0, a.y1 - a.y0);
  const areaB = Math.max(0, b.x1 - b.x0) * Math.max(0, b.y1 - b.y0);
  const union = areaA + areaB - inter;
  return union > 0 ? inter / union : 0;
}

function wrapSvg(width, height, body) {
  return Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
      <rect width="100%" height="100%" fill="#ffffff"/>
      ${body}
    </svg>`,
    "utf8",
  );
}

/** Generate a realistic positive fixture: printed claim text plus a cursive-style signature scribble. */
export async function createPositiveSignatureFixture(outputPath, options = {}) {
  const width = options.width ?? 800;
  const height = options.height ?? 1000;
  const sigBox = options.signatureBox ?? { x0: 440, y0: 765, x1: 710, y1: 855 };
  const xStart = sigBox.x0 + 10;
  const yMid = Math.round((sigBox.y0 + sigBox.y1) / 2);

  const svg = wrapSvg(
    width,
    height,
    `
      <text x="64" y="100" font-family="Arial, sans-serif" font-size="26" font-weight="bold" fill="#111111">CLAIMSAATHI SAMPLE CLAIM FORM</text>
      <text x="64" y="155" font-family="Arial, sans-serif" font-size="20" fill="#111111">Policy number: CS-2048-7316</text>
      <text x="64" y="195" font-family="Arial, sans-serif" font-size="20" fill="#111111">Patient name: Asha Mehta</text>
      <text x="64" y="235" font-family="Arial, sans-serif" font-size="20" fill="#111111">Total amount: INR 25630</text>
      <text x="64" y="290" font-family="Arial, sans-serif" font-size="18" fill="#333333">Declaration: Information provided above is true and accurate.</text>
      <text x="440" y="${sigBox.y0 - 15}" font-family="Arial, sans-serif" font-size="18" fill="#111111">Authorized Signature:</text>
      <path d="M ${xStart} ${yMid + 12} C ${xStart + 25} ${yMid - 42}, ${xStart + 45} ${yMid + 38}, ${xStart + 72} ${yMid - 18}
               C ${xStart + 92} ${yMid - 48}, ${xStart + 110} ${yMid + 34}, ${xStart + 138} ${yMid - 8}
               C ${xStart + 162} ${yMid - 32}, ${xStart + 178} ${yMid + 26}, ${xStart + 208} ${yMid - 12}
               Q ${xStart + 232} ${yMid + 18}, ${xStart + 252} ${yMid - 4}"
            stroke="#0f172a" stroke-width="4" fill="none" stroke-linecap="round" stroke-linejoin="round"/>
      <line x1="${sigBox.x0}" y1="${sigBox.y1 + 12}" x2="${sigBox.x1}" y2="${sigBox.y1 + 12}" stroke="#444444" stroke-width="1.5"/>
    `,
  );

  await fs.mkdir(path.dirname(outputPath), { recursive: true });
  await sharp(svg).png().toFile(outputPath);
  return { path: outputPath, width, height, expectedSignatures: [sigBox] };
}

/** Generate negative fixtures: text-only, circular stamp ring, and ruled table. */
export async function createNegativeFixture(outputPath, kind = "text-only") {
  const width = 800;
  const height = 1000;
  let body = "";

  if (kind === "text-only") {
    body = `
      <text x="64" y="100" font-family="Arial, sans-serif" font-size="26" font-weight="bold" fill="#111111">HOSPITAL DISCHARGE SUMMARY</text>
      <text x="64" y="160" font-family="Arial, sans-serif" font-size="20" fill="#111111">Patient: Rohan Iyer</text>
      <text x="64" y="200" font-family="Arial, sans-serif" font-size="20" fill="#111111">Admission: 12 August 2026</text>
      <text x="64" y="240" font-family="Arial, sans-serif" font-size="20" fill="#111111">Discharge: 16 August 2026</text>
      <text x="64" y="280" font-family="Arial, sans-serif" font-size="20" fill="#111111">Total amount: INR 25630</text>
    `;
  } else if (kind === "stamp-ring") {
    body = `
      <text x="64" y="100" font-family="Arial, sans-serif" font-size="24" font-weight="bold" fill="#111111">OFFICIAL HOSPITAL RECEIPT</text>
      <text x="64" y="150" font-family="Arial, sans-serif" font-size="20" fill="#111111">Bill number: HSP-2608-119</text>
      <text x="64" y="190" font-family="Arial, sans-serif" font-size="20" fill="#111111">Amount paid: INR 15000</text>
      <circle cx="560" cy="760" r="78" stroke="#1d4ed8" stroke-width="5" fill="none"/>
      <circle cx="560" cy="760" r="62" stroke="#1d4ed8" stroke-width="2" fill="none"/>
      <text x="560" y="755" text-anchor="middle" font-family="Arial, sans-serif" font-size="16" font-weight="bold" fill="#1d4ed8">SUNRISE</text>
      <text x="560" y="778" text-anchor="middle" font-family="Arial, sans-serif" font-size="14" fill="#1d4ed8">PAID</text>
    `;
  } else if (kind === "ruled-table") {
    body = `
      <text x="64" y="90" font-family="Arial, sans-serif" font-size="24" font-weight="bold" fill="#111111">ITEMIZED HOSPITAL CHARGES</text>
      <rect x="64" y="130" width="672" height="320" stroke="#111111" stroke-width="2" fill="none"/>
      <line x1="64" y1="190" x2="736" y2="190" stroke="#111111" stroke-width="2"/>
      <line x1="64" y1="255" x2="736" y2="255" stroke="#111111" stroke-width="1.5"/>
      <line x1="64" y1="320" x2="736" y2="320" stroke="#111111" stroke-width="1.5"/>
      <line x1="64" y1="385" x2="736" y2="385" stroke="#111111" stroke-width="1.5"/>
      <line x1="500" y1="130" x2="500" y2="450" stroke="#111111" stroke-width="1.5"/>
      <text x="84" y="168" font-family="Arial, sans-serif" font-size="18" font-weight="bold" fill="#111111">Service Description</text>
      <text x="520" y="168" font-family="Arial, sans-serif" font-size="18" font-weight="bold" fill="#111111">Amount</text>
      <text x="84" y="230" font-family="Arial, sans-serif" font-size="18" fill="#111111">Room Charges</text>
      <text x="520" y="230" font-family="Arial, sans-serif" font-size="18" fill="#111111">INR 12000</text>
      <text x="84" y="295" font-family="Arial, sans-serif" font-size="18" fill="#111111">Consultation</text>
      <text x="520" y="295" font-family="Arial, sans-serif" font-size="18" fill="#111111">INR 4500</text>
      <text x="84" y="360" font-family="Arial, sans-serif" font-size="18" fill="#111111">Medicines</text>
      <text x="520" y="360" font-family="Arial, sans-serif" font-size="18" fill="#111111">INR 6380</text>
      <text x="84" y="425" font-family="Arial, sans-serif" font-size="18" font-weight="bold" fill="#111111">Total Amount</text>
      <text x="520" y="425" font-family="Arial, sans-serif" font-size="18" font-weight="bold" fill="#111111">INR 22880</text>
    `;
  }

  await fs.mkdir(path.dirname(outputPath), { recursive: true });
  await sharp(wrapSvg(width, height, body)).png().toFile(outputPath);
  return { path: outputPath, width, height, expectedSignatures: [] };
}

/**
 * Build a multi-page PDF where each page contains an uncompressed RGB Image XObject
 * or native PDF text + optional vector signature path, suitable for hybrid PDF testing.
 */
export function buildHybridSignaturePdf(pagesSpec) {
  const objects = [];
  const kids = [];
  const fontObjId = 3;
  let nextId = 4;

  for (const spec of pagesSpec) {
    const pageId = nextId++;
    const contentId = nextId++;
    kids.push(`${pageId} 0 R`);

    const pageW = spec.width ?? 600;
    const pageH = spec.height ?? 800;
    const ops = [];

    if (spec.textLines?.length) {
      ops.push("BT /F1 14 Tf");
      let y = pageH - 60;
      for (const line of spec.textLines) {
        const escaped = line.replaceAll("\\", "\\\\").replaceAll("(", "\\(").replaceAll(")", "\\)");
        ops.push(`1 0 0 1 48 ${y} Tm (${escaped}) Tj`);
        y -= 26;
      }
      ops.push("ET");
    }

    if (spec.signatureBoxPdf) {
      // Draw a cursive multi-curve vector signature inside signatureBoxPdf { x0, y0Top, x1, y1Top }
      // where y is top-down PDF display coordinate converted to bottom-up PDF user space.
      const { x0, y0Top, x1, y1Top } = spec.signatureBoxPdf;
      const toPdfY = (topY) => pageH - topY;
      const yMid = (y0Top + y1Top) / 2;
      const w = x1 - x0;
      ops.push("q 2.5 w 0.05 0.08 0.15 RG");
      ops.push(`${(x0 + 8).toFixed(1)} ${toPdfY(yMid + 8).toFixed(1)} m`);
      ops.push(
        `${(x0 + w * 0.2).toFixed(1)} ${toPdfY(yMid - 28).toFixed(1)} ${(x0 + w * 0.32).toFixed(1)} ${toPdfY(yMid + 24).toFixed(1)} ${(x0 + w * 0.45).toFixed(1)} ${toPdfY(yMid - 12).toFixed(1)} c`,
      );
      ops.push(
        `${(x0 + w * 0.58).toFixed(1)} ${toPdfY(yMid - 32).toFixed(1)} ${(x0 + w * 0.72).toFixed(1)} ${toPdfY(yMid + 22).toFixed(1)} ${(x0 + w * 0.92).toFixed(1)} ${toPdfY(yMid - 6).toFixed(1)} c`,
      );
      ops.push("S Q");
    }

    const stream = ops.join("\n");
    objects.push({
      id: pageId,
      body: `<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 ${fontObjId} 0 R >> >> /MediaBox [0 0 ${pageW} ${pageH}] /Contents ${contentId} 0 R >>`,
    });
    objects.push({
      id: contentId,
      body: `<< /Length ${Buffer.byteLength(stream, "utf8")} >>\nstream\n${stream}\nendstream`,
    });
  }

  const allObjects = [
    { id: 1, body: "<< /Type /Catalog /Pages 2 0 R >>" },
    { id: 2, body: `<< /Type /Pages /Kids [${kids.join(" ")}] /Count ${pagesSpec.length} >>` },
    { id: fontObjId, body: "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>" },
    ...objects,
  ];

  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  for (const obj of allObjects) {
    offsets.push(Buffer.byteLength(pdf, "utf8"));
    pdf += `${obj.id} 0 obj\n${obj.body}\nendobj\n`;
  }
  const xrefStart = Buffer.byteLength(pdf, "utf8");
  pdf += `xref\n0 ${allObjects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i < offsets.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${allObjects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
  return Buffer.from(pdf, "utf8");
}
