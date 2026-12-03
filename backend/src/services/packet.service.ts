import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { downloadDecryptedObject } from "./storage.service";

export interface PacketSourceDoc {
  id: string;
  docType: string;
  originalFilename: string;
  mimeType: string;
  s3ObjectKey: string;
  pageCount: number;
}

export async function compileClaimPacketPdf(params: {
  claimId: string;
  insurerCode: string;
  claimType: string;
  packetOrder: string[];
  documents: PacketSourceDoc[];
}): Promise<Buffer> {
  const { claimId, insurerCode, claimType, packetOrder, documents } = params;

  const orderRank = new Map<string, number>();
  packetOrder.forEach((docType, idx) => orderRank.set(docType, idx));

  const orderedDocs = [...documents].sort((a, b) => {
    const rankA = orderRank.get(a.docType) ?? 999;
    const rankB = orderRank.get(b.docType) ?? 999;
    return rankA - rankB;
  });

  const mergedPdf = await PDFDocument.create();
  const boldFont = await mergedPdf.embedFont(StandardFonts.HelveticaBold);
  const regularFont = await mergedPdf.embedFont(StandardFonts.Helvetica);

  // 1. Cover / Index Page (no sensitive PII beyond non-sensitive claim metadata & doc list)
  const coverPage = mergedPdf.addPage([595.28, 841.89]); // A4
  coverPage.drawText("ClaimSaathi - Pre-Verified Claim Submission Packet", {
    x: 48,
    y: 780,
    size: 16,
    font: boldFont,
    color: rgb(0.08, 0.22, 0.48),
  });
  coverPage.drawText(`Claim ID: ${claimId}`, { x: 48, y: 748, size: 11, font: regularFont });
  coverPage.drawText(`Insurer: ${insurerCode} (${claimType})`, {
    x: 48,
    y: 730,
    size: 11,
    font: regularFont,
  });
  coverPage.drawText(`Included Documents (${orderedDocs.length}):`, {
    x: 48,
    y: 695,
    size: 12,
    font: boldFont,
  });

  orderedDocs.forEach((doc, idx) => {
    const y = 670 - idx * 20;
    if (y > 60) {
      coverPage.drawText(`${idx + 1}. [${doc.docType}] ${doc.originalFilename}`, {
        x: 56,
        y,
        size: 10,
        font: regularFont,
      });
    }
  });

  // 2. Append each document in insurer order
  for (const doc of orderedDocs) {
    const fileBytes = await downloadDecryptedObject(doc.s3ObjectKey);

    if (doc.mimeType === "application/pdf") {
      const srcPdf = await PDFDocument.load(fileBytes);
      const copiedPages = await mergedPdf.copyPages(srcPdf, srcPdf.getPageIndices());
      for (const page of copiedPages) {
        mergedPdf.addPage(page);
      }
    } else if (doc.mimeType === "image/png" || doc.mimeType === "image/jpeg") {
      const embedded =
        doc.mimeType === "image/png"
          ? await mergedPdf.embedPng(fileBytes)
          : await mergedPdf.embedJpg(fileBytes);

      const page = mergedPdf.addPage([595.28, 841.89]);
      const margin = 36;
      const maxW = 595.28 - margin * 2;
      const maxH = 841.89 - margin * 2;
      const scale = Math.min(maxW / embedded.width, maxH / embedded.height, 1);
      const drawW = embedded.width * scale;
      const drawH = embedded.height * scale;

      page.drawImage(embedded, {
        x: (595.28 - drawW) / 2,
        y: (841.89 - drawH) / 2,
        width: drawW,
        height: drawH,
      });
    }
  }

  const pdfBytes = await mergedPdf.save();
  return Buffer.from(pdfBytes);
}
