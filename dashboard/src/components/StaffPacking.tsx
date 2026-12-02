// The Libya employee's phone: the confirmed orders waiting for Darb's courier. For each, the pieces to put in its bag
// with the color's photo; he ticks each piece as it goes in and presses «جهّزت». Something wrong (no such piece on
// the shelf, another size…) goes to the team instead. Packed ones stay, ticked, until the courier takes them.
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { AlertTriangle, CheckCircle2, PackageCheck, Repeat } from "lucide-react";
import { api, type PackOrder } from "../api";
import { Card, ErrorNote } from "./ui";
import { ago } from "../format";

const photoUrl = (file: string) => `/${file}`;

export function StaffPacking() {
  const q = useQuery({ queryKey: ["staff-packing"], queryFn: api.packing, refetchInterval: 60_000 });
  const rows = q.data ?? [];
  const todo = rows.filter((o) => !o.packedAt);
  return (
    <div className="flex flex-col gap-4">
      <h1 className="text-lg font-bold">تجهيز الطلبات</h1>
      <p className="text-sm text-muted">
        كل طلب مؤكد وناطر مندوب درب. حط كل قطعة بالكيس وعلّم عليها، تأكد من اللون والمقاس عالقطعة نفسها، وبعدين اكبس «جهّزت». إذا في شي مو متل
        المكتوب لا تبدّل من عندك، اكبس «في مشكلة» واكتب.
      </p>
      <ErrorNote error={q.error} />
      {q.data && !rows.length && (
        <Card>
          <p className="py-4 text-center text-sm text-muted">ما في طلبات ناطرة تجهيز 👌</p>
        </Card>
      )}
      {todo.length > 0 && <div className="text-sm font-semibold">ناطرة ({todo.length})</div>}
      {rows.map((o) => (
        <PackCard key={o.id} o={o} />
      ))}
    </div>
  );
}

function PackCard({ o }: { o: PackOrder }) {
  const queryClient = useQueryClient();
  const [ticked, setTicked] = useState<number[]>([]);
  const refresh = () => void queryClient.invalidateQueries({ queryKey: ["staff-packing"] });
  const packed = useMutation({ mutationFn: () => api.markPacked(o.id), onSuccess: refresh });
  const unpack = useMutation({ mutationFn: () => api.unmarkPacked(o.id), onSuccess: refresh });
  const issue = useMutation({ mutationFn: (text: string) => api.packIssue(o.id, text), onSuccess: refresh });
  const all = o.items.every((_, n) => ticked.includes(n));
  const toggle = (n: number) => setTicked((t) => (t.includes(n) ? t.filter((x) => x !== n) : [...t, n]));

  return (
    <Card className={clsx("flex flex-col gap-3", o.packedAt ? "border-ok/50 opacity-80" : o.issue && "border-bad/60")}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="text-lg font-bold">
          طلب <span className="num">#{o.id}</span>
        </span>
        <span>{o.name}</span>
        <span className="text-sm text-muted">{o.city}</span>
        {o.darbRef ? <span className="ltr num text-xs text-muted">{o.darbRef}</span> : <span className="text-xs text-warn">لسا ما انبعت لدرب</span>}
        <span className="ms-auto text-xs text-muted">{ago(o.createdAt)}</span>
      </div>
      {o.exchangeOf && (
        <div className="flex items-start gap-2 rounded-xl bg-info/10 p-2 text-xs text-info">
          <Repeat size={16} className="shrink-0" />
          <span>
            تبديل لطلب #{o.exchangeOf}: المندوب بياخد من الزبون{" "}
            <b>{o.exchangeBack.map((i) => `${i.color} ${i.size}${i.quantity > 1 ? ` ×${i.quantity}` : ""}`).join("، ")}</b> ويرجّعها. لما توصلك
            اكبس «استلمت القطعة القديمة» بشاشة الاستلام.
          </span>
        </div>
      )}
      {o.issue && !o.packedAt && (
        <div className="flex items-start gap-2 rounded-xl bg-bad/10 p-2 text-sm text-bad">
          <AlertTriangle size={16} className="shrink-0" /> {o.issue} (ناطرين الإدارة)
        </div>
      )}
      <ul className="flex flex-col gap-2">
        {o.items.map((i, n) => {
          const on = Boolean(o.packedAt) || ticked.includes(n);
          return (
            <li key={n}>
              <button
                type="button"
                disabled={Boolean(o.packedAt)}
                onClick={() => toggle(n)}
                className={clsx("flex w-full items-center gap-3 rounded-2xl border p-2 text-start", on ? "border-ok bg-ok/10" : "border-line bg-card-2")}
              >
                {i.photo ? (
                  <img src={photoUrl(i.photo)} alt="" loading="lazy" className="size-16 shrink-0 rounded-xl object-cover" />
                ) : (
                  <div className="size-16 shrink-0 rounded-xl bg-card" />
                )}
                <div className="flex flex-1 flex-col">
                  <span className="text-xs text-muted">{i.cell?.product ?? i.product}</span>
                  <span className="text-lg font-bold">{i.cell?.color ?? i.color}</span>
                  <span className="text-base">
                    مقاس <b className="num text-xl">{i.cell?.size ?? i.size}</b>
                    {i.quantity > 1 && (
                      <b className="num ms-2 rounded-lg bg-warn/20 px-2 text-warn">×{i.quantity}</b>
                    )}
                  </span>
                  {!i.cell && <span className="text-xs text-bad">هالقطعة مو مربوطة بالمخزون، تأكد من الإدارة</span>}
                </div>
                <CheckCircle2 size={28} className={on ? "text-ok" : "text-line"} />
              </button>
            </li>
          );
        })}
      </ul>
      <ErrorNote error={packed.error ?? issue.error ?? unpack.error} />
      {o.packedAt ? (
        <div className="flex items-center gap-2 text-sm text-ok">
          <PackageCheck size={18} /> جهّزتو {ago(o.packedAt)}
          <button className="ms-auto text-xs text-muted underline" onClick={() => unpack.mutate()} disabled={unpack.isPending}>
            تراجع
          </button>
        </div>
      ) : (
        <div className="flex gap-2">
          <button
            disabled={!all || packed.isPending}
            onClick={() => packed.mutate()}
            className="flex flex-1 items-center justify-center gap-2 rounded-xl bg-primary py-2.5 font-semibold text-white disabled:opacity-40"
          >
            <PackageCheck size={18} /> {all ? "جهّزت" : `علّم كل القطع (${ticked.length}/${o.items.length})`}
          </button>
          <button
            disabled={issue.isPending}
            onClick={() => {
              const text = window.prompt("شو المشكلة؟ (مثلاً: ما في أسود 58، في 60 بس)");
              if (text?.trim()) issue.mutate(text);
            }}
            className="rounded-xl border border-bad/50 px-3 text-sm text-bad"
          >
            في مشكلة
          </button>
        </div>
      )}
    </Card>
  );
}
