// Customers close to buying who stopped: the team hears about them on Telegram while they are still warm (Dec 2026,
// the owner asked for this list by hand). In Nov-Dec 2026 4.6% of all customers ordered, but 26% of those who gave
// their weight, 40% of those who said «تمام»/«باهي» and 46% of those who asked how to pay.
// A customer counts once a week, at most 8 in a message and one message an hour, in working hours. Nothing is sent to
// the customer.
import { statedWeight } from "./campaignSignals.js";
import { aiBlockedReason } from "./settings.js";
import { log } from "./scheduler.js";
import { db, getSetting, setSetting } from "./store.js";
import { inWorkingHours } from "./supervisor.js";
import { customerLabel, dashboardLink, esc, notify } from "./telegram.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const QUIET = 40 * MINUTE; // the bot answered and they stopped
const MAX_AGE = 20 * HOUR; // the team can still write to them (WhatsApp's 24 hours)
const EVERY = HOUR;
const AT_ONCE = 8;
const ENOUGH = 3;

db.exec(`CREATE TABLE IF NOT EXISTS hot_leads (customer TEXT NOT NULL, at INTEGER NOT NULL, score INTEGER NOT NULL, signals TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS hot_leads_customer ON hot_leads (customer, at);`);

type Msg = { role: string; source: string; text: string };

// What the customer wrote himself: without the ad's words, our quoted message and the photo check's note.
const own = (t: string) => t.replace(/^\[from the ad[\s\S]*?\]\s*(?=[^\]]*$)/, "").replace(/\[answering (?:our|their own) message «[\s\S]*?»\]/g, "").replace(/\[photo check:[\s\S]*?\]/g, "").replace(/\[sent [^\]]*\]/g, "").trim();
const DECLINED = /لا\s*شكر|منبيش|ما\s*نبيش|مانبيش|مش\s*عاجب|ما\s*عجبني|جملة|بالجملة/;
const YES = /^(?:تمام|باهي|باهى|ماشي|ماشى|اوك|اوكي|ok|حاضر|توكل على الله|ثبت\S*|نعم|ايه?|إيه?)[\s.!،👌👍🙏]*$/i;

// How close the customer is, from their own words in this chat. The answer to «كم وزنك؟» is often a bare number.
export function buyingSignals(messages: Msg[]): { score: number; signals: string[] } {
  const signals: string[] = [];
  let score = 0;
  const add = (points: number, what: string) => {
    score += points;
    signals.push(what);
  };
  const said = messages.filter((m) => m.role === "customer").map((m) => own(m.text));
  const all = said.join("\n");
  if (DECLINED.test(all)) return { score: 0, signals: [] };
  let weight = statedWeight(all);
  let size: string | undefined = /(?:مقاس\S*|قياس\S*)\s*(5[4-9]|6[0-4])(?!\d)/.exec(all)?.[1];
  let yes = false;
  let priced = false;
  let asked = "";
  for (const m of messages) {
    if (m.role === "business") {
      asked = m.text;
      priced ||= /\d{3}\s*دينار/.test(m.text);
      continue;
    }
    const t = own(m.text);
    const n = /^\D{0,12}(\d{2,3})\D{0,10}$/.exec(t.replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660)))?.[1];
    if (n && /وزن/.test(asked) && Number(n) >= 40 && Number(n) <= 200) weight ??= Number(n);
    else if (n && /مقاس/.test(asked) && Number(n) >= 52 && Number(n) <= 66) size ??= n;
    if (priced && YES.test(t)) yes = true;
  }
  if (/(?<!\d)(?:218|0)?9[1-5]\d{7}(?!\d)/.test(all.replace(/[\s-]/g, ""))) add(3, "عطى رقمو");
  if (weight) add(2, `وزنو ${weight}`);
  if (size) add(2, `مقاس ${size}`);
  if (/تحويل|حوال|مصرف|كاش|كيف الدفع|الدفع كيف|نقدر ندفع/.test(all)) add(2, "سأل عن الدفع");
  if (/اثنين|اتنين|طقمين|زوز|قطعتين|ثلاث[ةه]? (?:طقوم|اطقم|أطقم)/.test(all)) add(2, "بدو أكتر من قطعة");
  if (yes) add(2, "قال تمام بعد السعر");
  if (/توصيل|امتى|متى يوصل|كم يوم|يوصل/.test(all)) add(1, "سأل عن التوصيل");
  if (/هدي[ةه]|لبوي|لبويا|لخوي|لراجلي|لولدي/.test(all)) add(1, "هدية");
  const color = /(?<!\p{L})(?:ال)?(أسود|اسود|كحلي|كحلى|بيج|رصاصي|رصاصى|بني|بنى|أبيض|ابيض|كريمي|فضي|زيتي|عنابي|سماوي)(?!\p{L})/u.exec(all)?.[1];
  if (color) add(1, `لون ${color}`);
  return { score, signals };
}

export type HotLead = { customer: string; name: string; score: number; signals: string[]; last: string; quietMinutes: number };

export function hotLeads(now = Date.now()): HotLead[] {
  const chats = db
    .prepare(
      `SELECT m.customer, m.created_at AS at,
         (SELECT MAX(created_at) FROM messages WHERE customer = m.customer AND role = 'customer' AND history = 0) AS theirs
       FROM messages m
       JOIN (SELECT customer, MAX(id) AS id FROM messages WHERE history = 0 AND created_at > ? GROUP BY customer) l ON l.id = m.id
       WHERE m.created_at < ? AND m.customer NOT LIKE 'cw:%'
         AND NOT EXISTS (SELECT 1 FROM messages s WHERE s.customer = m.customer AND s.source = 'staff' AND s.created_at > ?)
         AND NOT EXISTS (SELECT 1 FROM orders o WHERE o.customer = m.customer AND o.status != 'cancelled' AND o.created_at > ?)
         AND NOT EXISTS (SELECT 1 FROM hot_leads h WHERE h.customer = m.customer AND h.at > ?)`,
    )
    .all(now - MAX_AGE, now - QUIET, now - 24 * HOUR, now - 3 * 24 * HOUR, now - 7 * 24 * HOUR) as { customer: string; at: number; theirs: number | null }[];
  return chats
    .filter((c) => c.theirs && c.theirs > now - MAX_AGE && !aiBlockedReason(c.customer))
    .map((c) => {
      const messages = (
        db
          .prepare("SELECT role, source, text FROM messages WHERE customer = ? AND history = 0 AND created_at > ? ORDER BY id DESC LIMIT 60")
          .all(c.customer, now - 48 * HOUR) as Msg[]
      ).reverse();
      const { score, signals } = buyingSignals(messages);
      const last = messages.filter((m) => m.role === "customer").map((m) => own(m.text)).filter(Boolean).slice(-2).join(" · ").replace(/\s+/g, " ").slice(0, 120);
      const name = (db.prepare("SELECT wa_name FROM customers WHERE customer = ?").get(c.customer) as { wa_name: string } | undefined)?.wa_name ?? "";
      return { customer: c.customer, name, score, signals, last, quietMinutes: Math.round((now - c.theirs!) / MINUTE) };
    })
    .filter((l) => l.score >= ENOUGH)
    .sort((a, b) => b.score - a.score || a.quietMinutes - b.quietMinutes);
}

export function hotLeadsMessage(leads: HotLead[]): string {
  return [
    `🔥 <b>زباين قراب من الشرا وسكتوا (${leads.length})</b>: احكوا معهن هلق`,
    ...leads.map(
      (l) =>
        `\n<b>${esc(l.name || customerLabel(l.customer))}</b>${l.name ? ` · ${esc(customerLabel(l.customer))}` : ""}\n${esc(l.signals.join("، "))}\n${l.last ? `«${esc(l.last)}» · ` : ""}من ${l.quietMinutes < 90 ? `${l.quietMinutes} دقيقة` : `${Math.round(l.quietMinutes / 60)} ساعات`}\n${dashboardLink(`/inbox/${l.customer}`, "افتح المحادثة")}`,
    ),
  ].join("\n");
}

export async function tellHotLeads(now = Date.now()): Promise<number> {
  if (!inWorkingHours(now) || now - Number(getSetting("hot_leads_at") || 0) < EVERY) return 0;
  const leads = hotLeads(now).slice(0, AT_ONCE);
  if (!leads.length) return 0;
  setSetting("hot_leads_at", String(now));
  const sent = await notify("order", hotLeadsMessage(leads));
  if (sent === undefined) return 0; // Telegram off or failed: tried again in an hour
  const save = db.prepare("INSERT INTO hot_leads (customer, at, score, signals) VALUES (?, ?, ?, ?)");
  for (const l of leads) save.run(l.customer, now, l.score, l.signals.join("، "));
  log("hot-leads", `told the team about ${leads.length} customer(s) close to buying`);
  return leads.length;
}
