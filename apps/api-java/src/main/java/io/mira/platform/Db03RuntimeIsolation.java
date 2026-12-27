package io.mira.platform;

import static io.mira.platform.Db03RuntimeLease.state;
import static io.mira.platform.DomainInput.changed;
import static io.mira.platform.DomainInput.found;

import io.mira.platform.Database.Row;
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
    private final Db03Access access;
    private final Db03Budget budget;

    Db03RuntimeIsolation(Database db, Db03Access access, Db03Budget budget) {
        this.db = db;
        this.access = access;
        this.budget = budget;
        if (!access.rehearsal()) return;
        for (var tenant : access.config().tenants()) {
            String t = Fields.id(tenant, "tenant");
            for (Row row : db.all("runtime.outstanding", t)) {
                schedule(t, row.text("space_id"), row.text("run_id"), row.text("file_key"), row.number("expires_ms"));
            }
        }
    }

    private Path path(String run) {
        if (!run.matches("[a-f0-9-]{36}")) throw Failure.invalid();
        String dbPath = access.config().environment().get("MIRA_PLATFORM_DB");
        if (dbPath == null) throw Failure.unavailable();
        return Path.of(dbPath).toAbsolutePath().getParent().resolve(".mira-isolated-" + run);
    }

    private static String fileKey(Path root) throws IOException {
        var attrs = Files.readAttributes(root, BasicFileAttributes.class, LinkOption.NOFOLLOW_LINKS);
        if (!attrs.isDirectory() || attrs.fileKey() == null) throw Failure.unavailable();
        return Secrets.hash(attrs.fileKey().toString());
    }

    String open(Db03Actor a, String s, String origin, String env, String purpose, Row suite, Db03Budget.Usage usage) {
        if (origin == null || origin.isBlank() || origin.length() > 256 || !Set.of("trial","edit","delegate").contains(purpose))
            throw Failure.invalid();
        String t = a.tenant(), hash = Secrets.hash(java.util.Objects.toString(a.space(),""),origin);
        long now = System.currentTimeMillis();
        Row prior = db.one("runtime.priorIsolation", t,s,a.actor(),hash);
        if (prior != null) {
            state(env.equals(prior.text("environment_id")) && purpose.equals(prior.text("purpose"))
                    && prior.number("expires_ms") > now && prior.text("outcome") == null);
            return prior.text("run_id");
        }
        if (db.one("runtime.occupied",t).number("n") >= 8) throw new Failure(429,"RUNTIME_CAPACITY");
        long expires = Math.min(suite.number("expires_ms"), now + 1000 * suite.number("timeout_seconds"));
        state(expires > now + suite.number("reserve_seconds")*1000);
        String run = Database.id();
        budget.reserve(a,run,"runtime." + purpose,100,usage);
        Path root = path(run);
        try {
            Files.createDirectory(root,PosixFilePermissions.asFileAttribute(PosixFilePermissions.fromString("rwx------")));
            String key = fileKey(root);
            db.afterRollback(() -> remove(run,key));
            schedule(t,s,run,key,expires);
            changed(db.update("runtime.isolate",t,s,run,a.actor(),hash,purpose,env,key,a.space(),expires));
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
        Row row = found(db.one("runtime.byOwner",a.tenant(),a.actor(),run));
        if (!java.util.Objects.equals(a.space(),row.text("consumer_space"))) throw Failure.invisible();
        if (row.text("outcome") != null) {
            state(success == "done".equals(row.text("outcome")));
            return;
        }
        if (success) state(row.number("expires_ms") > System.currentTimeMillis());
        remove(run,row.text("file_key"));
        changed(db.update("runtime.cleaned",success ? "done" : "aborted",System.currentTimeMillis(),
                a.tenant(),row.text("space_id"),run));
        budget.settle(a,run,60);
    }

    private void schedule(String t, String s, String run, String key, long expires) {
        TIMER.schedule(() -> db.transaction(() -> {
            Row row = db.one("runtime.isolation",t,s,run);
            if (row == null) remove(run,key);
            else if (row.text("outcome") == null) {
                if (System.currentTimeMillis() < expires) schedule(t,s,run,key,expires);
                else close(new Db03Actor(t,row.text("owner_id"),row.text("consumer_space"),"",0,false),run,false);
            }
            return null;
        }), Math.max(0,expires-System.currentTimeMillis()),TimeUnit.MILLISECONDS);
    }
}
