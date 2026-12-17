/**
 * 目的机制（purpose outreach）—— 纯逻辑层（消费面子集）。
 *
 * 模块边界：本文件零 import、零 I/O。
 * 2026-12-17 Phase 13 存量简洁：原 SurfCore purpose-engine 移植（MIT，见同级
 * LICENSE.surfcore）约 2300 行中，只有 analyzePersona / textSimilarity 被
 * src/core/purpose-manager.ts 真实消费；其余未达函数（排程/素材/目标/提示词/
 * 回执解析——职责已在 purpose-manager.ts 以工作域语义重写）已删除。
 * 保留片段逐字取自原文件，行为不变。
 */

// 截断不能把 emoji 之类的代理对劈开：孤立的高位代理一旦进了提示词，发给模型 API 就是 400
// （src/safe-text.js 有同样的逻辑；本文件保持零 import，所以这里内联一份）。
function headSafe(s, max) {
  if (s.length <= max) return s;
  let cut = max;
  const c = cut > 0 ? s.charCodeAt(cut - 1) : 0;
  if (c >= 0xD800 && c <= 0xDBFF) cut -= 1;
  return s.slice(0, cut);
}

function clip(text, max = 120) {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim();
  return s.length > max ? `${headSafe(s, max)}…` : s;
}

function tokenSet(text) {
  const s = String(text ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ');
  const set = new Set();
  for (const part of s.split(/\s+/)) {
    if (!part) continue;
    if (/^[a-z0-9]{2,}$/.test(part)) set.add(part);
    for (let i = 0; i + 1 < part.length; i += 1) set.add(part.slice(i, i + 2));
  }
  return set;
}

/** 中文双字 + 英文词袋的 Jaccard；0~1。 */
export function textSimilarity(a, b) {
  const A = tokenSet(a);
  const B = tokenSet(b);
  if (!A.size || !B.size) return 0;
  let inter = 0;
  for (const t of A) if (B.has(t)) inter += 1;
  return inter / (A.size + B.size - inter);
}

// ── 需求维度：把「看到的东西」抽象成「我想要什么」────────────────────────────
// 这不是心理学定论，而是一套可解释、可单测的近似：
//   注意力（哪条记忆值得看）→ 抽象（它指向哪种需要）→ 情绪（它让我什么感觉）
//   → 意图（我想做什么）→ 行动（分享 / 索取 / 邀请 / 倾诉）。
// 目的不是关键词映射，而是这五步的合流。
export const PURPOSE_NEEDS = Object.freeze([
  'play', 'learn', 'install', 'connect', 'care', 'share', 'identity', 'create', 'consume',
]);

export const NEED_LABELS = Object.freeze({
  play: '玩', learn: '学', install: '装', connect: '陪', care: '关心',
  share: '分享', identity: '自我', create: '创作', consume: '体验',
});

// 人格卡里的「我是一个什么样的人」→ 动机先验。不是给模型看的标签，
// 而是让同一套机制在载入不同人格卡时，天然偏向不同的需要（爱玩的人更容易想玩，
// 黏人的人更容易想陪，技术宅更容易想装/学）。
const PERSONA_WORDS = Object.freeze({
  play: ['游戏', '爱玩', '贪玩', '娱乐', '二次元', '番剧', '梗', '好玩', '轻松'],
  learn: ['好奇', '好学', '学习', '研究', '知识', '技术', '原理', '聪明', '思考'],
  install: ['技术', '插件', '工具', '动手', '折腾', '配置', '代码', 'dsh', 'harness'],
  connect: ['黏人', '粘人', '怕孤独', '寂寞', '陪伴', '依赖', '亲近', '撒娇', '想主人', '缺爱'],
  care: ['温柔', '关心', '体贴', '照顾', '心软', '共情', '在意'],
  share: ['话多', '话痨', '分享', '表达', '吐槽', '嘴碎', '爱说'],
  identity: ['ai', '机器人', '自我', '身份', '意识', '存在', '人格', '灵魂', '人机'],
  create: ['创作', '写文', '画画', '做视频', '剪辑', '手工', '想表达'],
  consume: ['吃', '美食', '零食', '甜', '买', '逛', '旅行', '可爱的东西'],
});

/**
 * 人格卡 → 动机先验。只做「这个人更可能在乎什么」的偏置，不替代素材/目标。
 * 返回 { bias, traits, text, hasText }；换人格卡后 deriveDrives / 目标生成会跟着变。
 */
export function analyzePersona(text) {
  const raw = String(text ?? '');
  const t = raw.toLowerCase();
  const bias = {};
  const traits = [];
  for (const need of PURPOSE_NEEDS) {
    let hits = 0;
    for (const word of PERSONA_WORDS[need]) if (t.includes(String(word).toLowerCase())) hits += 1;
    const value = Math.min(0.28, hits * 0.07);
    bias[need] = value;
    if (hits > 0) traits.push({ need, label: NEED_LABELS[need], hits, bias: value });
  }
  traits.sort((a, b) => b.hits - a.hits || b.bias - a.bias);
  return {
    bias,
    traits,
    text: clip(raw.replace(/\s+/g, ' ').trim(), 300),
    hasText: Boolean(raw.trim()),
  };
}
