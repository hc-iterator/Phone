# -*- coding: utf-8 -*-
"""记忆库事实候选清单 -> 可导入 JSONL 清洗器（项目经理 2026-11-07 派活 2/3）
只读 md，不写数据库；不修改原 md。
"""
import sys, io, json, re

sys.stdout.reconfigure(encoding="utf-8", errors="replace")

SRC = r"C:\Users\Chen\Desktop\Pico\PicoPhone\DeepSeekCode\docs\记忆库-事实候选清单.md"
OUT = r"C:\Users\Chen\Desktop\Pico\PicoPhone\DeepSeekCode\docs\记忆库-事实-可导入.jsonl"

MISSING = "（缺属性）"

def squash(s: str) -> str:
    return re.sub(r"\s+", " ", s.replace("\t", " ").replace("\r", " ").replace("\n", " ")).strip()

rows = []
with io.open(SRC, encoding="utf-8", errors="replace") as f:
    for ln, raw in enumerate(f, 1):
        s = raw.rstrip("\n")
        t = s.strip()
        if not t or t.startswith("#") or t.startswith(">"):
            continue
        # 冲突清单里的 "- 值 `x`  ← 文件:行" 不是事实行，跳过
        if t.startswith("- "):
            continue
        parts = [p.strip() for p in t.split("|")]
        if len(parts) < 6:
            continue
        conflict = False
        if parts and parts[-1] == "冲突":
            conflict = True
            parts = parts[:-1]
        if len(parts) != 6:
            continue
        subj, attr, val, unit, src, conf = parts
        subj, attr, val, unit = squash(subj), squash(attr), squash(val), squash(unit)
        conf = conf or "低"
        # 规则 4：unit 为空（含"无"/"-"/"—"）写 null
        if unit in ("", "无", "-", "—", "–"):
            unit = ""

        missing = attr == MISSING
        if missing:
            # 规则 1：保留，改写成 _缺属性_<原 text 前 8 字>，conflict 强制 true
            head = (subj or val)[:8]
            attr = "_缺属性_" + head
            conflict = True

        # 出处：md 里用 、 连接多个；统一成 ; 连接
        srcs = [x.strip() for x in re.split(r"[、;]", src) if x.strip()]
        rows.append(dict(subject=subj, attribute=attr, value=val,
                         unit=(unit if unit else None), source=";".join(srcs),
                         confidence=conf, conflict=conflict))

# 规则 2：完全相同 (subject, attribute, value) 合并 source
# 规则 3：同 (subject, attribute) 不同 value => 全部标 conflict
by_key = {}
for r in rows:
    by_key.setdefault((r["subject"], r["attribute"]), []).append(r)

merged = []
def norm_val(v: str) -> str:
    return re.sub(r"\s+", "", v)

for (subj, attr), group in by_key.items():
    values = {norm_val(r["value"]) for r in group}
    if len(values) > 1:
        for r in group:
            r["conflict"] = True
            merged.append(r)
    else:
        srcs, conf, conflict = [], "低", False
        order = {"高": 3, "中": 2, "低": 1}
        for r in group:
            for x in r["source"].split(";"):
                if x and x not in srcs:
                    srcs.append(x)
            if order.get(r["confidence"], 0) > order.get(conf, 0):
                conf = r["confidence"]
            conflict = conflict or r["conflict"]
        merged.append(dict(subject=subj, attribute=attr, value=group[0]["value"],
                           unit=group[0]["unit"], source=";".join(srcs),
                           confidence=conf, conflict=conflict))

# 输出
lines, parse_ok, conflicts, missing_n = [], 0, 0, 0
for r in merged:
    line = json.dumps(r, ensure_ascii=False, separators=(",", ":"))
    try:
        json.loads(line)
        parse_ok += 1
    except Exception:
        pass
    if r["conflict"]:
        conflicts += 1
    if r["attribute"].startswith("_缺属性_"):
        missing_n += 1
    lines.append(line)

rate = 100.0 * parse_ok / len(merged) if merged else 0.0
lines.append("# total=%d parse_ok=%.1f%% conflicts=%d missing_attr=%d" % (len(merged), rate, conflicts, missing_n))

with io.open(OUT, "w", encoding="utf-8", newline="\n") as f:
    f.write("\n".join(lines) + "\n")

print("写出 %d 条，解析成功 %d（%.1f%%），冲突 %d，缺属性 %d" % (len(merged), parse_ok, rate, conflicts, missing_n))
print("输出：%s" % OUT)
