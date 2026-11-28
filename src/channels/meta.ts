// Messenger (the Facebook page) and Instagram, straight from Meta: Messenger Platform and Instagram Messaging
// with Facebook Login, both sent through the page. The conversation itself (waiting for more messages, the AI's
// reply, team pauses, orders) is the same as WhatsApp's (whatsapp.ts): this file turns Meta's webhooks into
// customer and team messages, and sends.
// Customers are "fb:<PSID>" (Messenger) and "ig:<IGSID>" (Instagram).
import crypto from "node:crypto";
import { config } from "../config.js";
import { log } from "../scheduler.js";
import { db, getSetting, saveContact, setSetting } from "../store.js";
import { notifyError } from "../telegram.js";
import { adProductById, receiveCustomerMessage, receiveStaffMessage, type MediaJob } from "./whatsapp.js";

export const isMetaCustomer = (customer: string) => customer.startsWith("fb:") || customer.startsWith("ig:");

// --- Webhook payload (only the fields we use) ---

type Referral = { source?: string; type?: string; ref?: string; ad_id?: string; ads_context_data?: { ad_title?: string; post_id?: string } };

type Attachment = {
  type?: string; // image | video | audio | file | sticker | share | story_mention | ig_reel | reel | location | fallback | template
  payload?: { url?: string; title?: string; sticker_id?: number; coordinates?: { lat?: number; long?: number } };
};

type MetaEvent = {
  sender?: { id?: string };
  recipient?: { id?: string };
  timestamp?: number;
  message?: {
    mid?: string;
    text?: string;
    is_echo?: boolean;
    app_id?: number | string;
    is_deleted?: boolean;
    is_unsupported?: boolean;
    attachments?: Attachment[];
    quick_reply?: { payload?: string };
    reply_to?: { mid?: string; story?: { url?: string; id?: string } };
    referral?: Referral;
  };
  postback?: { mid?: string; title?: string; payload?: string; referral?: Referral };
  reaction?: { mid?: string; action?: "react" | "unreact"; emoji?: string; reaction?: string };
  referral?: Referral;
};

type MetaPayload = { object?: string; entry?: { id?: string; time?: number; messaging?: MetaEvent[] }[] };

// X-Hub-Signature-256 = "sha256=" + HMAC_SHA256(app secret, raw body)
// Instagram Login deliveries are signed with the Instagram app secret, the others with the app secret.
export function validMetaSignature(body: Buffer, signature: string | undefined): boolean {
  if (!signature) return false;
  const a = Buffer.from(signature);
  return [config.meta.appSecret, config.meta.igAppSecret].some((secret) => {
    if (!secret) return false;
    const b = Buffer.from("sha256=" + crypto.createHmac("sha256", secret).update(body).digest("hex"));
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  });
}

// Our Instagram account's ids (Instagram Login may name it by another id than the page's view of it).
const ourInstagramIds = new Set([config.meta.instagramId]);

export function handleMetaWebhook(payload: MetaPayload) {
  const prefix = payload.object === "page" ? "fb:" : payload.object === "instagram" ? "ig:" : undefined;
  if (!prefix) return;
  for (const entry of payload.entry ?? []) {
    if (prefix === "ig:" && entry.id) ourInstagramIds.add(entry.id);
    for (const event of entry.messaging ?? []) {
      try {
        const ours = prefix === "fb:" ? event.sender?.id === config.meta.pageId : ourInstagramIds.has(event.sender?.id ?? "");
        if (event.message?.is_echo || ours) onEcho(prefix, event);
        else if (event.sender?.id) onCustomerEvent(prefix, event);
      } catch (error) {
        console.error("Meta webhook event failed:", error);
      }
    }
  }
}

function onCustomerEvent(prefix: string, event: MetaEvent) {
  const customer = prefix + event.sender!.id!;
  const createdAt = event.timestamp ?? Date.now();
  void ensureProfile(customer);

  if (event.reaction) {
    const { mid, action, emoji, reaction } = event.reaction;
    if (action === "unreact" || !mid) return;
    receiveCustomerMessage({
      customer,
      id: `react-${mid}-${createdAt}`,
      text: "",
      createdAt,
      reaction: { emoji: emoji || reaction, messageId: mid },
    });
    return;
  }

  if (event.postback) {
    const { mid, title, payload } = event.postback;
    const ad = adOf(customer, event.postback.referral ?? event.referral);
    receiveCustomerMessage({
      customer,
      id: mid ?? `postback-${event.sender!.id}-${createdAt}`,
      text: adNote(ad) + (title || payload || "[tapped a button]"),
      createdAt,
      isText: true,
      adId: ad?.ad_id,
    });
    return;
  }

  const message = event.message;
  if (!message && fromAd(event.referral)) {
    pendingAds.set(customer, { referral: event.referral, at: Date.now() });
    log(`wa:${customer}`, `tapped the ad ${event.referral.ad_id ?? ""} «${event.referral.ads_context_data?.ad_title ?? ""}»`);
    return;
  }
  if (!message?.mid || message.is_deleted) return;
  if (message.is_unsupported && !message.text) {
    receiveCustomerMessage({ customer, id: message.mid, text: "[sent a message type we can't read]", createdAt });
    return;
  }

  const ad = adOf(customer, message.referral ?? event.referral);
  const prefixText = adNote(ad) + (message.reply_to?.story ? "[replied to our story] " : "");
  const attachments = message.attachments ?? [];
  if (!attachments.length) {
    receiveCustomerMessage({ customer, id: message.mid, text: prefixText + (message.text?.trim() || "[empty message]"), createdAt, isText: true, adId: ad?.ad_id });
    return;
  }
  // One row per attachment (a photo each, so the AI sees them); the text goes with the first.
  attachments.forEach((attachment, n) => {
    const caption = n === 0 ? message.text?.trim() : undefined;
    const media = mediaJob(attachment, caption);
    receiveCustomerMessage({
      customer,
      id: n === 0 ? message.mid! : `${message.mid}#${n}`,
      text: (n === 0 ? prefixText : "") + describeAttachment(attachment, caption),
      createdAt,
      media,
      adId: n === 0 ? ad?.ad_id : undefined,
    });
  });
}

// Instagram's echo carries another id than the one our send got back ("new_ig_dm_item:…" vs "ig_mid_item:…", both
// base64 in Meta's own way); the message's number inside them is the same.
function igMessageNumbers(mid: string): string[] {
  const found = new Set<string>();
  for (const s of [mid, mid.replace(/Z[A-D]/g, "")])
    for (let offset = 0; offset < 4; offset++)
      for (const m of Buffer.from(s.slice(offset), "base64").toString("latin1").matchAll(/\d{25,}/g)) found.add(m[0]);
  return [...found];
}
const recentSent = db.prepare("SELECT wamid FROM messages WHERE customer = ? AND role = 'business' AND wamid IS NOT NULL AND created_at > ?");
function sentByUs(customer: string, mid: string): boolean {
  const numbers = igMessageNumbers(mid);
  if (!numbers.length) return false;
  // The thread's number is in every message of the chat: the same message has the same numbers, all of them.
  const same = (other: string[]) => other.length === numbers.length && other.every((n) => numbers.includes(n));
  return (recentSent.all(customer, Date.now() - 30 * 60_000) as { wamid: string }[]).some((r) => same(igMessageNumbers(r.wamid)));
}

// Our own sends come back as echoes too. Messenger says which app sent it; Instagram doesn't, so an echo whose id
// we haven't saved a few seconds later was written by a person (Business Suite, the Instagram app).
function onEcho(prefix: string, event: MetaEvent) {
  const message = event.message;
  const recipient = event.recipient?.id;
  if (!message?.mid || !recipient || message.is_deleted) return;
  if (config.meta.appId && message.app_id !== undefined && String(message.app_id) === config.meta.appId) return;
  const customer = prefix + recipient;
  const createdAt = event.timestamp ?? Date.now();
  const text = (message.attachments ?? []).length
    ? (message.attachments ?? []).map((a, n) => describeAttachment(a, n === 0 ? message.text?.trim() : undefined)).join("\n")
    : message.text?.trim() || "[empty message]";
  setTimeout(() => {
    if (db.prepare("SELECT 1 FROM messages WHERE wamid = ?").get(message.mid!)) return;
    if (prefix === "ig:" && sentByUs(customer, message.mid!)) return;
    receiveStaffMessage({ customer, id: message.mid!, text, createdAt, from: prefix === "fb:" ? "Messenger" : "Instagram" });
  }, 5000);
}

const fromAd = (r: Referral | undefined): r is Referral => Boolean(r && (r.source === "ADS" || r.ads_context_data || r.ad_id));
function adNote(referral: Referral | undefined): string {
  if (!fromAd(referral)) return "";
  const title = referral.ads_context_data?.ad_title?.trim();
  const product = referral.ad_id ? adProductById(referral.ad_id) : undefined;
  const known = product ? ` (this ad is for: ${product}; the customer wants this product)` : "";
  return `[from the ad${title ? `: «${title}»` : ""}${known}] `;
}

// A customer with a chat already open who taps an ad: Meta sends the ad on its own (a "referral" event), then their
// message. Kept a while so that message carries the ad, as on WhatsApp.
const pendingAds = new Map<string, { referral: Referral; at: number }>();
function adOf(customer: string, referral: Referral | undefined): Referral | undefined {
  if (fromAd(referral)) {
    pendingAds.delete(customer);
    return referral;
  }
  const kept = pendingAds.get(customer);
  pendingAds.delete(customer);
  return kept && Date.now() - kept.at < 30 * 60_000 ? kept.referral : undefined;
}

function describeAttachment(a: Attachment, caption?: string): string {
  const url = a.payload?.url;
  const label = (() => {
    switch (a.type) {
      case "image":
        return a.payload?.sticker_id ? "[sent a sticker]" : "[sent a photo]";
      case "video":
        return "[sent a video]";
      case "audio":
        return "[voice note]";
      case "file":
        return "[sent a document]";
      case "sticker":
        return "[sent a sticker]";
      case "story_mention":
        return "[mentioned us in their story]";
      case "share":
      case "ig_reel":
      case "reel":
      case "ig_post":
        return `[shared a post${url ? `: ${url}` : ""}]`;
      case "location": {
        const c = a.payload?.coordinates;
        return c?.lat !== undefined && c.long !== undefined ? `[sent a location: https://maps.google.com/?q=${c.lat},${c.long}]` : "[sent a location]";
      }
      case "fallback":
        return url ? `[sent a link: ${url}]` : "[sent a link]";
      default:
        return `[sent a ${a.type ?? "message"}]`;
    }
  })();
  return caption ? `${label} ${caption}` : label;
}

// Photos and voice notes are downloaded right away: Meta's links expire.
function mediaJob(a: Attachment, caption?: string): MediaJob | undefined {
  const url = a.payload?.url;
  if (!url) return undefined;
  const type = a.payload?.sticker_id ? "sticker" : a.type === "image" ? "image" : a.type === "audio" ? "audio" : a.type === "video" ? "video" : a.type === "file" ? "document" : undefined;
  if (!type) return undefined;
  return {
    type,
    caption,
    download: async () => {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`download failed: ${res.status}`);
      return { data: Buffer.from(await res.arrayBuffer()), mime: res.headers.get("content-type")?.split(";")[0] ?? "application/octet-stream" };
    },
  };
}

// --- Graph API ---

async function graph<T>(method: "GET" | "POST", path: string, body?: unknown, token?: string): Promise<T> {
  const res = await fetch(`${config.meta.graphUrl}/${path}`, {
    method,
    headers: { Authorization: `Bearer ${token ?? (await pageToken())}`, ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = (await res.json().catch(() => ({}))) as T & { error?: { message?: string; code?: number } };
  if (!res.ok || data.error) throw new Error(`Meta ${res.status}: ${data.error?.message ?? "request failed"}${data.error?.code ? ` (${data.error.code})` : ""}`);
  return data;
}

// The page's own token, read with the system user's token (which may already be the page token).
let pageTokenPromise: Promise<string> | undefined;
function pageToken(): Promise<string> {
  pageTokenPromise ??= graph<{ access_token?: string }>("GET", `${config.meta.pageId}?fields=access_token`, undefined, config.meta.accessToken)
    .then((d) => d.access_token || config.meta.accessToken)
    .catch((error) => {
      log("meta", `page token not read, using META_ACCESS_TOKEN as it is: ${error instanceof Error ? error.message : String(error)}`);
      return config.meta.accessToken;
    });
  return pageTokenPromise;
}

// --- Instagram Login (graph.instagram.com) ---

const useInstagramLogin = () => Boolean(config.meta.igToken);

// The account token lasts 60 days and is renewed with itself; the renewed one is kept in the settings.
const IG_TOKEN = "meta_ig_token";
const IG_TOKEN_AT = "meta_ig_token_at";
function igToken(): string {
  const saved = getSetting(IG_TOKEN);
  // A new token set on the server wins over an older renewed one.
  return saved && getSetting("meta_ig_token_from") === config.meta.igToken ? saved : config.meta.igToken;
}

async function igGraph<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${config.meta.igGraphUrl}/${path}`, {
    method,
    headers: { Authorization: `Bearer ${igToken()}`, ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = (await res.json().catch(() => ({}))) as T & { error?: { message?: string; code?: number } };
  if (!res.ok || data.error) throw new Error(`Instagram ${res.status}: ${data.error?.message ?? "request failed"}${data.error?.code ? ` (${data.error.code})` : ""}`);
  return data;
}

async function renewIgToken() {
  const at = Number(getSetting(IG_TOKEN_AT) ?? 0);
  if (getSetting("meta_ig_token_from") === config.meta.igToken && Date.now() - at < 7 * 24 * 3600_000) return;
  try {
    const host = new URL(config.meta.igGraphUrl).origin;
    const res = await fetch(`${host}/refresh_access_token?grant_type=ig_refresh_token&access_token=${encodeURIComponent(igToken())}`);
    const data = (await res.json().catch(() => ({}))) as { access_token?: string; error?: { message?: string } };
    if (!data.access_token) throw new Error(data.error?.message ?? `HTTP ${res.status}`);
    setSetting(IG_TOKEN, data.access_token);
    setSetting("meta_ig_token_from", config.meta.igToken);
    setSetting(IG_TOKEN_AT, String(Date.now()));
    log("meta", "Instagram token renewed for 60 days");
  } catch (error) {
    const text = error instanceof Error ? error.message : String(error);
    log("meta", `Instagram token not renewed (tried again tomorrow): ${text}`);
  }
}

async function startInstagramLogin() {
  try {
    const me = await igGraph<{ user_id?: string; id?: string; username?: string }>("GET", "me?fields=user_id,username");
    for (const id of [me.user_id, me.id]) if (id) ourInstagramIds.add(id);
    await igGraph("POST", `me/subscribed_apps?subscribed_fields=messages,messaging_postbacks,message_reactions`);
    log("meta", `Instagram @${me.username} subscribed (Instagram Login)`);
  } catch (error) {
    const text = error instanceof Error ? error.message : String(error);
    log("meta", `could not subscribe Instagram: ${text}`);
    notifyError("ربط إنستغرام", text);
  }
  await renewIgToken();
  setInterval(() => void renewIgToken(), 24 * 3600_000).unref();
}

// At startup: the page sends its Messenger and Instagram messages to our app.
export async function startMeta() {
  if (!config.meta.enabled) return;
  try {
    await graph("POST", `${config.meta.pageId}/subscribed_apps`, {
      subscribed_fields: ["messages", "messaging_postbacks", "message_echoes", "message_reactions"],
    });
    log("meta", "page subscribed to the app (Messenger + Instagram messages)");
  } catch (error) {
    const text = error instanceof Error ? error.message : String(error);
    log("meta", `could not subscribe the page: ${text}`);
    notifyError("ربط ماسنجر وإنستغرام", text);
  }
  if (useInstagramLogin()) await startInstagramLogin();
}

// The customer's name (and Instagram username), once.
const profiled = new Set<string>();
async function ensureProfile(customer: string) {
  if (profiled.has(customer) || !config.meta.enabled) return;
  profiled.add(customer);
  if (db.prepare("SELECT 1 FROM customers WHERE customer = ? AND wa_name <> ''").get(customer)) return;
  const id = customer.slice(3);
  try {
    if (customer.startsWith("ig:")) {
      const fields = `${id}?fields=name,username`;
      const p = useInstagramLogin() ? await igGraph<{ name?: string; username?: string }>("GET", fields) : await graph<{ name?: string; username?: string }>("GET", fields);
      saveContact(customer, p.name ?? "", p.username ?? "");
    } else {
      // The profile itself needs a permission of its own; the chat's participants give the name with ours.
      const p = await graph<{ first_name?: string; last_name?: string }>("GET", `${id}?fields=first_name,last_name`).catch(async () => {
        const c = await graph<{ data?: { participants?: { data?: { id?: string; name?: string }[] } }[] }>(
          "GET",
          `${config.meta.pageId}/conversations?platform=messenger&user_id=${id}&fields=participants`,
        );
        return { first_name: c.data?.[0]?.participants?.data?.find((x) => x.id === id)?.name, last_name: undefined };
      });
      saveContact(customer, [p.first_name, p.last_name].filter(Boolean).join(" "));
    }
  } catch (error) {
    log(`wa:${customer}`, `profile not read: ${error instanceof Error ? error.message : String(error)}`);
  }
}

// --- Sending ---

// Messenger shows 2000 characters per message, Instagram 1000 bytes (about 500 Arabic letters).
function fits(customer: string, text: string): boolean {
  return customer.startsWith("ig:") ? Buffer.byteLength(text) <= 1000 : text.length <= 2000;
}

function chunks(customer: string, text: string): string[] {
  const out: string[] = [];
  let current = "";
  for (const line of text.split("\n")) {
    const next = current ? `${current}\n${line}` : line;
    if (fits(customer, next)) {
      current = next;
      continue;
    }
    if (current) out.push(current);
    current = line;
    // A single line too long: cut it by words.
    while (!fits(customer, current)) {
      let cut = current.length;
      while (cut > 1 && !fits(customer, current.slice(0, cut))) cut--;
      const space = current.lastIndexOf(" ", cut);
      if (space > cut / 2) cut = space;
      out.push(current.slice(0, cut));
      current = current.slice(cut).trimStart();
    }
  }
  if (current) out.push(current);
  return out;
}

async function send(customer: string, message: Record<string, unknown>): Promise<string | undefined> {
  if (customer.startsWith("ig:") && useInstagramLogin()) {
    const data = await igGraph<{ message_id?: string }>("POST", "me/messages", { recipient: { id: customer.slice(3) }, message });
    return data.message_id;
  }
  const data = await graph<{ message_id?: string }>("POST", `${config.meta.pageId}/messages`, {
    recipient: { id: customer.slice(3) },
    messaging_type: "RESPONSE",
    message,
  });
  return data.message_id;
}

// Plain text: Messenger and Instagram don't show WhatsApp's *bold*.
export async function metaSendText(customer: string, body: string): Promise<string | undefined> {
  let id: string | undefined;
  for (const part of chunks(customer, body.replace(/\*([^*\n]+)\*/g, "$1"))) id = await send(customer, { text: part });
  return id;
}

export function metaSendImage(customer: string, url: string): Promise<string | undefined> {
  return send(customer, { attachment: { type: "image", payload: { url, is_reusable: true } } });
}

// Seen and "typing…" while the AI thinks. Optional: errors are ignored.
export async function metaTyping(customer: string) {
  for (const action of ["mark_seen", "typing_on"]) {
    const body = { recipient: { id: customer.slice(3) }, sender_action: action };
    await (customer.startsWith("ig:") && useInstagramLogin() ? igGraph("POST", "me/messages", body) : graph("POST", `${config.meta.pageId}/messages`, body)).catch(() => undefined);
  }
}
