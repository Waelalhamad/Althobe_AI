// The warehouse's daily work: packing, an exchange's old pieces coming back, and new goods / a return with no order
// (added only once the team approves).
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "althobe-warehouse-"));
process.env.DATA_DIR = tmp;
process.env.DATABASE_PATH = path.join(tmp, "agent.db");
process.env.KNOWLEDGE_DIR = path.resolve("knowledge");
process.env.TELEGRAM_BOT_TOKEN = "";

const { db, saveOrder, setProductStock, listStock, listMoves, setOrderStatus } = await import("../src/store.ts");
const w = await import("../src/warehouse.ts");
await import("../src/darbTrack.ts"); // the shipments table the morning report reads
const { morningReport } = await import("../src/morningReport.ts");

const SET = "طقم عربي ثلاث قطع";
setProductStock(SET, [
  { color: "أسود", size: "58", quantity: 5 },
  { color: "أسود", size: "60", quantity: 5 },
]);
const qty = (size: string) => listStock().find((r) => r.product === SET && r.color === "أسود" && r.size === size)!.quantity;
const order = (size: string) =>
  saveOrder({ customer: "218910000002", channel: "whatsapp", name: "x", phone: "0910000000", city: "طرابلس", address: "x", items: [{ product: SET, color: "أسود", size, quantity: 1 }], total: "385", notes: "", status: "confirmed" });

test("packing: confirmed orders on the shelf, ticked once packed, a problem goes to the team", () => {
  const id = order("58");
  const listed = w.packingList().find((o) => o.id === id)!;
  assert.equal(listed.items[0]!.cell?.size, "58");
  assert.equal(w.markPacked(id, "موظف ليبيا"), true);
  assert.ok(w.packingList().find((o) => o.id === id)!.packedAt);
  assert.equal(w.reportPackIssue(id, "ما في أسود 58"), true);
  const again = w.packingList().find((o) => o.id === id)!;
  assert.equal(again.packedAt, null);
  assert.equal(again.issue, "ما في أسود 58");
  assert.match(morningReport(), /مشكلة بالتجهيز/);
  // Taken by Darb's courier: off the list.
  db.prepare("UPDATE orders SET darb_id = 'x1', darb_status = 'booked' WHERE id = ?").run(id);
  assert.equal(w.packingList().some((o) => o.id === id), false);
  // Cancelled: can't be packed.
  const other = order("60");
  setOrderStatus(other, "cancelled");
  assert.match(String(w.markPacked(other, "x")), /مو مؤكد/);
});

test("an exchange: the new order takes its pieces, the old ones are sold again once he has them", () => {
  const first = order("58"); // delivered in 58, the customer wants 60
  setOrderStatus(first, "delivered");
  const before58 = qty("58");
  const before60 = qty("60");
  const ex = order("60");
  w.setExchange(ex, first, [{ product: SET, color: "أسود", size: "58", quantity: 1 }]);
  assert.equal(qty("60"), before60 - 1);
  assert.equal(w.exchangesAwaiting().find((o) => o.id === ex)!.exchangeOf, first);
  assert.deepEqual(w.receiveExchange(ex, "موظف ليبيا"), { pieces: 1 });
  assert.equal(qty("58"), before58 + 1);
  assert.match(String(w.receiveExchange(ex, "x")), /من قبل/);
  assert.equal(qty("58"), before58 + 1);
  assert.equal(w.exchangesAwaiting().some((o) => o.id === ex), false);
  assert.ok(listMoves(SET).some((m) => m.kind === "return" && m.orderId === ex && m.reason.includes(`#${first}`)));
});

test("new goods and a return with no order wait for the team, then are added once", () => {
  assert.match(String(w.submitReceipt({ kind: "incoming", items: [] }, "x")), /اختار/);
  assert.match(String(w.submitReceipt({ kind: "incoming", items: [{ product: SET, color: "أحمر", size: "58", quantity: 2 }] }, "x")), /مو بالمخزون/);
  assert.match(String(w.submitReceipt({ kind: "return", items: [{ product: SET, color: "أسود", size: "58", quantity: 1 }] }, "x")), /من وين/);
  const r = w.submitReceipt({ kind: "incoming", items: [{ product: SET, color: "أسود", size: "60", quantity: 10 }], note: "فاتورة 12" }, "موظف ليبيا");
  assert.ok(typeof r === "object");
  const before = qty("60");
  assert.match(morningReport(), /ناطر موافقتكن \(1\)/);
  assert.deepEqual(w.approveReceipt(r.id, "الإدارة"), { pieces: 10 });
  assert.equal(qty("60"), before + 10);
  assert.match(String(w.approveReceipt(r.id, "الإدارة")), /من قبل/);
  assert.equal(qty("60"), before + 10);
  assert.ok(listMoves(SET).some((m) => m.kind === "incoming" && m.delta === 10 && m.reason.includes("فاتورة 12")));
  const no = w.submitReceipt({ kind: "return", items: [{ product: SET, color: "أسود", size: "58", quantity: 1 }], note: "حامد بشير" }, "موظف ليبيا");
  assert.ok(typeof no === "object");
  assert.equal(w.rejectReceipt(no.id, "هاد طلب #12"), true);
  assert.equal(w.getReceipt(no.id)!.status, "rejected");
  assert.match(String(w.approveReceipt(no.id, "x")), /من قبل/);
});
