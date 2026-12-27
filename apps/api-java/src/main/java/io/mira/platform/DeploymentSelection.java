package io.mira.platform;

import com.fasterxml.jackson.databind.node.ObjectNode;

record DeploymentSelection(
        ReleaseStore.GrantGetView basis,
        ReleaseStore.AgentReleaseView release,
        ObjectNode config,
        Db03Actor executor,
        Choice choice) {
    record Choice(String kind, long revision, Long expiresMs) {}

    DeploymentSelection with(Choice decision) {
        return new DeploymentSelection(basis, release, config, executor, decision);
    }

    String id() {
        return basis.basis_id();
    }

    String agent() {
        return basis.agent_id();
    }

    long version() {
        return basis.version();
    }

    Db03Model.Binding model() {
        return AgentContent.binding(executor.space(), agent(), config).funded(id());
    }

    boolean deliverable() {
        return "space".equals(basis.target_kind())
                && "chat".equals(basis.purpose())
                && Db03Bindings.fields(basis).contains("deliver")
                && "answer".equals(config.path("execution").asText())
                && "whole".equals(config.path("delivery").asText())
                && !config.has("soul")
                && !config.has("knowledgeRevision")
                && config.path("skills").isEmpty()
                && config.path("tools").isEmpty()
                && config.path("collaborators").isEmpty();
    }

    ObjectNode summary() {
        var item = Db03Bindings.view(basis, false);
        if (choice != null) {
            var why =
                    item.putObject("choice")
                            .put("kind", choice.kind())
                            .put("revision", choice.revision());
            if (choice.expiresMs() != null) why.put("expiresMs", choice.expiresMs());
        }
        var projection = item.putArray("fields");
        Db03Bindings.fields(basis).stream()
                .filter(name -> !"knowledge".equals(name) || config.has("knowledgeRevision"))
                .filter(name -> !"deliver".equals(name) || deliverable())
                .sorted()
                .forEach(projection::add);
        if (Db03Bindings.fields(basis).contains("tools"))
            config.path("tools").forEach(item.putArray("tools")::add);
        return item;
    }
}
