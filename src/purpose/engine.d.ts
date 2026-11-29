/**
 * 类型声明：src/purpose/engine.js（SurfCore purpose-engine 移植，MIT）。
 * 纯 JS 零依赖模块，此处只声明本产物消费的导出面。
 */
export declare const DEFAULT_PURPOSE_CONFIG: Record<string, unknown>;
export declare function normalizeDrives(input?: unknown): Record<string, number>;
export declare function deriveDrives(opts: {
  drives?: Record<string, number>; drivesAt?: number;
  materials?: { title?: string; text?: string; needAffinity?: Record<string, number> }[];
  now?: number; lastMasterAt?: number; personaBias?: Record<string, number> | null;
}): { drives: Record<string, number>; drivesAt: number };
export declare function analyzePersona(text: string): { bias: Record<string, number>; traits: unknown[]; text: string; hasText: boolean };
export declare function needAffinity(text: string): Record<string, number>;
export declare function textSimilarity(a: string, b: string): number;
export declare function isDuplicateText(text: string, history?: { purpose?: string; planned?: string; text?: string }[], threshold?: number): boolean;
export declare function createPurposeState(now?: number): Record<string, unknown>;
export declare function normalizePurposeState(raw: unknown, now?: number): Record<string, unknown>;
export declare function applyPurposeOutcome(state: Record<string, unknown>, opts: Record<string, unknown>): Record<string, unknown>;
export declare function planNextFire(opts: Record<string, unknown>): number;
export declare function evaluatePurposeTick(opts: Record<string, unknown>): Record<string, unknown>;
export declare function ensurePurposeSchedule(state: Record<string, unknown>, opts?: Record<string, unknown>): Record<string, unknown>;
export declare function prunePurposeState(state: Record<string, unknown>, opts?: Record<string, unknown>): Record<string, unknown>;
