package io.mira.platform.protocol;

import com.fasterxml.jackson.databind.node.ObjectNode;

import java.io.IOException;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.net.http.HttpTimeoutException;
import java.nio.ByteBuffer;
import java.util.List;
import java.util.concurrent.CompletionStage;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.Flow;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;

/** JSON response limit applies to the entire body, including slow or chunked replies. */
public final class BoundedJson {
    private static final int MAX_BYTES = 1_048_576;

    private BoundedJson() {}

    public static ObjectNode send(HttpClient client, HttpRequest request, int timeoutMs) {
        return send(client, request, timeoutMs, false);
    }

    public static ObjectNode sendIdentity(HttpClient client, HttpRequest request, int timeoutMs) {
        try {
            return send(client, request, timeoutMs, true);
        } catch (Failure failure) {
            if (failure.status == 403) throw failure;
            throw Failure.unavailable();
        }
    }

    private static ObjectNode send(
            HttpClient client, HttpRequest request, int timeoutMs, boolean identity) {
        var pending =
                client.sendAsync(
                        request,
                        info -> {
                            int code = info.statusCode();
                            if (identity && (code == 401 || code == 403)) throw Failure.forbidden();
                            if (identity && code != 200) throw Failure.unavailable();
                            if (code < 200 || code >= 300) throw Failure.fromUpstream(code);
                            return new LimitedBody();
                        });
        try {
            // The deadline covers both receipt of headers and the entire response body.
            byte[] bytes = pending.get(timeoutMs, TimeUnit.MILLISECONDS).body();
            return Json.object(bytes);
        } catch (TimeoutException e) {
            pending.cancel(true);
            throw Failure.fromUpstream(504);
        } catch (InterruptedException e) {
            pending.cancel(true);
            Thread.currentThread().interrupt();
            throw Failure.unavailable();
        } catch (ExecutionException e) {
            for (Throwable cause = e.getCause(); cause != null; cause = cause.getCause()) {
                if (cause instanceof Failure failure) throw failure;
                if (cause instanceof HttpTimeoutException) throw Failure.fromUpstream(504);
            }
            throw Failure.unavailable();
        } catch (IOException e) {
            throw Failure.malformed();
        }
    }

    private static final class LimitedBody implements HttpResponse.BodySubscriber<byte[]> {
        private final HttpResponse.BodySubscriber<byte[]> downstream =
                HttpResponse.BodySubscribers.ofByteArray();
        private int remaining = MAX_BYTES;
        private Flow.Subscription subscription;

        @Override
        public void onSubscribe(Flow.Subscription subscription) {
            this.subscription = subscription;
            downstream.onSubscribe(subscription);
        }

        @Override
        public void onNext(List<ByteBuffer> buffers) {
            for (ByteBuffer buffer : buffers) {
                remaining -= buffer.remaining();
                if (remaining < 0) {
                    downstream.onError(Failure.malformed());
                    subscription.cancel();
                    return;
                }
            }
            downstream.onNext(buffers);
        }

        @Override
        public CompletionStage<byte[]> getBody() {
            return downstream.getBody();
        }

        @Override
        public void onError(Throwable error) {
            downstream.onError(error);
        }

        @Override
        public void onComplete() {
            downstream.onComplete();
        }
    }
}
