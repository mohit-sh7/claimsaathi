import path from "node:path";
import { fileURLToPath } from "node:url";
import { extractTextWithGoogleVision } from "../services/ocr/googleVisionService.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const imagePath = path.resolve(__dirname, "../uploads/IMG_20260810_112926802.jpg");

const result = await extractTextWithGoogleVision(imagePath);

console.log("\n========== GOOGLE VISION RESULT ==========\n");
console.log(result.text);
