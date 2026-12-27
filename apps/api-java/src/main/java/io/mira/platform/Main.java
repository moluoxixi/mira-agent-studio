package io.mira.platform;

import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;

import io.mira.platform.knowledge.Products;

import java.io.IOException;
import java.net.InetSocketAddress;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.SQLException;
import java.util.Map;
import java.util.concurrent.Executors;

public final class Main {
    private static final int MAX_REQUEST = 32 * 1024;
    private Workbench workbench;
    private final Knowledge knowledge;
    private final NodeService node;
    private final JobFacts facts;
    private final Approvals approvals;
    private final Conversations conversations;
    private final Directory directory;
    private final Environments environments;

    Main(Deployment deployment, Database database, Products products) {
        this.knowledge = new Knowledge(deployment, database, products);
        this.directory = new Directory(deployment, database);
        this.environments = new Environments(deployment, database, knowledge);
        this.facts = new JobFacts(deployment, database, environments, knowledge);
        this.approvals = new Approvals(deployment, database, facts);
        this.conversations = new Conversations(deployment, database, facts, approvals::queue);
        Workspace workspace = new Workspace(deployment, database, facts);
        RuntimeJobs jobs = new RuntimeJobs(deployment, database, facts, approvals, workspace);
        this.node = new NodeService(deployment, database, facts, knowledge, jobs, workspace);
    }

    public static void main(String[] args) {
        try {
            start(System.getenv());
        } catch (Exception error) {
            // The JVM and database driver may include deployment values in exception text.
            System.err.println(
                    "MIRA_PLATFORM_START_FAILED Check configuration, installation, migrations and"
                            + " writer lock.");
            System.exit(1);
        }
    }

    private static Path absolute(String value) {
        if (value == null || !Path.of(value).isAbsolute()) throw Failure.invalid();
        return Path.of(value);
    }

    private static void start(Map<String, String> env) throws IOException, SQLException {
        Path root =
                absolute(
                        env.getOrDefault(
                                "MIRA_PLATFORM_ROOT", Path.of("").toAbsolutePath().toString()));
        Path profile = absolute(env.get("MIRA_PLATFORM_CONFIG"));
        if (Json.object(Files.readAllBytes(profile)).has("schemaVersion")) {
            Db03Application.start(root, absolute(env.get("MIRA_PLATFORM_DB")),
                    Db03Config.load(profile, env));
            return;
        }
        Deployment deployment = new Deployment(profile, env);
        int port = Integer.parseInt(env.getOrDefault("MIRA_PLATFORM_PORT", "4310"));
        Products products = new Products();
        Database database =
                Database.open(
                        root.resolve("platform/v1"),
                        absolute(env.get("MIRA_PLATFORM_DB")),
                        deployment,
                        products);
        try {
            Main app = new Main(deployment, database, products);
            if (env.containsKey("MIRA_AUTHORIZATION_CONFIG"))
                app.workbench =
                        new Workbench(
                                root,
                                absolute(env.get("MIRA_AUTHORIZATION_CONFIG")),
                                absolute(env.get("MIRA_PLATFORM_DB")),
                                deployment,
                                database,
                                app.facts,
                                app.approvals);
            HttpServer server = HttpServer.create(new InetSocketAddress("127.0.0.1", port), 64);
            server.createContext("/", app::handle);
            server.setExecutor(Executors.newVirtualThreadPerTaskExecutor());
            Runtime.getRuntime()
                    .addShutdownHook(
                            new Thread(
                                    () -> {
                                        server.stop(0);
                                        if (app.workbench != null) app.workbench.close();
                                        app.directory.close();
                                        products.close();
                                        try {
                                            database.close();
                                        } catch (IOException | SQLException e) {
                                            System.err.println(
                                                    "MIRA_PLATFORM_CLOSE_FAILED Check writer lock"
                                                            + " before restart.");
                                        }
                                    }));
            app.directory.start();
            server.start();
            System.out.println(
                    "MIRA_PLATFORM_READY http://127.0.0.1:" + server.getAddress().getPort());
        } catch (IOException | RuntimeException error) {
            database.close();
            products.close();
            throw error;
        }
    }

    void handle(HttpExchange exchange) throws IOException {
        try (exchange) {
            exchange.getResponseHeaders().set("Cache-Control", "no-store");
            exchange.getResponseHeaders().set("X-Content-Type-Options", "nosniff");
            exchange.getResponseHeaders().set("Referrer-Policy", "no-referrer");
            exchange.getResponseHeaders()
                    .set(
                            "Content-Security-Policy",
                            "default-src 'self'; object-src 'none'; frame-ancestors 'none';"
                                    + " base-uri 'none'; form-action 'none'");
            String path = exchange.getRequestURI().getRawPath();
            int status = 200;
            Object result;
            try {
                if (path.equals("/api/v1/profile") && "GET".equals(exchange.getRequestMethod())
                        && exchange.getRequestURI().getRawQuery() == null) {
                    result = Map.of("schemaVersion", "legacy", "backend", "java");
                } else if (workbench != null && !path.startsWith("/api/v1/")) {
                    result = workbench.dispatch(exchange, path);
                    if (result == null) return;
                } else if (workbench != null && !path.startsWith("/api/v1/runtime/")) {
                    result =
                            workbench.bind(
                                    exchange, path, () -> dispatch(exchange, path, "Session"));
                } else result = dispatch(exchange, path, null);
            } catch (Failure failure) {
                status = failure.status;
                result = Map.of("code", failure.code);
            } catch (RuntimeException error) {
                status = 503;
                result = Map.of("code", "CAPABILITY_UNAVAILABLE");
            }
            respond(exchange, status, "application/json", Json.bytes(result));
        }
    }

    private Object dispatch(HttpExchange request, String path, String session) {
        if (!request.getRequestMethod().equals("POST")) throw Failure.invisible();
        if (!path.equals("/api/v1/session")
                && !path.matches(
                        "/api/v1/(knowledge|directory|environments|conversations|approvals|runtime)/[^/]+"))
            throw Failure.invisible();
        var headers = request.getRequestHeaders();
        if (session == null
                && (headers.get("Authorization") == null
                        || headers.get("Authorization").size() != 1))
            throw new Failure(401, "UNAUTHENTICATED");
        String auth = session == null ? headers.getFirst("Authorization") : session;
        if (request.getRequestURI().getRawQuery() != null) throw Failure.invalid();
        String type = headers.getFirst("Content-Type");
        if (type == null || !"application/json".equalsIgnoreCase(type.split(";", 2)[0].strip()))
            throw Failure.invalid();
        try {
            byte[] bytes = request.getRequestBody().readNBytes(MAX_REQUEST + 1);
            if (bytes.length > MAX_REQUEST) throw Failure.invalid();
            var input = Json.object(bytes);
            if (path.equals("/api/v1/session")) return knowledge.session(auth, input);
            String op = path.substring(path.lastIndexOf('/') + 1);
            if (!op.matches("[a-z]+") || op.equals("session")) throw Failure.invalid();
            if (path.startsWith("/api/v1/directory/")) return directory.handle(auth, op, input);
            if (path.startsWith("/api/v1/environments/"))
                return environments.handle(auth, op, input);
            if (path.startsWith("/api/v1/runtime/")) return node.handle(auth, op, input);
            if (path.startsWith("/api/v1/conversations/")
                    && (op.equals("answer") || op.equals("check")))
                return node.answer(auth, input, op.equals("check"));
            if (path.startsWith("/api/v1/conversations/"))
                return conversations.handle(auth, op, input);
            if (path.startsWith("/api/v1/approvals/")) return approvals.handle(auth, op, input);
            return knowledge.handle(auth, op, input);
        } catch (IOException e) {
            throw Failure.invalid();
        }
    }

    static void respond(HttpExchange exchange, int status, String type, byte[] body)
            throws IOException {
        exchange.getResponseHeaders().set("Content-Type", type + "; charset=utf-8");
        exchange.sendResponseHeaders(status, body.length);
        exchange.getResponseBody().write(body);
    }
}
