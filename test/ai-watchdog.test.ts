// The assistant's watchdog: told when it only fails or leaves customers unseen, and when it's back it frees the
// customers the error paused and answers who waits.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "althobe-watchdog-"));
process.env.DATA_DIR = tmp;
process.env.DATABASE_PATH = path.join(tmp, "agent.db");
process.env.KNOWLEDGE_DIR = path.resolve("knowledge");
process.env.TELEGRAM_BOT_TOKEN = "";
process.env.AI_REPLIES = "on";

const { db, recordEvent, recordAiCall, saveMessage, pauseAi, isAiPaused, getSetting, setSetting } = await import("../src/store.ts");
const { aiHealth, checkAiHealth } = await import("../src/aiWatchdog.ts");
setSetting("ai_replies", "on");

const MIN = 60_000;
const now = Date.now();
const at = (id: number, ago: number) => db.prepare("UPDATE ai_calls SET created_at = ? WHERE id = ?").run(now - ago, id);
const lastCall = () => (db.prepare("SELECT MAX(id) AS id FROM ai_calls").get() as { id: number }).id;

test("the same error twice in a row: down, told once; answering again: back, the error pauses lifted", async () => {
  for (const c of ["218910000011", "218910000012", "218910000013"]) {
    recordAiCall({ customer: c, channel: "whatsapp", action: "error", reason: "404 The model `gpt-5-mini` has been deprecated" });
    at(lastCall(), 5 * MIN);
    pauseAi(c, "AI error");
  }
  const h = aiHealth(now);
  assert.equal(h.failing, true);
  assert.match(h.reason, /deprecated/);
  let resumed = 0;
  await checkAiHealth(() => (resumed++, { queued: 0, withTeam: 0 }), now);
  assert.ok(Number(getSetting("ai_watchdog_down_since")) > 0);
  const alerted = getSetting("ai_watchdog_alerted_at");
  await checkAiHealth(() => (resumed++, { queued: 0, withTeam: 0 }), now + MIN);
  assert.equal(getSetting("ai_watchdog_alerted_at"), alerted); // not again within 2 hours
  assert.equal(resumed, 0);

  // A reply goes through: back.
  recordAiCall({ customer: "218910000014", channel: "whatsapp", action: "reply" });
  await checkAiHealth(() => (resumed++, { queued: 2, withTeam: 0 }), now + 2 * MIN);
  assert.equal(resumed, 1);
  assert.equal(getSetting("ai_watchdog_down_since"), "");
  assert.equal(isAiPaused("218910000011"), false);
});

test("customers the assistant never looked at for half an hour count as silence; seen or paused ones don't", () => {
  db.prepare("DELETE FROM ai_calls").run();
  const old = now - 40 * MIN;
  saveMessage({ customer: "218910000021", role: "customer", source: "customer", text: "السلام", createdAt: old });
  saveMessage({ customer: "218910000022", role: "customer", source: "customer", text: "بكم", createdAt: old });
  saveMessage({ customer: "218910000023", role: "customer", source: "customer", text: "تمام", createdAt: old });
  recordAiCall({ customer: "218910000023", channel: "whatsapp", action: "none" }); // looked, nothing to say
  saveMessage({ customer: "218910000024", role: "customer", source: "customer", text: "وين طلبي", createdAt: old });
  pauseAi("218910000024", "team replied");
  saveMessage({ customer: "218910000025", role: "customer", source: "customer", text: "مرحبا", createdAt: now - 5 * MIN }); // too recent
  saveMessage({ customer: "218910000026", role: "customer", source: "customer", text: "👍", createdAt: old }); // seen, nothing to answer
  recordEvent("wa:218910000026", "customer only acknowledged; no reply needed");
  assert.deepEqual(aiHealth(now).silent.sort(), ["218910000021", "218910000022"]);
});

test("one failure then an answer is not down; one customer failing twice is not either", () => {
  db.prepare("DELETE FROM ai_calls").run();
  recordAiCall({ customer: "218910000031", channel: "whatsapp", action: "error", reason: "timeout" });
  recordAiCall({ customer: "218910000032", channel: "whatsapp", action: "reply" });
  assert.equal(aiHealth().failing, false);
  recordAiCall({ customer: "218910000033", channel: "whatsapp", action: "error", reason: "bad image" });
  recordAiCall({ customer: "218910000033", channel: "whatsapp", action: "error", reason: "bad image" });
  assert.equal(aiHealth().failing, false);
  recordAiCall({ customer: "218910000034", channel: "whatsapp", action: "error", reason: "other" });
  assert.equal(aiHealth().failing, true); // three in a row
});
