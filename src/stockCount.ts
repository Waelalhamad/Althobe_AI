// The Libya warehouse count (جرد): the warehouse keeper counts our stock (the `stock` table the assistant sells from)
// without seeing its numbers, and sends it. Nothing changes until the team approves it: then each counted cell
// moves by (counted − what the shelf should have had when he sent it: available + pieces held by orders still on the
// shelf), so orders saved in between stay counted.
// He can't add, rename or delete anything: a piece missing from the list is a free-text line or a note, never a product.
// His photos go up one by one as he takes them (uploadCountPhoto), so a page the phone closes while the camera is open
// loses nothing already taken; the count and its notes then name them by path.
import crypto from "node:crypto";
import fs from "node:fs";
import { listCatalog } from "./catalog.js";
import { dataPath, saveFile } from "./media.js";
import { db, listStock, onShelfHeld, recordMove, stockName } from "./store.js";
import { esc, notify } from "./telegram.js";
import type { Role } from "./staff.js";

db.exec(`
  CREATE TABLE IF NOT EXISTS stock_counts (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    at          INTEGER NOT NULL,
    by_role     TEXT    NOT NULL,
    status      TEXT    NOT NULL,          -- 'pending' | 'approved' | 'rejected'
    cells       TEXT    NOT NULL,          -- JSON CountCell[]: every stock cell when sent, with the system's number then
    extras      TEXT    NOT NULL,          -- JSON CountExtra[]: pieces he found that aren't on the list
    note        TEXT    NOT NULL,
    photos      TEXT    NOT NULL,          -- JSON ["media/…jpg"]
    decided_at  INTEGER,
    reason      TEXT    NOT NULL DEFAULT '' -- why the team rejected it
  );
`);
// His notes, each on its own with its photos, about one color or the whole count (note and photos above are the
// single note of counts sent before).
if (!(db.prepare("PRAGMA table_info(stock_counts)").all() as { name: string }[]).some((c) => c.name === "notes")) {
  db.exec("ALTER TABLE stock_counts ADD COLUMN notes TEXT NOT NULL DEFAULT '[]'");
}

export type CountCell = { product: string; color: string; size: string; system: number; counted: number | null };
export type CountExtra = { product: string; color: string; size: string; quantity: number | null; photos?: string[] };
// product and color: what the note is about ('' for the whole count); late: added after the count was sent.
export type CountNote = { text: string; product: string; color: string; photos: string[]; at: number; late?: boolean };
export type StockCount = {
  id: number;
  at: number;
  byRole: Role;
  status: "pending" | "approved" | "rejected";
  cells: CountCell[];
  extras: CountExtra[];
  note: string;
  photos: string[];
  notes: CountNote[];
  decidedAt: number | null;
  reason: string;
};

// What he sees: every product, color and size we keep, with the color's photos and the product's description. No numbers.
export type SheetColor = { color: string; photos: string[]; sizes: string[] };
export type SheetProduct = { product: string; about: string; colors: SheetColor[] };

export function countSheet(): SheetProduct[] {
  const catalog = listCatalog();
  const products: SheetProduct[] = [];
  for (const r of listStock()) {
    let p = products.find((x) => x.product === r.product);
    if (!p) {
      const first = catalog.find((c) => c.product && stockName(c.product) === stockName(r.product) && c.description.trim());
      p = { product: r.product, about: first ? first.description.split("\n")[0]!.trim().slice(0, 160) : "", colors: [] };
      products.push(p);
    }
    let c = p.colors.find((x) => x.color === r.color);
    if (!c) {
      const photos = catalog
        .filter((i) => i.product && stockName(i.product) === stockName(r.product) && stockName(i.name) === stockName(r.color))
        .map((i) => i.file)
        .slice(0, 4);
      c = { color: r.color, photos, sizes: [] };
      p.colors.push(c);
    }
    c.sizes.push(r.size);
  }
  // Sizes in their natural order (56, 58, 60…), the text ones («ستاندرد») last.
  for (const p of products) for (const c of p.colors) c.sizes.sort((a, b) => (Number(a) || Infinity) - (Number(b) || Infinity) || a.localeCompare(b));
  return products;
}

type Raw = {
  id: number;
  at: number;
  by_role: Role;
  status: StockCount["status"];
  cells: string;
  extras: string;
  note: string;
  photos: string;
  notes: string;
  decided_at: number | null;
  reason: string;
};
const parse = (r: Raw): StockCount => ({
  id: r.id,
  at: r.at,
  byRole: r.by_role,
  status: r.status,
  cells: JSON.parse(r.cells) as CountCell[],
  extras: JSON.parse(r.extras) as CountExtra[],
  note: r.note,
  photos: JSON.parse(r.photos) as string[],
  notes: JSON.parse(r.notes) as CountNote[],
  decidedAt: r.decided_at,
  reason: r.reason,
});

// The latest counts, and every one still waiting for the team however old (he sends one per model).
export function listCounts(limit = 20): StockCount[] {
  return (
    db.prepare("SELECT * FROM stock_counts WHERE status = 'pending' OR id IN (SELECT id FROM stock_counts ORDER BY id DESC LIMIT ?) ORDER BY id DESC").all(limit) as Raw[]
  ).map(parse);
}

function getCount(id: number): StockCount | undefined {
  const r = db.prepare("SELECT * FROM stock_counts WHERE id = ?").get(id) as Raw | undefined;
  return r ? parse(r) : undefined;
}

// For his phone: whether a count is waiting for the team, how the last one ended, and his notes on it. Never the
// system's numbers.
export function countStatus() {
  const last = listCounts(1)[0];
  return last
    ? { id: last.id, at: last.at, status: last.status, decidedAt: last.decidedAt, reason: last.reason, notes: last.notes, note: last.note }
    : null;
}

// Did this count cover the model: sent for it alone, or a whole count with a number for it.
const covers = (c: StockCount, product: string) =>
  c.cells.some((x) => x.product === product && x.counted !== null) || (c.cells.length > 0 && c.cells.every((x) => x.product === product));

// For his phone, per model: how its last count ended (waiting, approved, rejected and why). Never the system's numbers.
export function countStatuses() {
  const counts = listCounts(200);
  const out: Record<string, NonNullable<ReturnType<typeof countStatus>>> = {};
  for (const product of new Set(listStock().map((r) => r.product))) {
    const c = counts.find((x) => covers(x, product));
    if (c) out[product] = { id: c.id, at: c.at, status: c.status, decidedAt: c.decidedAt, reason: c.reason, notes: c.notes, note: c.note };
  }
  return out;
}

const text = (v: unknown, max: number) => String(v ?? "").trim().replace(/\s+/g, " ").slice(0, max);
const count = (v: unknown): number | null | undefined => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isInteger(n) && n >= 0 && n <= 100_000 ? n : undefined;
};

const PHOTO_TYPES = ["image/jpeg", "image/png", "image/webp"];
const PHOTO_PATH = /^media\/count-[0-9a-f]{24}\.(jpg|png|webp)$/;
const MAX_PHOTO = 6 * 1024 * 1024;

// One photo he took for the count, saved as it is taken. Returns its path, or an error in Arabic.
let uploads = { day: "", n: 0 };
export function uploadCountPhoto(input: { data?: unknown }): { file: string } | string {
  const m = /^data:(image\/[\w+.-]+);base64,(.+)$/s.exec(String(input.data ?? ""));
  if (!m || !PHOTO_TYPES.includes(m[1]!)) return "الصورة لازم تكون jpg أو png";
  const data = Buffer.from(m[2]!, "base64");
  if (!data.length) return "الصورة فاضية، جرّب مرة تانية";
  if (data.length > MAX_PHOTO) return "الصورة كبيرة كتير";
  // A cap per day, so a stuck phone retrying in a loop can't fill the disk.
  const day = new Date().toISOString().slice(0, 10);
  if (uploads.day !== day) uploads = { day, n: 0 };
  if (++uploads.n > 300) return "وصلت لحد الصور لليوم";
  return { file: saveFile("media", `count-${crypto.randomBytes(12).toString("hex")}`, data, m[1]!) };
}

// The full path of one of his count photos (for his phone to show it back), or undefined.
export function countPhotoPath(file: string): string | undefined {
  if (!PHOTO_PATH.test(file)) return undefined;
  const full = dataPath(file);
  return full && fs.existsSync(full) ? full : undefined;
}

// Photo paths from his phone: only ones he uploaded, at most `max`. undefined: one isn't his.
function photoList(v: unknown, max: number): string[] | undefined {
  const list = [...new Set((Array.isArray(v) ? v : []).map((p) => String(p ?? "")))].slice(0, max);
  return list.every((p) => countPhotoPath(p)) ? list : undefined;
}

// One note from his phone, or an error in Arabic (an empty one is skipped: null).
function noteOf(v: unknown, at: number, late = false): CountNote | null | string {
  const n = (v ?? {}) as Record<string, unknown>;
  const photos = photoList(n.photos, 8);
  if (!photos) return "في صورة ما انرفعت. شيلها وارفعها من جديد";
  const note: CountNote = { text: String(n.text ?? "").trim().slice(0, 1500), product: text(n.product, 80), color: text(n.color, 60), photos, at };
  if (late) note.late = true;
  return note.text || note.photos.length ? note : null;
}

// He sends the count of one model (product), or of the whole warehouse (a page from before models were sent apart).
// Every cell must be one of ours; a blank one is "not counted". One count per model waits for the team at a time, the
// other models can still be sent. Returns an error in Arabic, or the id.
export function submitCount(
  input: { product?: unknown; counts?: unknown; extras?: unknown; notes?: unknown; note?: unknown; photos?: unknown },
  by: Role,
): { id: number } | string {
  const product = input.product === undefined ? undefined : String(input.product);
  const pending = listCounts(1).filter((c) => c.status === "pending");
  if (product === undefined ? pending.length : pending.some((c) => covers(c, product)))
    return product === undefined ? "في جرد مبعوت لسا ما راجعتو الإدارة. استنى ردّها" : "جرد هالموديل مبعوت ولسا ما راجعتو الإدارة. فيك تعدّ موديل تاني";
  const stock = listStock().filter((r) => product === undefined || r.product === product);
  if (!stock.length) return "هالموديل مو بالقائمة. حدّث الصفحة وجرّب مرة تانية";
  const key = (p: string, c: string, s: string) => `${p}|${c}|${s}`;
  const given = new Map<string, number | null>();
  for (const item of (Array.isArray(input.counts) ? input.counts : []) as Record<string, unknown>[]) {
    const k = key(String(item?.product ?? ""), String(item?.color ?? ""), String(item?.size ?? ""));
    if (!stock.some((r) => key(r.product, r.color, r.size) === k)) return "في سطر مو من القائمة. حدّث الصفحة وجرّب مرة تانية";
    const n = count(item?.counted);
    if (n === undefined) return `العدد لازم يكون رقم صحيح (${text(item?.product, 60)} ${text(item?.color, 30)} ${text(item?.size, 20)})`;
    given.set(k, n);
  }
  const at = Date.now();
  const extras: CountExtra[] = [];
  for (const e of ((Array.isArray(input.extras) ? input.extras : []) as Record<string, unknown>[]).slice(0, 80)) {
    const photos = photoList(e?.photos, 4);
    if (!photos) return "في صورة ما انرفعت. شيلها وارفعها من جديد";
    const line: CountExtra = { product: text(e?.product, 80), color: text(e?.color, 60), size: text(e?.size, 30), quantity: count(e?.quantity) ?? null };
    if (photos.length) line.photos = photos;
    if (line.color || line.size || photos.length) extras.push(line);
  }
  const notes: CountNote[] = [];
  for (const n of (Array.isArray(input.notes) ? input.notes : []).slice(0, 60)) {
    const note = noteOf(n, at);
    if (typeof note === "string") return note;
    if (note) notes.push(note);
  }
  // A page loaded before notes existed sends one note and its photos as data: kept as a note of the whole count.
  const oldPhotos: string[] = [];
  for (const p of (Array.isArray(input.photos) ? input.photos : []).slice(0, 4)) {
    const up = uploadCountPhoto({ data: p });
    if (typeof up === "string") return up;
    oldPhotos.push(up.file);
  }
  const oldNote = String(input.note ?? "").trim().slice(0, 3000);
  if (oldNote || oldPhotos.length) notes.push({ text: oldNote, product: "", color: "", photos: oldPhotos, at });
  const counted = [...given.values()].filter((n) => n !== null).length;
  if (!counted && !extras.length && !notes.length) return "ما في ولا عدد مكتوب";

  // What the shelf should have: what we sell plus the pieces of orders still on it (not picked up by Darb yet, and
  // returns handed back but not confirmed). Against available alone, a counted piece held for an order would be
  // added to what we sell and sold twice.
  const held = onShelfHeld();
  const cells: CountCell[] = stock.map((r) => ({
    product: r.product,
    color: r.color,
    size: r.size,
    system: r.quantity + (held.get(key(r.product, r.color, r.size)) ?? 0),
    counted: given.get(key(r.product, r.color, r.size)) ?? null,
  }));
  const id = Number(
    db
      .prepare("INSERT INTO stock_counts (at, by_role, status, cells, extras, note, photos, notes) VALUES (?, ?, 'pending', ?, ?, '', '[]', ?)")
      .run(at, by, JSON.stringify(cells), JSON.stringify(extras), JSON.stringify(notes)).lastInsertRowid,
  );
  const differ = cells.filter((c) => c.counted !== null && c.counted !== c.system).length;
  const photoCount = notes.reduce((n, x) => n + x.photos.length, 0) + extras.reduce((n, x) => n + (x.photos?.length ?? 0), 0);
  notify(
    "staff",
    `📋 <b>جرد مستودع ليبيا وصل${product === undefined ? "" : `: ${esc(product)}`}</b>
انعدّ ${counted} من ${cells.length} خانة · <b>${differ}</b> فيها فرق${extras.length ? ` · ${extras.length} قطعة مش بالقائمة` : ""}${notes.length ? ` · ${notes.length} ملاحظة` : ""}${photoCount ? ` · ${photoCount} صورة` : ""}${notes
      .slice(0, 5)
      .map((n) => (n.text ? `\n📝 ${n.color ? `<b>${esc(`${n.product} ${n.color}`)}:</b> ` : ""}${esc(n.text.slice(0, 200))}` : ""))
      .join("")}
راجعو واعتمدو من اللوحة (موظف ليبيا ← الجرد).`,
  );
  return { id };
}

// A note he adds to a count he sent (id; the last one without it), while the team hasn't decided on it yet.
export function addCountNote(input: unknown, by: Role): CountNote | string {
  const id = Number((input as { id?: unknown } | undefined)?.id) || null;
  const c = db.prepare("SELECT * FROM stock_counts WHERE status = 'pending' AND (? IS NULL OR id = ?) ORDER BY id DESC LIMIT 1").get(id, id) as Raw | undefined;
  if (!c) return "ما في جرد ناطر المراجعة. اكتب الملاحظة مع الجرد الجاي";
  const note = noteOf(input, Date.now(), true);
  if (typeof note === "string") return note;
  if (!note) return "اكتب الملاحظة أو حط صورة";
  const notes = parse(c).notes;
  if (notes.length >= 100) return "كتير ملاحظات على هالجرد";
  notes.push(note);
  db.prepare("UPDATE stock_counts SET notes = ? WHERE id = ?").run(JSON.stringify(notes), c.id);
  notify(
    "staff",
    `📝 <b>ملاحظة جديدة على جرد ليبيا</b>${by === "admin" ? " (من الإدارة)" : ""}${note.color ? `\n<b>${esc(`${note.product} ${note.color}`)}</b>` : ""}${note.text ? `\n${esc(note.text.slice(0, 500))}` : ""}${note.photos.length ? `\n📷 ${note.photos.length} صورة` : ""}`,
  );
  return note;
}

// The team approves: each counted cell still in stock moves by (counted − system when sent). Returns the cells changed.
export function approveCount(id: number): { changed: number } | string {
  const c = getCount(id);
  if (!c) return "الجرد مو موجود";
  if (c.status !== "pending") return "هالجرد انراجع قبل";
  let changed = 0;
  const at = Date.now();
  db.exec("BEGIN");
  try {
    const update = db.prepare("UPDATE stock SET quantity = quantity + ?, updated_at = ? WHERE product = ? AND color = ? AND size = ?");
    for (const cell of c.cells) {
      if (cell.counted === null || cell.counted === cell.system) continue;
      const moved = Number(update.run(cell.counted - cell.system, at, cell.product, cell.color, cell.size).changes);
      changed += moved;
      if (moved)
        recordMove({ at, product: cell.product, color: cell.color, size: cell.size, delta: cell.counted - cell.system, kind: "count", reason: `جرد #${id}`, by: "الإدارة" });
    }
    db.prepare("UPDATE stock_counts SET status = 'approved', decided_at = ? WHERE id = ?").run(at, id);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  return { changed };
}

export function rejectCount(id: number, reason: unknown): true | string {
  const c = getCount(id);
  if (!c) return "الجرد مو موجود";
  if (c.status !== "pending") return "هالجرد انراجع قبل";
  db.prepare("UPDATE stock_counts SET status = 'rejected', decided_at = ?, reason = ? WHERE id = ?").run(Date.now(), text(reason, 300), id);
  return true;
}
