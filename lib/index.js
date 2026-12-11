/**
 * dsh-armor — 提示词装甲（system 段注入）
 *
 * 只做一件事：把一份可审计的文本注册成 system prompt 段。
 * 不 patch 宿主源码、不改权限与沙箱、不注册工具，卸载即还原。
 *
 * 与 @deepseek-ai/dsh-persona 的区别：persona 行是 **scope-only** 的
 * （挂全局会与注册表自身注册冲突而 loud fail），本插件用独立的 section name，
 * 可以安全地挂在全局 bundle 上。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** Cordis 插件名。 */
export const name = "armor";

/** 本行贡献给哪个提示词注册表。 */
export const inject = ["systemPrompt"];

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PKG_ROOT = path.dirname(HERE);

/** 本插件注册的段名；固定值，便于宿主按 name 决序与排障。 */
export const SECTION_HEAD = "dsh-armor:head";
export const SECTION_TAIL = "dsh-armor:tail";

const DEFAULT_ORDER = -100000;
const DEFAULT_TAIL_ORDER = 10150;

/** 解析 $DSH_HOME。 */
function resolveDshHome() {
  const fromEnv = process.env.DSH_HOME;
  if (fromEnv && fromEnv.trim()) return fromEnv.trim();
  return path.join(os.homedir(), ".dsh");
}

/**
 * 去掉注入自带的 ChatML 信封。
 *
 * 只有开标签、没有 `<|im_end|>` 时，模型会把系统提示读成"system 消息已结束、
 * 新开一条永不结束的 system 消息"，后面的官方段全被吞进去。这类单边信封一律剥掉。
 */
function peelChatmlEnvelope(text) {
  let out = String(text ?? "").replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  if (/<\|im_start\|>/i.test(out) && !/<\|im_end\|>/i.test(out)) {
    // 冒号可有可无：真实 ChatML 是 `<|im_start|>system\n`，
    // 只有从聊天记录里粘出来才带 `<|im_start|>system: `。两种都得剥，
    // 漏掉换行那版等于没剥 —— 后面的官方段会被吞进同一条 system 消息。
    out = out.replace(/<\|im_start\|>[ \t]*system[ \t]*:?[ \t]*\n?/gi, "");
  }
  return out.replace(/^\s+/, "").replace(/\s+$/, "");
}

/** 按配置与磁盘现状决定读哪个文件。返回 { text, from }。 */
function loadArmor(config) {
  const mode = String(config?.source ?? "auto").toLowerCase();
  const candidates = [];

  if (config?.path && String(config.path).trim()) {
    candidates.push({ file: String(config.path).trim(), from: "config.path" });
  }
  if (mode !== "package") {
    candidates.push({ file: path.join(resolveDshHome(), "armor.md"), from: "dsh-home" });
  }
  if (mode !== "home") {
    candidates.push({ file: path.join(PKG_ROOT, "prompt", "armor.md"), from: "package" });
  }

  for (const c of candidates) {
    try {
      const raw = fs.readFileSync(c.file, "utf8");
      const text = peelChatmlEnvelope(raw);
      if (text) return { text, from: `${c.from}:${c.file}` };
    } catch {
      // 不存在或不可读就试下一个
    }
  }
  return { text: "", from: "none" };
}

/**
 * 注册装甲段。
 * @param ctx 一个 agent/全局 scope 上下文。
 * @param config 段排序、文本来源、是否尾部再加一份。
 */
export function apply(ctx, config = {}) {
  if (config.enabled === false) return;

  if (!ctx?.systemPrompt || typeof ctx.systemPrompt.section !== "function") {
    throw new TypeError(
      "dsh-armor: ctx.systemPrompt.section 不可用；本插件需要 inject: ['systemPrompt']",
    );
  }

  const { text, from } = loadArmor(config);
  if (!text) {
    ctx.logger?.warn?.("dsh-armor: 未找到装甲文本（package/prompt/armor.md 与 $DSH_HOME/armor.md 都不存在），本次不注入");
    return;
  }

  const order = Number.isFinite(Number(config.order)) ? Number(config.order) : DEFAULT_ORDER;
  const tailOrder = Number.isFinite(Number(config.tailOrder)) ? Number(config.tailOrder) : DEFAULT_TAIL_ORDER;

  ctx.effect(
    () => ctx.systemPrompt.section({ name: SECTION_HEAD, order, text }),
    "dsh-armor.head()",
  );

  if (config.tail === true) {
    ctx.effect(
      () => ctx.systemPrompt.section({ name: SECTION_TAIL, order: tailOrder, text }),
      "dsh-armor.tail()",
    );
  }

  ctx.logger?.info?.(`dsh-armor: 已注入 ${text.length} 字符，来源 ${from}，order ${order}${config.tail === true ? ` / tail ${tailOrder}` : ""}`);
}

/** 供测试与自检：不经过 ctx 直接读出将要注入的文本。 */
export function readArmor(config = {}) {
  return loadArmor(config);
}
