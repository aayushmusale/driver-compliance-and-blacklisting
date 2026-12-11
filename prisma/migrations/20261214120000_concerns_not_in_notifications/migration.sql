-- Concerns are shown in the Concerns box (with its count on the sidebar), not in the Notifications list.
DELETE FROM "notifications" WHERE "kind"::text IN ('CONCERN', 'CONCERN_ESCALATED');
