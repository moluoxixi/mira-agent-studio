package io.mira.platform;

import com.fasterxml.jackson.databind.node.ObjectNode;

import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.HexFormat;

import javax.crypto.Cipher;
import javax.crypto.Mac;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;

final class Secrets {
    private static final SecureRandom RANDOM = new SecureRandom();
    private static final int IV_SIZE = 12;
    private final SecretKeySpec key;

    Secrets(String hex) {
        key = new SecretKeySpec(HexFormat.of().parseHex(hex), "AES");
    }

    static String hash(String... values) {
        return hash(String.join("\n", values).getBytes(StandardCharsets.UTF_8));
    }

    static String hash(byte[] bytes) {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(bytes));
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException(e);
        }
    }

    String confirmation(Deployment.Actor actor, Deployment.Source source, long revision) {
        String scope =
                String.join(
                        "\n",
                        "kb-probe-v1",
                        actor.tenant(),
                        actor.team(),
                        actor.actor(),
                        source.id(),
                        Long.toString(revision),
                        source.receiverKey());
        return sign(scope);
    }

    String credentialTag(Deployment.Source source) {
        return "@" + sign("kb-credential-v1\n" + source.credentialHash());
    }

    private String sign(String scope) {
        try {
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(key.getEncoded(), "HmacSHA256"));
            return HexFormat.of().formatHex(mac.doFinal(scope.getBytes(StandardCharsets.UTF_8)));
        } catch (GeneralSecurityException e) {
            throw Failure.unavailable();
        }
    }

    private Cipher cipher(int mode, byte[] iv, String aad) throws GeneralSecurityException {
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(mode, key, new GCMParameterSpec(128, iv));
        cipher.updateAAD(aad.getBytes(StandardCharsets.UTF_8));
        return cipher;
    }

    byte[] seal(String aad, byte[] value) {
        byte[] iv = new byte[IV_SIZE];
        RANDOM.nextBytes(iv);
        try {
            byte[] ciphertext = cipher(Cipher.ENCRYPT_MODE, iv, aad).doFinal(value);
            return ByteBuffer.allocate(IV_SIZE + ciphertext.length).put(iv).put(ciphertext).array();
        } catch (GeneralSecurityException e) {
            throw Failure.unavailable();
        }
    }

    ObjectNode open(String aad, byte[] data, String digest) {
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
