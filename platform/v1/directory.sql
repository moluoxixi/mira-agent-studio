-- name: dirStale
-- tenant actor now
SELECT 1 AS stale FROM m_directory_object o
JOIN m_directory_link l USING (tenant_id,link_id)
CROSS JOIN (SELECT ? AS tenant, ? AS actor, ? AS checked)
WHERE o.tenant_id=tenant AND o.member_id=actor AND o.kind='person'
  AND (o.state<>'matched' OR l.state<>'authority' OR l.success_ms IS NULL
       OR checked<l.changed_ms OR checked-l.success_ms>=l.max_age_ms)
LIMIT 1;

-- name: dirLink
-- tenant
SELECT l.link_id,l.plan,l.endpoint_ref,l.max_age_ms,l.due_ms,l.cursor_ref,l.snapshot_key,l.success_ms,l.changed_ms,l.rev,
       b.scope_hash,p.digest,COALESCE((SELECT max(CAST(s.source_ver AS INTEGER)) FROM m_membership_barrier s
         WHERE s.tenant_id=l.tenant_id AND s.link_id=l.link_id AND s.decision='disable'),0) AS stop_sequence
FROM m_directory_link l
JOIN m_sync_batch b ON b.tenant_id=l.tenant_id AND b.link_id=l.link_id AND b.snapshot_key=l.snapshot_key AND b.mode='full' AND b.state='applied'
JOIN m_sync_page p ON p.tenant_id=b.tenant_id AND p.batch_id=b.batch_id AND p.page_no=1
WHERE l.tenant_id=? AND l.state='authority';

-- name: dirDue
-- now
SELECT l.tenant_id FROM m_directory_link l JOIN m_tenant t USING (tenant_id)
WHERE l.state='authority' AND t.state='active' AND l.due_ms<=?
AND NOT EXISTS (SELECT 1 FROM m_sync_batch b WHERE b.tenant_id=l.tenant_id AND b.state='preview')
ORDER BY l.due_ms,l.tenant_id;

-- name: dirObjects
-- tenant link
SELECT object_id,kind,external_id,member_id,candidate_ref,state FROM m_directory_object
WHERE tenant_id=? AND link_id=? ORDER BY kind,external_id;

-- name: dirMembers
-- tenant
SELECT member_id,state,stop_rev FROM m_member WHERE tenant_id=? ORDER BY member_id;

-- name: dirPending
-- tenant
SELECT batch_id,link_id,preview_hash,snapshot_key FROM m_sync_batch WHERE tenant_id=? AND state='preview';

-- name: dirBatch
-- tenant batchId
SELECT state FROM m_sync_batch WHERE tenant_id=? AND batch_id=?;

-- name: dirRetirePreview
-- now tenant
UPDATE m_sync_batch SET state='aborted',rev=rev+1,changed_ms=? WHERE tenant_id=? AND state='preview';

-- name: dirContent
-- tenant id schema digest size keyRef blob now now
INSERT INTO m_tenant_content (tenant_id,content_id,schema_code,digest,size_bytes,key_ref,cipher_body,created_ms,changed_ms)
VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(tenant_id,content_id) DO NOTHING;

-- name: dirCreate
-- tenant link endpoint plan maxAgeMs now now
INSERT INTO m_directory_link (tenant_id,link_id,provider_code,endpoint_ref,secret_ref,plan,max_age_ms,state,created_ms,changed_ms)
VALUES (?,?,'file',?,'deployment',?,?,'test',?,?) ON CONFLICT(tenant_id,link_id) DO UPDATE SET
  endpoint_ref=excluded.endpoint_ref, plan=excluded.plan, max_age_ms=excluded.max_age_ms, changed_ms=excluded.changed_ms
WHERE state='test';

-- name: dirStage
-- tenant batch link triggerKey stopFloor sequence scopeHash previewHash proposal cursor now now
INSERT INTO m_sync_batch (tenant_id,batch_id,link_id,trigger_key,mode,config_rev,rule_rev,stop_floor,snapshot_key,
                          page_count,scope_hash,preview_hash,proposal,next_cursor,state,created_ms,changed_ms)
VALUES (?,?,?,?,'full',1,1,?,?,1,?,?,?,?,'preview',?,?);

-- name: dirPage
-- tenant batch sequence payload digest now
INSERT INTO m_sync_page (tenant_id,batch_id,page_no,page_key,payload,digest,created_ms) VALUES (?,?,1,?,?,?,?);

-- name: dirObject
-- tenant objectId link kind external member candidate sequence batch state now now
INSERT INTO m_directory_object (tenant_id,object_id,link_id,kind,external_id,member_id,candidate_ref,source_ver,batch_id,state,created_ms,changed_ms)
VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
ON CONFLICT(tenant_id,object_id) DO UPDATE SET member_id=excluded.member_id,candidate_ref=excluded.candidate_ref,
    source_ver=excluded.source_ver,batch_id=excluded.batch_id,state=excluded.state,rev=rev+1,changed_ms=excluded.changed_ms;

-- name: dirDisableEdges
-- now tenant link
UPDATE m_directory_edge SET enabled=0,rev=rev+1,changed_ms=? WHERE tenant_id=? AND link_id=? AND enabled=1;

-- name: dirEdge
-- tenant link from relation to batch now now
INSERT INTO m_directory_edge (tenant_id,link_id,from_id,relation,to_id,batch_id,created_ms,changed_ms)
VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(tenant_id,link_id,from_id,relation,to_id)
DO UPDATE SET enabled=1,batch_id=excluded.batch_id,rev=rev+1,changed_ms=excluded.changed_ms;

-- name: dirDisable
-- now tenant actor
UPDATE m_member SET state='disabled',employment_rev=employment_rev+1,stop_rev=stop_rev+1,rev=rev+1,changed_ms=?
WHERE tenant_id=? AND member_id=? AND state IN ('active','pending');

-- name: dirBarrier
-- link sequence batch now tenant actor
INSERT INTO m_membership_barrier (tenant_id,member_id,stop_rev,link_id,source_ver,decision,proof_ref,created_ms)
SELECT tenant_id,member_id,stop_rev,?,?,'disable',?,? FROM m_member WHERE tenant_id=? AND member_id=?;

-- name: dirApprove
-- approvedBy proof now tenant batch
UPDATE m_sync_batch SET state='applied',approved_by=?,approval_ref=?,rev=rev+1,changed_ms=?
WHERE tenant_id=? AND batch_id=? AND state='preview';

-- name: dirAdvance
-- plan maxAgeMs due cursor sequence captured now tenant link
UPDATE m_directory_link SET plan=?,max_age_ms=?,due_ms=?,cursor_ref=?,snapshot_key=?,applied_rule_rev=1,success_ms=?,
    rev=rev+1,changed_ms=?,state='authority' WHERE tenant_id=? AND link_id=? AND state IN ('authority','test');

-- name: dirAudit
-- tenant eventId team actor batch action link result proof now
INSERT INTO m_audit_event (tenant_id,event_id,team_id,actor_key,request_id,action_code,target_kind,target_key,result,proof_ref,created_ms)
VALUES (?,?,?,?,?,?,'directory',?,?,?,?);

-- name: dirRetry
-- due tenant link
UPDATE m_directory_link SET due_ms=? WHERE tenant_id=? AND link_id=? AND state='authority';

-- name: dirSeenCursor
-- tenant link cursor
SELECT 1 FROM m_sync_batch WHERE tenant_id=? AND link_id=? AND next_cursor=? AND state='applied' LIMIT 1;

-- name: dirStats
-- tenant link
SELECT count(*) FILTER (WHERE kind='org' AND state='matched') AS departments,
       count(*) FILTER (WHERE kind='person' AND state<>'inactive') AS people,
       count(*) FILTER (WHERE kind='person' AND state='inactive') AS inactive
FROM m_directory_object WHERE tenant_id=? AND link_id=?;

-- name: dirStopTarget
-- tenant link externalId actor
SELECT d.object_id,d.state,d.source_ver,m.stop_rev,m.state AS member_state
FROM m_directory_object d JOIN m_member m USING (tenant_id,member_id)
WHERE d.tenant_id=? AND d.link_id=? AND d.external_id=? AND d.member_id=? AND d.kind='person';

-- name: dirStopPrior
-- tenant link trigger
SELECT b.preview_hash,p.digest,b.approved_by FROM m_sync_batch b JOIN m_sync_page p USING(tenant_id,batch_id)
WHERE b.tenant_id=? AND b.link_id=? AND b.trigger_key=? AND b.mode='delta' AND b.state='applied' AND p.page_no=1;

-- name: dirStopBatch
-- tenant batch link trigger stopFloor sequence scopeHash confirmation proposal approver proof now now
INSERT INTO m_sync_batch (tenant_id,batch_id,link_id,trigger_key,mode,config_rev,rule_rev,stop_floor,snapshot_key,
                          page_count,scope_hash,preview_hash,proposal,approved_by,approval_ref,state,created_ms,changed_ms)
VALUES (?,?,?,?,'delta',1,1,?,?,1,?,?,?,?,?,'applied',?,?);

-- name: dirStopOne
-- sequence batch now tenant objectId actor
UPDATE m_directory_object SET state='inactive',source_ver=?,batch_id=?,rev=rev+1,changed_ms=?
WHERE tenant_id=? AND object_id=? AND member_id=? AND state='matched';

-- name: dirStopEdges
-- now tenant link objectId
UPDATE m_directory_edge SET enabled=0,rev=rev+1,changed_ms=?
WHERE tenant_id=? AND link_id=? AND from_id=? AND enabled=1;
