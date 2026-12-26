// The Libya employee's daily warehouse work (Dec 2026), so every piece that goes out or comes in is written down:
// - packing: each order waiting for Darb's courier, the pieces to put in its bag (with the color's photo); he ticks
//   each piece and presses «جهّزت», or says what's wrong. The team sees which orders were packed.
// - exchanges: an order made to swap pieces of an earlier one carries the pieces coming back; he presses «استلمت
//   القطعة القديمة» once they are in his hands, and they are sold again.
// - receipts: new goods from the supplier, or a return that belongs to no order. He writes what came in; the team
//   approves it (the pieces are added) or rejects it, so nothing is counted twice.
import { listCatalog } from "./catalog.js";
import { db, listStock, recordMove, stockName, stockRowFor, type OrderItem } from "./store.js";

for (const [name, type] of [
  ["packed_at", "INTEGER"],
  ["packed_by", "TEXT NOT NULL DEFAULT ''"],
  ["pack_issue", "TEXT NOT NULL DEFAULT ''"],
  ["exchange_of", "INTEGER"],
  ["exchange_back", "TEXT NOT NULL DEFAULT ''"], // JSON items coming back from the customer
  ["exchange_back_at", "INTEGER"],
  ["exchange_back_by", "TEXT NOT NULL DEFAULT ''"],
] as const) {
  if (!(db.prepare("PRAGMA table_info(orders)").all() as { name: string }[]).some((c) => c.name === name)) {
    db.exec(`ALTER TABLE orders ADD COLUMN ${name} ${type}`);
  }
}

db.exec(`
  CREATE TABLE IF NOT EXISTS stock_receipts (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    at          INTEGER NOT NULL,
    kind        TEXT    NOT NULL,            -- 'incoming' (new goods) | 'return' (a return with no order)
    items       TEXT    NOT NULL,            -- JSON [{ product, color, size, quantity }]
    note        TEXT    NOT NULL DEFAULT '',
    by          TEXT    NOT NULL DEFAULT '',
    status      TEXT    NOT NULL DEFAULT 'pending', -- 'pending' | 'approved' | 'rejected'
    decided_at  INTEGER,
    reason      TEXT    NOT NULL DEFAULT ''
  );
`);

// The color's first product photo (public, like the count's), to put the right piece in the bag.
const photoOf = (product: string, color: string, catalog = listCatalog()) =>
  catalog.find((c) => c.product && stockName(c.product) === stockName(product) && stockName(c.name) === stockName(color))?.file;

// --- Packing ---

export type PackItem = OrderItem & { photo?: string; cell?: { product: string; color: string; size: string } };
export type PackOrder = {
  id: number;
  name: string;
  city: string;
  darbRef: string | null;
  darbStatus: string | null;
  createdAt: number;
  items: PackItem[];
  packedAt: number | null;
  packedBy: string;
  issue: string;
  exchangeOf: number | null;
  exchangeBack: OrderItem[];
};

const PACK_DAYS = 14;

type OrderRaw = {
  id: number;
  name: string;
  city: string;
  darb_ref: string | null;
  darb_status: string | null;
  created_at: number;
  items: string;
  packed_at: number | null;
  packed_by: string;
  pack_issue: string;
  exchange_of: number | null;
  exchange_back: string;
};

function toPack(r: OrderRaw, catalog = listCatalog(), rows = listStock()): PackOrder {
  const items = (JSON.parse(r.items) as OrderItem[]).map((i) => {
    const cell = stockRowFor(i, rows);
    return { ...i, photo: photoOf(cell?.product ?? i.product ?? "", cell?.color ?? i.color, catalog), cell: cell && { product: cell.product, color: cell.color, size: cell.size } };
  });
  return {
    id: r.id,
    name: r.name,
    city: r.city,
    darbRef: r.darb_ref,
    darbStatus: r.darb_status,
    createdAt: r.created_at,
    items,
    packedAt: r.packed_at,
    packedBy: r.packed_by,
    issue: r.pack_issue,
    exchangeOf: r.exchange_of,
    exchangeBack: r.exchange_back ? (JSON.parse(r.exchange_back) as OrderItem[]) : [],
  };
}

// Confirmed orders still on our shelf (Darb's courier hasn't taken them): what he packs today. Packed ones stay on
// the list (ticked) until the courier takes them.
export function packingList(): PackOrder[] {
  const rows = db
    .prepare(
      `SELECT id, name, city, darb_ref, darb_status, created_at, items, packed_at, packed_by, pack_issue, exchange_of, exchange_back
       FROM orders WHERE status = 'confirmed' AND COALESCE(darb_status, '') IN ('', 'pending') AND created_at > ?
       ORDER BY packed_at IS NOT NULL, created_at`,
    )
    .all(Date.now() - PACK_DAYS * 86_400_000) as OrderRaw[];
  const catalog = listCatalog();
  const stock = listStock();
  return rows.map((r) => toPack(r, catalog, stock));
}

export function markPacked(id: number, by: string): true | string {
  const o = db.prepare("SELECT status, darb_status FROM orders WHERE id = ?").get(id) as { status: string; darb_status: string | null } | undefined;
  if (!o) return "الطلب مو موجود";
  if (o.status !== "confirmed") return "هالطلب مو مؤكد (يمكن انلغى)، لا تجهّزو واسأل الإدارة";
  db.prepare("UPDATE orders SET packed_at = ?, packed_by = ?, pack_issue = '' WHERE id = ?").run(Date.now(), by, id);
  return true;
}

export function unmarkPacked(id: number): boolean {
  return db.prepare("UPDATE orders SET packed_at = NULL, packed_by = '' WHERE id = ?").run(id).changes > 0;
}

// Its pieces changed after he packed it: it's to pack again. True when it had been packed.
export function unmarkIfPacked(id: number): boolean {
  return db.prepare("UPDATE orders SET packed_at = NULL, packed_by = '', pack_issue = 'تغيّرت القطع بعد ما تجهّز: افتح الكيس وبدّلها' WHERE id = ? AND packed_at IS NOT NULL").run(id).changes > 0;
}

// Something is wrong with an order he is packing (a piece missing, another size on the shelf…): the team is told.
export function reportPackIssue(id: number, text: string): true | string {
  const issue = text.trim().slice(0, 300);
  if (!issue) return "اكتب شو المشكلة";
  const changed = db.prepare("UPDATE orders SET pack_issue = ?, packed_at = NULL, packed_by = '' WHERE id = ?").run(issue, id).changes;
  return changed ? true : "الطلب مو موجود";
}

// --- Exchanges ---

// The pieces coming back with an exchange order, not received yet. due: the new order was delivered (the courier
// should have the old pieces now).
export function exchangesAwaiting(): (PackOrder & { due: boolean })[] {
  const rows = db
    .prepare(
      `SELECT id, name, city, darb_ref, darb_status, created_at, items, packed_at, packed_by, pack_issue, exchange_of, exchange_back
       FROM orders WHERE exchange_back != '' AND exchange_back_at IS NULL AND status != 'cancelled' ORDER BY created_at`,
    )
    .all() as OrderRaw[];
  const catalog = listCatalog();
  const stock = listStock();
  return rows.map((r) => {
    const o = toPack(r, catalog, stock);
    o.exchangeBack = o.exchangeBack.map((i) => {
      const cell = stockRowFor(i, stock);
      return { ...i, photo: photoOf(cell?.product ?? i.product ?? "", cell?.color ?? i.color, catalog) } as PackItem;
    });
    return { ...o, due: r.darb_status === "completed" };
  });
}

export function setExchange(id: number, of: number, back: OrderItem[]) {
  db.prepare("UPDATE orders SET exchange_of = ?, exchange_back = ? WHERE id = ?").run(of, back.length ? JSON.stringify(back) : "", id);
}

// «استلمت القطعة القديمة»: the exchanged pieces are in his hands and sold again. Once only.
export function receiveExchange(id: number, by: string): { pieces: number } | string {
  const o = db.prepare("SELECT exchange_of, exchange_back, exchange_back_at FROM orders WHERE id = ?").get(id) as
    | { exchange_of: number | null; exchange_back: string; exchange_back_at: number | null }
    | undefined;
  if (!o || !o.exchange_back) return "هالطلب مو تبديل";
  if (o.exchange_back_at !== null) return "القطعة القديمة متأكد استلامها من قبل";
  const items = JSON.parse(o.exchange_back) as OrderItem[];
  const rows = listStock();
  let pieces = 0;
  const now = Date.now();
  db.exec("BEGIN");
  try {
    if (!db.prepare("UPDATE orders SET exchange_back_at = ?, exchange_back_by = ? WHERE id = ? AND exchange_back_at IS NULL").run(now, by, id).changes) {
      db.exec("ROLLBACK");
      return "القطعة القديمة متأكد استلامها من قبل";
    }
    for (const i of items) {
      const row = stockRowFor(i, rows);
      if (!row) continue;
      db.prepare("UPDATE stock SET quantity = quantity + ?, updated_at = ? WHERE product = ? AND color = ? AND size = ?").run(i.quantity, now, row.product, row.color, row.size);
      recordMove({ at: now, product: row.product, color: row.color, size: row.size, delta: i.quantity, before: row.quantity, after: row.quantity + i.quantity, kind: "return", reason: `تبديل: رجعت من طلب #${o.exchange_of ?? "?"}`, by, orderId: id });
      row.quantity += i.quantity;
      pieces += i.quantity;
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  return { pieces };
}

// --- Receipts: new goods, or a return with no order ---

export type ReceiptKind = "incoming" | "return";
export type Receipt = {
  id: number;
  at: number;
  kind: ReceiptKind;
  items: { product: string; color: string; size: string; quantity: number }[];
  note: string;
  by: string;
  status: "pending" | "approved" | "rejected";
  decidedAt: number | null;
  reason: string;
};

export function submitReceipt(input: unknown, by: string): Receipt | string {
  const b = (input ?? {}) as Record<string, unknown>;
  const kind: ReceiptKind = b.kind === "return" ? "return" : "incoming";
  const stock = listStock();
  const items = (Array.isArray(b.items) ? (b.items as Record<string, unknown>[]) : [])
    .map((i) => ({ product: String(i?.product ?? ""), color: String(i?.color ?? ""), size: String(i?.size ?? ""), quantity: Math.round(Number(i?.quantity)) }))
    .filter((i) => i.quantity > 0 && i.quantity < 10_000);
  if (!items.length) return "اختار شو وصل وكم قطعة";
  if (items.some((i) => !stock.some((r) => r.product === i.product && r.color === i.color && r.size === i.size))) return "في قطعة مو بالمخزون، اختارها من القائمة";
  const note = String(b.note ?? "").trim().slice(0, 500);
  if (kind === "return" && !note) return "اكتب من وين رجعت (اسم الزبون، رقم الشحنة…)";
  const id = Number(
    db.prepare("INSERT INTO stock_receipts (at, kind, items, note, by) VALUES (?, ?, ?, ?, ?)").run(Date.now(), kind, JSON.stringify(items), note, by).lastInsertRowid,
  );
  return getReceipt(id)!;
}

type ReceiptRaw = Omit<Receipt, "items" | "decidedAt"> & { items: string; decided_at: number | null };
const parseReceipt = (r: ReceiptRaw): Receipt => ({ ...r, items: JSON.parse(r.items) as Receipt["items"], decidedAt: r.decided_at });

export function getReceipt(id: number): Receipt | undefined {
  const r = db.prepare("SELECT * FROM stock_receipts WHERE id = ?").get(id) as ReceiptRaw | undefined;
  return r && parseReceipt(r);
}

export function listReceipts(limit = 50): Receipt[] {
  return (db.prepare("SELECT * FROM stock_receipts ORDER BY status = 'pending' DESC, id DESC LIMIT ?").all(limit) as ReceiptRaw[]).map(parseReceipt);
}

export function approveReceipt(id: number, by: string): { pieces: number } | string {
  const r = getReceipt(id);
  if (!r) return "مو موجود";
  if (r.status !== "pending") return "انراجع من قبل";
  const now = Date.now();
  const rows = listStock();
  let pieces = 0;
  db.exec("BEGIN");
  try {
    db.prepare("UPDATE stock_receipts SET status = 'approved', decided_at = ? WHERE id = ?").run(now, id);
    for (const i of r.items) {
      const row = rows.find((x) => x.product === i.product && x.color === i.color && x.size === i.size);
      if (!row) continue;
      db.prepare("UPDATE stock SET quantity = quantity + ?, updated_at = ? WHERE product = ? AND color = ? AND size = ?").run(i.quantity, now, row.product, row.color, row.size);
      const reason = `${r.kind === "incoming" ? "وارد" : "راجع بدون طلب"} #${id}${r.note ? `: ${r.note}` : ""}`.slice(0, 200);
      recordMove({ at: now, product: row.product, color: row.color, size: row.size, delta: i.quantity, before: row.quantity, after: row.quantity + i.quantity, kind: r.kind, reason, by });
      row.quantity += i.quantity;
      pieces += i.quantity;
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  return { pieces };
}

export function rejectReceipt(id: number, reason: string): true | string {
  const r = getReceipt(id);
  if (!r) return "مو موجود";
  if (r.status !== "pending") return "انراجع من قبل";
  db.prepare("UPDATE stock_receipts SET status = 'rejected', decided_at = ?, reason = ? WHERE id = ?").run(Date.now(), reason.trim().slice(0, 300), id);
  return true;
}
