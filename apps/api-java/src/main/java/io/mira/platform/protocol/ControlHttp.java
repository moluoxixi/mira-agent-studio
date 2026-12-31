package io.mira.platform.protocol;

import com.fasterxml.jackson.databind.JsonNode;
import com.sun.net.httpserver.Headers;

import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;

import java.io.IOException;
import java.net.URI;
import java.util.Collections;

/** Keep duplicate header values and the original path/query for the shared delivery protocol. */
public final class ControlHttp {
    public final HttpServletRequest request;
    public final HttpServletResponse response;
    public final Headers headers = new Headers();

    public ControlHttp(HttpServletRequest request, HttpServletResponse response) {
        this.request = request;
        this.response = response;
        for (String name : Collections.list(request.getHeaderNames())) {
            headers.put(name, Collections.list(request.getHeaders(name)));
        }
    }

    @FunctionalInterface
    public interface Handler {
        Object handle(Actor actor, String operation, JsonNode input);
    }

    public static String single(Headers headers, String name) {
        var values = headers.get(name);
        if (values == null) return null;
        if (values.size() != 1) throw Failure.invalid();
        return values.getFirst();
    }

    public String target() {
        String query = request.getQueryString();
        return URI.create(request.getRequestURI() + (query == null ? "" : "?" + query)).toASCIIString();
    }

    public void respond(int status, String type, byte[] body) throws IOException {
        response.setStatus(status);
        response.setContentType(type + "; charset=utf-8");
        response.setContentLength(body.length);
        response.getOutputStream().write(body);
    }
}
