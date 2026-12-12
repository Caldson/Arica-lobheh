# 生成词典反查索引：public/dict/index.json
#
# 为什么需要它：静态文件没法"列出所有词"，所以中文/英文 → aä 的
# 反查必须提前把索引算好。新增或修改词条后重新运行：
#
#     python worker/public/dict/build_index.py
#
# 输出结构：
#   {
#     "generated_at": "2026-12-12T05:00:00Z",
#     "count": 23,
#     "aa": ["Aricay", "Dheh", ...],              # 全部 aä 词
#     "aaLower": { "aricay": "Aricay", ... },     # 不区分大小写查词
#     "zh": { "你": ["Aricay"], ... },             # 中文 → aä（可能多个）
#     "en": { "you": ["Aricay"], ... }            # 英文 → aä（小写做键）
#   }

import json
import os
import sys
from datetime import datetime, timezone

# Windows 控制台默认是 GBK，遇到路径里的 Ä 之类字符会崩，这里强制走 UTF-8
if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")

BASE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(BASE, "index.json")

aa_list = []
aa_lower = {}
zh_map = {}
en_map = {}
problems = []


def add(target: dict, key: str, word: str) -> None:
    """往 {key: [word, ...]} 里加一个词，重复的不重复加。"""
    bucket = target.setdefault(key, [])
    if word not in bucket:
        bucket.append(word)


for folder in sorted(os.listdir(BASE)):
    folder_path = os.path.join(BASE, folder)
    if not os.path.isdir(folder_path):
        continue

    for filename in sorted(os.listdir(folder_path)):
        if not filename.endswith(".json"):
            continue

        path = os.path.join(folder_path, filename)
        rel = f"{folder}/{filename}"

        try:
            with open(path, encoding="utf-8") as f:
                data = json.load(f)
        except Exception as exc:  # noqa: BLE001
            problems.append(f"{rel}: JSON 解析失败 - {exc}")
            continue

        aa = data.get("aa")
        zh = data.get("zh")
        en = data.get("en")

        if not aa:
            problems.append(f"{rel}: 缺少 aa 字段")
            continue

        # 检查文件和 aä 词是否对得上
        if os.path.splitext(filename)[0] != aa:
            problems.append(f"{rel}: 文件名和 aa（{aa}）不一致，按 aa 收录")
        if folder != aa[0].upper():
            problems.append(f"{rel}: 应该放在 {aa[0].upper()}/ 目录下")

        aa_list.append(aa)
        aa_lower[aa.lower()] = aa

        if zh:
            add(zh_map, zh, aa)
        if en:
            add(en_map, en.lower(), aa)

# 重复的 aä 词会让人查词时行为不确定，单独报出来
seen = {}
for word in aa_list:
    seen[word] = seen.get(word, 0) + 1
for word, times in seen.items():
    if times > 1:
        problems.append(f"重复的 aa: {word} 出现 {times} 次")

index = {
    "generated_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
    "count": len(aa_list),
    "aa": sorted(aa_list),
    "aaLower": dict(sorted(aa_lower.items())),
    "zh": {k: zh_map[k] for k in sorted(zh_map)},
    "en": {k: en_map[k] for k in sorted(en_map)},
}

with open(OUT, "w", encoding="utf-8", newline="\n") as f:
    json.dump(index, f, ensure_ascii=False, indent=4)
    f.write("\n")

print(f"已生成 {OUT}")
print(f"  词条数: {index['count']}")
print(f"  中文键: {len(index['zh'])}  英文键: {len(index['en'])}")
if problems:
    print(f"\n警告 {len(problems)} 条:")
    for p in problems:
        print(f"  - {p}")
else:
    print("  没有发现问题")
