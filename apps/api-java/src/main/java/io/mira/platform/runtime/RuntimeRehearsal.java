package io.mira.platform.runtime;

import io.mira.platform.access.Access;
import io.mira.platform.core.ControlConfig;
import io.mira.platform.core.Secrets;
import io.mira.platform.projection.Projections;

final class RuntimeRehearsal {
    private RuntimeRehearsal() {}

    static String provider(String suite) {
        return "E1".equals(suite) || "E2".equals(suite) ? "aliyun" : "fast";
    }

    static String engine(String suite) {
        return "E1".equals(suite) || "E3".equals(suite) ? "codex" : "dsh";
    }

    static String scope(
            Access access,
            String tenant,
            String space,
            String suite,
            long revision,
            long timeout,
            long reserve,
            long idle) {
        // runtime-v1 denotes the pinned loopback template, channel, network, storage and Home
        // format.
        String local =
                Secrets.hash(
                        access.config().installationId(),
                        ControlConfig.BACKEND,
                        tenant,
                        space,
                        suite,
                        "runtime-v1",
                        Long.toString(revision),
                        Long.toString(timeout),
                        Long.toString(reserve),
                        Long.toString(idle));
        String profile =
                access.config().environment().get("MIRA_DB03_REHEARSAL_" + suite + "_SCOPE");
        if (profile == null) return local;
        return profile.matches("[a-f0-9]{64}")
                ? Secrets.hash("runtime-profile-v1", local, profile)
                : "";
    }

    static String proof(String scope, long expires, long check) {
        return check == 1
                ? Secrets.hash("rehearsal-v2", scope, Long.toString(expires))
                : Secrets.hash("rehearsal-v3", scope, Long.toString(expires), Long.toString(check));
    }

    static boolean simulated(Access access, Projections.Suite s, long now) {
        String suite = s.suite_id();
        return access.rehearsal()
                && "simulated".equals(s.evidence())
                && s.expires_ms() > now
                && !s.scope_hash().isEmpty()
                && provider(suite).equals(s.provider())
                && engine(suite).equals(s.engine())
                && s.scope_hash()
                        .equals(
                                scope(
                                        access,
                                        s.tenant_id(),
                                        s.space_id(),
                                        suite,
                                        s.revision(),
                                        s.timeout_seconds(),
                                        s.reserve_seconds(),
                                        s.idle_seconds()))
                && s.proof_hash().equals(proof(s.scope_hash(), s.expires_ms(), s.check_no()));
    }
}
