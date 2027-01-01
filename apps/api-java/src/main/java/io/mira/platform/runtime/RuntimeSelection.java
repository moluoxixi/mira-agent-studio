package io.mira.platform.runtime;

import io.mira.platform.projection.Projections;
import io.mira.platform.protocol.Actor;

public interface RuntimeSelection {
    Actor executor();

    Projections.AgentReleaseView release();

    String id();
}
