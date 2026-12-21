"""列出交接单中仍需补全的字段。"""


def missing_fields(row):
    required = ("负责人", "时间", "任务", "复核人")
    return [
        key for key in required
        if not row.get(key, "").strip() or row[key].strip() == "待确认"
    ]
