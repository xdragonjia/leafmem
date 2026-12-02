import { mkdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import { installHostHooks, leafmemCliPath } from "../src/agents/hooks.js";
import { installAgent } from "../src/agents/manager.js";

// 2026-12-02 分发边界：安装到运行目录是设计，复制失败必须报错，不能静默留旧版。
test("host install: bundled CLI reaches stable home with identical bytes and executable mode", async () => {
  const home = await mkdir(join(tmpdir(), `leafmem-cli-${Date.now()}-${Math.random()}`), { recursive: true });
  try {
    await installHostHooks("workbuddy", { home });
    const installed = await readFile(leafmemCliPath(home));
    const bundled = await readFile("ops/leafmem-cli.sh");
    assert.deepEqual(installed, bundled);
    assert.equal((await import("node:fs/promises").then(fs => fs.stat(leafmemCliPath(home)))).mode & 0o111, 0o111);
  } finally { await rm(home, { recursive: true, force: true }); }
});

// 阻断性部署不能被 installAgent 的 best-effort catch 伪装成 skipped。
test("host install: an undeployable CLI rejects instead of silently keeping a stale copy", async () => {
  const home = await mkdir(join(tmpdir(), `leafmem-cli-blocked-${Date.now()}-${Math.random()}`), { recursive: true });
  try {
    // root 无 chmod 0 限制，故把预期目标做成目录，可靠制造 copyFile EISDIR。
    await mkdir(join(home, ".leafmem"), { recursive: true });
    await mkdir(leafmemCliPath(home));
    await mkdir(join(home, ".workbuddy"), { recursive: true });
    await import("node:fs/promises").then(fs => fs.writeFile(join(home, ".workbuddy", "mcp.json"), "{}"));
    await assert.rejects(() => installHostHooks("workbuddy", { home }), /EISDIR|directory/);
    await assert.rejects(() => installAgent("workbuddy", { home, skipMcp: true, skipImport: true }), /EISDIR|directory/);
    assert.equal((await stat(leafmemCliPath(home))).isDirectory(), true);
  } finally { await rm(home, { recursive: true, force: true }); }
});

test("DSH install: no settings hook is faked, but the CLI fallback is really deployed", async () => {
  const home = await mkdir(join(tmpdir(), `leafmem-cli-dsh-${Date.now()}-${Math.random()}`), { recursive: true });
  try {
    const result = await installAgent("dsh", { home, skipMcp: true, skipImport: true, skipInstructions: true });
    assert.equal(result.hooks, "installed");
    assert.deepEqual(await readFile(leafmemCliPath(home)), await readFile("ops/leafmem-cli.sh"));
    await assert.rejects(() => stat(join(home, ".dsh", "settings.json")), /ENOENT/);
  } finally { await rm(home, { recursive: true, force: true }); }
});
