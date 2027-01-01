package io.mira.platform.core;

import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Fields;

import java.sql.ResultSet;
import java.sql.SQLException;
import java.util.List;

/** Only generated stores bind parameters. Installation, transactions and other stores stay out. */
public interface BoundStatements {
    <T> T readBound(String name, String signature, Decoder<T> decoder, Object... values);

    <T> List<T> listBound(String name, String signature, Decoder<T> decoder, Object... values);

    int writeBound(String name, String signature, Object... values);

    @FunctionalInterface
    interface Decoder<T> {
        T read(Projection projection) throws SQLException;
    }

    final class Projection {
        private final ResultSet row;

        Projection(ResultSet row) {
            this.row = row;
        }

        public String optionalText(int index) throws SQLException {
            Object value = row.getObject(index);
            if (value == null || value instanceof String) return (String) value;
            throw Failure.unavailable();
        }

        public String text(int index) throws SQLException {
            String value = optionalText(index);
            if (value == null) throw Failure.unavailable();
            return value;
        }

        public byte[] optionalBytes(int index) throws SQLException {
            Object value = row.getObject(index);
            if (value == null || value instanceof byte[]) return (byte[]) value;
            throw Failure.unavailable();
        }

        public byte[] bytes(int index) throws SQLException {
            byte[] value = optionalBytes(index);
            if (value == null) throw Failure.unavailable();
            return value;
        }

        public Long optionalInteger(int index) throws SQLException {
            Object value = row.getObject(index);
            if (value == null) return null;
            if (safeInteger(value)) return ((Number) value).longValue();
            throw Failure.unavailable();
        }

        public long integer(int index) throws SQLException {
            Long value = optionalInteger(index);
            if (value == null) throw Failure.unavailable();
            return value;
        }
    }

    static boolean safeInteger(Object value) {
        if (value instanceof Integer) return true;
        return value instanceof Long n && n >= -Fields.MAX_SAFE_INTEGER && n <= Fields.MAX_SAFE_INTEGER;
    }
}
