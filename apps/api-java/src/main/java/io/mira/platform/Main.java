package io.mira.platform;

import io.mira.platform.core.ControlConfig;
import io.mira.platform.http.ControlApplication;
import io.mira.platform.protocol.Failure;

import java.io.IOException;
import java.nio.file.Path;
import java.util.Map;

public final class Main {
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

    private static void start(Map<String, String> env) throws IOException {
        Path root =
                absolute(
                        env.getOrDefault(
                                "MIRA_PLATFORM_ROOT", Path.of("").toAbsolutePath().toString()));
        Path profile = absolute(env.get("MIRA_PLATFORM_CONFIG"));
        ControlApplication.start(
                root, absolute(env.get("MIRA_PLATFORM_DB")), ControlConfig.load(profile, env));
    }
}
