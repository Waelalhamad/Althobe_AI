// Customers close to buying who stopped: who counts, and what the team reads.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "althobe-hot-"));
process.env.DATA_DIR = tmp;
process.env.DATABASE_PATH = path.join(tmp, "agent.db");
process.env.KNOWLEDGE_DIR = path.resolve("knowledge");
process.env.TELEGRAM_BOT_TOKEN = "";
process.env.AI_REPLIES = "on";

const { db, saveMessage, saveOrder, setSetting } = await import("../src/store.ts");
const { buyingSignals, hotLeads, hotLeadsMessage } = await import("../src/hotLeads.ts");
setSetting("ai_replies", "on");

const AD = "[from the ad: «شركة الثوب العربي» الزي العربي\n✔️ 7 ألوان، اختار اللو https://fb.me/x] ";
const c = (text: string) => ({ role: "customer", source: "customer", text });
const b = (text: string) => ({ role: "business", source: "ai", text });
const MIN = 60_000;
const chat = (customer: string, agoMin: number, ...ms: { role: string; source: string; text: string }[]) =>
  ms.forEach((m, i) => saveMessage({ customer, role: m.role as "customer", source: m.source as "customer", text: m.text, createdAt: Date.now() - agoMin * MIN + i * 1000 }));

test("the customer's own words say how close they are", () => {
  // The three from the evening of 2026-12-25 the owner had us send by hand.
  const two = buyingSignals([c(AD + "نبي نطلب"), b("485 دينار"), c("نبى اثنين لون بيج وازرق"), b("شن المقاس اللي تبيه؟"), c("62"), b("وكم وزنك تقريباً؟"), c("120"), b("إذا تبي نوريك طقم فيه 64 نقدر"), c("ماشى")]);
  assert.ok(two.score >= 7, String(two.score));
  assert.ok(two.signals.includes("وزنو 120") && two.signals.includes("مقاس 62") && two.signals.includes("بدو أكتر من قطعة"));
  assert.ok(buyingSignals([c(AD), b("485 دينار"), c("كم خدمه توصيل لتراغن"), b("مجاني"), c("الدفع كاش او تحويل"), b("الاثنين"), c("تمام")]).score >= 3);
  // Only asked the price; said no; wants wholesale; the ad's own words don't count.
  assert.ok(buyingSignals([c(AD + "كم السعر"), b("485 دينار"), c("شكرا")]).score < 3);
  assert.equal(buyingSignals([c("وزني 90 مقاس 58"), b("485 دينار"), c("لا شكرا")]).score, 0);
  assert.equal(buyingSignals([c("نبي 28 طرف جملة كاش")]).score, 0);
  assert.ok(buyingSignals([c(AD)]).score < 3);
});

test("told once: stopped 40 minutes ago, no order, nobody from the team in the chat", () => {
  const warm = [c("نبي الكحلي"), b("485 دينار، كم وزنك؟"), c("85"), b("يجيك 58، ابعتلي اسمك ورقمك")];
  chat("218910000101", 60, ...warm);
  chat("218910000102", 10, ...warm); // still writing
  chat("218910000103", 60, ...warm, { role: "business", source: "staff", text: "أهلا استاذ" }); // the team is in
  chat("218910000104", 60, ...warm);
  saveOrder({ customer: "218910000104", channel: "whatsapp", name: "x", phone: "0910000104", city: "x", address: "x", items: [], total: "", notes: "" });
  chat("218910000105", 30 * 60, ...warm); // yesterday: WhatsApp's window is closing
  const leads = hotLeads();
  assert.deepEqual(leads.map((l) => l.customer), ["218910000101"]);
  const text = hotLeadsMessage(leads);
  assert.match(text, /وزنو 85/);
  assert.match(text, /لون كحلي/);
  db.prepare("INSERT INTO hot_leads (customer, at, score, signals) VALUES (?, ?, 5, '')").run("218910000101", Date.now());
  assert.equal(hotLeads().length, 0);
});
