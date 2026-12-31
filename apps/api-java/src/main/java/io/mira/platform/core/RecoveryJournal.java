package io.mira.platform.core;

import io.mira.platform.projection.Projections;

import java.util.List;

/** Control-side records for one installation. The external witness owns a separate connection. */
public interface RecoveryJournal {
    Projections.AccessCutView latest();

    List<Projections.AccessUnpublishedView> after(long position);

    void advance(
            long position,
            String event,
            String chain,
            String previous,
            String kind,
            byte[] proof,
            String proofHash,
            long expected);

    Projections.AccessJournalReadView entry(long position);

    void seal(long position, byte[] bytes, String digest);
}
