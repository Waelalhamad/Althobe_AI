import { useEffect, useState } from "react";
import { Link } from "wouter";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { AlertTriangle, Bell, Check, Hourglass, Link2, MapPin, MessageCircle, Pencil, Phone, Plus, Repeat, Search, ShoppingBag, Shuffle, SlidersHorizontal, Truck, X } from "lucide-react";
import { api, CHANNEL_LABEL, PAYMENT_LABEL, type ContactFilter, type DarbFilter, type DarbTracked, type Order, type OrderFilters, type OrderStatus, type Payment, type RedirectCandidate } from "../api";
import { Badge, Button, Card, Empty, ErrorNote, PageHeader } from "../components/ui";
import { emptyOrder, OrderForm } from "../components/OrderForm";
import { OrdersExport } from "../components/OrdersExport";
import { DARB_ORDER, DARB_STATUS, DarbSend } from "../components/DarbSend";
import { DarbLink, DarbTrackView } from "../components/DarbTrack";
import { DarbRedirect } from "../components/DarbRedirect";
import { ago, localDate, time } from "../format";
import { DateRangePicker } from "../components/DateRangePicker";

// The date chips: days back from today (Damascus time), both ends included.
const DATES = [
  { id: "today", label: "اليوم", from: 0, to: 0 },
  { id: "yesterday", label: "مبارح", from: 1, to: 1 },
  { id: "3d", label: "آخر 3 أيام", from: 2, to: 0 },
  { id: "7d", label: "7 أيام", from: 6, to: 0 },
  { id: "30d", label: "30 يوم", from: 29, to: 0 },
] as const;

const STATUSES: { id: OrderStatus; label: string; tone: "warn" | "info" | "ok" | "muted" }[] = [
  { id: "new", label: "جديد، بدو تأكيد", tone: "warn" },
  { id: "confirmed", label: "متأكد", tone: "info" },
  { id: "delivered", label: "انسلّم", tone: "ok" },
  { id: "cancelled", label: "ملغي", tone: "muted" },
];

// Where the shipment is at Darb (filter chips), with the tone of its badge.
const DARB_TONE_OF: Record<string, Tone> = {
  pending: "warn",
  "on-branch": "info",
  completed: "ok",
  cancelled: "bad",
  returned: "bad",
  delayed: "bad",
  processing: "info",
  released: "bad",
  booked: "info",
  resent: "info",
  returning: "bad",
};
// "Not sent yet", then Darb's statuses in the order and with the names of Darb's app.
const DARB_FILTERS: { id: DarbFilter; label: string; tone: Tone }[] = [
  { id: "unsent", label: "ما انبعتت لدرب", tone: "warn" },
  ...DARB_ORDER.map((id) => ({ id: id as DarbFilter, label: DARB_STATUS[id]!, tone: DARB_TONE_OF[id]! })),
];
// The money of the completed shipments.
const DARB_MONEY: { id: DarbFilter; label: string; tone: Tone }[] = [
  { id: "unpaid", label: "مكتملة، المبلغ لسا عند درب", tone: "warn" },
  { id: "paid", label: "وصلنا المبلغ", tone: "ok" },
];
type Tone = "warn" | "info" | "ok" | "muted" | "bad";

const chip = (on: boolean, tone: Tone = "muted") =>
  clsx(
    "rounded-xl px-3 py-1.5 text-sm",
    on
      ? { warn: "bg-warn text-white", bad: "bg-bad text-white", ok: "bg-ok text-white", info: "bg-info text-white", muted: "bg-primary text-white" }[tone]
      : "bg-card-2 text-muted hover:text-fg",
  );

// The tabs, in the order of the work: each is one step of an order, with what to do there.
type OrdersData = { counts: Partial<Record<OrderStatus, number>>; darbCounts: Record<DarbFilter, number> };
type Tab = { id: string; label: string; hint: string; f: Pick<OrderFilters, "status" | "darb">; tone: Tone; count: (d: OrdersData) => number };
const DARB_TABS: Tab[] = [
  {
    id: "new",
    label: "بدها تأكيد",
    hint: "طلبات وصلت ولسا ما حدا تأكد منها. راسل الزبون من «المحادثة»، تأكد من المقاس والعنوان، وغيّر الحالة لـ «متأكد». اللي بعتّولو بيطلع عليه «عم نستنى ردّو»، ولما يردّ بيصير «ردّ، ارجعلو».",
    f: { status: "new" },
    tone: "warn",
    count: (d) => d.counts.new ?? 0,
  },
  {
    id: "unsent",
    label: "لازم تنبعت لدرب",
    hint: "متأكدة بس لسا ما انبعتت. افتح الطلب واضغط «ابعت لدرب» (أو اربطها برقم الشحنة إذا بعتّوها من تطبيق درب).",
    f: { darb: "unsent" },
    tone: "warn",
    count: (d) => d.darbCounts.unsent ?? 0,
  },
  {
    id: "active",
    label: "عند درب",
    hint: "انبعتت والمندوب عم يوصّلها. ما بدها شي منكم، إلا المؤجلة: راسلوا الزبون.",
    f: { darb: "active" },
    tone: "info",
    count: (d) => d.darbCounts.active ?? 0,
  },
  {
    id: "completed",
    label: "مكتملة",
    hint: "الزبون استلم ودفع. درب بتحوّل المصاري عالمحفظة (شوف صفحة الفلوس).",
    f: { darb: "completed" },
    tone: "ok",
    count: (d) => d.darbCounts.completed ?? 0,
  },
  {
    id: "back",
    label: "ملغية وراجعة",
    hint: "انلغت أو الزبون رفضها. وين تروح البضاعة الراجعة بتقرروه بصفحة «المخزون والراجع».",
    f: { darb: "back" },
    tone: "bad",
    count: (d) => d.darbCounts.back ?? 0,
  },
  { id: "all", label: "الكل", hint: "كل الطلبات.", f: {}, tone: "muted", count: () => 0 },
];
// Without Darb: the order's own statuses.
const PLAIN_TABS: Tab[] = [
  ...STATUSES.map((s) => ({ id: s.id, label: s.label, hint: "", f: { status: s.id }, tone: s.tone, count: (d: OrdersData) => d.counts[s.id] ?? 0 })),
  { id: "all", label: "الكل", hint: "كل الطلبات.", f: {}, tone: "muted", count: () => 0 },
];
// Which product the orders are for: the set and the fur apart.
const PRODUCTS: { id?: "set" | "fur"; label: string }[] = [
  { label: "كل المنتجات" },
  { id: "set", label: "👔 الطقم" },
  { id: "fur", label: "🧥 الفروة" },
];

const sameTab = (t: Tab, f: OrderFilters) => t.f.status === f.status && t.f.darb === f.darb;

// The orders to confirm, by where the talk with the customer is (under the "بدها تأكيد" tab).
const CONTACTS: { id: ContactFilter | undefined; label: string; tone: Tone }[] = [
  { id: undefined, label: "الكل", tone: "muted" },
  { id: "untouched", label: "لسا ما حدا حكاه", tone: "warn" },
  { id: "waiting", label: "بعتنالو وعم نستنى ردّو", tone: "info" },
  { id: "replied", label: "ردّ، ارجعلو", tone: "ok" },
];

// What the page shows (tab, filters, search), kept for this browser tab: coming back from a conversation opens the same view.
type View = { f: OrderFilters; more: boolean; search: string; dates: string };
const VIEW_KEY = "orders-view";
// The order whose conversation was opened from here: coming back scrolls to it and marks it.
const BACK_KEY = "orders-back";

// The view to open: a link's tab ("?tab=unsent": a tab, or any Darb status, which opens the extra filters), else the last one.
function startView(): View {
  const link = new URLSearchParams(window.location.search);
  const tab = link.get("tab");
  const t = DARB_TABS.find((x) => x.id === tab);
  const fresh = { more: false, search: "", dates: "all" };
  // "?q=#110": that order, whatever its step.
  if (link.get("q")) return { ...fresh, f: {}, search: link.get("q")! };
  if (t) return { ...fresh, f: { ...t.f } };
  if (tab && [...DARB_FILTERS, ...DARB_MONEY].some((x) => x.id === tab)) return { ...fresh, f: { darb: tab as DarbFilter }, more: true };
  try {
    const saved = JSON.parse(sessionStorage.getItem(VIEW_KEY) ?? "null") as View | null;
    if (saved?.f) return saved;
  } catch {
    // A broken copy: start fresh.
  }
  return { ...fresh, f: { status: "new" } };
}

export function Orders() {
  const [start] = useState(startView);
  const [f, setF] = useState<OrderFilters>(start.f);
  const [more, setMore] = useState(start.more);
  const [search, setSearch] = useState(start.search);
  // Which date chip is on ("custom" shows the calendar).
  const [dates, setDates] = useState<string>(start.dates);
  useEffect(() => {
    sessionStorage.setItem(VIEW_KEY, JSON.stringify({ f, more, search, dates } satisfies View));
  }, [f, more, search, dates]);
  const q = useQuery({
    queryKey: ["orders", f, search.trim()],
    queryFn: () => api.orders({ ...f, q: search.trim() }),
    refetchInterval: 10_000,
    placeholderData: (prev) => prev,
  });
  const [adding, setAdding] = useState(false);
  // Cancelled or refused shipments someone else in the same city could take instead (a button on their card).
  const redirects = useQuery({ queryKey: ["redirects"], queryFn: api.darbRedirects, enabled: Boolean(q.data?.darb), refetchInterval: 60_000 });
  const set = (patch: Partial<OrderFilters>) => setF((cur) => ({ ...cur, ...patch }));
  // Back from an order's conversation: scroll to that order and mark it for a few seconds.
  const [back, setBack] = useState<number | null>(() => Number(sessionStorage.getItem(BACK_KEY)) || null);
  const loaded = Boolean(q.data);
  useEffect(() => {
    if (!back || !loaded) return;
    sessionStorage.removeItem(BACK_KEY);
    document.getElementById(`order-${back}`)?.scrollIntoView({ block: "center" });
    const t = setTimeout(() => setBack(null), 4000);
    return () => clearTimeout(t);
  }, [back, loaded]);
  const pickDates = (id: string) => {
    setDates(id);
    const d = DATES.find((x) => x.id === id);
    if (d) set({ from: localDate(d.from), to: localDate(d.to) });
    else if (id === "custom") set({ from: f.from ?? localDate(6), to: f.to ?? localDate(0) });
    else set({ from: undefined, to: undefined });
  };

  const tabs = q.data?.darb === false ? PLAIN_TABS : DARB_TABS;
  const tab = tabs.find((t) => sameTab(t, f));
  // The extra filters in use (the tab itself isn't one).
  const extra = [f.from || f.to, f.payment, f.source, !tab && (f.status || f.darb)].filter(Boolean).length;
  const clear = () => {
    setF(tab ? { status: f.status, darb: f.darb, contact: f.contact } : { status: "new" });
    setDates("all");
    setSearch("");
  };

  return (
    <div className="mx-auto max-w-5xl">
      <PageHeader
        title="الطلبات"
        subtitle="كل طلب بيمشي بالترتيب: بدها تأكيد ← لازم تنبعت لدرب ← عند درب ← مكتملة. اضغط على أي خطوة لتشوف طلباتها."
        actions={
          <>
            <Button onClick={() => setAdding(true)}>
              <Plus size={16} /> طلب جديد
            </Button>
            <OrdersExport status={f.status} statusLabel={STATUSES.find((s) => s.id === f.status)?.label} />
          </>
        }
      />
      <ErrorNote error={q.error} />

      <div className="mb-3 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
        {tabs.map((t) => {
          const on = tab?.id === t.id;
          const n = q.data ? t.count(q.data) : 0;
          return (
            <button
              key={t.id}
              onClick={() => setF((cur) => ({ ...cur, status: t.f.status, darb: t.f.darb, contact: undefined }))}
              className={clsx(
                "flex flex-col items-start gap-1 rounded-2xl border p-3 text-start transition",
                on ? "border-primary bg-primary-soft" : "border-line bg-card hover:border-primary/50",
              )}
            >
              <span className={clsx("text-sm", on ? "font-semibold text-primary" : "text-muted")}>{t.label}</span>
              {t.id !== "all" && (
                <span
                  className={clsx(
                    "num text-2xl font-bold",
                    n > 0 && t.tone === "warn" ? "text-warn" : n > 0 && t.tone === "bad" ? "text-bad" : on ? "text-primary" : "text-fg",
                  )}
                >
                  {n}
                </span>
              )}
            </button>
          );
        })}
      </div>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        {PRODUCTS.map((p) => (
          <button key={p.id ?? "all"} onClick={() => set({ product: p.id })} className={chip(f.product === p.id)}>
            {p.label}
            {p.id && <span className="num"> ({q.data?.productCounts?.[p.id] ?? 0})</span>}
          </button>
        ))}
      </div>
      {tab?.hint && <p className="mb-4 rounded-xl bg-card-2 px-4 py-2 text-sm text-muted">💡 {tab.hint}</p>}
      {f.status === "new" && !f.darb && (
        <div className="mb-4 flex flex-wrap items-center gap-2">
          {CONTACTS.map((c) => (
            <button key={c.id ?? "all"} onClick={() => set({ contact: c.id })} className={chip(f.contact === c.id, c.tone)}>
              {c.label}
              {c.id && <span className="num"> ({q.data?.contactCounts[c.id] ?? 0})</span>}
            </button>
          ))}
        </div>
      )}

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <div className="relative w-full sm:w-80">
          <Search size={16} className="pointer-events-none absolute start-3 top-1/2 -translate-y-1/2 text-muted" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="دوّر: اسم، رقم، مدينة، رقم طلب أو شحنة"
            className="w-full rounded-xl border border-line bg-card-2 py-2 pe-3 ps-9 text-sm outline-none focus:border-primary"
          />
        </div>
        <button
          onClick={() => setMore((v) => !v)}
          className={clsx(
            "flex items-center gap-1 rounded-xl border px-3 py-2 text-sm",
            more || extra ? "border-primary text-primary" : "border-line text-muted hover:text-fg",
          )}
        >
          <SlidersHorizontal size={15} /> فلاتر أكتر
          {extra > 0 && <span className="num rounded-full bg-primary px-1.5 text-xs text-white">{extra}</span>}
        </button>
        {(extra > 0 || search.trim()) && (
          <button onClick={clear} className="flex items-center gap-1 text-sm text-muted hover:text-bad">
            <X size={14} /> شيل الفلاتر
          </button>
        )}
        {q.data && <span className="ms-auto text-xs text-muted">{q.data.orders.length} طلب</span>}
      </div>

      {more && (
        <Card className="mb-4 flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="w-20 text-xs text-muted">التاريخ</span>
            {[{ id: "all", label: "الكل" }, ...DATES, { id: "custom", label: "مخصص" }].map((d) => (
              <button key={d.id} onClick={() => pickDates(d.id)} className={chip(dates === d.id)}>
                {d.label}
              </button>
            ))}
            {dates === "custom" && (
              <DateRangePicker from={f.from ?? localDate(6)} to={f.to ?? localDate(0)} onChange={(from, to) => set({ from, to })} openOnMount />
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <span className="w-20 text-xs text-muted">الدفع والمصدر</span>
            <select
              value={f.payment ?? ""}
              onChange={(e) => set({ payment: (e.target.value || undefined) as Payment | undefined })}
              className="rounded-xl border border-line bg-card-2 px-3 py-1.5 text-sm"
            >
              <option value="">كل طرق الدفع</option>
              <option value="cash">{PAYMENT_LABEL.cash}</option>
              <option value="transfer">{PAYMENT_LABEL.transfer}</option>
            </select>
            <select
              value={f.source ?? ""}
              onChange={(e) => set({ source: (e.target.value || undefined) as OrderFilters["source"] })}
              className="rounded-xl border border-line bg-card-2 px-3 py-1.5 text-sm"
            >
              <option value="">المساعد والفريق</option>
              <option value="ai">جمعه المساعد</option>
              <option value="team">سجّلو الفريق</option>
            </select>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <span className="w-20 text-xs text-muted">حالة الطلب</span>
            {STATUSES.map((s) => (
              <button
                key={s.id}
                onClick={() => set({ status: f.status === s.id ? undefined : s.id, darb: undefined })}
                className={chip(f.status === s.id && !f.darb)}
              >
                {s.label} <span className="num">({q.data?.counts[s.id] ?? 0})</span>
              </button>
            ))}
          </div>

          {q.data?.darb && (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <span className="flex w-20 items-center gap-1 text-xs text-muted">
                  <Truck size={14} /> حالة درب
                </span>
                {DARB_FILTERS.map((d) => (
                  <button
                    key={d.id}
                    onClick={() => setF((cur) => ({ ...cur, darb: cur.darb === d.id ? undefined : d.id, status: undefined }))}
                    className={chip(f.darb === d.id, d.tone)}
                  >
                    {d.label} <span className="num">({q.data?.darbCounts[d.id] ?? 0})</span>
                  </button>
                ))}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="w-20 text-xs text-muted">المبلغ</span>
                {DARB_MONEY.map((d) => (
                  <button
                    key={d.id}
                    onClick={() => setF((cur) => ({ ...cur, darb: cur.darb === d.id ? undefined : d.id, status: undefined }))}
                    className={chip(f.darb === d.id, d.tone)}
                  >
                    {d.label} <span className="num">({q.data?.darbCounts[d.id] ?? 0})</span>
                  </button>
                ))}
              </div>
            </>
          )}
        </Card>
      )}

      {adding && <OrderForm initial={emptyOrder()} onClose={() => setAdding(false)} />}
      {!!q.data?.unlinked?.length && <UnlinkedShipments shipments={q.data.unlinked} />}
      {q.data?.orders.length === 0 && !q.data.unlinked?.length && (
        <Card>
          <Empty icon={ShoppingBag} text={tab && !extra && !search.trim() ? "ما في طلبات هون 👌" : "ما في طلبات بهالفلاتر."} />
        </Card>
      )}
      <div className="flex flex-col gap-4">
        {q.data?.orders.map((o) => (
          <OrderCard key={o.id} o={o} darb={q.data.darb} redirect={redirects.data?.find((r) => r.orderId === o.id)} marked={back === o.id} />
        ))}
      </div>
    </div>
  );
}

// Shipments the team made in Darb's app with no order here that match the search (an order can be linked to one by its number).
function UnlinkedShipments({ shipments }: { shipments: DarbTracked[] }) {
  return (
    <Card className="mb-4 flex flex-col gap-2">
      <div className="flex items-center gap-2 text-sm font-semibold">
        <Truck size={16} /> شحنات بدرب ما إلها طلب هون ({shipments.length})
      </div>
      <p className="text-xs text-muted">انعملت من تطبيق درب مباشرة، فما في طلب مربوط فيها. لتربطها بطلب: افتح الطلب واربطه برقم الشحنة.</p>
      {shipments.map((s) => (
        <div key={s.id} className="flex flex-col gap-1 rounded-xl border border-line bg-card-2 px-3 py-2 text-sm">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <Badge tone={DARB_TONE[s.status] ?? "info"}>{DARB_STATUS[s.status] ?? s.status}</Badge>
            <span className="num text-xs text-muted">{s.sh && s.sh !== s.reference ? `${s.sh} · فرع #${s.reference}` : `#${s.reference}`}</span>
            <span className="font-semibold">{s.name}</span>
            <span className="num text-xs" dir="ltr">{s.phone.replace(/^\+?218/, "0")}</span>
            <span className="text-xs text-muted">
              {s.city}
              {s.area && ` / ${s.area}`}
            </span>
            <span className="num text-xs">{s.amount} د</span>
          </div>
          {s.lastEvent && (
            <div className="text-xs">
              {s.lastEvent}
              {s.lastEventAt && <span className="text-muted"> · {ago(s.lastEventAt)}</span>}
            </div>
          )}
          {s.note && !["completed", "returned", "cancelled"].includes(s.status) && <div className="text-xs">📝 ملاحظة المندوب: {s.note}</div>}
          {s.courierPhone && !["completed", "returned", "cancelled"].includes(s.status) && (
            <div className="text-xs">
              🚚 المندوب: {s.courierName}{" "}
              <a href={`tel:${s.courierPhone.replace(/^\+?218/, "0")}`} className="num text-primary" dir="ltr">
                {s.courierPhone.replace(/^\+?218/, "0")}
              </a>
            </div>
          )}
        </div>
      ))}
    </Card>
  );
}

// The shipment's state at Darb, in one line: its status, the latest event and the money.
const DARB_TONE: Record<string, Tone> = {
  pending: "warn",
  booked: "warn",
  processing: "info",
  "on-branch": "info",
  resent: "info",
  released: "bad",
  delayed: "bad",
  completed: "ok",
  returning: "bad",
  returned: "bad",
  cancelled: "muted",
};

function DarbLine({ o, onTrack }: { o: Order; onTrack: () => void }) {
  const tone = DARB_TONE[o.darbStatus ?? ""] ?? "info";
  const tones: Record<Tone, string> = {
    warn: "border-warn/40 bg-warn/10",
    info: "border-info/40 bg-info/10",
    ok: "border-ok/40 bg-ok/10",
    bad: "border-bad/40 bg-bad/10",
    muted: "border-line bg-card-2",
  };
  const line = (
    <button onClick={onTrack} className={clsx("flex w-full flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border px-3 py-2 text-start text-sm", tones[tone])}>
      <span className="flex items-center gap-1 font-semibold">
        <Truck size={16} /> درب السبيل
      </span>
      <Badge tone={tone}>{DARB_STATUS[o.darbStatus ?? ""] ?? o.darbStatus ?? "—"}</Badge>
      <span className="num text-xs text-muted" title="SH: رقم الشحنة لما انبعتت · الرقم بلا SH: رقم فرع درب بعد ما استلمها">
        {o.darbSh && o.darbSh !== o.darbRef ? `${o.darbSh} · فرع #${o.darbRef}` : `#${o.darbRef}`}
      </span>
      {o.darbEvent && (
        <span className="min-w-0 flex-1 truncate text-xs">
          {o.darbEvent}
          {o.darbEventAt && <span className="text-muted"> · {ago(o.darbEventAt)}</span>}
        </span>
      )}
      {o.darbPaidAt ? (
        <Badge tone="ok">وصلنا المبلغ</Badge>
      ) : o.darbStatus === "completed" ? (
        <Badge tone="warn">المبلغ عند درب</Badge>
      ) : null}
      <span className="text-xs text-primary">تتبع ←</span>
    </button>
  );
  const done = ["completed", "returned", "cancelled"].includes(o.darbStatus ?? "");
  const showNote = o.darbNote && !done;
  const showCourier = o.courierPhone && o.acceptedAt && !done;
  if (!showNote && !showCourier && !o.delayedUntil) return line;
  return (
    <div className="flex flex-col gap-1">
      {line}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 px-1 text-xs">
        {showNote && (
          <span className={clsx(o.darbStatus === "delayed" && "font-semibold text-warn")}>
            📝 ملاحظة المندوب: {o.darbNote}
            {o.darbNoteAt && <span className="text-muted"> · {ago(o.darbNoteAt)}</span>}
          </span>
        )}
        {o.darbStatus === "delayed" && !o.darbNote && <span className="text-warn">📝 المندوب ما كتب سبب التأجيل</span>}
        {o.delayedUntil && o.darbStatus === "delayed" && <span>🗓 مأجّلة لـ {time(o.delayedUntil)}</span>}
        {showCourier && (
          <span>
            🚚 المندوب: {o.courierName}{" "}
            <a href={`tel:${o.courierPhone!.replace(/^\+?218/, "0")}`} className="num text-primary" dir="ltr">
              {o.courierPhone!.replace(/^\+?218/, "0")}
            </a>
          </span>
        )}
      </div>
    </div>
  );
}

// Where the talk with the customer is, on an order still to confirm: not asked yet, asked and waiting, or answered.
function ContactLine({ o }: { o: Order }) {
  const queryClient = useQueryClient();
  const mark = useMutation({
    mutationFn: (asked: boolean) => api.setOrderAsked(o.id, asked),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["orders"] }),
  });
  // Only the hand mark can be taken off (a message sent stays sent).
  const byHand = Boolean(o.askedByHand && o.askedByHand === o.askedAt);
  const box = "flex flex-wrap items-center gap-2 rounded-xl border px-3 py-2 text-sm";
  if (o.askedAt && o.repliedAt)
    return (
      <div className={clsx(box, "border-ok/40 bg-ok/10")}>
        <Bell size={16} className="text-ok" />
        <span className="font-semibold text-ok">الزبون ردّ {ago(o.repliedAt)}</span>
        <span className="text-xs text-muted">بعتنالو {ago(o.askedAt)} · افتح المحادثة وكمّل التأكيد</span>
      </div>
    );
  if (o.askedAt)
    return (
      <div className={clsx(box, "border-info/40 bg-info/10")}>
        <Hourglass size={16} className="text-info" />
        <span className="font-semibold text-info">بعتنالو {ago(o.askedAt)}، عم نستنى ردّو</span>
        {byHand && (
          <button onClick={() => mark.mutate(false)} disabled={mark.isPending} className="ms-auto text-xs text-muted hover:text-bad">
            شيل العلامة
          </button>
        )}
      </div>
    );
  return (
    <div className={clsx(box, "border-line bg-card-2")}>
      <span className="text-muted">لسا ما حدا حكى الزبون عن هالطلب.</span>
      <button
        onClick={() => mark.mutate(true)}
        disabled={mark.isPending}
        title="إذا حكيتوه بالتلفون أو من رقم تاني. الرسائل اللي بتبعتوها من المحادثة بتتعلّم لحالها"
        className="ms-auto flex items-center gap-1 rounded-lg border border-line bg-card px-2 py-1 text-xs hover:border-primary hover:text-primary"
      >
        <Check size={14} /> حكيتو من برّا
      </button>
    </div>
  );
}

function OrderCard({ o, darb, redirect, marked }: { o: Order; darb: boolean; redirect?: RedirectCandidate; marked: boolean }) {
  const queryClient = useQueryClient();
  const update = useMutation({
    mutationFn: (status: OrderStatus) => api.setOrderStatus(o.id, status),
    onSuccess: (r) => {
      void queryClient.invalidateQueries({ queryKey: ["orders"] });
      if (r.held)
        window.alert("الطلب انلغى. بضاعتو مع درب، فالقطع ما رجعت للبيع: بتضل محجوزة لحتى توصل لعندكن وتكبسو «استلمت الراجع».");
    },
  });
  const current = STATUSES.find((s) => s.id === o.status);
  const [editing, setEditing] = useState(false);
  const [shipping, setShipping] = useState(false);
  const [linking, setLinking] = useState(false);
  const [tracking, setTracking] = useState(false);
  const [redirecting, setRedirecting] = useState(false);
  const [exchanging, setExchanging] = useState(false);
  // Its goods are coming or came back from Darb (not delivered): «راجعة», until the warehouse has them.
  const back = o.status !== "delivered" && ["returning", "returned", "released"].includes(o.darbStatus ?? "")
    || (o.darbStatus === "cancelled" && Boolean(o.stockApplied || o.returnReceivedAt))
    || (o.status === "cancelled" && Boolean(o.stockApplied));
  const unsent = darb && !o.darbRef && (o.status === "new" || o.status === "confirmed");

  return (
    <Card id={`order-${o.id}`} className={clsx("flex scroll-m-4 flex-col gap-4 transition-shadow", marked ? "ring-4 ring-primary" : unsent && "ring-2 ring-warn")}>
      {unsent && (
        <div className="-mx-1 -mt-1 flex items-center gap-2 rounded-xl bg-warn/15 px-3 py-2 text-sm font-semibold text-warn">
          <AlertTriangle size={16} /> لسا ما انبعت لدرب السبيل
        </div>
      )}
      {editing && (
        <OrderForm
          orderId={o.id}
          initial={{ name: o.name, phone: o.phone, city: o.city, address: o.address, items: o.items, total: o.total, notes: o.notes, payment: o.payment }}
          onDarbPlace={() => setShipping(true)}
          onClose={() => setEditing(false)}
        />
      )}
      {shipping && <DarbSend order={o} onClose={() => setShipping(false)} />}
      {linking && <DarbLink order={o} onClose={() => setLinking(false)} />}
      {tracking && <DarbTrackView order={o} onClose={() => setTracking(false)} />}
      {redirecting && <DarbRedirect order={o} onClose={() => setRedirecting(false)} />}
      {exchanging && (
        <OrderForm
          initial={{ name: o.name, phone: o.phone, city: o.city, address: o.address, items: [], total: "", notes: `تبديل لطلب #${o.id}`, payment: o.payment || "cash" }}
          customer={o.customer}
          exchangeFrom={{ id: o.id, items: o.items }}
          onClose={() => setExchanging(false)}
        />
      )}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <span className="num text-lg font-bold">#{o.id}</span>
            <span className="text-lg font-semibold">{o.name}</span>
            {current && <Badge tone={current.tone}>{current.label}</Badge>}
            <Badge tone={o.source === "team" ? "primary" : "muted"}>{o.source === "team" ? "سجّلو الفريق" : "جمعه المساعد"}</Badge>
            {back && (o.returnReceivedAt ? <Badge tone="ok">↩️ رجعت واستلمناها</Badge> : <Badge tone="warn">↩️ راجعة</Badge>)}
            {o.packIssue && !o.packedAt && o.status === "confirmed" && <Badge tone="bad">⚠️ مشكلة بالتجهيز</Badge>}
            {o.packedAt && o.status === "confirmed" && <Badge tone="ok">📦 جهّزها {o.packedBy || "الموظف"}</Badge>}
            {o.exchangeOf && <Badge tone="info">🔁 تبديل لطلب #{o.exchangeOf}</Badge>}
          </div>
          <div className="mt-1 text-xs text-muted">
            {time(o.createdAt)} · {ago(o.createdAt)} · {CHANNEL_LABEL[o.channel]}
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          {darb && !o.darbRef && o.status !== "cancelled" && o.status !== "delivered" && (
            <button onClick={() => setShipping(true)} className="flex items-center gap-1 rounded-xl bg-primary px-3 py-1.5 text-sm font-semibold text-white hover:brightness-110">
              <Truck size={16} /> ابعت لدرب السبيل
            </button>
          )}
          {darb && !o.darbRef && o.status !== "cancelled" && (
            <button onClick={() => setLinking(true)} className="flex items-center gap-1 rounded-xl bg-card-2 px-3 py-1.5 text-sm hover:text-primary">
              <Link2 size={16} /> مبعوت من قبل؟ اربط برقم الشحنة
            </button>
          )}
          {redirect && (
            <button onClick={() => setRedirecting(true)} className="flex items-center gap-1 rounded-xl bg-info px-3 py-1.5 text-sm font-semibold text-white hover:brightness-110">
              <Shuffle size={16} /> حوّلها لطلب متلها ({redirect.matches})
            </button>
          )}
          {darb && o.darbRef && (
            <button onClick={() => setTracking(true)} className="flex items-center gap-1 rounded-xl bg-card-2 px-3 py-1.5 text-sm hover:text-primary">
              <MapPin size={16} /> تتبع
            </button>
          )}
          {darb && o.darbRef && o.status !== "delivered" && o.status !== "cancelled" && (
            <button onClick={() => setShipping(true)} className="flex items-center gap-1 rounded-xl bg-card-2 px-3 py-1.5 text-sm hover:text-primary">
              <Truck size={16} /> عدّل شحنة درب السبيل
            </button>
          )}
          <button onClick={() => setEditing(true)} className="flex items-center gap-1 rounded-xl bg-card-2 px-3 py-1.5 text-sm hover:text-primary">
            <Pencil size={16} /> تعديل
          </button>
          {(o.status === "delivered" || o.darbStatus === "completed") && (
            <button
              onClick={() => setExchanging(true)}
              className="flex items-center gap-1 rounded-xl bg-card-2 px-3 py-1.5 text-sm hover:text-primary"
              title="الزبون بدو يبدّل: طلب جديد بالقطع الجديدة، والقديمة بتنسجل إنها راجعة"
            >
              <Repeat size={16} /> تبديل
            </button>
          )}
          {o.channel !== "chatwoot" && (
            <Link
              href={`/inbox/${o.customer}?from=orders`}
              onClick={() => sessionStorage.setItem(BACK_KEY, String(o.id))}
              className="flex items-center gap-1 rounded-xl bg-card-2 px-3 py-1.5 text-sm hover:text-primary">
              <MessageCircle size={16} /> المحادثة
            </Link>
          )}
          <a href={`tel:${o.phone}`} className="flex items-center gap-1 rounded-xl bg-card-2 px-3 py-1.5 text-sm hover:text-primary">
            <Phone size={16} /> اتصال
          </a>
        </div>
      </div>

      {o.darbRef && <DarbLine o={o} onTrack={() => setTracking(true)} />}
      {o.status === "new" && <ContactLine o={o} />}

      <dl className="grid grid-cols-1 gap-3 text-sm sm:grid-cols-2">
        <Field k="الرقم" v={<span className="ltr num">{o.phone}</span>} />
        <Field k="العنوان" v={`${o.city} - ${o.address}`} />
        <Field
          k="الطلب"
          v={
            <ul>
              {o.items.map((i, n) => (
                <li key={n}>
                  {i.quantity} × {[i.product, i.color].filter(Boolean).join(" · ")}
                  {i.size && (
                    <>
                      {" "}
                      · مقاس <span className="num">{i.size}</span>
                    </>
                  )}
                </li>
              ))}
            </ul>
          }
        />
        <Field k="الاجمالي" v={<span className="font-semibold">{o.total}</span>} />
        {o.payment && (
          <Field k="الدفع" v={o.payment === "transfer" ? <span className="font-semibold text-info">{PAYMENT_LABEL.transfer}</span> : PAYMENT_LABEL.cash} />
        )}
        {o.notes && <Field k="ملاحظات" v={o.notes} wide />}
        {o.packIssue && !o.packedAt && <Field k="مشكلة بالتجهيز (من الموظف)" v={<span className="text-bad">{o.packIssue}</span>} wide />}
        {o.exchangeBack && o.exchangeBack.length > 0 && (
          <Field
            k="راجعة من الزبون (تبديل)"
            v={
              <span>
                {o.exchangeBack.map((i) => `${i.quantity} × ${[i.product, i.color].filter(Boolean).join(" · ")} · مقاس ${i.size}`).join("، ")}
                {" · "}
                {o.exchangeBackAt ? <span className="text-ok">استلمها الموظف {ago(o.exchangeBackAt)}</span> : <span className="text-warn">لسا ما وصلت</span>}
              </span>
            }
            wide
          />
        )}
      </dl>

      <div className="flex flex-wrap items-center gap-2 border-t border-line pt-3">
        <span className="text-xs text-muted">غيّر الحالة:</span>
        {STATUSES.filter((s) => s.id !== o.status).map((s) => (
          <button
            key={s.id}
            onClick={() => update.mutate(s.id)}
            disabled={update.isPending}
            className="rounded-lg border border-line bg-card-2 px-3 py-1 text-xs hover:border-primary disabled:opacity-50"
          >
            {s.label}
          </button>
        ))}
        <ErrorNote error={update.error} />
      </div>
    </Card>
  );
}

function Field({ k, v, wide }: { k: string; v: React.ReactNode; wide?: boolean }) {
  return (
    <div className={clsx("rounded-xl bg-card-2 p-3", wide && "sm:col-span-2")}>
      <dt className="text-xs text-muted">{k}</dt>
      <dd className="mt-1">{v}</dd>
    </div>
  );
}
