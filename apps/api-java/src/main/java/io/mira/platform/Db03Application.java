package io.mira.platform;

import io.mira.platform.protocol.Failure;

import org.springframework.boot.Banner;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.WebApplicationType;
import org.springframework.boot.web.embedded.tomcat.TomcatServletWebServerFactory;
import org.springframework.boot.web.servlet.ServletRegistrationBean;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.core.task.SimpleAsyncTaskExecutor;
import org.springframework.web.context.WebApplicationContext;
import org.springframework.web.servlet.DispatcherServlet;
import org.springframework.web.servlet.config.annotation.AsyncSupportConfigurer;
import org.springframework.web.servlet.config.annotation.EnableWebMvc;
import org.springframework.web.servlet.config.annotation.WebMvcConfigurer;

import java.io.IOException;
import java.net.InetAddress;
import java.nio.file.Path;
import java.sql.SQLException;

@Configuration(proxyBeanMethods = false)
@EnableWebMvc
class Db03Application implements WebMvcConfigurer {
    private final SimpleAsyncTaskExecutor workers = new SimpleAsyncTaskExecutor("mira-http-");
    record Installation(Path root, Path file, Db03Config config) {}

    static void start(Path root, Path file, Db03Config config) {
        var boot = new SpringApplication(Db03Application.class);
        boot.setWebApplicationType(WebApplicationType.SERVLET);
        boot.setBannerMode(Banner.Mode.OFF);
        boot.setLogStartupInfo(false);
        boot.addInitializers(context -> context.getBeanFactory().registerSingleton(
                "installation", new Installation(root, file, config)));
        boot.run();
    }

    @Bean(destroyMethod = "close")
    Database database(Installation installation) throws IOException, SQLException {
        return Database.open(installation.root().resolve("platform/v1"),
                installation.file(), installation.config());
    }

    @Bean(destroyMethod = "close")
    Db03Server server(Installation installation, Database db) throws IOException {
        return new Db03Server(db, installation.config(), installation.root().resolve("apps/web/dist"));
    }

    @Bean
    TomcatServletWebServerFactory webServerFactory(Installation installation) throws IOException {
        int port = Integer.parseInt(installation.config().environment().getOrDefault("MIRA_PLATFORM_PORT", "4310"));
        if (port < 0 || port > 65535) throw Failure.invalid();
        var factory = new TomcatServletWebServerFactory(port);
        factory.setAddress(InetAddress.getByName("127.0.0.1"));
        return factory;
    }

    @Bean
    ServletRegistrationBean<DispatcherServlet> mvc(WebApplicationContext context) {
        var mvc = new ServletRegistrationBean<>(new DispatcherServlet(context), "/");
        mvc.setAsyncSupported(true);
        mvc.setLoadOnStartup(1);
        return mvc;
    }

    @Bean(destroyMethod = "close")
    SimpleAsyncTaskExecutor workers() {
        return workers;
    }

    @Override
    public void configureAsyncSupport(AsyncSupportConfigurer configurer) {
        workers.setVirtualThreads(true);
        workers.setTaskTerminationTimeout(1_000);
        workers.setCancelRemainingTasksOnClose(true);
        configurer.setTaskExecutor(workers);
        // Job event streams stay open until a terminal page, access loss or disconnect.
        configurer.setDefaultTimeout(0);
    }
}
