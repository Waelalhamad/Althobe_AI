// An order edited after it went to Darb: the shipment follows, or the team is told why it couldn't. Darb is a fake here.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "althobe-darb-"));
process.env.DATA_DIR = tmp;
process.env.DATABASE_PATH = path.join(tmp, "agent.db");
process.env.KNOWLEDGE_DIR = path.resolve("knowledge");
process.env.TELEGRAM_BOT_TOKEN = "";
process.env.DARB_API_KEY = "test";
process.env.DARB_ACCOUNT_ID = "test";
process.env.DARB_BASE_URL = "http://darb.test";

const { db, saveOrder, updateOrder } = await import("../src/store.ts");
const { loadOrder, syncEditToDarb } = await import("../src/darb.ts");
const { markPacked, unmarkIfPacked } = await import("../src/warehouse.ts");

type Ship = { status: string; notes: string; paymentBy: string; tags: string[]; products: { title: string; quantity: number; amount: number }[]; contacts?: string[] };
let ship: Ship;
let patches: Record<string, unknown>[] = [];
let refuse = "";
let ignore = false;
globalThis.fetch = (async (url: string, init?: { method?: string; body?: string }) => {
  const answer = (data: unknown) => new Response(JSON.stringify({ status: true, data }));
  if (String(url).endsWith("/api/contacts")) return answer({ _id: "contact-new" });
  if (init?.method === "PATCH") {
    if (refuse) return new Response(JSON.stringify({ status: false, messages: [{ message: refuse }] }));
    const body = JSON.parse(init.body!) as Record<string, unknown>;
    patches.push(body);
    if (!ignore) Object.assign(ship, body);
    return answer({});
  }
  return answer({ results: [structuredClone(ship)] });
}) as typeof fetch;

const SET = "طقم عربي رسمي";
const fields = { name: "يوسف", phone: "0917057471", city: "درنة", address: "حي الزنتان", items: [{ product: SET, color: "بيج", size: "54", quantity: 1 }], total: "485 دينار", notes: "", payment: "cash" as const };
function sent(status = "pending") {
  const id = saveOrder({ customer: "218917057471", channel: "whatsapp", ...fields, status: "confirmed" });
  db.prepare("UPDATE orders SET darb_id = ?, darb_ref = ?, darb_status = ? WHERE id = ?").run(`d${id}`, `SH${id}`, status, id);
  ship = { status, notes: "الدفع: كاش عند الاستلام\nحي الزنتان\nيتصل قبل بساعة", paymentBy: "sales", tags: ["يوسف", `#${id}`], products: [{ title: `${SET} المقاس 54 اللون بيج`, quantity: 1, amount: 485 }] };
  patches = [];
  return id;
}
async function edit(id: number, patch: Partial<typeof fields> | Record<string, unknown>) {
  const before = loadOrder(id)!;
  updateOrder(id, { ...fields, ...patch } as typeof fields);
  return syncEditToDarb(before);
}

test("a changed color goes to Darb; the note and what the team fixed there stay", async () => {
  const done = await edit(sent(), { items: [{ product: SET, color: "كحلي", size: "56", quantity: 1 }] });
  assert.equal(done.state, "updated");
  assert.equal(ship.products[0]!.title, `${SET} المقاس 56 اللون كحلي`);
  assert.equal(ship.products[0]!.amount, 485);
  assert.deepEqual(Object.keys(patches[0]!).sort(), ["paymentBy", "products"]);
});

test("price, payment, address, name and phone each change their own part", async () => {
  await edit(sent(), { items: [...fields.items, { product: SET, color: "أسود", size: "54", quantity: 1 }], total: "970 دينار" });
  assert.deepEqual(ship.products.map((p) => p.amount), [485, 485]);
  await edit(sent(), { payment: "transfer" });
  assert.equal(ship.paymentBy, "sender");
  assert.equal(ship.products[0]!.amount, 0);
  assert.match(ship.notes, /^الدفع: تحويل مصرفي - السعر 485/);
  assert.match(ship.notes, /يتصل قبل بساعة/);
  await edit(sent(), { address: "وسط البلاد" });
  assert.equal(ship.notes, "الدفع: كاش عند الاستلام\nوسط البلاد\nيتصل قبل بساعة");
  const id = sent();
  await edit(id, { name: "محمد", phone: "0911111111" });
  assert.deepEqual(ship.contacts, ["contact-new"]);
  assert.deepEqual(ship.tags, ["محمد", `#${id}`]);
});

test("told apart: nothing for Darb, our own notes, a new city, already taken, refused, not really changed", async () => {
  assert.equal((await edit(sent(), {})).state, "none");
  assert.equal((await edit(sent(), { notes: "الوزن 70" })).state, "internal");
  assert.equal(patches.length, 0);
  assert.equal((await edit(sent(), { city: "طبرق" })).state, "place");
  assert.equal((await edit(sent("processing"), { address: "x" })).state, "taken");
  // The collector has the bag: other pieces can't get into it, the price still can.
  assert.equal((await edit(sent("booked"), { items: [{ product: SET, color: "أسود", size: "54", quantity: 1 }] })).state, "taken");
  assert.equal(patches.length, 0);
  assert.equal((await edit(sent("booked"), { total: "450" })).state, "updated");
  assert.equal(ship.products[0]!.amount, 450);
  refuse = "not allowed";
  const failed = await edit(sent(), { total: "450" });
  assert.equal(failed.state, "failed");
  assert.match(failed.message, /not allowed/);
  refuse = "";
  ignore = true;
  assert.equal((await edit(sent(), { items: [{ product: SET, color: "أسود", size: "54", quantity: 1 }] })).state, "failed");
  ignore = false;
  const plain = saveOrder({ customer: "218917057471", channel: "whatsapp", ...fields, status: "confirmed" });
  assert.equal((await edit(plain, { total: "450" })).state, "none");
});

test("pieces changed after packing: to pack again", () => {
  const id = sent();
  assert.equal(unmarkIfPacked(id), false);
  assert.equal(markPacked(id, "x"), true);
  assert.equal(unmarkIfPacked(id), true);
  assert.equal(db.prepare("SELECT packed_at AS p FROM orders WHERE id = ?").get(id)!.p, null);
});
