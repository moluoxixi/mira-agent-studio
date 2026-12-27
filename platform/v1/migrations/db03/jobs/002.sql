ALTER TABLE m_session_binding ADD COLUMN choice_kind TEXT CHECK(choice_kind IN ('default','pilot','only'));
-- statement
ALTER TABLE m_session_binding ADD COLUMN choice_revision INTEGER CHECK(choice_revision>=0);
-- statement
ALTER TABLE m_session_binding ADD COLUMN pilot_expires_ms INTEGER CHECK(pilot_expires_ms>0);
