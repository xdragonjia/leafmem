import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { parseEventAnchor, eventIdFromAnchor } from "../src/event/anchor.js";

describe("event anchor parsing", () => {
  test("parses date and title from log head", () => {
    const a = parseEventAnchor("[2026-10-25·公司画像吸收批] 正文…", null);
    assert.equal(a?.date, "2026-10-25");
    assert.equal(a?.title, "公司画像吸收批");
    assert.equal(a?.anchorKey, "2026-10-25|公司画像吸收批");
  });

  test("strips fragment suffix so shards share one anchor", () => {
    const a1 = parseEventAnchor("[2026-10-25·公司画像吸收批·1/2]", null);
    const a2 = parseEventAnchor("[2026-10-25·公司画像吸收批·2/2]", null);
    const a3 = parseEventAnchor("[2026-10-25·公司画像吸收批]", null);
    assert.equal(a1?.anchorKey, a2?.anchorKey);
    assert.equal(a2?.anchorKey, a3?.anchorKey);
    assert.equal(a1?.fragmentNum, 1);
    assert.equal(a2?.fragmentNum, 2);
    assert.equal(a3?.fragmentNum, undefined);
  });

  test("strips 续N suffix (continuation shards)", () => {
    const a = parseEventAnchor("[2026-11-02·每日健康哨兵…·续2]", null);
    const b = parseEventAnchor("[2026-11-02·每日健康哨兵]", null);
    assert.equal(a?.anchorKey, b?.anchorKey);
  });

  test("supports • separator and long titles", () => {
    const long = "很长的标题".repeat(8);
    const a = parseEventAnchor(`[2026-12-04•${long}]`, null);
    assert.equal(a?.title, long, "全标题不截断");
  });

  test("returns null for non-anchored content (negative)", () => {
    assert.equal(parseEventAnchor("普通经验：改技能后必须跑门禁", null), null);
    assert.equal(parseEventAnchor(null, null), null);
    assert.equal(parseEventAnchor("[2026-12-04·ab]", null), null, "标题过短拒绝");
  });

  test("only scans head, ignores dates cited deep in body (negative)", () => {
    const body = "x".repeat(500) + "[2026-01-01·深处引用]";
    assert.equal(parseEventAnchor(null, body), null);
  });

  test("event id is stable and derived from normalized key", () => {
    const a = parseEventAnchor("[2026-10-25·同一事件·1/2]", null)!;
    const b = parseEventAnchor("[2026-10-25·同一事件·2/2]", null)!;
    assert.equal(eventIdFromAnchor(a.anchorKey), eventIdFromAnchor(b.anchorKey));
    assert.match(eventIdFromAnchor(a.anchorKey), /^evt_[0-9a-f]{8}$/);
    const c = parseEventAnchor("[2026-10-26·同一事件]", null)!;
    assert.notEqual(eventIdFromAnchor(a.anchorKey), eventIdFromAnchor(c.anchorKey), "不同日期须不同 id");
  });
});
