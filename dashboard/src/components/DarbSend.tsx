import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, Truck, X } from "lucide-react";
import { api, PAYMENT_LABEL, type DarbShipment, type Order, type Payment } from "../api";
import { Button, ErrorNote } from "./ui";
import { num } from "../format";

const inputClass = "w-full rounded-xl border border-line bg-card-2 px-3 py-2 text-sm outline-none focus:border-primary";

// Darb Assabil's shipment statuses, in Arabic.
// Darb's statuses with the names Darb's own app shows (its order and colors: DARB_ORDER, DARB_COLOR).
export const DARB_STATUS: Record<string, string> = {
  pending: "قيد الانتظار",
  "on-branch": "قيد التعديل",
  completed: "تم التوصيل",
  cancelled: "ملغية",
  returned: "راجعة",
  delayed: "مؤجل",
  processing: "تحت المعالجة",
  released: "مكتمل (رجعت لعنا)",
  booked: "تم القبول",
  resent: "إعادة إرسال",
  returning: "راجع في الطريق",
  deleted: "انحذفت عند درب",
};
export const DARB_ORDER = ["pending", "on-branch", "completed", "cancelled", "returned", "delayed", "processing", "released", "booked", "resent", "returning"] as const;
export const DARB_COLOR: Record<string, string> = {
  all: "#55565b",
  pending: "#f2b01e",
  "on-branch": "#1f8fa8",
  completed: "#2e9e4f",
  cancelled: "#d62b2b",
  returned: "#a3a3a3",
  delayed: "#e53935",
  processing: "#2fbf6a",
  released: "#7a2323",
  booked: "#a7b51f",
  resent: "#6d28d9",
  returning: "#9a9a9a",
};

// Sends a confirmed order to Darb Assabil: the team checks the guessed city/area, the address note and the amount
// to collect, sees Darb's delivery price, and sends.
// For an order already sent, the same form fixes the shipment's city/area and payment line.
// resend: the order's shipment was deleted at Darb; it goes again as a new shipment, starting from where it went before.
export function DarbSend({ order, onClose, resend = false }: { order: Order; onClose: () => void; resend?: boolean }) {
  const queryClient = useQueryClient();
  const editing = Boolean(order.darbRef) && !resend;
  const preview = useQuery({ queryKey: ["darb-preview", order.id], queryFn: () => api.darbPreview(order.id), staleTime: Infinity });
  const [s, setS] = useState<DarbShipment>({ city: "", area: "", notes: "", total: 0 });
  useEffect(() => {
    const p = preview.data;
    // The payment comes from the order; an order from before it was asked has the team choose it.
    const place = (resend && p?.previous) || p?.guess;
    if (p) setS({ city: place?.city ?? "", area: place?.area ?? "", notes: p.notes, total: p.total, payment: order.payment || "" });
  }, [preview.data]);
  const areas = useMemo(() => preview.data?.zones.find((z) => z.city === s.city)?.areas ?? [], [preview.data, s.city]);

  // Darb's price for this place, asked again when the city, area or amount changes.
  const quote = useQuery({
    queryKey: ["darb-quote", order.id, s.city, s.area, s.total, s.payment],
    // The price doesn't depend on the note.
    queryFn: () => api.darbQuote(order.id, s),
    enabled: Boolean(s.city && s.area && s.total > 0),
    staleTime: 5 * 60_000,
    retry: false,
  });

  const send = useMutation({
    mutationFn: async () => {
      if (resend) await api.resendDarb(order.id, s);
      else if (editing) await api.updateDarb(order.id, s);
      else await api.sendToDarb(order.id, s);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["orders"] });
      queryClient.invalidateQueries({ queryKey: ["darb-track", order.id] });
      onClose();
    },
  });

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/50 p-4" onClick={onClose}>
      <form
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault();
          send.mutate();
        }}
        className="my-8 flex w-full max-w-lg flex-col gap-3 rounded-2xl border border-line bg-card p-5"
      >
        <div className="flex items-center justify-between">
          <h2 className="flex items-center gap-2 text-lg font-bold">
            <Truck size={20} className="text-primary" />
            {resend
              ? `ابعت الطلب #${order.id} من جديد لدرب`
              : editing
                ? `عدّل شحنة درب السبيل #${order.darbRef}`
                : `ابعت الطلب #${order.id} لدرب السبيل`}
          </h2>
          <button type="button" onClick={onClose} aria-label="سكّر" className="text-muted hover:text-fg">
            <X size={20} />
          </button>
        </div>

        {preview.isLoading && (
          <div className="flex items-center gap-2 py-6 text-sm text-muted">
            <Loader2 size={16} className="animate-spin" /> عم جيب المدن من درب السبيل…
          </div>
        )}
        <ErrorNote error={preview.error} />

        {preview.data && (
          <>
            <div className="rounded-xl bg-card-2 p-3 text-sm">
              <div className="font-semibold">{order.name}</div>
              <div className="ltr num text-start text-muted">{preview.data.phone || order.phone}</div>
              <div className="mt-1 text-xs text-muted">
                الزبون كتب: {order.city} - {order.address}
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="flex flex-col gap-1">
                <span className="text-xs text-muted">المدينة (حسب درب السبيل)</span>
                <select
                  value={s.city}
                  onChange={(e) => {
                    const zone = preview.data.zones.find((z) => z.city === e.target.value);
                    setS({ ...s, city: e.target.value, area: zone?.areas.length === 1 ? zone.areas[0]! : "" });
                  }}
                  className={inputClass}
                  required
                >
                  <option value="">اختار…</option>
                  {preview.data.zones.map((z) => (
                    <option key={z.city} value={z.city}>
                      {z.city}
                    </option>
                  ))}
                </select>
              </label>
              <label className="flex flex-col gap-1">
                <span className="text-xs text-muted">المنطقة</span>
                <select value={s.area} onChange={(e) => setS({ ...s, area: e.target.value })} className={inputClass} required disabled={!areas.length}>
                  {!s.area && <option value="">اختار المنطقة…</option>}
                  {areas.map((a) => (
                    <option key={a} value={a}>
                      {a}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            {!preview.data.guess && (
              <p className="rounded-xl bg-warn/10 p-3 text-xs text-warn">ما عرفت المدينة من العنوان، اختارها من القائمة.</p>
            )}
            {s.city && !s.area && (
              <p className="rounded-xl bg-warn/10 p-3 text-xs text-warn">
                اختار المنطقة بالضبط حسب عنوان الزبون: {order.address || order.city}
              </p>
            )}

            <label className="flex flex-col gap-1">
              <span className="text-xs text-muted">طريقة الدفع (بتنكتب أول سطر بملاحظة المندوب)</span>
              <select value={s.payment ?? ""} onChange={(e) => setS({ ...s, payment: e.target.value as Payment })} className={inputClass} required>
                <option value="">اختار طريقة الدفع…</option>
                {(Object.keys(PAYMENT_LABEL) as Payment[]).map((p) => (
                  <option key={p} value={p}>
                    {PAYMENT_LABEL[p]}
                  </option>
                ))}
              </select>
            </label>
            {s.payment === "transfer" && (
              <p className="rounded-xl bg-info/10 p-3 text-xs text-info">
                تحويل مصرفي: المندوب ما بيقبض شي (المبلغ لدرب 0)، والتوصيل علينا. بالملاحظة بينكتب "تحويل مصرفي - السعر {s.total || "…"} دينار".
              </p>
            )}

            {s.payment === "transfer" && !preview.data.receipt && (
              <p className="rounded-xl bg-warn/10 p-3 text-xs font-semibold text-warn">
                ⚠️ ما في إيصال تحويل بالمحادثة. تأكدوا إنو الـ{s.total || "…"} دينار وصلت عالحساب قبل ما تبعتوه: المندوب رح يسلّم القطعة وما بيقبض شي.
              </p>
            )}

            <label className="flex flex-col gap-1">
              <span className="text-xs text-muted">العنوان والملاحظات للمندوب (بتنبعت لدرب السبيل)</span>
              <textarea value={s.notes} onChange={(e) => setS({ ...s, notes: e.target.value })} rows={3} className={inputClass} />
            </label>
            {preview.data.internalNotes && (
              <div className="rounded-xl border border-dashed border-line p-3 text-xs text-muted">
                <div className="mb-1 font-semibold">ملاحظات داخلية (ما بتنبعت)</div>
                <p className="whitespace-pre-wrap">{preview.data.internalNotes}</p>
              </div>
            )}

            <div className="rounded-xl bg-card-2 p-3 text-sm">
              <div className="mb-1 text-xs text-muted">المنتجات</div>
              <ul className="flex flex-col gap-0.5">
                {preview.data.lines.map((l, n) => (
                  <li key={n}>
                    <span className="num">{l.quantity}</span> × {l.title}
                  </li>
                ))}
              </ul>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="flex flex-col gap-1">
                <span className="text-xs text-muted">{s.payment === "transfer" ? "سعر الطلب (للملاحظة بس، دينار)" : "المبلغ يلي بيقبضو المندوب (دينار)"}</span>
                <input
                  type="number"
                  min={1}
                  value={s.total || ""}
                  onChange={(e) => setS({ ...s, total: Number(e.target.value) })}
                  className={`${inputClass} num`}
                  required
                />
              </label>
              <div className="flex flex-col gap-1">
                <span className="text-xs text-muted">سعر التوصيل عند درب السبيل</span>
                <div className="rounded-xl border border-line px-3 py-2 text-sm">
                  {quote.isFetching ? (
                    <Loader2 size={16} className="animate-spin text-muted" />
                  ) : quote.data ? (
                    <span className="num">
                      {num(quote.data.shipping)} د{quote.data.charges ? ` + ${quote.data.charges} رسوم` : ""}
                      <span className="text-xs text-muted">{s.payment === "transfer" ? " · علينا" : " · من المبيعات"}</span>
                    </span>
                  ) : (
                    <span className="text-muted">—</span>
                  )}
                </div>
              </div>
            </div>
            <ErrorNote error={quote.error} />
            <ErrorNote error={send.error} />

            <div className="flex justify-end gap-2">
              <Button type="button" variant="ghost" onClick={onClose}>
                إلغاء
              </Button>
              <Button type="submit" disabled={send.isPending || !s.city || !s.area || !s.payment || !(s.total > 0)}>
                {send.isPending ? <Loader2 size={16} className="animate-spin" /> : <Truck size={16} />} {editing ? "احفظ التعديل بدرب السبيل" : "ابعت لدرب السبيل"}
              </Button>
            </div>
          </>
        )}
      </form>
    </div>
  );
}
