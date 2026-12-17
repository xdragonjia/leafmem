/**
 * 类型声明：src/purpose/engine.js（SurfCore purpose-engine 移植，MIT；Phase 13 裁剪为消费面子集）。
 * 纯 JS 零依赖模块，此处只声明本产物消费的导出面（= 实际被 purpose-manager 导入的两个函数）。
 */
export declare function analyzePersona(text: string): { bias: Record<string, number>; traits: unknown[]; text: string; hasText: boolean };
export declare function textSimilarity(a: string, b: string): number;
