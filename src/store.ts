// Small SQLite database (built into Node): WhatsApp conversations, AI usage, activity log, settings.
// WhatsApp's API doesn't let us fetch chat history, so we keep our own copy.
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { aiCostUsd, config } from "./config.js";
import type { ChatTurn } from "./agent.js";

fs.mkdirSync(path.dirname(path.resolve(config.databasePath)), { recursive: true });
export const db = new DatabaseSync(config.databasePath);

db.exec(`
  CREATE TABLE IF NOT EXISTS messages (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    customer    TEXT    NOT NULL,          -- customer's WhatsApp number
    role        TEXT    NOT NULL,          -- 'customer' | 'business'
    source      TEXT    NOT NULL,          -- 'customer' | 'ai' | 'staff'
    text        TEXT    NOT NULL,
    wamid       TEXT    UNIQUE,            -- WhatsApp message id (dedupes webhook retries)
    created_at  INTEGER NOT NULL           -- unix ms
  );
  CREATE INDEX IF NOT EXISTS messages_customer ON messages (customer, id);
  CREATE INDEX IF NOT EXISTS messages_created ON messages (created_at);

  CREATE TABLE IF NOT EXISTS pauses (
    customer    TEXT    PRIMARY KEY,
    until       INTEGER NOT NULL,          -- unix ms; AI is silent until then
    reason      TEXT    NOT NULL
  );

  -- One row per AI decision, for the dashboard's numbers and cost.
  CREATE TABLE IF NOT EXISTS ai_calls (
    id                INTEGER PRIMARY KEY AUTOINCREMENT,
    customer          TEXT    NOT NULL,    -- see Channel below
    channel           TEXT    NOT NULL,    -- 'whatsapp' | 'messenger' | 'instagram' | 'chatwoot'
    action            TEXT    NOT NULL,    -- 'reply' | 'handoff' | 'order' | 'error' | 'followup'
    reason            TEXT,
    model             TEXT,
    prompt_tokens     INTEGER NOT NULL DEFAULT 0,
    cached_tokens     INTEGER NOT NULL DEFAULT 0,
    completion_tokens INTEGER NOT NULL DEFAULT 0, -- includes reasoning tokens
    reasoning_tokens  INTEGER NOT NULL DEFAULT 0,
    latency_ms        INTEGER NOT NULL DEFAULT 0,
    created_at        INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS ai_calls_created ON ai_calls (created_at);
  CREATE INDEX IF NOT EXISTS ai_calls_customer ON ai_calls (customer, id);

  -- What the server did (the same lines as the console log).
  CREATE TABLE IF NOT EXISTS events (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    conversation  TEXT    NOT NULL,
    message       TEXT    NOT NULL,
    created_at    INTEGER NOT NULL
  );

  -- Settings changed from the dashboard (they override the environment variables).
  CREATE TABLE IF NOT EXISTS settings (
    key    TEXT PRIMARY KEY,
    value  TEXT NOT NULL
  );
`);

// Columns added later.
const columns = db.prepare("PRAGMA table_info(messages)").all() as { name: string }[];
for (const [name, type] of [
  ["history", "INTEGER NOT NULL DEFAULT 0"], // 1 = imported from the WhatsApp Business app's chat history
  ["media_type", "TEXT"], // 'image' | 'audio' | 'video' | 'document' | 'sticker'
  ["media_file", "TEXT"], // path inside DATA_DIR, e.g. media/wamid.jpg or catalog/abc.jpg
  ["media_mime", "TEXT"],
]) {
  if (!columns.some((c) => c.name === name)) db.exec(`ALTER TABLE messages ADD COLUMN ${name} ${type}`);
}

const insertMessage = db.prepare(
  `INSERT OR IGNORE INTO messages (customer, role, source, text, wamid, created_at, history, media_type, media_file, media_mime)
   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
);

export type StoredMedia = { type: string; file: string; mime: string };

type StoredMessage = {
  customer: string;
  role: ChatTurn["role"];
  source: "customer" | "ai" | "staff";
  text: string;
  wamid?: string;
  createdAt?: number;
  media?: StoredMedia;
};

// The bot never sends 👌 or 🙏: a customer asked twice, on religious grounds, and the owner agreed (Dec 2026). The model
// copies them from its examples and its own earlier messages, so they are taken out of what is sent, saved and re-read.
export function noHands(text: string): string {
  if (!/👌|🙏/u.test(text)) return text;
  const clean = text
    .replace(/[ \t]*(?:👌|🙏)(?:\p{Emoji_Modifier}|\uFE0F)*/gu, "")
    .replace(/^[ \t]+|[ \t]+$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return clean || "تمام 😊";
}

// Returns false if this WhatsApp message id was already stored (duplicate delivery).
export function saveMessage(m: StoredMessage, fromHistory = false): boolean {
  const result = insertMessage.run(
    m.customer,
    m.role,
    m.source,
    m.source === "ai" ? noHands(m.text) : m.text,
    m.wamid ?? null,
    m.createdAt ?? Date.now(),
    fromHistory ? 1 : 0,
    m.media?.type ?? null,
    m.media?.file ?? null,
    m.media?.mime ?? null,
  );
  return result.changes > 0;
}

// Fills in a message after its photo/voice note was downloaded (and transcribed).
const updateMedia = db.prepare(
  "UPDATE messages SET text = ?, media_type = ?, media_file = ?, media_mime = ? WHERE wamid = ?",
);

export function attachMedia(wamid: string, text: string, media: StoredMedia) {
  updateMedia.run(text, media.type, media.file, media.mime, wamid);
}

// Stores one chunk of imported chat history in a single transaction. Returns how many were new.
export function saveHistory(messages: StoredMessage[]): number {
  let added = 0;
  db.exec("BEGIN");
  try {
    for (const m of messages) if (saveMessage(m, true)) added++;
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  return added;
}

// Newest first. Imported history is older than every live message, but arrives in any order,
// so it sorts by its WhatsApp timestamp; live messages sort by arrival (id).
const selectHistory = db.prepare(
  `SELECT role, text, media_type, media_file FROM messages WHERE customer = ?
   ORDER BY history ASC, CASE WHEN history = 1 THEN created_at ELSE id END DESC, id DESC LIMIT ?`,
);

// The customer's photos are given to the AI as files (only the most recent few, to keep cost down).
export function getHistory(customer: string): (ChatTurn & { imageFile?: string })[] {
  const rows = selectHistory.all(customer, config.historyLimit) as {
    role: ChatTurn["role"];
    text: string;
    media_type: string | null;
    media_file: string | null;
  }[];
  let images = 0;
  return rows
    .map((r) => {
      const isImage = r.role === "customer" && r.media_type === "image" && r.media_file && images < config.media.maxImagesPerReply;
      if (isImage) images++;
      return { role: r.role, text: r.role === "business" ? noHands(r.text) : r.text, ...(isImage ? { imageFile: r.media_file! } : {}) };
    })
    .reverse();
}

const upsertPause = db.prepare(
  "INSERT INTO pauses (customer, until, reason) VALUES (?, ?, ?) ON CONFLICT(customer) DO UPDATE SET until = excluded.until, reason = excluded.reason",
);

export function pauseAi(customer: string, reason: string, hours = config.whatsapp.humanPauseHours) {
  const until = Date.now() + hours * 60 * 60 * 1000;
  upsertPause.run(customer, until, reason);
}

const deletePause = db.prepare("DELETE FROM pauses WHERE customer = ?");

export function resumeAi(customer: string) {
  deletePause.run(customer);
}

const selectPause = db.prepare("SELECT until FROM pauses WHERE customer = ?");

export function isAiPaused(customer: string): boolean {
  const row = selectPause.get(customer) as { until: number } | undefined;
  return row !== undefined && row.until > Date.now();
}

// --- AI usage --------------------------------------------------------------

export type AiUsage = {
  model: string;
  promptTokens: number;
  cachedTokens: number;
  completionTokens: number;
  reasoningTokens: number;
  latencyMs: number;
  // Summed per call at each model's price: one decision can mix models (the reply and its check).
  costUsd: number;
};

// Cost in US$, saved with each call since prices differ per model. Older rows get it from their model once.
if (!(db.prepare("PRAGMA table_info(ai_calls)").all() as { name: string }[]).some((c) => c.name === "cost_usd")) {
  db.exec("ALTER TABLE ai_calls ADD COLUMN cost_usd REAL");
  const old = db.prepare("SELECT id, model, prompt_tokens, cached_tokens, completion_tokens FROM ai_calls").all() as {
    id: number;
    model: string | null;
    prompt_tokens: number;
    cached_tokens: number;
    completion_tokens: number;
  }[];
  const setCost = db.prepare("UPDATE ai_calls SET cost_usd = ? WHERE id = ?");
  db.exec("BEGIN");
  for (const r of old) setCost.run(aiCostUsd(r.model, r.prompt_tokens, r.cached_tokens, r.completion_tokens), r.id);
  db.exec("COMMIT");
}

const insertAiCall = db.prepare(
  `INSERT INTO ai_calls (customer, channel, action, reason, model, prompt_tokens, cached_tokens,
     completion_tokens, reasoning_tokens, latency_ms, cost_usd, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
);

export function recordAiCall(call: {
  customer: string;
  channel: Channel;
  action: "reply" | "handoff" | "order" | "transfer" | "none" | "error" | "followup" | "lesson" | "draft" | "photo";
  reason?: string;
  usage?: AiUsage;
}) {
  const u = call.usage;
  insertAiCall.run(
    call.customer,
    call.channel,
    call.action,
    call.reason ?? null,
    u?.model ?? null,
    u?.promptTokens ?? 0,
    u?.cachedTokens ?? 0,
    u?.completionTokens ?? 0,
    u?.reasoningTokens ?? 0,
    u?.latencyMs ?? 0,
    u?.costUsd ?? 0,
    Date.now(),
  );
}

// --- Activity log ------------------------------------------------------------

const insertEvent = db.prepare("INSERT INTO events (conversation, message, created_at) VALUES (?, ?, ?)");

export function recordEvent(conversation: string, message: string) {
  insertEvent.run(conversation, message, Date.now());
}

// Keep the log from growing forever: drop events older than 30 days, once an hour.
setInterval(() => {
  db.prepare("DELETE FROM events WHERE created_at < ?").run(Date.now() - 30 * 24 * 60 * 60 * 1000);
}, 60 * 60 * 1000).unref();

// --- Settings ------------------------------------------------------------------

const selectSetting = db.prepare("SELECT value FROM settings WHERE key = ?");
const upsertSetting = db.prepare(
  "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
);

export function getSetting(key: string): string | undefined {
  return (selectSetting.get(key) as { value: string } | undefined)?.value;
}

export function setSetting(key: string, value: string) {
  upsertSetting.run(key, value);
}

// How long the AI stays out of a chat after the team writes in it (Settings). Each team message restarts it,
// so the AI only comes back once the team has been quiet that long.
export function teamPauseMinutes(): number {
  const minutes = Number(getSetting("team_pause_minutes"));
  return Number.isFinite(minutes) && minutes >= 5 ? minutes : 30;
}

// Also moves the chats paused by a team reply right now to the new length.
export function setTeamPauseMinutes(minutes: number) {
  const change = (minutes - teamPauseMinutes()) * 60 * 1000;
  setSetting("team_pause_minutes", String(minutes));
  db.prepare("UPDATE pauses SET until = until + ? WHERE reason LIKE 'team replied%'").run(change);
}

// Before this setting, a team reply paused the AI for HUMAN_PAUSE_HOURS; the chats paused that way get the new length.
if (getSetting("team_pause_minutes") === undefined) {
  const change = (teamPauseMinutes() - config.whatsapp.humanPauseHours * 60) * 60 * 1000;
  setSetting("team_pause_minutes", String(teamPauseMinutes()));
  db.prepare("UPDATE pauses SET until = until + ? WHERE reason LIKE 'team replied%'").run(change);
}

// --- Orders the AI collected (the team confirms them) --------------------------------

db.exec(`
  CREATE TABLE IF NOT EXISTS orders (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    customer    TEXT    NOT NULL,          -- see Channel below
    channel     TEXT    NOT NULL,          -- 'whatsapp' | 'messenger' | 'instagram' | 'chatwoot'
    name        TEXT    NOT NULL,
    phone       TEXT    NOT NULL,
    city        TEXT    NOT NULL,
    address     TEXT    NOT NULL,
    items       TEXT    NOT NULL,          -- JSON: [{ color, size, quantity }]
    total       TEXT    NOT NULL,          -- as the AI stated it, e.g. "385 دينار"
    notes       TEXT    NOT NULL DEFAULT '',
    status      TEXT    NOT NULL DEFAULT 'new', -- 'new' | 'confirmed' | 'delivered' | 'cancelled'
    created_at  INTEGER NOT NULL,
    updated_at  INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS orders_created ON orders (created_at);
`);
// Who recorded the order: the AI (customer confirmed the summary) or the team (from the dashboard).
if (!(db.prepare("PRAGMA table_info(orders)").all() as { name: string }[]).some((c) => c.name === "source")) {
  db.exec("ALTER TABLE orders ADD COLUMN source TEXT NOT NULL DEFAULT 'ai'");
}
// The Darb Assabil shipment made from the order: its id, reference number (what the courier and customer see) and status.
if (!(db.prepare("PRAGMA table_info(orders)").all() as { name: string }[]).some((c) => c.name === "darb_ref")) {
  db.exec(`ALTER TABLE orders ADD COLUMN darb_id TEXT;
    ALTER TABLE orders ADD COLUMN darb_ref TEXT;
    ALTER TABLE orders ADD COLUMN darb_status TEXT;
    ALTER TABLE orders ADD COLUMN darb_at INTEGER;`);
}

// Team orders for customers who write from a WhatsApp username were saved without the "LY." of their id
// (fixed in the dashboard route): link them back to their chat.
db.exec(`UPDATE orders SET customer = (
    SELECT m.customer FROM messages m WHERE m.customer GLOB '[A-Z][A-Z].*' AND substr(m.customer, 4) = orders.customer LIMIT 1)
  WHERE source = 'team' AND customer NOT GLOB '*[^0-9]*'
    AND EXISTS (SELECT 1 FROM messages m WHERE m.customer GLOB '[A-Z][A-Z].*' AND substr(m.customer, 4) = orders.customer)`);

// How the customer pays: "cash" on delivery (what we prefer) or bank "transfer"; empty on older orders.
if (!(db.prepare("PRAGMA table_info(orders)").all() as { name: string }[]).some((c) => c.name === "payment")) {
  db.exec("ALTER TABLE orders ADD COLUMN payment TEXT NOT NULL DEFAULT ''");
}
export const PAYMENTS = ["cash", "transfer"] as const;
export type Payment = (typeof PAYMENTS)[number];
export const PAYMENT_LABEL: Record<Payment, string> = { cash: "كاش عند الاستلام", transfer: "تحويل مصرفي" };

// product: which product (empty on orders saved before there could be several).
export type OrderItem = { product?: string; color: string; size: string; quantity: number };

export type NewOrder = {
  customer: string;
  channel: Channel;
  name: string;
  phone: string;
  city: string;
  address: string;
  items: OrderItem[];
  total: string;
  notes: string;
  payment?: Payment;
  source?: "ai" | "team";
  status?: OrderStatus;
};

const insertOrder = db.prepare(
  `INSERT INTO orders (customer, channel, name, phone, city, address, items, total, notes, payment, source, status, created_at, updated_at)
   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
);

export function saveOrder(o: NewOrder): number {
  const now = Date.now();
  const result = insertOrder.run(
    o.customer, o.channel, o.name, o.phone, o.city, o.address, JSON.stringify(o.items), o.total, o.notes, o.payment ?? "",
    o.source ?? "ai", o.status ?? "new", now, now,
  );
  const id = Number(result.lastInsertRowid);
  if ((o.status ?? "new") !== "cancelled") takeStock(id, o.items, false, "order");
  return id;
}

// The same items already ordered by this customer and still open: the AI re-sending an order it took earlier in the chat.
// The same pieces (color, size, quantity), whatever the product is called: the AI wrote "الثوب العربي" one day and
// "طقم عربي ثلاث قطع" the next for the same order.
export const sameItemsKey = (items: OrderItem[]) =>
  items
    .map((i) => `${stockName(i.color)}|${stockName(i.size).replace(/\D/g, "") || stockName(i.size)}|${i.quantity}`)
    .sort()
    .join(";");

export function findSameOrder(customer: string, items: OrderItem[], since: number): number | undefined {
  const key = sameItemsKey(items);
  const rows = db
    .prepare("SELECT id, items FROM orders WHERE customer = ? AND status IN ('new', 'confirmed') AND created_at > ? ORDER BY id DESC")
    .all(customer, since) as { id: number; items: string }[];
  return rows.find((r) => sameItemsKey(JSON.parse(r.items) as OrderItem[]) === key)?.id;
}

// The customer's latest open order (new or confirmed) since a time: the team is warned before recording a second one.
export function openOrderOf(customer: string, since: number): { id: number; status: string; source: string; createdAt: number } | undefined {
  return db
    .prepare("SELECT id, status, source, created_at AS createdAt FROM orders WHERE customer = ? AND status IN ('new', 'confirmed') AND created_at > ? ORDER BY id DESC LIMIT 1")
    .get(customer, since) as { id: number; status: string; source: string; createdAt: number } | undefined;
}

// The customer's one open cash order that hasn't gone to Darb: they can still pay it by transfer. None when there are
// two (which one?) or for an exchange (its amount isn't a price).
export function cashOrderOf(customer: string): number | undefined {
  const rows = db
    .prepare(
      `SELECT id, payment, exchange_of FROM orders WHERE customer = ? AND status IN ('new', 'confirmed') AND darb_id IS NULL AND darb_ref IS NULL
       AND created_at > ? ORDER BY id DESC LIMIT 2`,
    )
    .all(customer, Date.now() - 7 * 24 * 60 * 60 * 1000) as { id: number; payment: string; exchange_of: number | null }[];
  return rows.length === 1 && rows[0]!.payment === "cash" && !rows[0]!.exchange_of ? rows[0]!.id : undefined;
}

// Cash to transfer; false when the order changed meanwhile (sent to Darb, cancelled).
export function payByTransfer(id: number): boolean {
  return (
    db
      .prepare("UPDATE orders SET payment = 'transfer', updated_at = ? WHERE id = ? AND payment = 'cash' AND status IN ('new', 'confirmed') AND darb_id IS NULL AND darb_ref IS NULL")
      .run(Date.now(), id).changes > 0
  );
}

// The customer sent a photo or a file after our bank details: maybe the receipt. The team still checks the money.
export function sentAfterBankDetails(customer: string, since: number): boolean {
  const rows = db
    .prepare("SELECT role, text, media_type FROM messages WHERE customer = ? AND created_at > ? ORDER BY id ASC")
    .all(customer, since) as { role: string; text: string; media_type: string | null }[];
  const details = rows.findIndex((m) => m.role === "business" && /LY\d{20,}/.test(m.text.replace(/[\s-]/g, "")));
  return details >= 0 && rows.slice(details + 1).some((m) => m.role === "customer" && (m.media_type === "image" || m.media_type === "document"));
}

// A map location the customer sent after ordering replaces the one in the order's address (or is added to it).
export function updateOrderLocation(id: number, link: string): { changed: boolean; sentToDarb: boolean } {
  const row = db.prepare("SELECT address, darb_id FROM orders WHERE id = ?").get(id) as { address: string; darb_id: string | null } | undefined;
  if (!row || row.address.includes(link)) return { changed: false, sentToDarb: Boolean(row?.darb_id) };
  const MAP = /https?:\/\/(?:www\.)?(?:maps\.google\.[a-z.]+|google\.[a-z.]+\/maps|maps\.app\.goo\.gl|goo\.gl\/maps)\S*/i;
  const address = MAP.test(row.address) ? row.address.replace(MAP, link) : [row.address.trim(), link].filter(Boolean).join(" - ");
  db.prepare("UPDATE orders SET address = ?, updated_at = ? WHERE id = ?").run(address, Date.now(), id);
  return { changed: true, sentToDarb: Boolean(row.darb_id) };
}

export type OrderFields = Pick<NewOrder, "name" | "phone" | "city" | "address" | "items" | "total" | "notes" | "payment">;

// The team corrects an order (a wrong number, a changed size...).
export function updateOrder(id: number, o: OrderFields): boolean {
  // Changed items (another color or size) move the stock with them.
  const before = stockState(id);
  // Logged only when the pieces changed (an address fix gives back and takes the same pieces).
  const moves = before && JSON.stringify(before.items) !== JSON.stringify(o.items) ? "order-edit" : undefined;
  if (before?.applied) returnStock(id, moves);
  const changed =
    db
      .prepare("UPDATE orders SET name = ?, phone = ?, city = ?, address = ?, items = ?, total = ?, notes = ?, payment = ?, updated_at = ? WHERE id = ?")
      .run(o.name, o.phone, o.city, o.address, JSON.stringify(o.items), o.total, o.notes, o.payment ?? "", Date.now(), id).changes > 0;
  if (before?.applied) takeStock(id, changed ? o.items : before.items, false, moves);
  return changed;
}

export const ORDER_STATUSES = ["new", "confirmed", "delivered", "cancelled"] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export function setOrderStatus(id: number, status: OrderStatus): boolean {
  const before = stockState(id);
  const changed = db.prepare("UPDATE orders SET status = ?, updated_at = ? WHERE id = ?").run(status, Date.now(), id).changes > 0;
  // A cancelled order gives its pieces back while they are still on our shelf. Once Darb's courier took them they
  // stay held until the warehouse has them in hand («استلمت الراجع»): never sold while in a Darb car. Un-cancelling
  // takes them again (not once its return is in our hands: the pieces are back on the shelf).
  if (changed && before) {
    if (status === "cancelled" && before.applied) {
      if (!pickedUp(id)) returnStock(id, "cancel");
    } else if (status !== "cancelled" && before.status === "cancelled" && !before.applied && !before.received) takeStock(id, before.items, false, "order");
    // Delivered after all, though we marked its return received: the pieces are gone again.
    else if (status === "delivered" && before.received) {
      if (!before.applied) takeStock(id, before.items, false, "order");
      db.prepare("UPDATE orders SET return_received_at = NULL, return_received_by = '', return_restocked = 0, return_pieces = 0 WHERE id = ?").run(id);
    }
  }
  return changed;
}

// --- Stock: pieces left per product, color and size (set by the team in the dashboard) ---
// An order takes its pieces when it is saved and gives them back when it is cancelled. Orders from before stock
// was kept never took any (stock_applied 0), so cancelling them changes nothing.

db.exec(`
  CREATE TABLE IF NOT EXISTS stock (
    product     TEXT    NOT NULL,
    color       TEXT    NOT NULL,
    size        TEXT    NOT NULL,
    quantity    INTEGER NOT NULL,          -- may go below 0 when more was sold than counted
    updated_at  INTEGER NOT NULL,
    PRIMARY KEY (product, color, size)
  );
`);
if (!(db.prepare("PRAGMA table_info(orders)").all() as { name: string }[]).some((c) => c.name === "stock_applied")) {
  db.exec("ALTER TABLE orders ADD COLUMN stock_applied INTEGER NOT NULL DEFAULT 0");
}
// A return the warehouse confirmed it has in hand («استلمت الراجع»): when, by whom, and whether its pieces went back to
// what we can sell (0: the hold was only let go, for pieces a count puts back).
if (!(db.prepare("PRAGMA table_info(orders)").all() as { name: string }[]).some((c) => c.name === "return_received_at")) {
  db.exec(`ALTER TABLE orders ADD COLUMN return_received_at INTEGER;
    ALTER TABLE orders ADD COLUMN return_received_by TEXT NOT NULL DEFAULT '';
    ALTER TABLE orders ADD COLUMN return_restocked INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE orders ADD COLUMN return_pieces INTEGER NOT NULL DEFAULT 0;`);
}

// When someone of the team marked "we asked the customer" by hand (a call, another phone). Messages the team sends count on their own.
if (!(db.prepare("PRAGMA table_info(orders)").all() as { name: string }[]).some((c) => c.name === "asked_at")) {
  db.exec("ALTER TABLE orders ADD COLUMN asked_at INTEGER");
}
export function setOrderAsked(id: number, asked: boolean): boolean {
  return db.prepare("UPDATE orders SET asked_at = ? WHERE id = ?").run(asked ? Date.now() : null, id).changes > 0;
}

// A hidden piece is counted and sold, but never shown or offered: the AI sells it only to a customer who names that
// color himself (the wave set's dark grey, 6 pieces, Nov 2026).
if (!(db.prepare("PRAGMA table_info(stock)").all() as { name: string }[]).some((c) => c.name === "hidden")) {
  db.exec("ALTER TABLE stock ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0");
}

export type StockRow = { product: string; color: string; size: string; quantity: number; updatedAt: number; hidden: boolean };

export function listStock(): StockRow[] {
  const rows = db
    .prepare("SELECT product, color, size, quantity, updated_at AS updatedAt, hidden FROM stock ORDER BY product, color, size")
    .all() as (Omit<StockRow, "hidden"> & { hidden: number })[];
  return rows.map((r) => ({ ...r, hidden: r.hidden === 1 }));
}

// --- Every change to a stock cell, with why and by whom (Dec 2026) ---
// kind: manual (the stock page, with a reason), new-cell / removed-cell (a color or size added or taken off the
// table), count (a warehouse count approved), order (an order took its pieces), cancel (a cancel gave them back
// before they left), order-edit (an order's pieces changed), return («استلمت الراجع», an exchange's old piece, or a
// return with no order, approved), incoming (new goods from the supplier, approved).
// before / after: the cell's quantity around the change, when the change knew it.
db.exec(`
  CREATE TABLE IF NOT EXISTS stock_moves (
    id        INTEGER PRIMARY KEY AUTOINCREMENT,
    at        INTEGER NOT NULL,
    product   TEXT    NOT NULL,
    color     TEXT    NOT NULL,
    size      TEXT    NOT NULL,
    delta     INTEGER NOT NULL,
    before    INTEGER,
    after     INTEGER,
    kind      TEXT    NOT NULL,
    reason    TEXT    NOT NULL DEFAULT '',
    by        TEXT    NOT NULL DEFAULT '',
    order_id  INTEGER
  );
  CREATE INDEX IF NOT EXISTS stock_moves_product ON stock_moves (product, at);
`);

export type StockMoveKind = "manual" | "new-cell" | "removed-cell" | "count" | "order" | "cancel" | "order-edit" | "return" | "incoming";
export type StockMove = {
  id: number;
  at: number;
  product: string;
  color: string;
  size: string;
  delta: number;
  before: number | null;
  after: number | null;
  kind: StockMoveKind;
  reason: string;
  by: string;
  orderId: number | null;
};

const insertMove = db.prepare(
  "INSERT INTO stock_moves (at, product, color, size, delta, before, after, kind, reason, by, order_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
);
export function recordMove(m: Omit<StockMove, "id" | "at" | "before" | "after" | "reason" | "by" | "orderId"> & Partial<StockMove>) {
  if (!m.delta) return;
  insertMove.run(m.at ?? Date.now(), m.product, m.color, m.size, m.delta, m.before ?? null, m.after ?? null, m.kind, m.reason ?? "", m.by ?? "", m.orderId ?? null);
}

export function listMoves(product: string | undefined, limit = 100): StockMove[] {
  return db
    .prepare(
      `SELECT id, at, product, color, size, delta, before, after, kind, reason, by, order_id AS orderId FROM stock_moves
       ${product ? "WHERE product = ?" : ""} ORDER BY id DESC LIMIT ?`,
    )
    .all(...(product ? [product, limit] : [limit])) as StockMove[];
}

// Sets a product's table to these exact numbers (no base: each cell moves to what is given), logged as a manual
// change. Tests and one-off scripts; the stock page saves with saveProductStock.
export function setProductStock(product: string, rows: { color: string; size: string; quantity: number; hidden?: boolean }[], by = "", reason = "") {
  saveProductStock(product, rows, by, reason);
}

export const MANUAL_REASONS = ["بضاعة جديدة وصلت", "تصحيح بعد عدّ", "غلط بالإدخال", "قطعة تالفة أو ضايعة", "غير هيك"] as const;

// The stock page saves a product's table. Quantities move by what the team changed on the page (typed − what the page
// loaded), never by overwriting: an order taken while the page was open keeps its pieces off. A cell without "base"
// (added on the page) is new. A clearance or hidden change alone moves no quantity. Each change is in stock_moves.
// Cells missing from rows are taken off the table. Returns the cells whose quantity moved.
export function saveProductStock(
  product: string,
  rows: { color: string; size: string; quantity: number; base?: number; hidden?: boolean }[],
  by: string,
  reason: string,
): { color: string; size: string; before: number; after: number }[] {
  const now = Date.now();
  const current = new Map(listStock().filter((r) => r.product === product).map((r) => [`${r.color}|${r.size}`, r]));
  const moved: { color: string; size: string; before: number; after: number }[] = [];
  db.exec("BEGIN");
  try {
    const keep = new Set<string>();
    for (const r of rows) {
      const k = `${r.color}|${r.size}`;
      keep.add(k);
      const was = current.get(k);
      const typed = Math.round(r.quantity);
      if (!was) {
        db.prepare("INSERT INTO stock (product, color, size, quantity, updated_at, hidden) VALUES (?, ?, ?, ?, ?, ?)").run(
          product, r.color, r.size, typed, now, r.hidden ? 1 : 0,
        );
        recordMove({ at: now, product, color: r.color, size: r.size, delta: typed, before: 0, after: typed, kind: "new-cell", reason, by });
        if (typed) moved.push({ color: r.color, size: r.size, before: 0, after: typed });
        continue;
      }
      // An old page (no base) still sends the whole number: what it typed against what is there now.
      const delta = typed - Math.round(r.base ?? was.quantity);
      const hidden = (r.hidden ?? was.hidden) ? 1 : 0;
      if (delta) {
        db.prepare("UPDATE stock SET quantity = quantity + ?, hidden = ?, updated_at = ? WHERE product = ? AND color = ? AND size = ?").run(
          delta, hidden, now, product, r.color, r.size,
        );
        recordMove({ at: now, product, color: r.color, size: r.size, delta, before: was.quantity, after: was.quantity + delta, kind: "manual", reason, by });
        moved.push({ color: r.color, size: r.size, before: was.quantity, after: was.quantity + delta });
      } else if (hidden !== (was.hidden ? 1 : 0)) {
        db.prepare("UPDATE stock SET hidden = ? WHERE product = ? AND color = ? AND size = ?").run(hidden, product, r.color, r.size);
      }
    }
    for (const [k, was] of current) {
      if (keep.has(k)) continue;
      db.prepare("DELETE FROM stock WHERE product = ? AND color = ? AND size = ?").run(product, was.color, was.size);
      recordMove({ at: now, product, color: was.color, size: was.size, delta: -was.quantity, before: was.quantity, after: 0, kind: "removed-cell", reason, by });
      if (was.quantity) moved.push({ color: was.color, size: was.size, before: was.quantity, after: 0 });
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  return moved;
}

// What the team writes about a product on the stock page (fabric, material, feel, season, care…), for the AI to
// talk about it. Kept apart from the stock table: saving quantities replaces that product's rows.
db.exec(`
  CREATE TABLE IF NOT EXISTS product_details (
    product    TEXT PRIMARY KEY,
    details    TEXT    NOT NULL,
    updated_at INTEGER NOT NULL
  );
`);

export const DETAILS_MAX = 1500;

export function listProductDetails(): { product: string; details: string; updatedAt: number }[] {
  return db.prepare("SELECT product, details, updated_at AS updatedAt FROM product_details ORDER BY product").all() as {
    product: string;
    details: string;
    updatedAt: number;
  }[];
}

// Clearance («النمر المكسرة»): pieces the team marks on the stock page (a color in a size, often what's left of a
// color whose other sizes ran out), sold at the product's clearance price. Apart from the stock table, like details.
db.exec(`
  CREATE TABLE IF NOT EXISTS stock_clearance (
    product    TEXT    PRIMARY KEY,
    price      INTEGER NOT NULL,           -- دينار, delivery still free; 0 = usual price, pushed first
    cells      TEXT    NOT NULL,           -- JSON [{ color, size }]
    updated_at INTEGER NOT NULL
  );
`);

export type Clearance = { product: string; price: number; cells: { color: string; size: string }[] };

export function listClearance(): Clearance[] {
  const rows = db.prepare("SELECT product, price, cells FROM stock_clearance ORDER BY product").all() as { product: string; price: number; cells: string }[];
  return rows.map((r) => ({ product: r.product, price: r.price, cells: JSON.parse(r.cells) as Clearance["cells"] }));
}

// No pieces removes it. Price 0: the pieces are pushed first at their usual price (no special price).
export function setClearance(product: string, price: number, cells: { color: string; size: string }[]) {
  if (!cells.length) {
    db.prepare("DELETE FROM stock_clearance WHERE product = ?").run(product);
    return;
  }
  db.prepare(
    `INSERT INTO stock_clearance (product, price, cells, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (product) DO UPDATE SET price = excluded.price, cells = excluded.cells, updated_at = excluded.updated_at`,
  ).run(product, Math.max(0, Math.round(price) || 0), JSON.stringify(cells), Date.now());
}

// A sale on a whole product («تنزيلات 20%»): what the AI says with its price. Only the percent and/or the words the
// team wrote; the AI never works out a "before" price from them.
db.exec(`
  CREATE TABLE IF NOT EXISTS stock_sale (
    product    TEXT    PRIMARY KEY,
    percent    INTEGER,                    -- 1-90, or null
    label      TEXT    NOT NULL DEFAULT '', -- e.g. «تنزيلات 20%»; empty: «تنزيلات <percent>%»
    updated_at INTEGER NOT NULL
  );
`);
export type Sale = { product: string; percent: number | null; label: string };
export function listSales(): Sale[] {
  return db.prepare("SELECT product, percent, label FROM stock_sale ORDER BY product").all() as Sale[];
}
// No percent and no words removes it.
export function setSale(product: string, percent: number | null, label: string) {
  const p = percent && percent >= 1 && percent <= 90 ? Math.round(percent) : null;
  const l = label.trim().slice(0, 80);
  if (!p && !l) db.prepare("DELETE FROM stock_sale WHERE product = ?").run(product);
  else
    db.prepare(
      `INSERT INTO stock_sale (product, percent, label, updated_at) VALUES (?, ?, ?, ?)
       ON CONFLICT (product) DO UPDATE SET percent = excluded.percent, label = excluded.label, updated_at = excluded.updated_at`,
    ).run(product, p, l, Date.now());
}
export const saleText = (s: Sale) => s.label || `تنزيلات ${s.percent}%`;

// Empty text removes them.
export function setProductDetails(product: string, details: string) {
  const text = details.trim().slice(0, DETAILS_MAX);
  if (!text) db.prepare("DELETE FROM product_details WHERE product = ?").run(product);
  else
    db.prepare(
      `INSERT INTO product_details (product, details, updated_at) VALUES (?, ?, ?)
       ON CONFLICT (product) DO UPDATE SET details = excluded.details, updated_at = excluded.updated_at`,
    ).run(product, text, Date.now());
}

// A stock product gets a new name everywhere the system keeps it, at once: its stock, details, offer, what open
// orders took of it and those orders' items, and its old name stays an alias (orders and chats that still say it).
// The product photos (a file, not this database) are renamed by the caller after this succeeds.
export function renameStockProduct(from: string, to: string, alsoInside?: () => void): { orders: number } {
  const old = listStock().filter((r) => r.product === from);
  if (!old.length) throw new Error(`no stock product "${from}"`);
  if (!to.trim() || stockName(to) === stockName(from)) throw new Error("the new name is empty or the same");
  if (listStock().some((r) => r.product !== from && stockName(r.product) === stockName(to))) throw new Error(`"${to}" is another product`);
  const rows = listStock();
  let orders = 0;
  db.exec("BEGIN");
  try {
    for (const table of ["stock", "product_details", "stock_clearance", "stock_sale", "order_stock", "stock_moves"]) db.prepare(`UPDATE ${table} SET product = ? WHERE product = ?`).run(to, from);
    const open = db.prepare("SELECT id, items FROM orders WHERE status IN ('new', 'confirmed')").all() as { id: number; items: string }[];
    const save = db.prepare("UPDATE orders SET items = ? WHERE id = ?");
    for (const o of open) {
      const items = JSON.parse(o.items) as OrderItem[];
      let changed = false;
      for (const item of items)
        if (stockProductFor(item.product, rows) === from) {
          item.product = to;
          changed = true;
        }
      if (changed) {
        save.run(JSON.stringify(items), o.id);
        orders++;
      }
    }
    // A count the keeper sent and the team hasn't decided yet: its cells follow, or approving it would miss them.
    const hasCounts = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'stock_counts'").get();
    const counts = (hasCounts ? db.prepare("SELECT id, cells FROM stock_counts WHERE status = 'pending'").all() : []) as { id: number; cells: string }[];
    for (const c of counts) {
      const cells = JSON.parse(c.cells) as { product: string }[];
      if (cells.some((x) => x.product === from))
        db.prepare("UPDATE stock_counts SET cells = ? WHERE id = ?").run(JSON.stringify(cells.map((x) => (x.product === from ? { ...x, product: to } : x))), c.id);
    }
    db.prepare("UPDATE stock_aliases SET product = ? WHERE product = ?").run(to, from);
    db.prepare("DELETE FROM stock_aliases WHERE alias = ?").run(stockName(to));
    db.prepare("INSERT INTO stock_aliases (alias, product, created_at) VALUES (?, ?, ?) ON CONFLICT (alias) DO UPDATE SET product = excluded.product").run(
      stockName(from), to, Date.now(),
    );
    // The photos (a file): last, so their failure undoes all of it.
    alsoInside?.();
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  } finally {
    aliasCache = undefined;
  }
  return { orders };
}

export function deleteProductStock(product: string) {
  db.prepare("DELETE FROM stock WHERE product = ?").run(product);
  // Its card is gone from the stock page: its details and clearance with it.
  db.prepare("DELETE FROM product_details WHERE product = ?").run(product);
  db.prepare("DELETE FROM stock_clearance WHERE product = ?").run(product);
  db.prepare("DELETE FROM stock_sale WHERE product = ?").run(product);
}

// "الأسود" / "أسود" / "اللون: اسود" → "اسود"; Arabic digits → 0-9.
export function stockName(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/^اللون\s*[:：]?\s*/, "")
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[\u064B-\u0652\u0640]/g, "")
    .replace(/[أإآ]/g, "ا")
    .replace(/ة$/g, "ه")
    .replace(/ى/g, "ي")
    .replace(/^ال(?=\S{3,})/, "")
    .replace(/\s+/g, " ");
}

// Products sold in one size: the team writes "ستاندرد" as the size (or none) and no size is asked.
export const ONE_SIZE = /^(?:ستاندرد|ستاندر|ستاندارد|standard|free ?size|فري ?سايز|مقاس واحد|واحد|-)?$/i;
// Our set's names, as the AI and the team write them (it has sizes, from the weight table).
export const SET_NAME = /طقم|ثوب|جلاب|جلبي|كلابي|سوري/;

// Other names of a stock product: what the AI wrote before the product had its dashboard name, or its name before
// a rename ("طقم عربي 3 قطع" → "طقم عربي ثلاث قطع"). Keyed by stockName().
db.exec(`
  CREATE TABLE IF NOT EXISTS stock_aliases (
    alias      TEXT    PRIMARY KEY,
    product    TEXT    NOT NULL,
    created_at INTEGER NOT NULL
  );
`);
// The name an item with no product means, and the old names of our main set (in orders since before 2026-11).
const MAIN_SET_ALIAS = "الثوب العربي";
for (const alias of ["طقم عربي 3 قطع", "الطقم العربي 3 قطع", "طقم عربي ٣ قطع", "الثوب العربي", "ثوب عربي", "طقم عربي", "الطقم العربي", "الطقم العربي ثلاث قطع"])
  db.prepare("INSERT OR IGNORE INTO stock_aliases (alias, product, created_at) VALUES (?, 'طقم عربي ثلاث قطع', ?)").run(stockName(alias), Date.now());

let aliasCache: Map<string, string> | undefined;
export function stockAliases(): Map<string, string> {
  aliasCache ??= new Map((db.prepare("SELECT alias, product FROM stock_aliases").all() as { alias: string; product: string }[]).map((r) => [r.alias, r.product]));
  return aliasCache;
}
export function setStockAlias(alias: string, product: string) {
  const key = stockName(alias);
  if (!key || key === stockName(product)) return;
  db.prepare(
    "INSERT INTO stock_aliases (alias, product, created_at) VALUES (?, ?, ?) ON CONFLICT (alias) DO UPDATE SET product = excluded.product",
  ).run(key, product, Date.now());
  aliasCache = undefined;
}

// The stock product an item's product name means. The name the AI writes can differ from the dashboard's
// ("الثوب العربي" / "طقم عربي ثلاث قطع"): the same name, else the set by any of its names, else one name inside
// the other. An item with no product is the only product kept, if there is one.
const words = (t: string) => t.split(" ").map((w) => w.replace(/^ال(?=\S{3,})/, "")).filter(Boolean);
const only = <T,>(xs: T[]) => (xs.length === 1 ? xs[0] : undefined);

export function stockProductFor(name: string | undefined, rows = listStock()): string | undefined {
  const products = [...new Set(rows.map((r) => r.product))];
  // No product named: what every order was before other products, our main set.
  const n = stockName(name ?? "") || stockName(MAIN_SET_ALIAS);
  const alias = stockAliases().get(n);
  const sets = products.filter((p) => SET_NAME.test(stockName(p)));
  return (
    products.find((p) => stockName(p) === n) ??
    (alias !== undefined ? products.find((p) => stockName(p) === stockName(alias)) : undefined) ??
    // Each word the AI wrote is in the product's name ("فروة شبك" → "فروة أبو شهري مطرز شبك"), or the other way:
    // only when that points to ONE product (plain "فروة" fits all three models and finds none).
    only(products.filter((p) => words(stockName(p)).every((w) => words(n).includes(w)))) ??
    only(products.filter((p) => words(n).every((w) => words(stockName(p)).includes(w)))) ??
    // A set's name that fits none of them by its words: the set, only when one set is kept.
    (SET_NAME.test(n) ? only(sets) : undefined) ??
    (products.length === 1 ? products[0] : undefined)
  );
}

// Products not on sale for now (setting "paused_products", a JSON list of names): the assistant doesn't see, price or
// offer them, so an ad for one product isn't mixed with the others. Their stock, orders and photos stay as they are for
// the team. (The owner, Dec 2026: one product at a time.)
export function pausedProducts(): string[] {
  try {
    const list = JSON.parse(getSetting("paused_products") || "[]") as unknown;
    return Array.isArray(list) ? list.filter((p): p is string => typeof p === "string") : [];
  } catch {
    return [];
  }
}
export function setPausedProducts(products: string[]) {
  setSetting("paused_products", JSON.stringify([...new Set(products)]));
}
export const isPaused = (product: string | undefined, paused = pausedProducts()) =>
  Boolean(product?.trim()) && paused.some((p) => stockName(p) === stockName(product!));

// The product our ad is for now (setting "focus_product"): the assistant sells it to everyone, and the other products
// only to a customer who asks for one (the owner, Dec 2026). Empty: all products alike.
export function focusProduct(rows = listStock()): string | undefined {
  const name = getSetting("focus_product")?.trim();
  return name && !isPaused(name) ? rows.find((r) => stockName(r.product) === stockName(name))?.product : undefined;
}
export function setFocusProduct(product: string) {
  setSetting("focus_product", product);
}

// What an order item's name means while products are paused: the bare set («الطقم العربي», or no name) is the one set on
// sale, not the paused main set. A paused product named as itself stays, and is refused (see orderProblems).
export function onSaleName(name: string | undefined, rows = listStock()): string {
  const paused = pausedProducts();
  const own = name?.trim() ?? "";
  if (!own) {
    const focus = focusProduct(rows);
    if (focus) return focus;
  }
  if (!paused.length || (own && !SET_NAME.test(own))) return own;
  const sets = [...new Set(rows.map((r) => r.product))].filter((p) => SET_NAME.test(p) && !isPaused(p, paused));
  const means = stockProductFor(own, rows);
  const main = stockProductFor("", rows);
  return sets.length === 1 && (!means || (isPaused(means, paused) && means === main)) ? sets[0]! : own;
}

// Does this product come in sizes? The set (and an item with no product) does; another product only if its stock
// has real sizes. A product that isn't the set and isn't kept in stock: one size.
export function hasSizes(product: string | undefined, rows = listStock()): boolean {
  const name = stockName(product ?? "");
  if (!name || SET_NAME.test(name)) return true;
  const kept = stockProductFor(product, rows);
  if (!kept) return false;
  if (SET_NAME.test(stockName(kept))) return true;
  return rows.some((r) => r.product === kept && !ONE_SIZE.test(r.size.trim()));
}

// The stock row an ordered item counts against. Undefined: that item isn't kept in stock.
export function stockRowFor(item: OrderItem, rows = listStock()): StockRow | undefined {
  const product = stockProductFor(item.product, rows);
  if (!product) return undefined;
  // A product in one size: the color's row, whatever the AI wrote as the size ("", "ستاندرد").
  // And a product in one color too: its one row, whatever color was written.
  if (!hasSizes(product, rows)) {
    const own = rows.filter((r) => r.product === product);
    return own.length === 1 ? own[0] : own.find((r) => stockName(r.color) === stockName(item.color));
  }
  const size = stockName(item.size).replace(/\D/g, "") || stockName(item.size);
  return rows.find(
    (r) => r.product === product && stockName(r.color) === stockName(item.color) && (stockName(r.size).replace(/\D/g, "") || stockName(r.size)) === size,
  );
}

// The stock cells each order took. Orders from before it: filled once from their items by today's names (exact
// name or alias, never "the first set"), which is where they were taken from: the main set was the only set kept
// until 2026-11-18, and no order under an old name was saved after the new sets came in.
const ledgerIsNew = !db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'order_stock'").get();
db.exec(`
  CREATE TABLE IF NOT EXISTS order_stock (
    order_id INTEGER NOT NULL,
    idx      INTEGER NOT NULL,             -- the item's place in orders.items
    product  TEXT    NOT NULL,
    color    TEXT    NOT NULL,
    size     TEXT    NOT NULL,
    quantity INTEGER NOT NULL,
    PRIMARY KEY (order_id, idx)
  );
`);
if (ledgerIsNew) {
  const rows = listStock();
  const record = db.prepare("INSERT OR REPLACE INTO order_stock (order_id, idx, product, color, size, quantity) VALUES (?, ?, ?, ?, ?, ?)");
  db.exec("BEGIN");
  try {
    for (const o of db.prepare("SELECT id, items FROM orders WHERE stock_applied = 1").all() as { id: number; items: string }[])
      (JSON.parse(o.items) as OrderItem[]).forEach((item, idx) => {
        const row = stockRowFor(item, rows);
        if (row) record.run(o.id, idx, row.product, row.color, row.size, item.quantity);
      });
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

// Called when a piece runs out (stock.ts sends the Telegram alert).
let onStockOut: ((row: StockRow) => void) | undefined;
export function whenStockRunsOut(fn: (row: StockRow) => void) {
  onStockOut = fn;
}

function stockState(id: number): { items: OrderItem[]; status: OrderStatus; applied: boolean; received: boolean } | undefined {
  const row = db.prepare("SELECT items, status, stock_applied, return_received_at FROM orders WHERE id = ?").get(id) as
    | { items: string; status: OrderStatus; stock_applied: number; return_received_at: number | null }
    | undefined;
  return (
    row && { items: JSON.parse(row.items) as OrderItem[], status: row.status, applied: row.stock_applied === 1, received: row.return_received_at !== null }
  );
}

// hold: the order's cells are recorded again without taking them off the shelf (undoing a receive that only let the
// hold go: those pieces were never added back).
// kind: what the move is logged as (none: not logged, the same pieces given back and taken again).
function takeStock(id: number, items: OrderItem[], hold = false, kind?: StockMoveKind) {
  const rows = listStock();
  const update = db.prepare("UPDATE stock SET quantity = quantity - ?, updated_at = ? WHERE product = ? AND color = ? AND size = ?");
  const record = db.prepare("INSERT OR REPLACE INTO order_stock (order_id, idx, product, color, size, quantity) VALUES (?, ?, ?, ?, ?, ?)");
  db.prepare("DELETE FROM order_stock WHERE order_id = ?").run(id);
  items.forEach((item, idx) => {
    const row = stockRowFor(item, rows);
    if (!row) return; // not kept in stock, or no such color/size: shown on the stock page
    record.run(id, idx, row.product, row.color, row.size, item.quantity);
    if (hold) return;
    update.run(item.quantity, Date.now(), row.product, row.color, row.size);
    if (kind) recordMove({ product: row.product, color: row.color, size: row.size, delta: -item.quantity, before: row.quantity, after: row.quantity - item.quantity, kind, orderId: id });
    const before = row.quantity;
    row.quantity -= item.quantity;
    if (before > 0 && row.quantity <= 0) onStockOut?.(row);
  });
  db.prepare("UPDATE orders SET stock_applied = 1 WHERE id = ?").run(id);
}

// Gives back exactly what the order took (its rows in order_stock), whatever its items are called now.
function returnStock(id: number, kind?: StockMoveKind, by = "") {
  const taken = db.prepare("SELECT product, color, size, quantity FROM order_stock WHERE order_id = ?").all(id) as StockCell[];
  const update = db.prepare("UPDATE stock SET quantity = quantity + ?, updated_at = ? WHERE product = ? AND color = ? AND size = ?");
  for (const t of taken) {
    if (update.run(t.quantity, Date.now(), t.product, t.color, t.size).changes && kind) recordMove({ ...t, delta: t.quantity, kind, by, orderId: id });
  }
  db.prepare("DELETE FROM order_stock WHERE order_id = ?").run(id);
  db.prepare("UPDATE orders SET stock_applied = 0 WHERE id = ?").run(id);
}

type StockCell = { product: string; color: string; size: string; quantity: number };

// Darb's word for "the goods were handed back to us". ("returned" is still in Darb's returns box, "returning" on the road.)
export const BACK_WITH_US = ["released"] as const;

// Returns Darb handed back before the button existed are on the shelf and in the warehouse's counts already: they
// only let their hold go (restocking them would sell pieces twice). Set once, when this code first runs.
if (!getSetting("returns_button_from")) setSetting("returns_button_from", String(Date.now()));
export const returnsButtonFrom = () => Number(getSetting("returns_button_from"));
// When Darb handed the order's goods back (its last change at Darb), or undefined.
export function returnedAt(id: number): number | undefined {
  const row = db
    .prepare("SELECT COALESCE(d.last_event_at, d.synced_at) AS at FROM orders o JOIN darb_shipments d ON d.id = o.darb_id WHERE o.id = ?")
    .get(id) as { at: number | null } | undefined;
  return row?.at ?? undefined;
}
// Coming or came back at Darb. "cancelled" at Darb once its courier took it: the customer refused it, it is on its
// way back (a shipment cancelled before pickup never left our shelf, see PICKED_UP_SQL).
const RETURN_STATUSES = "('released', 'returned', 'returning', 'cancelled')";

// The order's goods left our shelf: Darb's collection courier took them ("booked": «تم قبول طلبك من قبل … مندوب
// تجميع»), and everything after. A shipment Darb cancelled before anyone took it (no "booked" in its timeline) never
// left. SQL on the order as "o".
// (darb_shipments is made by darbTrack.ts; without it, as in tests that don't load it, a cancelled shipment never left.)
const PICKED_UP_SQL = () => {
  const shipments = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'darb_shipments'").get();
  const booked = shipments
    ? "EXISTS (SELECT 1 FROM darb_shipments d, json_each(d.timeline) j WHERE d.id = o.darb_id AND j.value ->> 'type' = 'booked')"
    : "0";
  return `(o.darb_id IS NOT NULL AND COALESCE(o.darb_status, '') NOT IN ('', 'pending', 'deleted') AND (o.darb_status != 'cancelled' OR ${booked}))`;
};
export function pickedUp(id: number): boolean {
  return (db.prepare(`SELECT ${PICKED_UP_SQL()} AS p FROM orders o WHERE o.id = ?`).get(id) as { p: number } | undefined)?.p === 1;
}

// A cancelled order whose shipment Darb's courier took after all (cancelled here while still pending at Darb): its
// pieces left the shelf, so they are held again until the warehouse has them back. Called by the Darb sync when a
// shipment moves from not-taken to taken.
export function holdIfPickedUp(id: number): boolean {
  const o = stockState(id);
  if (!o || o.status !== "cancelled" || o.applied || o.received || !pickedUp(id)) return false;
  takeStock(id, o.items, false, "order");
  return true;
}

// What each order holds, cell by cell (the stock page's "held"): open orders, and pieces with Darb or back from it
// that the warehouse hasn't confirmed yet (back: shown apart). A cancelled order holds what Darb's courier took until
// «استلمت الراجع» (unless Darb delivered it after all: those pieces are sold).
export function heldStock(): (StockCell & { orderId: number; back: boolean })[] {
  return (
    db
      .prepare(
        `SELECT s.order_id AS orderId, s.product, s.color, s.size, s.quantity,
           (o.status = 'cancelled' OR COALESCE(o.darb_status, '') IN ${RETURN_STATUSES}) AS back
         FROM order_stock s JOIN orders o ON o.id = s.order_id
         WHERE o.stock_applied = 1 AND o.return_received_at IS NULL AND (
           o.status IN ('new', 'confirmed') OR COALESCE(o.darb_status, '') IN ${RETURN_STATUSES}
           OR (o.status = 'cancelled' AND COALESCE(o.darb_status, '') != 'completed'))`,
      )
      .all() as (StockCell & { orderId: number; back: number })[]
  ).map((h) => ({ ...h, back: h.back === 1 }));
}

// Pieces coming back that can be sold already (Dec 2026: 46 of 49 returns were with us and unsold, waiting for
// «استلمت الراجع»): refused or cancelled on the road, in Darb's returns box, or handed back and not confirmed yet.
// Not: a shipment we cancelled that Darb still carries (it may be redirected or delivered), one cancelled before
// pickup, or a return from before the button (on the shelf and counted already).
// atDarb: still with Darb, so the new order can't be packed yet.
export function returningStock(): (StockCell & { orderId: number; atDarb: boolean })[] {
  const rows = db
    .prepare(
      `SELECT o.id AS orderId, o.darb_status AS darb, s.product, s.color, s.size, s.quantity
       FROM order_stock s JOIN orders o ON o.id = s.order_id
       WHERE o.stock_applied = 1 AND o.return_received_at IS NULL AND o.status != 'delivered'
         AND o.darb_status IN ${RETURN_STATUSES} AND ${PICKED_UP_SQL()}`,
    )
    .all() as (StockCell & { orderId: number; darb: string })[];
  return rows
    .filter((r) => r.darb !== "released" || (returnedAt(r.orderId) ?? Infinity) >= returnsButtonFrom())
    .map(({ darb, ...r }) => ({ ...r, atDarb: darb !== "released" }));
}

// The stock as the AI sells it: available + pieces coming back. The table's own numbers don't move: an order for a
// returning piece takes its cell below zero, and «استلمت الراجع» brings it back to zero, so it is sold once.
export function sellableStock(): StockRow[] {
  const back = new Map<string, number>();
  for (const r of returningStock()) {
    const k = `${r.product}|${r.color}|${r.size}`;
    back.set(k, (back.get(k) ?? 0) + r.quantity);
  }
  return listStock().map((r) => ({ ...r, quantity: r.quantity + (back.get(`${r.product}|${r.color}|${r.size}`) ?? 0) }));
}

// Pieces held by orders that are still on our shelf: open orders Darb's courier hasn't taken (no shipment, or one
// not picked up), plus returns Darb handed back that nobody confirmed yet. A warehouse count sees them, so it is
// compared with available + these (never available alone, or the same piece is sold twice).
export function onShelfHeld(): Map<string, number> {
  const rows = db
    .prepare(
      `SELECT s.product, s.color, s.size, SUM(s.quantity) AS quantity FROM order_stock s JOIN orders o ON o.id = s.order_id
       WHERE o.stock_applied = 1 AND o.return_received_at IS NULL AND (
         (o.status IN ('new', 'confirmed') AND NOT ${PICKED_UP_SQL()}) OR o.darb_status = 'released')
       GROUP BY s.product, s.color, s.size`,
    )
    .all() as StockCell[];
  return new Map(rows.map((r) => [`${r.product}|${r.color}|${r.size}`, r.quantity]));
}

// «استلمت الراجع»: the warehouse has the order's goods in hand. Its pieces stop being held; restock puts them back in
// what we sell (a return that came in today), otherwise the hold is only let go (old returns a count puts back).
// Once only: a second press changes nothing. Returns the pieces let go, or an error in Arabic.
export function receiveReturn(id: number, restock: boolean, by: string): { pieces: number } | string {
  const o = db.prepare("SELECT status, darb_status, stock_applied, return_received_at FROM orders WHERE id = ?").get(id) as
    | { status: OrderStatus; darb_status: string | null; stock_applied: number; return_received_at: number | null }
    | undefined;
  if (!o) return "الطلب مو موجود";
  if (o.return_received_at !== null) return "هالراجع متأكد استلامو من قبل";
  if (!(BACK_WITH_US as readonly string[]).includes(o.darb_status ?? "")) return "درب لسا ما قالت إنو هالشحنة رجعت";
  const pieces = (db.prepare("SELECT COALESCE(SUM(quantity), 0) AS n FROM order_stock WHERE order_id = ?").get(id) as { n: number }).n;
  db.exec("BEGIN");
  try {
    const claimed = db
      .prepare("UPDATE orders SET return_received_at = ?, return_received_by = ?, return_restocked = ?, return_pieces = ?, updated_at = ? WHERE id = ? AND return_received_at IS NULL")
      .run(Date.now(), by, restock && o.stock_applied === 1 ? 1 : 0, o.stock_applied === 1 ? pieces : 0, Date.now(), id).changes;
    if (!claimed) {
      db.exec("ROLLBACK");
      return "هالراجع متأكد استلامو من قبل";
    }
    if (o.stock_applied === 1) {
      if (restock) returnStock(id, "return", by);
      else {
        db.prepare("DELETE FROM order_stock WHERE order_id = ?").run(id);
        db.prepare("UPDATE orders SET stock_applied = 0 WHERE id = ?").run(id);
      }
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  return { pieces: o.stock_applied === 1 ? pieces : 0 };
}

// Undo a receive pressed by mistake: the pieces are held again (taken off what we sell if they had been put back).
export function undoReceiveReturn(id: number): true | string {
  const o = db.prepare("SELECT status, items, stock_applied, return_received_at, return_restocked, return_pieces FROM orders WHERE id = ?").get(id) as
    | { status: OrderStatus; items: string; stock_applied: number; return_received_at: number | null; return_restocked: number; return_pieces: number }
    | undefined;
  if (!o) return "الطلب مو موجود";
  if (o.return_received_at === null) return "هالراجع ما كان متأكد استلامو";
  db.exec("BEGIN");
  try {
    db.prepare("UPDATE orders SET return_received_at = NULL, return_received_by = '', return_restocked = 0, return_pieces = 0, updated_at = ? WHERE id = ?").run(Date.now(), id);
    // Only what the receive let go.
    if (o.stock_applied === 0 && o.return_pieces > 0) takeStock(id, JSON.parse(o.items) as OrderItem[], o.return_restocked !== 1, "return");
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  return true;
}

// Items of open orders that took no stock: a name that fits no product (or more than one), or a color/size that
// product doesn't have. Never guessed onto another product: the team fixes the order or the product's names.
export function unmatchedOrderItems(): { orderId: number; status: string; item: OrderItem }[] {
  const orders = db
    .prepare("SELECT id, status, items FROM orders WHERE status IN ('new', 'confirmed') AND stock_applied = 1 ORDER BY id")
    .all() as { id: number; status: string; items: string }[];
  const taken = new Set((db.prepare("SELECT order_id, idx FROM order_stock").all() as { order_id: number; idx: number }[]).map((r) => `${r.order_id}|${r.idx}`));
  return orders.flatMap((o) =>
    (JSON.parse(o.items) as OrderItem[]).flatMap((item, idx) => (taken.has(`${o.id}|${idx}`) ? [] : [{ orderId: o.id, status: o.status, item }])),
  );
}

// The customer's latest WhatsApp message id (to mark it read / show "typing…").
export function lastCustomerWamid(customer: string): string | undefined {
  const row = db
    .prepare("SELECT wamid FROM messages WHERE customer = ? AND role = 'customer' AND wamid IS NOT NULL ORDER BY id DESC LIMIT 1")
    .get(customer) as { wamid: string } | undefined;
  return row?.wamid;
}

// The message a customer reacted to, and whether it is our latest one in the chat.
export function reactedMessage(customer: string, wamid: string): { text: string; role: string; isOurLast: boolean } | undefined {
  const row = db.prepare("SELECT id, text, role FROM messages WHERE customer = ? AND wamid = ?").get(customer, wamid) as
    | { id: number; text: string; role: string }
    | undefined;
  if (!row) return undefined;
  const last = db
    .prepare("SELECT MAX(id) AS id FROM messages WHERE customer = ? AND role = 'business' AND history = 0")
    .get(customer) as { id: number | null };
  return { text: row.text, role: row.role, isOurLast: row.role === "business" && last.id === row.id };
}

// What we know about a customer before today's chat, for the AI: new, wrote before, or has orders.
export function customerBackground(customer: string): string {
  const dayAgo = Date.now() - 24 * 60 * 60 * 1000;
  const earlier = db
    .prepare("SELECT COUNT(*) AS n, MIN(created_at) AS first FROM messages WHERE customer = ? AND created_at < ?")
    .get(customer, dayAgo) as { n: number; first: number | null };
  const orders = db
    .prepare("SELECT id, status, created_at FROM orders WHERE customer = ? ORDER BY id DESC LIMIT 3")
    .all(customer) as { id: number; status: string; created_at: number }[];
  const daysAgo = (ms: number) => Math.max(0, Math.round((Date.now() - ms) / (24 * 60 * 60 * 1000)));
  const lines = [
    earlier.n && earlier.first
      ? `Returning customer: wrote to us before (${earlier.n} earlier messages, first ${daysAgo(earlier.first)} days ago).`
      : "New customer: first time writing to us (today).",
    ...orders.map((o) => `Has order #${o.id} (status: ${o.status}, ${daysAgo(o.created_at)} days ago).`),
  ];
  return lines.join("\n");
}

// messages.id of the customer's latest live message (to tell whether they wrote since).
export function lastCustomerMessageId(customer: string): number | undefined {
  const row = db
    .prepare("SELECT MAX(id) AS id FROM messages WHERE customer = ? AND role = 'customer' AND history = 0")
    .get(customer) as { id: number | null };
  return row.id ?? undefined;
}

// --- Customers' WhatsApp profile (name, username), from the webhook's contacts -------

db.exec(`
  CREATE TABLE IF NOT EXISTS customers (
    customer    TEXT PRIMARY KEY,          -- WhatsApp number, or the user ID of a customer without one
    wa_name     TEXT NOT NULL DEFAULT '',  -- the name on their WhatsApp profile
    username    TEXT NOT NULL DEFAULT '',  -- WhatsApp username, when they have one
    first_seen  INTEGER NOT NULL,
    updated_at  INTEGER NOT NULL
  );
`);

// Keeps what we had when WhatsApp sends an empty value.
// Where a conversation happens, from its customer key: a WhatsApp number (or "LY.…" username id),
// "fb:<PSID>" for Messenger, "ig:<IGSID>" for Instagram, "cw:<conversation id>" for Chatwoot.
export type Channel = "whatsapp" | "messenger" | "instagram" | "chatwoot";
export function channelOf(customer: string): Channel {
  if (customer.startsWith("fb:")) return "messenger";
  if (customer.startsWith("ig:")) return "instagram";
  if (customer.startsWith("cw:")) return "chatwoot";
  return "whatsapp";
}

export function contactName(customer: string): string {
  return (db.prepare("SELECT wa_name FROM customers WHERE customer = ?").get(customer) as { wa_name: string } | undefined)?.wa_name ?? "";
}

export function saveContact(customer: string, waName = "", username = "") {
  const now = Date.now();
  db.prepare(
    `INSERT INTO customers (customer, wa_name, username, first_seen, updated_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (customer) DO UPDATE SET
       wa_name = CASE WHEN excluded.wa_name <> '' THEN excluded.wa_name ELSE wa_name END,
       username = CASE WHEN excluded.username <> '' THEN excluded.username ELSE username END,
       updated_at = excluded.updated_at`,
  ).run(customer, waName.trim(), username.trim(), now, now);
}
