package io.mira.platform.catalog;

import io.mira.platform.catalogops.CatalogOps;

import java.text.Normalizer;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.TreeSet;
import java.util.regex.Pattern;

/** Same local subword vocabulary, feature positions and integer scores as catalog-search.ts. */
record CatalogText(String text, Set<String> words, Set<String> concepts, List<Integer> vector) {
    private static final Pattern WORD = Pattern.compile("\\p{IsHan}+|[\\p{L}\\p{N}]+");

    static String normalize(String value) {
        return Normalizer.normalize(value, Normalizer.Form.NFKC).toLowerCase(Locale.ROOT).strip();
    }

    List<String> phrases() {
        return java.util.Arrays.stream(text.split("[\\s。·、,;:!?]+"))
                .filter(s -> s.length() >= 2)
                .toList();
    }

    private static Set<String> words(String text) {
        var result = new LinkedHashSet<String>();
        var matcher = WORD.matcher(text);
        while (matcher.find()) {
            String word = matcher.group();
            int[] run = word.codePoints().toArray();
            if (run.length < 2
                    || Character.UnicodeScript.of(run[0]) != Character.UnicodeScript.HAN) {
                result.add(word);
            } else {
                for (int i = 1; i < run.length; i++) result.add(new String(run, i - 1, 2));
            }
        }
        return result;
    }

    static CatalogText of(String value, List<CatalogOps.Term> terms, int dimensions) {
        String text = normalize(value);
        var direct = words(text);
        var concepts = new LinkedHashSet<>(direct);
        for (var term : terms) {
            if (term.ambiguous()) continue;
            String alias = normalize(term.term());
            String definition = normalize(term.definition());
            if (text.contains(alias) || text.contains(definition)) {
                concepts.addAll(words(alias));
                concepts.addAll(words(definition));
            }
        }
        var features = new TreeSet<Integer>();
        for (String token : concepts) {
            int bucket = 17;
            for (int point : token.codePoints().toArray())
                bucket = (bucket * 131 + point) % dimensions;
            features.add(bucket);
        }
        return new CatalogText(text, direct, concepts, List.copyOf(features));
    }

    long score(CatalogText title, String id, List<Integer> encoded) {
        long shared = words.stream().filter(title.words()::contains).count();
        long keyword =
                text.equals(normalize(id))
                        ? 30000
                        : text.equals(title.text())
                                ? 20000
                                : (title.text().contains(text) ? 10000 : 0)
                                        + 5000 * shared / Math.max(1, words.size());
        if (encoded.isEmpty() || concepts.stream().noneMatch(title.concepts()::contains))
            return keyword;
        long common = vector.stream().filter(encoded::contains).count();
        return keyword
                + Math.round(8000.0 * common / Math.sqrt((double) vector.size() * encoded.size()));
    }
}
