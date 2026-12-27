package io.mira.platform;

import com.fasterxml.jackson.databind.JsonNode;
import com.sun.net.httpserver.Headers;

import io.mira.platform.protocol.Failure;

import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;

import java.io.IOException;
import java.net.URI;
import java.util.Collections;

/** Keep duplicate header values and the original path/query for the shared delivery protocol. */
final class Db03Http {
    final HttpServletRequest request;
    final HttpServletResponse response;
    final Headers headers = new Headers();

    Db03Http(HttpServletRequest request, HttpServletResponse response) {
        this.request = request;
        this.response = response;
        for (String name : Collections.list(request.getHeaderNames())) {
            headers.put(name, Collections.list(request.getHeaders(name)));
        }
    }

    @FunctionalInterface
    interface Handler {
        Object handle(Db03Actor actor, String operation, JsonNode input);
    }

    static String single(Headers headers, String name) {
        var values = headers.get(name);
        if (values == null) return null;
        if (values.size() != 1) throw Failure.invalid();
        return values.getFirst();
    }

    String target() {
        String query = request.getQueryString();
        return URI.create(request.getRequestURI() + (query == null ? "" : "?" + query)).toASCIIString();
    }

    void respond(int status, String type, byte[] body) throws IOException {
        response.setStatus(status);
        response.setContentType(type + "; charset=utf-8");
        response.setContentLength(body.length);
        response.getOutputStream().write(body);
    }
}
