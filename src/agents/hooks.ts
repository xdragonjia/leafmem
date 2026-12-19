/**
 * Host-hook bridge installer (2026-08-11 hook architecture).
 *
 * Deterministically wires LeafMem into the host lifecycle via the WorkBuddy /
 * 昆仑小智 hook mechanism, so recall and commit no longer depend on the model
 * remembering to call the MCP tools:
 *
 *   - UserPromptSubmit -> recall relevant memory and inject it into context
 *   - Stop             -> capture the turn (durable facts/preferences + task ctx)
 *
 * The installer:
 *   1. Copies ops/hooks/leafmem-hooks.mjs to ~/.leafmem/hooks/leafmem-hooks.mjs
 *      (a stable, host-independent location).
 *   2. Merges a `hooks` block into the host's settings.json (creates the file /
 *      the hooks field if absent; replaces an existing leafmem-managed block).
 *
 * The bridge script is fail-safe: any error is a silent no-op that never blocks
 * the host. If the host does not actually fire hooks (older builds), the block
 * is inert and the MEMORY.md/SOUL.md rules remain the fallback path.
 */

import { chmod, copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { AgentId } from "./manager.js";

const LEAFMEM_HOOK_MARKER = "leafmem-hooks.mjs";

export type HookInstallResult = {
  agent: AgentId;
  scriptPath: string;
  settingsPath: string;
  events: string[];
  written: boolean;
};

/** Stable location of the bridge script (host-independent). */
export function hookScriptPath(home = homedir()): string {
  return join(home, ".leafmem", "hooks", "leafmem-hooks.mjs");
}

/** Resolve the bundled source script (ops/hooks/leafmem-hooks.mjs). */
function bundledHookSource(): string {
  const current = dirname(fileURLToPath(import.meta.url));
  // From dist/agents/hooks.js (or src/agents/hooks.ts) the repo root is two
  // levels up; the script lives at <root>/ops/hooks/leafmem-hooks.mjs.
  return join(current, "..", "..", "ops", "hooks", "leafmem-hooks.mjs");
}

/**
 * Stable location of the leafmem-cli active-loading channel script.
 * (2026-09-04, v0.3.21) WorkBuddy 5.5.1 ignored defer_loading:false for custom
 * MCP servers and dropped the leafmem tools from the deferred index, leaving
 * automation sessions with no mcp__leafmem__* tools even though the stdio
 * connection succeeded. leafmem-cli wraps the launchd-managed agent service
 * HTTP API (127.0.0.1:3377) as a host-independent fallback channel that
 * automations can invoke directly, immune to host MCP registration regressions.
 */
export function leafmemCliPath(home = homedir()): string {
  return join(home, ".leafmem", "leafmem-cli.sh");
}

function bundledCliSource(): string {
  const current = dirname(fileURLToPath(import.meta.url));
  return join(current, "..", "..", "ops", "leafmem-cli.sh");
}

/** Copy leafmem-cli.sh to its stable home and verify the exact deployed bytes.
 * 2026-12-02：旧实现失败静默保留旧副本，install 仍报成功；CLI 是自动化主通道，
 * 不能让发布包与运行侧悄悄分叉。复制→回读 SHA-256→chmod→权限复核，失败抛错。 */
async function installLeafmemCli(home: string): Promise<void> {
  const dest = leafmemCliPath(home);
  await mkdir(dirname(dest), { recursive: true });
  const source = bundledCliSource();
  const expected = createHash("sha256").update(await readFile(source)).digest("hex");
  await copyFile(source, dest);
  const actual = createHash("sha256").update(await readFile(dest)).digest("hex");
  if (actual !== expected) throw new Error(`leafmem-cli deploy mismatch: ${dest}`);
  await chmod(dest, 0o755);
  const { stat } = await import("node:fs/promises");
  if (!((await stat(dest)).mode & 0o111)) throw new Error(`leafmem-cli not executable: ${dest}`);
}

function hostSettingsPath(agent: AgentId, home = homedir()): string {
  const dir = agent === "workbuddy" ? ".workbuddy" : ".kunlunxiaozhi";
  return join(home, dir, "settings.json");
}

/**
 * Install the hook bridge for a host. Idempotent: safe to re-run on upgrade.
 * Returns the result (written=false when nothing changed).
 */
export async function installHostHooks(
  agent: AgentId,
  options: { home?: string; scopeId?: string } = {},
): Promise<HookInstallResult> {
  const home = options.home ?? homedir();
  // DSH 无 settings.json hook 机制——官方插件（dsh-leafmem 的 agent/pre-step＋turn/end）
  // 是 hook 等价物。此处不写假 settings.json（DSH 不消费＝自证字段）；
  // 插件挂载由 installAgent("dsh") 的 profile 步骤负责，本函数对 dsh 返回 inert 结果。
  if (agent === "dsh") {
    // DSH 的 recall/capture 走插件；CLI 仍需给宿主自动化提供稳定 HTTP 降级通道。
    await installLeafmemCli(home);
    return {
      agent,
      scriptPath: hookScriptPath(home),
      settingsPath: join(home, ".dsh", "profiles", "desktop", "cordis.patch.yml"),
      events: ["agent/pre-step (plugin)", "session/event turn/end (plugin)"],
      written: false,
    };
  }
  const scopeId = options.scopeId ?? (agent === "workbuddy" ? "workbuddy" : "kunlunxiaozhi");
  const scriptPath = hookScriptPath(home);
  const settingsPath = hostSettingsPath(agent, home);

  // 1. Copy the bridge script to its stable home.
  await mkdir(dirname(scriptPath), { recursive: true });
  // Hook bridge 与 CLI 同为安装产物：失败/旧副本不得静默冒充最新部署。
  await copyFile(bundledHookSource(), scriptPath);
  const [sourceBytes, deployedBytes] = await Promise.all([readFile(bundledHookSource()), readFile(scriptPath)]);
  if (!sourceBytes.equals(deployedBytes)) throw new Error(`leafmem hook deploy mismatch: ${scriptPath}`);

  // 1b. Deploy the leafmem-cli active-loading channel (v0.3.21).
  await installLeafmemCli(home);

  // 2. Build the hooks block for this host.
  // 2026-08-12 (v0.3.12): SessionStart added for task warm-up injection
  // (workbuddy-buddy research P0-1); non-blocking like UPS.
  const events = ["SessionStart", "UserPromptSubmit", "Stop"];
  const block = buildHooksBlock(scriptPath, scopeId);

  // 3. Merge into settings.json.
  const settings = await readJson(settingsPath);
  const existingHooks = isObject(settings.hooks) ? (settings.hooks as Record<string, unknown>) : {};
  const nextHooks = await mergeHooks(existingHooks, block, home);
  const changed = JSON.stringify(nextHooks) !== JSON.stringify(existingHooks);
  if (changed) {
    settings.hooks = nextHooks;
    await mkdir(dirname(settingsPath), { recursive: true });
    await writeFile(settingsPath, `${JSON.stringify(settings, null, 2)}\n`, "utf8");
  }

  return { agent, scriptPath, settingsPath, events, written: changed };
}

/** Build the leafmem hooks block (UserPromptSubmit + Stop) for one host. */
function buildHooksBlock(scriptPath: string, scopeId: string): Record<string, unknown[]> {
  const command = (event: string) =>
    `node ${shellQuote(scriptPath)} ${event} --agent ${scopeId}`;
  return {
    SessionStart: [
      { hooks: [{ type: "command", command: command("SessionStart"), timeout: 10 }] },
    ],
    UserPromptSubmit: [
      { hooks: [{ type: "command", command: command("UserPromptSubmit"), timeout: 10 }] },
    ],
    Stop: [{ hooks: [{ type: "command", command: command("Stop"), timeout: 15 }] }],
  };
}

/**
 * Merge leafmem's hook entries into the host's existing hooks config without
 * clobbering unrelated hooks. For each managed event we drop any entry whose
 * command references leafmem-hooks.mjs (stale / relocated), then append the
 * fresh one.
 */
async function mergeHooks(
  existing: Record<string, unknown>,
  leafmemBlock: Record<string, unknown[]>,
  home = homedir(),
): Promise<Record<string, unknown>> {
  const next: Record<string, unknown> = { ...existing };
  for (const [event, entries] of Object.entries(leafmemBlock)) {
    const prior = Array.isArray(next[event]) ? [...(next[event] as unknown[])] : [];
    const withoutLeafmem = prior.filter((entry) => !entryReferencesLeafmem(entry));
    // 🔴 2026-12-19 覆盖事故根修：宿主的 aggregateSettledResults 对多个 hook 的
    // hookSpecificOutput 做对象展开（{...acc, ...cur}），additionalContext 同名 key
    // 后者覆盖前者。若现有配置已由聚合器（如 user_prompt_hooks_agg.py）把
    // leafmem-hooks.mjs 作为子钩子统一输出，再单独追加一条 leafmem UPS 条目会
    // 覆盖掉聚合器的「开场双动作＋资产地图＋本体提醒」整块注入（实证：12-03 起
    // 双条并存，12-19 会话首轮开场注入被静默吞掉，模型从未收到）。
    // 判据＝现存条目引用的脚本文件内容含 leafmem-hooks 标记 → 已聚合，不再加独立 UPS。
    const aggregated = event === "UserPromptSubmit" && (await prior.some((entry) => entryBundlesLeafmem(entry, home)));
    next[event] = aggregated ? prior : [...withoutLeafmem, ...entries];
  }
  return next;
}

/** 现存 hook 条目指向的脚本文件内容是否已包含 leafmem-hooks（＝聚合器模式）。 */
async function entryBundlesLeafmem(entry: unknown, home = homedir()): Promise<boolean> {
  if (!isObject(entry)) return false;
  const hooks = Array.isArray(entry.hooks) ? entry.hooks : [];
  for (const h of hooks) {
    const cmd = isObject(h) ? h.command : undefined;
    if (typeof cmd !== "string") continue;
    for (const token of cmd.split(/\s+/)) {
      if (!/\.(py|mjs|js|sh)$/.test(token)) continue;
      const abs = token.startsWith("/") ? token : join(home, token);
      try {
        const body = await readFile(abs, "utf8");
        if (body.includes(LEAFMEM_HOOK_MARKER)) return true;
      } catch {
        // 脚本不存在/不可读 → 该条目不算聚合器，按普通条目处理
      }
    }
  }
  return false;
}

function entryReferencesLeafmem(entry: unknown): boolean {
  if (!isObject(entry)) return false;
  const hooks = isObject(entry.hooks) || Array.isArray(entry.hooks) ? entry.hooks : undefined;
  if (Array.isArray(hooks)) {
    return hooks.some((h) => {
      const cmd = isObject(h) ? h.command : undefined;
      return typeof cmd === "string" && cmd.includes(LEAFMEM_HOOK_MARKER);
    });
  }
  const cmd = entry.command;
  return typeof cmd === "string" && cmd.includes(LEAFMEM_HOOK_MARKER);
}

function shellQuote(value: string): string {
  return /^[A-Za-z0-9_/:=.,+-]+$/.test(value) ? value : `"${value.replaceAll('"', '\\"')}"`;
}

async function readJson(path: string): Promise<Record<string, unknown>> {
  try {
    const text = await readFile(path, "utf8");
    const parsed = JSON.parse(text);
    return isObject(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}
