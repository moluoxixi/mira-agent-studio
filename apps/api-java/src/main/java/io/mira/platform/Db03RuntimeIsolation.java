package io.mira.platform;

import static io.mira.platform.Db03RuntimeLease.state;
import static io.mira.platform.DomainInput.changed;
import static io.mira.platform.DomainInput.found;

import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Fields;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.NoSuchFileException;
import java.nio.file.Path;
import java.nio.file.attribute.BasicFileAttributes;
import java.nio.file.attribute.PosixFilePermissions;
import java.util.Set;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;

/** Private, empty work areas for local one-shot runs. No process or client receives a filesystem path. */
final class Db03RuntimeIsolation {
    private static final ScheduledExecutorService TIMER =
            Executors.newSingleThreadScheduledExecutor(Thread.ofPlatform().daemon().name("mira-runtime-expiry").factory());
    private final Database db;
    private final Db03Budget budget;

    Db03RuntimeIsolation(Database db, Db03Access access, Db03Budget budget) {
        this.db = db;
        this.budget = budget;
        if (!access.rehearsal()) return;
        for (var tenant : access.config().tenants()) {
            String t = Fields.id(tenant, "tenant");
            for (RuntimeStore.RuntimePriorIsolationView row :
                    db.runtime.list(new RuntimeStore.RuntimeOutstanding(t))) {
                schedule(t, row.space_id(), row.run_id(), row.file_key(), row.expires_ms());
            }
        }
    }

    private Path path(String run) {
        if (!run.matches("[a-f0-9-]{36}")) throw Failure.invalid();
        return db.file().resolveSibling(".mira-isolated-" + run);
    }

    private static String fileKey(Path root) throws IOException {
        var attrs = Files.readAttributes(root, BasicFileAttributes.class, LinkOption.NOFOLLOW_LINKS);
        if (!attrs.isDirectory() || attrs.fileKey() == null) throw Failure.unavailable();
        return Secrets.hash(attrs.fileKey().toString());
    }

    String open(
            Db03Actor a,
            String s,
            String origin,
            String env,
            String purpose,
            RuntimeStore.RuntimeLatestView suite,
            Db03Budget.Usage usage) {
        if (origin == null || origin.isBlank() || origin.length() > 256 || !Set.of("trial","edit","delegate").contains(purpose))
            throw Failure.invalid();
        String t = a.tenant();
        String hash = Secrets.hash(java.util.Objects.toString(a.space(),""),origin);
        long now = System.currentTimeMillis();
        RuntimeStore.RuntimePriorIsolationView prior =
                db.runtime.read(new RuntimeStore.RuntimePriorIsolation(t, s, a.actor(), hash));
        if (prior != null) {
            state(
                    env.equals(prior.environment_id())
                            && purpose.equals(prior.purpose())
                            && prior.expires_ms() > now
                            && prior.outcome() == null);
            return prior.run_id();
        }
        if (db.runtime.read(new RuntimeStore.RuntimeOccupied(t)).n() >= 8)
            throw new Failure(429, "RUNTIME_CAPACITY");
        long expires = Math.min(suite.expires_ms(), now + 1000 * suite.timeout_seconds());
        state(expires > now + suite.reserve_seconds() * 1000);
        String run = Database.id();
        budget.reserve(a,run,"runtime." + purpose,100,usage);
        Path root = path(run);
        try {
            Files.createDirectory(root,PosixFilePermissions.asFileAttribute(PosixFilePermissions.fromString("rwx------")));
            String key = fileKey(root);
            db.afterRollback(() -> remove(run,key));
            schedule(t,s,run,key,expires);
            changed(
                    db.runtime.write(
                            new RuntimeStore.RuntimeIsolate(
                                    t, s, run, a.actor(), hash, purpose, env, key, a.space(),
                                    expires)));
            budget.sent(a,run);
            return run;
        } catch (IOException e) {
            throw Failure.unavailable();
        }
    }

    private void remove(String run, String key) {
        Path root = path(run);
        try {
            if (!fileKey(root).equals(key)) throw Failure.unavailable();
            Files.delete(root);
        } catch (NoSuchFileException ignored) {
            // A previous attempt can finish deletion before its settlement transaction commits.
        } catch (IOException e) {
            throw Failure.unavailable();
        }
    }

    void close(Db03Actor a, String run, boolean success) {
        RuntimeStore.RuntimePriorIsolationView row =
                found(db.runtime.read(new RuntimeStore.RuntimeByOwner(a.tenant(), a.actor(), run)));
        if (!java.util.Objects.equals(a.space(), row.consumer_space())) throw Failure.invisible();
        if (row.outcome() != null) {
            state(success == "done".equals(row.outcome()));
            return;
        }
        if (success) state(row.expires_ms() > System.currentTimeMillis());
        remove(run, row.file_key());
        changed(
                db.runtime.write(
                        new RuntimeStore.RuntimeCleaned(
                                success ? "done" : "aborted",
                                System.currentTimeMillis(),
                                a.tenant(),
                                row.space_id(),
                                run)));
        budget.settle(a,run,60);
    }

    private void schedule(String t, String s, String run, String key, long expires) {
        TIMER.schedule(
                () ->
                        db.transaction(
                                () -> {
                                    RuntimeStore.RuntimePriorIsolationView row =
                                            db.runtime.read(
                                                    new RuntimeStore.RuntimeIsolation(t, s, run));
                                    if (row == null) remove(run, key);
                                    else if (row.outcome() == null) {
                                        if (System.currentTimeMillis() < expires)
                                            schedule(t, s, run, key, expires);
                                        else
                                            close(
                                                    new Db03Actor(
                                                            t,
                                                            row.owner_id(),
                                                            row.consumer_space(),
                                                            "",
                                                            0,
                                                            false),
                                                    run,
                                                    false);
                                    }
                                    return null;
                                }),
                Math.max(0, expires - System.currentTimeMillis()),
                TimeUnit.MILLISECONDS);
    }
}
