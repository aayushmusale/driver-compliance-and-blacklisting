-- A site has several units. Units become real rows (one per site), and a driver points at one of them.
CREATE TABLE "units" (
    "id" SERIAL NOT NULL,
    "site_id" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "units_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "units_site_id_name_key" ON "units"("site_id", "name");
ALTER TABLE "units" ADD CONSTRAINT "units_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "sites"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "drivers" ADD COLUMN "unit_id" INTEGER;
ALTER TABLE "drivers" ADD CONSTRAINT "drivers_unit_id_fkey" FOREIGN KEY ("unit_id") REFERENCES "units"("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "drivers_unit_id_idx" ON "drivers"("unit_id");

-- carry over the unit names already typed into drivers.unit (upper-case, at the driver's current or last site)
INSERT INTO "units" ("site_id", "name")
SELECT DISTINCT x.site_id, x.name
FROM (
  SELECT (SELECT a.site_id FROM assignments a WHERE a.driver_id = d.id ORDER BY a.id DESC LIMIT 1) AS site_id, upper(btrim(d.unit)) AS name
  FROM drivers d WHERE d.unit IS NOT NULL AND btrim(d.unit) <> ''
) x
WHERE x.site_id IS NOT NULL;

UPDATE "drivers" d SET "unit_id" = u.id
FROM "units" u
WHERE d.unit IS NOT NULL AND u.name = upper(btrim(d.unit))
  AND u.site_id = (SELECT a.site_id FROM assignments a WHERE a.driver_id = d.id ORDER BY a.id DESC LIMIT 1);

ALTER TABLE "drivers" DROP COLUMN "unit";

-- every site carries the prefix of its Driver IDs (BAKR-0001 ...), so new IDs no longer come from a list in the code
ALTER TABLE "sites" ADD COLUMN "code" TEXT;
CREATE UNIQUE INDEX "sites_code_key" ON "sites"("code");
UPDATE "sites" s SET "code" = v.code
FROM (VALUES
  ('BAJAJ AUTO LTD AKURDI', 'BAKR'), ('BAJAJ AUTO LTD CHAKAN', 'BCP1'), ('BAJAJ AUTO LTD WALUJ', 'BAWL'),
  ('SKODA AUTO VOLKSWAGAN INDIA PVT LTD SAMBHAJINAGAR', 'SKSN'), ('SKODA AUTO VOLKSWAGAN INDIA PVT LTD PUNE', 'SKPN'),
  ('LEAR AUTOMOTIVE INDIA PVT LTD CHAKAN', 'LACK'), ('LEAR INDIA ENGINEERING CHENNAI', 'LECH'), ('LEAR INDIA ENGINEERING LLP BHOSARI', 'LEBH'),
  ('LEAR INDIA ENGINEERING LLP (PIEN) HINJEWADI', 'LEHJ'), ('MERCEDES-BENZ INDIA PVT. LTD', 'MBIN'),
  ('TATA MOTORS LTD DHARWAD', 'TMDW'), ('TATA MOTORS BODY SOLUTIONS LTD. DHARWAD', 'TBDW'), ('JCB INDIA LTD. PUNE', 'JCBP'),
  ('TATA MOTORS LTD. K BLOCK', 'TMKB'), ('TATA MOTORS LTD. KWT', 'TMKW'), ('TATA MOTORS LTD. PIMPRI', 'TMPM'),
  ('HYUNDAI ENGINEERING INDIA PRIVATE LIMITED', 'HEIP')
) AS v(name, code)
WHERE s.name = v.name;

-- how the "Customer Name" (and, where several sites share a customer, the "Unit Name") of the SFM sheet maps to a site.
-- unit NULL = every row of that customer. Editable in Admin; the importer reads this table.
CREATE TABLE "site_mappings" (
    "id" SERIAL NOT NULL,
    "customer" TEXT NOT NULL,
    "unit" TEXT,
    "site_id" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "site_mappings_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "site_mappings_customer_unit_key" ON "site_mappings"("customer", COALESCE("unit", ''));
ALTER TABLE "site_mappings" ADD CONSTRAINT "site_mappings_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "sites"("id") ON DELETE CASCADE ON UPDATE CASCADE;

INSERT INTO "site_mappings" ("customer", "unit", "site_id")
SELECT v.customer, v.unit, s.id
FROM (VALUES
  ('BAJAJ AUTO LTD', 'AKURDI', 'BAJAJ AUTO LTD AKURDI'),
  ('BAJAJ AUTO LTD', 'SCHOOL BUS (AKURDI)', 'BAJAJ AUTO LTD AKURDI'),
  ('BAJAJ AUTO LTD', 'VIP DRIVER/ R AND D (AKURDI)', 'BAJAJ AUTO LTD AKURDI'),
  ('BAJAJ AUTO LTD', 'CHAKAN', 'BAJAJ AUTO LTD CHAKAN'),
  ('BAJAJ AUTO LTD', 'WALUJ', 'BAJAJ AUTO LTD WALUJ'),
  ('BAJAJ AUTO LTD', 'VIP DRIVER WALUNJ', 'BAJAJ AUTO LTD WALUJ'),
  ('SKODA AUTO VOLKSWAGAN INDIA PVT LTD', NULL, 'SKODA AUTO VOLKSWAGAN INDIA PVT LTD SAMBHAJINAGAR'),
  ('SKODA AUTO VOLKSWAGAN INDIA PVT LTD (PUNE)', NULL, 'SKODA AUTO VOLKSWAGAN INDIA PVT LTD PUNE'),
  ('LEAR AUTOMOTIVE INDIA PVT LTD.', NULL, 'LEAR AUTOMOTIVE INDIA PVT LTD CHAKAN'),
  ('LEAR INDIA ENGINEERING (CHENNAI)', NULL, 'LEAR INDIA ENGINEERING CHENNAI'),
  ('LEAR INDIA ENGINEERING LLP', NULL, 'LEAR INDIA ENGINEERING LLP BHOSARI'),
  ('LEAR INDIA ENGINEERING LLP (PIEN)', NULL, 'LEAR INDIA ENGINEERING LLP (PIEN) HINJEWADI'),
  ('MERCEDES-BENZ INDIA PVT.LTD.', NULL, 'MERCEDES-BENZ INDIA PVT. LTD'),
  ('TATA MOTORS LTD, ( DHARWAD )', NULL, 'TATA MOTORS LTD DHARWAD'),
  ('TATA MOTORS BODY SOLUTIONS LTD . (DHARWAD)', NULL, 'TATA MOTORS BODY SOLUTIONS LTD. DHARWAD'),
  ('JCB INDIA LTD. (PUNE)', NULL, 'JCB INDIA LTD. PUNE'),
  ('TATA MOTORS LTD.', 'K BLOCK TRANSPORT', 'TATA MOTORS LTD. K BLOCK'),
  ('TATA MOTORS LTD.', 'KWT (TRANSPORT)', 'TATA MOTORS LTD. KWT'),
  ('TATA MOTORS LTD.', 'TRANSPORT', 'TATA MOTORS LTD. PIMPRI'),
  ('HYUNDAI ENGINEERING INDIA PRIVATE LIMITED', NULL, 'HYUNDAI ENGINEERING INDIA PRIVATE LIMITED')
) AS v(customer, unit, site)
JOIN "sites" s ON s.name = v.site;
