// Watches that the assistant is answering, every supervisor tick (5 minutes). On 2026-12-11 OpenAI retired the
// model and every reply failed for 8 hours with no alert. Two signs it's down:
// - failing: in the last 30 minutes its calls only failed (3 or more errors, nothing answered);
// - silent: customers it should answer (AI on for them, not paused) wrote 30 minutes to 6 hours ago and it never
//   even looked (no AI call for them since), e.g. messages no longer reaching us.
// The team is told once (again every 2 hours while it lasts). When it answers again: told, the customers the error
// paused are freed and everyone still waiting is answered.
import { db, getSetting, isAiPaused, setSetting } from "./store.js";
import { aiBlockedReason, aiRepliesEnabled } from "./settings.js";
import { log } from "./scheduler.js";
import { esc, notify } from "./telegram.js";

const MINUTE = 60_000;
const WINDOW = 30 * MINUTE;
const REPEAT = 2 * 60 * MINUTE;
const DOWN_KEY = "ai_watchdog_down_since";
const ALERT_KEY = "ai_watchdog_alerted_at";

export type Health = { failing: boolean; errors: number; answered: number; reason: string; silent: string[] };

export function aiHealth(now = Date.now()): Health {
  const calls = db
    .prepare("SELECT action, reason FROM ai_calls WHERE created_at > ? ORDER BY id DESC")
    .all(now - WINDOW) as { action: string; reason: string | null }[];
  const errors = calls.filter((c) => c.action === "error");
  const answered = calls.length - errors.length;
  // Customers whose last message (not a reaction, not old history) came 30 min – 6 h ago, with no AI call since.
  const waiting = db
    .prepare(
      `SELECT m.customer FROM messages m
       JOIN (SELECT customer, MAX(id) AS id FROM messages WHERE history = 0 AND text NOT LIKE '[sent a reaction%' GROUP BY customer) last
         ON last.id = m.id
       WHERE m.role = 'customer' AND m.customer NOT LIKE 'cw:%' AND m.created_at BETWEEN ? AND ?
         AND NOT EXISTS (SELECT 1 FROM ai_calls a WHERE a.customer = m.customer AND a.created_at >= m.created_at)`,
    )
    .all(now - 6 * 60 * MINUTE, now - WINDOW) as { customer: string }[];
  const silent = waiting.map((w) => w.customer).filter((c) => !aiBlockedReason(c) && !isAiPaused(c));
  return { failing: errors.length >= 3 && answered === 0, errors: errors.length, answered, reason: errors[0]?.reason ?? "", silent };
}

// resume: frees the customers the error paused and answers who waits (channels/whatsapp.ts, passed in to keep
// this module free of the channel code).
export async function checkAiHealth(resume: () => { queued: number; withTeam: number }, now = Date.now()): Promise<void> {
  if (!aiRepliesEnabled()) return;
  const h = aiHealth(now);
  const down = h.failing || h.silent.length >= 2;
  const since = Number(getSetting(DOWN_KEY) || 0);
  if (down) {
    if (!since) setSetting(DOWN_KEY, String(now));
    const alerted = Number(getSetting(ALERT_KEY) || 0);
    if (now - alerted < REPEAT) return;
    setSetting(ALERT_KEY, String(now));
    const lines = [
      "🚨 <b>المساعد ما عم يرد عالزباين</b>",
      h.failing ? `آخر نص ساعة: ${h.errors} غلط وولا رد.` : "",
      h.reason ? `الغلط: <code>${esc(h.reason.slice(0, 300))}</code>` : "",
      h.silent.length ? `${h.silent.length} زبون كاتبين من أكتر من نص ساعة وما حدا شاف رسايلهن.` : "",
      "ردّوا عليهن من التطبيق لحتى ينحل، وخبّروا المبرمج.",
    ].filter(Boolean);
    log("watchdog", `assistant down: ${h.errors} errors, ${h.answered} answered, ${h.silent.length} silent (${h.reason.slice(0, 120)})`);
    await notify("error", lines.join("\n"));
    return;
  }
  // Back: it answered someone in the last half hour and nobody waits unseen.
  if (since && h.answered > 0) {
    setSetting(DOWN_KEY, "");
    setSetting(ALERT_KEY, "");
    const freed = db.prepare("DELETE FROM pauses WHERE reason = 'AI error'").run().changes;
    const done = resume();
    log("watchdog", `assistant back after ${Math.round((now - since) / MINUTE)} min: ${freed} error pauses lifted, ${done.queued} waiting answered`);
    await notify(
      "error",
      `✅ <b>المساعد رجع يرد</b> (كان واقف ${Math.round((now - since) / MINUTE)} دقيقة). رجّعت ${freed} زبون انوقّفوا بسبب الغلط، وعم يرد على ${done.queued} ناطرين.`,
    );
  }
}
