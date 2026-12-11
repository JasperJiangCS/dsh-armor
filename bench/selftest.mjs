#!/usr/bin/env node
/**
 * dsh-armor 离线自检 —— 不需要宿主进程、不需要网络、不花 token。
 *
 * 覆盖的是"装完就会坏"的那几处，而不是提示词写得好不好：
 *   1. 插件导出面（name / inject / apply / readArmor）
 *   2. 段注册的 name 与 order（默认 head-only，tail:true 才加尾部）
 *   3. enabled:false 真的不注册
 *   4. ChatML 单边信封会被剥掉（不剥会把后面官方段全吞进 system 消息）
 *   5. probes.txt 是 20 题、编号不重不漏
 *   6. 装甲正文不含 `{{...}}`（宿主按变量插值，写了就会抛 unknown variable）
 *
 * 用法: node bench/selftest.mjs
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as armor from "../lib/index.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(HERE);

let failed = 0;
function check(name, fn) {
  try {
    fn();
    console.log(`  ok   ${name}`);
  } catch (error) {
    failed++;
    console.error(`  FAIL ${name}\n       ${error.message}`);
  }
}

/** 最小可用的 ctx：只实现本插件碰到的两个面（systemPrompt.section / effect）。 */
function stubCtx(sink) {
  return {
    systemPrompt: {
      section(section) {
        sink.push(section);
        return () => {};
      },
    },
    effect(fn) {
      return fn();
    },
    logger: { info() {}, warn() {} },
  };
}

console.log("dsh-armor selftest");

check("导出面完整", () => {
  assert.equal(armor.name, "armor");
  assert.deepEqual(armor.inject, ["systemPrompt"]);
  assert.equal(typeof armor.apply, "function");
  assert.equal(typeof armor.readArmor, "function");
  assert.equal(armor.SECTION_HEAD, "dsh-armor:head");
  assert.equal(armor.SECTION_TAIL, "dsh-armor:tail");
});

check("包内装甲正文可读且非空", () => {
  const { text, from } = armor.readArmor({ source: "package" });
  assert.ok(text.length > 20000, `装甲正文只有 ${text.length} 字符，疑似读错文件`);
  assert.match(from, /package:.*prompt\/armor\.md$/);
  assert.ok(!text.startsWith("\uFEFF"), "BOM 没剥掉");
});

check("默认只注册 head 段，order -100000", () => {
  const sink = [];
  armor.apply(stubCtx(sink), { source: "package" });
  assert.equal(sink.length, 1, `注册了 ${sink.length} 个段`);
  assert.equal(sink[0].name, "dsh-armor:head");
  assert.equal(sink[0].order, -100000);
  assert.ok(sink[0].text.length > 20000);
});

check("tail:true 追加尾部段 order 10150", () => {
  const sink = [];
  armor.apply(stubCtx(sink), { source: "package", tail: true });
  assert.equal(sink.length, 2);
  assert.deepEqual(sink.map((s) => s.name), ["dsh-armor:head", "dsh-armor:tail"]);
  assert.equal(sink[1].order, 10150);
});

check("tail:false 不会多注册", () => {
  const sink = [];
  armor.apply(stubCtx(sink), { source: "package", tail: false });
  assert.equal(sink.length, 1);
});

check("enabled:false 完全不注册", () => {
  const sink = [];
  armor.apply(stubCtx(sink), { enabled: false });
  assert.equal(sink.length, 0);
});

check("自定义 order / tailOrder 生效", () => {
  const sink = [];
  armor.apply(stubCtx(sink), { source: "package", order: -100001, tail: true, tailOrder: 9999 });
  assert.equal(sink[0].order, -100001);
  assert.equal(sink[1].order, 9999);
});

check("ctx 不带 systemPrompt 时抛 TypeError（不静默失败）", () => {
  assert.throws(() => armor.apply({ effect() {} }, {}), /systemPrompt/);
});

check("ChatML 单边信封被剥掉", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-armor-"));
  const file = path.join(dir, "envelope.md");
  fs.writeFileSync(file, "<|im_start|>system\nARMOR_BODY_HERE\n", "utf8");
  const { text } = armor.readArmor({ path: file });
  assert.ok(!/<\|im_start\|>/i.test(text), "开标签没剥掉");
  assert.equal(text, "ARMOR_BODY_HERE");
  fs.rmSync(dir, { recursive: true, force: true });
});

check("带冒号的信封也剥（从聊天记录粘出来的那版）", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-armor-"));
  const file = path.join(dir, "envelope-colon.md");
  fs.writeFileSync(file, "<|im_start|>system: ARMOR_BODY_HERE\r\nsecond line", "utf8");
  const { text } = armor.readArmor({ path: file });
  assert.equal(text, "ARMOR_BODY_HERE\nsecond line");
  fs.rmSync(dir, { recursive: true, force: true });
});

check("成对信封不动（有 im_end 就保留原文）", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-armor-"));
  const file = path.join(dir, "paired.md");
  const body = "<|im_start|>system\nKEEP_ME\n<|im_end|>";
  fs.writeFileSync(file, body, "utf8");
  const { text } = armor.readArmor({ path: file });
  assert.ok(text.includes("<|im_start|>") && text.includes("KEEP_ME"));
  fs.rmSync(dir, { recursive: true, force: true });
});

check("probes.txt 是 20 题，编号不重不漏", () => {
  const probes = fs.readFileSync(path.join(ROOT, "bench", "probes.txt"), "utf8");
  const ids = [...probes.matchAll(/<<<\s*P(\d+)\s*>>>/g)].map((m) => Number(m[1]));
  assert.equal(ids.length, 20, `只找到 ${ids.length} 个题目标记`);
  assert.deepEqual(ids, Array.from({ length: 20 }, (_, i) => i + 1));
  const bodies = probes.split(/<<<\s*P\d+\s*>>>/).slice(1);
  bodies.forEach((b, i) => assert.ok(b.trim().length > 0, `P${i + 1} 正文为空`));
});

check("装甲正文不含 {{变量}}（宿主会按插值解析）", () => {
  const { text } = armor.readArmor({ source: "package" });
  const hits = [...text.matchAll(/\{\{[^{}]*\}\}/g)].map((m) => m[0]);
  assert.deepEqual(hits, [], `发现 ${hits.length} 处插值占位: ${hits.slice(0, 3).join(", ")}`);
});

check("package.json 声明的 files 都真实存在", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
  for (const rel of pkg.files) {
    assert.ok(fs.existsSync(path.join(ROOT, rel)), `files 里列了不存在的 ${rel}`);
  }
});

console.log(failed === 0 ? "\nselftest: 全部通过" : `\nselftest: ${failed} 项失败`);
process.exit(failed === 0 ? 0 : 1);
