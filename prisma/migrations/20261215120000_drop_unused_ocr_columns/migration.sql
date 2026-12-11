-- PaddleOCR scanning was dropped from scope: license data comes in via sheet import, verified before upload.
-- These columns were never written to or read from app code.
ALTER TABLE "license_documents" DROP COLUMN "ocr_raw";
ALTER TABLE "license_documents" DROP COLUMN "ocr_confidence";
