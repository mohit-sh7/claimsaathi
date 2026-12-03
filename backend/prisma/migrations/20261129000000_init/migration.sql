-- CreateEnum
CREATE TYPE "UserRole" AS ENUM ('PATIENT', 'ADMIN');
CREATE TYPE "ClaimType" AS ENUM ('CASHLESS', 'REIMBURSEMENT');
CREATE TYPE "ClaimStatus" AS ENUM ('DRAFT', 'OCR_PROCESSING', 'ACTION_REQUIRED', 'READY_TO_SUBMIT');
CREATE TYPE "RoomRentLimitType" AS ENUM ('pct_si', 'category');
CREATE TYPE "OcrStatus" AS ENUM ('PENDING', 'PROCESSING', 'COMPLETED', 'REUPLOAD_REQUIRED', 'FAILED');
CREATE TYPE "CheckStatus" AS ENUM ('found', 'uncertain', 'missing', 'not_checked', 'not_applicable');

-- CreateTable
CREATE TABLE "users" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "email" TEXT,
    "phone" TEXT,
    "name" TEXT NOT NULL,
    "password_hash" TEXT NOT NULL,
    "role" "UserRole" NOT NULL DEFAULT 'PATIENT',
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,
    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "policies" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "insurer_code" TEXT NOT NULL,
    "policy_number_masked" TEXT,
    "sum_insured" BIGINT NOT NULL,
    "inception_date" DATE NOT NULL,
    "room_rent_limit_type" "RoomRentLimitType" NOT NULL DEFAULT 'pct_si',
    "room_rent_cap" BIGINT NOT NULL,
    "copay_pct" DECIMAL(5,2) NOT NULL DEFAULT 0,
    "deductible" BIGINT NOT NULL DEFAULT 0,
    "sub_limits_json" JSONB NOT NULL DEFAULT '{}',
    "waiting_periods_json" JSONB NOT NULL DEFAULT '{"initialDays":30,"namedAilmentMonths":24,"pedMonths":36}',
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,
    CONSTRAINT "policies_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "insurer_checklists" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "insurer_code" TEXT NOT NULL,
    "insurer_name" TEXT NOT NULL,
    "claim_type" "ClaimType" NOT NULL,
    "rule_version" TEXT NOT NULL DEFAULT 'v1.0',
    "required_docs_json" JSONB NOT NULL,
    "packet_order_json" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,
    CONSTRAINT "insurer_checklists_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "irdai_non_payables" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "list_number" INTEGER NOT NULL,
    "sl_no" INTEGER NOT NULL,
    "item_name" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "keywords" TEXT[],
    "regex_pattern" TEXT,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "irdai_non_payables_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "claims" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "policy_id" UUID,
    "insurer_code" TEXT NOT NULL,
    "claim_type" "ClaimType" NOT NULL DEFAULT 'REIMBURSEMENT',
    "status" "ClaimStatus" NOT NULL DEFAULT 'DRAFT',
    "hospital_name" TEXT,
    "admission_date" DATE,
    "discharge_date" DATE,
    "diagnosis" TEXT,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,
    CONSTRAINT "claims_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "claim_documents" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "claim_id" UUID NOT NULL,
    "s3_object_key" TEXT NOT NULL,
    "original_filename" TEXT NOT NULL,
    "mime_type" TEXT NOT NULL,
    "file_size_bytes" INTEGER NOT NULL,
    "doc_type" TEXT NOT NULL DEFAULT 'unknown',
    "version" INTEGER NOT NULL DEFAULT 1,
    "ocr_status" "OcrStatus" NOT NULL DEFAULT 'PENDING',
    "ocr_source" TEXT,
    "confidence" DECIMAL(4,3),
    "page_count" INTEGER NOT NULL DEFAULT 1,
    "needs_review" BOOLEAN NOT NULL DEFAULT false,
    "review_reasons" JSONB NOT NULL DEFAULT '[]',
    "extracted_json" JSONB NOT NULL DEFAULT '{}',
    "ocr_signals" JSONB,
    "user_confirmed" BOOLEAN NOT NULL DEFAULT false,
    "error_code" TEXT,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,
    CONSTRAINT "claim_documents_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "document_checks" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "claim_document_id" UUID NOT NULL,
    "check_key" TEXT NOT NULL,
    "status" "CheckStatus" NOT NULL,
    "confidence" DECIMAL(4,3),
    "boxes" JSONB NOT NULL DEFAULT '[]',
    "expected_region" JSONB,
    "reason" TEXT,
    "rule_version" TEXT,
    "model_version" TEXT,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "document_checks_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "claim_audits" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "claim_id" UUID NOT NULL,
    "total_billed_paise" BIGINT NOT NULL DEFAULT 0,
    "non_payable_deduction_paise" BIGINT NOT NULL DEFAULT 0,
    "room_rent_deduction_paise" BIGINT NOT NULL DEFAULT 0,
    "copay_deduction_paise" BIGINT NOT NULL DEFAULT 0,
    "estimated_payable_paise" BIGINT NOT NULL DEFAULT 0,
    "missing_checklist_json" JSONB NOT NULL DEFAULT '[]',
    "legibility_alerts_json" JSONB NOT NULL DEFAULT '[]',
    "non_payable_items_json" JSONB NOT NULL DEFAULT '[]',
    "waiting_period_alerts_json" JSONB NOT NULL DEFAULT '[]',
    "grievance_summary" TEXT,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "claim_audits_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "alerts" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "claim_id" UUID NOT NULL,
    "claim_document_id" UUID,
    "document_version" INTEGER NOT NULL DEFAULT 1,
    "alert_key" TEXT NOT NULL,
    "channel" TEXT NOT NULL DEFAULT 'IN_APP',
    "severity" TEXT NOT NULL DEFAULT 'ACTION_REQUIRED',
    "title" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "delivered" BOOLEAN NOT NULL DEFAULT true,
    "read_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "alerts_pkey" PRIMARY KEY ("id")
);

-- Indexes & Uniques
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");
CREATE UNIQUE INDEX "users_phone_key" ON "users"("phone");
CREATE INDEX "policies_user_id_idx" ON "policies"("user_id");
CREATE UNIQUE INDEX "insurer_checklists_insurer_code_claim_type_key" ON "insurer_checklists"("insurer_code", "claim_type");
CREATE UNIQUE INDEX "irdai_non_payables_list_number_sl_no_key" ON "irdai_non_payables"("list_number", "sl_no");
CREATE INDEX "claims_user_id_idx" ON "claims"("user_id");
CREATE INDEX "claim_documents_claim_id_idx" ON "claim_documents"("claim_id");
CREATE INDEX "document_checks_claim_document_id_check_key_idx" ON "document_checks"("claim_document_id", "check_key");
CREATE INDEX "claim_audits_claim_id_idx" ON "claim_audits"("claim_id");
CREATE UNIQUE INDEX "alerts_claim_document_id_document_version_alert_key_key" ON "alerts"("claim_document_id", "document_version", "alert_key");
CREATE INDEX "alerts_user_id_read_at_idx" ON "alerts"("user_id", "read_at");

-- Foreign Keys
ALTER TABLE "policies" ADD CONSTRAINT "policies_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "claims" ADD CONSTRAINT "claims_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "claims" ADD CONSTRAINT "claims_policy_id_fkey" FOREIGN KEY ("policy_id") REFERENCES "policies"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "claim_documents" ADD CONSTRAINT "claim_documents_claim_id_fkey" FOREIGN KEY ("claim_id") REFERENCES "claims"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "document_checks" ADD CONSTRAINT "document_checks_claim_document_id_fkey" FOREIGN KEY ("claim_document_id") REFERENCES "claim_documents"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "claim_audits" ADD CONSTRAINT "claim_audits_claim_id_fkey" FOREIGN KEY ("claim_id") REFERENCES "claims"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "alerts" ADD CONSTRAINT "alerts_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "alerts" ADD CONSTRAINT "alerts_claim_id_fkey" FOREIGN KEY ("claim_id") REFERENCES "claims"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "alerts" ADD CONSTRAINT "alerts_claim_document_id_fkey" FOREIGN KEY ("claim_document_id") REFERENCES "claim_documents"("id") ON DELETE SET NULL ON UPDATE CASCADE;
