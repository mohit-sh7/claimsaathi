-- CreateEnum
CREATE TYPE "OutcomeType" AS ENUM ('APPROVED', 'QUERIED', 'REJECTED', 'PARTIAL');

-- CreateTable
CREATE TABLE "claim_outcomes" (
    "id" UUID NOT NULL,
    "claim_id" UUID NOT NULL,
    "outcome" "OutcomeType" NOT NULL,
    "reason_code" TEXT,
    "readiness_tier" TEXT NOT NULL,
    "factor_keys_json" JSONB NOT NULL DEFAULT '[]',
    "readiness_snapshot" JSONB NOT NULL DEFAULT '{}',
    "submitted_at" TIMESTAMPTZ NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "claim_outcomes_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "claim_outcomes_claim_id_idx" ON "claim_outcomes"("claim_id");

-- AddForeignKey
ALTER TABLE "claim_outcomes" ADD CONSTRAINT "claim_outcomes_claim_id_fkey" FOREIGN KEY ("claim_id") REFERENCES "claims"("id") ON DELETE CASCADE ON UPDATE CASCADE;
