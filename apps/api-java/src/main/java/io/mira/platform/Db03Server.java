package io.mira.platform;

import com.fasterxml.jackson.databind.JsonNode;
import com.sun.net.httpserver.Headers;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;

import org.springframework.boot.web.context.WebServerInitializedEvent;
import org.springframework.context.event.EventListener;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;
import java.util.concurrent.Callable;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;

@RestController
final class Db03Server implements AutoCloseable {
    private static final int MAX_REQUEST = 8 * 1024 * 1024;
    private static final Set<String> CALLBACKS = Set.of("/api/gateway/events",
            "/api/gateway/dispatch-authorizations/check", "/api/gateway/dispatch-authorizations/consume");
    private final Map<String, Handler> routes = new HashMap<>();
    private final Db03TrialEvents trialEvents = new Db03TrialEvents();
    private final Set<String> installed = new java.util.HashSet<>();
    private final List<Runnable> ticks = new ArrayList<>();
    private ScheduledExecutorService scheduler;
    private final Db03Access access;
    private final Db03Identity identity;
    private final Db03Delivery delivery;
    private final Db03Authority authority;
    private final Db03Directory directory;
    private final Db03Enterprise enterprise;
    private final Db03A2a a2a;
    private final Path web;

    @FunctionalInterface
    interface Handler {
        Object handle(Db03Actor actor, String operation, JsonNode input);
    }

    Db03Server(Database db, Db03Config config, Path web) {
        this.web = web;
        var domains = config.capabilities();
        if (!domains.contains("access")) {
            if (domains.size() > 1) throw Failure.invalid();
            access = null;
            identity = null;
            delivery = null;
            authority = null;
            directory = null;
            enterprise = null;
            a2a = null;
            return;
        }
        access = new Db03Access(db, config);
        identity = access.identity;
        delivery = new Db03Delivery(config);
        authority = new Db03Authority(db, access);
        directory = domains.contains("sp1") ? new Db03Directory(db, access) : null;
        if (directory != null) register(Db03Switch.ROUTES, new Db03Switch(db, access, directory)::handle);
        register(Db03Spaces.ROUTES, new Db03Spaces(db, access)::handle);
        register(Db03Administration.ROUTES, new Db03Administration(db, access)::handle);
        var budget = new Db03Budget(db, access);
        if (domains.contains("budget")) register(Db03Budget.ROUTES, budget::handle);
        enterprise = domains.contains("enterprise") ? new Db03Enterprise(db, access, budget) : null;
        if (enterprise != null) register(Db03Enterprise.ROUTES, enterprise::handle);
        if (domains.contains("runtime") && !domains.contains("budget")) throw Failure.invalid();
        var runtime = domains.contains("runtime") ? new Db03Runtime(db, access, budget) : null;
        if (runtime != null) register(Db03Runtime.ROUTES, runtime::handle);
        a2a = Db03Business.register(db, access, budget, enterprise, runtime, this::register, ticks::add);
    }

    private void register(Map<String, Set<String>> paths, Handler handler) {
        paths.forEach((prefix, names) -> {
            installed.add(prefix);
            for (String name : names)
                if (routes.putIfAbsent("/api/v1/" + prefix + "/" + name, handler) != null)
                    throw new IllegalStateException("Duplicate DB03 route");
        });
    }

    @EventListener
    public void start(WebServerInitializedEvent event) {
        if (!ticks.isEmpty()) {
            scheduler = Executors.newSingleThreadScheduledExecutor();
            for (var tick : ticks) scheduler.scheduleWithFixedDelay(() -> {
                try {
                    tick.run();
                } catch (RuntimeException unavailable) {
                    System.err.println("MIRA_PLATFORM_TICK_UNAVAILABLE");
                }
            }, 30, 30, TimeUnit.SECONDS);
        }
        System.out.println("MIRA_PLATFORM_READY http://127.0.0.1:" + event.getWebServer().getPort());
    }

    static String single(Headers headers, String name) {
        var values = headers.get(name);
        if (values == null) return null;
        if (values.size() != 1) throw Failure.invalid();
        return values.getFirst();
    }

    static String cookie(Headers headers, String name) {
        String header = single(headers, "Cookie");
        if (header == null) return null;
        String result = null;
        for (String value : header.split(";")) {
            if (!value.strip().startsWith(name + "=")) continue;
            if (result != null) throw Db03Access.unauthorized();
            result = value.strip().substring(name.length() + 1);
        }
        return result;
    }

    @RequestMapping("/**")
    public Callable<Void> handle(HttpServletRequest request, HttpServletResponse response) {
        return () -> {
            var exchange = new Db03Http(request, response);
            response.setHeader("Cache-Control", "no-store");
            response.setHeader("X-Content-Type-Options", "nosniff");
            response.setHeader("Referrer-Policy", "no-referrer");
            int status = 200;
            Object result;
            try {
                result = dispatch(exchange);
                if (result == null) return null;
            } catch (Failure failure) {
                status = failure.status;
                result = Map.of("code", failure.code);
            } catch (RuntimeException error) {
                status = 503;
                result = Map.of("code", "CAPABILITY_UNAVAILABLE");
            }
            exchange.respond(status, "application/json", Json.bytes(result));
            return null;
        };
    }

    private Db03Actor authenticate(Db03Http exchange) {
        var headers = exchange.headers;
        String cookie = identity.cookieValue(exchange);
        String authorization = single(headers, "Authorization");
        if (authorization != null && cookie != null) throw Db03Access.unauthorized();
        if (cookie != null) identity.refresh(exchange, cookie);
        var actor = access.authenticate(authorization, cookie, single(headers, "X-Mira-Space"));
        String user = single(headers, "X-Mira-User");
        String tenant = single(headers, "X-Mira-Tenant");
        String epoch = single(headers, "X-Mira-Identity-Epoch");
        if ((user != null || tenant != null || epoch != null) && (!actor.actor().equals(user)
                || !actor.tenant().equals(tenant) || !Long.toString(actor.identityEpoch()).equals(epoch)))
            throw Db03Access.unauthorized();
        return actor;
    }

    private Object dispatch(Db03Http exchange) throws IOException {
        String path = exchange.request.getRequestURI();
        if (path.equals("/api/v1/profile") && "GET".equals(exchange.request.getMethod())
                && exchange.request.getQueryString() == null)
            return Map.of("schemaVersion", "DB03", "backend", Database.BACKEND);
        if (identity != null && "GET".equals(exchange.request.getMethod())) {
            if (!path.startsWith("/api/")) {
                var asset = Workbench.asset(web, path, exchange.request.getQueryString());
                exchange.response.setHeader("Content-Security-Policy", asset.policy());
                exchange.respond(200, asset.type(), asset.bytes());
                return null;
            }
            if (directory != null && path.startsWith("/api/enterprise/space-events/"))
                return directory.status(exchange, delivery.authenticate(exchange, "space", new byte[0]));
            if (path.equals("/api/oidc/callback")) {
                identity.callback(exchange);
                return null;
            }
            if (path.startsWith("/api/jobs/") && path.endsWith("/events") && path.length() > 17)
                return Db03Events.serve(exchange, path.substring(10, path.length() - 7),
                        () -> authenticate(exchange), routes.get("/api/v1/jobs/events"));
        }
        if (!"POST".equals(exchange.request.getMethod())) throw Failure.invisible();
        if (exchange.request.getQueryString() != null) throw Failure.invalid();
        var headers = exchange.headers;
        String type = single(headers, "Content-Type");
        if (identity != null && path.equals("/api/backchannel/logout")) {
            if (type == null || !type.split(";", 2)[0].strip().equals("application/x-www-form-urlencoded"))
                throw Failure.invalid();
            byte[] bytes = exchange.request.getInputStream().readNBytes(16385);
            if (bytes.length > 16384) throw Failure.invalid();
            return identity.backchannel(new String(bytes, StandardCharsets.UTF_8));
        }
        if (type == null || !"application/json".equalsIgnoreCase(type.split(";", 2)[0].strip()))
            throw Failure.invalid();
        com.fasterxml.jackson.databind.node.ObjectNode input;
        byte[] bytes;
        try {
            int limit = path.equals("/api/v1/jobs/upload") ? 15 * 1024 * 1024 : MAX_REQUEST;
            bytes = exchange.request.getInputStream().readNBytes(limit + 1);
            if (bytes.length > limit) throw Failure.invalid();
            input = Json.object(bytes);
        } catch (IOException error) {
            throw Failure.invalid();
        }
        if (access == null) throw Db03Access.unauthorized();
        if (a2a != null && (path.equals("/api/v1/a2a/inbound") || path.equals("/api/v1/a2a/callback")))
            return a2a.receive(delivery.authenticate(exchange, "a2a", bytes), path, input);
        if (directory != null && (path.equals("/api/enterprise/space-events")
                || path.equals("/api/v1/directory/events"))) {
            directory.receive(exchange, delivery.authenticate(exchange, "space", bytes), input);
            return null;
        }
        if (path.equals("/api/enterprise/events"))
            return authority.receive(delivery.authenticate(exchange, "identity", bytes), input);
        if (path.equals("/api/oidc"))
            return identity.begin(exchange, input, input.has("switch") ? authenticate(exchange) : null);
        if (path.equals("/api/logout")) return identity.logout(exchange, input);
        if (path.equals("/api/action")) {
            String action = DomainInput.choice(input, "action", "agent.save", "agent.delete");
            path = "/api/v1/agents/" + action.substring(6);
            input.remove("action");
        } else if (path.equals("/api/run")) path = "/api/v1/agents/trial";
        else if (path.equals("/api/jobs")) path = "/api/v1/jobs/submit";
        else if (path.equals("/api/v1/jobs/submit") || path.equals("/api/v1/agents/trial")
                || path.equals("/api/v1/agents/save") || path.equals("/api/v1/agents/delete"))
            throw Failure.invisible();
        if (enterprise != null && CALLBACKS.contains(path)) return enterprise.gateway(path, headers, input);
        if (path.equals("/api/v1/agents/trialReceipt") && routes.containsKey("/api/v1/agents/trial"))
            return trialEvents.confirm(authenticate(exchange), input);
        Handler handler = routes.get(path);
        boolean session = path.equals("/api/v1/session");
        if (!session && handler == null) throw Failure.invisible();
        Db03Actor actor = authenticate(exchange);
        boolean node = path.startsWith("/api/v1/runtime/")
                && Db03Runtime.NODE_OPERATIONS.contains(path.substring("/api/v1/runtime/".length()));
        if (actor.node() != node) throw Failure.forbidden();
        if (session) {
            Fields.shape(input);
            var view = new HashMap<String, Object>();
            view.put("tenant", actor.tenant());
            view.put("actor", actor.actor());
            view.put("space", actor.space());
            view.put("identityEpoch", actor.identityEpoch());
            view.put("node", actor.node());
            var permissions = new TreeSet<String>();
            for (var action : access.permissions(actor)) {
                if (identity.tenantChoice(actor, action)) permissions.add(action);
                int dot = action.indexOf('.');
                if (dot < 1 || !installed.contains(action.substring(0, dot))) continue;
                if (action.startsWith("spaces.mode") && directory == null) continue;
                permissions.add(action);
            }
            // These are alternate views of the caller's own readable tasks, never tenant inspection rights.
            Set<String> taskViews = Set.of("governance.search", "governance.trace", "notices.tasks");
            if (installed.contains("governance") && permissions.contains("jobs.read")) permissions.addAll(taskViews);
            else permissions.removeAll(taskViews);
            view.put("permissions", permissions);
            return view;
        }
        String accept = path.equals("/api/v1/agents/trial") ? single(headers, "Accept") : null;
        Object response = handler.handle(actor, path.substring("/api/v1/".length()).replace('/', '.'), input);
        if (response instanceof Db03Releases.TrialCall trial)
            return trialEvents.serve(exchange, accept, actor, trial);
        return response;
    }

    @Override
    public void close() {
        if (scheduler != null) scheduler.shutdownNow();
    }
}
