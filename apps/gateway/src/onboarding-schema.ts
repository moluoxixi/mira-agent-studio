import type { DatabaseSync } from 'node:sqlite'

// Only the gateway installer creates these tables, in the same fenced database as the policy ledger.
export const onboardingSchema = `
CREATE TABLE IF NOT EXISTS onboarding_origins(
 tenant TEXT NOT NULL, installation TEXT NOT NULL, space TEXT NOT NULL, source_epoch TEXT NOT NULL UNIQUE,
 PRIMARY KEY(tenant,installation,space)
) STRICT;
CREATE TABLE IF NOT EXISTS onboarding_events(
 source_epoch TEXT NOT NULL REFERENCES onboarding_origins(source_epoch), sequence INTEGER NOT NULL CHECK(sequence>0),
 event_id TEXT NOT NULL UNIQUE, service_id TEXT NOT NULL, version INTEGER NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('published','retired')),
 digest TEXT NOT NULL, tools TEXT NOT NULL, occurred_at INTEGER NOT NULL,
 PRIMARY KEY(source_epoch,sequence), UNIQUE(source_epoch,service_id,version,state)
) STRICT;
CREATE TABLE IF NOT EXISTS onboarding_receipts(
 tenant TEXT NOT NULL, installation TEXT NOT NULL, space TEXT NOT NULL, actor TEXT NOT NULL,
 identity_epoch INTEGER NOT NULL, membership_epoch INTEGER NOT NULL,
 request_id TEXT NOT NULL, operation TEXT NOT NULL, input_digest TEXT NOT NULL, receipt TEXT NOT NULL,
 created_ms INTEGER NOT NULL, PRIMARY KEY(tenant,installation,space,actor,identity_epoch,membership_epoch,request_id)
) STRICT;
CREATE TABLE IF NOT EXISTS onboarding_services(
 tenant TEXT NOT NULL, installation TEXT NOT NULL, space TEXT NOT NULL, service_id TEXT NOT NULL,
 version INTEGER NOT NULL CHECK(version>0), connection_id TEXT NOT NULL,
 definition TEXT NOT NULL, definition_digest TEXT NOT NULL, published_ms INTEGER NOT NULL,
 retired_ms INTEGER,
 PRIMARY KEY(tenant,service_id,version),
 UNIQUE(tenant,installation,space,definition_digest)
) STRICT;
CREATE INDEX IF NOT EXISTS onboarding_visible ON onboarding_services(tenant,installation,space,retired_ms,service_id,version);
CREATE TABLE IF NOT EXISTS onboarding_reviews(
 tenant TEXT NOT NULL, installation TEXT NOT NULL, space TEXT NOT NULL, call_id TEXT NOT NULL,
 content_digest TEXT NOT NULL, authority_digest TEXT NOT NULL,
 reviewer TEXT NOT NULL, identity_epoch INTEGER NOT NULL, membership_epoch INTEGER NOT NULL,
 verdict TEXT NOT NULL CHECK(verdict IN ('approved','rejected')), expires_ms INTEGER NOT NULL,
 created_ms INTEGER NOT NULL, PRIMARY KEY(tenant,installation,space,call_id,reviewer)
) STRICT;
CREATE TABLE IF NOT EXISTS onboarding_reads(
 tenant TEXT NOT NULL, installation TEXT NOT NULL, space TEXT NOT NULL, service_id TEXT NOT NULL,
 version INTEGER NOT NULL, tool TEXT NOT NULL, application TEXT NOT NULL, call_id TEXT NOT NULL,
 input_digest TEXT NOT NULL, sent_ms INTEGER NOT NULL, received_ms INTEGER, output_digest TEXT,
 PRIMARY KEY(tenant,service_id,version,call_id),
 FOREIGN KEY(tenant,service_id,version) REFERENCES onboarding_services(tenant,service_id,version)
) STRICT;`

export function installOnboarding(db:DatabaseSync){
  db.exec(onboardingSchema)
}

export function hasOnboarding(db: DatabaseSync){
  return !!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='onboarding_origins'").get()
}
