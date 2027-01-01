// Generated from spec/control/domains/*/queries.json by db03-manifest.mjs. Do not edit.
package io.mira.platform.onboarding;

import io.mira.platform.core.BoundStatements;

final class OnboardingStore {
    private final BoundStatements db;
    OnboardingStore(BoundStatements db) { this.db = db; }
    record OnboardingRequestView(String operation) {}
    private static OnboardingRequestView decodeOnboardingRequestView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new OnboardingRequestView(r.text(1));
    }
    record OnboardingRequest(String tenantId, String spaceId, String actor, String requestId, long identityEpoch, long membershipEpoch) {}
    OnboardingRequestView read(OnboardingRequest q) {
        return db.readBound("onboarding.request", "tenant text text text int int", OnboardingStore::decodeOnboardingRequestView, q.tenantId(), q.spaceId(), q.actor(), q.requestId(), q.identityEpoch(), q.membershipEpoch());
    }
    record OnboardingReserve(String tenantId, String spaceId, String actor, String requestId, long identityEpoch, long membershipEpoch, String operation, long createdMs) {}
    int write(OnboardingReserve q) {
        return db.writeBound("onboarding.reserve", "tenant text text text int int text int", q.tenantId(), q.spaceId(), q.actor(), q.requestId(), q.identityEpoch(), q.membershipEpoch(), q.operation(), q.createdMs());
    }
    record OnboardingPendingView(String order_ref) {}
    private static OnboardingPendingView decodeOnboardingPendingView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new OnboardingPendingView(r.text(1));
    }
    record OnboardingPending(String tenantId, String spaceId, String callId, String intentRef, long nowMs) {}
    OnboardingPendingView read(OnboardingPending q) {
        return db.readBound("onboarding.pending", "tenant text text text int", OnboardingStore::decodeOnboardingPendingView, q.tenantId(), q.spaceId(), q.callId(), q.intentRef(), q.nowMs());
    }
    record OnboardingCapture(String tenantId, String spaceId, String callId, String intentRef, String orderRef, long expiresMs) {}
    int write(OnboardingCapture q) {
        return db.writeBound("onboarding.capture", "tenant text text text text int", q.tenantId(), q.spaceId(), q.callId(), q.intentRef(), q.orderRef(), q.expiresMs());
    }
}
