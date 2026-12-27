// The dashboard's JSON API, under /dashboard/api. Everything except login needs the session cookie.
import crypto from "node:crypto";
import express from "express";
import { config } from "../config.js";
import fs from "node:fs";
import { decideReply, draftOrder, writeFollowUp, type ChatTurn } from "../agent.js";
import { addCatalogItem, deleteCatalogItem, listCatalog, publicPhotoUrl, renameCatalogProduct, updateCatalogItem } from "../catalog.js";
import { dataPath, transcribe } from "../media.js";
import { answerIfWaiting, answerWaiting, latinDigits, localPhone, sendTeamMessage } from "../channels/whatsapp.js";
import { notifyOrder } from "../orders.js";
import {
  approveReceipt,
  exchangesAwaiting,
  listReceipts,
  markPacked,
  packingList,
  receiveExchange,
  rejectReceipt,
  reportPackIssue,
  setExchange,
  submitReceipt,
  unmarkIfPacked,
  unmarkPacked,
} from "../warehouse.js";
import { loadOrder, sendToDarb, shipmentPreview, shipmentQuote, syncEditToDarb, updateDarbShipment, type ShipmentInput } from "../darb.js";
import { darbMatches, darbMoney, linkDarb, PhoneMismatch, ShipmentGone, syncDarb, trackOrder, unlinkDarb, unlinkedShipments } from "../darbTrack.js";
import { leadsWorkbook, ordersWorkbook, sendDailySheet, sheetName, type SheetRange } from "../ordersSheet.js";
import { approveLesson, ignoreLesson, lessonsView } from "../learning.js";
import {
  deleteKnowledgeFile,
  listKnowledgeFiles,
  readKnowledgeFile,
  validKnowledgeName,
  writeKnowledgeFile,
} from "../knowledge.js";
import { addToBlacklist, blacklistCandidates, blacklistMessage, listBlacklist, markNotified, removeFromBlacklist } from "../blacklist.js";
import { log } from "../scheduler.js";
import { messengerConversation, messengerConversations } from "../chatwoot.js";
import { addOfferPhoto, deleteAdPost, deleteOffer, deleteOfferPhoto, listAdPosts, listOffers, saveAdPost, saveOffer } from "../sizeOffers.js";
import { createCampaign, createTemplate, deleteTemplate, listCampaigns, listTemplates, numberHealth, SEGMENTS, segmentCustomers, setCampaignStatus, testSend, type Segment } from "../campaigns.js";
import { missingStock } from "../stock.js";
import {
  addCash,
  balances,
  CASH_KINDS,
  listCash,
  MOVE_KINDS,
  moveCash,
  listStaffStock,
  openingCash,
  openingStock,
  removeStaffStock,
  setOpeningCash,
  setOpeningStock,
  setStaffStock,
  staffStockLog,
  undoCash,
} from "../staff.js";
import { addCountNote, approveCount, countPhotoPath, countSheet, countStatus, countStatuses, listCounts, rejectCount, submitCount, uploadCountPhoto } from "../stockCount.js";
import { aiRepliesEnabled, channelRepliesEnabled, META_CHANNELS, setAiReplies, setChannelReplies, setTestNumbers, testNumbers } from "../settings.js";
import {
  channelOf,
  db,
  deleteProductStock,
  listClearance,
  listProductDetails,
  listStock,
  setClearance,
  setProductDetails,
  saveProductStock,
  listMoves,
  MANUAL_REASONS,
  pickedUp,
  stockName,
  heldStock,
  onShelfHeld,
  receiveReturn,
  returnedAt,
  returnsButtonFrom,
  undoReceiveReturn,
  listSales,
  setSale,
  renameStockProduct,
  unmatchedOrderItems,
  getSetting,
  ORDER_STATUSES,
  pauseAi,
  recordAiCall,
  resumeAi,
  saveOrder,
  setOrderStatus,
  setOrderAsked,
  updateOrder,
  openOrderOf,
  type OrderFields,
  setTeamPauseMinutes,
  teamPauseMinutes,
  type OrderStatus,
} from "../store.js";
import * as queries from "./queries.js";
import { esc, findGroups, notify, sendTest, telegramChatId, setMutedKinds, setTelegramChat, setTelegramToken, telegramStatus } from "../telegram.js";
import { followUpSettings, followUpStats, saveFollowUpSettings } from "../followup.js";
import { markTold, saveTrackingSettings, trackingSettings, trackingStats } from "../tracking.js";
import { almostOrders, dismissAlmostOrder } from "../almostOrders.js";
import { incomingReturns, redirectCandidates, redirectMatches, redirectShipment, resendToDarb, tellRedirectChance } from "../darbRedirect.js";
import { generateReport, resolveAlert, runChecks, runReviews, saveSupervisorSettings, supervisorView } from "../supervisor.js";

export const dashboardApi = express.Router();
// Photo uploads and test photos (base64 JSON) need a bigger body than everything else.
const smallJson = express.json({ limit: "1mb" });
const uploadJson = express.json({ limit: "12mb" });
dashboardApi.use((req, res, next) =>
  (req.method === "POST" && (req.path === "/catalog" || req.path === "/staff/count" || req.path === "/staff/count/photo" || req.path.startsWith("/playground") || req.path.endsWith("/send") || /^\/campaigns\/offers\/[^/]+\/photos$/.test(req.path)) ? uploadJson : smallJson)(req, res, next),
);

// --- Login: a signed cookie that expires; changing a password logs out whoever logged in with it. ---
// Two passwords: DASHBOARD_PASSWORD opens everything; STAFF_PASSWORD (the Libya employee) opens only /staff and /me.

const COOKIE = "dashboard_session";
const SESSION_DAYS = 14;
type Role = "admin" | "staff";
const passwordOf = (role: Role) => (role === "admin" ? config.dashboard.password : config.dashboard.staffPassword);

function signingKey(password: string) {
  return crypto.createHash("sha256").update(`dashboard-session:${password}`).digest();
}

// The team's cookie is "expires.signature" (as before there were two roles); the employee's is "staff.expires.signature".
function sign(expires: number, password: string, role: Role) {
  return crypto
    .createHmac("sha256", signingKey(password))
    .update(role === "admin" ? String(expires) : `staff:${expires}`)
    .digest("base64url");
}

function sessionRole(req: express.Request): Role | undefined {
  const cookie = req.headers.cookie
    ?.split(";")
    .map((c) => c.trim())
    .find((c) => c.startsWith(`${COOKIE}=`))
    ?.slice(COOKIE.length + 1);
  const parts = cookie?.split(".") ?? [];
  const role: Role = parts.length === 3 && parts[0] === "staff" ? "staff" : "admin";
  const [expires, signature] = role === "staff" ? parts.slice(1) : parts;
  const password = passwordOf(role);
  if (!password || !expires || !signature || Number(expires) < Date.now()) return;
  const expected = sign(Number(expires), password, role);
  return signature.length === expected.length && crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected)) ? role : undefined;
}

export const roleOf = (res: express.Response): Role => (res.locals.role as Role | undefined) ?? "admin";

function setSessionCookie(res: express.Response, value: string, maxAgeMs: number) {
  res.cookie(COOKIE, value, {
    httpOnly: true,
    sameSite: "strict",
    secure: process.env.NODE_ENV === "production" || Boolean(process.env.RAILWAY_ENVIRONMENT),
    path: "/dashboard",
    maxAge: maxAgeMs,
  });
}

const samePassword = (given: string, wanted: string | undefined) => {
  if (!wanted) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(wanted);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};

// Slow down password guessing: 10 wrong tries per IP, then wait 15 minutes.
const failedLogins = new Map<string, { count: number; resetAt: number }>();

dashboardApi.post("/login", (req, res) => {
  if (!config.dashboard.password) {
    res.status(503).json({ error: "DASHBOARD_PASSWORD is not set on the server" });
    return;
  }
  const ip = req.ip ?? "unknown";
  const failed = failedLogins.get(ip);
  if (failed && failed.resetAt > Date.now() && failed.count >= 10) {
    res.status(429).json({ error: "Too many attempts, try again later" });
    return;
  }
  const given = String(req.body?.password ?? "");
  const role: Role | undefined = samePassword(given, config.dashboard.password)
    ? "admin"
    : samePassword(given, config.dashboard.staffPassword)
      ? "staff"
      : undefined;
  if (!role) {
    const entry = failed && failed.resetAt > Date.now() ? failed : { count: 0, resetAt: Date.now() + 15 * 60 * 1000 };
    entry.count++;
    failedLogins.set(ip, entry);
    res.status(401).json({ error: "Wrong password" });
    return;
  }
  failedLogins.delete(ip);
  const maxAge = SESSION_DAYS * 24 * 60 * 60 * 1000;
  const expires = Date.now() + maxAge;
  const signature = sign(expires, passwordOf(role)!, role);
  setSessionCookie(res, role === "staff" ? `staff.${expires}.${signature}` : `${expires}.${signature}`, maxAge);
  if (role === "staff") log("dashboard", "the Libya employee logged in");
  res.json({ ok: true, role });
});

dashboardApi.post("/logout", (_req, res) => {
  setSessionCookie(res, "", 0);
  res.json({ ok: true });
});

dashboardApi.use((req, res, next) => {
  if (!config.dashboard.password) {
    res.status(503).json({ error: "DASHBOARD_PASSWORD is not set on the server" });
    return;
  }
  const role = sessionRole(req);
  if (!role) {
    res.status(401).json({ error: "Not logged in" });
    return;
  }
  // The employee reaches his own page only, whatever he types in the address bar.
  if (role === "staff" && req.path !== "/me" && !req.path.startsWith("/staff/")) {
    res.status(403).json({ error: "Not allowed" });
    return;
  }
  res.locals.role = role;
  next();
});

dashboardApi.get("/me", (_req, res) => {
  res.json({ role: roleOf(res) });
});

// --- Data ------------------------------------------------------------------------

const intParam = (value: unknown, fallback: number, max: number) => {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? Math.min(n, max) : fallback;
};

dashboardApi.get("/overview", (req, res) => {
  // from/to: local dates (YYYY-MM-DD, both included); else the last `days` days. hourFrom/hourTo: only those hours.
  const date = (v: unknown) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : undefined);
  const hour = (v: unknown) => (v === undefined || v === "" ? undefined : Math.min(24, Math.max(0, Math.round(Number(v)))) % 24);
  const from = date(req.query.from);
  const to = date(req.query.to) ?? from;
  const range =
    from && to && from <= to
      ? { from: queries.localDateStart(from), to: Math.min(queries.localDateStart(to) + 24 * 60 * 60 * 1000, queries.localDateStart(from) + 92 * 24 * 60 * 60 * 1000) }
      : { from: queries.localDayStart(intParam(req.query.days, 7, 90) - 1), to: queries.localDayStart(-1) };
  const hourFrom = hour(req.query.hourFrom);
  const hourTo = hour(req.query.hourTo);
  res.json(queries.overview({ ...range, ...(hourFrom !== undefined && hourTo !== undefined && !Number.isNaN(hourFrom + hourTo) ? { hourFrom, hourTo } : {}) }));
});

const FILTERS = ["all", "unanswered", "ai", "paused", "handoff"] as const;
const CHANNELS = ["whatsapp", "messenger", "instagram"] as const;

dashboardApi.get("/conversations", (req, res) => {
  const filter = FILTERS.find((f) => f === req.query.filter) ?? "all";
  const q = String(req.query.q ?? "").trim().slice(0, 100);
  const limit = intParam(req.query.limit, 100, 5000);
  const channel = CHANNELS.find((c) => c === req.query.channel) ?? "whatsapp";
  const local = queries.conversations({ filter, q, limit, channel });
  if (channel !== "messenger" || !config.chatwoot.enabled) {
    res.json(local);
    return;
  }
  // Messenger goes through Chatwoot (the page «الثوب العربي»): its chats live there, read live.
  messengerConversations(filter, limit)
    .then((cw) => {
      const found = q ? cw.filter((c) => c.name.includes(q) || c.lastText.includes(q) || c.customer === `cw:${q.replace(/^#/, "")}`) : cw;
      res.json([...local, ...found].sort((x, y) => y.lastAt - x.lastAt).slice(0, limit));
    })
    .catch((error) => res.status(502).json({ error: `Chatwoot: ${errorMessage(error)}` }));
});

dashboardApi.get("/messenger/:id", (req, res) => {
  messengerConversation(Number(req.params.id))
    .then((c) => res.json(c))
    .catch((error) => res.status(502).json({ error: `Chatwoot: ${errorMessage(error)}` }));
});

dashboardApi.get("/conversations/:customer", (req, res) => {
  res.json(queries.conversation(req.params.customer));
});

dashboardApi.post("/conversations/:customer/pause", (req, res) => {
  const hours = Number(req.body?.hours);
  pauseAi(req.params.customer, "paused from the dashboard", hours > 0 && hours <= 24 * 30 ? hours : undefined);
  log(`wa:${req.params.customer}`, "AI paused from the dashboard");
  res.json({ ok: true });
});

dashboardApi.post("/conversations/:customer/resume", (req, res) => {
  resumeAi(req.params.customer);
  const answering = answerIfWaiting(req.params.customer);
  log(`wa:${req.params.customer}`, answering ? "AI resumed from the dashboard; answering the waiting message" : "AI resumed from the dashboard");
  res.json({ ok: true });
});

dashboardApi.post("/conversations/:customer/send", async (req, res) => {
  const text = String(req.body?.text ?? "").trim();
  // Optional photo: "data:image/jpeg;base64,..." (the dashboard shrinks it first).
  const photo = req.body?.image ? /^data:(image\/(?:jpeg|png));base64,(.+)$/.exec(String(req.body.image)) : undefined;
  if (req.body?.image && !photo) {
    res.status(400).json({ error: "The photo must be a JPEG or PNG" });
    return;
  }
  const image = photo ? { mime: photo[1]!, data: Buffer.from(photo[2]!, "base64") } : undefined;
  if (image && image.data.length > 5 * 1024 * 1024) {
    res.status(400).json({ error: "WhatsApp accepts photos up to 5 MB" });
    return;
  }
  if ((!text && !image) || text.length > 4096) {
    res.status(400).json({ error: "Message must be 1 to 4096 characters" });
    return;
  }
  if (!config.whatsapp.enabled) {
    res.status(400).json({ error: "WhatsApp sending is not configured" });
    return;
  }
  try {
    await sendTeamMessage(req.params.customer, text, image);
    res.json({ ok: true });
  } catch (error) {
    res.status(502).json({ error: error instanceof Error ? error.message : String(error) });
  }
});

// The AI answers customers left without a reply (not the chats the team is handling).
dashboardApi.post("/answer-waiting", (_req, res) => {
  if (!aiRepliesEnabled()) {
    res.status(400).json({ error: "AI replies are off" });
    return;
  }
  res.json(answerWaiting());
});

// Lessons from the team's answers to handoffs (learning.ts): the owner approves, edits or ignores them.
dashboardApi.get("/learning", (_req, res) => {
  res.json(lessonsView());
});

dashboardApi.post("/learning/:id/approve", (req, res) => {
  const lesson = approveLesson(Number(req.params.id), String(req.body?.question ?? ""), String(req.body?.answer ?? ""));
  if (!lesson) {
    res.status(400).json({ error: "question and answer are required" });
    return;
  }
  res.json(lesson);
});

dashboardApi.post("/learning/:id/ignore", (req, res) => {
  ignoreLesson(Number(req.params.id));
  res.json({ ok: true });
});

dashboardApi.get("/handoffs", (req, res) => {
  res.json(queries.handoffs(intParam(req.query.days, 7, 90)));
});

dashboardApi.get("/orders", (req, res) => {
  const status = ORDER_STATUSES.find((s) => s === req.query.status);
  // unsent=1 is the older form of darb=unsent.
  const darb = queries.DARB_FILTERS.find((f) => f === req.query.darb) ?? (req.query.unsent === "1" ? "unsent" : undefined);
  res.json({
    ...queries.orders({
      status,
      darb,
      product: queries.PRODUCT_FILTERS.find((p) => p === req.query.product),
      contact: queries.CONTACT_FILTERS.find((c) => c === req.query.contact),
      payment: req.query.payment === "cash" || req.query.payment === "transfer" ? req.query.payment : undefined,
      source: req.query.source === "ai" || req.query.source === "team" ? req.query.source : undefined,
      q: String(req.query.q ?? "").slice(0, 100),
      from: typeof req.query.from === "string" && /^\d{4}-\d{2}-\d{2}$/.test(req.query.from) ? req.query.from : undefined,
      to: typeof req.query.to === "string" && /^\d{4}-\d{2}-\d{2}$/.test(req.query.to) ? req.query.to : undefined,
      limit: intParam(req.query.limit, 200, 1000),
    }),
    darb: config.darb.enabled,
    // Shipments made in Darb's app with no order here, matching the search.
    unlinked: config.darb.enabled ? unlinkedShipments(String(req.query.q ?? "").slice(0, 100)) : [],
  });
});

// The orders as an Excel file. from / to: local days (YYYY-MM-DD, both included); status: one status or all.
function sheetRange(query: Record<string, unknown>): SheetRange {
  const day = (v: unknown) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? Date.parse(`${v}T00:00:00Z`) - config.dashboard.timezoneOffsetHours * 3_600_000 : undefined);
  const from = day(query.from) ?? 0;
  const to = (day(query.to) ?? queries.localDayStart(0)) + 86_400_000;
  return { from, to: Math.max(from + 1, to), status: ORDER_STATUSES.find((s) => s === query.status) };
}

dashboardApi.get("/orders/export", async (req, res) => {
  const range = sheetRange(req.query);
  const { file } = await ordersWorkbook(range);
  res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  res.setHeader("Content-Disposition", `attachment; filename="${sheetName(range)}"`);
  res.send(file);
});

// Leads: everyone who wrote to us or ordered. filter: all | ordered | no_order | ad; from / to as for the orders sheet
// (on the last activity).
const LEAD_FILTERS: queries.LeadFilter[] = ["all", "ordered", "no_order", "ad"];
function leadsQuery(query: Record<string, unknown>) {
  const range = sheetRange(query);
  return {
    filter: LEAD_FILTERS.find((f) => f === query.filter) ?? "all",
    q: typeof query.q === "string" ? query.q.slice(0, 100) : "",
    from: range.from || undefined,
    to: query.to ? range.to : undefined,
    range,
  };
}

dashboardApi.get("/leads", (req, res) => {
  res.json(queries.leads(leadsQuery(req.query)));
});

dashboardApi.get("/leads/export", async (req, res) => {
  const opts = leadsQuery(req.query);
  const { leads } = queries.leads(opts);
  const { from, to } = opts.range;
  const days = !from ? "كل الفترة" : queries.localDay(from) === queries.localDay(to - 1) ? queries.localDay(from) : `من ${queries.localDay(from)} لـ ${queries.localDay(to - 1)}`;
  const label = { all: "", ordered: " · يلي طلبو", no_order: " · يلي ما طلبو", ad: " · من الإعلانات" }[opts.filter];
  const file = await leadsWorkbook(leads, days + label);
  const name = !from ? `leads-all-${queries.localDay(Date.now())}` : `leads-${queries.localDay(from)}_${queries.localDay(to - 1)}`;
  res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  res.setHeader("Content-Disposition", `attachment; filename="${name}.xlsx"`);
  res.send(file);
});

// Sends the last 24 hours' sheet to the Telegram group now (the same file as the daily one).
dashboardApi.post("/orders/export/telegram", async (_req, res) => {
  if (!telegramChatId()) {
    res.status(400).json({ error: "التلغرام مش مربوط (الإعدادات ← التنبيهات)" });
    return;
  }
  res.json({ orders: await sendDailySheet() });
});

// An order from the dashboard form (the team closed the sale, or corrects an order). Returns an error message if invalid.
function orderFields(body: Record<string, unknown> | undefined): OrderFields | string {
  const str = (v: unknown, max = 500) => (typeof v === "string" ? v.trim().slice(0, max) : "");
  const items = (Array.isArray(body?.items) ? (body.items as Record<string, unknown>[]) : [])
    .map((i) => ({
      product: str(i?.product, 100),
      color: str(i?.color, 100),
      size: str(i?.size, 20),
      quantity: Math.max(1, Math.min(1000, Math.round(Number(i?.quantity) || 1))),
    }))
    .filter((i) => i.product || i.color || i.size);
  const fields = {
    name: str(body?.name, 200),
    phone: latinDigits(str(body?.phone, 40)),
    city: str(body?.city, 100),
    address: str(body?.address),
    items,
    total: str(body?.total, 100),
    notes: str(body?.notes, 2000),
    payment: body?.payment === "transfer" ? ("transfer" as const) : ("cash" as const),
  };
  if (!fields.phone.replace(/\D/g, "")) return "اكتب رقم الزبون";
  if (!items.length) return "اكتب شو طلب (اللون والمقاس)";
  return fields;
}

// 0912345678 → 218912345678 (the chat's id); other numbers: digits only.
function customerFromPhone(phone: string): string {
  const digits = phone.replace(/\D/g, "").replace(/^00/, "");
  return /^09\d{8}$/.test(digits) ? `218${digits.slice(1)}` : digits;
}

dashboardApi.post("/orders", async (req, res) => {
  const fields = orderFields(req.body);
  if (typeof fields === "string") {
    res.status(400).json({ error: fields });
    return;
  }
  // A number, or the user ID of a customer who writes from a WhatsApp username ("LY.2863…"), kept as it is.
  const given = String(req.body?.customer ?? "").trim();
  const customer = (/^[A-Z]{2}\.\d+$/.test(given) ? given : given.replace(/\D/g, "")) || customerFromPhone(fields.phone);
  const status = ORDER_STATUSES.find((s) => s === req.body?.status) ?? "confirmed";
  // The customer already has an open order (the bot's or the team's) in the last 3 days: ask before saving
  // a second one, so the same order isn't shipped twice.
  // An exchange (a new order swapping pieces of an earlier one): the pieces coming back are written on it.
  const exchangeOf = Number(req.body?.exchangeOf) || undefined;
  const exchangeBack = exchangeOf ? (orderFields({ ...req.body, items: req.body?.exchangeBack }) as OrderFields | string) : undefined;
  if (typeof exchangeBack === "string") {
    res.status(400).json({ error: "اختار القطع اللي راجعة من الزبون" });
    return;
  }
  const open = req.body?.force === true || exchangeOf ? undefined : openOrderOf(customer, Date.now() - 3 * 86_400_000);
  if (open) {
    res.status(409).json({ error: `duplicate`, duplicateOf: open.id, duplicateSource: open.source, duplicateStatus: open.status });
    return;
  }
  const id = saveOrder({ customer, channel: channelOf(customer), ...fields, source: "team", status });
  if (exchangeOf && exchangeBack) setExchange(id, exchangeOf, exchangeBack.items);
  log(`wa:${customer}`, `order #${id} recorded by the team (${status})${exchangeOf ? `: exchange of #${exchangeOf}` : ""}`);
  notifyOrder(id, customer, fields, true);
  // The confirmation to the customer, written in the form, sent from our number like a team message
  // (so the AI also sees the order was taken).
  const message = typeof req.body?.message === "string" ? req.body.message.trim().slice(0, 2000) : "";
  if (message) {
    try {
      await sendTeamMessage(customer, message);
      log(`wa:${customer}`, `order #${id}: confirmation sent to the customer`);
    } catch (error) {
      res.json({ id, messageError: error instanceof Error ? error.message : String(error) });
      return;
    }
  }
  res.json({ id });
});

dashboardApi.put("/orders/:id", async (req, res) => {
  const fields = orderFields(req.body);
  if (typeof fields === "string") {
    res.status(400).json({ error: fields });
    return;
  }
  const before = loadOrder(Number(req.params.id));
  if (!before || !updateOrder(before.id, fields)) {
    res.status(404).json({ error: "Unknown order" });
    return;
  }
  log("dashboard", `order #${before.id} edited`);
  // Packed with the old pieces: back on the employee's packing list, to swap them.
  const after = loadOrder(before.id);
  if (after && after.items !== before.items && unmarkIfPacked(before.id)) log("dashboard", `order #${before.id}: pieces changed after packing, to pack again`);
  // Sent to Darb already: the shipment follows (or the page says why it couldn't).
  res.json({ ok: true, darb: await syncEditToDarb(before) });
});

// The AI reads the chat and fills the order form; the team checks it and saves.
dashboardApi.post("/conversations/:customer/order-draft", async (req, res) => {
  const customer = req.params.customer;
  const rows = (
    db.prepare("SELECT source, text FROM messages WHERE customer = ? ORDER BY id DESC LIMIT 80").all(customer) as { source: string; text: string }[]
  ).reverse();
  if (!rows.length) {
    res.status(404).json({ error: "No messages in this chat" });
    return;
  }
  const label: Record<string, string> = { customer: "CUSTOMER", ai: "BOT", staff: "TEAM" };
  const transcript = rows.map((m) => `${label[m.source] ?? m.source}: ${m.text.replace(/\s+/g, " ").slice(0, 600)}`).join("\n");
  try {
    const { draft, usage } = await draftOrder(transcript, localPhone(customer));
    recordAiCall({ customer, channel: channelOf(customer), action: "draft", usage });
    if (!draft) {
      res.status(502).json({ error: "ما قدر يقرا المحادثة، عبّي الطلب بإيدك" });
      return;
    }
    res.json(draft);
  } catch (error) {
    res.status(502).json({ error: error instanceof Error ? error.message : String(error) });
  }
});

// Darb Assabil: what would be sent (guessed city/area, product lines, amount), its delivery price, and sending it.
function darbInput(body: Record<string, unknown> | undefined): ShipmentInput {
  return {
    city: String(body?.city ?? "").trim(),
    area: String(body?.area ?? "").trim(),
    notes: String(body?.notes ?? "").trim(),
    total: Number(body?.total),
    payment: body?.payment === "cash" || body?.payment === "transfer" ? body.payment : "",
  };
}

async function darbRoute(res: express.Response, run: () => Promise<unknown>) {
  if (!config.darb.enabled) {
    res.status(400).json({ error: "درب السبيل مش مربوط" });
    return;
  }
  try {
    res.json(await run());
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    // In the logs too (the screen shows it once): which order, what was sent, and Darb's answer.
    log("darb", `FAILED ${res.req.method} ${res.req.path} ${JSON.stringify(res.req.body ?? {}).slice(0, 300)}: ${message}`);
    res.status(502).json({ error: message });
  }
}

dashboardApi.get("/orders/:id/darb", (req, res) => darbRoute(res, () => shipmentPreview(Number(req.params.id))));
dashboardApi.post("/orders/:id/darb/quote", (req, res) => darbRoute(res, () => shipmentQuote(Number(req.params.id), darbInput(req.body))));
dashboardApi.post("/orders/:id/darb", (req, res) =>
  darbRoute(res, async () => {
    const shipment = await sendToDarb(Number(req.params.id), darbInput(req.body));
    // The customer hears it left once the sync has the shipment (minutes later); right now it isn't synced yet.
    void syncDarb().catch(() => {});
    return shipment;
  }),
);
dashboardApi.post("/orders/:id/darb/update", (req, res) => darbRoute(res, () => updateDarbShipment(Number(req.params.id), darbInput(req.body))));
// Tracking: an order sent by hand gets its shipment by number; the shipment's timeline; the money page.
dashboardApi.post("/orders/:id/darb/link", async (req, res) => {
  try {
    const linked = await linkDarb(Number(req.params.id), String(req.body?.number ?? ""), req.body?.force === true);
    // An order sent before: the customer isn't told now what already happened.
    markTold(Number(req.params.id));
    res.json(linked);
  } catch (error) {
    // 409: the shipment is for another phone; the dashboard asks and sends force.
    res.status(error instanceof PhoneMismatch ? 409 : 502).json({ error: error instanceof Error ? error.message : String(error) });
  }
});
// A cancelled or refused shipment given to another order in the same city (src/darbRedirect.ts).
dashboardApi.get("/darb/redirects", (_req, res) => darbRoute(res, () => redirectCandidates()));
// Every shipment by status, as in Darb's app (the home page).
dashboardApi.get("/darb/counts", (_req, res) => darbRoute(res, async () => queries.darbShipmentCounts()));
// Customers who got the order summary and no order came of it (home page), and "not an order" on one of them.
// The blacklist: the list, the suggested customers, adding, removing, and the message to the customer (only when the team presses send).
dashboardApi.get("/blacklist", (_req, res) => {
  res.json({ list: listBlacklist(), candidates: blacklistCandidates(), message: blacklistMessage("") });
});

dashboardApi.post("/blacklist", (req, res) => {
  const customers: string[] = Array.isArray(req.body?.customers) ? req.body.customers.map(String) : req.body?.customer ? [String(req.body.customer)] : [];
  if (customers.length === 0 || customers.length > 200) {
    res.status(400).json({ error: "Send 1 to 200 customers" });
    return;
  }
  for (const c of customers) addToBlacklist(c, String(req.body?.reason ?? ""));
  log("dashboard", `blacklisted ${customers.length} customer(s)`);
  res.json({ ok: true });
});

dashboardApi.delete("/blacklist/:customer", (req, res) => {
  removeFromBlacklist(req.params.customer);
  res.json({ ok: true });
});

// Sends the blacklist message to the chosen customers, one by one; reports the ones WhatsApp refused (e.g. outside its 24-hour window).
dashboardApi.post("/blacklist/send", async (req, res) => {
  const customers: string[] = Array.isArray(req.body?.customers) ? req.body.customers.map(String) : [];
  if (customers.length === 0 || customers.length > 100 || !config.whatsapp.enabled) {
    res.status(400).json({ error: "Choose 1 to 100 customers, and WhatsApp must be set up" });
    return;
  }
  const listed = new Map(listBlacklist().map((b) => [b.customer, b]));
  const sent: string[] = [];
  const failed: { customer: string; error: string }[] = [];
  for (const customer of customers) {
    const row = listed.get(customer);
    if (!row) {
      failed.push({ customer, error: "not on the blacklist" });
      continue;
    }
    try {
      await sendTeamMessage(customer, blacklistMessage(row.name));
      markNotified(customer);
      sent.push(customer);
    } catch (error) {
      failed.push({ customer, error: error instanceof Error ? error.message : String(error) });
    }
  }
  res.json({ sent, failed });
});

// Campaigns: Meta-approved templates sent to past customers outside the 24-hour window (campaigns.ts).
const segmentOf = (v: unknown): Segment | undefined => (typeof v === "string" && v in SEGMENTS ? (v as Segment) : undefined);
// A catalog photo (by id) as the public link WhatsApp fetches for the template's image header.
const campaignPhoto = (id: unknown) => {
  const item = typeof id === "string" && id ? listCatalog().find((i) => i.id === id) : undefined;
  return item ? publicPhotoUrl(item) : undefined;
};
const daysOf = (v: unknown) => Math.min(365, Math.max(1, Math.round(Number(v) || 30)));

dashboardApi.get("/campaigns", async (_req, res) => {
  const [templates, health] = await Promise.all([
    listTemplates().catch((e: unknown) => ({ error: e instanceof Error ? e.message : String(e) })),
    numberHealth().catch(() => undefined),
  ]);
  res.json({ templates, health, campaigns: listCampaigns(), segments: SEGMENTS });
});

dashboardApi.get("/campaigns/count", (req, res) => {
  const segment = segmentOf(req.query.segment);
  if (!segment) return void res.status(400).json({ error: "segment" });
  const days = daysOf(req.query.days);
  res.json({ send: segmentCustomers(segment, days).length, ads: segmentCustomers(segment, days, true).length });
});

// The phone list for a Facebook ad audience (Custom Audience): one number per line, with the country code.
dashboardApi.get("/campaigns/audience.csv", (req, res) => {
  const segment = segmentOf(req.query.segment);
  if (!segment) return void res.status(400).json({ error: "segment" });
  const days = daysOf(req.query.days);
  const rows = segmentCustomers(segment, days, true).map((c) => `+${c}`);
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="audience-${segment}-${days}d.csv"`);
  res.send(["phone", ...rows].join("\n"));
});

dashboardApi.post("/campaigns/templates", async (req, res) => {
  try {
    const result = await createTemplate(req.body);
    log("dashboard", `campaign template submitted: ${req.body.name} (${result.status})`);
    res.status(201).json(result);
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : String(e) });
  }
});

dashboardApi.delete("/campaigns/templates/:name", async (req, res) => {
  try {
    await deleteTemplate(req.params.name);
    log("dashboard", `campaign template deleted: ${req.params.name}`);
    res.json({ ok: true });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : String(e) });
  }
});

dashboardApi.post("/campaigns/test", async (req, res) => {
  const to = latinDigits(String(req.body?.to ?? "")).replace(/\D/g, "");
  if (!/^\d{9,15}$/.test(to)) return void res.status(400).json({ error: "رقم غلط (مع رمز الدولة)" });
  try {
    await testSend({ template: String(req.body?.template ?? ""), language: String(req.body?.language ?? ""), image: campaignPhoto(req.body?.photo), to });
    log("dashboard", `campaign test sent to ${to}`);
    res.json({ ok: true });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : String(e) });
  }
});

dashboardApi.post("/campaigns", async (req, res) => {
  const segment = segmentOf(req.body?.segment);
  if (!segment) return void res.status(400).json({ error: "segment" });
  try {
    const id = await createCampaign({
      template: String(req.body?.template ?? ""),
      language: String(req.body?.language ?? ""),
      segment,
      days: daysOf(req.body?.days),
      dailyCap: Math.min(500, Math.max(10, Math.round(Number(req.body?.dailyCap) || 50))),
      image: campaignPhoto(req.body?.photo),
    });
    res.json({ id });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : String(e) });
  }
});

// Offer photos by size (src/sizeOffers.ts): a template's button answered with the offer's photos in the customer's size.
dashboardApi.get("/campaigns/offers", (_req, res) => {
  const stock = listStock().map((r) => ({ product: r.product, color: r.color, size: r.size }));
  res.json({ offers: listOffers(), stock });
});

dashboardApi.post("/campaigns/offers", async (req, res) => {
  try {
    // A wrong button index is refused by Meta for every send, and that pauses the whole campaign: checked on switching on.
    if (req.body?.active === true) {
      // An offer for ads only (no template by its name) has no button to check.
      const template = (await listTemplates()).find((t) => t.name === req.body?.template);
      const buttons = template?.components.find((c) => c.type === "BUTTONS")?.buttons ?? [];
      if (template && buttons[Number(req.body?.button ?? 0)]?.type !== "QUICK_REPLY") throw new Error("القالب ما فيه زر رد سريع بهالمكان: اختار زر طلب الصور");
    }
    saveOffer({
      template: String(req.body?.template ?? ""),
      label: String(req.body?.label ?? ""),
      button: Number(req.body?.button ?? 0),
      active: req.body?.active === true,
      intro: req.body?.intro === null || typeof req.body?.intro === "string" ? req.body.intro : undefined,
      outro: req.body?.outro === null || typeof req.body?.outro === "string" ? req.body.outro : undefined,
      oldPrices: req.body?.oldPrices,
    });
    log("dashboard", `size offer saved: ${req.body?.template} (${req.body?.active === true ? "on" : "off"})`);
    res.json({ ok: true });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : String(e) });
  }
});

dashboardApi.delete("/campaigns/offers/:template", (req, res) => {
  deleteOffer(req.params.template);
  log("dashboard", `size offer deleted: ${req.params.template}`);
  res.json({ ok: true });
});

dashboardApi.post("/campaigns/offers/:template/photos", (req, res) => {
  const { mime, data, sizes, models } = req.body ?? {};
  const bytes = typeof data === "string" ? Buffer.from(data, "base64") : undefined;
  if (!PHOTO_TYPES.includes(mime) || !bytes?.length) return void res.status(400).json({ error: "صورة JPG/PNG/WebP" });
  if (bytes.length > 5 * 1024 * 1024) return void res.status(400).json({ error: "الصورة لازم تكون أقل من 5 MB" });
  try {
    const photo = addOfferPhoto({ template: req.params.template, data: bytes, mime, sizes, models });
    log("dashboard", `size offer photo added: ${req.params.template} #${photo.id}`);
    res.json(photo);
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : String(e) });
  }
});

// Click-to-WhatsApp ads: which ad is which post and which offer it gets.
dashboardApi.get("/campaigns/ads", (_req, res) => {
  res.json(listAdPosts());
});
dashboardApi.post("/campaigns/ads", (req, res) => {
  try {
    saveAdPost(req.body ?? {});
    log("dashboard", `ad post saved: ${req.body?.adId} «${req.body?.name}» → ${req.body?.offer}`);
    res.json({ ok: true });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : String(e) });
  }
});
dashboardApi.delete("/campaigns/ads/:adId", (req, res) => {
  res.json({ ok: deleteAdPost(req.params.adId) });
});

dashboardApi.delete("/campaigns/offer-photos/:id", (req, res) => {
  res.json({ ok: deleteOfferPhoto(Number(req.params.id)) });
});

dashboardApi.post("/campaigns/:id/:action", (req, res) => {
  const status = ({ start: "running", pause: "paused", stop: "stopped" } as const)[req.params.action as "start" | "pause" | "stop"];
  if (!status) return void res.status(400).json({ error: "action" });
  try {
    setCampaignStatus(Number(req.params.id), status);
    log("dashboard", `campaign ${req.params.id}: ${status}`);
    res.json({ ok: true });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : String(e) });
  }
});

dashboardApi.get("/almost-orders", (_req, res) => {
  res.json(almostOrders(7));
});
dashboardApi.post("/almost-orders/dismiss", (req, res) => {
  const customer = String(req.body?.customer ?? "");
  const summaryAt = Number(req.body?.summaryAt);
  if (!customer || !Number.isFinite(summaryAt)) {
    res.status(400).json({ error: "customer and summaryAt" });
    return;
  }
  dismissAlmostOrder(customer, summaryAt);
  res.json({ ok: true });
});
// Goods on their way back (cancelled, refused or cancelled at Darb) and the ones back lately: the stock page.
dashboardApi.get("/stock/incoming", (_req, res) => darbRoute(res, () => incomingReturns()));

// «استلمت الراجع»: the team (here) or the Libya employee (/staff/returns) has the goods in hand.
function receive(req: express.Request, res: express.Response) {
  const id = Number(req.params.id);
  const staff = roleOf(res) === "staff";
  // An old return (back before the button) only lets its hold go, and only the team decides that.
  const old = (returnedAt(id) ?? 0) < returnsButtonFrom();
  if (staff && old) {
    res.status(400).json({ error: "هالراجع قديم، الإدارة بتأكدو" });
    return;
  }
  const restock = staff ? true : req.body?.restock === true;
  const by = staff ? "موظف ليبيا" : "الإدارة";
  const done = receiveReturn(id, restock, by);
  if (typeof done === "string") {
    res.status(400).json({ error: done });
    return;
  }
  log("dashboard", `return of order #${id} received by ${roleOf(res)}: ${done.pieces} pieces ${restock ? "back in stock" : "no longer held (not added to stock)"}`);
  res.json(done);
}
dashboardApi.post("/stock/returns/:id/receive", receive);
dashboardApi.post("/stock/returns/:id/undo", (req, res) => {
  const done = undoReceiveReturn(Number(req.params.id));
  if (typeof done === "string") {
    res.status(400).json({ error: done });
    return;
  }
  log("dashboard", `return of order #${req.params.id}: receive undone`);
  res.json({ ok: true });
});
// The Libya employee: the returns Darb says are back, waiting for someone to confirm them, and the button.
dashboardApi.get("/staff/returns", (_req, res) => darbRoute(res, async () => (await incomingReturns()).filter((r) => r.awaiting && !r.old)));
dashboardApi.post("/staff/returns/:id/receive", receive);
dashboardApi.get("/orders/:id/darb/redirect", (req, res) => darbRoute(res, () => redirectMatches(Number(req.params.id))));
dashboardApi.post("/orders/:id/darb/redirect", (req, res) =>
  darbRoute(res, () =>
    redirectShipment(Number(req.params.id), Number(req.body?.to), {
      area: String(req.body?.area ?? ""),
      notes: String(req.body?.notes ?? "").slice(0, 900),
      total: Math.max(0, Number(req.body?.total) || 0),
      payment: req.body?.payment === "transfer" ? "transfer" : "cash",
    }),
  ),
);
dashboardApi.post("/orders/:id/darb/unlink", (req, res) => darbRoute(res, async () => unlinkDarb(Number(req.params.id))));
dashboardApi.get("/orders/:id/darb/matches", (req, res) => darbRoute(res, async () => darbMatches(Number(req.params.id))));
dashboardApi.get("/orders/:id/darb/track", async (req, res) => {
  try {
    res.json(await trackOrder(Number(req.params.id)));
  } catch (error) {
    // 410: Darb doesn't have the shipment any more; the dashboard offers to send it again.
    res.status(error instanceof ShipmentGone ? 410 : 502).json({ error: error instanceof Error ? error.message : String(error) });
  }
});
dashboardApi.post("/orders/:id/darb/resend", (req, res) =>
  darbRoute(res, () => resendToDarb(Number(req.params.id), req.body?.city ? darbInput(req.body) : undefined)),
);
dashboardApi.post("/darb/sync", (_req, res) => darbRoute(res, () => syncDarb()));
dashboardApi.get("/money", (req, res) =>
  darbRoute(res, () => darbMoney(Number(req.query.from) || undefined, Number(req.query.to) || undefined)),
);

dashboardApi.patch("/orders/:id", (req, res) => {
  const status = ORDER_STATUSES.find((s) => s === req.body?.status) as OrderStatus | undefined;
  if (!status || !setOrderStatus(Number(req.params.id), status)) {
    res.status(400).json({ error: "Unknown order or status" });
    return;
  }
  // Cancelled once Darb's courier took it: the pieces stay held until «استلمت الراجع» (the page says so).
  const held = status === "cancelled" && pickedUp(Number(req.params.id));
  log("dashboard", `order #${req.params.id} marked ${status}${held ? " (pieces with Darb: held until the return is received)" : ""}`);
  // A cancelled order whose shipment is out: someone in the same city may take it instead (Telegram).
  if (status === "cancelled") void tellRedirectChance(Number(req.params.id), true).catch(() => {});
  res.json({ ok: true, held });
});

// "We asked the customer" by hand (a call, a message from another phone), or taken off.
dashboardApi.post("/orders/:id/asked", (req, res) => {
  if (!setOrderAsked(Number(req.params.id), req.body?.asked !== false)) {
    res.status(404).json({ error: "Unknown order" });
    return;
  }
  res.json({ ok: true });
});

dashboardApi.get("/events", (req, res) => {
  const q = String(req.query.q ?? "").trim().slice(0, 100);
  res.json(queries.events({ q, limit: intParam(req.query.limit, 200, 1000) }));
});

// Photos and voice notes of a chat (and catalog photos), for the inbox.
dashboardApi.get("/media/:folder/:file", (req, res) => {
  const full = dataPath(`${req.params.folder}/${req.params.file}`);
  if (!full || !fs.existsSync(full)) {
    res.status(404).end();
    return;
  }
  res.sendFile(full, { maxAge: "1d" });
});

// --- Product photos -------------------------------------------------------------------

const PHOTO_TYPES = ["image/jpeg", "image/png", "image/webp"];

dashboardApi.get("/catalog", (_req, res) => {
  res.json(listCatalog());
});

dashboardApi.post("/catalog", (req, res) => {
  const { product, name, description, mime, data } = req.body ?? {};
  const bytes = typeof data === "string" ? Buffer.from(data, "base64") : undefined;
  if (typeof name !== "string" || !name.trim() || !PHOTO_TYPES.includes(mime) || !bytes?.length) {
    res.status(400).json({ error: "Name and a JPG/PNG/WebP photo are required" });
    return;
  }
  // WhatsApp's limit for images is 5 MB.
  if (bytes.length > 5 * 1024 * 1024) {
    res.status(400).json({ error: "Photo must be under 5 MB" });
    return;
  }
  const item = addCatalogItem({ product: String(product ?? "").trim(), name: name.trim(), description: String(description ?? "").trim(), data: bytes, mime });
  log("dashboard", `product photo added: ${item.id} ${item.name}`);
  res.json(item);
});

dashboardApi.patch("/catalog/:id", (req, res) => {
  const item = updateCatalogItem(req.params.id, {
    product: typeof req.body?.product === "string" ? req.body.product.trim() : undefined,
    name: typeof req.body?.name === "string" ? req.body.name.trim() : undefined,
    description: typeof req.body?.description === "string" ? req.body.description.trim() : undefined,
  });
  if (!item) {
    res.status(404).json({ error: "Photo not found" });
    return;
  }
  res.json(item);
});

// Renames a stock product everywhere at once: stock, details, offer, open orders, aliases, then its photos.
dashboardApi.post("/stock/:product/rename", (req, res) => {
  const from = String(req.params.product);
  const to = String(req.body?.to ?? "").trim().slice(0, 100);
  try {
    let photos = 0;
    const { orders } = renameStockProduct(from, to, () => (photos = renameCatalogProduct(from, to, (a, b) => stockName(a) === stockName(b))));
    log("dashboard", `stock product renamed: "${from}" → "${to}" (${orders} open orders, ${photos} photos)`);
    res.json({ ok: true, orders, photos });
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
  }
});

dashboardApi.delete("/catalog/:id", (req, res) => {
  if (!deleteCatalogItem(req.params.id)) {
    res.status(404).json({ error: "Photo not found" });
    return;
  }
  log("dashboard", `product photo deleted: ${req.params.id}`);
  res.json({ ok: true });
});

// --- Stock -------------------------------------------------------------------------

// Each product kept in stock with its colors, sizes and pieces left, plus what open orders (new / confirmed,
// not sent yet) hold of each. Suggestions: the products and colors of the product photos.
dashboardApi.get("/stock", (_req, res) => {
  const rows = listStock();
  const held = new Map<string, number>();
  const back = new Map<string, number>(); // held by returns nobody confirmed yet
  // What each open order took, cell by cell (never re-read from its items' names).
  for (const h of heldStock()) {
    const k = `${h.product}|${h.color}|${h.size}`;
    const m = h.back ? back : held;
    m.set(k, (m.get(k) ?? 0) + h.quantity);
  }
  const details = new Map(listProductDetails().map((d) => [d.product, d.details]));
  const sales = new Map(listSales().map((x) => [x.product, { percent: x.percent, label: x.label }]));
  const clearance = new Map(listClearance().map((c) => [c.product, { price: c.price, cells: c.cells }]));
  const products = [...new Set(rows.map((r) => r.product))].map((product) => {
    const mine = rows.filter((r) => r.product === product);
    return {
      product,
      details: details.get(product) ?? "",
      sale: sales.get(product) ?? null,
      clearance: clearance.get(product) ?? null,
      colors: [...new Set(mine.map((r) => r.color))],
      sizes: [...new Set(mine.map((r) => r.size))],
      cells: mine.map((r) => ({ color: r.color, size: r.size, quantity: r.quantity, hidden: r.hidden, held: held.get(`${product}|${r.color}|${r.size}`) ?? 0, back: back.get(`${product}|${r.color}|${r.size}`) ?? 0 })),
      updatedAt: Math.max(...mine.map((r) => r.updatedAt)),
    };
  });
  const catalog = listCatalog();
  const suggestions = [...new Set(catalog.map((c) => c.product?.trim() ?? "").filter(Boolean))].map((product) => ({
    product,
    colors: [...new Set(catalog.filter((c) => c.product?.trim() === product).map((c) => c.name.replace(/^اللون\s*[:：]?\s*/, "").trim()))],
  }));
  res.json({ products, suggestions, unmatched: unmatchedOrderItems() });
});

// Saves one product's whole table: { colors, sizes, cells: [{ color, size, quantity }] }.
dashboardApi.put("/stock/:product", (req, res) => {
  const product = String(req.params.product).trim().slice(0, 100);
  const cells = Array.isArray(req.body?.cells) ? (req.body.cells as Record<string, unknown>[]) : [];
  const seen = new Set<string>();
  const rows = cells
    .map((c) => ({
      color: String(c?.color ?? "").trim().slice(0, 60),
      size: String(c?.size ?? "").trim().slice(0, 20),
      quantity: Number(c?.quantity),
      // What the page loaded for this cell: the change is typed − base (none: a cell added on the page).
      base: c?.base === undefined || c?.base === null ? undefined : Number(c.base),
      hidden: typeof c?.hidden === "boolean" ? c.hidden : undefined,
    }))
    .filter((c) => c.color && c.size && Number.isFinite(c.quantity) && Math.abs(c.quantity) < 100_000 && (c.base === undefined || Number.isFinite(c.base)))
    .filter((c) => {
      const key = `${stockName(c.color)}|${stockName(c.size)}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  if (!product || !rows.length) {
    res.status(400).json({ error: "اكتب اسم المنتج، ولون ومقاس واحد على الأقل" });
    return;
  }
  // The clearance offer ({ price, cells: [{ color, size }] }) goes with the table; only pieces of the table count.
  const offer = req.body?.clearance as { price?: unknown; cells?: unknown } | undefined;
  const offerCells =
    offer && Array.isArray(offer.cells)
      ? (offer.cells as Record<string, unknown>[])
          .map((c) => ({ color: String(c?.color ?? "").trim(), size: String(c?.size ?? "").trim() }))
          .filter((c) => rows.some((r) => stockName(r.color) === stockName(c.color) && stockName(r.size) === stockName(c.size)))
      : [];
  // No price (0): the marked pieces are pushed first at their usual price.
  const offerPrice = Math.round(Number(offer?.price) || 0);
  if (offer && offerCells.length && !(offerPrice >= 0 && offerPrice < 100_000)) {
    res.status(400).json({ error: "سعر العرض مو مظبوط" });
    return;
  }
  // A quantity change says why (new goods, a count...); a clearance or hidden change alone needs none.
  const reasonOf = String(req.body?.reason ?? "").trim().slice(0, 200);
  const known = new Map(listStock().filter((r) => r.product === product).map((r) => [`${r.color}|${r.size}`, r.quantity]));
  const movesQuantity =
    rows.some((r) => (r.base === undefined ? (known.get(`${r.color}|${r.size}`) ?? 0) !== r.quantity : r.base !== r.quantity)) ||
    [...known.keys()].some((k) => !rows.some((r) => `${r.color}|${r.size}` === k));
  if (movesQuantity && !reasonOf) {
    res.status(400).json({ error: "اكتب سبب تغيير الأعداد" });
    return;
  }
  const moved = saveProductStock(product, rows, "الإدارة", reasonOf);
  if (offer) setClearance(product, offerPrice, offerCells);
  log(
    "dashboard",
    `stock saved for ${product}: ` +
      (moved.length ? moved.map((m) => `${m.color} ${m.size} ${m.before}→${m.after}`).join(", ") + ` («${reasonOf}»)` : "no quantity changed") +
      (offerCells.length ? (offerPrice ? `; clearance ${offerPrice} on ${offerCells.length}` : `; ${offerCells.length} pushed first`) : ""),
  );
  res.json({ ok: true, moved });
});

// Every change to a product's stock (or all products), newest first: the stock page's history.
dashboardApi.get("/stock/moves", (req, res) => {
  const product = typeof req.query.product === "string" && req.query.product ? req.query.product : undefined;
  res.json({ moves: listMoves(product, intParam(req.query.limit, 100, 1000)), reasons: MANUAL_REASONS });
});

// A sale on the product: { percent, label }. Neither removes it.
dashboardApi.put("/stock/:product/sale", (req, res) => {
  const product = String(req.params.product);
  if (!listStock().some((r) => r.product === product)) {
    res.status(404).json({ error: "المنتج مو بالمخزون" });
    return;
  }
  const percent = req.body?.percent === null || req.body?.percent === "" ? null : Number(req.body?.percent);
  if (percent !== null && !(Number.isFinite(percent) && percent >= 1 && percent <= 90)) {
    res.status(400).json({ error: "النسبة لازم تكون بين 1 و90" });
    return;
  }
  setSale(product, percent, String(req.body?.label ?? ""));
  log("dashboard", `sale on ${product}: ${percent ?? "-"}% «${String(req.body?.label ?? "")}»`);
  res.json({ ok: true });
});

// The product's details for the assistant (fabric, material…): { details }. Empty removes them.
dashboardApi.put("/stock/:product/details", (req, res) => {
  const product = String(req.params.product).trim().slice(0, 100);
  if (!product) {
    res.status(400).json({ error: "اسم المنتج ناقص" });
    return;
  }
  const details = String(req.body?.details ?? "");
  setProductDetails(product, details);
  log("dashboard", `product details ${details.trim() ? "saved" : "removed"} for ${product}`);
  res.json({ ok: true });
});

// What of these items we don't have (the team's order form warns before saving).
dashboardApi.post("/stock/check", (req, res) => {
  const items = (Array.isArray(req.body?.items) ? (req.body.items as Record<string, unknown>[]) : []).map((i) => ({
    product: String(i?.product ?? ""),
    color: String(i?.color ?? ""),
    size: String(i?.size ?? ""),
    quantity: Math.max(1, Math.round(Number(i?.quantity) || 1)),
  }));
  res.json({ missing: missingStock(items) });
});

dashboardApi.delete("/stock/:product", (req, res) => {
  deleteProductStock(String(req.params.product));
  log("dashboard", `stock no longer kept for ${req.params.product}`);
  res.json({ ok: true });
});

// --- Settings ----------------------------------------------------------------------

function settingsView() {
  let historySync: unknown = null;
  try {
    historySync = JSON.parse(getSetting("history_sync") ?? "null");
  } catch {}
  return {
    aiReplies: aiRepliesEnabled(),
    // Messenger and Instagram can be listen-only on their own.
    channelReplies: Object.fromEntries(META_CHANNELS.map((c) => [c, channelRepliesEnabled(c)])),
    testNumbers: testNumbers(),
    model: config.openai.model,
    reasoningEffort: config.openai.reasoningEffort,
    humanPauseHours: config.whatsapp.humanPauseHours,
    teamPauseMinutes: teamPauseMinutes(),
    debounceMs: config.debounceMs,
    historyLimit: config.historyLimit,
    timezoneOffsetHours: config.dashboard.timezoneOffsetHours,
    channels: {
      whatsapp: config.whatsapp.enabled ? config.whatsapp.provider : null,
      whatsappPhoneNumberId: config.whatsapp.phoneNumberId ?? null,
      chatwoot: config.chatwoot.enabled,
      meta: config.meta.enabled,
      metaWebhook: config.meta.verifyToken && config.publicUrl ? `${config.publicUrl}/meta/webhook` : null,
      openai: Boolean(process.env.OPENAI_API_KEY?.trim()),
    },
    historySync,
  };
}

dashboardApi.get("/settings", (_req, res) => {
  res.json(settingsView());
});

dashboardApi.put("/settings", (req, res) => {
  const body = req.body ?? {};
  if (typeof body.aiReplies === "boolean") {
    setAiReplies(body.aiReplies);
    log("dashboard", `AI replies turned ${body.aiReplies ? "on" : "off"}`);
  }
  const pauseMinutes = Math.round(Number(body.teamPauseMinutes));
  if (body.teamPauseMinutes !== undefined && pauseMinutes >= 5 && pauseMinutes <= 24 * 60) {
    setTeamPauseMinutes(pauseMinutes);
    log("dashboard", `AI waits ${pauseMinutes} min after a team reply`);
  }
  for (const channel of META_CHANNELS) {
    const on = body.channelReplies?.[channel];
    if (typeof on === "boolean") {
      setChannelReplies(channel, on);
      log("dashboard", `AI replies on ${channel} turned ${on ? "on" : "off"}`);
    }
  }
  if (Array.isArray(body.testNumbers)) {
    // WhatsApp numbers as digits only, with country code (e.g. 218912345678).
    // "00218..." is the same number as "+218...". Messenger / Instagram chats as "fb:<id>" / "ig:<id>".
    const ids = (body.testNumbers as unknown[]).map((n) => String(n).trim());
    const digits = ids.map((n) => (/^(fb|ig):\d+$/.test(n) ? n : n.replace(/\D/g, "").replace(/^00/, "")));
    const numbers = [...new Set(digits)].filter((n) => /^(fb|ig):\d+$/.test(n) || (n.length >= 8 && n.length <= 15));
    setTestNumbers(numbers);
    log("dashboard", numbers.length ? `test mode on for ${numbers.length} number(s)` : "test mode off");
  }
  res.json(settingsView());
});

// --- Telegram notifications ------------------------------------------------------------------

const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error));

dashboardApi.get("/telegram", async (_req, res) => {
  res.json(await telegramStatus());
});

dashboardApi.put("/telegram", async (req, res) => {
  const body = req.body ?? {};
  try {
    if (typeof body.token === "string" && body.token.trim()) {
      const bot = await setTelegramToken(body.token.trim());
      log("dashboard", `Telegram bot set: @${bot.username}`);
    }
    if (typeof body.chatId === "string" || typeof body.chatId === "number") {
      const chatId = String(body.chatId).trim();
      if (!/^-?\d{3,20}$|^@\w{4,}$/.test(chatId)) {
        res.status(400).json({ error: "Group id looks wrong" });
        return;
      }
      setTelegramChat(chatId);
      log("dashboard", `Telegram group set: ${chatId}`);
    }
    if (Array.isArray(body.muted)) setMutedKinds(body.muted.map(String));
    res.json(await telegramStatus());
  } catch (error) {
    res.status(400).json({ error: `Telegram: ${errorMessage(error)}` });
  }
});

dashboardApi.get("/telegram/groups", async (_req, res) => {
  try {
    res.json(await findGroups());
  } catch (error) {
    res.status(400).json({ error: `Telegram: ${errorMessage(error)}` });
  }
});

dashboardApi.post("/telegram/test", async (_req, res) => {
  try {
    await sendTest();
    res.json({ ok: true });
  } catch (error) {
    res.status(400).json({ error: `Telegram: ${errorMessage(error)}` });
  }
});

// --- Supervisor ------------------------------------------------------------------------------------

dashboardApi.get("/supervisor", (req, res) => {
  res.json(supervisorView(intParam(req.query.days, 7, 90)));
});

dashboardApi.put("/supervisor/settings", (req, res) => {
  const settings = saveSupervisorSettings(req.body ?? {});
  log("dashboard", "supervisor settings changed");
  res.json(settings);
});

// Review the latest chats now (instead of waiting for the next half hour).
dashboardApi.post("/supervisor/run", async (_req, res) => {
  try {
    runChecks();
    res.json({ reviewed: await runReviews({ force: true, max: 20 }) });
  } catch (error) {
    res.status(502).json({ error: errorMessage(error) });
  }
});

dashboardApi.post("/supervisor/report", async (_req, res) => {
  try {
    res.json({ id: await generateReport() });
  } catch (error) {
    res.status(502).json({ error: errorMessage(error) });
  }
});

dashboardApi.post("/supervisor/alerts/:id/resolve", (req, res) => {
  res.json({ ok: resolveAlert(Number(req.params.id)) });
});

// --- Automatic follow-up ---------------------------------------------------------------------------

dashboardApi.get("/followup", (_req, res) => {
  res.json({ settings: followUpSettings(), stats: followUpStats(7), tracking: { ...trackingSettings(), stats: trackingStats(7) } });
});

dashboardApi.put("/followup", (req, res) => {
  const settings = saveFollowUpSettings(req.body ?? {});
  if (req.body?.tracking) {
    const tracking = saveTrackingSettings(req.body.tracking);
    log("dashboard", `order tracking updates turned ${tracking.enabled ? "on" : "off"}`);
  } else log("dashboard", "follow-up settings changed");
  res.json({ settings, stats: followUpStats(7), tracking: { ...trackingSettings(), stats: trackingStats(7) } });
});

// --- Knowledge files --------------------------------------------------------------------

dashboardApi.get("/knowledge", (_req, res) => {
  res.json(listKnowledgeFiles());
});

dashboardApi.get("/knowledge/:name", (req, res) => {
  const body = readKnowledgeFile(req.params.name);
  if (body === undefined) {
    res.status(404).json({ error: "File not found" });
    return;
  }
  res.json({ name: req.params.name, body });
});

dashboardApi.put("/knowledge/:name", (req, res) => {
  const body = req.body?.body;
  if (!validKnowledgeName(req.params.name) || typeof body !== "string" || body.length > 200_000) {
    res.status(400).json({ error: "Use a name like 06-offers.md and text under 200,000 characters" });
    return;
  }
  writeKnowledgeFile(req.params.name, body);
  log("dashboard", `knowledge file saved: ${req.params.name}`);
  res.json({ ok: true });
});

dashboardApi.delete("/knowledge/:name", (req, res) => {
  if (!deleteKnowledgeFile(req.params.name)) {
    res.status(404).json({ error: "File not found" });
    return;
  }
  log("dashboard", `knowledge file deleted: ${req.params.name}`);
  res.json({ ok: true });
});

// --- Playground: try the AI with the current knowledge; nothing is sent or counted. ---

// The test chat from the dashboard: customer and business turns, with test photos only on customer turns.
function playgroundHistory(body: unknown): ChatTurn[] {
  const raw = (body as { messages?: unknown } | undefined)?.messages;
  const turns = Array.isArray(raw) ? raw : [];
  return turns
    .slice(-config.historyLimit)
    .map((t) => t as { role?: unknown; text?: unknown; image?: unknown })
    .filter((t) => (t.role === "customer" || t.role === "business") && typeof t.text === "string")
    .map((t) => {
      const turn: ChatTurn = { role: t.role as ChatTurn["role"], text: String(t.text).slice(0, 4000) || "[sent a photo]" };
      // A test photo, as a data URL, only on customer turns.
      if (t.role === "customer" && typeof t.image === "string" && /^data:image\/(jpeg|png|webp);base64,/.test(t.image)) {
        turn.image = t.image;
      }
      return turn;
    });
}

// Pretend to be a new customer, a returning one, or one with an order (for testing the opening).
function playgroundBackground(customerType: unknown): string {
  return (
    {
      new: "New customer: first time writing to us (today).",
      returning: "Returning customer: wrote to us before (12 earlier messages, first 20 days ago).",
      order: "Returning customer: wrote to us before (15 earlier messages, first 5 days ago).\nHas order #1 (status: confirmed, 3 days ago).",
    }[String(customerType)] ?? "New customer: first time writing to us (today)."
  );
}

dashboardApi.post("/playground", async (req, res) => {
  const history = playgroundHistory(req.body);
  if (!history.length || history.at(-1)?.role !== "customer") {
    res.status(400).json({ error: "The last message must be from the customer" });
    return;
  }
  try {
    res.json(await decideReply(history, { background: playgroundBackground(req.body?.customerType) }));
  } catch (error) {
    res.status(502).json({ error: error instanceof Error ? error.message : String(error) });
  }
});

// A test voice note recorded in the browser → the text the AI would get, like a WhatsApp voice note.
dashboardApi.post("/playground/voice", async (req, res) => {
  const match = /^data:(audio\/[\w.+-]+)(?:;[^,;]*)*;base64,(.+)$/.exec(String(req.body?.audio ?? ""));
  if (!match) {
    res.status(400).json({ error: "Send the recording as an audio data URL" });
    return;
  }
  try {
    const heard = await transcribe(Buffer.from(match[2]!, "base64"), match[1]!);
    res.json({ text: heard ? `[voice note] ${heard}` : "[voice note, could not understand it]" });
  } catch (error) {
    res.status(502).json({ error: error instanceof Error ? error.message : String(error) });
  }
});

// What the automatic follow-up would send if the customer went quiet now (text is missing when it would skip).
dashboardApi.post("/playground/followup", async (req, res) => {
  const history = playgroundHistory(req.body);
  if (!history.length || history.at(-1)?.role !== "business") {
    res.status(400).json({ error: "The last message must be ours" });
    return;
  }
  try {
    const silentHours = Math.max(1, Math.round(followUpSettings().afterMinutes / 60));
    res.json(await writeFollowUp(history, { background: playgroundBackground(req.body?.customerType), silentHours }));
  } catch (error) {
    res.status(502).json({ error: error instanceof Error ? error.message : String(error) });
  }
});

// --- The Libya employee: his cash log and his own stock (he and the team both use these) ----------------------

dashboardApi.get("/staff/cash", (req, res) => {
  const b = balances();
  res.json({ balance: b.cash, balances: b, kinds: CASH_KINDS, moveKinds: MOVE_KINDS, rows: listCash(intParam(req.query.limit, 100, 5000)) });
});

// Money moved between his cash box and his bank account (both lines at once).
dashboardApi.post("/staff/cash/move", (req, res) => {
  const saved = moveCash(req.body ?? {}, roleOf(res));
  if (typeof saved === "string") {
    res.status(400).json({ error: saved });
    return;
  }
  log("dashboard", `Libya money moved to ${saved[1].account}: ${saved[0].amount} by ${saved[0].byRole}`);
  res.json(saved);
});

dashboardApi.post("/staff/cash", (req, res) => {
  const saved = addCash(req.body ?? {}, roleOf(res));
  if (typeof saved === "string") {
    res.status(400).json({ error: saved });
    return;
  }
  log("dashboard", `Libya ${saved.account} ${saved.direction} ${saved.amount} (${saved.kind}) by ${saved.byRole}`);
  res.json(saved);
});

dashboardApi.post("/staff/cash/:id/undo", (req, res) => {
  const saved = undoCash(Number(req.params.id), roleOf(res));
  if (typeof saved === "string") {
    res.status(400).json({ error: saved });
    return;
  }
  log("dashboard", `Libya cash line ${req.params.id} undone by ${saved.byRole}`);
  res.json(saved);
});

// The opening count (جرد افتتاحي): his cash and his stock when the log starts, each made once.
dashboardApi.get("/staff/opening", (_req, res) => {
  res.json({ cash: openingCash("cash") ?? null, bank: openingCash("bank") ?? null, stock: openingStock() ?? null });
});

dashboardApi.post("/staff/opening/cash", (req, res) => {
  const saved = setOpeningCash(req.body ?? {}, roleOf(res));
  if (typeof saved === "string") {
    res.status(400).json({ error: saved });
    return;
  }
  log("dashboard", `Libya opening ${saved.account} ${saved.amount} by ${saved.byRole}`);
  res.json(saved);
});

dashboardApi.post("/staff/opening/stock", (req, res) => {
  if (teamOnly(res)) return;
  const saved = setOpeningStock(req.body ?? {}, roleOf(res));
  if (typeof saved === "string") {
    res.status(400).json({ error: saved });
    return;
  }
  log("dashboard", `Libya opening stock: ${saved.items.length} cells by ${saved.byRole}`);
  res.json(saved);
});

dashboardApi.get("/staff/stock", (req, res) => {
  res.json({ rows: listStaffStock(), log: staffStockLog(intParam(req.query.log, 50, 2000)) });
});

// The employee counts our stock now (the warehouse count below): his own stock list is the team's to change.
const teamOnly = (res: express.Response) => {
  if (roleOf(res) !== "staff") return false;
  res.status(403).json({ error: "هالشي للإدارة بس" });
  return true;
};

dashboardApi.put("/staff/stock", (req, res) => {
  if (teamOnly(res)) return;
  const error = setStaffStock(req.body ?? {}, roleOf(res));
  if (error) {
    res.status(400).json({ error });
    return;
  }
  res.json({ ok: true });
});

dashboardApi.post("/staff/stock/remove", (req, res) => {
  if (teamOnly(res)) return;
  const error = removeStaffStock(req.body ?? {}, roleOf(res));
  if (error) {
    res.status(400).json({ error });
    return;
  }
  res.json({ ok: true });
});

// --- The Libya warehouse's daily work (src/warehouse.ts): packing, exchanges, new goods and returns with no order ---
const who = (res: express.Response) => (roleOf(res) === "staff" ? "موظف ليبيا" : "الإدارة");
const sendResult = (res: express.Response, done: unknown) => {
  if (typeof done === "string") res.status(400).json({ error: done });
  else res.json(done === true ? { ok: true } : done);
};
dashboardApi.get("/staff/packing", (_req, res) => res.json(packingList()));
dashboardApi.post("/staff/packing/:id/packed", (req, res) => {
  const done = markPacked(Number(req.params.id), who(res));
  if (done === true) log("dashboard", `order #${req.params.id} packed by ${roleOf(res)}`);
  sendResult(res, done);
});
dashboardApi.post("/staff/packing/:id/unpack", (req, res) => sendResult(res, unmarkPacked(Number(req.params.id)) || "الطلب مو موجود"));
dashboardApi.post("/staff/packing/:id/issue", (req, res) => {
  const text = String(req.body?.text ?? "");
  const done = reportPackIssue(Number(req.params.id), text);
  if (done === true) {
    log("dashboard", `order #${req.params.id}: packing problem from ${roleOf(res)}: ${text.slice(0, 200)}`);
    void notify("staff", `📦 <b>مشكلة بتجهيز الطلب #${Number(req.params.id)}</b> (${who(res)}):\n${esc(text.trim().slice(0, 300))}`);
  }
  sendResult(res, done);
});
dashboardApi.get("/staff/exchanges", (_req, res) => res.json(exchangesAwaiting()));
dashboardApi.post("/staff/exchanges/:id/receive", (req, res) => {
  const done = receiveExchange(Number(req.params.id), who(res));
  if (typeof done === "object") log("dashboard", `exchange order #${req.params.id}: old pieces received (${done.pieces}) by ${roleOf(res)}`);
  sendResult(res, done);
});
dashboardApi.get("/staff/receipts", (req, res) => res.json(listReceipts(intParam(req.query.limit, 30, 200))));
dashboardApi.post("/staff/receipts", (req, res) => {
  const saved = submitReceipt(req.body, who(res));
  if (typeof saved === "object") {
    const pieces = saved.items.reduce((n, i) => n + i.quantity, 0);
    log("dashboard", `receipt #${saved.id} (${saved.kind}) by ${roleOf(res)}: ${pieces} pieces`);
    const lines = saved.items.map((i) => `• ${esc(i.product)} · ${esc(i.color)} · ${esc(i.size)} × ${i.quantity}`).join("\n");
    void notify(
      "staff",
      `${saved.kind === "incoming" ? "📥 <b>بضاعة جديدة وصلت</b>" : "↩️ <b>راجع بدون طلب</b>"} (${pieces} قطعة، ${who(res)}):\n${lines}${saved.note ? `\n«${esc(saved.note)}»` : ""}\nوافقوا عليها من صفحة المخزون لتنضاف.`,
    );
  }
  sendResult(res, saved);
});
dashboardApi.post("/stock/receipts/:id/approve", (req, res) => {
  const done = approveReceipt(Number(req.params.id), who(res));
  if (typeof done === "object") log("dashboard", `receipt #${req.params.id} approved: ${done.pieces} pieces added`);
  sendResult(res, done);
});
dashboardApi.post("/stock/receipts/:id/reject", (req, res) => {
  const done = rejectReceipt(Number(req.params.id), String(req.body?.reason ?? ""));
  if (done === true) log("dashboard", `receipt #${req.params.id} rejected`);
  sendResult(res, done);
});

// --- The Libya warehouse count (src/stockCount.ts) ------------------------------------------------------------
// His side (under /staff): the list to count, with no numbers, and sending it.
dashboardApi.get("/staff/count", (_req, res) => {
  res.json({ sheet: countSheet(), last: countStatus(), models: countStatuses() });
});

dashboardApi.post("/staff/count", (req, res) => {
  const saved = submitCount(req.body ?? {}, roleOf(res));
  if (typeof saved === "string") {
    res.status(400).json({ error: saved });
    return;
  }
  log("dashboard", `Libya warehouse count ${saved.id} sent by ${roleOf(res)}`);
  res.json({ ok: true, id: saved.id });
});

// A photo for the count, saved as soon as he takes it (the count and its notes then name it).
dashboardApi.post("/staff/count/photo", (req, res) => {
  const saved = uploadCountPhoto(req.body ?? {});
  if (typeof saved === "string") {
    res.status(400).json({ error: saved });
    return;
  }
  res.json(saved);
});

// His count photos, shown back on his phone (he can't open the team's /media).
dashboardApi.get("/staff/count/photo/:file", (req, res) => {
  const full = countPhotoPath(`media/${req.params.file}`);
  if (!full) {
    res.status(404).end();
    return;
  }
  res.sendFile(full, { maxAge: "7d" });
});

// A note added to the count waiting for the team.
dashboardApi.post("/staff/count/note", (req, res) => {
  const saved = addCountNote(req.body ?? {}, roleOf(res));
  if (typeof saved === "string") {
    res.status(400).json({ error: saved });
    return;
  }
  log("dashboard", `note added to the Libya warehouse count by ${roleOf(res)}`);
  res.json(saved);
});

// The team's side (outside /staff, so the employee gets 403): the counts with the system's numbers, approve, reject.
dashboardApi.get("/stock-counts", (req, res) => {
  // On the shelf by the system now (as a count compares it): available + pieces of orders still on the shelf.
  const held = onShelfHeld();
  const current = new Map(listStock().map((r) => [`${r.product}|${r.color}|${r.size}`, r.quantity + (held.get(`${r.product}|${r.color}|${r.size}`) ?? 0)]));
  res.json(
    listCounts(intParam(req.query.limit, 30, 100)).map((c) => ({
      ...c,
      cells: c.cells.map((cell) => ({ ...cell, now: current.get(`${cell.product}|${cell.color}|${cell.size}`) ?? null })),
    })),
  );
});

dashboardApi.post("/stock-counts/:id/approve", (req, res) => {
  const done = approveCount(Number(req.params.id));
  if (typeof done === "string") {
    res.status(400).json({ error: done });
    return;
  }
  log("dashboard", `Libya warehouse count ${req.params.id} approved: ${done.changed} cells changed`);
  res.json(done);
});

dashboardApi.post("/stock-counts/:id/reject", (req, res) => {
  const done = rejectCount(Number(req.params.id), req.body?.reason);
  if (typeof done === "string") {
    res.status(400).json({ error: done });
    return;
  }
  log("dashboard", `Libya warehouse count ${req.params.id} rejected`);
  res.json({ ok: true });
});
