-- Some existing databases recorded 0012 without its sales.void catalog entry or owner grant.
INSERT INTO permissions (code, module, description)
VALUES ('sales.void', 'sales', 'Void a posted sale by full linked reversal (restock and refund)')
ON CONFLICT (code) DO NOTHING;
--> statement-breakpoint
INSERT INTO role_permissions (org_id, role_id, permission_code)
SELECT org_id, id, 'sales.void'
FROM roles
WHERE code = 'owner' AND is_system
ON CONFLICT (role_id, permission_code) DO NOTHING;
