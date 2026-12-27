// Generated from platform/v1/migrations/db03/*/queries.json by db03-manifest.mjs. Do not edit.
package io.mira.platform;

final class Projections {
    private Projections() {}
    interface CatalogCandidate {
        String capability_id();
        long revision();
        String kind();
        String resource_id();
        long version();
        String reference_id();
        long reference_version();
        String delivery_mode();
        String digest();
    }
    interface Suite {
        String tenant_id();
        String space_id();
        String suite_id();
        long revision();
        String scope_hash();
        long timeout_seconds();
        long reserve_seconds();
        long idle_seconds();
        String provider();
        String engine();
        String evidence();
        String proof_hash();
        long expires_ms();
        long check_no();
        String action();
        Long released_check();
        long sequence();
        Long allowed_sequence();
    }
    interface CostOrigin {
        String origin();
        long uncertain();
    }
    interface AgentContent {
        String content_id();
    }
    interface DraftRevision {
        String space_id();
        String draft_id();
        long draft_rev();
        String digest();
        String agent_id();
    }
    interface Grant {
        String accepted_fields();
        String agent_id();
        String allowed_fields();
        String author();
        String basis_id();
        String digest();
        long expires_ms();
        String grant_state();
        String policy_state();
        String payer();
        String purpose();
        String receiver();
        Long receiver_epoch();
        long revision();
        String review_state();
        String sponsor_member();
        String sponsor_space();
        Long sponsor_revoked();
        String state();
        String target_id();
        String target_kind();
        String title();
        long valid_from();
        long version();
    }
    interface StoredAsset {
        long grant_rev();
        long membership_epoch();
        String source_digest();
        String source_id();
    }
    interface Submission {
        String actor();
        String space_id();
    }
    interface Attachment {
        String file_id();
        String digest();
    }
    interface ChildResult {
        String result_id();
    }
    interface Delegation {
        String basis_id();
        long created_ms();
        String delegation_id();
        String message_id();
        long revision();
        String state();
    }
    interface StaffRound {
        String job_id();
        String memory_selection();
    }
    interface Reservation {
        String origin_key();
        String purpose();
        String state();
        long price_rev();
        long reserved_ms();
        Long revision();
        Long amount_e8();
    }
    interface Execution {
        long check_no();
        String consumer_space();
        String environment_id();
        long identity_epoch();
        String job_id();
        long membership_epoch();
        String owner_id();
        long probe();
        long revision();
        String space_id();
        String suite_id();
        long synthetic();
        String tenant_id();
    }
    interface Resource {
        String owner_id();
        long owner_epoch();
        long rev();
        String resource_key();
        String space_id();
        String tenant_id();
        String provider_receipt();
    }
    interface Cleanup {
        String allocation_id();
        long expires_ms();
        long owner_epoch();
        String provider_receipt();
        String resource_key();
        String scope_hash();
        long version();
        Long cleanup_since();
    }
    interface RecoveryTarget {
        String object_id();
        String content_id();
        String purpose();
        String digest();
        long created_ms();
        long bound();
        long shared();
    }
}
