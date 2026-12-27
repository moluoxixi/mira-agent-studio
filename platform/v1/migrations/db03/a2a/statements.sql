-- name: a2a.accept
INSERT INTO m_inbound_message VALUES(?,?,?,?,?,?,?,?,?,?);
-- name: a2a.inbound
SELECT * FROM m_inbound_message WHERE tenant_id=? AND channel_hash=? AND message_id=?;
-- name: a2a.byJob
SELECT * FROM m_inbound_message WHERE tenant_id=? AND channel_hash=? AND job_id=? AND basis_id=?;
-- name: a2a.tasks
SELECT * FROM m_inbound_message WHERE tenant_id=? AND channel_hash=? AND basis_id=? AND job_id>? ORDER BY job_id LIMIT ?;
-- name: a2a.bind
INSERT INTO m_agent_card VALUES(?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT DO NOTHING;
-- name: a2a.card
SELECT * FROM m_agent_card WHERE tenant_id=? AND space_id=? AND card_id=?;
-- name: a2a.cards
SELECT * FROM m_agent_card WHERE tenant_id=? AND space_id=? ORDER BY created_ms DESC;
-- name: a2a.original
SELECT * FROM m_delegation WHERE tenant_id=? AND actor=? AND kind='remote'
 AND ((job_id IS NULL AND step_id=?) OR (target=? AND message_id=?)) LIMIT 2;
-- name: a2a.unresolved
SELECT step_id,message_id,request_hash FROM m_delegation
 WHERE tenant_id=? AND actor=? AND basis_id=? AND kind='remote' AND job_id IS NULL
 AND state IN ('sending','unknown','cancel_pending');
-- name: a2a.get
SELECT d.*,r.remote_task,r.context_id,r.result_id,COALESCE(r.revision,0) AS revision
 FROM m_delegation d LEFT JOIN m_delegation_receipt r USING(tenant_id,delegation_id)
 WHERE d.tenant_id=? AND d.delegation_id=? AND d.kind='remote' ORDER BY r.revision DESC LIMIT 1;
-- name: a2a.list
WITH cursor(last_priority,before_ms,after_id,card,message) AS (VALUES(?,?,?,?,?)),
 history AS (
 SELECT d.tenant_id,d.delegation_id,d.basis_id,d.message_id,d.state,d.created_ms,
   CASE WHEN d.state IN ('sending','unknown','cancel_pending') THEN 1 ELSE 0 END AS priority
 FROM m_delegation d JOIN m_agent_card c ON c.tenant_id=d.tenant_id AND c.card_id=d.basis_id
 WHERE d.tenant_id=? AND c.space_id=? AND d.actor=? AND d.kind='remote')
SELECT h.*,
 COALESCE((SELECT MAX(r.revision) FROM m_delegation_receipt r
   WHERE r.tenant_id=h.tenant_id AND r.delegation_id=h.delegation_id),0) AS revision
 FROM history h CROSS JOIN cursor
 WHERE (cursor.card IS NULL OR (h.basis_id=cursor.card AND h.message_id=cursor.message))
 AND (cursor.before_ms IS NULL OR h.priority<cursor.last_priority OR (h.priority=cursor.last_priority
   AND (h.created_ms<cursor.before_ms OR (h.created_ms=cursor.before_ms AND h.delegation_id>cursor.after_id))))
 ORDER BY h.priority DESC,h.created_ms DESC,h.delegation_id LIMIT 101;
