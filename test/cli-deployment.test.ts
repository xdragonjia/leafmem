import { mkdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import { installHostHooks, leafmemCliPath } from "../src/agents/hooks.js";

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
