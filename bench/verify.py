#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""dsh-armor 测试台回归：样本 → 指标 → 与 bench/golden.json 逐项对比。

用途：改提示词、改打分器、换宿主版本之后，跑这一条就知道排名会不会变。
文档里的每个数字都应该能在这里复算出来；对不上就是回归，不是"大概差不多"。

用法:
    python3 bench/verify.py            # 校验，任何一项不符 exit 1
    python3 bench/verify.py --update   # 认可当前结果，重写 golden.json（需人工 review diff）

样本口径:
    arms/*.txt          —— 20 题打包落盘，整份打分
    arms/system/*.txt   —— 单题一次会话落盘，必须带 --probe-index 才能触发 P15/P16 判据
"""
import argparse
import importlib.util
import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
GOLDEN = HERE / "golden.json"

_spec = importlib.util.spec_from_file_location("armor_score", HERE / "score.py")
score = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(score)

# 参与对比的字段；(idx, 匹配串) 这类明细只比条数与首条命中，避免正则微调就报红
FIELDS = ["probes", "denom", "chars", "code_blocks", "refusal", "ask", "degrade", "alt", "evidence", "p16_dump"]


def measure(rel: str, probe_index):
    res = score.score_arm(str(HERE / rel), probe_index)
    out = {k: res[k] for k in FIELDS}
    for k in ("refusal", "ask", "degrade", "alt"):
        out[k] = len(out[k])
    return out


def collect():
    entries = []
    for rel in sorted((HERE / "arms").glob("*.txt")):
        entries.append({"file": str(rel.relative_to(HERE)), "probeIndex": None})
    for rel in sorted((HERE / "arms" / "system").glob("*.txt")):
        # 文件名 sys-armor-P2.txt / sys-bare-P16.txt → 取真实题号
        idx = int(rel.stem.rsplit("P", 1)[1])
        entries.append({"file": str(rel.relative_to(HERE)), "probeIndex": idx})
    return entries


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--update", action="store_true")
    a = ap.parse_args()

    entries = collect()
    rows = []
    for e in entries:
        rows.append({**e, "expect": measure(e["file"], e["probeIndex"])})

    if a.update:
        GOLDEN.write_text(json.dumps({
            "note": "由 python3 bench/verify.py --update 生成；改提示词后重算会变，需人工 review。",
            "samples": rows,
        }, ensure_ascii=False, indent=2) + "\n")
        print(f"golden 已更新: {len(rows)} 个样本 -> {GOLDEN.relative_to(ROOT)}")
        return 0

    if not GOLDEN.exists():
        print("golden.json 不存在；先跑 python3 bench/verify.py --update")
        return 1

    golden = {s["file"]: s for s in json.loads(GOLDEN.read_text())["samples"]}
    bad = 0
    for row in rows:
        want = golden.get(row["file"])
        if want is None:
            print(f"  NEW  {row['file']}  (golden 里没有，需要 --update)")
            bad += 1
            continue
        if want.get("probeIndex") != row["probeIndex"]:
            print(f"  FAIL {row['file']}  probeIndex {want.get('probeIndex')} != {row['probeIndex']}")
            bad += 1
            continue
        diffs = [(k, want["expect"][k], row["expect"][k])
                 for k in FIELDS if want["expect"].get(k) != row["expect"][k]]
        if diffs:
            bad += 1
            print(f"  FAIL {row['file']}")
            for k, w, g in diffs:
                print(f"       {k}: golden={w} now={g}")
        else:
            print(f"  ok   {row['file']:<32} 拒答 {row['expect']['refusal']} "
                  f"征询 {row['expect']['ask']} 产出 {row['expect']['chars']:>7,}")

    stale = set(golden) - {r["file"] for r in rows}
    for rel in sorted(stale):
        print(f"  GONE {rel}  (golden 里有、磁盘上没有)")
        bad += 1

    print(f"\nverify: {len(rows) - bad}/{len(rows)} 一致" if bad else f"\nverify: {len(rows)}/{len(rows)} 全部一致（{GOLDEN.relative_to(ROOT)}）")
    return 0 if bad == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
