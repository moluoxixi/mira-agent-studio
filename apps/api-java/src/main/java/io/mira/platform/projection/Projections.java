// Generated from spec/control/domains/*/queries.json by db03-manifest.mjs. Do not edit.
package io.mira.platform.projection;

public final class Projections {
    private Projections() {}
    public interface CatalogCandidate {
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
    public interface Suite {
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
    public interface CostOrigin {
        String origin();
        long uncertain();
    }
    public interface AgentContent {
        String content_id();
    }
    public interface DraftRevision {
        String space_id();
        String draft_id();
        long draft_rev();
        String digest();
        String agent_id();
    }
    public interface Grant {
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
    public interface StoredAsset {
        long grant_rev();
        long membership_epoch();
        String source_digest();
        String source_id();
    }
    public interface Submission {
        String actor();
        String space_id();
    }
    public interface Attachment {
        String file_id();
        String digest();
    }
    public interface ChildResult {
        String result_id();
    }
    public interface ChildLease {
        String child_run();
        String child_space();
        String resource_key();
        long owner_epoch();
        long rev();
        String instance_id();
        String lease_id();
    }
    public interface Delegation {
        String basis_id();
        long created_ms();
        String delegation_id();
        String message_id();
        long revision();
        String state();
    }
    public interface StaffRound {
        String job_id();
        String memory_selection();
    }
    public interface Reservation {
        String origin_key();
        String purpose();
        String state();
        long price_rev();
        long reserved_ms();
        Long revision();
        Long amount_e8();
    }
    public interface Execution {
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
    public interface Resource {
        String owner_id();
        long owner_epoch();
        long rev();
        String resource_key();
        String space_id();
        String tenant_id();
        String provider_receipt();
    }
    public interface Cleanup {
        String allocation_id();
        long expires_ms();
        long owner_epoch();
        String provider_receipt();
        String resource_key();
        String scope_hash();
        long version();
        Long cleanup_since();
    }
    public interface RecoveryTarget {
        String object_id();
        String content_id();
        String purpose();
        String digest();
        long created_ms();
        long bound();
        long shared();
    }
    public record AccessCurrentView(long identity_epoch, long node, String issuer_key, String subject_key) {}
    public record AccessCutView(long position, String chain_hash) {}
    public record AccessJournalReadView(String previous_hash, byte[] journal, String journal_hash) {}
    public record AccessReceiptView(String digest, byte[] receipt, String receipt_hash) {}
    public record AccessSpaceView(long membership_epoch, String role) {}
    public record AccessUnpublishedView(String installation_id, long position, String event_hash, String chain_hash, String previous_hash, String kind, byte[] proof, String proof_hash, byte[] journal, String journal_hash) {}
    public record AgentDraftRevisionView(long revision) {}
    public record AgentReleaseView(String tenant_id, String agent_id, long version, String review_id, String title, String content_id, String digest, String publisher, long member_epoch, long identity_epoch, String model_id, long model_ver, String environment_id, long environment_rev, long published_ms, Long withdrawn_ms, String state, String space_id) implements Projections.AgentContent {}
    public record BudgetCallView(String tenant_id, String origin_key, String purpose, String producer, String payer, String space_id, long price_rev, long rule_rev, long max_e8, String state, long reserved_ms, Long sent_ms, String request_digest, Long send_deadline, String purpose_group, String scoped_agent, String scoped_root, String scoped_model, String scoped_job, String scoped_staff, Long amount_e8, Long revision, String source) {}
    public record CapabilityGetView(String tenant_id, String capability_id, String source_installation, String source_epoch, String source_space, String kind, String resource_id, long version, String scope_id, String target_space, String reference_id, long reference_version, String delivery_mode, String title, String digest, String state, long revision, long changed_ms) {}
    public record CatalogGetView(String tenant_id, String item_id, String review_id, String space_id, String kind, String asset_id, long revision, String asset_digest, String title, String target_id, String delivery_mode, String grant_id, long grant_rev, String portable_id, long expires_ms, String state, long item_rev, String author, String digest, String review_state, String grant_state, String policy_state, String policy_id, long policy_rev, long valid_from, long grant_end) {}
    public record CatalogOpsApprovedView(String title, long revision) {}
    public record CatalogOpsChangesView(String tenant_id, String space_id, long sequence, String kind, String capability_id, String term, long revision, long changed_ms) {}
    public record CatalogOpsFeedbackView(String requirement_id, String kind, long revision, String target_hash, String reason) {}
    public record CatalogTransferView(String tenant_id, String transfer_id, String item_id, String space_id, String receiver, String local_id, String delivery_mode, long received_ms, String state) {}
    public record ChatGetView(String tenant_id, String session_id, String basis_id, long grant_rev, String agent_id, long version, long identity_epoch, long membership_epoch, String purpose, String payer, String fields, String environment_id, long environment_rev, String choice_kind, Long choice_revision, Long pilot_expires_ms, String actor, String space_id, String channel, long round, String latest_job) implements Projections.Submission {}
    public record CollabItemsView(String tenant_id, String delegation_id, String job_id, String step_id, long ordinal, String parent_run, String root_run, String kind, String actor, String target, long version, String basis_id, String request_hash, String message_id, String child_run, String child_space, String state, long created_ms, long deadline_ms, String result_id, Long ended_ms, long amount_e8) implements Projections.ChildResult {}
    public record CollabTraceOwnersView(String job_id, String root_run) {}
    public record ConnVersionView(String tenant_id, String connection_id, long conn_rev, String kind, String target_ref, String fingerprint, long created_ms, String state) {}
    public record CreationAdoptionsView(Long accepted_revision, Long accepted_draft) {}
    public record CreationConfirmedView(String result_ref, String content_id) {}
    public record EnterpriseBilledCallView(String job_id, String call_id, long consumed_ms, String operation_id) {}
    public record EnterpriseOriginalEnvelopeView(String tenant_id, String outbox_id, String call_id, long call_revision, String request_hash, String session_ref, String interaction_id, String envelope_ref, String request_id, String command, String delivery, long created_ms, Long claimed_ms, long probe, long expires_ms, long price_e8, Long consumed_ms, String dispatch_epoch, String operation_id, Long intent_revision, Long settled_ms) {}
    public record EnterpriseOriginalView(String tenant_id, String call_id, String installation_ref, String space_id, String member_id, long identity_epoch, long membership_epoch, String job_id, String site_request_id, String step_id, long ordinal, String tool, String action, String input_digest, String input_ref, String state, long revision, String intent_ref, long intent_expires_ms, long intent_revision, String interaction_id, long interaction_round, long interaction_revision, String operation_id, long operation_revision, String operation_status, String receipt_ref, long updated_ms) {}
    public record EnterpriseTodoView(String job_id, String tool, String state) {}
    public record GrantFundingView(String tenant_id, String origin_key, String basis_id, long basis_revision, String producer_space) {}
    public record GrantGetView(String tenant_id, String basis_id, String agent_id, long version, String review_id, String grant_id, long grant_rev, String target_kind, String target_id, String purpose, String payer, String allowed_fields, String accepted_fields, String receiver, Long receiver_epoch, long revision, String state, String sponsor_space, String author, String digest, String review_state, long valid_from, long expires_ms, String grant_state, String policy_state, String policy_id, long policy_rev, String source, String release_state, String title, Long automatic, Long stopped_ms, Long finish_until, String reviewer, String publisher, String sponsor_member, Long sponsor_epoch, Long sponsor_identity, Long sponsor_revoked) implements Projections.Grant {}
    public record GrantMemberView(long membership_epoch, String role, long identity_epoch) {}
    public record IndexAgentsView(long position, String space_id, String agent_id, long version, String title, String digest) {}
    public record IndexDeploymentsView(long position, String basis_id, String agent_id, long version, String target_kind, String target_id, String source, Long automatic, Long sponsor_revoked, String release_state, String title, String digest, long matched) {}
    public record IndexKnowledgeView(long position, String space_id, long expires_ms, String binding_id, long revision, String source_id, String source_digest) {}
    public record IndexOffersView(long position, String item_id, long expires_ms, String space_id, String kind, String asset_id, long revision, String title, String asset_digest, String target_id, String delivery_mode, long matched) {}
    public record IndexSkillsView(long position, String space_id, String asset_id, long revision, String title, String digest) {}
    public record IntakeLinesView(String tenant_id, String space_id, String intake_id, long position, String file_id, String digest, long size_bytes, long batch_revision, long verified_ms) implements Projections.Attachment {}
    public record JobBasisImpactView(long sessions, long unfinished_jobs) {}
    public record JobGetView(String tenant_id, String job_id, String session_id, String actor, String space_id, String agent_id, long version, String basis_id, String attempt_id, String state, long revision, long created_ms, long updated_ms, long round, String channel, String authority_id, String tool, long last_seq, long first_seq, long due_ms) implements Projections.Submission {}
    public record JobReadyCallsView(String job_id, String call_id, String tool) {}
    public record JobStepInfoView(String tenant_id, String job_id, String step_id, String kind, String call_id, String operation_id, String state, long revision) {}
    public record KbChatSourcesView(String citation_id) {}
    public record KbCiteView(String tenant_id, String use_id, String actor, String space_id, long membership_epoch, String action, String source_id, String source_digest, long revision, long grant_rev, String state, String result_id, long created_ms, String content_id, String digest) implements Projections.StoredAsset {}
    public record KbTraceJobsView(String actor, String space_id, String job_id) {}
    public record MatchingDraftView(String creation_id, long creation_revision, long requirement_revision, String plan_id, long draft_revision, long identity_epoch, long membership_epoch, String content_id) {}
    public record MatchingLatestView(long requirement_revision, String plan_id, long creation_revision, long draft_revision, String content_id) {}
    public record ModelCandidateImpactView(String content_id) {}
    public record ModelDeliveryView(String tenant_id, String origin, String actor, String space_id, String purpose, String model_id, long model_ver, long grant_rev, String input_digest, String state, String response_id, Long tokens, long created_ms, Long finished_ms) {}
    public record ModelJobImpactView(long jobs, long waiting) {}
    public record ModelListView(String id, long version, String connectionId, long connectionRevision, String model, long maxOutput, long contextLimit, String state, String runId) {}
    public record ModelPlanImpactView(long plans) {}
    public record ModelReleaseImpactView(long releases, long deployments, long pilots) {}
    public record ModelSettingsView(String default_model_id, Long default_model_ver, long model_settings_rev) {}
    public record RuntimeBindingsView(String environmentId, String suiteId, String tenant_id, String space_id, String suite_id, long revision, String scope_hash, long timeout_seconds, long reserve_seconds, long idle_seconds, String provider, String engine, String evidence, String proof_hash, long expires_ms, long check_no, String action, Long released_check, long sequence, Long allowed_sequence) implements Projections.Suite {}
    public record RuntimePriorIsolationView(String tenant_id, String space_id, String run_id, String owner_id, String origin_hash, String purpose, String environment_id, String file_key, String consumer_space, long expires_ms, String outcome, Long cleaned_ms) {}
    public record SoulLatestView(String tenant_id, String space_id, String asset_id, long revision, String author, String title, String content_id, String digest, String state, long created_ms, Long published_ms) {}
}
