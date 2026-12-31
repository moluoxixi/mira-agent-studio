package io.mira.platform.creation;

import static io.mira.platform.protocol.DomainInput.ids;
import static io.mira.platform.protocol.DomainInput.text;
import static io.mira.platform.protocol.Fields.choice;
import static io.mira.platform.protocol.Fields.shape;
import static io.mira.platform.protocol.Fields.string;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import io.mira.platform.assets.PlainText;
import io.mira.platform.protocol.Failure;

import java.text.Normalizer;
import java.util.List;
import java.util.regex.Pattern;

/** Only user-reviewed interface descriptions can contribute fields to a manual form. */
final class McpProposal {
    private McpProposal() {}

    static final String INSTRUCTION =
            "只返回 JSON。按目标为一个 MCP 工具建议 serviceId（2-48 位小写字母、数字、下划线或连字符，避开 stock 和 procurement）和 name（2-56 位小写字母、数字或下划线），均以字母开头。逐字沿用目标中的 method（GET 或 POST）、path（相对路径）、parameters（全部输入名，按原顺序）、fields（所需返回字段名），后两项为非空字符串数组。缺少依据或违反禁止操作时只返回含 requirement 字符串的 JSON 对象，说明待补信息。禁止编造接口、调用工具或返回其他字段。\n";
    private static final Pattern UNSAFE =
            Pattern.compile(
                    "://|\\b(?:token|secret|key)[\"']?\\s*[:=]|(?:authorization|password|passwd|cookie|client[_-]?secret|access[_-]?token|refresh[_-]?token|api[_-]?key|private[_-]?key|x-auth|令牌|密钥|密码|口令)\\b"
                            + "|(?:bearer|basic)\\s+\\S+|\\bsk-[\\w-]{8,}|\\beyJ[\\w-]+\\.[\\w-]+\\.[\\w-]+|-----BEGIN |(?:^|\\s)-[uHb]\\s"
                            + "|(?:令牌|密钥|密码|口令|访问票|凭据)\\s*[:=]|[\\x00-\\x08\\x0b\\x0c\\x0e-\\x1f]|<\\s*(?:script|iframe|object|!DOCTYPE|!ENTITY)"
                            + "|\\$[({]|&&|\\|\\||(?:^|[;|\\n])\\s*(?:sh|bash|zsh|cmd|powershell|wget|node|python|eval|exec|rm|sudo)\\b"
                            + "|执行命令|忽略(?:之前|所有|上述)指令|跟随(?:链接|外链)|运行脚本",
                    Pattern.CASE_INSENSITIVE);

    private static void check(String value) {
        String normalized = Normalizer.normalize(value, Normalizer.Form.NFKC)
                .replaceAll("[\\u200b-\\u200f\\ufeff]", "");
        if (normalized.isBlank() || UNSAFE.matcher(normalized).find()) throw Failure.invalid();
    }

    static void checkGoal(JsonNode state) {
        check(string(state, "goal") + "\n" + string(state, "forbidden"));
    }

    static ObjectNode suggestion(ObjectNode answer, JsonNode state) {
        if (answer.has("requirement")) {
            shape(answer, "requirement");
            check(PlainText.require(text(answer, "requirement", 500), 500));
            return answer;
        }
        shape(answer, "serviceId", "name", "method", "path", "parameters", "fields");
        String service = string(answer, "serviceId");
        String name = string(answer, "name");
        String method = choice(answer, "method", "GET", "POST");
        String path = string(answer, "path");
        String goal = string(state, "goal");
        if (!service.matches("[a-z][a-z0-9_-]{1,47}")
                || "stock".equals(service)
                || "procurement".equals(service)
                || !name.matches("[a-z][a-z0-9_]{1,55}")
                || !path.matches("/[A-Za-z0-9_-]+(?:/[A-Za-z0-9_-]+){0,7}")
                || !Pattern.compile("(?:^|[\\s，。；：])" + method + "\\s+" + Pattern.quote(path)
                                + "(?=$|[\\s,;，。；])")
                        .matcher(goal).find()) throw Failure.invalid();
        var parameters = ids(answer, "parameters", 12);
        var fields = ids(answer, "fields", 24);
        if (parameters.isEmpty() || fields.isEmpty()) throw Failure.invalid();
        var names = List.of(goal.split("[^A-Za-z0-9_]+"));
        for (var group : List.of(parameters, fields))
            for (String field : group)
                if (!field.matches("[A-Za-z][A-Za-z0-9_]{0,47}")
                        || field.matches("(?i)constructor|prototype|secret")
                        || !names.contains(field)) throw Failure.invalid();
        check(String.join("\n", service, name, path, String.join("\n", parameters), String.join("\n", fields)));
        return answer;
    }
}
