import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { PlatformMemoryService } from "../platform/types.js";
import type { BridgeRegistry } from "../bridge/base.js";
import type { InspectEventStore } from "../inspect/types.js";
import { ProjectStore } from "../auth/project.js";
import { isValidApiKeyFormat } from "../auth/keys.js";
import type { AgentInstallOptions } from "../agents/manager.js";
import { handleMemoryRoutes } from "./routes-memory.js";
import { handleRecallRoutes } from "./routes-recall.js";
import { handlePurposeRoutes } from "./routes-purpose.js";
import { handleBridgeRoutes } from "./routes-bridge.js";
import { handleProjectRoutes } from "./routes-project.js";
import { handleConsoleRoutes } from "./routes-console.js";
import { handleAgentRoutes } from "./routes-agents.js";

// 产品版本单一权威＝package.json（dist/http/server.js → ../../package.json；src 运行态同样两级）
import { readFileSync } from "node:fs";
const PRODUCT_VERSION: string = (() => {
  try {
    const url = new URL("../../package.json", import.meta.url);
    return (JSON.parse(readFileSync(url, "utf8")) as { version?: string }).version ?? "unknown";
  } catch {
    return "unknown";
  }
})();

// ---------------------------------------------------------------------------
// Server types
// ---------------------------------------------------------------------------

export type LeafMemServerOptions = {
  platform: PlatformMemoryService;
  projects: ProjectStore;
  bridges?: BridgeRegistry;
  events?: InspectEventStore;
  port?: number;
  host?: string;
  /** Path to the console static assets directory. Defaults to src/console/ */
  consolePath?: string;
  /**
   * 2026-08-10: when provided, the console HTML is served with this API key
   * injected so the local console auto-connects with zero manual input.
   * The console binds to 127.0.0.1 only, so this does not widen exposure.
   */
  consoleApiKey?: string;
  agents?: Pick<AgentInstallOptions, "home" | "storagePath" | "mcpPath">;
};

export type RequestContext = {
  platform: PlatformMemoryService;
  projects: ProjectStore;
  projectId: string;
  /** API 凭据已认证可访问的本地 purpose 宿主身份；不是请求方可自报的 scope。 */
  purposeScopeIds?: string[];
  bridges?: BridgeRegistry;
  events?: InspectEventStore;
  agents?: Pick<AgentInstallOptions, "home" | "storagePath" | "mcpPath">;
};

// ---------------------------------------------------------------------------
// Server
// ---------------------------------------------------------------------------

export function createLeafMemServer(options: LeafMemServerOptions) {
  const port = options.port ?? 3377;
  const host = options.host ?? "127.0.0.1";

  const server = createServer(async (req, res) => {
    // CORS
    // Console 与本地 API 同源即可，不授予任意网页读取本机人格/记忆凭据的跨源权限。
    const origin = req.headers.origin;
    if (origin) {
      try {
        const parsed = new URL(origin);
        const loopback = ["127.0.0.1", "localhost", "::1"].includes(parsed.hostname);
        if (loopback) res.setHeader("Access-Control-Allow-Origin", origin);
      } catch { /* unknown origin gets no CORS grant */ }
    }
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, PATCH, DELETE, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");

    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }

    const url = new URL(req.url ?? "/", `http://${host}:${port}`);
    const pathname = url.pathname;

    // Health check (no auth required)
    if (pathname === "/v1/health" && req.method === "GET") {
      // 🔴 2026-11-29 修：版本硬编码 0.1.0 与 package.json 漂移（双写点）——读 package.json 单一权威
      json(res, 200, { status: "ok", version: PRODUCT_VERSION });
      return;
    }

    // Console static files (no auth required)
    if (pathname === "/console" || pathname.startsWith("/console/")) {
      serveConsole(req, res, pathname, options.consolePath, options.consoleApiKey);
      return;
    }

    if (pathname.startsWith("/v1/purpose/") && origin && !isTrustedConsoleOrigin(origin, req.headers.host ?? `${host}:${port}`)) {
      json(res, 403, { error: "cross-origin purpose API access denied" }); return;
    }

    // Auth
    const apiKey = extractApiKey(req);
    if (!apiKey || !isValidApiKeyFormat(apiKey)) {
      json(res, 401, { error: "Missing or invalid API key" });
      return;
    }

    const project = options.projects.resolveKey(apiKey);
    if (!project) {
      json(res, 401, { error: "Invalid API key" });
      return;
    }

    const ctx: RequestContext = {
      platform: options.platform,
      projects: options.projects,
      projectId: project.id,
      purposeScopeIds: project.purposeScopeIds ?? [],
      bridges: options.bridges,
      events: options.events,
      agents: options.agents,
    };

    try {
      // Route dispatch
      if (pathname === "/v1/me/project" && req.method === "GET") {
        await handleProjectRoutes(req, res, ctx);
      } else if (pathname.startsWith("/v1/memories")) {
        await handleMemoryRoutes(req, res, ctx, pathname, url);
      } else if (pathname === "/v1/recall" || pathname === "/v1/turns/capture") {
        await handleRecallRoutes(req, res, ctx, pathname);
      } else if (pathname.startsWith("/v1/purpose/")) {
        await handlePurposeRoutes(req, res, ctx, pathname);
      } else if (pathname.startsWith("/v1/bridge/")) {
        await handleBridgeRoutes(req, res, ctx, pathname);
      } else if (pathname.startsWith("/v1/agents/")) {
        await handleAgentRoutes(req, res, ctx, pathname);
      } else if (pathname === "/v1/stats" || pathname === "/v1/governance" || pathname === "/v1/scopes" || (pathname === "/v1/graph" || pathname === "/v1/graph/entity" || pathname === "/v1/graph/relation-memories" || pathname === "/v1/docs" || pathname === "/v1/tasks" || pathname === "/v1/tasks/detail") || pathname === "/v1/events" || pathname === "/v1/thinking/flow" || pathname.startsWith("/v1/inspect/")) {
        await handleConsoleRoutes(req, res, ctx, pathname, url);
      } else {
        json(res, 404, { error: "Not found" });
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      json(res, 500, { error: message });
    }
  });

  // 2026-08-16 flaky CI fix: tests that picked a random fixed port collided
  // under the parallel test runner (two files drew the same port; macOS
  // SO_REUSEADDR lets both binds succeed, requests get round-robined to the
  // wrong server, and assertions hit an empty store). Support port 0 → OS
  // assigns a free port, and `address` reports the ACTUAL bound port.
  let boundPort = port;
  return {
    server,
    listen() {
      return new Promise<void>((resolve) => {
        server.listen(port, host, () => {
          const addr = server.address();
          if (addr && typeof addr === "object") {
            boundPort = addr.port;
          }
          resolve();
        });
      });
    },
    close() {
      return new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
    },
    get address() {
      return `http://${host}:${boundPort}`;
    },
  };
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function isTrustedConsoleOrigin(origin: string, requestHost: string): boolean {
  try {
    const parsed = new URL(origin);
    const requested = new URL(`http://${requestHost}`);
    return ["http:", "https:"].includes(parsed.protocol)
      && ["127.0.0.1", "localhost", "::1"].includes(parsed.hostname)
      && ["127.0.0.1", "localhost", "::1"].includes(requested.hostname)
      && parsed.host === requested.host;
  } catch { return false; }
}

function extractApiKey(req: IncomingMessage): string | null {
  const auth = req.headers.authorization;
  if (auth?.startsWith("Bearer ")) {
    return auth.slice(7).trim();
  }
  return null;
}

export function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
}

export function bindAuthorizedContext(projectId: string, value: unknown): Record<string, unknown> {
  const bodyContext =
    value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  return {
    ...bodyContext,
    projectId,
  };
}

export async function readBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      try {
        const text = Buffer.concat(chunks).toString("utf8");
        resolve(text ? JSON.parse(text) : {});
      } catch (err) {
        reject(err);
      }
    });
    req.on("error", reject);
  });
}

// ---------------------------------------------------------------------------
// Console static file server
// ---------------------------------------------------------------------------

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
};


/** Inject the auto-connect API key into the console HTML so users land on data. */
function injectConsoleKey(html: string, apiKey?: string): string {
  if (!apiKey) return html;
  const snippet = `<script>window.__LEAFMEM_API_KEY__=${JSON.stringify(apiKey)};</script>`;
  if (html.includes("</head>")) return html.replace("</head>", `${snippet}</head>`);
  return snippet + html;
}

function resolveConsolePath(customPath?: string): string {
  if (customPath) return customPath;
  // Default: resolve relative to this file's directory → ../console/
  try {
    const thisDir = path.dirname(fileURLToPath(import.meta.url));
    return path.resolve(thisDir, "..", "console");
  } catch {
    return path.resolve("src", "console");
  }
}

function serveConsole(
  _req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
  customPath?: string,
  consoleApiKey?: string,
): void {
  const baseDir = resolveConsolePath(customPath);

  // Strip /console prefix
  let relative = pathname.replace(/^\/console\/?/, "") || "index.html";
  if (relative === "") relative = "index.html";

  const filePath = path.join(baseDir, relative);

  // Security: prevent path traversal
  if (!filePath.startsWith(baseDir)) {
    res.writeHead(403);
    res.end("Forbidden");
    return;
  }

  try {
    if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      // SPA fallback: serve index.html for unknown routes
      const indexPath = path.join(baseDir, "index.html");
      if (fs.existsSync(indexPath)) {
        const content = injectConsoleKey(fs.readFileSync(indexPath, "utf8"), consoleApiKey);
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Content-Security-Policy": "default-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'" });
        res.end(content);
        return;
      }
      res.writeHead(404);
      res.end("Console not found. Ensure src/console/index.html exists.");
      return;
    }

    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME_TYPES[ext] ?? "application/octet-stream";
    let content: string | Buffer = fs.readFileSync(filePath);
    if (ext === ".html") content = injectConsoleKey(content.toString("utf8"), consoleApiKey);
    // console 是开发期高频迭代的单页应用，html/js 一律禁缓存，避免用户浏览器跑旧 JS
    const headers: Record<string, string> = { "Content-Type": contentType };
    if (ext === ".html") headers["Content-Security-Policy"] = "default-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'";
    if (ext === ".html" || ext === ".js" || ext === ".css") headers["Cache-Control"] = "no-store";
    res.writeHead(200, headers);
    res.end(content);
  } catch {
    res.writeHead(500);
    res.end("Internal server error");
  }
}
