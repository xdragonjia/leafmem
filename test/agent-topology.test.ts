import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getMemoryTopology, setMemoryTopology } from "../src/agents/manager.js";

async function writeHostMcp(home: string, hostDir: string, scopeId: string): Promise<void> {
  const dir = join(home, hostDir);
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, "mcp.json"),
    JSON.stringify({
      mcpServers: {
        leafmem: { command: "node", args: [], env: { LEAFMEM_SCOPE_TYPE: "agent", LEAFMEM_SCOPE_ID: scopeId } },
      },
    }),
  );
}

test("topology: kunlunxiaozhi-only install has primary scope kunlunxiaozhi (2026-08-10)", async () => {
  const home = await mkdtemp(join(tmpdir(), "leafmem-topo-klxz-"));
  try {
    await writeHostMcp(home, ".kunlunxiaozhi", "kunlunxiaozhi");
    const topo = await getMemoryTopology({ home });
    assert.equal(topo.configuredCount, 1);
    assert.equal(topo.primaryScopeId, "kunlunxiaozhi");
    assert.equal(topo.shared, true, "single-host is trivially shared");
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test("topology: workbuddy-first dual-host shared uses workbuddy as primary", async () => {
  const home = await mkdtemp(join(tmpdir(), "leafmem-topo-dual-"));
  try {
    await writeHostMcp(home, ".workbuddy", "workbuddy");
    await writeHostMcp(home, ".kunlunxiaozhi", "workbuddy");
    const topo = await getMemoryTopology({ home });
    assert.equal(topo.configuredCount, 2);
    assert.equal(topo.primaryScopeId, "workbuddy");
    assert.equal(topo.shared, true);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test("topology: split dual-host is not shared; setMemoryTopology(shared) lands on primary", async () => {
  const home = await mkdtemp(join(tmpdir(), "leafmem-topo-split-"));
  try {
    await writeHostMcp(home, ".kunlunxiaozhi", "kunlunxiaozhi");
    await writeHostMcp(home, ".workbuddy", "workbuddy");
    const split = await getMemoryTopology({ home });
    assert.equal(split.shared, false);
    // AGENT_IDS order puts workbuddy first → primary is workbuddy.
    assert.equal(split.primaryScopeId, "workbuddy");
    const merged = await setMemoryTopology(true, { home });
    assert.equal(merged.shared, true);
    assert.equal(merged.scopes.kunlunxiaozhi, "workbuddy");
    assert.equal(merged.scopes.workbuddy, "workbuddy");
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

// 2026-08-15: the injected discipline block names the scope the host actually
// writes to, so setMemoryTopology must refresh every configured host's block.
test("topology: discipline block scope follows the topology switch", async () => {
  const home = await mkdtemp(join(tmpdir(), "leafmem-topo-block-"));
  try {
    // Split start: each host's own scope, SOUL.md present for both.
    await writeHostMcp(home, ".workbuddy", "workbuddy");
    await writeHostMcp(home, ".kunlunxiaozhi", "kunlunxiaozhi");
    for (const dir of [".workbuddy", ".kunlunxiaozhi"]) {
      await writeFile(join(home, dir, "SOUL.md"), "# Soul\n\n- Rule.\n");
    }
    const merged = await setMemoryTopology(true, { home });
    assert.equal(merged.shared, true);
    for (const dir of [".workbuddy", ".kunlunxiaozhi"]) {
      const soul = await readFile(join(home, dir, "SOUL.md"), "utf8");
      assert.match(soul, /defaults writes to `agent:workbuddy`/, `${dir} block must point at the shared scope`);
      assert.doesNotMatch(soul, /defaults writes to `agent:kunlunxiaozhi`/);
    }
    // Switch back to isolated: each block names its own scope.
    await setMemoryTopology(false, { home });
    const wb = await readFile(join(home, ".workbuddy", "SOUL.md"), "utf8");
    const kx = await readFile(join(home, ".kunlunxiaozhi", "SOUL.md"), "utf8");
    assert.match(wb, /defaults writes to `agent:workbuddy`/);
    assert.match(kx, /defaults writes to `agent:kunlunxiaozhi`/);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test("B338: dsh installInstructions writes DSH-adapted block, not WorkBuddy template", async () => {
  const home = await mkdtemp(join(tmpdir(), "leafmem-b338-dsh-"));
  try {
    const dshDir = join(home, ".dsh");
    await mkdir(dshDir, { recursive: true });
    await writeFile(
      join(dshDir, "leafmem.json"),
      JSON.stringify({
        mcpServers: { leafmem: { command: "plugin:dsh-leafmem", args: [], env: { LEAFMEM_SCOPE_ID: "workbuddy", LEAFMEM_SCOPE_TYPE: "agent" } } },
      }),
    );
    await writeFile(join(dshDir, "AGENTS.md"), "# AGENTS\n\n- Rule.\n");
    const { installInstructions } = await import("../src/agents/manager.js");
    await installInstructions("dsh", { home });
    const block = await readFile(join(dshDir, "AGENTS.md"), "utf8");
    // DSH 三工具名在位
    assert.match(block, /leafmem_memory_recall/, "DSH recall tool name");
    assert.match(block, /leafmem_memory_remember/, "DSH remember tool name");
    assert.match(block, /leafmem_memory_update/, "DSH update tool name");
    // 禁出现 WB 家族工具名（只检指令正文，排除 HTML 注释里的解释文字）
    const body = block.replace(/<!--[\s\S]*?-->/g, "");
    assert.doesNotMatch(body, /memory_write/, "DSH has no memory_write");
    assert.doesNotMatch(body, /task_append/, "DSH has no task_append");
    // scope 从 leafmem.json 读（agent:workbuddy 共享池），非 agent:dsh
    assert.match(block, /agent:workbuddy/, "scope read from leafmem.json shared pool");
    assert.doesNotMatch(block, /agent:dsh/, "must not use AGENTS.dsh.scopeId");
    // 标记成对唯一
    assert.equal(block.split("leafmem-agent-instructions:start").length - 1, 1);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test("B338: dsh block survives topology refresh (setMemoryTopology calls installInstructions)", async () => {
  const home = await mkdtemp(join(tmpdir(), "leafmem-b338-topo-"));
  try {
    const dshDir = join(home, ".dsh");
    await mkdir(dshDir, { recursive: true });
    await writeFile(
      join(dshDir, "leafmem.json"),
      JSON.stringify({ mcpServers: { leafmem: { command: "plugin:dsh-leafmem", args: [], env: { LEAFMEM_SCOPE_ID: "workbuddy" } } } }),
    );
    await writeFile(join(dshDir, "AGENTS.md"), "# AGENTS\n");
    // 配置一个 WB 宿主使 topology 有 shared 判定对象
    await writeHostMcp(home, ".workbuddy", "workbuddy");
    await writeFile(join(home, ".workbuddy", "SOUL.md"), "# Soul\n");
    await setMemoryTopology(true, { home });
    const block = await readFile(join(dshDir, "AGENTS.md"), "utf8");
    assert.match(block, /leafmem_memory_recall/, "topology refresh must keep DSH-adapted block");
    const body = block.replace(/<!--[\s\S]*?-->/g, "");
    assert.doesNotMatch(body, /memory_write/, "topology refresh must not overwrite with WB template");
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
