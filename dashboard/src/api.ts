// Typed calls to the agent server's /dashboard/api.
const BASE = "/dashboard/api";
// Conversations per page in the inbox list.
export const PAGE = 200;

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(BASE + path, {
    ...init,
    credentials: "same-origin",
    headers: { "Content-Type": "application/json", ...init.headers },
  });
  const data = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) throw new ApiError(res.status, data.error ?? `HTTP ${res.status}`);
  return data as T;
}

const post = <T>(path: string, body?: unknown) => request<T>(path, { method: "POST", body: JSON.stringify(body ?? {}) });

// --- Types (match src/dashboard on the server) -------------------------------------

// Who is logged in: the team (everything) or the Libya employee (his page only).
export type Role = "admin" | "staff";

// The Libya employee's cash log (Libyan dinars) and his own stock (src/staff.ts).
// undoes: the line this correction cancels; undoneBy: the correction that cancelled this line.
export type Account = "cash" | "bank";
export const ACCOUNT_NAME: Record<Account, string> = { cash: "الصندوق", bank: "البنك" };
export type CashRow = {
  id: number;
  account: Account; // his cash box or his bank account
  direction: "in" | "out";
  amount: number;
  kind: string;
  statement: string; // البيان: what the money was for (empty on lines from before it existed)
  note: string;
  byRole: Role;
  at: number;
  undoes: number | null;
  undoneBy: number | null;
  pair: number | null; // money moved between box and bank: the other side's line
};
type Kinds = { in: string[]; out: string[] };
// moveKinds: the kinds of money moved between his box and his bank (neither money in nor out).
export type StaffCash = { balances: Record<Account, number>; kinds: Record<Account, Kinds>; moveKinds: string[]; rows: CashRow[] };
export type StaffStockRow = { product: string; color: string; size: string; quantity: number; updatedAt: number };
export type StaffStockLogRow = {
  id: number;
  product: string;
  color: string;
  size: string;
  before: number | null;
  after: number | null;
  byRole: Role;
  at: number;
  reason: string; // "opening": the opening count
};
// The opening count (جرد افتتاحي): the cash line of kind OPENING still in force, and the stock as counted.
export const OPENING = "رصيد افتتاحي";
export type OpeningItem = { product: string; color: string; size: string; quantity: number };
// The Libya warehouse count (src/stockCount.ts). His sheet has no numbers; the team's report has them.
export type CountSheetColor = { color: string; photos: string[]; sizes: string[] };
export type CountSheetProduct = { product: string; about: string; colors: CountSheetColor[] };
// A note of his: on one color (product and color) or the whole count (both ''); late: added after he sent the count.
export type CountNote = { text: string; product: string; color: string; photos: string[]; at: number; late?: boolean };
export type CountStatus = {
  id: number;
  at: number;
  status: "pending" | "approved" | "rejected";
  decidedAt: number | null;
  reason: string;
  notes: CountNote[];
  note: string;
} | null;
export type CountEntry = { product: string; color: string; size: string; counted: number | null };
export type CountExtra = { product: string; color: string; size: string; quantity: number | null; photos?: string[] };
export type StockCountReport = {
  id: number;
  at: number;
  byRole: Role;
  status: "pending" | "approved" | "rejected";
  cells: { product: string; color: string; size: string; system: number; counted: number | null; now: number | null }[];
  extras: CountExtra[];
  note: string; // counts sent before notes: the one note and its photos
  photos: string[];
  notes: CountNote[];
  decidedAt: number | null;
  reason: string;
};
export type StaffOpening = { cash: CashRow | null; bank: CashRow | null; stock: { at: number; byRole: Role; items: OpeningItem[] } | null };

export type Totals = {
  conversations: number;
  newCustomers: number;
  customerMessages: number;
  staffMessages: number;
  aiReplies: number;
  handoffs: number;
  orders: number;
  teamOrders?: number;
  errors: number;
  aiConversations: number;
  aiOnlyConversations: number;
  costUsd: number;
  tokens: { prompt: number; cached: number; completion: number; reasoning: number };
  latency: { avgMs: number; p50Ms: number; p90Ms: number };
};

export type DailyRow = {
  day: string;
  conversations: number;
  customerMessages: number;
  staffMessages: number;
  aiReplies: number;
  handoffs: number;
  orders: number;
  errors: number;
  costUsd: number;
};

export type AiCallRow = { customer: string; channel: string; action: "reply" | "handoff" | "error"; reason: string | null; at: number };

export type FunnelDay = { day: string; chats: number; beforePrice: number; afterPrice: number; booking: number; ordered: number };

// Local dates (YYYY-MM-DD, both included) and optionally only some hours of each day (hourTo excluded, 0 = midnight).
export type OverviewQuery = { from: string; to: string; hourFrom?: number; hourTo?: number };

export type Overview = {
  range: { from: number; to: number; hourFrom?: number; hourTo?: number };
  funnel: FunnelDay[];
  funnelTotal: FunnelDay;
  previousFunnelTotal: FunnelDay;
  period: Totals;
  // The same numbers for the period just before (same length, same hours).
  previous: Totals;
  daily: DailyRow[];
  hourly: { hour: number; customerMessages: number }[];
  recentHandoffs: AiCallRow[];
};

export type ConversationFilter = "all" | "unanswered" | "ai" | "paused" | "handoff";

export type Channel = "whatsapp" | "messenger" | "instagram" | "chatwoot";
export const CHANNEL_LABEL: Record<Channel, string> = { whatsapp: "واتساب", messenger: "ماسنجر", instagram: "إنستغرام", chatwoot: "Instagram / Messenger" };
export function channelOf(customer: string): Channel {
  if (customer.startsWith("fb:")) return "messenger";
  if (customer.startsWith("ig:")) return "instagram";
  if (customer.startsWith("cw:")) return "chatwoot";
  return "whatsapp";
}

export type ConversationSummary = {
  customer: string;
  // The WhatsApp / Facebook / Instagram profile name.
  name: string;
  total: number;
  lastAt: number;
  lastText: string;
  lastSource: "customer" | "ai" | "staff";
  pausedUntil: number | null;
  pauseReason: string | null;
  // Which product they're about: from their orders, the ad they came from, or their own words (empty: not known).
  interest?: ("fur" | "set")[];
  // Messenger chats read from Chatwoot: its status (pending = the assistant has it, open = the team), unread count
  // and where to open it there.
  status?: "open" | "pending" | "resolved" | "snoozed";
  unread?: number;
  url?: string;
};

export type InboxChannel = "whatsapp" | "messenger" | "instagram";
export type MessengerConversation = {
  name: string;
  status: "open" | "pending" | "resolved" | "snoozed";
  url: string;
  messages: Message[]; // mediaFile here is Chatwoot's own link
};

export type Message = {
  id: number;
  role: "customer" | "business";
  source: "customer" | "ai" | "staff";
  text: string;
  at: number;
  history: number;
  mediaType: "image" | "audio" | "video" | "document" | "sticker" | null;
  mediaFile: string | null; // "media/x.jpg" or "catalog/x.jpg"
};

export type OrderStatus = "new" | "confirmed" | "delivered" | "cancelled";
// product: which product (empty on orders saved before there could be several).
export type OrderItem = { product?: string; color: string; size: string; quantity: number };
export type Order = {
  id: number;
  customer: string;
  channel: Channel;
  name: string;
  phone: string;
  city: string;
  address: string;
  items: OrderItem[];
  total: string;
  notes: string;
  // How the customer pays (empty on orders from before it was asked).
  payment?: Payment | "";
  status: OrderStatus;
  source?: "ai" | "team";
  // The Darb Assabil shipment made from it.
  darbRef?: string | null;
  darbStatus?: string | null;
  darbAt?: number | null;
  // From Darb's copy (synced every 15 minutes): the latest event, and the money.
  // The first number ("SH2457684"); darbRef becomes the branch's number once the branch takes the shipment.
  darbSh?: string | null;
  darbEvent?: string | null;
  darbEventAt?: number | null;
  darbPaidAt?: number | null;
  darbAmount?: number | null;
  // Who delivers it (once the courier took it), the courier's latest note and the day it's delayed to.
  courierName?: string | null;
  courierPhone?: string | null;
  darbNote?: string | null;
  darbNoteAt?: number | null;
  delayedUntil?: number | null;
  acceptedAt?: number | null;
  createdAt: number;
  updatedAt: number;
  // An order still to confirm: when the team last wrote to the customer (or marked it by hand), and when the customer answered since.
  askedAt?: number | null;
  repliedAt?: number | null;
  askedByHand?: number | null;
  // The Libya warehouse: when he packed it (or what's wrong), and an exchange: the earlier order and the pieces
  // coming back from the customer (received when exchangeBackAt is set).
  packedAt?: number | null;
  packedBy?: string;
  packIssue?: string;
  exchangeOf?: number | null;
  exchangeBack?: OrderItem[] | null;
  exchangeBackAt?: number | null;
  stockApplied?: number;
  returnReceivedAt?: number | null;
};

// The warehouse's packing list and exchanges (his phone).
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
  exchangeBack: PackItem[];
  due?: boolean;
};
// New goods, or a return with no order: written by him, approved by the team.
export type Receipt = {
  id: number;
  at: number;
  kind: "incoming" | "return";
  items: { product: string; color: string; size: string; quantity: number }[];
  note: string;
  by: string;
  status: "pending" | "approved" | "rejected";
  decidedAt: number | null;
  reason: string;
};
// The orders to confirm, by where the talk with the customer is.
export type ContactFilter = "untouched" | "waiting" | "replied";

export type Payment = "cash" | "transfer";
export const PAYMENT_LABEL: Record<Payment, string> = { cash: "كاش عند الاستلام", transfer: "تحويل مصرفي" };

// Stock: pieces left per color and size; held = pieces in open orders not sent yet.
export type StockProduct = {
  product: string;
  colors: string[];
  sizes: string[];
  cells: { color: string; size: string; quantity: number; held: number; back?: number; hidden?: boolean }[]; // hidden: sold only to who names it
  details: string; // what the team wrote about it for the assistant (fabric, material…)
  sale: { percent: number | null; label: string } | null; // «تنزيلات 20%»: said with the price, no «before» price
  clearance: { price: number; cells: { color: string; size: string }[] } | null; // pieces on a special price
  updatedAt: number;
};

// One change to a stock cell (the stock page's history).
export type StockMove = {
  id: number;
  at: number;
  product: string;
  color: string;
  size: string;
  delta: number;
  before: number | null;
  after: number | null;
  kind: "manual" | "new-cell" | "removed-cell" | "count" | "order" | "cancel" | "order-edit" | "return" | "incoming";
  reason: string;
  by: string;
  orderId: number | null;
};

// An item of an open order that took no stock (its name fits no product, or that product has no such color/size).
export type UnmatchedItem = { orderId: number; status: string; item: { product?: string; color: string; size: string; quantity: number } };

export type RedirectCandidate = { orderId: number; reference: string; city: string; matches: number };
// Goods on their way back to us (see src/darbRedirect.ts incomingReturns).
export type IncomingReturn = {
  orderId: number;
  customer: string;
  name: string;
  phone: string;
  city: string;
  items: { product: string; color: string; size: string; quantity: number }[];
  orderStatus: string;
  darbStatus: string;
  reference: string;
  lastEvent: string;
  since: number;
  back: boolean;
  awaiting: boolean; // back by Darb, pieces still held until someone presses «استلمت الراجع»
  old: boolean; // back before the button: on the shelf and counted already, its hold is only let go
  receivedAt: number | null;
  receivedBy: string;
  restocked: boolean;
  matches: number;
};
export type RedirectMatch = {
  orderId: number;
  name: string;
  phone: string;
  status: OrderStatus;
  total: number;
  payment: Payment;
  address: string;
  area: string;
  shipment: { reference: string; status: string } | null;
  createdAt: number;
};
export type RedirectView = {
  shipment: { reference: string; sh: string | null; status: string; city: string; area: string };
  pickedUp: boolean;
  areas: string[];
  matches: RedirectMatch[];
};

// Where an order's shipment is at Darb Assabil (the orders page filter).
export type DarbFilter =
  | "unsent"
  | "active"
  | "back"
  | "pending"
  | "booked"
  | "processing"
  | "on-branch"
  | "delayed"
  | "released"
  | "resent"
  | "completed"
  | "returning"
  | "returned"
  | "cancelled"
  | "unpaid"
  | "paid";
// from / to: dashboard dates (YYYY-MM-DD, both included), when the order was made.
export type OrderFilters = { status?: OrderStatus; darb?: DarbFilter; product?: "set" | "fur"; contact?: ContactFilter; payment?: Payment; source?: "ai" | "team"; q?: string; from?: string; to?: string };

export type DarbZone = { city: string; areas: string[] };
export type DarbPreview = {
  zones: DarbZone[];
  guess?: { city: string; area: string };
  previous?: { city: string; area: string } | null;
  notes: string;
  internalNotes: string;
  payment: Payment;
  total: number;
  phone: string;
  lines: { title: string; quantity: number }[];
  // The customer sent a photo or file after our bank details.
  receipt: boolean;
  darbRef: string | null;
};
export type DarbShipment = { city: string; area: string; notes: string; total: number; payment?: Payment | "" };

// A shipment as Darb Assabil has it (copied every 15 minutes), and where its money stands.
export type MoneyStage = "paid" | "at_darb" | "on_way" | "returned" | "cancelled";
export type DarbTracked = {
  id: string;
  reference: string;
  sh: string | null;
  status: string;
  stage: MoneyStage;
  name: string;
  phone: string;
  city: string;
  area: string;
  amount: number;
  shipping: number;
  deliveredAt: number | null;
  paidAt: number | null;
  payoutRef: string | null;
  lastEvent: string;
  lastEventAt: number | null;
  createdAt: number;
  orderId: number | null;
  courierName?: string | null;
  courierPhone?: string | null;
  officeName?: string | null;
  officePhone?: string | null;
  delayedUntil?: number | null;
  note?: string | null;
  noteAt?: number | null;
};
export type DarbTimeline = DarbTracked & { timeline: { type: string; text: string; at: number; note?: string; by?: string }[] };
export type Money = {
  stages: Record<MoneyStage, { count: number; amount: number }>;
  shipping: number;
  payouts: { reference: string | null; at: number; amount: number; count: number }[];
  transfers: { count: number; amount: number };
  wallet: number | null;
  lastSync: number | null;
  shipments: DarbTracked[];
};

// What the team fills in the order form (and what the AI drafts from a chat).
// What the edit did to the shipment at Darb (message: shown to the team; empty when there's nothing to say).
export type DarbEdit = { state: "none" | "internal" | "updated" | "place" | "taken" | "failed"; changed: string[]; message: string };

export type OrderInput = Pick<Order, "name" | "phone" | "city" | "address" | "items" | "total" | "notes" | "payment">;

export type CatalogItem = {
  id: string;
  product?: string;
  name: string;
  description: string;
  file: string;
  mime: string;
  createdAt: number;
};

// URL of a stored photo/voice note (needs the login cookie).
export const mediaUrl = (file: string) => `${BASE}/media/${file}`;
// His count photos ("media/count-….jpg"), through his own route (he can't open /media).
export const countPhotoUrl = (file: string) => `${BASE}/staff/count/photo/${file.replace(/^media\//, "")}`;

export type ConversationDetail = {
  customer: string;
  name: string;
  username: string;
  messages: Message[];
  aiCalls: { action: string; reason: string | null; latencyMs: number; promptTokens: number; completionTokens: number; at: number }[];
  // The customer's orders, newest first.
  orders?: { id: number; status: OrderStatus; createdAt: number; darbStatus: string | null }[];
  pausedUntil: number | null;
  pauseReason: string | null;
  windowOpenUntil: number | null;
};

// A customer who got the order summary and no order came of it.
export type AlmostOrder = {
  customer: string;
  summaryAt: number;
  name: string;
  address: string;
  item: string;
  total: string;
  answered: number;
  lastText: string;
  lastAt: number | null;
  teamWrote: boolean;
};

export type Settings = {
  aiReplies: boolean;
  testNumbers: string[];
  model: string;
  reasoningEffort: string;
  humanPauseHours: number;
  teamPauseMinutes: number;
  debounceMs: number;
  historyLimit: number;
  timezoneOffsetHours: number;
  channels: { whatsapp: string | null; whatsappPhoneNumberId: string | null; chatwoot: boolean; meta: boolean; metaWebhook: string | null; openai: boolean };
  channelReplies: { messenger: boolean; instagram: boolean };
  historySync: { phase?: number; chunk?: number; progress?: number; error?: string; at: number } | null;
};

export type Lesson = {
  id: number;
  customer: string;
  status: "waiting" | "pending" | "approved" | "ignored" | "skipped" | "unanswered" | "merged";
  reason: string;
  question: string;
  answer: string;
  teamReply: string;
  note: string;
  seen: number;
  retest: string;
  asked: string;
  createdAt: number;
  updatedAt: number;
};
export type LessonsView = { pending: Lesson[]; unanswered: Lesson[]; waiting: number; approved: Lesson[]; done: Lesson[] };
export type KnowledgeFile = { name: string; size: number; updatedAt: number };
export type EventRow = { id: number; conversation: string; message: string; at: number };
export type ChatTurn = { role: "customer" | "business"; text: string; image?: string };
export type LeadFilter = "all" | "ordered" | "no_order" | "ad";
export type Lead = {
  customer: string;
  name: string;
  waName: string;
  username: string;
  phone: string;
  city: string;
  firstAt: number;
  lastAt: number;
  lastText: string;
  messages: number;
  fromAd: boolean;
  orders: number;
  lastStatus: OrderStatus | null;
  spent: number;
  stage: "ordered" | "cancelled" | "no_order";
};
export type LeadsQuery = { filter: LeadFilter; q?: string; from?: string; to?: string };
const leadsParams = (q: LeadsQuery) => new URLSearchParams(Object.entries(q).filter((e): e is [string, string] => Boolean(e[1])));

export type Decision =
  | (
      | { action: "reply"; text: string; photos: string[]; confidence?: number }
      | { action: "none"; reason: string }
      | { action: "handoff"; reason: string; messageToCustomer: string; silent?: boolean }
      | {
          action: "order";
          order: { name: string; phone: string; city: string; address: string; items: OrderItem[]; total: string; notes: string };
          messageToCustomer: string;
        }
    ) & {
      usage?: { model: string; promptTokens: number; cachedTokens: number; completionTokens: number; reasoningTokens: number; latencyMs: number };
    };

// --- Calls ------------------------------------------------------------------------------

// Campaigns (src/campaigns.ts): Meta-approved templates to past customers.
export type CampaignTemplate = {
  name: string;
  status: string;
  category: string;
  language: string;
  rejected_reason?: string;
  body: string;
  imageHeader: boolean;
  unsupported: string;
  components: { type: string; format?: string; text?: string; buttons?: { type: string; text?: string }[] }[];
};
export type CampaignTemplateInput = { name: string; language?: string; header?: string; body: string; footer?: string; buttons?: string[] };
export type NumberHealth = { quality: string; limit: string; canSend: string; notes: string[] };
export type CampaignRow = {
  id: number;
  template: string;
  segment: string;
  segmentLabel: string;
  days: number;
  body: string;
  dailyCap: number;
  status: "running" | "paused" | "done" | "stopped";
  note: string;
  createdAt: number;
  counts: Record<string, number>;
  replied: number;
  orders: number;
  sentToday: number;
};
export type CampaignsView = {
  templates: CampaignTemplate[] | { error: string };
  health?: NumberHealth;
  campaigns: CampaignRow[];
  segments: Record<string, string>;
};
export type CampaignInput = { template: string; language: string; segment: string; days: number; dailyCap: number; photo?: string };

// Offer photos by size (src/sizeOffers.ts).
export type OfferModel = { product: string; color: string; price: number; oldPrice?: number };
export type OfferPhoto = { id: number; template: string; file: string; sizes: string[]; models: OfferModel[] };
export type SizeOffer = {
  template: string;
  label: string;
  button: number;
  active: boolean;
  intro: string | null;
  outro: string | null;
  oldPrices: Record<string, number>;
  photos: OfferPhoto[];
  requests: Record<string, number>;
};
export type AdPost = { adId: string; name: string; sizes: string; greeting: string; prefill: string; offer: string };
export type SizeOfferInput = {
  template: string;
  label: string;
  button: number;
  active: boolean;
  intro?: string | null;
  outro?: string | null;
  oldPrices?: Record<string, number>;
};
export type SizeOffersView = { offers: SizeOffer[]; stock: { product: string; color: string; size: string }[] };

export type BlacklistRow = { customer: string; name: string; reason: string; addedAt: number; notifiedAt: number | null };
export type BlacklistCandidate = { customer: string; name: string; phone: string; city: string; reason: string; orderId: number; amount: number; status: string };
export type BlacklistView = { list: BlacklistRow[]; candidates: BlacklistCandidate[]; message: string };

export const api = {
  campaigns: () => request<CampaignsView>("/campaigns"),
  createTemplate: (input: CampaignTemplateInput) => post<{ id: string; status: string }>("/campaigns/templates", input),
  deleteTemplate: (name: string) => request<{ ok: true }>(`/campaigns/templates/${encodeURIComponent(name)}`, { method: "DELETE" }),
  campaignCount: (segment: string, days: number) =>
    request<{ send: number; ads: number }>(`/campaigns/count?segment=${encodeURIComponent(segment)}&days=${days}`),
  audienceUrl: (segment: string, days: number) => `${BASE}/campaigns/audience.csv?segment=${encodeURIComponent(segment)}&days=${days}`,
  campaignTest: (input: { template: string; language: string; photo?: string; to: string }) => post<{ ok: true }>("/campaigns/test", input),
  createCampaign: (input: CampaignInput) => post<{ id: number }>("/campaigns", input),
  campaignAction: (id: number, action: "start" | "pause" | "stop") => post(`/campaigns/${id}/${action}`),
  sizeOffers: () => request<SizeOffersView>("/campaigns/offers"),
  saveSizeOffer: (input: SizeOfferInput) => post<{ ok: true }>("/campaigns/offers", input),
  adPosts: () => request<AdPost[]>("/campaigns/ads"),
  saveAdPost: (input: AdPost & { was?: string }) => post<{ ok: true }>("/campaigns/ads", input),
  deleteAdPost: (adId: string) => request<{ ok: boolean }>(`/campaigns/ads/${encodeURIComponent(adId)}`, { method: "DELETE" }),
  deleteSizeOffer: (template: string) => request<{ ok: true }>(`/campaigns/offers/${encodeURIComponent(template)}`, { method: "DELETE" }),
  addOfferPhoto: (template: string, input: { mime: string; data: string; sizes: string[]; models: OfferModel[] }) =>
    post<OfferPhoto>(`/campaigns/offers/${encodeURIComponent(template)}/photos`, input),
  deleteOfferPhoto: (id: number) => request<{ ok: boolean }>(`/campaigns/offer-photos/${id}`, { method: "DELETE" }),
  blacklist: () => request<BlacklistView>("/blacklist"),
  addBlacklist: (customers: string[], reason: string) => post("/blacklist", { customers, reason }),
  removeBlacklist: (customer: string) => request(`/blacklist/${encodeURIComponent(customer)}`, { method: "DELETE" }),
  sendBlacklist: (customers: string[]) => post<{ sent: string[]; failed: { customer: string; error: string }[] }>("/blacklist/send", { customers }),
  login: (password: string) => post<{ ok: true; role: Role }>("/login", { password }),
  me: () => request<{ role: Role }>("/me"),
  staffCash: (limit = 100) => request<StaffCash>(`/staff/cash?limit=${limit}`),
  undoStaffCash: (id: number) => post<CashRow>(`/staff/cash/${id}/undo`),
  addStaffCash: (line: { account: Account; direction: "in" | "out"; amount: number; kind: string; statement: string; note: string }) =>
    post<CashRow>("/staff/cash", line),
  moveStaffCash: (move: { to: Account; amount: number; note: string }) => post<[CashRow, CashRow]>("/staff/cash/move", move),
  countSheet: () => request<{ sheet: CountSheetProduct[]; last: CountStatus; models: Record<string, NonNullable<CountStatus>> }>("/staff/count"),
  sendCount: (body: { product: string; counts: CountEntry[]; extras: CountExtra[]; notes: Omit<CountNote, "at">[] }) => post<{ ok: true; id: number }>("/staff/count", body),
  uploadCountPhoto: (data: string) => post<{ file: string }>("/staff/count/photo", { data }),
  addCountNote: (note: Omit<CountNote, "at"> & { id: number }) => post<CountNote>("/staff/count/note", note),
  stockCounts: () => request<StockCountReport[]>("/stock-counts"),
  approveCount: (id: number) => post<{ changed: number }>(`/stock-counts/${id}/approve`),
  rejectCount: (id: number, reason: string) => post<{ ok: true }>(`/stock-counts/${id}/reject`, { reason }),
  staffOpening: () => request<StaffOpening>("/staff/opening"),
  setOpeningCash: (amount: number, account: Account) => post<CashRow>("/staff/opening/cash", { amount, account }),
  setOpeningStock: (items: OpeningItem[]) => post<StaffOpening["stock"]>("/staff/opening/stock", { items }),
  staffStock: (log = 50) => request<{ rows: StaffStockRow[]; log: StaffStockLogRow[] }>(`/staff/stock?log=${log}`),
  setStaffStock: (cell: { product: string; color: string; size: string; quantity: number }) =>
    request<{ ok: true }>("/staff/stock", { method: "PUT", body: JSON.stringify(cell) }),
  removeStaffStock: (what: { product: string; color?: string; size?: string }) => post<{ ok: true }>("/staff/stock/remove", what),
  logout: () => post<{ ok: true }>("/logout"),
  overview: (q: OverviewQuery) =>
    request<Overview>(
      `/overview?${new URLSearchParams({ from: q.from, to: q.to, ...(q.hourFrom !== undefined && q.hourTo !== undefined ? { hourFrom: String(q.hourFrom), hourTo: String(q.hourTo) } : {}) })}`,
    ),
  conversations: (filter: ConversationFilter, q: string, limit = PAGE, channel: InboxChannel = "whatsapp") =>
    request<ConversationSummary[]>(`/conversations?filter=${filter}&q=${encodeURIComponent(q)}&limit=${limit}&channel=${channel}`),
  messenger: (id: string) => request<MessengerConversation>(`/messenger/${encodeURIComponent(id)}`),
  conversation: (customer: string) => request<ConversationDetail>(`/conversations/${encodeURIComponent(customer)}`),
  pause: (customer: string, hours?: number) => post(`/conversations/${encodeURIComponent(customer)}/pause`, { hours }),
  answerWaiting: () => post<{ queued: number; withTeam: number }>("/answer-waiting"),
  resume: (customer: string) => post(`/conversations/${encodeURIComponent(customer)}/resume`),
  send: (customer: string, text: string, image?: string) => post(`/conversations/${encodeURIComponent(customer)}/send`, { text, image }),
  learning: () => request<LessonsView>("/learning"),
  approveLesson: (id: number, question: string, answer: string) => post<Lesson>(`/learning/${id}/approve`, { question, answer }),
  ignoreLesson: (id: number) => post(`/learning/${id}/ignore`),
  handoffs: (days: number) => request<(AiCallRow & { id: number; stillWithTeam: boolean })[]>(`/handoffs?days=${days}`),
  events: (q: string) => request<EventRow[]>(`/events?q=${encodeURIComponent(q)}&limit=300`),
  settings: () => request<Settings>("/settings"),
  saveSettings: (patch: Partial<Pick<Settings, "aiReplies" | "testNumbers" | "teamPauseMinutes" | "channelReplies">>) =>
    request<Settings>("/settings", { method: "PUT", body: JSON.stringify(patch) }),
  knowledge: () => request<KnowledgeFile[]>("/knowledge"),
  knowledgeFile: (name: string) => request<{ name: string; body: string }>(`/knowledge/${encodeURIComponent(name)}`),
  saveKnowledge: (name: string, body: string) =>
    request(`/knowledge/${encodeURIComponent(name)}`, { method: "PUT", body: JSON.stringify({ body }) }),
  deleteKnowledge: (name: string) => request(`/knowledge/${encodeURIComponent(name)}`, { method: "DELETE" }),
  stock: () =>
    request<{ products: StockProduct[]; suggestions: { product: string; colors: string[] }[]; unmatched: UnmatchedItem[] }>("/stock"),
  saveStock: (
    product: string,
    cells: { color: string; size: string; quantity: number; base?: number; hidden: boolean }[],
    clearance: { price: number; cells: { color: string; size: string }[] } | undefined,
    reason: string,
  ) =>
    request<{ ok: true; moved: { color: string; size: string; before: number; after: number }[] }>(`/stock/${encodeURIComponent(product)}`, {
      method: "PUT",
      body: JSON.stringify({ cells, clearance, reason }),
    }),
  packing: () => request<PackOrder[]>("/staff/packing"),
  markPacked: (id: number) => post<{ ok: true }>(`/staff/packing/${id}/packed`, {}),
  unmarkPacked: (id: number) => post<{ ok: true }>(`/staff/packing/${id}/unpack`, {}),
  packIssue: (id: number, text: string) => post<{ ok: true }>(`/staff/packing/${id}/issue`, { text }),
  exchanges: () => request<PackOrder[]>("/staff/exchanges"),
  receiveExchange: (id: number) => post<{ pieces: number }>(`/staff/exchanges/${id}/receive`, {}),
  receipts: (limit = 30) => request<Receipt[]>(`/staff/receipts?limit=${limit}`),
  submitReceipt: (r: { kind: Receipt["kind"]; items: Receipt["items"]; note: string }) => post<Receipt>("/staff/receipts", r),
  approveReceipt: (id: number) => post<{ pieces: number }>(`/stock/receipts/${id}/approve`, {}),
  rejectReceipt: (id: number, reason: string) => post<{ ok: true }>(`/stock/receipts/${id}/reject`, { reason }),
  stockMoves: (product?: string, limit = 100) =>
    request<{ moves: StockMove[]; reasons: string[] }>(`/stock/moves?limit=${limit}${product ? `&product=${encodeURIComponent(product)}` : ""}`),
  checkStock: (items: OrderItem[]) => post<{ missing: string[] }>("/stock/check", { items }),
  saveSale: (product: string, percent: number | null, label: string) =>
    request(`/stock/${encodeURIComponent(product)}/sale`, { method: "PUT", body: JSON.stringify({ percent, label }) }),
  renameStock: (product: string, to: string) =>
    request<{ ok: true; orders: number; photos: number }>(`/stock/${encodeURIComponent(product)}/rename`, { method: "POST", body: JSON.stringify({ to }) }),
  deleteStock: (product: string) => request(`/stock/${encodeURIComponent(product)}`, { method: "DELETE" }),
  saveProductDetails: (product: string, details: string) =>
    request(`/stock/${encodeURIComponent(product)}/details`, { method: "PUT", body: JSON.stringify({ details }) }),
  playground: (messages: ChatTurn[], customerType: "new" | "returning" | "order" = "new") =>
    post<Decision>("/playground", { messages, customerType }),
  orders: (f: OrderFilters = {}) =>
    request<{
      counts: Partial<Record<OrderStatus, number>>;
      darbCounts: Record<DarbFilter, number>;
      contactCounts: Record<ContactFilter, number>;
      productCounts: Record<"set" | "fur", number>;
      unsent: number;
      orders: Order[];
      darb: boolean;
      unlinked?: DarbTracked[];
    }>(`/orders?${new URLSearchParams(Object.entries(f).filter((e): e is [string, string] => Boolean(e[1])))}`),
  darbPreview: (id: number) => request<DarbPreview>(`/orders/${id}/darb`),
  darbQuote: (id: number, s: DarbShipment) => post<{ shipping: number; charges: number }>(`/orders/${id}/darb/quote`, s),
  updateDarb: (id: number, s: DarbShipment) => post<{ ok: boolean }>(`/orders/${id}/darb/update`, s),
  sendToDarb: (id: number, s: DarbShipment) => post<{ reference: string; status: string }>(`/orders/${id}/darb`, s),
  linkDarb: (id: number, number: string, force = false) => post<DarbTracked>(`/orders/${id}/darb/link`, { number, force }),
  unlinkDarb: (id: number) => post<{ ok: boolean }>(`/orders/${id}/darb/unlink`),
  darbMatches: (id: number) => request<DarbTracked[]>(`/orders/${id}/darb/matches`),
  // A cancelled or refused shipment given to another order in the same city.
  darbRedirects: () => request<RedirectCandidate[]>("/darb/redirects"),
  incomingReturns: () => request<IncomingReturn[]>("/stock/incoming"),
  receiveReturn: (orderId: number, restock: boolean) => post<{ pieces: number }>(`/stock/returns/${orderId}/receive`, { restock }),
  undoReceiveReturn: (orderId: number) => post<{ ok: true }>(`/stock/returns/${orderId}/undo`),
  staffReturns: () => request<IncomingReturn[]>("/staff/returns"),
  staffReceiveReturn: (orderId: number) => post<{ pieces: number }>(`/staff/returns/${orderId}/receive`),
  almostOrders: () => request<AlmostOrder[]>("/almost-orders"),
  dismissAlmostOrder: (customer: string, summaryAt: number) => post<{ ok: boolean }>("/almost-orders/dismiss", { customer, summaryAt }),
  darbCounts: () => request<{ total: number; byStatus: Record<string, number> }>("/darb/counts"),
  redirectMatches: (id: number) => request<RedirectView>(`/orders/${id}/darb/redirect`),
  redirect: (id: number, body: { to: number; area: string; notes: string; total: number; payment: Payment }) =>
    post<{ ok: boolean; pickedUp: boolean; ownCancelled: string }>(`/orders/${id}/darb/redirect`, body),
  trackDarb: (id: number) => request<DarbTimeline>(`/orders/${id}/darb/track`),
  resendDarb: (id: number, s: DarbShipment) => post<{ id: string; reference: string }>(`/orders/${id}/darb/resend`, s),
  syncDarb: () => post<{ shipments: number; changes: number }>("/darb/sync"),
  money: (from?: number, to?: number) => request<Money>(`/money?${new URLSearchParams({ ...(from && { from: String(from) }), ...(to && { to: String(to) }) })}`),
  createOrder: (order: OrderInput & { customer?: string; status: OrderStatus; message?: string; force?: boolean; exchangeOf?: number; exchangeBack?: OrderItem[] }) =>
    post<{ id: number; messageError?: string }>("/orders", order),
  updateOrder: (id: number, order: OrderInput) => request<{ ok: true; darb?: DarbEdit }>(`/orders/${id}`, { method: "PUT", body: JSON.stringify(order) }),
  ordersExportUrl: (q: { from?: string; to?: string; status?: OrderStatus }) =>
    `${BASE}/orders/export?${new URLSearchParams(Object.entries(q).filter((e): e is [string, string] => Boolean(e[1])))}`,
  sendOrdersSheet: () => post<{ orders: number }>("/orders/export/telegram"),
  leads: (q: LeadsQuery) => request<{ counts: Record<LeadFilter, number>; leads: Lead[] }>(`/leads?${leadsParams(q)}`),
  leadsExportUrl: (q: LeadsQuery) => `${BASE}/leads/export?${leadsParams(q)}`,
  orderDraft: (customer: string) => post<OrderInput>(`/conversations/${encodeURIComponent(customer)}/order-draft`),
  setOrderAsked: (id: number, asked: boolean) => post<{ ok: boolean }>(`/orders/${id}/asked`, { asked }),
  setOrderStatus: (id: number, status: OrderStatus) =>
    request<{ ok: true; held: boolean }>(`/orders/${id}`, { method: "PATCH", body: JSON.stringify({ status }) }),
  catalog: () => request<CatalogItem[]>("/catalog"),
  addPhoto: (photo: { product: string; name: string; description: string; mime: string; data: string }) =>
    post<CatalogItem>("/catalog", photo),
  updatePhoto: (id: string, patch: { product?: string; name?: string; description?: string }) =>
    request<CatalogItem>(`/catalog/${id}`, { method: "PATCH", body: JSON.stringify(patch) }),
  deletePhoto: (id: string) => request(`/catalog/${id}`, { method: "DELETE" }),
  telegram: () => request<TelegramStatus>("/telegram"),
  saveTelegram: (patch: { token?: string; chatId?: string; muted?: NotifyKind[] }) =>
    request<TelegramStatus>("/telegram", { method: "PUT", body: JSON.stringify(patch) }),
  telegramGroups: () => request<TelegramChat[]>("/telegram/groups"),
  telegramTest: () => post<{ ok: true }>("/telegram/test"),
  supervisor: (days: number) => request<SupervisorView>(`/supervisor?days=${days}`),
  saveSupervisor: (patch: Partial<SupervisorSettings>) =>
    request<SupervisorSettings>("/supervisor/settings", { method: "PUT", body: JSON.stringify(patch) }),
  runSupervisor: () => post<{ reviewed: number }>("/supervisor/run"),
  supervisorReport: () => post<{ id: number }>("/supervisor/report"),
  resolveAlert: (id: number) => post(`/supervisor/alerts/${id}/resolve`),
  followUp: () => request<FollowUpView>("/followup"),
  saveFollowUp: (patch: Partial<FollowUpSettings> & { tracking?: { enabled: boolean } }) =>
    request<FollowUpView>("/followup", { method: "PUT", body: JSON.stringify(patch) }),
  playgroundVoice: (audio: string) => post<{ text: string }>("/playground/voice", { audio }),
  playgroundFollowUp: (messages: ChatTurn[], customerType: "new" | "returning" | "order" = "new") =>
    post<{ text?: string; usage?: NonNullable<Decision["usage"]> }>("/playground/followup", { messages, customerType }),
};

export type FollowUpSettings = { enabled: boolean; afterMinutes: number };
export type FollowUpView = {
  settings: FollowUpSettings;
  stats: {
    days: number;
    sent: number;
    replied: number;
    skipped: number;
    // The A/B test of two follow-up messages, since it started.
    test: { variant: "A" | "B"; sent: number; replied: number; ordered: number; since: number | null }[];
  };
  // Order tracking updates to customers (left with Darb, in their city, delivered).
  tracking: { enabled: boolean; stats: { days: number; sent: number; pending: number; skipped: number } };
};

// --- Telegram + supervisor -----------------------------------------------------------------

export type NotifyKind = "order" | "handoff" | "lesson" | "error" | "supervisor" | "report" | "sheet" | "staff";
export type TelegramChat = { id: number; title?: string; type: string; username?: string };
export type TelegramStatus = {
  tokenSet: boolean;
  tokenHint: string | null;
  bot: { id: number; username: string; first_name: string } | null;
  chatId: string | null;
  chat: TelegramChat | null;
  error: string | null;
  muted: NotifyKind[];
  last: { ok: boolean; error?: string; at: number } | null;
};

export type SupervisorSettings = {
  enabled: boolean;
  reviews: boolean;
  unansweredMinutes: number;
  escalateMinutes: number;
  orderConfirmHours: number;
  workStart: number;
  workEnd: number;
  reportHour: number;
  dailyReviewCap: number;
};

export type IssueType =
  | "slow_reply"
  | "unanswered_question"
  | "irrelevant_reply"
  | "rude_or_cold"
  | "wrong_info"
  | "missed_sale"
  | "no_follow_up"
  | "order_not_handled"
  | "unclear_message"
  | "other";

export type ReviewIssue = {
  who: "team" | "ai";
  type: IssueType;
  severity: "low" | "medium" | "high";
  quote: string;
  problem: string;
  advice: string;
};

export type Review = {
  id: number;
  customer: string;
  score: number;
  outcome: "ordered" | "interested" | "lost" | "no_reply_needed" | "support";
  summary: string;
  praise: string;
  issues: ReviewIssue[];
  at: number;
};

export type SupervisorAlert = {
  id: number;
  kind: "unanswered" | "order_unconfirmed" | "review" | "silence";
  customer: string | null;
  severity: "low" | "medium" | "high";
  title: string;
  detail: string;
  at: number;
  resolvedAt: number | null;
};

export type ResponseStats = { replies: number; p50Min: number; p90Min: number; slow: number; team: number; ai: number };

export type DayReport = {
  id: number;
  day: string;
  text: string;
  at: number;
  stats: {
    conversations: number;
    orders: number;
    teamMessages: number;
    reviews: number;
    avgScore: number | null;
    waitingNow: number;
    response: ResponseStats;
  };
};

export type SupervisorView = {
  settings: SupervisorSettings;
  waiting: { customer: string; since: number; minutes: number; lastText: string; messages: number }[];
  response: ResponseStats;
  reviews: Review[];
  issues: Partial<Record<IssueType, { team: number; ai: number }>>;
  avgScore: number | null;
  alerts: SupervisorAlert[];
  reports: DayReport[];
  unconfirmedOrders: number;
  costUsd: number;
};
