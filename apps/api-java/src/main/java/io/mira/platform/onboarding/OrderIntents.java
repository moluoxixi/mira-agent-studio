package io.mira.platform.onboarding;

import io.mira.platform.core.BoundStatements;
import io.mira.platform.enterprise.OrderSources;
import io.mira.platform.protocol.Actor;
import io.mira.platform.protocol.DomainInput;

public final class OrderIntents implements OrderSources.Intents {
    private final OnboardingStore onboardingStore;

    public OrderIntents(BoundStatements db) {
        this.onboardingStore = new OnboardingStore(db);
    }

    public void capture(Actor a, String call, String intent, String order, long expires) {
        DomainInput.changed(
                onboardingStore.write(
                        new OnboardingStore.OnboardingCapture(
                                a.tenant(), a.space(), call, intent, order, expires)));
    }

    public String pending(Actor a, String call, String intent, long now) {
        var row =
                onboardingStore.read(
                        new OnboardingStore.OnboardingPending(
                                a.tenant(), a.space(), call, intent, now));
        return row == null ? null : row.order_ref();
    }
}
