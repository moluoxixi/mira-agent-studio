// Generated from spec/control/domains/*/queries.json by db03-manifest.mjs. Do not edit.
import type { Projection } from './statements.ts'

export type Views = {
  InstallationView: Projection<{ installation_id: 'text', backend: 'text', format_no: 'int', dialect: 'text', verifier_ref: 'text', state: 'text', writer_epoch: 'int', recovery_point: 'int', capabilities: 'text', baseline: 'text', installed_ms: 'int' }>
  CoreGetView: Projection<{ payload: 'blob', digest: 'text' }>
  AccessCurrentView: Projection<{ identity_epoch: 'int', node: 'int', issuer_key: 'text', subject_key: 'text' }>
  AccessSpaceView: Projection<{ membership_epoch: 'int', role: 'text' }>
  AccessReceiptView: Projection<{ digest: 'text', receipt: 'blob', receipt_hash: 'text' }>
  AccessSessionView: Projection<{ tenant_id: 'text', member_id: 'text', session_id: 'text', identity_epoch: 'int' }>
  AccessLiveView: Projection<{ granted: 'text', rights_until: 'int' }>
  AccessCutView: Projection<{ position: 'int', chain_hash: 'text' }>
  AccessUnpublishedView: Projection<{ installation_id: 'text', position: 'int', event_hash: 'text', chain_hash: 'text', previous_hash: 'text?', kind: 'text', proof: 'blob?', proof_hash: 'text?', journal: 'blob?', journal_hash: 'text?' }>
  SpaceSettingsView: Projection<{ tenant_id: 'text', space_mode: 'text', mode_epoch: 'int', settings_rev: 'int', model_settings_rev: 'int', default_model_id: 'text?', default_model_ver: 'int?', checkpoint_seq: 'int', valid_until: 'int', gap: 'text?', pending_epoch: 'int?', manifest_ref: 'text?', identity_gap: 'int', identity_frozen: 'int', last_candidate: 'int' }>
  SpaceListView: Projection<{ spaceId: 'text', name: 'text', state: 'text', revision: 'int', owner: 'text?', gap: 'text?', isMember: 'int' }>
  SpaceGetView: Projection<{ tenant_id: 'text', space_id: 'text', name: 'text', state: 'text', revision: 'int', external_id: 'text?', source_rev: 'int', source_gap: 'text?', owner: 'text?' }>
  SpaceActiveMemberView: Projection<{ role: 'text', membership_epoch: 'int' }>
  SpaceMembersView: Projection<{ actor: 'text', role: 'text', epoch: 'int' }>
  IdentityBindingView: Projection<{ tenant_id: 'text', binding_id: 'text', issuer_key: 'text', epoch: 'int', active: 'int', gap: 'int' }>
  IdentityAttemptView: Projection<{ tenant_id: 'text', binding_id: 'text', content_id: 'text', nonce_hash: 'text' }>
  IdentitySubjectView: Projection<{ member_id: 'text', identity_epoch: 'int', active: 'int' }>
  IdentitySessionView: Projection<{ tenant_id: 'text', session_id: 'text', sid_ref: 'text?', binding_id: 'text', rights_rev: 'int', subject_key: 'text', member_id: 'text', identity_epoch: 'int' }>
  IdentityPrincipalView: Projection<{ tenant_id: 'text', session_id: 'text', sid_ref: 'text?', sid_hash: 'text?', binding_id: 'text', rights_rev: 'int', granted: 'text', rights_until: 'int', expires_ms: 'int', subject_key: 'text', member_id: 'text' }>
  IdentityPreviousView: Projection<{ digest: 'text' }>
  IdentitySequenceView: Projection<{ seq: 'int' }>
  IdentityRevisionView: Projection<{ rev: 'int' }>
  AccessJournalReadView: Projection<{ previous_hash: 'text?', journal: 'blob?', journal_hash: 'text?' }>
  AccessCandidatesView: Projection<{ actor: 'text' }>
  AccessAuditListView: Projection<{ actor: 'text', action: 'text', request_id: 'text', digest: 'text', occurred_ms: 'int' }>
  BudgetBalanceView: Projection<{ limit_e8: 'int', currency: 'text', held_e8: 'int', spent_e8: 'int', revision: 'int', rule_rev: 'int' }>
  BudgetCallView: Projection<{ tenant_id: 'text', origin_key: 'text', purpose: 'text', producer: 'text', payer: 'text', space_id: 'text?', price_rev: 'int', rule_rev: 'int', max_e8: 'int', state: 'text', reserved_ms: 'int', sent_ms: 'int?', request_digest: 'text?', send_deadline: 'int?', purpose_group: 'text?', scoped_agent: 'text?', scoped_root: 'text?', scoped_model: 'text?', scoped_job: 'text?', scoped_staff: 'text?', amount_e8: 'int?', revision: 'int?', source: 'text?' }>
  BudgetPreviousView: Projection<{ revision: 'int', amount_e8: 'int' }>
  BudgetRateGetView: Projection<{ tenant_id: 'text', purpose: 'text', revision: 'int', unit: 'text', currency: 'text', rate_e8: 'int', valid_from: 'int', valid_until: 'int', source_ref: 'text?' }>
  BudgetRulesView: Projection<{ revision: 'int', limit_e8: 'int', dimension: 'text', subject: 'text?', period: 'text' }>
  BudgetScopeUsageView: Projection<{ amount: 'int' }>
  BudgetAlertsView: Projection<{ alertId: 'text', rule: 'int', kind: 'text', createdAt: 'int' }>
  BudgetThresholdGetView: Projection<{ threshold: 'int' }>
  BudgetBaselinesView: Projection<{ baselineId: 'text', purpose: 'text', amountE8: 'int', startMs: 'int', endMs: 'int', samples: 'int', recordedMs: 'int' }>
  BudgetRequestView: Projection<{ tenant_id: 'text', exception_id: 'text', rule_rev: 'int', applicant: 'text', reviewer: 'text?', purpose: 'text', amount_e8: 'int', state: 'text', revision: 'int', expires_ms: 'int', requested_ms: 'int' }>
  BudgetRequestsView: Projection<{ exceptionId: 'text', applicant: 'text', purpose: 'text', amountE8: 'int', expiresMs: 'int', state: 'text', revision: 'int', requestedMs: 'int', ruleRevision: 'int', currentRule: 'int' }>
  BudgetLedgerView: Projection<{ origin_key: 'text', purpose: 'text', max_e8: 'int', state: 'text', price_rev: 'int', reserved_ms: 'int', amount_e8: 'int?', revision: 'int?', source: 'text?' }>
  BudgetNextRuleView: Projection<{ last: 'int?' }>
  BudgetMineTotalsView: Projection<{ calls: 'int', covered: 'int', heldE8: 'int', spentE8: 'int' }>
  BudgetMineView: Projection<{ origin_key: 'text', purpose: 'text', state: 'text', reserved_ms: 'int', covered: 'int', price_rev: 'int', rule_rev: 'int', max_e8: 'int?', amount_e8: 'int?', revision: 'int?' }>
  A2aInboundView: Projection<{ tenant_id: 'text', channel_hash: 'text', message_id: 'text', digest: 'text', actor: 'text', agent_id: 'text', version: 'int', basis_id: 'text', job_id: 'text', accepted_ms: 'int' }>
  A2aCardView: Projection<{ tenant_id: 'text', card_id: 'text', space_id: 'text', connection_id: 'text', conn_rev: 'int', grant_rev: 'int', name: 'text', app_version: 'text', digest: 'text', content_id: 'text', approved_by: 'text', created_ms: 'int' }>
  A2aOriginalView: Projection<{ tenant_id: 'text', delegation_id: 'text', job_id: 'text?', step_id: 'text', ordinal: 'int', parent_run: 'text?', root_run: 'text?', kind: 'text', actor: 'text', target: 'text', version: 'int', basis_id: 'text', request_hash: 'text', message_id: 'text', child_run: 'text?', child_space: 'text?', state: 'text', created_ms: 'int', deadline_ms: 'int' }>
  A2aUnresolvedView: Projection<{ step_id: 'text', message_id: 'text', request_hash: 'text' }>
  A2aGetView: Projection<{ tenant_id: 'text', delegation_id: 'text', job_id: 'text?', step_id: 'text', ordinal: 'int', parent_run: 'text?', root_run: 'text?', kind: 'text', actor: 'text', target: 'text', version: 'int', basis_id: 'text', request_hash: 'text', message_id: 'text', child_run: 'text?', child_space: 'text?', state: 'text', created_ms: 'int', deadline_ms: 'int', remote_task: 'text?', context_id: 'text?', result_id: 'text?', revision: 'int' }>
  A2aListView: Projection<{ tenant_id: 'text', delegation_id: 'text', basis_id: 'text', message_id: 'text', state: 'text', created_ms: 'int', priority: 'int', revision: 'int' }>
  CapabilityGetView: Projection<{ tenant_id: 'text', capability_id: 'text', source_installation: 'text', source_epoch: 'text', source_space: 'text', kind: 'text', resource_id: 'text', version: 'int', scope_id: 'text', target_space: 'text', reference_id: 'text', reference_version: 'int', delivery_mode: 'text', title: 'text', digest: 'text', state: 'text', revision: 'int', changed_ms: 'int' }>
  CapabilityHeadView: Projection<{ source_epoch: 'text', sequence: 'int' }>
  CapabilityReceiptView: Projection<{ source_epoch: 'text', sequence: 'int', event_id: 'text', digest: 'text' }>
  IndexLoadView: Projection<{ position: 'int', finished: 'int' }>
  IndexStreamsView: Projection<{ tenant_id: 'text', source_installation: 'text', source_epoch: 'text', source_space: 'text', sequence: 'int', head: 'int', state: 'text' }>
  IndexEventsView: Projection<{ sequence: 'int', capability_id: 'text', event_id: 'text', revision: 'int', state: 'text', kind: 'text', digest: 'text' }>
  IndexScopeView: Projection<{ revision: 'int', active: 'text', building: 'text', last_id: 'text', checked_ms: 'int', repairing: 'int' }>
  IndexSnapshotView: Projection<{ capability_id: 'text' }>
  IndexDocumentView: Projection<{ revision: 'int', description_digest: 'text', work_key: 'text?' }>
  IndexInstalledView: Projection<{ generation: 'text', target_space: 'text', revision: 'int', work_key: 'text?' }>
  IndexOldView: Projection<{ capability_id: 'text', generation: 'text', target_space: 'text', revision: 'int', work_key: 'text?' }>
  IndexWorkView: Projection<{ processed_ms: 'int' }>
  IndexUsageView: Projection<{ n: 'int' }>
  IndexVectorView: Projection<{ work_key: 'text', dimensions: 'int', payload: 'blob', digest: 'text' }>
  IndexHitsView: Projection<{ capability_id: 'text', work_key: 'text?', revision: 'int', kind: 'text', resource_id: 'text', version: 'int', reference_id: 'text', reference_version: 'int', delivery_mode: 'text', digest: 'text' }>
  IndexBlockedView: Projection<{ capability_id: 'text', revision: 'int', kind: 'text', resource_id: 'text', version: 'int', reference_id: 'text', reference_version: 'int', delivery_mode: 'text', digest: 'text' }>
  IndexTokensView: Projection<{ token_hash: 'text' }>
  IndexHealthView: Projection<{ watermark: 'int', head: 'int' }>
  CatalogOpsPendingView: Projection<{ capability_id: 'text', source_revision: 'int', source_digest: 'text', revision: 'int', title: 'text', reason: 'text', kind: 'text', version: 'int', resource_id: 'text', delivery_mode: 'text', reference_id: 'text', reference_version: 'int' }>
  CatalogOpsFeedbackView: Projection<{ requirement_id: 'text', kind: 'text', revision: 'int', target_hash: 'text', reason: 'text' }>
  CatalogOpsChangesView: Projection<{ tenant_id: 'text', space_id: 'text', sequence: 'int', kind: 'text', capability_id: 'text?', term: 'text?', revision: 'int', changed_ms: 'int' }>
  CatalogOpsWatermarkView: Projection<{ sequence: 'int' }>
  CatalogOpsTermView: Projection<{ definition: 'text', state: 'text', revision: 'int' }>
  CatalogOpsTermsView: Projection<{ space_id: 'text', term: 'text', definition: 'text', state: 'text', revision: 'int', ambiguous: 'int' }>
  CatalogOpsDescriptionView: Projection<{ source_digest: 'text', source_revision: 'int', revision: 'int', state: 'text', title: 'text', proposer: 'text', reason: 'text', decision_reason: 'text?' }>
  CatalogOpsApprovedView: Projection<{ title: 'text', revision: 'int' }>
  CollabLinksView: Projection<{ tenant_id: 'text', agent_id: 'text', version: 'int', position: 'int', other_agent: 'text', other_version: 'int', basis_id: 'text', grant_rev: 'int', mandatory: 'int', fields: 'text', result_type: 'text' }>
  CollabRootView: Projection<{ tenant_id: 'text', space_id: 'text', job_id: 'text', workspace_id: 'text', identity_epoch: 'int', membership_epoch: 'int', environment_id: 'text?', consumer_space: 'text?', created_ms: 'int', not_before_ms: 'int', job_state: 'text', owner_id: 'text', session_id: 'text', suite_id: 'text', revision: 'int', synthetic: 'int', scope_hash: 'text', writer_epoch: 'int', check_no: 'int', active_check: 'int', probe: 'int', exclude_node: 'text?', provider: 'text', engine: 'text', timeout_seconds: 'int', reserve_seconds: 'int', idle_seconds: 'int', proof_expires: 'int', version: 'int', copy_id: 'text?', thread_id: 'text?', native_offset: 'int?', digest: 'text?', size_bytes: 'int?', run_id: 'text', node_id: 'text', state: 'text', deadline_ms: 'int', instance_id: 'text', resource_key: 'text', acquired_epoch: 'int', ended_ms: 'int?', job_epoch: 'int', job_lease: 'text', job_until: 'int', job_end: 'int?', instance_epoch: 'int', instance_lease: 'text', instance_until: 'int', instance_end: 'int?', allocation_id: 'text', provider_receipt: 'text?', owner_kind: 'text', owner_epoch: 'int', holder_id: 'text', expires_ms: 'int', hold_until_ms: 'int', rev: 'int', mount_id: 'text', candidate_id: 'text', base_version: 'int', issued_writer: 'int', writer_end: 'int?', finish_kind: 'text?' }>
  CollabPreviousView: Projection<{ tenant_id: 'text', delegation_id: 'text', job_id: 'text?', step_id: 'text', ordinal: 'int', parent_run: 'text?', root_run: 'text?', kind: 'text', actor: 'text', target: 'text', version: 'int', basis_id: 'text', request_hash: 'text', message_id: 'text', child_run: 'text?', child_space: 'text?', state: 'text', created_ms: 'int', deadline_ms: 'int', result_id: 'text?' }>
  CollabItemsView: Projection<{ tenant_id: 'text', delegation_id: 'text', job_id: 'text?', step_id: 'text', ordinal: 'int', parent_run: 'text?', root_run: 'text?', kind: 'text', actor: 'text', target: 'text', version: 'int', basis_id: 'text', request_hash: 'text', message_id: 'text', child_run: 'text?', child_space: 'text?', state: 'text', created_ms: 'int', deadline_ms: 'int', result_id: 'text?', ended_ms: 'int?', amount_e8: 'int' }>
  CollabChildView: Projection<{ tenant_id: 'text', delegation_id: 'text', job_id: 'text?', step_id: 'text', ordinal: 'int', parent_run: 'text?', root_run: 'text?', kind: 'text', actor: 'text', target: 'text', version: 'int', basis_id: 'text', request_hash: 'text', message_id: 'text', child_run: 'text?', child_space: 'text?', state: 'text', created_ms: 'int', deadline_ms: 'int', consumer_space: 'text?', instance_id: 'text', resource_key: 'text', lease_id: 'text', rev: 'int', owner_epoch: 'int', outcome: 'text?', cleaned_ms: 'int?' }>
  CollabStaleView: Projection<{ delegation_id: 'text' }>
  CollabWaitView: Projection<{ step_id: 'text', expires_ms: 'int', delegation_id: 'text' }>
  CollabParentView: Projection<{ amount_e8: 'int', instances: 'int', released: 'int' }>
  CollabCostOriginsView: Projection<{ origin: 'text?', uncertain: 'int' }>
  CollabTraceOwnersView: Projection<{ job_id: 'text', root_run: 'text' }>
  SoulLatestView: Projection<{ tenant_id: 'text', space_id: 'text', asset_id: 'text', revision: 'int', author: 'text', title: 'text', content_id: 'text', digest: 'text', state: 'text', created_ms: 'int', published_ms: 'int?' }>
  SoulListView: Projection<{ id: 'text', title: 'text', revision: 'int', state: 'text', author: 'text', digest: 'text', imported: 'int' }>
  CatalogActiveView: Projection<{ present: 'int' }>
  CatalogListView: Projection<{ itemId: 'text', source: 'text', target: 'text', kind: 'text', title: 'text', version: 'int', mode: 'text', state: 'text', expiresMs: 'int', revision: 'int', localId: 'text?', received: 'text?', author: 'text', digest: 'text', submitted_ms: 'int' }>
  CatalogTotalsView: Projection<{ inbound: 'int', sent: 'int', pending: 'int' }>
  CatalogGetView: Projection<{ tenant_id: 'text', item_id: 'text', review_id: 'text', space_id: 'text', kind: 'text', asset_id: 'text', revision: 'int', asset_digest: 'text', title: 'text', target_id: 'text', delivery_mode: 'text', grant_id: 'text', grant_rev: 'int', portable_id: 'text', expires_ms: 'int', state: 'text', item_rev: 'int', author: 'text', digest: 'text', review_state: 'text', grant_state: 'text', policy_state: 'text', policy_id: 'text', policy_rev: 'int', valid_from: 'int', grant_end: 'int' }>
  CatalogTransferView: Projection<{ tenant_id: 'text', transfer_id: 'text', item_id: 'text', space_id: 'text', receiver: 'text', local_id: 'text', delivery_mode: 'text', received_ms: 'int', state: 'text' }>
  IndexSkillsView: Projection<{ position: 'int', space_id: 'text', asset_id: 'text', revision: 'int', title: 'text', digest: 'text' }>
  IndexOffersView: Projection<{ position: 'int', item_id: 'text', expires_ms: 'int', space_id: 'text', kind: 'text', asset_id: 'text', revision: 'int', title: 'text', asset_digest: 'text', target_id: 'text', delivery_mode: 'text', matched: 'int' }>
  CreationGetView: Projection<{ revision: 'int', kind: 'text', phase: 'text', content_id: 'text', batch: 'int?', origin_key: 'text?', billing: 'text?', max_e8: 'int?', send_deadline: 'int?', delivery: 'text?', response_id: 'text?', amount_e8: 'int?' }>
  CreationModelView: Projection<{ context_limit: 'int', target_ref: 'text' }>
  CreationPendingView: Projection<{ origin_key: 'text', state: 'text', send_deadline: 'int?' }>
  CreationDependencyView: Projection<{ tenant_id: 'text', space_id: 'text', dependency_id: 'text', author: 'text', author_epoch: 'int', author_membership: 'int', creation_id: 'text', creation_revision: 'int', draft_revision: 'int', plan_id: 'text', requirement_id: 'text', requirement_revision: 'int', kind: 'text', assignee: 'text', assignee_epoch: 'int', assignee_membership: 'int', scope_ref: 'text', scope_digest: 'text', revision: 'int', phase: 'text', result_ref: 'text?', reason: 'text?', accepted_revision: 'int?', accepted_draft: 'int?', changed_ms: 'int' }>
  CreationAssigneePageView: Projection<{ dependency_id: 'text', revision: 'int', phase: 'text', kind: 'text', author: 'text' }>
  CreationOpenGapsView: Projection<{ requirement_id: 'text', kind: 'text' }>
  CreationOpenDependencyView: Projection<{ dependency_id: 'text' }>
  CreationAdoptionsView: Projection<{ accepted_revision: 'int?', accepted_draft: 'int?' }>
  CreationConfirmedView: Projection<{ result_ref: 'text?', content_id: 'text' }>
  MatchingLatestView: Projection<{ requirement_revision: 'int', plan_id: 'text', creation_revision: 'int', draft_revision: 'int', content_id: 'text' }>
  MatchingDraftView: Projection<{ creation_id: 'text', creation_revision: 'int', requirement_revision: 'int', plan_id: 'text', draft_revision: 'int', identity_epoch: 'int', membership_epoch: 'int', content_id: 'text' }>
  EnterpriseOriginalView: Projection<{ tenant_id: 'text', call_id: 'text', installation_ref: 'text', space_id: 'text', member_id: 'text', identity_epoch: 'int', membership_epoch: 'int', job_id: 'text?', site_request_id: 'text?', step_id: 'text', ordinal: 'int', tool: 'text', action: 'text', input_digest: 'text', input_ref: 'text', state: 'text', revision: 'int', intent_ref: 'text?', intent_expires_ms: 'int', intent_revision: 'int', interaction_id: 'text?', interaction_round: 'int', interaction_revision: 'int', operation_id: 'text?', operation_revision: 'int', operation_status: 'text?', receipt_ref: 'text?', updated_ms: 'int' }>
  EnterpriseOriginalEnvelopeView: Projection<{ tenant_id: 'text', outbox_id: 'text', call_id: 'text', call_revision: 'int', request_hash: 'text', session_ref: 'text', interaction_id: 'text', envelope_ref: 'text', request_id: 'text', command: 'text', delivery: 'text', created_ms: 'int', claimed_ms: 'int?', probe: 'int', expires_ms: 'int', price_e8: 'int', consumed_ms: 'int?', dispatch_epoch: 'text?', operation_id: 'text?', intent_revision: 'int?', settled_ms: 'int?' }>
  EnterpriseCancellableReadsView: Projection<{ job_id: 'text?', call_id: 'text', tool: 'text' }>
  EnterpriseEventView: Projection<{ tenant_id: 'text', installation_ref: 'text', event_id: 'text', digest: 'text', call_id: 'text', operation_id: 'text', operation_revision: 'int', status: 'text', occurred_ms: 'int', received_ms: 'int' }>
  EnterpriseByOperationView: Projection<{ call_id: 'text' }>
  EnterpriseIntentEvidenceView: Projection<{ tenant_id: 'text', call_id: 'text', call_revision: 'int', confirmation_id: 'text', member_id: 'text', input_digest: 'text', decision: 'text', confirmed_ms: 'int', expires_ms: 'int' }>
  RecoveryDocumentsView: Projection<{ object_id: 'text', content_id: 'text', purpose: 'text', digest: 'text', created_ms: 'int', bound: 'int', shared: 'int' }>
  EnterpriseTicketView: Projection<{ receipt_id: 'text', operation_id: 'text', operation_revision: 'int' }>
  EnterpriseCostOriginsView: Projection<{ origin: 'text', uncertain: 'int' }>
  EnterpriseSupplyView: Projection<{ proof_digest: 'text', content_id: 'text' }>
  EnterpriseBilledCallView: Projection<{ job_id: 'text', call_id: 'text', consumed_ms: 'int', operation_id: 'text?' }>
  QualityCaseView: Projection<{ tenant_id: 'text', case_id: 'text', feedback_id: 'text', agent_id: 'text', version: 'int', basis_id: 'text', state: 'text', revision: 'int', actor: 'text', job_id: 'text', attempt_id: 'text', category: 'text' }>
  QualityListView: Projection<{ caseId: 'text', version: 'int', state: 'text', revision: 'int', category: 'text', attemptId: 'text', createdMs: 'int' }>
  VerificationGetView: Projection<{ tenant_id: 'text', batch_id: 'text', job_id: 'text', attempt_id: 'text', actor: 'text', file_id: 'text?', source_digest: 'text', answer_digest: 'text', sheet: 'text', rule_version: 'text', first_row: 'int', last_row: 'int', next_row: 'int', total_rows: 'int', revision: 'int', created_ms: 'int' }>
  VerificationRowsView: Projection<{ dataRow: 'int', sourceRow: 'int', revision: 'int', state: 'text', reason: 'text' }>
  VerificationCountsView: Projection<{ state: 'text', total: 'int' }>
  GovernanceScanView: Projection<{ category: 'text', source: 'text', origin: 'text', occurred: 'int', expected: 'int?', observed: 'int?' }>
  GovernanceListView: Projection<{ incidentId: 'text', revision: 'int', state: 'text', updatedMs: 'int', traceId: 'text', category: 'text', latest: 'text' }>
  GovernanceIncidentView: Projection<{ tenant_id: 'text', incident_id: 'text', impact_id: 'text', owner: 'text', revision: 'int', state: 'text', updated_ms: 'int', source_ref: 'text', trace_id: 'text', category: 'text', occurred_ms: 'int', expected_count: 'int?', observed_count: 'int?' }>
  GovernanceFactsView: Projection<{ revision: 'int', decision: 'text', actor: 'text', occurredMs: 'int' }>
  NoticesListView: Projection<{ noticeId: 'text', incidentId: 'text', revision: 'int', expiresMs: 'int', createdMs: 'int', seen: 'int', latest: 'text' }>
  NoticesCurrentView: Projection<{ incident_id: 'text', incident_rev: 'int' }>
  NoticesRouteGetView: Projection<{ revision: 'int' }>
  NoticesAllowedView: Projection<{ enabled: 'int' }>
  NoticesReceiptView: Projection<{ deliveryId: 'text', state: 'text', deliveredMs: 'int' }>
  RecoveryPolicyView: Projection<{ tenant_id: 'text', category: 'text', days: 'int', automatic: 'int', revision: 'int', updated_ms: 'int', next_check_ms: 'int', operator: 'text' }>
  RecoveryPlansView: Projection<{ category: 'text', days: 'int', automatic: 'int', revision: 'int' }>
  RecoveryPlanView: Projection<{ tenant_id: 'text', work_id: 'text', category: 'text', actor: 'text', policy_rev: 'int', digest: 'text', created_ms: 'int', expires_ms: 'int', completed_ms: 'int?', removed: 'int' }>
  RecoveryHoldsView: Projection<{ holdId: 'text', category: 'text', objectId: 'text', reason: 'text', revision: 'int', createdMs: 'int' }>
  RecoveryHoldCursorView: Projection<{ present: 'int' }>
  RecoveryRetainedView: Projection<{ hold_id: 'text' }>
  RecoveryFilesView: Projection<{ object_id: 'text', content_id: 'text', purpose: 'text', digest: 'text', created_ms: 'int', bound: 'int', shared: 'int' }>
  RecoveryUncertainView: Projection<{ pending: 'int' }>
  VerificationBatchesView: Projection<{ batchId: 'text', revision: 'int', firstRow: 'int', lastRow: 'int', nextRow: 'int', sheet: 'text', fileId: 'text?', totalRows: 'int', createdMs: 'int' }>
  NoticesSettingsView: Projection<{ enabled: 'int', revision: 'int', consent: 'int', consentRevision: 'int' }>
  QualityEvaluationView: Projection<{ tenant_id: 'text', case_id: 'text', feedback_id: 'text', agent_id: 'text', version: 'int', basis_id: 'text', state: 'text', revision: 'int', actor: 'text', job_id: 'text', attempt_id: 'text', content_id: 'text', category: 'text', decision: 'text?', score: 'int?', sample_ref: 'text?' }>
  QualityRunForVersionView: Projection<{ tenant_id: 'text', case_id: 'text', revision: 'int', origin_key: 'text', operator: 'text', sample_ref: 'text', rule: 'text', target_job_id: 'text', target_attempt_id: 'text', agent_id: 'text', version: 'int', release_digest: 'text', environment_id: 'text', environment_rev: 'int', model_id: 'text', model_ver: 'int', grant_rev: 'int', created_ms: 'int', state: 'text', finished_ms: 'int?' }>
  TraceSearchView: Projection<{ job_id: 'text' }>
  TraceSourceView: Projection<{ source_ref: 'text', category: 'text' }>
  TraceBasisView: Projection<{ submission_id: 'text', grant_id: 'text', grant_rev: 'int' }>
  TraceAttemptsView: Projection<{ attempt_id: 'text', attempt_no: 'int', state: 'text', run_id: 'text?', run_state: 'text?', started_ms: 'int?', resource_key: 'text?', origin: 'text?', model_state: 'text?', model_id: 'text?', model_ver: 'int?', created_ms: 'int?', phase: 'text?', updated_ms: 'int?' }>
  TraceStepsView: Projection<{ step_id: 'text', kind: 'text', call_id: 'text?', operation_id: 'text?', state: 'text' }>
  TraceAlertsView: Projection<{ kind: 'text', origin_ref: 'text', alert_id: 'text' }>
  TraceIncidentsView: Projection<{ incident_id: 'text', state: 'text', category: 'text', trace_id: 'text', occurred_ms: 'int' }>
  TraceNoticesView: Projection<{ notice_id: 'text', created_ms: 'int', expires_ms: 'int', seen_ms: 'int?', inbox_state: 'text?', external_state: 'text?' }>
  ReminderRouteView: Projection<{ tenant_id: 'text', receiver_ref: 'text', enabled: 'int', revision: 'int' }>
  ReminderConsentView: Projection<{ tenant_id: 'text', actor: 'text', route_revision: 'int', enabled: 'int', expires_ms: 'int', revision: 'int' }>
  ReminderItemView: Projection<{ tenant_id: 'text', notice_id: 'text', delivery_id: 'text', recipient: 'text', receiver_ref: 'text', route_revision: 'int', consent_revision: 'int', state: 'text', created_ms: 'int', checked_ms: 'int?', delivered_ms: 'int?' }>
  ReminderPendingView: Projection<{ notice_id: 'text' }>
  TraceChargeView: Projection<{ origin_key: 'text', purpose: 'text', reserved_ms: 'int' }>
  TraceExecutionOwnerView: Projection<{ job_id: 'text', attempt_id: 'text' }>
  TraceToolOwnerView: Projection<{ step_id: 'text', operation_id: 'text?' }>
  TraceSentAttemptView: Projection<{ attempt_id: 'text' }>
  LogReadView: Projection<{ traceId: 'text', occurredMs: 'int', category: 'text', state: 'text' }>
  IntakeGetView: Projection<{ tenant_id: 'text', space_id: 'text', intake_id: 'text', author: 'text', identity_epoch: 'int', membership_epoch: 'int', agent_id: 'text', version: 'int', basis_id: 'text', grant_rev: 'int', content_id: 'text', created_ms: 'int', expires_ms: 'int', revision: 'int', state: 'text', job_id: 'text?', manifest_digest: 'text?' }>
  IntakeListView: Projection<{ intake_id: 'text' }>
  IntakeLinesView: Projection<{ tenant_id: 'text', space_id: 'text', intake_id: 'text', position: 'int', file_id: 'text', digest: 'text', size_bytes: 'int', batch_revision: 'int', verified_ms: 'int' }>
  IntakeCoverageView: Projection<{ count: 'int' }>
  RecoveryIntakeFilesView: Projection<{ object_id: 'text', content_id: 'text', purpose: 'text', digest: 'text', created_ms: 'int', bound: 'int', shared: 'int' }>
  ChatGetView: Projection<{ tenant_id: 'text', session_id: 'text', basis_id: 'text', grant_rev: 'int', agent_id: 'text', version: 'int', identity_epoch: 'int', membership_epoch: 'int', purpose: 'text', payer: 'text', fields: 'text', environment_id: 'text', environment_rev: 'int', choice_kind: 'text?', choice_revision: 'int?', pilot_expires_ms: 'int?', actor: 'text', space_id: 'text?', channel: 'text', round: 'int', latest_job: 'text' }>
  JobGetView: Projection<{ tenant_id: 'text', job_id: 'text', session_id: 'text', actor: 'text', space_id: 'text?', agent_id: 'text', version: 'int', basis_id: 'text', attempt_id: 'text', state: 'text', revision: 'int', created_ms: 'int', updated_ms: 'int', round: 'int', channel: 'text', authority_id: 'text', tool: 'text?', last_seq: 'int', first_seq: 'int', due_ms: 'int' }>
  JobExecutionView: Projection<{ tenant_id: 'text', job_id: 'text', attempt_id: 'text', attempt_no: 'int', execution_id: 'text', state: 'text', retryable: 'int' }>
  JobOriginalView: Projection<{ tenant_id: 'text', actor: 'text', channel: 'text', submission_id: 'text', digest: 'text', job_id: 'text', receipt_id: 'text' }>
  JobInputsView: Projection<{ tenant_id: 'text', job_id: 'text', ordinal: 'int', content_id: 'text', digest: 'text' }>
  JobStepInfoView: Projection<{ tenant_id: 'text', job_id: 'text', step_id: 'text', kind: 'text', call_id: 'text?', operation_id: 'text?', state: 'text', revision: 'int' }>
  JobFileView: Projection<{ tenant_id: 'text', file_id: 'text', actor: 'text', space_id: 'text?', membership_epoch: 'int', media_type: 'text', size_bytes: 'int', digest: 'text', content_id: 'text', created_ms: 'int' }>
  JobFilesView: Projection<{ tenant_id: 'text', job_id: 'text', file_id: 'text', ordinal: 'int', digest: 'text' }>
  JobEventsView: Projection<{ seq: 'int', attemptId: 'text', type: 'text', occurredMs: 'int' }>
  JobAnswerView: Projection<{ tenant_id: 'text', job_id: 'text', attempt_id: 'text', content_id: 'text', digest: 'text', utf16_length: 'int', updated_ms: 'int', phase: 'text' }>
  JobBasisImpactView: Projection<{ sessions: 'int', unfinished_jobs: 'int' }>
  JobFileUsesView: Projection<{ job_id: 'text' }>
  JobSubjectsView: Projection<{ ids: 'text' }>
  ModelJobImpactView: Projection<{ jobs: 'int', waiting: 'int' }>
  JobReadyCallsView: Projection<{ job_id: 'text', call_id: 'text?', tool: 'text?' }>
  EnterpriseTodoView: Projection<{ job_id: 'text', tool: 'text?', state: 'text' }>
  JobRecipientView: Projection<{ tenant_id: 'text', job_id: 'text', revision: 'int', delivery_id: 'text', recipient: 'text?', identity_epoch: 'int?', membership_epoch: 'int?', created_ms: 'int' }>
  KbProofView: Projection<{ tenant_id: 'text', run_id: 'text', provider: 'text', package_digest: 'text', source_id: 'text', source_digest: 'text', expected_revision: 'int', actor: 'text', space_id: 'text', membership_epoch: 'int', grant_rev: 'int', expires_ms: 'int', used_ms: 'int?' }>
  KbBindingView: Projection<{ tenant_id: 'text', binding_id: 'text', source_id: 'text', source_identity: 'text', source_digest: 'text', revision: 'int', connection_id: 'text', conn_rev: 'int', verification_id: 'text', state: 'text' }>
  KbAllowView: Projection<{ present: 'int' }>
  KbReadView: Projection<{ tenant_id: 'text', use_id: 'text', actor: 'text', space_id: 'text', membership_epoch: 'int', action: 'text', source_id: 'text', source_digest: 'text', revision: 'int', grant_rev: 'int', state: 'text', result_id: 'text?', created_ms: 'int' }>
  KbCiteView: Projection<{ tenant_id: 'text', use_id: 'text', actor: 'text', space_id: 'text', membership_epoch: 'int', action: 'text', source_id: 'text', source_digest: 'text', revision: 'int', grant_rev: 'int', state: 'text', result_id: 'text?', created_ms: 'int', content_id: 'text', digest: 'text' }>
  RecoveryKnowledgeView: Projection<{ object_id: 'text', content_id: 'text', purpose: 'text', digest: 'text', created_ms: 'int', bound: 'int', shared: 'int' }>
  KbChatSourcesView: Projection<{ citation_id: 'text' }>
  KbCitesView: Projection<{ citation_id: 'text', content_id: 'text', digest: 'text', revision: 'int', source_id: 'text', source_digest: 'text', membership_epoch: 'int', grant_rev: 'int', subject_id: 'text?' }>
  IndexKnowledgeView: Projection<{ position: 'int', space_id: 'text', expires_ms: 'int', binding_id: 'text', revision: 'int', source_id: 'text', source_digest: 'text' }>
  KbTraceJobsView: Projection<{ actor: 'text', space_id: 'text', job_id: 'text' }>
  ConnHeadView: Projection<{ tenant_id: 'text', connection_id: 'text', revision: 'int', state: 'text' }>
  ConnVersionView: Projection<{ tenant_id: 'text', connection_id: 'text', conn_rev: 'int', kind: 'text', target_ref: 'text', fingerprint: 'text', created_ms: 'int', state: 'text' }>
  ConnListView: Projection<{ id: 'text', version: 'int', revision: 'int', state: 'text', kind: 'text', createdMs: 'int' }>
  ConnGrantView: Projection<{ tenant_id: 'text', connection_id: 'text', conn_rev: 'int', space_id: 'text', purpose: 'text', agent_id: 'text', revision: 'int', state: 'text', expires_ms: 'int' }>
  ConnGrantsView: Projection<{ id: 'text', version: 'int', target: 'text', purpose: 'text', agentId: 'text', revision: 'int', state: 'text', expiresMs: 'int' }>
  ConnImpactView: Projection<{ id: 'text', version: 'int', connectionRevision: 'int', state: 'text' }>
  ModelLastView: Projection<{ revision: 'int' }>
  ModelVersionView: Projection<{ tenant_id: 'text', model_id: 'text', model_ver: 'int', connection_id: 'text', conn_rev: 'int', model: 'text', context_limit: 'int', max_output: 'int', digest: 'text', author: 'text', created_ms: 'int', evidence_id: 'text?', state: 'text' }>
  ModelSettingsView: Projection<{ default_model_id: 'text?', default_model_ver: 'int?', model_settings_rev: 'int' }>
  ModelListView: Projection<{ id: 'text', version: 'int', connectionId: 'text', connectionRevision: 'int', model: 'text', maxOutput: 'int', contextLimit: 'int', state: 'text', runId: 'text?' }>
  ModelRunsView: Projection<{ runId: 'text', id: 'text', version: 'int', state: 'text', createdMs: 'int' }>
  ModelImpactView: Projection<{ purpose: 'text', state: 'text', calls: 'int' }>
  TestGetView: Projection<{ tenant_id: 'text', run_id: 'text', kind: 'text', target_id: 'text', target_rev: 'int', digest: 'text', actor: 'text', space_id: 'text', state: 'text', created_ms: 'int', finished_ms: 'int?', proof_id: 'text?' }>
  ModelDeliveryView: Projection<{ tenant_id: 'text', origin: 'text', actor: 'text', space_id: 'text', purpose: 'text', model_id: 'text', model_ver: 'int', grant_rev: 'int', input_digest: 'text', state: 'text', response_id: 'text?', tokens: 'int?', created_ms: 'int', finished_ms: 'int?' }>
  ModelPendingImpactView: Projection<{ pending: 'int', heldE8: 'int' }>
  OnboardingRequestView: Projection<{ operation: 'text' }>
  OnboardingPendingView: Projection<{ order_ref: 'text' }>
  AgentGetView: Projection<{ space_id: 'text', next_version: 'int', creator: 'text' }>
  AgentCountView: Projection<{ n: 'int' }>
  AgentDraftView: Projection<{ draft_id: 'text', draft_rev: 'int', agent_id: 'text', author: 'text', title: 'text', content_id: 'text', digest: 'text', source_version: 'int?', archived: 'int', space_id: 'text' }>
  AgentDraftRevisionView: Projection<{ revision: 'int' }>
  AgentDraftsView: Projection<{ agentId: 'text', draftId: 'text', revision: 'int', title: 'text', sourceVersion: 'int?', changedMs: 'int' }>
  AgentVersionsView: Projection<{ agentId: 'text', version: 'int', title: 'text', state: 'text', publishedMs: 'int', reviewId: 'text' }>
  AgentReleaseView: Projection<{ tenant_id: 'text', agent_id: 'text', version: 'int', review_id: 'text', title: 'text', content_id: 'text', digest: 'text', publisher: 'text', member_epoch: 'int', identity_epoch: 'int', model_id: 'text', model_ver: 'int', environment_id: 'text', environment_rev: 'int', published_ms: 'int', withdrawn_ms: 'int?', state: 'text', space_id: 'text' }>
  AgentSamplesView: Projection<{ tenant_id: 'text', agent_id: 'text', revision: 'int', sample_id: 'text', position: 'int', fingerprint: 'text', content_id: 'text', created_ms: 'int', curator: 'text?', curator_epoch: 'int?', curator_membership: 'int?' }>
  AgentResultView: Projection<{ tenant_id: 'text', run_id: 'text', kind: 'text', target_id: 'text', target_rev: 'int', digest: 'text', actor: 'text', space_id: 'text', state: 'text', created_ms: 'int', finished_ms: 'int?', proof_id: 'text?', delivery: 'text' }>
  AgentInterruptedView: Projection<{ run_id: 'text', actor: 'text', space_id: 'text', allocation_id: 'text' }>
  AgentEvidenceView: Projection<{ sample_id: 'text', fingerprint: 'text', run_id: 'text', proof_id: 'text?' }>
  AgentReviewInProgressView: Projection<{ review_id: 'text' }>
  AgentCandidateView: Projection<{ tenant_id: 'text', review_id: 'text', draft_id: 'text', draft_rev: 'int', agent_id: 'text', reserved_version: 'int?', sample_rev: 'int', evidence: 'text', verified: 'int', votes: 'int', revision: 'int', author: 'text', space_id: 'text', digest: 'text', state: 'text', submitted_ms: 'int', reviewer: 'text?', title: 'text', content_id: 'text', draft_digest: 'text', source_version: 'int?', archived: 'int', published_version: 'int?' }>
  AgentVotesView: Projection<{ tenant_id: 'text', review_id: 'text', reviewer: 'text', person_hash: 'text', membership_epoch: 'int', decision: 'text', voted_ms: 'int' }>
  GrantGetView: Projection<{ tenant_id: 'text', basis_id: 'text', agent_id: 'text', version: 'int', review_id: 'text', grant_id: 'text', grant_rev: 'int', target_kind: 'text', target_id: 'text', purpose: 'text', payer: 'text', allowed_fields: 'text', accepted_fields: 'text?', receiver: 'text?', receiver_epoch: 'int?', revision: 'int', state: 'text', sponsor_space: 'text?', author: 'text', digest: 'text', review_state: 'text', valid_from: 'int', expires_ms: 'int', grant_state: 'text', policy_state: 'text', policy_id: 'text', policy_rev: 'int', source: 'text', release_state: 'text', title: 'text', automatic: 'int?', stopped_ms: 'int?', finish_until: 'int?', reviewer: 'text?', publisher: 'text', sponsor_member: 'text?', sponsor_epoch: 'int?', sponsor_identity: 'int?', sponsor_revoked: 'int?' }>
  GrantListView: Projection<{ tenant_id: 'text', basis_id: 'text', agent_id: 'text', version: 'int', review_id: 'text', grant_id: 'text', grant_rev: 'int', target_kind: 'text', target_id: 'text', purpose: 'text', payer: 'text', allowed_fields: 'text', accepted_fields: 'text?', receiver: 'text?', receiver_epoch: 'int?', revision: 'int', state: 'text', sponsor_space: 'text?', author: 'text', digest: 'text', review_state: 'text', valid_from: 'int', expires_ms: 'int', grant_state: 'text', policy_state: 'text', policy_id: 'text', policy_rev: 'int', source: 'text', release_state: 'text', title: 'text', automatic: 'int?', activated_ms: 'int?', stopped_ms: 'int?', finish_until: 'int?', reviewer: 'text?', publisher: 'text', sponsor_member: 'text?', sponsor_epoch: 'int?', sponsor_identity: 'int?', sponsor_revoked: 'int?' }>
  GrantSelectionView: Projection<{ tenant_id: 'text', agent_id: 'text', space_id: 'text', kind: 'text', revision: 'int', basis_id: 'text', baseline: 'text?', expires_ms: 'int?', changed_ms: 'int', basis_rev: 'int?', baseline_rev: 'int?' }>
  GrantIsPilotView: Projection<{ present: 'int' }>
  GrantMemberView: Projection<{ membership_epoch: 'int', role: 'text', identity_epoch: 'int' }>
  GrantDirectView: Projection<{ identity_epoch: 'int' }>
  AgentDefaultEnvironmentView: Projection<{ environment_id: 'text' }>
  ModelReleaseImpactView: Projection<{ releases: 'int', deployments: 'int', pilots: 'int' }>
  ModelCandidateImpactView: Projection<{ content_id: 'text' }>
  GrantSponsorsView: Projection<{ basis_id: 'text' }>
  GrantFundingView: Projection<{ tenant_id: 'text', origin_key: 'text', basis_id: 'text', basis_revision: 'int', producer_space: 'text?' }>
  IndexAgentsView: Projection<{ position: 'int', space_id: 'text', agent_id: 'text', version: 'int', title: 'text', digest: 'text' }>
  IndexDeploymentsView: Projection<{ position: 'int', basis_id: 'text', agent_id: 'text', version: 'int', target_kind: 'text', target_id: 'text', source: 'text', automatic: 'int?', sponsor_revoked: 'int?', release_state: 'text', title: 'text', digest: 'text', matched: 'int' }>
  RuntimeLatestView: Projection<{ tenant_id: 'text', space_id: 'text', suite_id: 'text', revision: 'int', scope_hash: 'text', timeout_seconds: 'int', reserve_seconds: 'int', idle_seconds: 'int', provider: 'text', engine: 'text', evidence: 'text', proof_hash: 'text', expires_ms: 'int', check_no: 'int', action: 'text?', released_check: 'int?', sequence: 'int', allowed_sequence: 'int?' }>
  RuntimeBindingsView: Projection<{ environmentId: 'text', suiteId: 'text', tenant_id: 'text', space_id: 'text', suite_id: 'text', revision: 'int', scope_hash: 'text', timeout_seconds: 'int', reserve_seconds: 'int', idle_seconds: 'int', provider: 'text', engine: 'text', evidence: 'text', proof_hash: 'text', expires_ms: 'int', check_no: 'int', action: 'text?', released_check: 'int?', sequence: 'int', allowed_sequence: 'int?' }>
  RuntimeWorkspaceView: Projection<{ created_order: 'int', tenant_id: 'text', space_id: 'text', workspace_id: 'text', owner_id: 'text', session_id: 'text', suite_id: 'text', revision: 'int', synthetic: 'int', scope_hash: 'text', writer_epoch: 'int', check_no: 'int', head_version: 'int', checkpoint_state: 'text' }>
  RuntimeJobView: Projection<{ tenant_id: 'text', space_id: 'text', job_id: 'text', workspace_id: 'text', identity_epoch: 'int', membership_epoch: 'int', environment_id: 'text?', consumer_space: 'text?', state: 'text', created_ms: 'int', not_before_ms: 'int' }>
  RuntimeResourcesView: Projection<{ resourceKey: 'text', allocationId: 'text', state: 'text', ownerEpoch: 'int', expiresAt: 'int', holdUntil: 'int', revision: 'int' }>
  RuntimeDisksView: Projection<{ workspaceId: 'text', suiteId: 'text', revision: 'int', writerEpoch: 'int', headVersion: 'int', checkpointState: 'text' }>
  RuntimeSelectView: Projection<{ tenant_id: 'text', space_id: 'text', job_id: 'text', workspace_id: 'text', identity_epoch: 'int', membership_epoch: 'int', environment_id: 'text?', consumer_space: 'text?', created_ms: 'int', not_before_ms: 'int', job_state: 'text', owner_id: 'text', session_id: 'text', suite_id: 'text', revision: 'int', synthetic: 'int', scope_hash: 'text', writer_epoch: 'int', check_no: 'int', active_check: 'int', probe: 'int', exclude_node: 'text?', provider: 'text', engine: 'text', timeout_seconds: 'int', reserve_seconds: 'int', idle_seconds: 'int', proof_expires: 'int', version: 'int', copy_id: 'text?', thread_id: 'text?', native_offset: 'int?', digest: 'text?', size_bytes: 'int?' }>
  RuntimeResourceView: Projection<{ tenant_id: 'text', space_id: 'text', resource_key: 'text', workspace_id: 'text', allocation_id: 'text', provider_receipt: 'text?', owner_kind: 'text', owner_epoch: 'int', holder_id: 'text', expires_ms: 'int', hold_until_ms: 'int', rev: 'int', pool_id: 'text?' }>
  RuntimeOccupiedView: Projection<{ n: 'int' }>
  RuntimeActiveView: Projection<{ tenant_id: 'text', space_id: 'text', job_id: 'text', workspace_id: 'text', identity_epoch: 'int', membership_epoch: 'int', environment_id: 'text?', consumer_space: 'text?', created_ms: 'int', not_before_ms: 'int', job_state: 'text', owner_id: 'text', session_id: 'text', suite_id: 'text', revision: 'int', synthetic: 'int', scope_hash: 'text', writer_epoch: 'int', check_no: 'int', active_check: 'int', probe: 'int', exclude_node: 'text?', provider: 'text', engine: 'text', timeout_seconds: 'int', reserve_seconds: 'int', idle_seconds: 'int', proof_expires: 'int', version: 'int', copy_id: 'text?', thread_id: 'text?', native_offset: 'int?', digest: 'text?', size_bytes: 'int?', run_id: 'text', node_id: 'text', state: 'text', deadline_ms: 'int', instance_id: 'text', resource_key: 'text', acquired_epoch: 'int', ended_ms: 'int?', job_epoch: 'int', job_lease: 'text', job_until: 'int', job_end: 'int?', instance_epoch: 'int', instance_lease: 'text', instance_until: 'int', instance_end: 'int?', allocation_id: 'text', provider_receipt: 'text?', owner_kind: 'text', owner_epoch: 'int', holder_id: 'text', expires_ms: 'int', hold_until_ms: 'int', rev: 'int', mount_id: 'text', candidate_id: 'text', base_version: 'int', issued_writer: 'int', writer_end: 'int?', finish_kind: 'text?' }>
  RuntimeFindReceiptView: Projection<{ occupied: 'int' }>
  RuntimeResultView: Projection<{ tenant_id: 'text', space_id: 'text', run_id: 'text', origin: 'text', request_hash: 'text', result_id: 'text?', result_hash: 'text?' }>
  RuntimeOwnedView: Projection<{ tenant_id: 'text', space_id: 'text', resource_key: 'text', workspace_id: 'text', allocation_id: 'text', provider_receipt: 'text?', owner_kind: 'text', owner_epoch: 'int', holder_id: 'text', expires_ms: 'int', hold_until_ms: 'int', rev: 'int', pool_id: 'text?', owner_id: 'text', scope_hash: 'text', version: 'int', cleanup_request: 'text?', cleaner: 'text?', confirmed_ms: 'int?', dispatched_ms: 'int?', cleanup_since: 'int?' }>
  RuntimeSweepView: Projection<{ tenant_id: 'text', space_id: 'text', job_id: 'text', workspace_id: 'text', identity_epoch: 'int', membership_epoch: 'int', environment_id: 'text?', consumer_space: 'text?', created_ms: 'int', not_before_ms: 'int', job_state: 'text', owner_id: 'text', session_id: 'text', suite_id: 'text', revision: 'int', synthetic: 'int', scope_hash: 'text', writer_epoch: 'int', check_no: 'int', active_check: 'int', probe: 'int', exclude_node: 'text?', provider: 'text', engine: 'text', timeout_seconds: 'int', reserve_seconds: 'int', idle_seconds: 'int', proof_expires: 'int', version: 'int', copy_id: 'text?', thread_id: 'text?', native_offset: 'int?', digest: 'text?', size_bytes: 'int?', run_id: 'text', node_id: 'text', state: 'text', deadline_ms: 'int', instance_id: 'text', resource_key: 'text', acquired_epoch: 'int', ended_ms: 'int?', job_epoch: 'int', job_lease: 'text', job_until: 'int', job_end: 'int?', instance_epoch: 'int', instance_lease: 'text', instance_until: 'int', instance_end: 'int?', allocation_id: 'text', provider_receipt: 'text?', owner_kind: 'text', owner_epoch: 'int', holder_id: 'text', expires_ms: 'int', hold_until_ms: 'int', rev: 'int', mount_id: 'text', candidate_id: 'text', base_version: 'int', issued_writer: 'int', writer_end: 'int?', finish_kind: 'text?', cleanup_request: 'text?', cleaner: 'text?', cleanup_since: 'int?' }>
  RuntimeHoldPolicyView: Projection<{ authorized_until: 'int' }>
  RuntimePriorIsolationView: Projection<{ tenant_id: 'text', space_id: 'text', run_id: 'text', owner_id: 'text', origin_hash: 'text', purpose: 'text', environment_id: 'text', file_key: 'text', consumer_space: 'text?', expires_ms: 'int', outcome: 'text?', cleaned_ms: 'int?' }>
  RuntimeExampleView: Projection<{ content_id: 'text' }>
  RuntimeInspectView: Projection<{ tenant_id: 'text', space_id: 'text', job_id: 'text', workspace_id: 'text', identity_epoch: 'int', membership_epoch: 'int', environment_id: 'text?', consumer_space: 'text?', created_ms: 'int', not_before_ms: 'int', job_state: 'text', owner_id: 'text', session_id: 'text', suite_id: 'text', revision: 'int', synthetic: 'int', scope_hash: 'text', writer_epoch: 'int', check_no: 'int', active_check: 'int', probe: 'int', exclude_node: 'text?', provider: 'text', engine: 'text', timeout_seconds: 'int', reserve_seconds: 'int', idle_seconds: 'int', proof_expires: 'int', version: 'int', copy_id: 'text?', thread_id: 'text?', native_offset: 'int?', digest: 'text?', size_bytes: 'int?', state: 'text', run_id: 'text', result_id: 'text?' }>
  RuntimeHistoryView: Projection<{ job_id: 'text', result_id: 'text?' }>
  RuntimeCandidateView: Projection<{ tenant_id: 'text', space_id: 'text', copy_id: 'text', workspace_id: 'text', digest: 'text', size_bytes: 'int', confirmed_ms: 'int', run_id: 'text', thread_id: 'text', native_offset: 'int' }>
  RuntimeProbeView: Projection<{ first_job: 'text', inspector: 'text', phase: 'text' }>
  SiteeditByIdView: Projection<{ tenant_id: 'text', space_id: 'text', site_id: 'text', edit_id: 'text', base_version: 'int', base_revision: 'int', actor: 'text', run_id: 'text', job_id: 'text', environment_id: 'text', model_id: 'text', model_ver: 'int', expires_ms: 'int', state: 'text', candidate_id: 'text?', candidate_digest: 'text?' }>
  SitesGetView: Projection<{ tenant_id: 'text', space_id: 'text', site_id: 'text', author: 'text', identity_epoch: 'int', membership_epoch: 'int', revision: 'int', current_version: 'int', preview_version: 'int?', live_version: 'int?', state: 'text' }>
  SitesVersionView: Projection<{ tenant_id: 'text', space_id: 'text', site_id: 'text', version: 'int', job_id: 'text', attempt_id: 'text', content_id: 'text', digest: 'text', origin: 'text', base_version: 'int', created_ms: 'int', actor: 'text', basis_id: 'text', job_state: 'text', last_attempt: 'text' }>
  SitesPublicationView: Projection<{ tenant_id: 'text', space_id: 'text', site_id: 'text', version: 'int', review_id: 'text', policy_id: 'text', grant_id: 'text', policy_rev: 'int', grant_rev: 'int', state: 'text', created_ms: 'int', ended_ms: 'int?', author: 'text', digest: 'text', review_state: 'text', valid_from: 'int', expires_ms: 'int', grant_state: 'text', policy_state: 'text' }>
  Sp1ReceiptView: Projection<{ tenant_id: 'text', source: 'text', mode_epoch: 'int', event_id: 'text', event_type: 'text', external_id: 'text', revision: 'int', part: 'int', digest: 'text', fact_digest: 'text', content_id: 'text', status: 'text', reason: 'text?', received_ms: 'int', applied_ms: 'int?', notify_pending: 'int' }>
  Sp1SpacesView: Projection<{ tenant_id: 'text', space_id: 'text', name: 'text', state: 'text', revision: 'int', external_id: 'text?', source_rev: 'int', source_gap: 'text?', owner: 'text?' }>
  Sp1PeopleView: Projection<{ member_id: 'text', issuer_key: 'text', subject_key: 'text', role: 'text', membership_epoch: 'int', identity_epoch: 'int' }>
  Sp1ByExternalView: Projection<{ tenant_id: 'text', space_id: 'text', name: 'text', state: 'text', revision: 'int', external_id: 'text?', source_rev: 'int', source_gap: 'text?' }>
  StaffGetView: Projection<{ tenant_id: 'text', space_id: 'text', staff_id: 'text', principal_id: 'text', title: 'text', supervisor: 'text', supervisor_epoch: 'int', supervisor_membership: 'int', state: 'text', hired_case: 'text?', revision: 'int', created_ms: 'int', updated_ms: 'int' }>
  StaffAssignmentView: Projection<{ tenant_id: 'text', assignment_id: 'text', staff_id: 'text', space_id: 'text', mode: 'text', principal_id: 'text', identity_epoch: 'int', membership_epoch: 'int', supervisor: 'text', basis_id: 'text', agent_id: 'text', version: 'int', grant_rev: 'int', contract_hash: 'text', creator: 'text', revision: 'int', state: 'text', valid_from: 'int', expires_ms: 'int' }>
  StaffCaseView: Projection<{ tenant_id: 'text', space_id: 'text', staff_id: 'text', case_id: 'text', assignment_id: 'text', initiator: 'text', private_owner: 'text?', trial: 'int', state: 'text', revision: 'int', due_ms: 'int', created_ms: 'int', updated_ms: 'int', verified_job: 'text?', verified_by: 'text?', verified_digest: 'text?' }>
  StaffRoundsView: Projection<{ tenant_id: 'text', staff_id: 'text', case_id: 'text', round: 'int', job_id: 'text', assignment_id: 'text', memory_selection: 'text', created_ms: 'int' }>
  StaffSelectedView: Projection<{ staff_id: 'text', assignment_id: 'text', memory_selection: 'text', private_owner: 'text?', state: 'text', due_ms: 'int', case_id: 'text', trial: 'int' }>
  StaffActionsView: Projection<{ actor: 'text', action: 'text', job_id: 'text?', created_ms: 'int', content_id: 'text' }>
  StaffMemoryView: Projection<{ tenant_id: 'text', staff_id: 'text', memory_id: 'text', revision: 'int', private_owner: 'text?', actor: 'text', pinned: 'int', state: 'text', content_id: 'text', changed_ms: 'int' }>
  StaffActiveSelectionsView: Projection<{ case_id: 'text', revision: 'int', memory_selection: 'text' }>
  StaffPlanView: Projection<{ tenant_id: 'text', space_id: 'text', staff_id: 'text', plan_id: 'text', revision: 'int', assignment_id: 'text', author: 'text', recipient: 'text', kind: 'text', source: 'text', enabled: 'int', effective_ms: 'int', superseded_ms: 'int?', next_due: 'int?', last_slot: 'int?', last_decision: 'text?', body_id: 'text' }>
  StaffSkippedView: Projection<{ present: 'int' }>
  StaffReceiptView: Projection<{ tenant_id: 'text', staff_id: 'text', plan_id: 'text', plan_revision: 'int', source: 'text', event_ref: 'text', operation_key: 'text', input_digest: 'text', case_id: 'text', job_id: 'text', due_ms: 'int', created_ms: 'int' }>
  StaffTransferPlansView: Projection<{ plan_id: 'text', revision: 'int', enabled: 'int' }>
  StaffInventoryJobView: Projection<{ space_id: 'text?', state: 'text', assignment_id: 'text' }>
  StaffInventoryDueView: Projection<{ job_id: 'text' }>
  RecoveryMemoryView: Projection<{ object_id: 'text', content_id: 'text', purpose: 'text', digest: 'text', created_ms: 'int', bound: 'int', shared: 'int' }>
  ModelPlanImpactView: Projection<{ plans: 'int' }>
  StaffPriorSkipView: Projection<{ reason: 'text' }>
  StaffSkipsView: Projection<{ skippedCount: 'int', lastSkippedMs: 'int?' }>
  StaffCurrentRoundView: Projection<{ job_id: 'text', memory_selection: 'text' }>
  StaffCostVersionsView: Projection<{ tenant_id: 'text', space_id: 'text', staff_id: 'text', baseline_ver: 'int', sample_from: 'int', sample_to: 'int', sample_count: 'int', duration_ms: 'int', reviewer: 'text', reviewed_ms: 'int', proof_ref: 'text', created_ms: 'int' }>
  StaffCostVersionView: Projection<{ ver: 'int' }>
  StaffCostMeasureView: Projection<{ baseline_ver: 'int?', review_ms: 'int?', duration_ms: 'int?' }>
  StaffCostMainView: Projection<{ origin: 'text', uncertain: 'int' }>
  UpgradeOptionsView: Projection<{ event_id: 'text', agent_id: 'text', version: 'int', asset_id: 'text', title: 'text', content_id: 'text', digest: 'text', next_version: 'int', kind: 'text', resource_id: 'text', reference_id: 'text', source_id: 'text', source_version: 'int', source_ref: 'int', source_digest: 'text', target_id: 'text', target_version: 'int', target_ref: 'int', target_digest: 'text', edits: 'int', modified: 'int', phase: 'text?', draft_id: 'text?', draft_rev: 'int?', actor: 'text?', identity_epoch: 'int?', membership_epoch: 'int?' }>
  UpgradeBatchView: Projection<{ batch_id: 'text', content_id: 'text', item_count: 'int' }>
  UpgradeHistoryView: Projection<{ batch_id: 'text', created_ms: 'int', item_count: 'int', processed: 'int' }>
  UpgradeResultView: Projection<{ phase: 'text' }>
  UpgradeTrialView: Projection<{ agent_id: 'text' }>
}
