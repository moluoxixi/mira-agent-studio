package io.mira.platform.access;

import io.mira.platform.core.BoundStatements;
import io.mira.platform.core.RecoveryJournal;
import io.mira.platform.projection.Projections;
import io.mira.platform.protocol.Failure;

import java.util.List;

public final class AccessJournal implements RecoveryJournal {
    private final AccessStore store;
    private final String installation;

    public AccessJournal(BoundStatements statements, String installation) {
        store = new AccessStore(statements);
        this.installation = installation;
    }

    @Override
    public Projections.AccessCutView latest() {
        return store.read(new AccessStore.AccessCut(installation));
    }

    @Override
    public List<Projections.AccessUnpublishedView> after(long position) {
        return store.list(new AccessStore.AccessUnpublished(installation, position));
    }

    @Override
    public void advance(
            long position,
            String event,
            String chain,
            String previous,
            String kind,
            byte[] proof,
            String proofHash,
            long expected) {
        if (store.write(
                                new AccessStore.AccessAppend(
                                        installation,
                                        position,
                                        event,
                                        chain,
                                        previous,
                                        kind,
                                        proof,
                                        proofHash))
                        != 1
                || store.write(new AccessStore.AccessCheckpoint(position, installation, expected))
                        != 1) throw Failure.unavailable();
    }

    @Override
    public Projections.AccessJournalReadView entry(long position) {
        var row = store.read(new AccessStore.AccessJournalRead(installation, position));
        if (row == null) throw Failure.unavailable();
        return row;
    }

    @Override
    public void seal(long position, byte[] bytes, String digest) {
        if (store.write(new AccessStore.AccessJournal(bytes, digest, installation, position)) != 1)
            throw Failure.unavailable();
    }
}
