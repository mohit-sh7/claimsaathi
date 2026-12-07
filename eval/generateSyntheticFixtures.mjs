import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  createNegativeFixture,
  createPositiveSignatureFixture,
} from "../ocr-service/testing/signatureFixtures.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const docsDir = path.join(__dirname, "synthetic", "docs");

await createPositiveSignatureFixture(path.join(docsDir, "signed-claim-form.png"));
await createNegativeFixture(path.join(docsDir, "unsigned-bill.png"), "ruled-table");
await createNegativeFixture(path.join(docsDir, "stamp-only-receipt.png"), "stamp-ring");
await createPositiveSignatureFixture(path.join(docsDir, "signed-discharge.png"));

console.log(`Generated synthetic PNG fixtures in ${docsDir}`);
