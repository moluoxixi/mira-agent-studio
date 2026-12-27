CREATE TABLE m_agent (
 tenant_id TEXT NOT NULL, agent_id TEXT NOT NULL, space_id TEXT NOT NULL, creator TEXT NOT NULL,
 next_version INTEGER NOT NULL CHECK(next_version>0), created_ms INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,agent_id),
 FOREIGN KEY(tenant_id,space_id,creator) REFERENCES m_space_member(tenant_id,space_id,member_id)
);
-- statement
CREATE TABLE m_agent_draft (
 tenant_id TEXT NOT NULL, draft_id TEXT NOT NULL, draft_rev INTEGER NOT NULL, agent_id TEXT NOT NULL,
 author TEXT NOT NULL, title TEXT NOT NULL, content_id TEXT NOT NULL, digest TEXT NOT NULL,
 source_version INTEGER, archived INTEGER NOT NULL DEFAULT 0 CHECK(archived IN(0,1)), changed_ms INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,draft_id,draft_rev),
 FOREIGN KEY(tenant_id,agent_id) REFERENCES m_agent(tenant_id,agent_id),
 FOREIGN KEY(tenant_id,author) REFERENCES m_member(tenant_id,member_id),
 FOREIGN KEY(tenant_id,content_id) REFERENCES m_tenant_content(tenant_id,content_id),
 FOREIGN KEY(tenant_id,agent_id,source_version) REFERENCES m_agent_release(tenant_id,agent_id,version)
);
-- statement
CREATE TABLE m_test_sample (
 tenant_id TEXT NOT NULL, agent_id TEXT NOT NULL, revision INTEGER NOT NULL, sample_id TEXT NOT NULL,
 position INTEGER NOT NULL, fingerprint TEXT NOT NULL, content_id TEXT NOT NULL, created_ms INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,agent_id,revision,sample_id),
 FOREIGN KEY(tenant_id,agent_id) REFERENCES m_agent(tenant_id,agent_id),
 FOREIGN KEY(tenant_id,content_id) REFERENCES m_tenant_content(tenant_id,content_id)
);
-- statement
CREATE TABLE m_trial_result (
 tenant_id TEXT NOT NULL, run_id TEXT NOT NULL, draft_id TEXT NOT NULL, draft_rev INTEGER NOT NULL,
 sample_rev INTEGER NOT NULL, sample_id TEXT NOT NULL, fingerprint TEXT NOT NULL,
 delivery TEXT NOT NULL CHECK(delivery IN('stream','whole')), evidence TEXT NOT NULL,
 PRIMARY KEY(tenant_id,run_id),
 FOREIGN KEY(tenant_id,run_id) REFERENCES m_test_run(tenant_id,run_id),
 FOREIGN KEY(tenant_id,draft_id,draft_rev) REFERENCES m_agent_draft(tenant_id,draft_id,draft_rev)
);
-- statement
CREATE TABLE m_agent_candidate (
 tenant_id TEXT NOT NULL, review_id TEXT NOT NULL, draft_id TEXT NOT NULL, draft_rev INTEGER NOT NULL,
 agent_id TEXT NOT NULL, reserved_version INTEGER, sample_rev INTEGER NOT NULL, evidence TEXT NOT NULL,
 verified INTEGER NOT NULL CHECK(verified IN (0,1)), votes INTEGER NOT NULL CHECK(votes IN(1,2)), revision INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,review_id), UNIQUE(tenant_id,agent_id,reserved_version),
 FOREIGN KEY(tenant_id,agent_id) REFERENCES m_agent(tenant_id,agent_id),
 FOREIGN KEY(tenant_id,draft_id,draft_rev) REFERENCES m_agent_draft(tenant_id,draft_id,draft_rev),
 FOREIGN KEY(tenant_id,review_id) REFERENCES m_review_request(tenant_id,review_id)
);
-- statement
CREATE TABLE m_review_vote (
 tenant_id TEXT NOT NULL, review_id TEXT NOT NULL, reviewer TEXT NOT NULL, person_hash TEXT NOT NULL, membership_epoch INTEGER NOT NULL,
 decision TEXT NOT NULL CHECK(decision IN('approved','rejected')), voted_ms INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,review_id,person_hash),
 FOREIGN KEY(tenant_id,review_id) REFERENCES m_review_request(tenant_id,review_id),
 FOREIGN KEY(tenant_id,reviewer) REFERENCES m_member(tenant_id,member_id)
);
-- statement
CREATE TABLE m_agent_release (
 tenant_id TEXT NOT NULL, agent_id TEXT NOT NULL, version INTEGER NOT NULL CHECK(version>0), review_id TEXT NOT NULL,
 title TEXT NOT NULL, content_id TEXT NOT NULL, digest TEXT NOT NULL, publisher TEXT NOT NULL, member_epoch INTEGER NOT NULL,
 identity_epoch INTEGER NOT NULL, model_id TEXT NOT NULL, model_ver INTEGER NOT NULL, environment_id TEXT NOT NULL,
 environment_rev INTEGER NOT NULL, published_ms INTEGER NOT NULL, withdrawn_ms INTEGER, state TEXT NOT NULL CHECK(state IN('active','withdrawn')),
 PRIMARY KEY(tenant_id,agent_id,version), UNIQUE(tenant_id,review_id),
 FOREIGN KEY(tenant_id,agent_id) REFERENCES m_agent(tenant_id,agent_id),
 FOREIGN KEY(tenant_id,review_id) REFERENCES m_agent_candidate(tenant_id,review_id),
 FOREIGN KEY(tenant_id,content_id) REFERENCES m_tenant_content(tenant_id,content_id),
 FOREIGN KEY(tenant_id,publisher) REFERENCES m_member(tenant_id,member_id),
 FOREIGN KEY(tenant_id,model_id,model_ver) REFERENCES m_model_config(tenant_id,model_id,model_ver)
);
-- statement
CREATE TABLE m_release_asset (
 tenant_id TEXT NOT NULL, agent_id TEXT NOT NULL, version INTEGER NOT NULL, kind TEXT NOT NULL,
 asset_id TEXT NOT NULL, asset_ver INTEGER NOT NULL, digest TEXT NOT NULL,
 PRIMARY KEY(tenant_id,agent_id,version,kind,asset_id),
 FOREIGN KEY(tenant_id,agent_id,version) REFERENCES m_agent_release(tenant_id,agent_id,version)
);
-- statement
CREATE TABLE m_asset_access (
 tenant_id TEXT NOT NULL, basis_id TEXT NOT NULL, agent_id TEXT NOT NULL, version INTEGER NOT NULL, review_id TEXT NOT NULL,
 grant_id TEXT NOT NULL, grant_rev INTEGER NOT NULL, target_kind TEXT NOT NULL CHECK(target_kind IN ('space','member')),
 target_id TEXT NOT NULL, purpose TEXT NOT NULL, payer TEXT NOT NULL CHECK(payer IN ('consumer','source')),
 allowed_fields TEXT NOT NULL, accepted_fields TEXT, receiver TEXT, receiver_epoch INTEGER,
 revision INTEGER NOT NULL CHECK(revision>0), state TEXT NOT NULL CHECK(state IN ('pending','approved','accepted','active','stopped','withdrawn','revoked')),
 PRIMARY KEY(tenant_id,basis_id), UNIQUE(tenant_id,grant_id,grant_rev),
 FOREIGN KEY(tenant_id,agent_id,version) REFERENCES m_agent_release(tenant_id,agent_id,version),
 FOREIGN KEY(tenant_id,review_id) REFERENCES m_review_request(tenant_id,review_id),
 FOREIGN KEY(tenant_id,grant_id,grant_rev) REFERENCES m_resource_grantee(tenant_id,grant_id,grant_rev),
 FOREIGN KEY(tenant_id,receiver) REFERENCES m_member(tenant_id,member_id)
);
-- statement
CREATE TABLE m_release_scope (
 tenant_id TEXT NOT NULL, basis_id TEXT NOT NULL, automatic INTEGER NOT NULL CHECK(automatic IN (0,1)),
 activated_ms INTEGER NOT NULL, stopped_ms INTEGER, finish_until INTEGER,
 PRIMARY KEY(tenant_id,basis_id),
 FOREIGN KEY(tenant_id,basis_id) REFERENCES m_asset_access(tenant_id,basis_id)
);
-- statement
CREATE TABLE m_release_selection (
 tenant_id TEXT NOT NULL, agent_id TEXT NOT NULL, space_id TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('default','pilot')),
 revision INTEGER NOT NULL, basis_id TEXT NOT NULL, baseline TEXT, expires_ms INTEGER, changed_ms INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,agent_id,space_id,kind),
 FOREIGN KEY(tenant_id,agent_id) REFERENCES m_agent(tenant_id,agent_id),
 FOREIGN KEY(tenant_id,space_id) REFERENCES m_space(tenant_id,space_id),
 FOREIGN KEY(tenant_id,basis_id) REFERENCES m_release_scope(tenant_id,basis_id),
 FOREIGN KEY(tenant_id,baseline) REFERENCES m_release_scope(tenant_id,basis_id)
);
-- statement
CREATE UNIQUE INDEX uq_pilot ON m_release_selection(tenant_id,agent_id) WHERE kind='pilot' AND baseline IS NOT NULL;
-- statement
CREATE TABLE m_pilot_member (
 tenant_id TEXT NOT NULL, basis_id TEXT NOT NULL, revision INTEGER NOT NULL, member_id TEXT NOT NULL,
 membership_epoch INTEGER NOT NULL, person_hash TEXT NOT NULL,
 PRIMARY KEY(tenant_id,basis_id,revision,person_hash),
 FOREIGN KEY(tenant_id,basis_id) REFERENCES m_release_scope(tenant_id,basis_id),
 FOREIGN KEY(tenant_id,member_id) REFERENCES m_member(tenant_id,member_id)
);
