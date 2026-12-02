// The Libya employee's phone: everything that comes into the warehouse, in one place.
// - Darb's returns (StaffReturns): «استلمت الراجع».
// - Exchanges: the old pieces a customer gave back for an exchange order: «استلمت القطعة القديمة».
// - What came with no order: new goods from the supplier, or a return nobody wrote an order for. He writes what it
//   is; the team approves it on the stock page and only then is it added (nothing counted twice).
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { PackagePlus, Plus, Repeat, Trash2, Undo2 } from "lucide-react";
import { api, type Receipt } from "../api";
import { Card, ErrorNote } from "./ui";
import { StaffReturns } from "./StaffReturns";
import { ago } from "../format";

export function StaffReceive() {
  return (
    <div className="flex flex-col gap-6">
      <StaffReturns />
      <Exchanges />
      <NewReceipt />
      <MyReceipts />
    </div>
  );
}

function Exchanges() {
  const queryClient = useQueryClient();
  const q = useQuery({ queryKey: ["staff-exchanges"], queryFn: api.exchanges, refetchInterval: 60_000 });
  const receive = useMutation({
    mutationFn: (id: number) => api.receiveExchange(id),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ["staff-exchanges"] }),
  });
  const rows = q.data ?? [];
  if (!rows.length && !q.error) return null;
  return (
    <div className="flex flex-col gap-3">
      <h2 className="flex items-center gap-2 font-bold">
        <Repeat size={18} /> قطع راجعة من تبديل
      </h2>
      <ErrorNote error={q.error ?? receive.error} />
      {rows.map((o) => {
        const back = o.exchangeBack.map((i) => `${i.product ? `${i.product} · ` : ""}${i.color} ${i.size}${i.quantity > 1 ? ` ×${i.quantity}` : ""}`).join("، ");
        return (
          <Card key={o.id} className="flex flex-col gap-2">
            <div className="flex flex-wrap gap-2">
              {o.exchangeBack.map((i, n) =>
                i.photo ? <img key={n} src={`/${i.photo}`} alt="" className="size-14 rounded-xl object-cover" /> : null,
              )}
              <div className="font-semibold">{back}</div>
            </div>
            <div className="flex flex-wrap gap-x-3 text-xs text-muted">
              <span>
                تبديل طلب <span className="num">#{o.exchangeOf}</span> بطلب <span className="num">#{o.id}</span>
              </span>
              <span>{o.name}</span>
              <span>{o.city}</span>
              <span className={o.due ? "text-warn" : ""}>{o.due ? "الطلب الجديد انسلّم: القطعة القديمة مع المندوب" : "الطلب الجديد لسا ما انسلّم"}</span>
            </div>
            <button
              disabled={receive.isPending}
              onClick={() => window.confirm(`استلمت ${back} بإيدك، كاملة ومنيحة؟`) && receive.mutate(o.id)}
              className="flex items-center justify-center gap-2 rounded-xl bg-primary py-2.5 font-semibold text-white disabled:opacity-50"
            >
              <Undo2 size={18} /> استلمت القطعة القديمة
            </button>
          </Card>
        );
      })}
    </div>
  );
}

type Line = { product: string; color: string; size: string; quantity: string };
const emptyLine = (): Line => ({ product: "", color: "", size: "", quantity: "1" });
const select = "w-full rounded-xl border border-line bg-card-2 px-2 py-2 text-sm";

function NewReceipt() {
  const queryClient = useQueryClient();
  const sheet = useQuery({ queryKey: ["count-sheet"], queryFn: api.countSheet, staleTime: 300_000 });
  const [kind, setKind] = useState<Receipt["kind"]>();
  const [lines, setLines] = useState<Line[]>([emptyLine()]);
  const [note, setNote] = useState("");
  const [sent, setSent] = useState<string>();
  const products = sheet.data?.sheet ?? [];
  const set = (n: number, patch: Partial<Line>) => setLines((l) => l.map((x, i) => (i === n ? { ...x, ...patch } : x)));
  const ready = lines.filter((l) => l.product && l.color && l.size && Number(l.quantity) > 0);
  const submit = useMutation({
    mutationFn: () =>
      api.submitReceipt({ kind: kind!, note, items: ready.map((l) => ({ product: l.product, color: l.color, size: l.size, quantity: Number(l.quantity) })) }),
    onSuccess: (r) => {
      setSent(`انبعت (${r.items.reduce((n, i) => n + i.quantity, 0)} قطعة). الإدارة بتوافق عليه وبينضاف للمخزون.`);
      setKind(undefined);
      setLines([emptyLine()]);
      setNote("");
      void queryClient.invalidateQueries({ queryKey: ["staff-receipts"] });
    },
  });

  if (!kind)
    return (
      <div className="flex flex-col gap-2">
        <h2 className="font-bold">وصل شي من غير طلب؟</h2>
        {sent && <p className="text-sm text-ok">{sent}</p>}
        <div className="grid grid-cols-2 gap-2">
          <button onClick={() => (setKind("incoming"), setSent(undefined))} className="flex flex-col items-center gap-1 rounded-2xl border border-line bg-card p-4 text-sm font-semibold">
            <PackagePlus size={24} className="text-primary" /> بضاعة جديدة من المورد
          </button>
          <button onClick={() => (setKind("return"), setSent(undefined))} className="flex flex-col items-center gap-1 rounded-2xl border border-line bg-card p-4 text-sm font-semibold">
            <Undo2 size={24} className="text-warn" /> راجع بدون طلب
          </button>
        </div>
      </div>
    );

  return (
    <Card className="flex flex-col gap-3">
      <h2 className="font-bold">{kind === "incoming" ? "بضاعة جديدة من المورد" : "راجع بدون طلب"}</h2>
      <p className="text-xs text-muted">
        {kind === "incoming"
          ? "عدّ القطع وهي بإيدك، واختار كل لون ومقاس وكم قطعة. إذا في لون أو مقاس مو بالقائمة اكتبو بالملاحظة."
          : "قطعة رجعت وما إلها طلب بالشاشة (تبديل قديم، شحنة انعملت من تطبيق درب…). اكتب من مين أو رقم الشحنة."}
      </p>
      {lines.map((l, n) => {
        const p = products.find((x) => x.product === l.product);
        const c = p?.colors.find((x) => x.color === l.color);
        return (
          <div key={n} className="grid grid-cols-[1fr_1fr] gap-2 rounded-xl border border-line p-2">
            <select value={l.product} onChange={(e) => set(n, { product: e.target.value, color: "", size: "" })} className={clsx(select, "col-span-2")}>
              <option value="">المنتج…</option>
              {products.map((x) => (
                <option key={x.product}>{x.product}</option>
              ))}
            </select>
            <select value={l.color} onChange={(e) => set(n, { color: e.target.value, size: "" })} className={select} disabled={!p}>
              <option value="">اللون…</option>
              {p?.colors.map((x) => (
                <option key={x.color}>{x.color}</option>
              ))}
            </select>
            <select value={l.size} onChange={(e) => set(n, { size: e.target.value })} className={select} disabled={!c}>
              <option value="">المقاس…</option>
              {c?.sizes.map((x) => (
                <option key={x}>{x}</option>
              ))}
            </select>
            <input
              type="number"
              inputMode="numeric"
              min={1}
              value={l.quantity}
              onChange={(e) => set(n, { quantity: e.target.value })}
              className={clsx(select, "num text-center")}
              aria-label="كم قطعة"
            />
            <button onClick={() => setLines((x) => (x.length > 1 ? x.filter((_, i) => i !== n) : [emptyLine()]))} className="flex items-center justify-center gap-1 text-sm text-muted">
              <Trash2 size={16} /> شيل
            </button>
          </div>
        );
      })}
      <button onClick={() => setLines((x) => [...x, emptyLine()])} className="flex items-center gap-1 text-sm text-primary">
        <Plus size={16} /> قطعة تانية
      </button>
      <textarea
        value={note}
        onChange={(e) => setNote(e.target.value.slice(0, 500))}
        rows={2}
        placeholder={kind === "incoming" ? "ملاحظة (اختياري): رقم الفاتورة، المورد…" : "من وين رجعت؟ (اسم الزبون، رقم الشحنة…)"}
        className={select}
      />
      <ErrorNote error={submit.error} />
      <div className="flex gap-2">
        <button
          disabled={!ready.length || submit.isPending || (kind === "return" && !note.trim())}
          onClick={() => submit.mutate()}
          className="flex-1 rounded-xl bg-primary py-2.5 font-semibold text-white disabled:opacity-40"
        >
          ابعت ({ready.reduce((n, l) => n + Number(l.quantity), 0)} قطعة)
        </button>
        <button onClick={() => setKind(undefined)} className="rounded-xl border border-line px-4 text-sm">
          إلغاء
        </button>
      </div>
    </Card>
  );
}

const STATUS: Record<Receipt["status"], { label: string; cls: string }> = {
  pending: { label: "ناطر الإدارة", cls: "text-warn" },
  approved: { label: "انضاف للمخزون", cls: "text-ok" },
  rejected: { label: "انرفض", cls: "text-bad" },
};

function MyReceipts() {
  const q = useQuery({ queryKey: ["staff-receipts"], queryFn: () => api.receipts(10), refetchInterval: 60_000 });
  const rows = q.data ?? [];
  if (!rows.length) return null;
  return (
    <div className="flex flex-col gap-2">
      <h2 className="text-sm font-semibold text-muted">آخر شي بعتو</h2>
      {rows.map((r) => (
        <div key={r.id} className="rounded-xl border border-line p-2 text-xs">
          <div className="flex gap-2">
            <span className="font-semibold">{r.kind === "incoming" ? "بضاعة جديدة" : "راجع بدون طلب"}</span>
            <span className={STATUS[r.status].cls}>{STATUS[r.status].label}</span>
            <span className="ms-auto text-muted">{ago(r.at)}</span>
          </div>
          <div>{r.items.map((i) => `${i.color} ${i.size} ×${i.quantity}`).join("، ")}</div>
          {r.reason && <div className="text-bad">«{r.reason}»</div>}
        </div>
      ))}
    </div>
  );
}
