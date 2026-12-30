package io.mira.platform;

import static io.mira.platform.Db03Http.single;

import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Fields;
import io.mira.platform.protocol.Json;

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
    private final Map<String, Db03Http.Handler> routes = new HashMap<>();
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
    private final Workbench workbench;

    Db03Server(Database db, Db03Config config, Path web) {
        var domains = config.capabilities();
        if (!domains.contains("access")) {
            if (domains.size() > 1) throw Failure.invalid();
            access = null;
            identity = null;
            workbench = null;
            delivery = null;
            authority = null;
            directory = null;
            enterprise = null;
            a2a = null;
            return;
        }
        access = new Db03Access(db, config);
        workbench = new Workbench(web);
        identity = new Db03Identity(db, access);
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
        if (domains.contains("onboarding")) {
            if (enterprise == null) throw Failure.invalid();
            register(Db03Onboarding.ROUTES, new Db03Onboarding(db, access, enterprise)::handle);
        }
        if (domains.contains("runtime") && !domains.contains("budget")) throw Failure.invalid();
        var runtime = domains.contains("runtime") ? new Db03Runtime(db, access, budget) : null;
        if (runtime != null) register(Db03Runtime.ROUTES, runtime::handle);
        a2a = Db03Business.register(db, access, budget, enterprise, runtime, this::register, ticks::add);
    }

    private void register(Map<String, Set<String>> paths, Db03Http.Handler handler) {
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
        if ("/api/v1/profile".equals(path) && "GET".equals(exchange.request.getMethod())
                && exchange.request.getQueryString() == null)
            return Map.of("schemaVersion", "DB03", "backend", Db03Config.BACKEND);
        if (identity != null && "GET".equals(exchange.request.getMethod())) {
            if (!path.startsWith("/api/")) {
                var asset = workbench.asset(path, exchange.request.getQueryString());
                exchange.response.setHeader("Content-Security-Policy", asset.policy());
                if (asset.immutable())
                    exchange.response.setHeader("Cache-Control", "public, max-age=31536000, immutable");
                exchange.respond(200, asset.type(), asset.bytes());
                return null;
            }
            if (directory != null && path.startsWith("/api/enterprise/space-events/"))
                return directory.status(exchange, delivery.authenticate(exchange, "space", new byte[0]));
            if ("/api/oidc/callback".equals(path)) {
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
        if (identity != null && "/api/backchannel/logout".equals(path)) {
            if (type == null || !"application/x-www-form-urlencoded".equals(type.split(";", 2)[0].strip()))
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
            int limit = "/api/v1/jobs/upload".equals(path) ? 15 * 1024 * 1024 : MAX_REQUEST;
            bytes = exchange.request.getInputStream().readNBytes(limit + 1);
            if (bytes.length > limit) throw Failure.invalid();
            input = Json.object(bytes);
        } catch (IOException error) {
            throw Failure.invalid();
        }
        if (access == null) throw Db03Access.unauthorized();
        if (a2a != null && ("/api/v1/a2a/inbound".equals(path) || "/api/v1/a2a/callback".equals(path)))
            return a2a.receive(delivery.authenticate(exchange, "a2a", bytes), path, input);
        if (directory != null && ("/api/enterprise/space-events".equals(path)
                || "/api/v1/directory/events".equals(path))) {
            directory.receive(exchange, delivery.authenticate(exchange, "space", bytes), input);
            return null;
        }
        if ("/api/enterprise/events".equals(path))
            return authority.receive(delivery.authenticate(exchange, "identity", bytes), input);
        if ("/api/oidc".equals(path))
            return identity.begin(exchange, input, input.has("switch") ? authenticate(exchange) : null);
        if ("/api/logout".equals(path)) return identity.logout(exchange, input);
        if ("/api/action".equals(path)) {
            String action = Fields.choice(input, "action", "agent.save", "agent.delete");
            path = "/api/v1/agents/" + action.substring(6);
            input.remove("action");
        } else if ("/api/run".equals(path)) path = "/api/v1/agents/trial";
        else if ("/api/jobs".equals(path)) path = "/api/v1/jobs/submit";
        else if ("/api/v1/jobs/submit".equals(path) || "/api/v1/agents/trial".equals(path)
                || "/api/v1/agents/save".equals(path) || "/api/v1/agents/delete".equals(path))
            throw Failure.invisible();
        if (enterprise != null && CALLBACKS.contains(path)) return enterprise.gateway(path, headers, input);
        if ("/api/v1/agents/trialReceipt".equals(path) && routes.containsKey("/api/v1/agents/trial"))
            return trialEvents.confirm(authenticate(exchange), input);
        Db03Http.Handler handler = routes.get(path);
        boolean session = "/api/v1/session".equals(path);
        if (!session && handler == null) throw Failure.invisible();
        Db03Actor actor;
        try {
            actor = authenticate(exchange);
        } catch (Failure failure) {
            if (session && failure.status == 401) identity.loginHint(exchange);
            throw failure;
        }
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
        String accept = "/api/v1/agents/trial".equals(path) ? single(headers, "Accept") : null;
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
