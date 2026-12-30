import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, Trash2, X } from "lucide-react";
import { api, ApiError, PAYMENT_LABEL, type OrderInput, type OrderItem, type OrderStatus, type Payment } from "../api";
import { Button, ErrorNote } from "./ui";

const inputClass = "w-full rounded-xl border border-line bg-card-2 px-3 py-2 text-sm outline-none focus:border-primary";

// The confirmation the customer gets when the team records the order (they can edit it in the form), in the
// team's own format: name and number, then the order, the address, the total and the payment.
function confirmation(o: OrderInput, exchange = false): string {
  const items = o.items
    .filter((i) => i.color || i.size || i.product)
    .map((i) => `${i.quantity} × ${[i.product || "الطقم العربي 3 قطع", i.color, i.size && `مقاس ${i.size}`].filter(Boolean).join(" ")}`);
  // The address often starts with the city already ("طبرق - جوار…"): it isn't written twice.
  const city = o.city.trim();
  const address = o.address.trim();
  const place = city && !address.startsWith(city) ? [city, address].filter(Boolean).join(" - ") : address || city;
  return [
    "تم تثبيت طلبك استاذ 😊",
    o.name.trim() && `الاسم: ${o.name.trim()}`,
    o.phone.trim() && `الرقم: ${o.phone.trim()}`,
    ...items,
    place && `التوصيل: ${place}`,
    // Not on an exchange: there the amount may be the delivery itself.
    o.total.trim() && `الإجمالي: ${o.total.trim()}${exchange || /توصيل/.test(o.total) ? "" : "، والتوصيل مجاني"}`,
    o.payment && `الدفع: ${PAYMENT_LABEL[o.payment]}`,
    !exchange && o.payment === "cash" && "وكان تحب تدفع بتحويل مصرفي، قوللنا استاذ",
  ]
    .filter(Boolean)
    .join("\n");
}

const NEW_STATUSES: { id: OrderStatus; label: string }[] = [
  { id: "confirmed", label: "متأكد" },
  { id: "new", label: "جديد، بدو تأكيد" },
  { id: "delivered", label: "انسلّم" },
];

export const emptyOrder = (): OrderInput => ({
  name: "",
  phone: "",
  city: "",
  address: "",
  items: [{ product: "", color: "", size: "", quantity: 1 }],
  total: "",
  notes: "",
  payment: "cash",
});

// Adds an order the team closed (orderId missing), or corrects an existing one.
// customer: the chat it belongs to, when opened from the inbox.
export function OrderForm({
  initial,
  orderId,
  customer,
  note,
  exchangeFrom,
  onDarbPlace,
  onClose,
}: {
  initial: OrderInput;
  orderId?: number;
  customer?: string;
  note?: string;
  // An exchange: the new order swaps pieces of this earlier one; the team ticks the pieces coming back.
  exchangeFrom?: { id: number; items: OrderItem[] };
  // The city of an order already at Darb changed: the shipment form opens to pick its city and area.
  onDarbPlace?: () => void;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const [o, setO] = useState<OrderInput>(initial.items.length ? initial : { ...initial, items: emptyOrder().items });
  const [status, setStatus] = useState<OrderStatus>("confirmed");
  // From a chat, the customer gets a confirmation by default; the text follows the form until the team edits it.
  const [notify, setNotify] = useState(Boolean(customer) && !exchangeFrom);
  // The earlier order's pieces coming back (all by default), each with how many.
  const [back, setBack] = useState<OrderItem[]>(exchangeFrom?.items ?? []);
  const [message, setMessage] = useState<string>();
  const [messageError, setMessageError] = useState<string>();
  // Suggestions from the product photos (product names and colors).
  const catalog = useQuery({ queryKey: ["catalog"], queryFn: api.catalog, staleTime: 60_000 });
  const products = [...new Set(catalog.data?.map((c) => c.product).filter((p): p is string => Boolean(p)))];
  const colors = [...new Set(catalog.data?.map((c) => c.name.replace(/^اللون:\s*/, "")).filter(Boolean))];
  // A new order for a color/size that ran out: warn (the team may still have one the count missed).
  const filled = o.items.filter((i) => i.color && i.size);
  const stock = useQuery({
    queryKey: ["stock-check", JSON.stringify(filled)],
    queryFn: () => api.checkStock(filled),
    enabled: !orderId && filled.length > 0,
    staleTime: 30_000,
  });

  const save = useMutation({
    mutationFn: async () => {
      if (orderId) return api.updateOrder(orderId, o);
      if (exchangeFrom && !back.length) throw new Error("علّم القطع اللي راجعة من الزبون");
      const order = {
        ...o,
        customer,
        status,
        message: notify ? (message ?? confirmation(o, Boolean(exchangeFrom))) : undefined,
        ...(exchangeFrom && { exchangeOf: exchangeFrom.id, exchangeBack: back }),
      };
      try {
        return await api.createOrder(order);
      } catch (error) {
        // The customer already has an open order: saving again would ship it twice.
        if (!(error instanceof ApiError && error.status === 409)) throw error;
        if (!window.confirm("هالزبون عندو طلب مفتوح من آخر 3 أيام (شوف صفحة الطلبات).\nإذا هاد طلب جديد غير الأول اضغط OK، وإذا نفس الطلب اضغط Cancel.")) {
          throw new Error("ما انحفظ: الزبون عندو طلب مفتوح، ما بدنا نكرّرو");
        }
        return api.createOrder({ ...order, force: true });
      }
    },
    onSuccess: (result) => {
      void queryClient.invalidateQueries({ queryKey: ["orders"] });
      const edit = result && typeof result === "object" && "darb" in result ? result.darb : undefined;
      if (orderId) void queryClient.invalidateQueries({ queryKey: ["darb-preview", orderId] });
      if (edit?.message) window.alert(edit.message);
      if (edit?.state === "place") onDarbPlace?.();
      const error = result && typeof result === "object" && "messageError" in result ? (result.messageError as string | undefined) : undefined;
      if (error) setMessageError(error);
      else onClose();
    },
  });

  const set = (patch: Partial<OrderInput>) => setO((prev) => ({ ...prev, ...patch }));
  const setItem = (n: number, patch: Partial<OrderItem>) =>
    set({ items: o.items.map((item, i) => (i === n ? { ...item, ...patch } : item)) });

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/50 p-4" onClick={onClose}>
      <form
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
        className="my-8 flex w-full max-w-xl flex-col gap-3 rounded-2xl border border-line bg-card p-5"
      >
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-bold">{orderId ? `تعديل الطلب #${orderId}` : exchangeFrom ? `تبديل لطلب #${exchangeFrom.id}` : "طلب جديد من الفريق"}</h2>
          <button type="button" onClick={onClose} aria-label="سكّر" className="text-muted hover:text-fg">
            <X size={20} />
          </button>
        </div>
        {note && <p className="rounded-xl bg-info/10 p-3 text-xs text-info">{note}</p>}

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Label text="الاسم">
            <input value={o.name} onChange={(e) => set({ name: e.target.value })} className={inputClass} />
          </Label>
          <Label text="الرقم">
            <input value={o.phone} onChange={(e) => set({ phone: e.target.value })} dir="ltr" placeholder="09XXXXXXXX" className={inputClass} required />
          </Label>
          <Label text="المدينة">
            <input value={o.city} onChange={(e) => set({ city: e.target.value })} className={inputClass} />
          </Label>
          <Label text="العنوان (المنطقة، الشارع، أقرب معلم)">
            <input value={o.address} onChange={(e) => set({ address: e.target.value })} className={inputClass} />
          </Label>
        </div>

        {exchangeFrom && (
          <div className="flex flex-col gap-2 rounded-xl border border-info/40 bg-info/5 p-3">
            <span className="text-sm font-semibold">القطع اللي راجعة من الزبون (المندوب بياخدها وهو عم يسلّم الجديد)</span>
            {exchangeFrom.items.map((item, n) => {
              const on = back.find((b) => b === item || (b.color === item.color && b.size === item.size && b.product === item.product));
              return (
                <label key={n} className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={Boolean(on)}
                    onChange={(e) => setBack(e.target.checked ? [...back, item] : back.filter((b) => b !== on))}
                  />
                  {[item.product, item.color].filter(Boolean).join(" · ")} · مقاس <span className="num">{item.size}</span>
                  {on && item.quantity > 1 && (
                    <input
                      type="number"
                      min={1}
                      max={item.quantity}
                      value={on.quantity}
                      onChange={(e) => setBack(back.map((b) => (b === on ? { ...b, quantity: Math.min(item.quantity, Math.max(1, Number(e.target.value) || 1)) } : b)))}
                      className={inputClass.replace("w-full", "w-16")}
                      dir="ltr"
                    />
                  )}
                </label>
              );
            })}
            <span className="text-xs text-muted">وتحت اكتب القطع الجديدة اللي رايحة للزبون، والمبلغ اللي بيدفعو (فرق السعر أو التوصيل).</span>
          </div>
        )}

        <div className="flex flex-col gap-2">
          <span className="text-xs text-muted">{exchangeFrom ? "القطع الجديدة" : "الطلب"}</span>
          {o.items.map((item, n) => (
            <div key={n} className="grid grid-cols-[1fr_1fr_5rem_4rem_auto] items-center gap-2">
              <input value={item.product ?? ""} onChange={(e) => setItem(n, { product: e.target.value })} placeholder="المنتج" list="order-products" className={inputClass} />
              <input value={item.color} onChange={(e) => setItem(n, { color: e.target.value })} placeholder="اللون" list="order-colors" className={inputClass} />
              <input value={item.size} onChange={(e) => setItem(n, { size: e.target.value })} placeholder="المقاس" dir="ltr" className={inputClass} />
              <input
                type="number"
                min={1}
                value={item.quantity}
                onChange={(e) => setItem(n, { quantity: Number(e.target.value) || 1 })}
                aria-label="العدد"
                dir="ltr"
                className={inputClass}
              />
              <button
                type="button"
                onClick={() => set({ items: o.items.filter((_, i) => i !== n) })}
                disabled={o.items.length === 1}
                aria-label="شيل"
                className="text-muted hover:text-bad disabled:opacity-30"
              >
                <Trash2 size={16} />
              </button>
            </div>
          ))}
          <button
            type="button"
            onClick={() => set({ items: [...o.items, { product: o.items[0]?.product ?? "", color: "", size: "", quantity: 1 }] })}
            className="flex w-fit items-center gap-1 text-sm text-primary"
          >
            <Plus size={14} /> لون أو مقاس تاني
          </button>
          <datalist id="order-products">{products.map((p) => <option key={p} value={p} />)}</datalist>
          <datalist id="order-colors">{colors.map((c) => <option key={c} value={c} />)}</datalist>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Label text="الاجمالي">
            <input value={o.total} onChange={(e) => set({ total: e.target.value })} placeholder="مثلاً 385 دينار" className={inputClass} />
          </Label>
          <Label text="الدفع">
            <select value={o.payment || ""} onChange={(e) => set({ payment: e.target.value as Payment })} className={inputClass} required>
              {!o.payment && <option value="">اختار…</option>}
              {(Object.keys(PAYMENT_LABEL) as Payment[]).map((p) => (
                <option key={p} value={p}>
                  {PAYMENT_LABEL[p]}
                </option>
              ))}
            </select>
          </Label>
          {!orderId && (
            <Label text="الحالة">
              <select value={status} onChange={(e) => setStatus(e.target.value as OrderStatus)} className={inputClass}>
                {NEW_STATUSES.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.label}
                  </option>
                ))}
              </select>
            </Label>
          )}
        </div>
        <Label text="ملاحظات">
          <textarea value={o.notes} onChange={(e) => set({ notes: e.target.value })} rows={2} className={inputClass} />
        </Label>

        {!orderId && (
          <div className="flex flex-col gap-2 rounded-xl border border-line p-3">
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={notify} onChange={(e) => setNotify(e.target.checked)} className="accent-[var(--color-primary)]" />
              ابعت رسالة تأكيد للزبون عالواتساب
            </label>
            {notify && (
              <textarea
                value={message ?? confirmation(o, Boolean(exchangeFrom))}
                onChange={(e) => setMessage(e.target.value)}
                rows={6}
                className={inputClass}
              />
            )}
          </div>
        )}

        {!orderId && stock.data?.missing.length ? (
          <p className="rounded-xl bg-bad/10 p-3 text-sm text-bad">⚠️ خلص بالمخزون: {stock.data.missing.join("، ")}. تأكدو قبل ما تسجلو.</p>
        ) : null}
        <ErrorNote error={save.error} />
        {messageError ? (
          <div className="flex flex-col gap-2">
            <p className="rounded-xl bg-warn/10 p-3 text-sm text-warn">الطلب انسجل، بس الرسالة ما انبعتت: {messageError}</p>
            <Button type="button" variant="ghost" onClick={onClose}>
              سكّر
            </Button>
          </div>
        ) : (
        <div className="flex gap-2">
          <Button disabled={save.isPending}>{orderId ? "احفظ التعديل" : notify ? "سجّل الطلب وابعت الرسالة" : "سجّل الطلب"}</Button>
          <Button type="button" variant="ghost" onClick={onClose}>
            إلغاء
          </Button>
        </div>
        )}
      </form>
    </div>
  );
}

function Label({ text, children }: { text: string; children: React.ReactNode }) {
  return (
    <label className="flex flex-col gap-1">
      <span className="text-xs text-muted">{text}</span>
      {children}
    </label>
  );
}
