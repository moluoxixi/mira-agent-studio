package io.mira.platform.authoring;

import com.fasterxml.jackson.databind.JsonNode;

import io.mira.platform.access.Access;
import io.mira.platform.content.Publication;
import io.mira.platform.core.Database;
import io.mira.platform.enterprise.Enterprise;
import io.mira.platform.jobs.Jobs;
import io.mira.platform.model.ModelService;
import io.mira.platform.protocol.Actor;
import io.mira.platform.protocol.DomainInput;
import io.mira.platform.protocol.Failure;
import io.mira.platform.release.Deployments;
import io.mira.platform.runtime.RuntimeControl;

import java.util.Map;
import java.util.Set;

public final class Authoring {
    public static final Map<String, Set<String>> ROUTES =
            Map.of(
                    "intakes", Set.of("create", "upload", "check", "confirm", "list"),
                    "sites",
                            Set.of(
                                    "list",
                                    "read",
                                    "preview",
                                    "saveDraft",
                                    "publish",
                                    "review",
                                    "withdraw",
                                    "query"),
                    "siteedit", Set.of("aiEdit", "saveDraft", "restoreAsDraft"));

    private final AuthoringIntake intake;
    private final AuthoringSites sites;
    private final AuthoringEdit editing;

    public Authoring(
            Database db,
            Access access,
            RuntimeControl runtime,
            ModelService models,
            Jobs jobs,
            Enterprise enterprise,
            Publication publication,
            Deployments deployments) {
        var installed = access.config().capabilities();
        intake = installed.contains("intake") ? new AuthoringIntake(db, access, jobs) : null;
        sites =
                installed.contains("sites")
                        ? new AuthoringSites(db, access, jobs, enterprise, publication, deployments)
                        : null;
        if (installed.contains("siteedit") && sites == null) throw Failure.invalid();
        editing =
                installed.contains("siteedit")
                        ? new AuthoringEdit(db, access, sites, models, runtime)
                        : null;
    }

    public Object handle(Actor a, String operation, JsonNode input) {
        if (a.node()) throw Failure.forbidden();
        DomainInput.space(a);
        if (operation.startsWith("intakes.") && intake != null)
            return intake.handle(a, operation, input);
        if (operation.startsWith("sites.") && sites != null)
            return sites.handle(a, operation, input);
        if (operation.startsWith("siteedit.") && editing != null)
            return editing.handle(a, operation, input);
        throw Failure.invisible();
    }
}
