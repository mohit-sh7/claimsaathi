import test from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import app from "../app.js";
import { handleOCRError } from "../controllers/ocrController.js";
import { shutdownPaddleWorker } from "../services/ocr/paddleService.js";
import { shutdownTesseractWorker } from "../services/ocr/tesseractService.js";

test.after(async () => {
  shutdownPaddleWorker();
  await shutdownTesseractWorker().catch(() => {});
});

async function withServer(fn) {
  const server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  const { port } = server.address();
  try {
    await fn(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test("GET /health returns ok status", async () => {
  await withServer(async (baseUrl) => {
    const res = await fetch(`${baseUrl}/health`);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { status: "ok", service: "claimsaathi-ocr" });
  });
});

test("POST /api/ocr rejects missing file and unsupported types with 400", async () => {
  await withServer(async (baseUrl) => {
    const emptyRes = await fetch(`${baseUrl}/api/ocr`, { method: "POST" });
    assert.equal(emptyRes.status, 400);
    assert.match((await emptyRes.json()).error, /Upload a document/);

    const form = new FormData();
    form.append("file", new Blob(["hello"], { type: "text/plain" }), "note.txt");
    const badTypeRes = await fetch(`${baseUrl}/api/ocr`, { method: "POST", body: form });
    assert.equal(badTypeRes.status, 400);
    assert.match((await badTypeRes.json()).error, /Upload a PDF, PNG, JPEG, TIFF, or WebP/);
  });
});

test("POST /api/ocr maps corrupt PNG uploads to sanitized 422", async () => {
  await withServer(async (baseUrl) => {
    const form = new FormData();
    form.append("file", new Blob(["not-a-valid-png"], { type: "image/png" }), "corrupt.png");
    const res = await fetch(`${baseUrl}/api/ocr`, { method: "POST", body: form });
    assert.equal(res.status, 422);
    const body = await res.json();
    assert.equal(body.error, "Uploaded document could not be decoded as a valid image or PDF.");
  });
});

test("handleOCRError maps size, PDF limit, and unexpected errors safely", () => {
  const makeRes = () => {
    const state = { status: 200, body: null };
    return {
      state,
      status(code) { state.status = code; return this; },
      json(payload) { state.body = payload; return this; },
    };
  };

  const sizeRes = makeRes();
  handleOCRError({ code: "LIMIT_FILE_SIZE" }, null, sizeRes, null);
  assert.equal(sizeRes.state.status, 413);

  const pdfRes = makeRes();
  handleOCRError(new Error("PDF exceeds the maximum limit of 100 pages"), null, pdfRes, null);
  assert.equal(pdfRes.state.status, 422);

  const internalRes = makeRes();
  handleOCRError(new Error("C:\\secret\\path\\crash"), null, internalRes, null);
  assert.equal(internalRes.state.status, 500);
  assert.equal(internalRes.state.body.error, "OCR processing failed.");

  const pixelRes = makeRes();
  handleOCRError(new Error("Input image exceeds pixel limit"), null, pixelRes, null);
  assert.equal(pixelRes.state.status, 422);
  assert.match(pixelRes.state.body.error, /pixel dimensions/);
});

test("securityHeaders and requireInternalApiKey enforce auth, no-store, HTTPS, and HSTS", async () => {
  const prev = {
    OCR_API_KEY: process.env.OCR_API_KEY,
    OCR_ENABLE_HSTS: process.env.OCR_ENABLE_HSTS,
    OCR_REQUIRE_HTTPS: process.env.OCR_REQUIRE_HTTPS,
    OCR_TRUST_PROXY: process.env.OCR_TRUST_PROXY,
  };
  process.env.OCR_API_KEY = "super-secret-ocr-key";
  process.env.OCR_ENABLE_HSTS = "true";
  process.env.OCR_REQUIRE_HTTPS = "true";
  process.env.OCR_TRUST_PROXY = "true";

  try {
    await withServer(async (baseUrl) => {
      // /health stays accessible for liveness checks even when OCR_API_KEY + HTTPS enforcement are enabled
      const health = await fetch(`${baseUrl}/health`);
      assert.equal(health.status, 200);
      assert.equal(health.headers.get("x-content-type-options"), "nosniff");
      assert.equal(health.headers.get("strict-transport-security"), "max-age=31536000; includeSubDomains");

      // Plain HTTP on /api/ocr is rejected with 403 when OCR_REQUIRE_HTTPS=true
      const httpBlocked = await fetch(`${baseUrl}/api/ocr`, { method: "POST" });
      assert.equal(httpBlocked.status, 403);
      assert.equal(httpBlocked.headers.get("cache-control"), "no-store, private");

      // Missing/wrong API key is rejected with 401 when forwarded over HTTPS
      const missingKey = await fetch(`${baseUrl}/api/ocr`, {
        method: "POST",
        headers: { "x-forwarded-proto": "https" },
      });
      assert.equal(missingKey.status, 401);

      // Valid Bearer token passes auth (and reaches controller's 400 missing-file check)
      const withBearer = await fetch(`${baseUrl}/api/ocr`, {
        method: "POST",
        headers: {
          "x-forwarded-proto": "https",
          authorization: "Bearer super-secret-ocr-key",
        },
      });
      assert.equal(withBearer.status, 400);

      // Valid x-api-key passes auth as well
      const withHeaderKey = await fetch(`${baseUrl}/api/ocr`, {
        method: "POST",
        headers: {
          "x-forwarded-proto": "https",
          "x-api-key": "super-secret-ocr-key",
        },
      });
      assert.equal(withHeaderKey.status, 400);

      // Fail-closed in production when OCR_API_KEY is unset
      process.env.OCR_API_KEY = "";
      process.env.NODE_ENV = "production";
      const prodMissingKey = await fetch(`${baseUrl}/api/ocr`, {
        method: "POST",
        headers: { "x-forwarded-proto": "https" },
      });
      assert.equal(prodMissingKey.status, 503);
    });
  } finally {
    delete process.env.NODE_ENV;
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test("tester UI is served on / and /tester unless OCR_ENABLE_TESTER=false", async () => {
  const prev = process.env.OCR_ENABLE_TESTER;
  try {
    await withServer(async (baseUrl) => {
      const rootRes = await fetch(`${baseUrl}/`);
      assert.equal(rootRes.status, 200);
      assert.match(await rootRes.text(), /ClaimSaathi OCR Tester/);

      const testerRes = await fetch(`${baseUrl}/tester`);
      assert.equal(testerRes.status, 200);

      process.env.OCR_ENABLE_TESTER = "false";
      const disabledRes = await fetch(`${baseUrl}/tester`);
      assert.equal(disabledRes.status, 404);
    });
  } finally {
    if (prev === undefined) delete process.env.OCR_ENABLE_TESTER;
    else process.env.OCR_ENABLE_TESTER = prev;
  }
});

test("POST /api/ocr?detectSignatures=true handles disabled detector cleanly while keeping default response unchanged", async () => {
  const prevEnable = process.env.OCR_ENABLE_SIGNATURE_DETECTOR;
  process.env.OCR_ENABLE_SIGNATURE_DETECTOR = "false";

  const svg = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="520" height="160">
      <rect width="100%" height="100%" fill="#ffffff"/>
      <text x="24" y="85" font-family="Arial, sans-serif" font-size="28" fill="#111111">Policy CS-2048-7316</text>
    </svg>`,
  );
  const pngBuffer = await sharp(svg).png().toBuffer();

  try {
    await withServer(async (baseUrl) => {
      const formOff = new FormData();
      formOff.append("file", new Blob([pngBuffer], { type: "image/png" }), "policy.png");
      const resOff = await fetch(`${baseUrl}/api/ocr`, { method: "POST", body: formOff });
      if (resOff.status === 200) {
        const bodyOff = await resOff.json();
        assert.equal("signalsRan" in bodyOff, false);
        assert.equal("signatures" in bodyOff, false);
        assert.equal("imageWidth" in bodyOff, false);
        assert.equal("imageHeight" in bodyOff, false);
      }

      const formQuery = new FormData();
      formQuery.append("file", new Blob([pngBuffer], { type: "image/png" }), "policy.png");
      const resQuery = await fetch(`${baseUrl}/api/ocr?detectSignatures=true`, { method: "POST", body: formQuery });
      const bodyQuery = await resQuery.json();
      assert.equal(bodyQuery.signalsRan?.signatures, false);
      assert.equal("signatures" in bodyQuery, false);
      assert.ok(bodyQuery.reviewReasons.includes("signature_detector_unavailable"));
      assert.ok(Number.isFinite(bodyQuery.imageWidth) && Number.isFinite(bodyQuery.imageHeight));

      const formField = new FormData();
      formField.append("detectSignatures", "true");
      formField.append("file", new Blob([pngBuffer], { type: "image/png" }), "policy.png");
      const resField = await fetch(`${baseUrl}/api/ocr`, { method: "POST", body: formField });
      const bodyField = await resField.json();
      assert.equal(bodyField.signalsRan?.signatures, false);
      assert.equal("signatures" in bodyField, false);
      assert.ok(bodyField.reviewReasons.includes("signature_detector_unavailable"));
    });
  } finally {
    if (prevEnable === undefined) delete process.env.OCR_ENABLE_SIGNATURE_DETECTOR;
    else process.env.OCR_ENABLE_SIGNATURE_DETECTOR = prevEnable;
  }
});
