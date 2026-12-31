package io.mira.platform.core;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Json;

import javax.crypto.Cipher;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;

import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.HexFormat;
import java.util.TreeMap;

public final class Secrets {
    private static final SecureRandom RANDOM = new SecureRandom();
    private static final int IV_SIZE = 12;
    private final SecretKeySpec key;

    Secrets(String hex) {
        key = new SecretKeySpec(HexFormat.of().parseHex(hex), "AES");
    }

    public static Object canonical(JsonNode node) {
        if (node.isObject()) {
            var sorted = new TreeMap<String, Object>();
            node.properties().forEach(e -> sorted.put(e.getKey(), canonical(e.getValue())));
            return sorted;
        }
        if (node.isArray()) {
            var items = new ArrayList<>();
            node.forEach(value -> items.add(canonical(value)));
            return items;
        }
        return node;
    }

    public static String digest(JsonNode input) {
        return Secrets.hash(Json.bytes(canonical(input)));
    }

    public static String hash(String... values) {
        return hash(String.join("\n", values).getBytes(StandardCharsets.UTF_8));
    }

    public static String hash(byte[] bytes) {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(bytes));
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException(e);
        }
    }

    private Cipher cipher(int mode, byte[] iv, String aad) throws GeneralSecurityException {
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(mode, key, new GCMParameterSpec(128, iv));
        cipher.updateAAD(aad.getBytes(StandardCharsets.UTF_8));
        return cipher;
    }

    public byte[] seal(String aad, byte[] value) {
        byte[] iv = new byte[IV_SIZE];
        RANDOM.nextBytes(iv);
        try {
            byte[] ciphertext = cipher(Cipher.ENCRYPT_MODE, iv, aad).doFinal(value);
            return ByteBuffer.allocate(IV_SIZE + ciphertext.length).put(iv).put(ciphertext).array();
        } catch (GeneralSecurityException e) {
            throw Failure.unavailable();
        }
    }

    public ObjectNode open(String aad, byte[] data, String digest) {
        if (data == null || data.length <= IV_SIZE + 16) throw Failure.unavailable();
        byte[] iv = new byte[IV_SIZE];
        System.arraycopy(data, 0, iv, 0, IV_SIZE);
        try {
            byte[] plain =
                    cipher(Cipher.DECRYPT_MODE, iv, aad)
                            .doFinal(data, IV_SIZE, data.length - IV_SIZE);
            if (!hash(plain).equals(digest)) throw Failure.unavailable();
            return Json.object(plain);
        } catch (GeneralSecurityException | IOException e) {
            throw Failure.unavailable();
        }
    }
}
