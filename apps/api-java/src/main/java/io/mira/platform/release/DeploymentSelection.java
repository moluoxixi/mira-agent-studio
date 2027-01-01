package io.mira.platform.release;

import com.fasterxml.jackson.databind.node.ObjectNode;

import io.mira.platform.capabilities.Capabilities;
import io.mira.platform.model.ModelService;
import io.mira.platform.projection.Projections;
import io.mira.platform.protocol.Actor;
import io.mira.platform.runtime.RuntimeSelection;

public record DeploymentSelection(
        Projections.GrantGetView basis,
        Projections.AgentReleaseView release,
        ObjectNode config,
        Actor executor,
        Choice choice)
        implements RuntimeSelection, Capabilities.Selection {
    public record Choice(String kind, long revision, Long expiresMs) {}

    DeploymentSelection with(Choice decision) {
        return new DeploymentSelection(basis, release, config, executor, decision);
    }

    public String id() {
        return basis.basis_id();
    }

    public String agent() {
        return basis.agent_id();
    }

    public long version() {
        return basis.version();
    }

    public ModelService.Binding model() {
        return AgentContent.binding(executor.space(), agent(), config).funded(id());
    }

    public boolean deliverable() {
        return "space".equals(basis.target_kind())
                && "chat".equals(basis.purpose())
                && Bindings.fields(basis).contains("deliver")
                && "answer".equals(config.path("execution").asText())
                && "whole".equals(config.path("delivery").asText())
                && !config.has("soul")
                && !config.has("knowledgeRevision")
                && config.path("skills").isEmpty()
                && config.path("tools").isEmpty()
                && config.path("collaborators").isEmpty();
    }

    public ObjectNode summary() {
        var item = Bindings.view(basis, false);
        if (choice != null) {
            var why =
                    item.putObject("choice")
                            .put("kind", choice.kind())
                            .put("revision", choice.revision());
            if (choice.expiresMs() != null) why.put("expiresMs", choice.expiresMs());
        }
        var projection = item.putArray("fields");
        Bindings.fields(basis).stream()
                .filter(name -> !"knowledge".equals(name) || config.has("knowledgeRevision"))
                .filter(name -> !"deliver".equals(name) || deliverable())
                .sorted()
                .forEach(projection::add);
        if (Bindings.fields(basis).contains("tools"))
            config.path("tools").forEach(item.putArray("tools")::add);
        return item;
    }
}
