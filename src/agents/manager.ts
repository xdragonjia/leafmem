import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { defaultMemoryMcpStoragePath } from "../mcp/stdio.js";
import { versionLine, writeMarkedBlock } from "./marked-block.js";
import { resolveIdentityFile } from "./identity-path.js";
import { createLeafMem } from "../core/memory.js";
import { createWorkBuddyMemoryAdapter, writeWorkBuddyInstructions } from "../adapters/workbuddy.js";
import { openSqliteDatabase } from "../system/sqlite.js";
import { leafmemEnv } from "../system/env-compat.js";

// Phase 9 (2026-08-10): product positioned for WorkBuddy + 昆仑小智 only.
// Codex/Claude/Cursor/Copilot/Antigravity/TRAE removed per user decision.
export const AGENT_IDS = ["workbuddy", "kunlunxiaozhi", "dsh"] as const;

export type AgentId = (typeof AGENT_IDS)[number];

export type AgentInstallOptions = {
  home?: string;
  storagePath?: string;
  mcpPath?: string;
  sessionsRoot?: string;
  skipMcp?: boolean;
  skipImport?: boolean;
  /**
   * Memory topology (2026-08-08 dual-config per user request):
   * shared   = all WorkBuddy-family hosts write into the canonical
   *            agent:workbuddy scope (one memory pool, shared profile/recall)
   * isolated = each host keeps its own scope (agent:kunlunxiaozhi etc.)
   * Defaults to isolated so existing single-host installs are unaffected.
   *
   * 2026-08-11: when left undefined on an EXISTING install (upgrade path),
   * the already-configured LEAFMEM_SCOPE_ID is preserved instead of being
   * reset to the host's own scope.
   */
  sharedMemory?: boolean;
  skipInstructions?: boolean;
  /** 2026-08-11 hook architecture: skip registering host lifecycle hooks. */
  skipHooks?: boolean;
};

export type ResolvedAgentInstallOptions = {
  home: string;
  storagePath: string;
  mcpPath: string;
  sessionsRoot?: string;
  skipMcp: boolean;
  skipImport: boolean;
  skipInstructions: boolean;
  skipHooks: boolean;
  sharedMemory?: boolean;
};

export type AgentInstallResult = {
  agent: AgentId;
  mcp: "installed" | "skipped";
  import: "imported" | "skipped";
  instructions: "updated" | "skipped";
  hooks: "installed" | "skipped";
  importSummary?: Record<string, unknown>;
};

export type AgentStatus = {
  agent: AgentId;
  label: string;
  scopeId: string;
  paths: {
    configPath: string;
    instructionsPath?: string;
    sessionsRoot: string;
    storagePath: string;
    mcpPath: string;
  };
  mcp: {
    configured: boolean;
    storagePathMatches: boolean;
    command?: string;
    args?: string[];
  };
  instructions: {
    supported: boolean;
    installed: boolean;
  };
  sessions: {
    rootExists: boolean;
  };
  imported: {
    memories: number;
    tasks: number;
    source: string;
  };
};

type AgentDefinition = {
  label: string;
  scopeId: string;
  importBin?: string;
  defaultSessionsRoot(home: string): string;
  configPath(home: string): string;
  /**
   * Discipline file for the memory-workflow instruction block.
   * Pinned to the TOP of this file (right after its H1 title). We use
   * SOUL.md rather than MEMORY.md because SOUL.md is the host's primary
   * behavioral file and is loaded first — the memory workflow must outrank
   * every other rule. MEMORY.md stays a pure memory-content store.
   */
  instructionsPath?(home: string): string;
};

export const AGENTS: Record<AgentId, AgentDefinition> = {
  workbuddy: {
    label: "WorkBuddy",
    scopeId: "workbuddy",
    defaultSessionsRoot: (home) => join(home, ".workbuddy"),
    configPath: (home) => join(home, ".workbuddy", "mcp.json"),
    instructionsPath: (home) => resolveIdentityFile(home, ".workbuddy", "SOUL.md"),
  },
  kunlunxiaozhi: {
    label: "昆仑小智",
    scopeId: "kunlunxiaozhi",
    defaultSessionsRoot: (home) => join(home, ".kunlunxiaozhi"),
    configPath: (home) => join(home, ".kunlunxiaozhi", "mcp.json"),
    instructionsPath: (home) => resolveIdentityFile(home, ".kunlunxiaozhi", "SOUL.md"),
  },
  // DSH（DeepSeek Harness）：无 mcp.json——官方插件机制是 MCP 等价物。
  // configPath＝leafmem.json（leafmem 安装器写的宿主配置）。🔴 结构同构 mcpServers.leafmem.env
  // （topology/inspectMcp/writeJsonMcpConfig 零分支复用）；DSH 本身不消费此文件——
  // 它是 leafmem 侧的宿主配置权威，dsh-leafmem 插件读它取 scope（单一事实源）。
  dsh: {
    label: "DeepSeek Harness",
    scopeId: "dsh",
    defaultSessionsRoot: (home) => join(home, ".dsh"),
    configPath: (home) => join(home, ".dsh", "leafmem.json"),
    instructionsPath: (home) => join(home, ".dsh", "AGENTS.md"),
  },
};

export function resolveAgentOptions(options: AgentInstallOptions = {}): ResolvedAgentInstallOptions {
  return {
    home: options.home ?? leafmemEnv("AGENT_HOME") ?? homedir(),
    storagePath: options.storagePath ?? leafmemEnv("STORAGE_PATH") ?? defaultMemoryMcpStoragePath(),
    mcpPath: options.mcpPath ?? defaultAgentMcpPath(),
    sessionsRoot: options.sessionsRoot,
    skipMcp: options.skipMcp ?? false,
    skipImport: options.skipImport ?? false,
    skipInstructions: options.skipInstructions ?? false,
    skipHooks: options.skipHooks ?? false,
    sharedMemory: options.sharedMemory,
  };
}

export function isAgentId(value: string): value is AgentId {
  return (AGENT_IDS as readonly string[]).includes(value);
}

export function parseAgentTarget(target: string): AgentId[] {
  if (target === "all") {
    return [...AGENT_IDS];
  }
  if (isAgentId(target)) {
    return [target];
  }
  throw new Error(`Unsupported agent: ${target}`);
}

export function defaultAgentMcpPath(): string {
  return agentBinPath("leafmem-mcp");
}

export function agentBinPath(name: string): string {
  const current = fileURLToPath(import.meta.url);
  const dir = dirname(current);
  const rootDir = basename(dir) === "agents" ? dirname(dir) : dir;
  return join(rootDir, "bin", `${name}${extname(current)}`);
}

export async function installAgent(
  agent: AgentId,
  input: AgentInstallOptions | ResolvedAgentInstallOptions = {},
): Promise<AgentInstallResult> {
  const options = resolveAgentOptions(input);
  const result: AgentInstallResult = {
    agent,
    mcp: "skipped",
    import: "skipped",
    instructions: "skipped",
    hooks: "skipped",
  };

  if (!options.skipMcp) {
    await installMcp(agent, options);
    result.mcp = "installed";
  }
  if (!options.skipImport && AGENTS[agent].importBin) {
    result.importSummary = await importSessions(agent, options);
    result.import = "imported";
  }
  if (!options.skipImport && isWorkBuddyFamily(agent)) {
    result.importSummary = await installWorkBuddyTakeover(options, agent);
    result.import = "imported";
  }
  if (!options.skipInstructions) {
    const changed = await installInstructions(agent, options);
    result.instructions = changed ? "updated" : "skipped";
  }
  // 2026-08-11 hook architecture: register deterministic lifecycle hooks.
  // The hook bridge must recall/commit against the scope this host ACTUALLY
  // writes to (shared topology -> primary scope), so read it back from the
  // just-written mcp.json instead of assuming the host's own scope.
  // DSH 无 settings hooks 但需 CLI 降级通道；两宿主安装路径都必须验证部署产物。
  if (!options.skipHooks) {
    if (!isWorkBuddyFamily(agent)) {
      const { installHostHooks, leafmemCliPath } = await import("./hooks.js");
      await installHostHooks(agent, { home: options.home, scopeId: AGENTS[agent].scopeId });
      const deployed = await readFile(leafmemCliPath(options.home));
      const source = await readFile(new URL("../../ops/leafmem-cli.sh", import.meta.url));
      if (!source.equals(deployed)) throw new Error("leafmem-cli deployed content mismatch");
      result.hooks = "installed";
      return result;
    }
    try {
      const cfg = await readJsonObject(AGENTS[agent].configPath(options.home));
      const env = asObject(asObject(asObject(cfg.mcpServers).leafmem).env);
      const hookScopeId = stringValue(env.LEAFMEM_SCOPE_ID) ?? AGENTS[agent].scopeId;
      const { installHostHooks, leafmemCliPath } = await import("./hooks.js");
      await installHostHooks(agent, { home: options.home, scopeId: hookScopeId });
      // 安装结果不能只靠上游 try/catch：CLI 是自动化主通道，部署文件必须在位。
      // 读路径存在性与权限；内容一致校验由 installLeafmemCli 在复制时完成。
      const { stat, readFile: readCli } = await import("node:fs/promises");
      const cliPath = leafmemCliPath(options.home);
      const cliStat = await stat(cliPath);
      if (!cliStat.isFile() || (cliStat.mode & 0o111) === 0) {
        throw new Error(`leafmem-cli not executable after install: ${cliPath}`);
      }
      const source = await readCli(new URL("../../ops/leafmem-cli.sh", import.meta.url));
      const deployed = await readCli(cliPath);
      if (!source.equals(deployed)) throw new Error("leafmem-cli deployed content mismatch");
      result.hooks = "installed";
    } catch (error) {
      // Hook 注册本身可因宿主能力缺失降级；但本包已实际启动的 CLI 复制/校验失败
      // 是分发失败，不能返回 skipped 让旧副本继续被当作已更新。
      throw new Error(`host hook/CLI installation failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  return result;
}

export async function importSessions(
  agent: AgentId,
  input: AgentInstallOptions | ResolvedAgentInstallOptions = {},
): Promise<Record<string, unknown>> {
  const options = resolveAgentOptions(input);
  const config = AGENTS[agent];
  if (!config.importBin) {
    return { skipped: true, reason: "session import is not supported for this agent" };
  }
  const importerPath = agentBinPath(config.importBin);
  const args = nodeScriptArgs(importerPath);
  args.push(options.sessionsRoot ?? config.defaultSessionsRoot(options.home));
  args.push("--storage-path", options.storagePath, "--scope-type", "agent", "--scope-id", config.scopeId);
  const output = await execFileAsync(process.execPath, args);
  return parseJsonOutput(output.stdout);
}

export async function installInstructions(
  agent: AgentId,
  input: AgentInstallOptions | ResolvedAgentInstallOptions = {},
): Promise<boolean> {
  const options = resolveAgentOptions(input);
  const path = AGENTS[agent].instructionsPath?.(options.home);
  if (!path) {
    return false;
  }
  if (isWorkBuddyFamily(agent)) {
    // Pin the memory workflow to the TOP of SOUL.md — the host loads SOUL.md
    // first, so the workflow outranks every other behavioral rule.
    // 2026-08-15: the discipline block must name the scope this host ACTUALLY
    // writes to. Shared topology → agent:workbuddy for BOTH hosts; isolated →
    // each host's own scope. Read the effective scope back from mcp.json
    // (written just above by installMcp, honoring the topology) — same
    // strategy the hook installer uses.
    let effectiveScopeId = AGENTS[agent].scopeId;
    try {
      const cfg = await readJsonObject(AGENTS[agent].configPath(options.home));
      const env = asObject(asObject(asObject(cfg.mcpServers).leafmem).env);
      effectiveScopeId = stringValue(env.LEAFMEM_SCOPE_ID) ?? effectiveScopeId;
    } catch {
      // mcp.json unreadable (e.g. --skip-mcp on a fresh host): fall back to
      // the host's own scope.
    }
    const changed = await writeWorkBuddyInstructions(
      path,
      workBuddyUpdateCommand(agent),
      "top",
      effectiveScopeId,
    );
    // Migration (0.3.0): pre-0.3.0 installs wrote the discipline block into
    // MEMORY.md. Now that it lives in SOUL.md, strip any stale block from
    // MEMORY.md so the two files never disagree.
    await migrateInstructionsOutOfMemoryMd(agent, options.home);
    return changed;
  }
  // B338（2026-12-25）：DSH 只有 leafmem_memory_{recall,remember,update} 三工具，
  // 通用 instructionBlock 的 memory_write/task_append/commit 工具名＋agent:dsh scope
  // 对 DSH 双错（插件按 ~/.dsh/leafmem.json 硬绑 agent:workbuddy）。此分支覆盖
  // installAgent/update/repair/setMemoryTopology 全部调用方（它们都经 installInstructions）。
  if (agent === "dsh") {
    return (await writeMarkedBlock(path, await dshInstructionBlock(options.home))).changed;
  }
  return (await writeMarkedBlock(path, instructionBlock(agent))).changed;
}

/**
 * DSH-adapted discipline block (B338). Source of truth for wording = the hand-maintained
 * AGENTS.dsh block (2026-12-03); this function makes every product refresh path write the
 * SAME adapted content instead of the WorkBuddy-family template. Scope is read from
 * ~/.dsh/leafmem.json (the plugin hard-binds it), never from AGENTS.dsh.scopeId.
 */
async function dshInstructionBlock(home: string): Promise<string> {
  let scopeId = "workbuddy";
  try {
    const cfg = await readJsonObject(join(home, ".dsh", "leafmem.json"));
    const env = asObject(asObject(asObject(cfg.mcpServers).leafmem).env);
    scopeId = stringValue(env.LEAFMEM_SCOPE_ID) ?? scopeId;
  } catch {
    // leafmem.json unreadable: fall back to the shared-pool default the plugin uses.
  }
  return `<!-- leafmem-agent-instructions:start -->
${versionLine()}
<!-- 🔴 DSH 适配（B338 产品源承载，2026-12-25）：DSH 只有 leafmem_memory_{recall,remember,update}
     三工具，无 memory_write/task_append/commit；scope 由插件按 ~/.dsh/leafmem.json 硬绑
     （agent:${scopeId} 共享池），禁模型传 scope。本块由 installInstructions dsh 分支统一写入，
     update/install/repair/topology 全调用方同源，禁手工另写。 -->
Memory lookup（DSH 通道）:

- 任务可能依赖用户偏好/既往决策/项目约定/排错史时，先 \`leafmem_memory_recall(action:"recall", message:<当前请求原话>)\`。插件已在 pre-step 注入记忆块时**直接用不重复召回**；琐碎自足请求可跳过。
- 长任务关键子步完成或决策时，用 \`leafmem_memory_remember\` 写一条**自足原子记录**（结论先行＋上下文，100–6000 字符，kind 取 lesson/decision/experience/preference/principle/note，importance/confidence 传数字，tags 平铺数组）。**禁把过程流水当 durable**。
- 🔴 **追加/纠正既有条目优先 \`leafmem_memory_update\`（先 recall 取 id）**；\`remember\` 可能破坏性合并同 kind+tags 高相似条目——响应含 \`merged=true\` 与原 \`createdAt\` 时立即核查，非预期合并则换 kind 另立。
- 收尾把本次会话的可复用教训/决策写成 durable（不是会话摘要）；矛盾表述写「used X until <date>, now Y because …」。
- **降级**：三工具不可用 → \`bash ~/.leafmem/leafmem-cli.sh\`（PRIMARY 降级通道，同库同 scope）→ conversation_search（只读）。禁直写 SQLite。
<!-- leafmem-agent-instructions:end -->`;
}

/** Remove a legacy leafmem discipline block from MEMORY.md (pre-0.3.0 location). */
async function migrateInstructionsOutOfMemoryMd(agent: AgentId, home: string): Promise<void> {
  const start = "<!-- leafmem-agent-instructions:start -->";
  const end = "<!-- leafmem-agent-instructions:end -->";
  const memoryPath = join(AGENTS[agent].defaultSessionsRoot(home), "MEMORY.md");
  const current = await readText(memoryPath);
  const startIndex = current.indexOf(start);
  const endIndex = current.indexOf(end);
  if (startIndex === -1 || endIndex === -1 || endIndex <= startIndex) {
    return; // no legacy block, nothing to migrate
  }
  const before = current.slice(0, startIndex).trimEnd();
  const after = current.slice(endIndex + end.length).trimStart();
  const next = [before, after].filter(Boolean).join("\n\n");
  await writeText(memoryPath, next ? `${next}\n` : "");
}

export async function getAgentStatuses(
  input: AgentInstallOptions | ResolvedAgentInstallOptions = {},
): Promise<AgentStatus[]> {
  return await Promise.all(AGENT_IDS.map((agent) => getAgentStatus(agent, input)));
}

export async function getAgentStatus(
  agent: AgentId,
  input: AgentInstallOptions | ResolvedAgentInstallOptions = {},
): Promise<AgentStatus> {
  const options = resolveAgentOptions(input);
  const config = AGENTS[agent];
  const sessionsRoot = options.sessionsRoot ?? config.defaultSessionsRoot(options.home);
  const instructionsPath = config.instructionsPath?.(options.home);
  const mcp = await inspectMcpConfig(agent, options);
  const installedInstructions = instructionsPath
    ? await textIncludes(instructionsPath, "leafmem-agent-instructions:start")
    : false;

  return {
    agent,
    label: config.label,
    scopeId: config.scopeId,
    paths: {
      configPath: config.configPath(options.home),
      instructionsPath,
      sessionsRoot,
      storagePath: options.storagePath,
      mcpPath: options.mcpPath,
    },
    mcp,
    instructions: {
      supported: Boolean(instructionsPath),
      installed: installedInstructions,
    },
    sessions: {
      rootExists: await pathExists(sessionsRoot),
    },
    imported: await countImported(agent, options.storagePath),
  };
}

async function installMcp(agent: AgentId, options: ResolvedAgentInstallOptions): Promise<void> {
  await writeJsonMcpConfig(AGENTS[agent].configPath(options.home), agent, options);
  // DSH：leafmem.json 只是宿主配置；真正的 recall/capture 通道是 dsh-leafmem 插件
  // （ops/dsh-plugin/，安装器 installAgent("dsh") 负责 profile 挂载，见 L4）。
}

async function inspectMcpConfig(
  agent: AgentId,
  options: ResolvedAgentInstallOptions,
): Promise<AgentStatus["mcp"]> {
  const config = await readJsonObject(AGENTS[agent].configPath(options.home));
  const server = asObject(asObject(config.mcpServers).leafmem);
  const env = asObject(server.env);
  const args = stringArray(server.args);
  return {
    configured: Object.keys(server).length > 0,
    storagePathMatches: leafmemEnv("STORAGE_PATH", env) === options.storagePath,
    command: stringValue(server.command),
    args,
  };
}

async function countImported(agent: AgentId, storagePath: string): Promise<AgentStatus["imported"]> {
  const source = agent === "workbuddy" ? "workbuddy_import" : `${agent}_session_import`;
  if (!(await pathExists(storagePath))) {
    return { memories: 0, tasks: 0, source };
  }

  const db = openSqliteDatabase(storagePath);
  try {
    const memories = agent === "workbuddy"
      ? (
          db.prepare(
            "SELECT COUNT(*) AS count FROM memory_items WHERE source IN ('workbuddy_import', 'workbuddy_native_import')",
          ).get() as { count?: number } | undefined
        )?.count ?? 0
      : (
          db.prepare("SELECT COUNT(*) AS count FROM memory_items WHERE source = ?").get(source) as
            | { count?: number }
            | undefined
        )?.count ?? 0;
    const tasks =
      (
        db.prepare("SELECT COUNT(*) AS count FROM task_context WHERE task_id LIKE ?").get(`${agent}:%`) as
          | { count?: number }
          | undefined
      )?.count ?? 0;
    return { memories, tasks, source };
  } finally {
    db.close();
  }
}



async function writeJsonMcpConfig(
  configPath: string,
  format: AgentId,
  options: ResolvedAgentInstallOptions,
): Promise<void> {
  const config = await readJsonObject(configPath);
  const servers = asObject(config.mcpServers);
  // Merge instead of overwrite (2026-08-06): keep user-customized env entries
  // (reranker/embedding/api keys) and an existing absolute node command intact;
  // only set/update the core leafmem fields. Overwriting would silently drop
  // LEAFMEM_RERANK_*, LEAFMEM_EMBEDDINGS_*, OPENAI_API_KEY, DEEPSEEK_API_KEY
  // and replace the absolute node path with a PATH-dependent bare "node".
  const existing = asObject(servers.leafmem);
  const existingEnv = asObject(existing.env);
  // Phase 9: both remaining hosts are WorkBuddy-family (workbuddy/kunlunxiaozhi).
  // sharedMemory → single pool at the primary scope (the first configured
  // host's own scope; workbuddy-first installs → agent:workbuddy,
  // 昆仑小智-only installs → agent:kunlunxiaozhi). Memories + graph + profile
  // + active all share it. Upgrade-safety (2026-08-11): when sharedMemory is
  // unspecified (upgrade / repair path), preserve the already-configured
  // LEAFMEM_SCOPE_ID instead of resetting it to the host's own scope.
  // NOTE: the file-import path (installWorkBuddyTakeover) resolves its scope
  // through this same function — the two must never disagree.
  const scopeId = await resolveEffectiveScopeId(format, options);
  const coreEnv = {
    LEAFMEM_STORAGE_PATH: options.storagePath,
    LEAFMEM_SCOPE_TYPE: "agent",
    LEAFMEM_SCOPE_ID: scopeId,
    LEAFMEM_WORKBUDDY_HOME: AGENTS[format].defaultSessionsRoot(options.home),
  };
  const env = { ...existingEnv, ...coreEnv };
  const command =
    typeof existing.command === "string" && existing.command.trim() !== ""
      ? existing.command
      : "node";
  // WorkBuddy/KLXZ ≥5.5.1 inject defer_loading:true for MCP servers lacking an
  // explicit boolean (verified in the host's app.asar, buildDesiredConfigs),
  // which defers the 4 leafmem tools behind ToolSearch indexing — flaky in
  // long sessions and a repeat misjudgment source in automation sessions
  // (2026-09-04 incident). An explicit false is honored by the host and
  // registers the tools directly, so always write it here.
  servers.leafmem = { command, args: [options.mcpPath], env, defer_loading: false };
  config.mcpServers = servers;
  await writeJson(configPath, config);
}

/**
 * The scope this host's LeafMem connector actually writes to. Shared by the
 * MCP env writer and the file-import path so the two can never disagree.
 *
 * 2026-08-11 incident: the import path hardcoded the host's own scope while
 * installMcp honored the shared topology, so a shared kunlunxiaozhi install
 * wrote 167 duplicate six-file import records into agent:kunlunxiaozhi even
 * though the pool (and the identical workbuddy-scope copies) already held them.
 */
async function resolveEffectiveScopeId(
  format: AgentId,
  options: ResolvedAgentInstallOptions,
): Promise<string> {
  const config = await readJsonObject(AGENTS[format].configPath(options.home));
  const existingEnv = asObject(asObject(asObject(config.mcpServers).leafmem).env);
  const existingScopeId = stringValue(existingEnv.LEAFMEM_SCOPE_ID);
  const { primaryScopeId } = await getMemoryTopology({ home: options.home });
  return options.sharedMemory === undefined && existingScopeId
    ? existingScopeId
    : options.sharedMemory
      ? primaryScopeId
      : AGENTS[format].scopeId;
}

async function installWorkBuddyTakeover(
  options: ResolvedAgentInstallOptions,
  agent: AgentId = "workbuddy",
): Promise<Record<string, unknown>> {
  // 2026-08-11 import redesign: mechanical per-line import produced hundreds
  // of fragmented records (isolated headings, structural symbols, split list
  // items, even literal credentials). The install path no longer shards the
  // six discipline files. Instead it records a *pending distillation* state;
  // the host agent (which has an LLM and reads these files anyway in the
  // install guide's profile step) distills each file into a few coherent
  // paragraph-unit memories and writes them via memory_write. See
  // INSTALL-*.md step 7.5.
  const scopeId = await resolveEffectiveScopeId(agent, options);
  const adapter = createWorkBuddyMemoryAdapter({
    memory: createLeafMem({ storagePath: options.storagePath }),
    defaultScopes: [{ type: "agent", id: scopeId }],
    files: { homePath: AGENTS[agent].defaultSessionsRoot(options.home) },
  });
  const fingerprint = await adapter.sourceFingerprint();
  const statePath = join(dirname(options.storagePath), "import-state.json");
  const state = asObject(await readJsonObject(statePath));
  const perHost = asObject(state[agent]);
  const previousPending = perHost.pending === true;
  const changed = stringValue(perHost.fingerprint) !== fingerprint;
  if (!changed && !previousPending) {
    return { imported: 0, skippedAsUnchanged: true, pendingDistillation: false };
  }
  // Mark pending so the console/install guide can surface "distillation not
  // yet done by the host agent". Cleared by the host after distillation.
  await writeJson(statePath, {
    ...state,
    [agent]: { ...perHost, fingerprint, pending: true, pendingAt: new Date().toISOString() },
  });
  return { imported: 0, pendingDistillation: true, fingerprint };
}

function workBuddyUpdateCommand(agent: AgentId = "workbuddy"): string {
  return `node ${shellQuote(agentBinPath("leafmem-agent"))} update ${agent}`;
}

/** Hosts that share the WorkBuddy-family adapter/takeover/instructions format. */
function isWorkBuddyFamily(agent: AgentId): boolean {
  return agent === "workbuddy" || agent === "kunlunxiaozhi";
}

function instructionBlock(agent: AgentId): string {
  const scopeId = AGENTS[agent].scopeId;
  return `<!-- leafmem-agent-instructions:start -->
${versionLine()}
Memory lookup:

- If a task may depend on user-specific preferences, prior project decisions, repo conventions, or earlier troubleshooting history, query LeafMem before answering or editing. Prefer a lightweight \`memory_recall\` call with \`action: "recall"\` using the current request. For cross-agent continuity, omit scope first so LeafMem can search the shared user memory store; for narrow lookups or durable writes, use \`agent:${scopeId}\`. Skip this for trivial, fully self-contained requests.
- During long-running or multi-step tasks, call \`memory_write\` with \`action: "task_append"\` at each key sub-step completion or decision (taskId + role + content), so later sessions can restore progress via \`memory_recall\` \`action: "task_window"\`.
- After substantial work or when closing a session, distill the session with the current host model and call \`memory_write\` with \`action: "commit"\`, the rolling summary, any new transcript entries, and durable facts/preferences/decisions. Use \`agent:${scopeId}\` for the session memory unless a narrower project/repo scope is clearly available.
<!-- leafmem-agent-instructions:end -->`;
}






function nodeScriptArgs(path: string): string[] {
  return extname(path) === ".ts" ? ["--import", "tsx", path] : [path];
}

async function readText(path: string): Promise<string> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") {
      return "";
    }
    throw error;
  }
}

async function writeText(path: string, content: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, content, "utf8");
}

async function readJsonObject(path: string): Promise<Record<string, unknown>> {
  const text = await readText(path);
  if (!text.trim()) {
    return {};
  }
  return asObject(JSON.parse(text));
}

async function writeJson(path: string, value: Record<string, unknown>): Promise<void> {
  await writeText(path, `${JSON.stringify(value, null, 2)}\n`);
}

function asObject(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function stringArray(value: unknown): string[] | undefined {
  return Array.isArray(value) && value.every((entry) => typeof entry === "string") ? value : undefined;
}



function shellQuote(value: string): string {
  return /^[A-Za-z0-9_/:=.,+-]+$/.test(value) ? value : `'${value.replaceAll("'", "'\\''")}'`;
}

async function textIncludes(path: string, needle: string): Promise<boolean> {
  return (await readText(path)).includes(needle);
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path, constants.F_OK);
    return true;
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") {
      return false;
    }
    throw error;
  }
}

function parseJsonOutput(stdout: string): Record<string, unknown> {
  const parsed = JSON.parse(stdout || "{}") as unknown;
  return asObject(parsed);
}


function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error;
}

/** Phase 9: memory topology = whether the two hosts share one scope pool.
 * shared  → both mcp.json LEAFMEM_SCOPE_ID === "workbuddy"
 * isolated → each host keeps its own scopeId */
export type MemoryTopology = {
  shared: boolean;
  /** per-host observed scope id from mcp.json env (undefined if host not configured) */
  scopes: Partial<Record<AgentId, string>>;
  /**
   * Canonical primary scope (the first configured host's own scope, in AGENT_IDS
   * order). Shared topology = every configured host lands here. Never assume
   * "workbuddy": a 昆仑小智-only install has primary = kunlunxiaozhi.
   */
  primaryScopeId: string;
  /** number of configured hosts */
  configuredCount: number;
};

export async function getMemoryTopology(
  input: AgentInstallOptions = {},
): Promise<MemoryTopology> {
  const options = resolveAgentOptions(input);
  const scopes: Partial<Record<AgentId, string>> = {};
  for (const agent of AGENT_IDS) {
    const cfg = await readJsonObject(AGENTS[agent].configPath(options.home));
    const env = asObject(asObject(asObject(cfg.mcpServers).leafmem).env);
    const id = stringValue(env.LEAFMEM_SCOPE_ID);
    if (typeof id === "string" && id.trim() !== "") scopes[agent] = id;
  }
  const values = Object.values(scopes);
  // Primary scope = the first configured host's own scope (AGENT_IDS order).
  // Shared = all configured hosts (1+) landed in that primary scope.
  // Single-host installs are trivially "shared" (nothing to split from).
  const firstAgent = AGENT_IDS.find((agent) => scopes[agent] !== undefined);
  const primaryScopeId = firstAgent ? AGENTS[firstAgent].scopeId : AGENTS[AGENT_IDS[0]!].scopeId;
  const shared = values.length > 0 && values.every((v) => v === primaryScopeId);
  return { shared, scopes, primaryScopeId, configuredCount: values.length };
}

export async function setMemoryTopology(
  shared: boolean,
  input: AgentInstallOptions = {},
): Promise<MemoryTopology> {
  const options = resolveAgentOptions(input);
  const { primaryScopeId } = await getMemoryTopology(options);
  for (const agent of AGENT_IDS) {
    const path = AGENTS[agent].configPath(options.home);
    const cfg = await readJsonObject(path);
    const servers = asObject(cfg.mcpServers);
    const server = asObject(servers.leafmem);
    if (Object.keys(server).length === 0) continue; // host not configured
    const env = asObject(server.env);
    env.LEAFMEM_SCOPE_TYPE = "agent";
    env.LEAFMEM_SCOPE_ID = shared ? primaryScopeId : AGENTS[agent].scopeId;
    server.env = env;
    // Self-heal (2026-09-04): guarantee defer_loading:false on every topology
    // write so hosts that defaulted it to true get corrected even when the
    // entry predates the installer fix.
    server.defer_loading = false;
    servers.leafmem = server;
    cfg.mcpServers = servers;
    await writeJson(path, cfg);
  }
  // 2026-08-15: the discipline block names the scope the host writes to, so a
  // topology switch must refresh every configured host's instructions block
  // (installInstructions re-reads the effective scope from mcp.json).
  const topology = await getMemoryTopology(options);
  for (const agent of AGENT_IDS) {
    if (topology.scopes[agent] === undefined) continue; // host not configured
    try {
      await installInstructions(agent, options);
    } catch {
      // Instruction refresh is best-effort; the next install/update reconciles.
    }
  }
  return topology;
}

function execFileAsync(
  file: string,
  args: string[],
  timeout = 0,
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile(file, args, { encoding: "utf8", timeout }, (error, stdout, stderr) => {
      if (error) {
        const detail = stderr.trim() || stdout.trim() || error.message;
        reject(new Error(`${file} ${args.join(" ")} failed: ${detail}`));
        return;
      }
      resolve({ stdout, stderr });
    });
  });
}
