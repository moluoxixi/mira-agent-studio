CREATE TABLE m_staff_cost_baseline (
 tenant_id TEXT NOT NULL,space_id TEXT NOT NULL,staff_id TEXT NOT NULL,baseline_ver INTEGER NOT NULL CHECK(baseline_ver>0),
 sample_from INTEGER NOT NULL CHECK(sample_from>=0),sample_to INTEGER NOT NULL,
 sample_count INTEGER NOT NULL CHECK(sample_count>0),duration_ms INTEGER NOT NULL CHECK(duration_ms>=0),
 reviewer TEXT NOT NULL,reviewed_ms INTEGER NOT NULL,proof_ref TEXT NOT NULL,created_ms INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,space_id,staff_id,baseline_ver),
 CHECK(sample_from<sample_to AND sample_to<=reviewed_ms AND reviewed_ms<=created_ms),
 FOREIGN KEY(tenant_id,space_id,staff_id) REFERENCES m_staff(tenant_id,space_id,staff_id),
 FOREIGN KEY(tenant_id,reviewer) REFERENCES m_member(tenant_id,member_id),
 FOREIGN KEY(tenant_id,proof_ref) REFERENCES m_tenant_content(tenant_id,content_id)
);
-- statement
CREATE TRIGGER staff_baseline_history BEFORE UPDATE ON m_staff_cost_baseline
 BEGIN SELECT RAISE(ABORT,'immutable staff baseline'); END;
-- statement
CREATE TRIGGER staff_baseline_archive BEFORE DELETE ON m_staff_cost_baseline
 BEGIN SELECT RAISE(ABORT,'immutable staff baseline'); END;
-- statement
CREATE TABLE m_staff_case_measure (
 tenant_id TEXT NOT NULL,space_id TEXT NOT NULL,staff_id TEXT NOT NULL,case_id TEXT NOT NULL,
 baseline_ver INTEGER,review_ms INTEGER CHECK(review_ms>=0),
 PRIMARY KEY(tenant_id,case_id),
 FOREIGN KEY(tenant_id,staff_id,case_id) REFERENCES m_staff_case(tenant_id,staff_id,case_id),
 FOREIGN KEY(tenant_id,space_id,staff_id,baseline_ver) REFERENCES m_staff_cost_baseline(tenant_id,space_id,staff_id,baseline_ver)
);
-- statement
CREATE TRIGGER staff_measure_open AFTER INSERT ON m_staff_case
 WHEN NEW.trial=0 AND NEW.private_owner IS NULL
 BEGIN
 INSERT INTO m_staff_case_measure(tenant_id,space_id,staff_id,case_id,baseline_ver)
 VALUES(NEW.tenant_id,NEW.space_id,NEW.staff_id,NEW.case_id,
   (SELECT MAX(baseline_ver) FROM m_staff_cost_baseline
    WHERE tenant_id=NEW.tenant_id AND space_id=NEW.space_id AND staff_id=NEW.staff_id));
 END;
-- statement
CREATE TRIGGER staff_measure_original BEFORE UPDATE ON m_staff_case_measure
 WHEN NEW.tenant_id<>OLD.tenant_id OR NEW.space_id<>OLD.space_id OR NEW.staff_id<>OLD.staff_id
 OR NEW.case_id<>OLD.case_id OR NEW.baseline_ver IS NOT OLD.baseline_ver OR OLD.review_ms IS NOT NULL
 BEGIN SELECT RAISE(ABORT,'immutable staff measurement'); END;
