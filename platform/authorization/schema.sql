-- Same authorization extension for one J or N installation. Read the server-owned
-- membership from the platform at every admission and final consume.
CREATE TABLE IF NOT EXISTS access_connection (
  tenant TEXT NOT NULL, issuer TEXT NOT NULL, client TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK(revision>0), digest TEXT NOT NULL,
  PRIMARY KEY(tenant,revision)
) STRICT;
CREATE TABLE IF NOT EXISTS login_transaction (
  state TEXT PRIMARY KEY, browser TEXT NOT NULL, tenant TEXT NOT NULL, revision INTEGER NOT NULL,
  destination TEXT NOT NULL, expires INTEGER NOT NULL, claimed INTEGER,
  FOREIGN KEY (tenant,revision) REFERENCES access_connection(tenant,revision)
) STRICT;
CREATE INDEX IF NOT EXISTS login_validity ON login_transaction(expires);
CREATE TABLE IF NOT EXISTS web_session (
  session TEXT PRIMARY KEY, tenant TEXT NOT NULL, revision INTEGER NOT NULL, subject TEXT NOT NULL, actor TEXT NOT NULL,
  sid TEXT NOT NULL, access_revision INTEGER NOT NULL, expires INTEGER NOT NULL, revoked INTEGER, reported INTEGER,
  FOREIGN KEY (tenant,revision) REFERENCES access_connection(tenant,revision)
) STRICT;
CREATE INDEX IF NOT EXISTS revocation_delivery ON web_session(tenant,revision,revoked) WHERE reported IS NULL;
CREATE INDEX IF NOT EXISTS web_identity ON web_session(tenant,revision,subject,sid);
CREATE TABLE IF NOT EXISTS business_task (
  id TEXT PRIMARY KEY, tenant TEXT NOT NULL, team TEXT NOT NULL, actor TEXT NOT NULL, session TEXT NOT NULL REFERENCES web_session(session),
  action TEXT NOT NULL CHECK(action IN ('stock.read','stock.submit','stock.receipt','stock.cancel')),
  args TEXT NOT NULL, origin_hash TEXT NOT NULL, chain TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('draft','sending','waiting','ready','failed','finished','unknown','cancelled','expired')),
  revision INTEGER NOT NULL DEFAULT 1,intent TEXT, intent_expires INTEGER,intent_revision INTEGER NOT NULL DEFAULT 0,
  interaction TEXT, interaction_revision INTEGER, interaction_round INTEGER,interaction_expires INTEGER, operation TEXT, result TEXT, created INTEGER NOT NULL,
  settled INTEGER NOT NULL DEFAULT 0 CHECK(settled IN (0,1)),
  execution TEXT NOT NULL,attempt INTEGER NOT NULL DEFAULT 1, step TEXT NOT NULL, occurrence INTEGER NOT NULL DEFAULT 1,
  UNIQUE(tenant,team,actor,execution,step,occurrence)
) STRICT;
CREATE INDEX IF NOT EXISTS agent_settlement ON business_task(tenant,team,state) WHERE chain<>'workbench' AND settled=0;
CREATE INDEX IF NOT EXISTS business_owner ON business_task(tenant,team,actor,created);
CREATE TABLE IF NOT EXISTS dispatch_permit (
  id TEXT PRIMARY KEY, task TEXT NOT NULL REFERENCES business_task(id), request_hash TEXT NOT NULL, session TEXT NOT NULL REFERENCES web_session(session),
  revision INTEGER NOT NULL, interaction TEXT, expires INTEGER NOT NULL, consumed INTEGER, epoch TEXT UNIQUE, operation TEXT, intent_revision INTEGER,
  UNIQUE(task,revision)
) STRICT;
CREATE TABLE IF NOT EXISTS authority_event (
  source TEXT NOT NULL, id TEXT NOT NULL, digest TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY(source,id)
) STRICT;

CREATE INDEX IF NOT EXISTS business_operation ON business_task(tenant,team,actor,operation,action,state);
CREATE TABLE IF NOT EXISTS gateway_progress (
  operation TEXT NOT NULL, origin_key TEXT NOT NULL, revision INTEGER NOT NULL, status TEXT NOT NULL,
  event TEXT NOT NULL UNIQUE, at INTEGER NOT NULL, PRIMARY KEY(operation,revision)
) STRICT;
-- Keep the original result and every independent read. Only use this projection
-- after checking the current user's permission to see receipt details.
CREATE VIEW IF NOT EXISTS observed_task AS
 SELECT t.*,
 CASE WHEN t.action='stock.submit' AND t.operation IS NOT NULL THEN (
   SELECT r.result FROM business_task r WHERE r.tenant=t.tenant AND r.team=t.team AND r.actor=t.actor
    AND r.operation=t.operation AND r.action='stock.receipt' AND r.state='finished'
    AND json_extract(r.result,'$.revision')>=coalesce(json_extract(t.result,'$.revision'),0)
   ORDER BY json_extract(r.result,'$.revision') DESC,r.created DESC LIMIT 1
 ) END AS receipt_result,
 CASE WHEN t.action='stock.submit' AND t.operation IS NOT NULL THEN (
   SELECT json_object('status',g.status,'revision',g.revision) FROM gateway_progress g
   WHERE g.operation=t.operation AND g.origin_key=t.id ORDER BY g.revision DESC LIMIT 1
 ) END AS progress,
 EXISTS(SELECT 1 FROM business_task c WHERE c.tenant=t.tenant AND c.team=t.team AND c.actor=t.actor
    AND c.action='stock.cancel' AND c.state='finished' AND json_extract(c.args,'$.original')=t.operation
    AND json_extract(c.result,'$.status')='cancelled') AS was_cancelled
 FROM business_task t;


CREATE TABLE IF NOT EXISTS agent_origin(
 job TEXT PRIMARY KEY,tenant TEXT NOT NULL,team TEXT NOT NULL,actor TEXT NOT NULL,
 session TEXT NOT NULL REFERENCES web_session(session),created INTEGER NOT NULL
) STRICT;

-- An unattended count has no browser session. The enterprise occurrence,
-- authorization basis and single-use permit are one durable read attempt.
CREATE TABLE IF NOT EXISTS assigned_read (
  tenant TEXT NOT NULL, team TEXT NOT NULL, client TEXT NOT NULL, revision INTEGER NOT NULL,
  assignment TEXT NOT NULL, occurrence INTEGER NOT NULL CHECK(occurrence>0),
  actor TEXT NOT NULL, position TEXT NOT NULL, sku TEXT NOT NULL, basis TEXT NOT NULL,
  call_id TEXT NOT NULL UNIQUE, permit_id TEXT NOT NULL UNIQUE, request_hash TEXT NOT NULL,
  expires INTEGER NOT NULL, epoch TEXT UNIQUE,
  state TEXT NOT NULL DEFAULT 'sending' CHECK(state IN ('sending','finished','failed')),
  PRIMARY KEY(tenant,team,client,assignment,occurrence),
  FOREIGN KEY (tenant,revision) REFERENCES access_connection(tenant,revision),
  CHECK(state<>'finished' OR epoch IS NOT NULL)
) STRICT;

-- A warehouse submission can be one step in an answer. Only the original
-- operator may accept the verified outcome. Its digest survives a crash
-- between this decision and closing the conversation in the platform DB.
CREATE TABLE IF NOT EXISTS agent_answer (
  task TEXT PRIMARY KEY REFERENCES business_task(id),
  decision TEXT, revision INTEGER, accepted INTEGER,
  CHECK((decision IS NULL AND revision IS NULL AND accepted IS NULL) OR
        (decision IS NOT NULL AND revision IS NOT NULL AND accepted IS NOT NULL))
) STRICT;
CREATE VIEW IF NOT EXISTS answer_evidence AS
SELECT a.task,a.decision,a.revision,t.settled,t.receipt_result,
 CASE WHEN t.action='stock.submit' AND t.chain<>'workbench' AND t.state='finished'
  AND t.operation IS NOT NULL AND t.was_cancelled=0
  AND json_extract(t.receipt_result,'$.operationId')=t.operation
  AND json_extract(t.receipt_result,'$.application')=json_extract(t.result,'$.application')
  AND json_extract(t.receipt_result,'$.sku')=json_extract(t.args,'$.sku')
  AND json_extract(t.receipt_result,'$.quantity')=json_extract(t.args,'$.quantity')
  AND json_extract(t.receipt_result,'$.status')='done'
  AND length(json_extract(t.receipt_result,'$.receipt'))>0
  AND json_extract(t.receipt_result,'$.before')-json_extract(t.receipt_result,'$.after')=json_extract(t.args,'$.quantity')
  AND coalesce(json_extract(t.progress,'$.revision'),0)<=json_extract(t.receipt_result,'$.revision')
 THEN 1 ELSE 0 END AS eligible
FROM agent_answer a JOIN observed_task t ON t.id=a.task;
