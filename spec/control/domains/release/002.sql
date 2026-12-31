ALTER TABLE m_release_selection ADD COLUMN basis_rev INTEGER CHECK (basis_rev>0);
-- statement
ALTER TABLE m_release_selection ADD COLUMN baseline_rev INTEGER CHECK (baseline_rev>0);
