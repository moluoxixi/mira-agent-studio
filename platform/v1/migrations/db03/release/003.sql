ALTER TABLE m_asset_access ADD COLUMN sponsor_space TEXT CHECK(sponsor_space IS NULL OR payer='consumer');
-- statement
CREATE TABLE m_basis_sponsorship (
 tenant_id TEXT NOT NULL,basis_id TEXT NOT NULL,sponsor_space TEXT NOT NULL,approver TEXT NOT NULL,
 identity_epoch INTEGER NOT NULL,membership_epoch INTEGER NOT NULL,approved_ms INTEGER NOT NULL,
 revoked_ms INTEGER,revoker TEXT,
 PRIMARY KEY(tenant_id,basis_id),
 FOREIGN KEY(tenant_id,basis_id) REFERENCES m_asset_access(tenant_id,basis_id),
 FOREIGN KEY(tenant_id,sponsor_space,approver) REFERENCES m_space_member(tenant_id,space_id,member_id),
 FOREIGN KEY(tenant_id,revoker) REFERENCES m_member(tenant_id,member_id),
 CHECK((revoked_ms IS NULL)=(revoker IS NULL))
);
-- statement
CREATE INDEX ix_sponsor_basis ON m_asset_access(tenant_id,sponsor_space,state);
-- statement
CREATE TABLE m_charge_basis (
 tenant_id TEXT NOT NULL,origin_key TEXT NOT NULL,basis_id TEXT NOT NULL,basis_revision INTEGER NOT NULL CHECK(basis_revision>0),
 producer_space TEXT,
 PRIMARY KEY(tenant_id,origin_key),
 FOREIGN KEY(tenant_id,origin_key) REFERENCES m_metered_call(tenant_id,origin_key),
 FOREIGN KEY(tenant_id,basis_id) REFERENCES m_asset_access(tenant_id,basis_id),
 FOREIGN KEY(tenant_id,producer_space) REFERENCES m_space(tenant_id,space_id)
);
