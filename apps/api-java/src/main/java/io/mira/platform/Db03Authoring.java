package io.mira.platform;

import com.fasterxml.jackson.databind.JsonNode;

import io.mira.platform.protocol.Failure;

import java.util.Map;
import java.util.Set;

final class Db03Authoring {
    static final Map<String, Set<String>> ROUTES =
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

    private final Db03AuthoringIntake intake;
    private final Db03AuthoringSites sites;
    private final Db03AuthoringEdit editing;

    Db03Authoring(
            Database db,
            Db03Access access,
            Db03Runtime runtime,
            Db03Model models,
            Db03Jobs jobs,
            Db03Enterprise enterprise) {
        var installed = access.config().capabilities();
        intake = installed.contains("intake") ? new Db03AuthoringIntake(db, access, jobs) : null;
        sites =
                installed.contains("sites")
                        ? new Db03AuthoringSites(db, access, jobs, enterprise)
                        : null;
        if (installed.contains("siteedit") && sites == null) throw Failure.invalid();
        editing =
                installed.contains("siteedit")
                        ? new Db03AuthoringEdit(db, access, sites, models, runtime)
                        : null;
    }

    Object handle(Db03Actor a, String operation, JsonNode input) {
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
