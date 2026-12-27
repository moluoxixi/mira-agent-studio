CREATE TABLE m_soul_version (
  tenant_id TEXT NOT NULL, space_id TEXT NOT NULL, asset_id TEXT NOT NULL, revision INTEGER NOT NULL CHECK(revision>0),
  author TEXT NOT NULL, title TEXT NOT NULL, content_id TEXT NOT NULL, digest TEXT NOT NULL CHECK(length(digest)=64),
  state TEXT NOT NULL CHECK(state IN ('draft','published')), created_ms INTEGER NOT NULL, published_ms INTEGER,
  PRIMARY KEY(tenant_id,space_id,asset_id,revision),
  FOREIGN KEY(tenant_id,space_id,author) REFERENCES m_space_member(tenant_id,space_id,member_id),
  FOREIGN KEY(tenant_id,content_id) REFERENCES m_tenant_content(tenant_id,content_id),
  CHECK((state='draft') = (published_ms IS NULL))
);
-- statement
CREATE TABLE m_skill_draft (
  tenant_id TEXT NOT NULL, space_id TEXT NOT NULL, asset_id TEXT NOT NULL, revision INTEGER NOT NULL CHECK(revision>0),
  author TEXT NOT NULL, title TEXT NOT NULL, content_id TEXT NOT NULL, digest TEXT NOT NULL CHECK(length(digest)=64),
  state TEXT NOT NULL CHECK(state IN ('draft','published')), created_ms INTEGER NOT NULL, published_ms INTEGER,
  PRIMARY KEY(tenant_id,space_id,asset_id,revision),
  FOREIGN KEY(tenant_id,space_id,author) REFERENCES m_space_member(tenant_id,space_id,member_id),
  FOREIGN KEY(tenant_id,content_id) REFERENCES m_tenant_content(tenant_id,content_id),
  CHECK((state='draft') = (published_ms IS NULL))
);
-- statement
CREATE TABLE m_skill_version (
  tenant_id TEXT NOT NULL, space_id TEXT NOT NULL, asset_id TEXT NOT NULL, revision INTEGER NOT NULL,
  content_id TEXT NOT NULL, slug TEXT NOT NULL, digest TEXT NOT NULL, published_ms INTEGER NOT NULL,
  PRIMARY KEY(tenant_id,space_id,asset_id,revision),
  FOREIGN KEY(tenant_id,space_id,asset_id,revision) REFERENCES m_skill_draft(tenant_id,space_id,asset_id,revision),
  FOREIGN KEY(tenant_id,content_id) REFERENCES m_tenant_content(tenant_id,content_id)
);
-- statement
CREATE TABLE m_skill_file (
  tenant_id TEXT NOT NULL, space_id TEXT NOT NULL, asset_id TEXT NOT NULL, revision INTEGER NOT NULL,
  path_hash TEXT NOT NULL, encoding TEXT NOT NULL CHECK(encoding IN ('base64','utf8')),
  size_bytes INTEGER NOT NULL CHECK(size_bytes BETWEEN 0 AND 262144), digest TEXT NOT NULL,
  PRIMARY KEY(tenant_id,space_id,asset_id,revision,path_hash),
  FOREIGN KEY(tenant_id,space_id,asset_id,revision) REFERENCES m_skill_version(tenant_id,space_id,asset_id,revision)
);
-- statement
CREATE TABLE m_review_request (
  tenant_id TEXT NOT NULL, review_id TEXT NOT NULL, space_id TEXT NOT NULL, kind TEXT NOT NULL,
  target TEXT NOT NULL, digest TEXT NOT NULL CHECK(length(digest)=64), author TEXT NOT NULL,
  submitted_ms INTEGER NOT NULL, state TEXT NOT NULL CHECK(state IN ('pending','approved','rejected','cancelled','stale')),
  reviewer TEXT, decided_ms INTEGER,
  PRIMARY KEY(tenant_id,review_id),
  FOREIGN KEY(tenant_id,space_id,author) REFERENCES m_space_member(tenant_id,space_id,member_id),
  FOREIGN KEY(tenant_id,reviewer) REFERENCES m_member(tenant_id,member_id),
  CHECK(state NOT IN ('approved','rejected') OR (reviewer IS NOT NULL AND author<>reviewer AND decided_ms IS NOT NULL))
);
-- statement
CREATE TABLE m_catalog_item (
  tenant_id TEXT NOT NULL, item_id TEXT NOT NULL, review_id TEXT NOT NULL, space_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('skill','soul')), asset_id TEXT NOT NULL, revision INTEGER NOT NULL,
  asset_digest TEXT NOT NULL, title TEXT NOT NULL, target_id TEXT NOT NULL, delivery_mode TEXT NOT NULL,
  grant_id TEXT NOT NULL, grant_rev INTEGER NOT NULL, portable_id TEXT NOT NULL, expires_ms INTEGER NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('pending','approved','rejected','withdrawn')), item_rev INTEGER NOT NULL,
  PRIMARY KEY(tenant_id,item_id), UNIQUE(tenant_id,review_id),
  FOREIGN KEY(tenant_id,review_id) REFERENCES m_review_request(tenant_id,review_id),
  FOREIGN KEY(tenant_id,space_id) REFERENCES m_space(tenant_id,space_id),
  FOREIGN KEY(tenant_id,target_id) REFERENCES m_space(tenant_id,space_id),
  FOREIGN KEY(tenant_id,grant_id,grant_rev) REFERENCES m_resource_grantee(tenant_id,grant_id,grant_rev),
  FOREIGN KEY(tenant_id,portable_id) REFERENCES m_tenant_content(tenant_id,content_id),
  CHECK(delivery_mode IN ('shared','copy','reference'))
);
-- statement
CREATE TABLE m_transfer (
  tenant_id TEXT NOT NULL, transfer_id TEXT NOT NULL, item_id TEXT NOT NULL, space_id TEXT NOT NULL,
  receiver TEXT NOT NULL, local_id TEXT NOT NULL, delivery_mode TEXT NOT NULL, received_ms INTEGER NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('installed','revoked','recall','disposed')),
  PRIMARY KEY(tenant_id,transfer_id), UNIQUE(tenant_id,item_id), UNIQUE(tenant_id,space_id,local_id),
  FOREIGN KEY(tenant_id,item_id) REFERENCES m_catalog_item(tenant_id,item_id),
  FOREIGN KEY(tenant_id,space_id,receiver) REFERENCES m_space_member(tenant_id,space_id,member_id)
);
-- statement
CREATE TABLE m_skill_receipt (
  tenant_id TEXT NOT NULL, receipt_id TEXT NOT NULL, space_id TEXT NOT NULL, actor TEXT NOT NULL,
  content_id TEXT NOT NULL, digest TEXT NOT NULL, received_ms INTEGER NOT NULL,
  PRIMARY KEY(tenant_id,receipt_id),
  FOREIGN KEY(tenant_id,space_id,actor) REFERENCES m_space_member(tenant_id,space_id,member_id),
  FOREIGN KEY(tenant_id,content_id) REFERENCES m_tenant_content(tenant_id,content_id)
);
