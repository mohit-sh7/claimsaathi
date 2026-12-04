import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { downloadDecryptedObject } from "./storage.service";
import { formatRupeesAscii, sanitizePdfText, wrapText } from "./pdfText.util";

export interface PacketSourceDoc {
  id: string;
  docType: string;
  originalFilename: string;
  mimeType: string;
  s3ObjectKey: string;
  pageCount: number;
}

export interface PacketAuditSummary {
  acceptancePct?: number;
  totalBilledPaise?: bigint | number;
  estimatedPayablePaise?: bigint | number;
  issueCount?: number;
}

export async function compileClaimPacketPdf(params: {
  claimId: string;
  insurerCode: string;
  claimType: string;
  packetOrder: string[];
  documents: PacketSourceDoc[];
  auditSummary?: PacketAuditSummary | null;
}): Promise<Buffer> {
  const { claimId, insurerCode, claimType, packetOrder, documents, auditSummary } = params;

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
  coverPage.drawText(sanitizePdfText(`Claim ID: ${claimId}`), { x: 48, y: 748, size: 11, font: regularFont });
  coverPage.drawText(sanitizePdfText(`Insurer: ${insurerCode} (${claimType})`), {
    x: 48,
    y: 730,
    size: 11,
    font: regularFont,
  });

  let nextY = 700;
  if (auditSummary) {
    coverPage.drawRectangle({
      x: 48,
      y: nextY - 46,
      width: 499,
      height: 56,
      color: rgb(0.94, 0.98, 0.96),
      borderColor: rgb(0.75, 0.87, 0.8),
      borderWidth: 0.7,
    });
    const accLabel =
      typeof auditSummary.acceptancePct === "number"
        ? `${Math.round(auditSummary.acceptancePct)}%`
        : "Pending";
    coverPage.drawText(
      sanitizePdfText(
        `Audit Readiness: ${accLabel}   |   Open Alerts: ${auditSummary.issueCount ?? 0}`
      ),
      { x: 60, y: nextY - 8, size: 10, font: boldFont, color: rgb(0.02, 0.37, 0.27) }
    );
    coverPage.drawText(
      sanitizePdfText(
        `Total Billed: ${formatRupeesAscii(auditSummary.totalBilledPaise)}   |   Est. Payable: ${formatRupeesAscii(
          auditSummary.estimatedPayablePaise
        )}`
      ),
      { x: 60, y: nextY - 28, size: 10, font: regularFont, color: rgb(0.1, 0.15, 0.22) }
    );
    nextY -= 72;
  }

  coverPage.drawText(`Included Documents (${orderedDocs.length}):`, {
    x: 48,
    y: nextY,
    size: 12,
    font: boldFont,
  });

  orderedDocs.forEach((doc, idx) => {
    const y = nextY - 24 - idx * 20;
    if (y > 60) {
      const labelLines = wrapText(
        `${idx + 1}. [${doc.docType}] ${doc.originalFilename}`,
        490,
        regularFont,
        10
      );
      coverPage.drawText(labelLines[0] ?? "", {
        x: 56,
        y,
        size: 10,
        font: regularFont,
      });
    }
  });

  // 2. Append each document in insurer order
  for (const doc of orderedDocs) {
    try {
      const fileBytes = await downloadDecryptedObject(doc.s3ObjectKey);

      if (doc.mimeType === "application/pdf") {
        const srcPdf = await PDFDocument.load(fileBytes, { ignoreEncryption: true });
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
      } else {
        const notePage = mergedPdf.addPage([595.28, 841.89]);
        notePage.drawText(sanitizePdfText(`Document Reference: ${doc.originalFilename}`), {
          x: 48,
          y: 760,
          size: 12,
          font: boldFont,
        });
        notePage.drawText(
          sanitizePdfText(
            `Original image format (${doc.mimeType}) cannot be embedded directly in raw packet; please refer to the Claim Audit Report.`
          ),
          { x: 48, y: 734, size: 10, font: regularFont }
        );
      }
    } catch {
      const fallbackPage = mergedPdf.addPage([595.28, 841.89]);
      fallbackPage.drawText(sanitizePdfText(`Unable to attach source file: ${doc.originalFilename}`), {
        x: 48,
        y: 760,
        size: 12,
        font: boldFont,
        color: rgb(0.75, 0.14, 0.14),
      });
      fallbackPage.drawText(
        sanitizePdfText("The uploaded file may be password-protected or unavailable in temporary storage. Please re-upload before insurer submission."),
        { x: 48, y: 734, size: 10, font: regularFont }
      );
    }
  }

  const pdfBytes = await mergedPdf.save();
  return Buffer.from(pdfBytes);
}
