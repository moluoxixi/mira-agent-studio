-- name: installation
SELECT * FROM m_installation;
-- name: core.install
INSERT INTO m_installation VALUES(?,'java',3,'sqlite',?,'serving',1,0,?,?,?);
-- name: core.installHono
INSERT INTO m_installation VALUES(?,'hono',3,'sqlite',?,'serving',1,0,?,?,?);
-- name: core.reopen
UPDATE m_installation SET writer_epoch=writer_epoch+1, baseline=?, capabilities=? WHERE installation_id=? AND writer_epoch=? AND state='serving';
-- name: core.tenant
INSERT INTO m_tenant(tenant_id) VALUES(?) ON CONFLICT DO NOTHING;
-- name: core.put
INSERT INTO m_tenant_content VALUES(?,?,?,?,?,?);
-- name: core.get
SELECT payload,digest FROM m_tenant_content WHERE tenant_id=? AND purpose=? AND content_id=?;
