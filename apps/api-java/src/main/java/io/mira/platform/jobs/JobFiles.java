package io.mira.platform.jobs;

import static io.mira.platform.protocol.DomainInput.changed;
import static io.mira.platform.protocol.DomainInput.found;
import static io.mira.platform.protocol.DomainInput.object;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import io.mira.platform.access.Access;
import io.mira.platform.assets.PlainText;
import io.mira.platform.core.Database;
import io.mira.platform.core.Secrets;
import io.mira.platform.projection.Projections;
import io.mira.platform.protocol.Actor;
import io.mira.platform.protocol.DomainInput;
import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Fields;

import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.Base64;
import java.util.List;
import java.util.Locale;
import java.util.Objects;
import java.util.Set;

final class JobFiles {
    private final JobsStore jobsStore;
    private static final String JOBS_UPLOAD = "jobs.upload";
    private static final int CONTEXT_LIMIT = 120000;
    private static final int LIMIT = 10 * 1024 * 1024;
    private static final int BLOCK = 384 * 1024;
    private static final Set<String> TEXT = Set.of("txt", "md", "csv", "tsv", "json", "log");
    private final Database db;
    private final Access access;

    JobFiles(Database db, Access access) {
        this.db = db;
        this.jobsStore = new JobsStore(this.db);
        this.access = access;
    }

    private static byte[] decode(String raw) {
        try {
            byte[] bytes = Base64.getDecoder().decode(raw);
            if (!Base64.getEncoder().encodeToString(bytes).equals(raw)) throw Failure.invalid();
            return bytes;
        } catch (IllegalArgumentException e) {
            throw Failure.invalid();
        }
    }

    private static byte[] chunks(JsonNode input) {
        var bytes = new ByteArrayOutputStream();
        for (var chunk : Fields.list(input, "chunks", 32)) {
            if (!chunk.isTextual()) throw Failure.invalid();
            var value = decode(chunk.textValue());
            if (value.length == 0 || value.length > BLOCK || bytes.size() + value.length > LIMIT)
                throw new Failure(413, "FILE_SIZE");
            bytes.writeBytes(value);
        }
        return bytes.toByteArray();
    }

    Object upload(Actor a, JsonNode in) {
        Fields.only(in, "requestId", "name", "mediaType", "data", "chunks", "extracted");
        if (in.has("chunks") == in.has("data")) throw Failure.invalid();
        byte[] bytes = in.has("chunks") ? chunks(in) : decode(Fields.string(in, "data"));
        String extracted = in.has("extracted") ? DomainInput.text(in, "extracted", 100000) : null;
        return upload(a, Fields.string(in, "name"), Fields.string(in, "mediaType"), bytes, extracted);
    }

    private long epoch(Actor a) {
        return a.space() == null ? a.identityEpoch() : access.member(a, a.space());
    }

    private ObjectNode upload(Actor a, String name, String type, byte[] bytes, String extracted) {
        access.require(a, JOBS_UPLOAD);
        if (bytes.length == 0 || bytes.length > LIMIT) throw new Failure(413, "FILE_SIZE");
        if (!name.matches("[^/\\\\:\\p{Cntrl}]{1,200}") || name.startsWith(".") || !name.equals(name.strip())
                || !type.matches("[a-zA-Z0-9+.-]+/[a-zA-Z0-9+.-]{1,128}")) throw Failure.invalid();
        String ext = name.substring(name.lastIndexOf('.') + 1).toLowerCase(Locale.ROOT);
        if (!TEXT.contains(ext) && !Set.of("pdf", "xlsx", "docx").contains(ext)) throw Failure.invalid();
        var meta = object().put("fileId", Database.id()).put("name", name).put("mediaType", type)
                .put("digest", Secrets.hash(bytes)).put("size", bytes.length);
        var data = meta.deepCopy();
        var chunks = data.putArray("chunks");
        for (int start = 0; start < bytes.length; start += BLOCK) {
            chunks.add(Base64.getEncoder().encodeToString(Arrays.copyOfRange(bytes, start, Math.min(bytes.length, start + BLOCK))));
        }
        if (TEXT.contains(ext)) {
            String value = new String(bytes, StandardCharsets.UTF_8);
            if (!Arrays.equals(bytes, value.getBytes(StandardCharsets.UTF_8)) || value.indexOf('\0') >= 0
                    || extracted != null && !extracted.equals(value)) throw Failure.invalid();
            if (!value.isBlank() && value.length() <= 100000) data.put("text", value);
        } else if (extracted != null) {
            boolean pdf = "pdf".equals(ext);
            if (pdf && !"%PDF-".equals(new String(bytes, 0, Math.min(5, bytes.length), StandardCharsets.US_ASCII))
                    || !pdf && (bytes.length < 4 || bytes[0] != 'P' || bytes[1] != 'K')) throw Failure.invalid();
            data.put("text", extracted);
        }
        changed(
                jobsStore.write(
                        new JobsStore.JobUpload(
                                a.tenant(),
                                meta.path("fileId").asText(),
                                a.actor(),
                                a.space(),
                                epoch(a),
                                type,
                                bytes.length,
                                meta.path("digest").asText(),
                                access.putContent(a, "file", data),
                                System.currentTimeMillis())));
        return meta;
    }

    private JobsStore.JobFileView permitted(Actor a, String id) {
        JobsStore.JobFileView row = found(jobsStore.read(new JobsStore.JobFile(a.tenant(), id)));
        if (!a.actor().equals(row.actor())
                || !Objects.equals(a.space(), row.space_id())
                || epoch(a) != row.membership_epoch()) throw Failure.invisible();
        return row;
    }

    ObjectNode file(Actor a, String id, boolean download) {
        access.require(a, download ? "jobs.download" : JOBS_UPLOAD);
        var row = permitted(a, id);
        var data = access.content(a, "file", row.content_id());
        if (!row.digest().equals(Secrets.hash(chunks(data)))) throw Failure.unavailable();
        data.remove("text");
        if (!download) data.remove("chunks");
        return data;
    }

    void attach(Actor a, String job, String id, int ordinal) {
        access.require(a, JOBS_UPLOAD);
        var row = permitted(a, id);
        changed(
                jobsStore.write(
                        new JobsStore.JobAttach(a.tenant(), job, id, ordinal, row.digest())));
    }

    ObjectNode material(Actor a, String id) {
        access.require(a, "jobs.download");
        var row = permitted(a, id);
        var data = access.content(a, "file", row.content_id());
        if (!row.digest().equals(Secrets.hash(chunks(data)))) throw Failure.unavailable();
        data.remove("chunks");
        return data;
    }

    String context(Actor a, String job) {
        return context(a, jobsStore.list(new JobsStore.JobFiles(a.tenant(), job)));
    }

    ObjectNode remaining(
            Actor a, List<Projections.IntakeLinesView> lines, int slots, long inputBytes) {
        String text = context(a, lines);
        int characters = CONTEXT_LIMIT - text.length();
        long bytes = inputBytes - text.getBytes(StandardCharsets.UTF_8).length;
        // Even the smallest workbench document needs a name (a.md), text and separators.
        if (Math.min(characters, bytes) < (slots - lines.size()) * 8L) throw new Failure(422, "CONTEXT_LIMIT");
        return object().put("contextRemaining", characters).put("modelRemainingBytes", bytes);
    }

    record Source(String name, String text) {}

    Source source(Actor a, Projections.Attachment file) {
        access.require(a, JOBS_UPLOAD);
        var row = permitted(a, file.file_id());
        if (!file.digest().equals(row.digest())) throw Failure.forbidden();
        var data = access.content(a, "file", row.content_id());
        if (!file.file_id().equals(data.path("fileId").textValue())
                || !row.digest().equals(data.path("digest").textValue())
                || row.size_bytes() != data.path("size").longValue()) throw Failure.unavailable();
        if (!data.hasNonNull("text")) throw new Failure(422, "TEXT_REQUIRED");
        return new Source(PlainText.require(data.path("name").asText(), 200),
                PlainText.require(data.path("text").asText(), 100000));
    }

    private String context(Actor a, List<? extends Projections.Attachment> files) {
        var input = new StringBuilder();
        for (var file : files) {
            var source = source(a, file);
            input.append("\n\n").append(source.name()).append('\n').append(source.text());
            if (input.length() > CONTEXT_LIMIT) throw new Failure(422, "CONTEXT_LIMIT");
        }
        return input.toString();
    }
}
