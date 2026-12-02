import { db, getSetting, setSetting } from "./store.js";
import "./warehouse.js"; // its columns and table are read here
import { log } from "./scheduler.js";
import { localDay } from "./dashboard/queries.js";
import { dashboardLink, esc, notify } from "./telegram.js";

// Every morning, what is stuck on the way to the customer, so no order is forgotten: orders waiting for the
// team's confirmation, confirmed ones not sent to Darb, and shipments Darb reports late or coming back.
export const MORNING_HOUR = 11;
const WAITING_HOURS = 6;
const RETURN_DAYS = 3;
const MAX_LINES = 15;
const HOUR = 60 * 60 * 1000;

type Row = { id: number; customer: string; name: string; city: string; created_at: number; darb_ref: string | null };

function line(o: Row): string {
  const hours = Math.round((Date.now() - o.created_at) / HOUR);
  const age = hours >= 48 ? `${Math.round(hours / 24)} يوم` : `${hours} س`;
  const link = o.customer.startsWith("cw:") ? "" : ` ${dashboardLink(`/inbox/${o.customer}`, "المحادثة")}`;
  return `• #${o.id} ${esc(o.name)} · ${esc(o.city)} · ${age}${o.darb_ref ? ` · <code>${esc(o.darb_ref)}</code>` : ""}${link}`;
}

function section(title: string, rows: Row[]): string[] {
  if (!rows.length) return [];
  const more = rows.length > MAX_LINES ? [`… و${rows.length - MAX_LINES} كمان`] : [];
  return ["", `<b>${title} (${rows.length})</b>`, ...rows.slice(0, MAX_LINES).map(line), ...more];
}

const select = (where: string, ...params: number[]) =>
  db
    .prepare(`SELECT id, customer, name, city, created_at, darb_ref FROM orders WHERE ${where} ORDER BY created_at`)
    .all(...params) as Row[];

// Shipments made in Darb's app with no order here: their pieces never came off the stock, and if they come back
// nobody knows what's in them. Each needs its order (Orders → new order, then link the shipment).
const UNLINKED_DAYS = 14;
function unlinkedSection(): string[] {
  const rows = db
    .prepare(
      `SELECT reference, name, city, status, created_at FROM darb_shipments d
       WHERE created_at > ? AND NOT EXISTS (SELECT 1 FROM orders o WHERE o.darb_id = d.id) ORDER BY created_at`,
    )
    .all(Date.now() - UNLINKED_DAYS * 24 * HOUR) as { reference: string; name: string; city: string; status: string; created_at: number }[];
  if (!rows.length) return [];
  const more = rows.length > MAX_LINES ? [`… و${rows.length - MAX_LINES} كمان`] : [];
  return [
    "",
    `<b>🧾 شحنات بدرب من غير طلب عنا، آخر ${UNLINKED_DAYS} يوم (${rows.length}): القطع ما انخصمت. اعملولها طلب واربطوها</b>`,
    ...rows.slice(0, MAX_LINES).map((r) => `• <code>${esc(r.reference)}</code> ${esc(r.name)} · ${esc(r.city)} · ${esc(r.status)}`),
    ...more,
  ];
}

function receiptsSection(): string[] {
  const n = (db.prepare("SELECT COUNT(*) AS n FROM stock_receipts WHERE status = 'pending'").get() as { n: number }).n;
  return n ? ["", `<b>📥 وارد أو راجع بدون طلب ناطر موافقتكن (${n})</b>: صفحة المخزون، فوق`] : [];
}

export function morningReport(): string {
  const parts = [
    ...section(`🕐 ناطرة تأكيد أكتر من ${WAITING_HOURS} ساعات`, select("status = 'new' AND created_at < ?", Date.now() - WAITING_HOURS * HOUR)),
    ...section("📦 مؤكدة وما انبعتت لدرب", select("status = 'confirmed' AND (darb_ref IS NULL OR darb_ref = '')")),
    ...section("⏳ متأخرة عند درب", select("status IN ('new', 'confirmed') AND darb_status = 'delayed'")),
    ...section("↩️ راجعة أو ملغية عند درب", select("status != 'cancelled' AND darb_status IN ('returning', 'cancelled')")),
    ...section("⚠️ ملغية عنا وانسلّمت عند درب", select("status = 'cancelled' AND darb_status = 'completed'")),
    // Cancelled here but the shipment still lives at Darb: its courier may take it (or already has).
    ...section(
      "🚚 ملغية عنا وشحنتها لسا شغّالة عند درب (لغوها عند درب)",
      select("status = 'cancelled' AND darb_status IN ('pending', 'booked', 'processing', 'on-branch', 'delayed', 'resent')"),
    ),
    // At Darb's returns office: someone has to go and get them.
    ...section(
      `📮 راجعة وقاعدة بمكتب رواجع درب من أكتر من ${RETURN_DAYS} أيام (روحو جيبوها)`,
      select(
        "darb_status = 'returned' AND darb_id IN (SELECT id FROM darb_shipments WHERE COALESCE(last_event_at, synced_at) < ?)",
        Date.now() - RETURN_DAYS * 24 * HOUR,
      ),
    ),
    // Darb handed the goods back days ago and nobody pressed «استلمت الراجع»: the pieces are still held, so not sold.
    ...section(
      `📥 رجعت لعنا من أكتر من ${RETURN_DAYS} أيام وما حدا أكّد استلامها (القطع محجوزة)`,
      select(
        `stock_applied = 1 AND return_received_at IS NULL AND darb_status = 'released'
         AND darb_id IN (SELECT id FROM darb_shipments WHERE COALESCE(last_event_at, synced_at) < ?)`,
        Date.now() - RETURN_DAYS * 24 * HOUR,
      ),
    ),
    // The warehouse (src/warehouse.ts): a problem he reported while packing, an exchange's old pieces not back days
    // after the new order was delivered, and what he wrote came in that nobody approved.
    ...section("📦 مشكلة بالتجهيز (من الموظف)", select("status = 'confirmed' AND pack_issue != '' AND packed_at IS NULL")),
    ...section(
      `🔁 تبديل انسلّم من أكتر من ${RETURN_DAYS} أيام والقطعة القديمة لسا ما وصلت`,
      select(
        `exchange_back != '' AND exchange_back_at IS NULL AND status != 'cancelled' AND darb_status = 'completed'
         AND darb_id IN (SELECT id FROM darb_shipments WHERE COALESCE(delivered_at, last_event_at, synced_at) < ?)`,
        Date.now() - RETURN_DAYS * 24 * HOUR,
      ),
    ),
    ...receiptsSection(),
    ...unlinkedSection(),
  ];
  return parts.length ? `☀️ <b>شو واقف اليوم</b>\n${parts.join("\n")}` : "☀️ <b>شو واقف اليوم</b>\n✅ ما في شي واقف.";
}

// Once a day at MORNING_HOUR (dashboard time), checked by the supervisor's 5-minute tick.
export async function maybeSendMorningReport(localHour: number) {
  const today = localDay(Date.now());
  if (localHour !== MORNING_HOUR || getSetting("morning_report_day") === today) return;
  setSetting("morning_report_day", today);
  await notify("report", morningReport());
  log("orders", "morning report sent");
}
