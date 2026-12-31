// «مش كاش، تحويل» after a confirmed order, from the customer's message to what they get back (#417, Dec 2026).
// WhatsApp, OpenAI and Darb are fakes here.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "althobe-transfer-"));
Object.assign(process.env, {
  DATA_DIR: tmp, DATABASE_PATH: path.join(tmp, "agent.db"), KNOWLEDGE_DIR: path.resolve("knowledge"), TELEGRAM_BOT_TOKEN: "",
  OPENAI_API_KEY: "test", DUALHOOK_API_KEY: "test", WA_PHONE_NUMBER_ID: "111", WHATSAPP_PROVIDER: "dualhook", WA_EXTRA_LINES: "",
  AI_REPLIES: "on", REPLY_DEBOUNCE_MS: "10", DARB_API_KEY: "test", DARB_ACCOUNT_ID: "test", DARB_BASE_URL: "http://darb.test",
});

const sent: string[] = [];
let toolsOffered: string[] = [];
let shipped: { paymentBy?: string; products?: { amount: number }[] } = {};
globalThis.fetch = (async (url: unknown, init?: { body?: string }) => {
  const at = String(url instanceof Request ? url.url : url);
  const json = (data: unknown) => new Response(JSON.stringify(data), { headers: { "content-type": "application/json" } });
  const body = JSON.parse(init?.body ?? "{}");
  if (at.includes("/responses")) {
    toolsOffered = body.tools.map((t: { name: string }) => t.name);
    return json({ id: "r", object: "response", output: [{ type: "function_call", id: "f", call_id: "c", name: "pay_order_by_transfer", arguments: "{}" }], usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } });
  }
  if (at.startsWith("http://darb.test")) {
    if (at.endsWith("/api/contacts")) return json({ status: true, data: { _id: "contact" } });
    shipped = body;
    return json({ status: true, data: { _id: "ship", reference: "SH9", status: "pending" } });
  }
  if (body.text?.body) sent.push(body.text.body);
  return json({ messages: [{ id: `wamid.${sent.length}` }] });
}) as typeof fetch;

const { db, saveOrder, isAiPaused } = await import("../src/store.ts");
const { handleWhatsAppWebhook } = await import("../src/channels/whatsapp.ts");
const { loadOrder, sendToDarb } = await import("../src/darb.ts");
await import("../src/warehouse.ts"); // adds the exchange columns, as the server does at start

test("the order changes, they get it back with the account number, and the chat stays with the AI", async () => {
  const customer = "218912035555";
  const order = { customer, channel: "whatsapp" as const, name: "محمود", phone: "0911110813", city: "طرابلس", address: "غوط الشعال", items: [{ product: "طقم عربي رسمي", color: "أسود", size: "60", quantity: 1 }], total: "485 دينار", notes: "", payment: "cash" as const, status: "confirmed" as const };
  const id = saveOrder(order);
  handleWhatsAppWebhook({
    entry: [{ changes: [{ field: "messages", value: { metadata: { phone_number_id: "111" }, contacts: [{ wa_id: customer }], messages: [{ id: "in.1", from: customer, timestamp: String(Math.floor(Date.now() / 1000)), type: "text", text: { body: "مش كاش ياغالي، تحويل" } }] } }] }],
  } as never);
  for (let i = 0; i < 100 && !sent.length; i++) await new Promise((r) => setTimeout(r, 50));
  await new Promise((r) => setTimeout(r, 100));

  assert.ok(toolsOffered.includes("pay_order_by_transfer"));
  assert.equal(sent.length, 1);
  assert.match(sent[0]!, /^تم تعديل طلبك استاذ 😊\nالاسم: محمود\n[\s\S]*الدفع: تحويل مصرفي\nمصرف الصحارى\nرقم الحساب: LY\d{23}\n/);
  assert.equal(loadOrder(id)!.payment, "transfer");
  assert.equal(isAiPaused(customer), false);

  // The payment picked in the Darb form is what the order says afterwards.
  const other = saveOrder({ ...order, customer: "218910000001" });
  await sendToDarb(other, { city: "طرابلس", area: "غوط الشعال", notes: "", total: 485, payment: "transfer" });
  assert.equal(shipped.paymentBy, "sender");
  assert.equal(shipped.products![0]!.amount, 0);
  assert.equal(loadOrder(other)!.payment, "transfer");
  assert.equal((db.prepare("SELECT darb_ref FROM orders WHERE id = ?").get(other) as { darb_ref: string }).darb_ref, "SH9");
});

test("WhatsApp's own system notice isn't a customer message", async () => {
  const customer = "218910000077";
  handleWhatsAppWebhook({
    entry: [{ changes: [{ field: "messages", value: { metadata: { phone_number_id: "111" }, contacts: [{ wa_id: customer }], messages: [{ id: "in.sys", from: customer, timestamp: String(Math.floor(Date.now() / 1000)), type: "system", system: { body: "changed number" } }] } }] }],
  } as never);
  await new Promise((r) => setTimeout(r, 200));
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM messages WHERE customer = ?").get(customer) as { n: number }).n, 0);
});
