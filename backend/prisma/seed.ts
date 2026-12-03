import "dotenv/config";
import { PrismaClient } from "@prisma/client";
import { seedReferenceData } from "../src/db/seedDefaults";

const prisma = new PrismaClient();

seedReferenceData(prisma, { includeDemoUsers: true })
  .then(() => {
    console.log("Seeded ClaimSaathi users, 10 insurer checklists, IRDAI non-payables, and demo policy.");
  })
  .catch((err) => {
    console.error("Seed error:", err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
