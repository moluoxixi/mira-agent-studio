package io.mira.platform;

import static io.mira.platform.DomainInput.changed;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import io.mira.platform.agents.AgentBrief;
import io.mira.platform.agents.ToolBinding;
import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Fields;

import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

/** Draft checks, published links and live authorization follow the same delegation graph. */
record Db03Collaborators(Database db, Db03Deployments deployments, boolean enabled) {
    private JsonNode requested(JsonNode config) {
        var edges = config.path("collaborators");
        if (!enabled && !edges.isEmpty()) throw Failure.forbidden();
        return edges;
    }

    private static String fields(JsonNode edge) {
        return edge.path("inventory").asBoolean(false) ? "text,inventory" : "text";
    }

    private static boolean lookup(JsonNode config) {
        return ToolBinding.find(config, "stock_lookup") != null;
    }

    List<ObjectNode> visible(Db03Actor a) {
        return deployments.visible(a, null, "delegate").stream().map(DeploymentSelection::summary).toList();
    }

    DeploymentSelection target(Db03Actor a, JsonNode edge, boolean continuing) {
        var child = deployments.current(a, Fields.id(edge, "basisId"), "delegate", continuing);
        if (!child.agent().equals(Fields.id(edge, "agentId")) || child.version() != Fields.positive(edge, "version")
                || !Db03Bindings.fields(child.basis()).contains("text")) throw Failure.forbidden();
        if (edge.path("inventory").asBoolean(false) && (!lookup(child.config())
                || !Db03Bindings.fields(child.basis()).containsAll(Set.of("tools", "inventory")))) throw Failure.forbidden();
        return child;
    }

    String validate(Db03Actor a, String agent, JsonNode config, long version, boolean continuing) {
        if (requested(config).isEmpty()) return "";
        var stamps = new ArrayList<String>();
        walk(a, agent, config, version, new HashSet<>(), stamps, continuing, Set.of());
        return Secrets.hash(stamps.toArray(String[]::new));
    }

    private void walk(
            Db03Actor a,
            String agent,
            JsonNode config,
            long version,
            Set<String> path,
            List<String> stamps,
            boolean continuing,
            Set<String> inherited) {
        var blocked = AgentBrief.restricted(config);
        blocked.addAll(inherited);
        if (!path.add(agent)) throw new Failure(409, "COLLABORATION_CYCLE");
        var edges = config.path("collaborators");
        if (edges.size() > 2 || path.size() > 2 && !edges.isEmpty()) throw new Failure(409, "COLLABORATION_LIMIT");
        var links =
                version == 0
                        ? List.<CollaborationStore.CollabLinksView>of()
                        : db.collaboration.list(
                                new CollaborationStore.CollabLinks(a.tenant(), agent, version));
        if (version > 0 && links.size() != edges.size()) throw Failure.forbidden();
        int index = 0;
        for (var edge : edges) {
            if (path.contains(Fields.id(edge, "agentId"))) throw new Failure(409, "COLLABORATION_CYCLE");
            if (stamps.size() >= 4) throw new Failure(409, "COLLABORATION_LIMIT");
            if (edge.path("inventory").asBoolean(false) && !lookup(config)) throw Failure.forbidden();
            var child = target(a, edge, continuing);
            for (var tool : child.config().path("tools")) {
                if (!"read".equals(tool.path("policy").path("effect").asText()))
                    throw Failure.forbidden();
                if (blocked.contains(tool.path("policy").path("action").asText()))
                    throw AgentBrief.restriction();
            }
            if (!child.config().path("collaborators").isEmpty() && !Db03Bindings.fields(child.basis()).contains("delegate"))
                throw Failure.forbidden();
            if (version > 0) {
                var link = links.get(index);
                index++;
                if (!child.agent().equals(link.other_agent())
                        || !child.id().equals(link.basis_id())
                        || child.version() != link.other_version()
                        || link.grant_rev() != child.basis().grant_rev()
                        || Fields.bool(edge, "required") != (link.mandatory() == 1)
                        || !fields(edge).equals(link.fields())) throw Failure.forbidden();
            }
            stamps.add(Secrets.hash(child.id(), child.release().digest(), child.basis().digest()));
            walk(
                    a,
                    child.agent(),
                    child.config(),
                    child.version(),
                    path,
                    stamps,
                    continuing,
                    blocked);
        }
        path.remove(agent);
    }

    void freeze(Db03Actor a, String agent, long version, JsonNode config) {
        int index = 0;
        for (var edge : requested(config)) {
            var child = target(a, edge, false);
            index++;
            changed(
                    db.collaboration.write(
                            new CollaborationStore.CollabLink(
                                    a.tenant(),
                                    agent,
                                    version,
                                    index,
                                    child.agent(),
                                    child.version(),
                                    child.id(),
                                    child.basis().grant_rev(),
                                    Fields.bool(edge, "required") ? 1 : 0,
                                    fields(edge))));
        }
    }
}
