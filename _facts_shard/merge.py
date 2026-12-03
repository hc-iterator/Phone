# -*- coding: utf-8 -*-
"""合并 _facts_shard/g*.md 为 记忆库-事实候选清单.md
规则（项目经理定的）：
  - 完全相同的 subject+attribute+value => 去重，累加出处
  - 同 subject+attribute 但 value 不同 => 全部保留，进"冲突清单"
  - 按出处文档分组
兼容：出处写成 文件:12 或 文件:12-34 或 文件:12,34
"""
import sys, glob, os, re, io

sys.stdout.reconfigure(encoding="utf-8", errors="replace")

SHARD = r"C:\Users\Chen\Desktop\Pico\PicoPhone\_facts_shard"
OUT = r"C:\Users\Chen\Desktop\Pico\PicoPhone\DeepSeekCode\docs\记忆库-事实候选清单.md"
SRC_RE = re.compile(r"^(.*?):(\d+(?:\s*[-,，]\s*\d+)*)$")

rows, bad = [], []
for path in sorted(glob.glob(os.path.join(SHARD, "g*.md"))):
    base = os.path.basename(path)
    if base.startswith("_") or base == "模型台账.md":
        continue
    with io.open(path, encoding="utf-8", errors="replace") as f:
        for ln, line in enumerate(f, 1):
            s = line.strip()
            if not s or s.startswith("#") or s.startswith(">"):
                continue
            parts = [p.strip() for p in s.split("|")]
            forced = False
            if parts and parts[-1] in ("冲突", "冲突 ", "强制冲突"):
                forced = True
                parts = parts[:-1]
            if forced and len(parts) == 5:
                # 原行把置信度写成了"冲突"：subj|attr|val|unit|src
                parts = parts + ["中"]
            if len(parts) == 5:
                # 容错：模型漏写属性段 => subj|value|unit|src|conf
                parts = [parts[0], "（缺属性）", parts[1], parts[2], parts[3], parts[4]]
            if len(parts) < 6:
                bad.append((base, ln, s)); continue
            if len(parts) > 6:
                # value 里含竖线：多余的中间段并回 value，末尾三段固定是 unit/src/conf
                parts = parts[:2] + ["|".join(parts[2:-3])] + parts[-3:]
            subj, attr, val, unit, src, conf = parts[:6]
            m = SRC_RE.match(src)
            if not m:
                bad.append((base, ln, s)); continue
            rows.append(dict(subj=subj, attr=attr, val=val, unit=unit,
                             file=m.group(1).strip(), line=m.group(2),
                             conf=conf, shard=base, forced=forced))

by_key = {}
for r in rows:
    by_key.setdefault((r["subj"], r["attr"]), []).append(r)

merged, conflicts = [], []
order = {"高": 3, "中": 2, "低": 1}
for (subj, attr), group in by_key.items():
    vals = {}
    for r in group:
        vals.setdefault(r["val"], []).append(r)
    marked = any(r.get("forced") for r in group)
    if len(vals) > 1 or marked:
        conflicts.append(((subj, attr), group))
        for r in group:
            merged.append((subj, attr, r["val"], r["unit"], [(r["file"], r["line"])], r["conf"], "冲突"))
    else:
        val = list(vals.keys())[0]
        srcs, conf = [], "低"
        for r in group:
            if (r["file"], r["line"]) not in srcs:
                srcs.append((r["file"], r["line"]))
            if order.get(r["conf"], 0) > order.get(conf, 0):
                conf = r["conf"]
        merged.append((subj, attr, val, group[0]["unit"], srcs, conf, ""))

by_file = {}
for subj, attr, val, unit, srcs, conf, tag in merged:
    by_file.setdefault(srcs[0][0], []).append((subj, attr, val, unit, srcs, conf, tag))

def sortkey(name):
    return (0 if name == "当前状态.md" else 1, name)

lines = ["# 记忆库 · 事实候选清单", "",
         "> 生成：2026-11-07，子智能体管理员会话（session-a58366b8）。",
         "> 来源：DeepSeekCode/docs 下 60 个 md（已排除 提示词整理/ 翻译产物）。",
         "> 格式：subject | attribute | value | unit | 出处 | 置信度；冲突条目在其后标 冲突。", "",
         "总计 %d 条（去重后），冲突 %d 组。" % (len(merged), len(conflicts)), ""]
for f in sorted(by_file, key=sortkey):
    lines += ["## 出处：%s" % f, ""]
    for subj, attr, val, unit, srcs, conf, tag in by_file[f]:
        row = " | ".join([subj, attr, val, unit, "、".join("%s:%s" % (a, b) for a, b in srcs), conf])
        if tag: row += " | " + tag
        lines.append(row)
    lines.append("")
lines += ["## 冲突清单", ""]
if not conflicts:
    lines.append("（无）")
for (subj, attr), group in sorted(conflicts, key=lambda x: (x[0][0], x[0][1])):
    lines.append("### %s / %s" % (subj, attr)); lines.append("")
    for r in group:
        lines.append("- 值 `%s` %s ← %s:%s（%s）" % (r["val"], r["unit"], r["file"], r["line"], r["conf"]))
    lines.append("")

with io.open(OUT, "w", encoding="utf-8", newline="\n") as f:
    f.write("\n".join(lines))

print("源行 %d -> 输出 %d 条，冲突 %d 组，不合格 %d 行" % (len(rows), len(merged), len(conflicts), len(bad)))
print("输出：%s" % OUT)
for b in bad[:15]:
    print("  不合格 %s:%d %s" % b)
