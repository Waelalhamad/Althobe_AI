// Darb Assabil (درب السبيل), our courier: a confirmed order becomes a shipment from the dashboard, the way the team
// used to enter it by hand in their app (same service, product titles, free box, delivery paid from the sales).
import { config } from "./config.js";
import { db, PAYMENT_LABEL, sentAfterBankDetails, setOrderStatus, type OrderItem, type OrderStatus, type Payment } from "./store.js";
import { log } from "./scheduler.js";

const MALE_DELIVERY = "6783c612dcf305c9e775c987"; // "توصيل رجالي", the account's default service
const FREE_BOX = { _id: "68dfb479abb897cb692c39b0", title: "حجم مجاني 2", widthCM: 10, heightCM: 10, lengthCM: 90, amount: 0, currency: "lyd" };
const DEFAULT_PRODUCT = "الثوب العربي متكون من ثلاث قطع";

type DarbResponse<T> = { status: boolean; data?: T; messages?: { message?: string; location?: string }[] };

export async function darb<T>(method: "GET" | "POST" | "PATCH" | "DELETE", path: string, body?: unknown): Promise<T> {
  if (!config.darb.enabled) throw new Error("درب السبيل مش مربوط (DARB_API_KEY و DARB_ACCOUNT_ID)");
  const res = await fetch(`${config.darb.baseUrl}${path}`, {
    method,
    headers: {
      Authorization: `apikey ${config.darb.apiKey}`,
      "X-API-VERSION": "1.0.0",
      "X-ACCOUNT-ID": config.darb.accountId,
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20_000),
  });
  const json = (await res.json().catch(() => ({ status: false, messages: [{ message: `HTTP ${res.status}` }] }))) as DarbResponse<T>;
  if (!json.status || json.data === undefined) {
    const why = json.messages?.map((m) => [m.message, m.location].filter(Boolean).join(" @ ")).join("; ") || `HTTP ${res.status}`;
    throw new Error(`درب السبيل: ${why}`);
  }
  return json.data;
}

// --- Cities and areas ---------------------------------------------------------------------------------

export type Zone = { city: string; areas: string[] };
let zoneCache: { at: number; zones: Zone[] } | undefined;

// Where Darb Assabil delivers: each city with its areas (from their branches), refreshed twice a day.
export async function darbZones(): Promise<Zone[]> {
  if (zoneCache && Date.now() - zoneCache.at < 12 * 60 * 60 * 1000) return zoneCache.zones;
  const data = await darb<{ results: { city: string; area: string; areas?: { area: string }[] }[] }>(
    "GET",
    `/api/local/branches/public?offset=0&limit=500&project=${encodeURIComponent(JSON.stringify({ "areas.geoFeature": 0 }))}`,
  );
  const byCity = new Map<string, Set<string>>();
  for (const b of data.results) {
    const areas = byCity.get(b.city) ?? new Set<string>();
    for (const a of [b.area, ...(b.areas ?? []).map((x) => x.area)]) if (a?.trim() && !a.includes("استلام من المكتب")) areas.add(a.trim());
    byCity.set(b.city, areas);
  }
  const zones = [...byCity].map(([city, areas]) => ({ city, areas: [...areas].sort((a, b) => a.localeCompare(b, "ar")) }));
  zones.sort((a, b) => b.areas.length - a.areas.length);
  zoneCache = { at: Date.now(), zones };
  return zones;
}

const norm = (s: string) =>
  s
    .replace(/[أإآ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/ى/g, "ي")
    .replace(/^ال/, "")
    .replace(/\s+ال/g, " ")
    .replace(/[^\p{L}\p{N}]+/gu, "")
    .trim();

// The order's city / address as a Darb city + area: an area named like the order's city wins (جنزور → طرابلس / جنزور),
// then the city itself (area = the city's own area when it has one), then any area named in the address.
// " word word " with each word normalized like norm(), to find a name as whole words.
const words_ = (s: string) => {
  const w = s.split(/[^\p{L}\p{N}]+/u).map(norm).filter(Boolean);
  return w.length ? ` ${w.join(" ")} ` : "";
};

export function guessZone(zones: Zone[], city: string, address: string): { city: string; area: string } | undefined {
  const c = norm(city);
  const words = words_(address);
  // The longest area of `among` named in the address, as whole words: "اللوكيشن" doesn't name الكيش.
  const inAddress = (among: Zone[]) => {
    let best: { city: string; area: string; len: number } | undefined;
    for (const z of among)
      for (const a of z.areas) {
        const n = words_(a);
        if (n.length >= 5 && norm(a) !== norm(z.city) && words.includes(n) && (!best || n.length > best.len)) best = { city: z.city, area: a, len: n.length };
      }
    return best && { city: best.city, area: best.area };
  };
  if (c) {
    for (const z of zones) for (const a of z.areas) if (norm(a) === c && norm(z.city) !== c) return { city: z.city, area: a };
    const zone = zones.find((z) => norm(z.city) === c);
    // A city with several areas (بنغازي, سبها...) needs the real one: the city's own name as area is too vague,
    // so it stays empty and the team picks it. Only a city with a single area gets it.
    if (zone) return (words && inAddress([zone])) || { city: zone.city, area: zone.areas.length === 1 ? zone.areas[0]! : "" };
  }
  return words ? inAddress(zones) : undefined;
}

// --- Shipments ----------------------------------------------------------------------------------------

export type OrderRow = {
  id: number;
  customer: string;
  name: string;
  phone: string;
  city: string;
  address: string;
  items: string;
  total: string;
  notes: string;
  status: OrderStatus;
  payment: Payment | "";
  darb_id: string | null;
  darb_ref: string | null;
  created_at: number;
};

export const loadOrder = (id: number) => db.prepare("SELECT * FROM orders WHERE id = ?").get(id) as OrderRow | undefined;

// "0912345678" / "218912345678" / "+218 91 234 5678" → "+218912345678"
export function intlPhone(phone: string): string | undefined {
  const d = phone
    .replace(/[٠-٩]/g, (x) => String(x.charCodeAt(0) - 0x0660))
    .replace(/\D/g, "")
    .replace(/^00/, "");
  if (/^0?9\d{8}$/.test(d)) return `+218${d.replace(/^0/, "")}`;
  if (/^[1-9]\d{6,14}$/.test(d)) return `+${d}`;
  return undefined;
}

// "385 دينار" → 385
export function amount(total: string): number | undefined {
  const m = total.replace(/[٠-٩]/g, (x) => String(x.charCodeAt(0) - 0x0660)).replace(/[,٬]/g, "").match(/\d+(\.\d+)?/);
  return m ? Number(m[0]) : undefined;
}

// payment: how the customer pays; it goes first in the courier's note.
// Cash: the courier collects the total. Bank transfer: the courier collects nothing (amount 0, delivery on
// our account) and the note tells him it's paid by transfer and its price.
export type ShipmentInput = { city: string; area: string; notes: string; total: number; payment?: Payment | "" };

export function charge(input: ShipmentInput) {
  return input.payment === "transfer" ? { paymentBy: "sender", collect: 0 } : { paymentBy: "sales", collect: input.total };
}

// What the dashboard shows before sending: the guessed place, the product lines and the amount to collect.
export async function shipmentPreview(orderId: number) {
  const order = loadOrder(orderId);
  if (!order) throw new Error("Unknown order");
  const zones = await darbZones();
  const items = JSON.parse(order.items) as OrderItem[];
  return {
    zones,
    guess: guessZone(zones, order.city, order.address),
    // Only the address goes to the courier; the order's notes are the team's own (sizes talk, weight, ...).
    notes: order.address.trim(),
    internalNotes: order.notes.trim(),
    payment: (order.payment || (/حوال|تحويل|مصرف/.test(`${order.notes} ${order.total}`) ? "transfer" : "cash")) as Payment,
    total: amount(order.total) ?? 0,
    phone: intlPhone(order.phone) ?? intlPhone(order.customer) ?? "",
    lines: items.map((i) => ({ title: productTitle(i), quantity: i.quantity })),
    // A transfer goes out with nothing to collect: the form warns when no receipt came (#417, Dec 2026).
    receipt: order.notes.includes("🧾") || sentAfterBankDetails(order.customer, order.created_at - 3 * 86_400_000),
    darbRef: order.darb_ref,
    // Where the shipment went last time (our copy of it): a resend starts from it, and the team checks it.
    previous: order.darb_id
      ? ((db.prepare("SELECT city, area FROM darb_shipments WHERE id = ?").get(order.darb_id) as { city: string; area: string } | undefined) ?? null)
      : null,
  };
}

function productTitle(i: OrderItem): string {
  return [i.product?.trim() || DEFAULT_PRODUCT, i.size && `المقاس ${i.size}`, i.color && `اللون ${i.color}`].filter(Boolean).join(" ").slice(0, 100);
}

// One product line per item; the amount to collect is split over the pieces (Darb's amount is per piece).
export function products(items: OrderItem[], total: number) {
  const pieces = items.reduce((n, i) => n + i.quantity, 0) || 1;
  const perPiece = Math.round((total / pieces) * 100) / 100;
  return items.map((i) => ({
    title: productTitle(i),
    quantity: i.quantity,
    widthCM: 10,
    heightCM: 10,
    lengthCM: 10,
    allowInspection: true, // the customer tries it on while the courier is there
    allowTesting: true,
    isFragile: false,
    amount: perPiece,
    currency: "lyd",
    isChargeable: true,
    box: FREE_BOX,
  }));
}

// The payment line first, then the address and anything the team adds for the courier.
export function courierNote(input: ShipmentInput): string {
  const payment =
    input.payment === "transfer" ? `الدفع: ${PAYMENT_LABEL.transfer} - السعر ${input.total} دينار (المندوب ما بيقبض شي)` : input.payment && `الدفع: ${PAYMENT_LABEL[input.payment]}`;
  return [payment, input.notes].filter(Boolean).join("\n").slice(0, 1000);
}

function checkPlace(input: ShipmentInput) {
  if (!input.city) throw new Error("اختار المدينة");
  if (!input.area) throw new Error("اختار المنطقة");
  if (!input.payment) throw new Error("اختار طريقة الدفع");
  if (!(input.total > 0)) throw new Error("المبلغ لازم يكون أكبر من صفر");
}

export function destination(input: ShipmentInput) {
  return { countryCode: "lby", city: input.city, area: input.area, address: "" };
}

// Darb's own price for this delivery (taken from the sales when it's paid by "sales", charged to us for a transfer).
export async function shipmentQuote(orderId: number, input: ShipmentInput): Promise<{ shipping: number; charges: number }> {
  const order = loadOrder(orderId);
  if (!order) throw new Error("Unknown order");
  const data = await darb<{ invoices: { items: { type: string; amount: number }[] }[] }>("POST", "/api/local/shipments/calculate/shipping", {
    service: MALE_DELIVERY,
    products: products(JSON.parse(order.items) as OrderItem[], charge(input).collect),
    paymentBy: charge(input).paymentBy,
    to: destination(input),
  });
  const items = data.invoices.flatMap((inv) => inv.items);
  const sum = (type: string) => items.filter((i) => i.type === type).reduce((n, i) => n + i.amount, 0);
  return { shipping: sum("shipping"), charges: sum("charge") };
}

// The customer as a Darb contact (with their name on our account). Darb contacts are shared between shops:
// when the number already exists there, its id comes from the trust score lookup.
export async function contactId(phone: string, name: string): Promise<string> {
  try {
    return (await darb<{ _id: string }>("POST", "/api/contacts", { name: name.trim().slice(0, 100) || "زبون", phone }))._id;
  } catch (error) {
    const found = await darb<{ contact?: { _id: string } }>("GET", `/api/contacts/trust/score?phone=${encodeURIComponent(phone)}`).catch(() => undefined);
    if (found?.contact?._id) return found.contact._id;
    throw error;
  }
}

// Creates the shipment, saves its reference on the order and marks a new order confirmed.
export async function sendToDarb(orderId: number, input: ShipmentInput): Promise<{ id: string; reference: string; status: string }> {
  const order = loadOrder(orderId);
  if (!order) throw new Error("Unknown order");
  if (order.darb_ref) throw new Error(`الطلب مبعوت من قبل لدرب السبيل (#${order.darb_ref})`);
  if (order.status === "cancelled") throw new Error("الطلب ملغي");
  checkPlace(input);
  const phone = intlPhone(order.phone) ?? intlPhone(order.customer);
  if (!phone) throw new Error("رقم الزبون مش صحيح");

  const contact = await contactId(phone, order.name);
  const shipment = await darb<{ _id: string; reference: string; status: string }>("POST", "/api/local/shipments", {
    service: MALE_DELIVERY,
    notes: courierNote(input),
    contacts: [contact],
    products: products(JSON.parse(order.items) as OrderItem[], charge(input).collect),
    allowSplitting: false,
    paymentBy: charge(input).paymentBy,
    to: destination(input),
    tags: [order.name.trim(), `#${order.id}`].filter(Boolean),
  });
  // The payment picked in the form is the order's from now on: #417 went as a transfer and stayed «كاش» here.
  db.prepare("UPDATE orders SET payment = ?, darb_id = ?, darb_ref = ?, darb_status = ?, darb_at = ?, updated_at = ? WHERE id = ?").run(
    input.payment!,
    shipment._id,
    shipment.reference,
    shipment.status ?? "pending",
    Date.now(),
    Date.now(),
    orderId,
  );
  if (order.status === "new") setOrderStatus(orderId, "confirmed");
  log("darb", `order #${orderId} sent to Darb Assabil: shipment ${shipment.reference} (${input.city} / ${input.area}, ${input.payment})`);
  return { id: shipment._id, reference: shipment.reference, status: shipment.status };
}

// Fixes a shipment already sent: its city/area, the payment (amount to collect) and the courier's note
// (Darb accepts it while the courier hasn't picked it up).
export async function updateDarbShipment(orderId: number, input: ShipmentInput) {
  const order = loadOrder(orderId);
  if (!order?.darb_id) throw new Error("الطلب مش مبعوت لدرب السبيل");
  checkPlace(input);
  await darb("PATCH", `/api/local/shipments/${order.darb_id}`, {
    to: destination(input),
    notes: courierNote(input),
    products: products(JSON.parse(order.items) as OrderItem[], charge(input).collect),
    paymentBy: charge(input).paymentBy,
  });
  db.prepare("UPDATE orders SET payment = ?, updated_at = ? WHERE id = ?").run(input.payment!, Date.now(), orderId);
  log("darb", `order #${orderId}: shipment ${order.darb_ref} updated (${input.city} / ${input.area}, ${input.payment})`);
  return { ok: true };
}

// What an edit of an order already sent did at Darb (the orders page says it):
// - none: not sent to Darb, or nothing Darb has was changed; internal: only the order's notes changed (the team's own);
// - updated: Darb has the change now; place: the city (or its area) changed, the team picks it in the shipment form;
// - taken: the courier has the parcel, or it's further on; failed: Darb refused or didn't answer.
export type DarbEdit = { state: "none" | "internal" | "updated" | "place" | "taken" | "failed"; changed: string[]; message: string };

type LiveShipment = {
  status: string;
  notes?: string;
  paymentBy?: string;
  tags?: string[];
  products?: { title: string; quantity: number; amount: number }[];
};
const liveShipment = async (darbId: string) =>
  (await darb<{ results?: LiveShipment[] }>("GET", `/api/local/shipments/${encodeURIComponent(darbId)}`)).results?.[0];

// «تعديل» on the orders page changed only our copy: the courier's label kept the old color, size or price (Dec 2026).
// Only what the team changed goes: the note and the place as they were fixed at Darb stay. Before pickup only: after
// it the parcel is already closed.
export async function syncEditToDarb(before: OrderRow): Promise<DarbEdit> {
  const after = loadOrder(before.id);
  if (!after?.darb_id || !config.darb.enabled) return { state: "none", changed: [], message: "" };
  const same = (a: unknown, b: unknown) => String(a ?? "").trim() === String(b ?? "").trim();
  const lines = (o: OrderRow) => (JSON.parse(o.items) as OrderItem[]).map((i) => `${productTitle(i)}|${i.quantity}`).join(";");
  const items = lines(before) !== lines(after);
  const total = amount(before.total) !== amount(after.total);
  const payment = !same(before.payment, after.payment);
  const phone = intlPhone(before.phone) !== intlPhone(after.phone);
  const name = !same(before.name, after.name);
  const address = !same(before.address, after.address);
  const city = !same(before.city, after.city);
  const changed = [items && "القطع", total && "المبلغ", payment && "طريقة الدفع", name && "الاسم", phone && "الرقم", address && "العنوان", city && "المدينة"].filter((x): x is string => Boolean(x));
  if (!changed.length)
    return same(before.notes, after.notes)
      ? { state: "none", changed, message: "" }
      : { state: "internal", changed, message: "الملاحظات انحفظت عنا بس: هي إلكن، وما بتروح لدرب. إذا بدكن المندوب يشوفها اكتبوها بـ«عدّل شحنة درب السبيل»." };
  const what = changed.join("، ");
  try {
    const live = await liveShipment(after.darb_id);
    if (!live) return { state: "failed", changed, message: `انحفظ عنا (${what})، بس الشحنة مش موجودة عند درب.` };
    // "booked": the collector has the bag, so its pieces can't change any more; the rest still can.
    if ((live.status !== "pending" && live.status !== "booked") || (live.status === "booked" && items))
      return { state: "taken", changed, message: `انحفظ عنا (${what})، بس المندوب أخد الشحنة وما عاد فينا نعدّلها من هون. اتصلوا بدرب.` };

    const body: Record<string, unknown> = {};
    const pay = after.payment || (live.paymentBy === "sender" ? "transfer" : "cash");
    const wasCollected = (live.products ?? []).reduce((n, p) => n + p.amount * p.quantity, 0);
    const price = amount(after.total);
    if ((total || payment) && !(price && price > 0)) return { state: "failed", changed, message: "انحفظ عنا، بس المبلغ مش واضح فما تعدّل عند درب. اكتبوه رقم (مثلاً 485 دينار) واحفظوا." };
    if (items || total || payment) {
      const due = total || payment ? charge({ city: "", area: "", notes: "", total: price!, payment: pay }) : { paymentBy: live.paymentBy ?? "sales", collect: wasCollected };
      body.products = products(JSON.parse(after.items) as OrderItem[], due.collect);
      body.paymentBy = due.paymentBy;
    }
    let note = live.notes ?? "";
    if (payment || (total && pay === "transfer")) {
      const line = courierNote({ city: "", area: "", notes: "", total: price!, payment: pay });
      note = /^الدفع:.*$/m.test(note) ? note.replace(/^الدفع:.*$/m, line) : [line, note].filter(Boolean).join("\n");
    }
    if (address) {
      const old = before.address.trim();
      note = old && note.includes(old) ? note.replace(old, after.address.trim()) : [note.trim(), `العنوان: ${after.address.trim()}`].filter(Boolean).join("\n");
    }
    if (note !== (live.notes ?? "")) body.notes = note.slice(0, 1000);
    if (phone || name) {
      const number = intlPhone(after.phone) ?? intlPhone(after.customer);
      if (!number) return { state: "failed", changed, message: "انحفظ عنا، بس رقم الزبون مش صحيح فما تعدّل عند درب." };
      if (phone) body.contacts = [await contactId(number, after.name)];
      if (name) body.tags = [after.name.trim(), ...(live.tags ?? []).filter((t) => t.trim() !== before.name.trim() && t.trim() !== after.name.trim())].filter(Boolean);
    }
    if (Object.keys(body).length) {
      await darb("PATCH", `/api/local/shipments/${encodeURIComponent(after.darb_id)}`, body);
      // Read back what the courier's label says now, not just that the request went through.
      const now = await liveShipment(after.darb_id);
      const titles = (ps: { title: string; quantity: number }[] = []) => ps.map((p) => `${p.title.trim()}|${p.quantity}`).sort().join(";");
      if (body.products && titles(now?.products) !== titles(body.products as { title: string; quantity: number }[]))
        return { state: "failed", changed, message: `انحفظ عنا (${what})، بس درب ما غيّر القطع. شيكوا الشحنة ${after.darb_ref} بتطبيق درب.` };
    }
    log("darb", `order #${after.id}: edit sent to shipment ${after.darb_ref} (${Object.keys(body).join(", ") || "nothing to send"})`);
    // The area decides the branch: never guessed on its own.
    if (city) return { state: "place", changed, message: "غيّرتو المدينة: اختاروا المدينة والمنطقة عند درب بالشاشة اللي رح تفتح، واحفظوا." };
    return { state: "updated", changed, message: `انحفظ، وتعدّل عند درب كمان: ${what} ✅` };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    log("darb", `order #${after.id}: edit NOT sent to shipment ${after.darb_ref}: ${message}`);
    return { state: "failed", changed, message: `انحفظ عنا (${what})، بس ما تعدّل عند درب: ${message}. جرّبوا «عدّل شحنة درب السبيل».` };
  }
}

// A new map location for a shipment: only while the courier hasn't picked it up, and only the courier's note (the
// link replaced, or added). Once it's on its way Darb's courier goes by what he has: the team calls Darb instead.
const MAP_IN_NOTE = /https?:\/\/(?:www\.)?(?:maps\.google\.[a-z.]+|google\.[a-z.]+\/maps|maps\.app\.goo\.gl|goo\.gl\/maps)\S*/i;
export async function setShipmentLocation(darbId: string, link: string): Promise<{ changed: boolean; status: string }> {
  const data = await darb<{ results?: { status: string; notes?: string }[] }>("GET", `/api/local/shipments/${encodeURIComponent(darbId)}`);
  const s = data.results?.[0];
  if (!s) throw new Error("الشحنة مش موجودة عند درب");
  if (s.status !== "pending" && s.status !== "booked") return { changed: false, status: s.status };
  const notes = s.notes ?? "";
  if (notes.includes(link)) return { changed: false, status: s.status };
  const next = (MAP_IN_NOTE.test(notes) ? notes.replace(MAP_IN_NOTE, link) : [notes.trim(), `📍 ${link}`].filter(Boolean).join("\n")).slice(0, 1000);
  await darb("PATCH", `/api/local/shipments/${encodeURIComponent(darbId)}`, { notes: next });
  log("darb", `shipment ${darbId}: courier note got the customer's new location`);
  return { changed: true, status: s.status };
}
