package io.mira.platform;

import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.channels.FileChannel;
import java.nio.channels.FileLock;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;
import java.nio.file.attribute.BasicFileAttributes;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;

/** An OS lease fences live processes. The marker also excludes offline recovery and other backends. */
final class Db03Lease implements AutoCloseable {
    private static final Set<Path> LOCAL = ConcurrentHashMap.newKeySet();
    final Path database;
    private final Path sidecar;
    private final Path marker;
    private final FileLock lock;
    private final Object sidecarKey;
    private final Object markerKey;
    private final String owner;
    private Object databaseKey;

    static Path realFile(Path database) throws IOException {
        var parent = database.getParent();
        if (parent == null || !Files.isDirectory(parent))
            throw new IOException("Database file required");
        return parent.toRealPath().resolve(database.getFileName());
    }

    static Db03Lease acquire(Path path) throws IOException {
        var sidecar = path.resolveSibling(path.getFileName() + ".java-lease");
        if (!LOCAL.add(sidecar)) throw new IOException("Writer busy");
        try {
            if (Files.exists(path, LinkOption.NOFOLLOW_LINKS)) identity(path);
            if (Files.exists(sidecar, LinkOption.NOFOLLOW_LINKS)) identity(sidecar);
            var channel = FileChannel.open(sidecar, StandardOpenOption.CREATE, StandardOpenOption.READ,
                    StandardOpenOption.WRITE, LinkOption.NOFOLLOW_LINKS);
            try {
                return new Db03Lease(path, sidecar, channel);
            } catch (IOException | RuntimeException | Error failure) {
                try (channel) {
                    throw failure;
                }
            }
        } catch (IOException | RuntimeException | Error failure) {
            LOCAL.remove(sidecar);
            throw failure;
        }
    }

    private Db03Lease(Path database, Path sidecar, FileChannel channel) throws IOException {
        this.database = database;
        this.sidecar = sidecar;
        marker = database.resolveSibling(database.getFileName() + ".writer");
        lock = channel.tryLock();
        if (lock == null) throw new IOException("Writer busy");
        sidecarKey = identity(sidecar);
        boolean exists = Files.exists(marker, LinkOption.NOFOLLOW_LINKS);
        if (channel.size() == 0) {
            if (exists) throw new IOException("Unknown writer");
            owner = "java:" + UUID.randomUUID();
            var bytes = StandardCharsets.US_ASCII.encode(owner);
            while (bytes.hasRemaining()) channel.write(bytes);
            channel.force(true);
        } else {
            if (channel.size() != 41) throw new IOException("Invalid writer lease");
            var bytes = ByteBuffer.allocate(41);
            while (bytes.hasRemaining()) if (channel.read(bytes) < 0) throw new IOException("Invalid writer lease");
            owner = StandardCharsets.US_ASCII.decode(bytes.flip()).toString();
            if (!owner.matches("java:[0-9a-f-]{36}")) throw new IOException("Invalid writer lease");
        }
        if (!exists) Files.writeString(marker, owner, StandardOpenOption.CREATE_NEW);
        markerKey = identity(marker);
        checkMarker();
    }

    private static Object identity(Path file) throws IOException {
        var attributes = Files.readAttributes(file, BasicFileAttributes.class, LinkOption.NOFOLLOW_LINKS);
        if (!attributes.isRegularFile() || attributes.fileKey() == null
                || file.getFileSystem().supportedFileAttributeViews().contains("unix")
                && ((Number) Files.getAttribute(file, "unix:nlink", LinkOption.NOFOLLOW_LINKS)).longValue() != 1)
            throw new IOException("Invalid writer object");
        return attributes.fileKey();
    }

    private void checkMarker() throws IOException {
        if (!lock.isValid() || !sidecarKey.equals(identity(sidecar)) || !markerKey.equals(identity(marker))
                || Files.size(marker) != owner.length() || !owner.equals(Files.readString(marker)))
            throw new IOException("Writer changed");
    }

    void bind() throws IOException {
        databaseKey = identity(database);
        verify();
    }

    void verify() throws IOException {
        checkMarker();
        if (!identity(database).equals(databaseKey)) throw new IOException("Database changed");
    }

    @Override
    public void close() throws IOException {
        var channel = lock.channel();
        try (channel) {
            checkMarker();
            Files.delete(marker);
        } finally {
            LOCAL.remove(sidecar);
        }
    }
}
