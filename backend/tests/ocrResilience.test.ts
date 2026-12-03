import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { env } from "../src/config/env.js";
import {
  OcrClientError,
  callClaimSaathiOCR,
  getOcrCircuitStatus,
  parseOcrResponse,
  resetOcrCircuit,
} from "../src/services/ocr.client.js";
import { parseDocumentFields } from "../src/services/billParser.service.js";

describe("ClaimSaathi OCR contract null-safety & microservice resilience", () => {
  const servers: http.Server[] = [];

  afterEach(async () => {
    resetOcrCircuit();
    await Promise.all(
      servers.splice(0).map(
        (srv) =>
          new Promise<void>((resolve) => {
            srv.close(() => resolve());
            srv.closeAllConnections?.();
          }),
      ),
    );
  });

  it("parseOcrResponse accepts nullable confidence, bbox, page dimensions, and signatureModel", () => {
    const gcvSingleImage = parseOcrResponse({
      text: "Claimant Signature Verified\nTotal Amount: Rs. 1500.00",
      lines: [
        { text: "Claimant Signature Verified", confidence: null, bbox: null },
        { text: "Total Amount: Rs. 1500.00", confidence: null, bbox: { x0: 10, y0: 20, x1: 300, y1: 45 } },
      ],
      confidence: null,
      source: "google-vision",
      needsReview: false,
      reviewReasons: ["signature_detector_unavailable"],
      imageWidth: null,
      imageHeight: null,
      signalsRan: {
        signatures: false,
        signaturePagesSkipped: [],
        signatureModel: null,
        signatureMinConfidence: null,
      },
    });

    assert.equal(gcvSingleImage.confidence, null);
    assert.equal(gcvSingleImage.lines[0].bbox, null);
    assert.equal(gcvSingleImage.signalsRan?.signatureModel, null);

    const multiPagePdf = parseOcrResponse({
      text: "Page 1\n\nPage 2",
      lines: [
        { text: "Page 1", confidence: null, bbox: null, page: 1 },
        { text: "Page 2", confidence: 0.91, bbox: null, page: 2 },
      ],
      confidence: null,
      source: "mixed",
      needsReview: false,
      reviewReasons: [],
      pageCount: 2,
      pages: [
        {
          page: 1,
          text: "Page 1",
          lines: [{ text: "Page 1", confidence: null, bbox: null }],
          confidence: null,
          source: "ollama-vlm",
          needsReview: false,
          reviewReasons: [],
          pageWidth: null,
          pageHeight: null,
        },
        {
          page: 2,
          text: "Page 2",
          lines: [{ text: "Page 2", confidence: 0.91, bbox: null }],
          confidence: 0.91,
          source: "paddle",
          needsReview: false,
          reviewReasons: [],
          pageWidth: 1200,
          pageHeight: 1600,
        },
      ],
    });

    assert.equal(multiPagePdf.pages?.[0].pageWidth, null);
    assert.equal(multiPagePdf.pages?.[0].confidence, null);
  });

  it("parseOcrResponse throws retryable OcrClientError on malformed payload", () => {
    assert.throws(
      () => parseOcrResponse({ text: 12345 }),
      (err: unknown) =>
        err instanceof OcrClientError &&
        err.status === 502 &&
        err.retryable === true &&
        err.serviceUnavailable === false,
    );
  });

  it("parseDocumentFields handles nullable OCR confidence and missing bboxes", () => {
    const parsed = parseDocumentFields({
      text: "Patient Name: Asha Mehta\nNet Payable: Rs. 2400.00",
      lines: [
        { text: "Patient Name: Asha Mehta", confidence: null, bbox: null },
        { text: "Net Payable: Rs. 2400.00", confidence: null, bbox: null },
      ],
      confidence: null,
      source: "google-vision",
      needsReview: false,
      reviewReasons: [],
    });

    assert.equal(parsed.printedTotalPaise, 240000);
    assert.ok(parsed.tableRows.length >= 2);
    for (const row of parsed.tableRows) {
      assert.equal(typeof row.minConfidence, "number");
    }
  });

  it("parseOcrResponse strips embedded NUL bytes so Postgres JSONB/text inserts never fail with 22P05", () => {
    const cleaned = parseOcrResponse({
      text: "Claim Form\u0000 Part B\u0000",
      lines: [{ text: "Hospital\u0000 Name: Apollo\u0000", confidence: 0.99 }],
      confidence: 0.99,
      source: "pdf-text",
      needsReview: false,
      reviewReasons: [],
    });

    assert.equal(cleaned.text, "Claim Form Part B");
    assert.equal(cleaned.lines[0].text, "Hospital Name: Apollo");
  });

  it("callClaimSaathiOCR opens circuit breaker on OCR outage without crashing and recovers when OCR returns", async () => {
    let mode: "down" | "up" = "down";
    let requestCount = 0;

    const srv = http.createServer((_req, res) => {
      requestCount += 1;
      if (mode === "down") {
        res.statusCode = 503;
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ error: "restarting ocr worker" }));
        return;
      }

      res.statusCode = 200;
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({
          text: "Recovered OCR text",
          lines: [{ text: "Recovered OCR text", confidence: 0.96 }],
          confidence: 0.96,
          source: "paddle",
          needsReview: false,
          reviewReasons: [],
        }),
      );
    });
    servers.push(srv);

    await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", () => resolve()));
    const { port } = srv.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${port}`;
    const sampleBuf = Buffer.from("fake-image-bytes");

    const threshold = env.OCR_CIRCUIT_THRESHOLD;
    for (let i = 0; i < threshold; i += 1) {
      await assert.rejects(
        () => callClaimSaathiOCR(sampleBuf, "doc.png", "image/png", { baseUrl }),
        (err: unknown) =>
          err instanceof OcrClientError &&
          err.status === 503 &&
          err.retryable === true &&
          err.serviceUnavailable === true,
      );
    }

    assert.equal(requestCount, threshold);
    const openStatus = getOcrCircuitStatus();
    assert.equal(openStatus.open, true);
    assert.equal(openStatus.consecutiveFailures, threshold);
    assert.ok(openStatus.retryAfterMs > 0);

    // Next call must short-circuit without sending another HTTP request while circuit is open.
    await assert.rejects(
      () => callClaimSaathiOCR(sampleBuf, "doc.png", "image/png", { baseUrl }),
      (err: unknown) =>
        err instanceof OcrClientError &&
        err.status === 503 &&
        err.retryable === true &&
        err.serviceUnavailable === true,
    );
    assert.equal(requestCount, threshold);

    // Simulate cooldown expiry / OCR recovery
    mode = "up";
    resetOcrCircuit();
    const okResult = await callClaimSaathiOCR(sampleBuf, "doc.png", "image/png", { baseUrl });
    assert.equal(okResult.source, "paddle");
    assert.equal(okResult.text, "Recovered OCR text");
    assert.equal(getOcrCircuitStatus().open, false);
    assert.equal(getOcrCircuitStatus().consecutiveFailures, 0);
  });
});
