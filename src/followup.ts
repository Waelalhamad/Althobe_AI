// Automatic follow-up: one gentle message to a WhatsApp customer who went quiet after the AI's last reply.
// Research and our own chats say the first follow-up brings most of the extra replies and more becomes pushy
// (docs/sales-research.md), so a customer gets one follow-up in 21 days (1270 a week brought 18 orders). Those near
// booking (nearBooking) get it sooner when it's only their yes or a detail that is missing, and a second one hours later
// (the owner, Dec 2026: the assistant must insist more). Only:
// - when the AI may answer this customer (AI replies on, test numbers, not paused by the team);
// - inside working hours (the supervisor's) and WhatsApp's 24-hour window;
// - when the customer hasn't said it's too expensive or not now ("غالي", "بعد المرتب", "نفكر");
// - when the AI judges a follow-up fits the chat (it answers SKIP otherwise).
import { writeFollowUp } from "./agent.js";
import { config } from "./config.js";
import { channelOf, customerBackground, db, getSetting, isAiPaused, recordAiCall, setSetting } from "./store.js";
import { aiBlockedReason } from "./settings.js";
import { inWorkingHours } from "./supervisor.js";
import { log } from "./scheduler.js";
import { notifyError } from "./telegram.js";
import { historyForAi, localPhone, sendFollowUp } from "./channels/whatsapp.js";

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
// WhatsApp only allows free-form messages within 24 hours of the customer's last message; keep a margin.
const WINDOW = 23 * HOUR;

db.exec(`
  -- One row per follow-up decision; after_id (the customer's last message) stops a second one.
  CREATE TABLE IF NOT EXISTS followups (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    customer    TEXT    NOT NULL,
    after_id    INTEGER NOT NULL UNIQUE,   -- messages.id of the customer's message we followed up on
    sent        INTEGER NOT NULL,          -- 1 = sent, 0 = the AI said it didn't fit (SKIP)
    text        TEXT    NOT NULL DEFAULT '',
    created_at  INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS followups_created ON followups (created_at);
`);
if (!(db.prepare("PRAGMA table_info(followups)").all() as { name: string }[]).some((c) => c.name === "variant")) {
  db.exec("ALTER TABLE followups ADD COLUMN variant TEXT"); // 'A' | 'B', see followUpVariant
}

// A test of two follow-ups, half the customers each (by their number's last digit, so a customer keeps one):
// A, the AI's own check-in (mostly "لقيت اللون اللي يعجبك؟"), and B, the knowledge's line with the reassurance
// ("التوصيل مجاني والدفع عند الاستلام، نحجزلك؟"). Compare them in Settings → follow-up.
export type FollowUpVariant = "A" | "B";
export function followUpVariant(customer: string): FollowUpVariant {
  return Number(customer.replace(/\D/g, "").slice(-1) || 0) % 2 ? "B" : "A";
}

export type FollowUpSettings = { enabled: boolean; afterMinutes: number };

const DEFAULTS: FollowUpSettings = { enabled: true, afterMinutes: 150 };

export function followUpSettings(): FollowUpSettings {
  try {
    return { ...DEFAULTS, ...(JSON.parse(getSetting("followup") ?? "{}") as Partial<FollowUpSettings>) };
  } catch {
    return DEFAULTS;
  }
}

export function saveFollowUpSettings(patch: Record<string, unknown>): FollowUpSettings {
  const next = followUpSettings();
  if (typeof patch.enabled === "boolean") next.enabled = patch.enabled;
  const minutes = Math.round(Number(patch.afterMinutes));
  if (patch.afterMinutes !== undefined && Number.isFinite(minutes) && minutes >= 30 && minutes <= 20 * 60) {
    next.afterMinutes = minutes;
  }
  setSetting("followup", JSON.stringify(next));
  return next;
}

type Candidate = { customer: string; afterId: number; customerAt: number; ourAt: number; near?: Near; second?: boolean };

// How close to booking they stopped: "details" (gave a phone, or got the order summary), "size" (we told them their size).
type Near = "details" | "size";
const SOON = 30 * MINUTE;
const SECOND_AFTER = 5 * HOUR;
export function nearBooking(rows: { role: string; text: string }[]): Near | undefined {
  const ours = rows.filter((r) => r.role === "business").map((r) => r.text);
  const theirs = rows.filter((r) => r.role === "customer").map((r) => r.text.replace(/\[[^\]]*\]/g, " ").replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660)));
  if (ours.some((t) => /الاسم\s*:/.test(t) && /الإجمالي\s*:/.test(t)) || theirs.some((t) => /(?<!\d)0?9[1-5]\d{7}(?!\d)/.test(t.replace(/[\s-]/g, "")))) return "details";
  if (ours.some((t) => /يجيك\s*(?:مقاس\s*)?\d{2}/.test(t))) return "size";
  return undefined;
}
function nearOf(customer: string): Near | undefined {
  // An open or recent order: nothing left to close.
  if (db.prepare("SELECT 1 FROM orders WHERE customer = ? AND created_at > ?").get(customer, Date.now() - 7 * 24 * HOUR)) return undefined;
  return nearBooking(
    db.prepare("SELECT role, text FROM messages WHERE customer = ? AND history = 0 AND created_at > ? ORDER BY id").all(customer, Date.now() - 48 * HOUR) as { role: string; text: string }[],
  );
}

// The customer said the price is too high or it isn't the time: a reminder only pushes.
const NOT_NOW =
  /غال[يىيه]|غاليه|غلا|السعر (واجد|كثير|كتير)|ارخص|أرخص|مش (توا|هلق|الحين|الان|الآن)|موش توا|بعدين|بعد (المرتب|الراتب|العيد|الجمعة)|المرتب|الراتب|السيولة|سيوله|ما ?عنديش|ماعندي|ما عندي|ما نقدر|مانقدر|نفكر|نتشاور|خلي(ني)? نشوف|(الأسبوع|الاسبوع|الشهر) (الجاي|القادم)|منبيش|ما ?نبيش|ما ?نبي|لا شكر/;

function saidNotNow(customer: string): boolean {
  const rows = db
    .prepare("SELECT text FROM messages WHERE customer = ? AND role = 'customer' AND history = 0 ORDER BY id DESC LIMIT 30")
    .all(customer) as { text: string }[];
  return rows.some((r) => NOT_NOW.test(r.text));
}

// Chats where our last live message is the AI's, old enough, and the customer wrote within the window.
function candidates(s: FollowUpSettings): Candidate[] {
  const now = Date.now();
  const rows = db
    .prepare(
      `SELECT m.customer,
         (SELECT MAX(id) FROM messages WHERE customer = m.customer AND role = 'customer' AND history = 0) AS afterId,
         (SELECT MAX(created_at) FROM messages WHERE customer = m.customer AND role = 'customer' AND history = 0) AS customerAt,
         m.created_at AS ourAt
       FROM messages m
       JOIN (SELECT customer, MAX(id) AS id FROM messages
             WHERE history = 0 AND created_at > ? AND text NOT LIKE '[sent a reaction%'
             GROUP BY customer) last ON last.id = m.id
       WHERE m.source = 'ai' AND m.created_at <= ? AND m.customer NOT LIKE 'cw:%'`,
    )
    .all(now - WINDOW, now - Math.min(SOON, s.afterMinutes * MINUTE)) as unknown as Candidate[];
  return rows.flatMap((c) => {
    if (!c.afterId || c.customerAt <= now - WINDOW) return [];
    // An order update sent in this chat (tracking.ts) or a skip closes this message; so does the second reminder.
    const here = db.prepare("SELECT sent, text FROM followups WHERE after_id IN (?, ?)").all(c.afterId, -c.afterId) as { sent: number; text: string }[];
    if (here.length > 1 || (here[0] && !here[0].sent)) return [];
    // One follow-up per customer in 21 days: someone back from a new ad for a new product is a new chat.
    const before = db.prepare("SELECT created_at AS at FROM followups WHERE customer = ? AND sent = 1 AND created_at > ? ORDER BY id DESC").all(c.customer, now - 21 * 24 * HOUR) as { at: number }[];
    if (before.length > 1) return [];
    const near = nearOf(c.customer);
    if (before.length) return near && now - before[0]!.at >= SECOND_AFTER && now - c.ourAt >= (near === "details" ? SOON : s.afterMinutes * MINUTE) ? [{ ...c, near, second: true }] : [];
    return now - c.ourAt >= (near === "details" ? Math.min(SOON, s.afterMinutes * MINUTE) : s.afterMinutes * MINUTE) ? [{ ...c, near }] : [];
  });
}

let running = false;

export async function runFollowUps(): Promise<number> {
  const s = followUpSettings();
  if (!s.enabled || running || !inWorkingHours(Date.now())) return 0;
  running = true;
  let sent = 0;
  try {
    for (const c of candidates(s)) {
      if (aiBlockedReason(c.customer) || isAiPaused(c.customer)) continue;
      const key = `wa:${c.customer}`;
      // after_id is unique: the second reminder on the same message is kept under its negative.
      const seen = db.prepare("SELECT 1 FROM followups WHERE after_id = ?").get(c.afterId) ? -c.afterId : c.afterId;
      if (saidNotNow(c.customer)) {
        // Recorded like a skip, so this message isn't looked at again (and no AI call is spent on it).
        db.prepare("INSERT OR IGNORE INTO followups (customer, after_id, sent, text, created_at) VALUES (?, ?, 0, '', ?)").run(c.customer, seen, Date.now());
        log(key, "follow-up skipped: the customer said it's expensive or not now");
        continue;
      }
      try {
        const silentHours = Math.max(1, Math.round((Date.now() - c.ourAt) / HOUR));
        const variant = followUpVariant(c.customer);
        const { text, stage, usage } = await writeFollowUp(historyForAi(c.customer), {
          customerPhone: localPhone(c.customer),
          background: customerBackground(c.customer),
          silentHours,
          variant,
          near: c.near,
          second: c.second,
        });
        recordAiCall({ customer: c.customer, channel: channelOf(c.customer), action: "followup", reason: text ? `sent (${variant})` : `skipped (${stage ?? "no answer"})`, usage });
        // Claim it first, so a crash or a second server never sends it twice.
        db.prepare("INSERT OR IGNORE INTO followups (customer, after_id, sent, text, created_at, variant) VALUES (?, ?, ?, ?, ?, ?)").run(
          c.customer, seen, text ? 1 : 0, text ?? "", Date.now(), variant,
        );
        if (!text) {
          log(key, `follow-up skipped: doesn't fit this chat (${stage ?? "no answer"})`);
          continue;
        }
        if (await sendFollowUp(c.customer, text, c.afterId)) {
          sent++;
          log(key, `follow-up sent after ${silentHours}h of silence`);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        log(key, `follow-up failed: ${message}`);
        notifyError("رسالة المتابعة التلقائية", message);
      }
    }
  } finally {
    running = false;
  }
  return sent;
}

// For the dashboard: follow-ups in the last `days` days and how many customers answered after one.
export function followUpStats(days = 7) {
  const since = Date.now() - days * 24 * HOUR;
  const row = db
    .prepare(
      `SELECT COUNT(*) AS sent,
         SUM(EXISTS (SELECT 1 FROM messages m WHERE m.customer = f.customer AND m.role = 'customer'
                     AND m.history = 0 AND m.created_at > f.created_at)) AS replied
       FROM followups f WHERE f.sent = 1 AND f.created_at >= ?`,
    )
    .get(since) as { sent: number; replied: number | null };
  const skipped = db.prepare("SELECT COUNT(*) AS n FROM followups WHERE sent = 0 AND created_at >= ?").get(since) as { n: number };
  return { days, sent: row.sent, replied: row.replied ?? 0, skipped: skipped.n, test: followUpTest() };
}

// The A/B test since it started: per variant, follow-ups sent, customers who answered, and who ordered after.
export function followUpTest() {
  const rows = db
    .prepare(
      `SELECT f.variant, COUNT(*) AS sent,
         SUM(EXISTS (SELECT 1 FROM messages m WHERE m.customer = f.customer AND m.role = 'customer'
                     AND m.history = 0 AND m.created_at > f.created_at)) AS replied,
         SUM(EXISTS (SELECT 1 FROM orders o WHERE o.customer = f.customer AND o.created_at > f.created_at)) AS ordered,
         MIN(f.created_at) AS since
       FROM followups f WHERE f.sent = 1 AND f.variant IS NOT NULL GROUP BY f.variant`,
    )
    .all() as { variant: FollowUpVariant; sent: number; replied: number; ordered: number; since: number }[];
  return (["A", "B"] as const).map((v) => {
    const r = rows.find((x) => x.variant === v);
    return { variant: v, sent: r?.sent ?? 0, replied: r?.replied ?? 0, ordered: r?.ordered ?? 0, since: r?.since ?? null };
  });
}

export function startFollowUps() {
  if (!config.whatsapp.enabled) return;
  setInterval(() => void runFollowUps(), 5 * MINUTE).unref();
}
