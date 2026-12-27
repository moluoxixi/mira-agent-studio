-- name: conn.start
INSERT INTO m_connection VALUES(?,?,1,'active');
-- name: conn.head
SELECT * FROM m_connection WHERE tenant_id=? AND connection_id=?;
-- name: conn.save
INSERT INTO m_connection_version VALUES(?,?,?,?,?,?,?);
-- name: conn.change
UPDATE m_connection SET revision=revision+1,state=? WHERE tenant_id=? AND connection_id=? AND state='active' AND revision=?;
-- name: conn.version
SELECT v.*,c.state FROM m_connection_version v JOIN m_connection c USING(tenant_id,connection_id)
 WHERE v.tenant_id=? AND v.connection_id=? AND v.conn_rev=?;
-- name: conn.list
SELECT v.connection_id AS id,v.conn_rev AS version,c.revision,c.state,v.kind,v.created_ms AS createdMs
 FROM m_connection_version v JOIN m_connection c USING(tenant_id,connection_id)
 WHERE v.tenant_id=? ORDER BY v.connection_id,v.conn_rev DESC;
-- name: conn.grant
SELECT * FROM m_connection_grant WHERE tenant_id=? AND connection_id=? AND conn_rev=? AND space_id=? AND purpose=? AND agent_id=?;
-- name: conn.grants
SELECT connection_id AS id,conn_rev AS version,space_id AS target,purpose,agent_id AS agentId,
 revision,state,expires_ms AS expiresMs FROM m_connection_grant WHERE tenant_id=? ORDER BY connection_id,conn_rev,space_id,purpose;
-- name: conn.issue
INSERT INTO m_connection_grant VALUES(?,?,?,?,?,?,?,?,?)
 ON CONFLICT(tenant_id,connection_id,conn_rev,space_id,purpose,agent_id)
 DO UPDATE SET state=excluded.state,expires_ms=excluded.expires_ms,revision=excluded.revision
 WHERE revision+1=excluded.revision;
-- name: conn.impact
SELECT model_id AS id,model_ver AS version,conn_rev AS connectionRevision,state
 FROM m_model_config WHERE tenant_id=? AND connection_id=? ORDER BY model_id,model_ver;
-- name: conn.clear
UPDATE m_tenant_settings SET default_model_id=NULL,default_model_ver=NULL,model_settings_rev=model_settings_rev+1
 WHERE tenant_id=? AND EXISTS (SELECT 1 FROM m_model_config m WHERE m.tenant_id=m_tenant_settings.tenant_id
 AND m.connection_id=? AND m.model_id=m_tenant_settings.default_model_id AND m.model_ver=m_tenant_settings.default_model_ver);
-- name: model.save
INSERT INTO m_model_config VALUES(?,?,?,?,?,?,?,?,?,?,?,NULL,'draft');
-- name: model.last
SELECT COALESCE(MAX(model_ver),0) AS revision FROM m_model_config WHERE tenant_id=? AND model_id=?;
-- name: model.version
SELECT * FROM m_model_config WHERE tenant_id=? AND model_id=? AND model_ver=?;
-- name: model.change
UPDATE m_model_config SET state=?,evidence_id=COALESCE(?,evidence_id)
 WHERE tenant_id=? AND model_id=? AND model_ver=? AND state=?;
-- name: model.settings
SELECT default_model_id,default_model_ver,model_settings_rev FROM m_tenant_settings WHERE tenant_id=?;
-- name: model.choose
UPDATE m_tenant_settings SET default_model_id=?, default_model_ver=?,model_settings_rev=model_settings_rev+1
 WHERE tenant_id=? AND model_settings_rev=?;
-- name: model.clear
UPDATE m_tenant_settings SET default_model_id=NULL,default_model_ver=NULL,model_settings_rev=model_settings_rev+1
 WHERE tenant_id=? AND default_model_id=? AND default_model_ver=?;
-- name: model.list
SELECT model_id AS id,model_ver AS version,connection_id AS connectionId,conn_rev AS connectionRevision,
 model,max_output AS maxOutput,context_limit AS contextLimit,state,evidence_id AS runId
 FROM m_model_config WHERE tenant_id=? ORDER BY model_id,model_ver DESC;
-- name: model.runs
SELECT run_id AS runId, target_id AS id,target_rev AS version,state,created_ms AS createdMs
 FROM m_test_run WHERE tenant_id=? AND kind='model' ORDER BY created_ms DESC LIMIT 100;
-- name: model.impact
SELECT purpose,state,COUNT(*) AS calls FROM m_model_delivery WHERE tenant_id=? AND model_id=? AND model_ver=? GROUP BY purpose,state;
-- name: test.start
INSERT INTO m_test_run VALUES(?,?,?,?,?,?,?,?,'pending',?,NULL,NULL);
-- name: test.finish
UPDATE m_test_run SET state=?,finished_ms=?,proof_id=? WHERE tenant_id=? AND run_id=? AND state='pending';
-- name: test.get
SELECT * FROM m_test_run WHERE tenant_id=? AND run_id=? AND kind=?;
-- name: test.allocate
INSERT INTO m_test_allocation VALUES(?,?,?,?,?,'held',?,NULL);
-- name: test.release
UPDATE m_test_allocation SET state='released',released_ms=? WHERE tenant_id=? AND run_id=? AND state='held';
-- name: model.deliver
INSERT INTO m_model_delivery VALUES(?,?,?,?,?,?,?,?,?,'sent',NULL,NULL,?,NULL);
-- name: model.finish
UPDATE m_model_delivery SET state=?,response_id=?,tokens=?,finished_ms=? WHERE tenant_id=? AND origin=? AND state='sent';
-- name: model.delivery
SELECT * FROM m_model_delivery WHERE tenant_id=? AND origin=?;
-- name: model.pendingImpact
SELECT COUNT(*) AS pending,COALESCE(SUM(c.max_e8),0) AS heldE8
 FROM m_model_delivery d JOIN m_metered_call c ON c.tenant_id=d.tenant_id AND c.origin_key=d.origin
 WHERE d.tenant_id=? AND d.model_id=? AND d.model_ver=? AND c.state IN ('held','sent');
-- name: model.interrupted
UPDATE m_model_delivery SET state='unknown',finished_ms=? WHERE state='sent';
