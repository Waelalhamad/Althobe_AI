// The Libya warehouse count on the keeper's phone, one model at a time: he picks the model in front of him, writes its
// numbers in one table (a row per color, a box per size) or types them like a WhatsApp message that fills the table,
// and sends that model alone; the others don't wait for the team's answer. A size or color not on the list and notes
// with photos are added under the table. He never sees the system's numbers and can't add or change a product.
// Everything is kept on the phone until he sends, and each photo goes up as soon as he takes it, so a page the phone
// closes loses nothing. After sending he can still add notes until the team approves or rejects that count.
import { createContext, useContext, useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import {
  Camera,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  ClipboardCheck,
  Clock,
  ImagePlus,
  Loader2,
  MessageSquarePlus,
  MessageSquareText,
  PackagePlus,
  Send,
  Trash2,
  X,
  XCircle,
} from "lucide-react";
import { api, countPhotoUrl, type CountSheetProduct, type CountStatus } from "../api";
import { parseCountText } from "../countText";
import { Button, ErrorNote } from "./ui";
import { time } from "../format";

const DRAFT = "stock-count-draft";
type ExtraDraft = { id: string; product: string; color: string; size: string; quantity: string; photos: string[] };
type NoteDraft = { id: string; product: string; color: string; text: string; photos: string[] };
type Draft = { counts: Record<string, string>; extras: ExtraDraft[]; notes: NoteDraft[]; open: string };
const EMPTY: Draft = { counts: {}, extras: [], notes: [], open: "" };
const key = (product: string, color: string, size: string) => `${product}|${color}|${size}`;
const digits = (t: string) => t.replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660)).replace(/\D/g, "").slice(0, 6);
const western = (t: string) => t.replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660));
const newId = () => Math.random().toString(36).slice(2, 10);
const inputClass = "rounded-xl border border-line bg-card-2 px-3 py-2.5 outline-none focus:border-primary";

// Catalog photos are public (/catalog/<file>), so they load for him without the team's routes.
const catalogUrl = (file: string) => `/${file}`;

// The draft on the phone (open: the model he is counting); one from an older page keeps its counts, lines and notes.
function loadDraft(): Draft {
  try {
    const d = JSON.parse(localStorage.getItem(DRAFT) ?? "null") as Partial<Draft> | null;
    if (!d) return EMPTY;
    return {
      counts: d.counts ?? {},
      extras: (d.extras ?? []).map((e) => ({ ...e, id: e.id ?? newId(), photos: e.photos ?? [] })),
      notes: Array.isArray(d.notes) ? d.notes : [],
      open: d.open ?? "",
    };
  } catch {
    return EMPTY;
  }
}

// --- Photos -------------------------------------------------------------------------

const PHOTO_TYPES = ["image/jpeg", "image/png", "image/webp"];
const readAsDataUrl = (file: Blob) =>
  new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });

// A phone photo is several MB: shrunk to 1280px JPEG. One the browser can't draw goes as it is, if it's a JPEG, PNG
// or WebP that isn't too big; otherwise he's told how to get it in.
async function prepare(file: File): Promise<string> {
  try {
    const url = URL.createObjectURL(file);
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const i = new Image();
        i.onload = () => resolve(i);
        i.onerror = reject;
        i.src = url;
      });
      const scale = Math.min(1, 1280 / Math.max(img.naturalWidth, img.naturalHeight));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
      canvas.getContext("2d")!.drawImage(img, 0, 0, canvas.width, canvas.height);
      const data = canvas.toDataURL("image/jpeg", 0.8);
      if (data.length < 100) throw new Error("empty canvas");
      return data;
    } finally {
      URL.revokeObjectURL(url);
    }
  } catch {
    if (PHOTO_TYPES.includes(file.type) && file.size <= 6 * 1024 * 1024) return readAsDataUrl(file);
    throw new Error("ما قدرنا نقرا هالصورة. صوّرها بكاميرا التلفون، وبعدين اختارها من «من الصور».");
  }
}

// Uploads still running anywhere on the page: sending waits for them.
const Uploads = createContext<(p: Promise<unknown>) => void>(() => {});

function Photos({
  photos,
  setPhotos,
  max,
  onView,
}: {
  photos: string[];
  setPhotos: (f: (p: string[]) => string[]) => void;
  max: number;
  onView: (src: string) => void;
}) {
  const track = useContext(Uploads);
  const [loading, setLoading] = useState(0);
  const [error, setError] = useState("");
  const add = (files: FileList | null) => {
    const list = [...(files ?? [])].slice(0, Math.max(0, max - photos.length - loading));
    if (!list.length) return;
    setError("");
    setLoading((n) => n + list.length);
    // One at a time: several full-size photos decoded at once can run a phone out of memory.
    const job = (async () => {
      for (const file of list) {
        try {
          const { file: path } = await api.uploadCountPhoto(await prepare(file));
          setPhotos((p) => [...p, path]);
        } catch (e) {
          setError(e instanceof Error ? e.message : "الصورة ما انرفعت، جرّب مرة تانية");
        } finally {
          setLoading((n) => n - 1);
        }
      }
    })();
    track(job);
  };
  const full = photos.length + loading >= max;
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap gap-2">
        {photos.map((p) => (
          <div key={p} className="relative">
            <button type="button" onClick={() => onView(countPhotoUrl(p))}>
              <img src={countPhotoUrl(p)} alt="" className="size-16 rounded-xl bg-card-2 object-cover" />
            </button>
            <button
              type="button"
              onClick={() => setPhotos((list) => list.filter((x) => x !== p))}
              className="absolute -top-2 -left-2 grid size-6 place-items-center rounded-full bg-bad text-white"
              aria-label="شيل الصورة"
            >
              <X size={14} />
            </button>
          </div>
        ))}
        {Array.from({ length: loading }, (_, n) => (
          <div key={`l${n}`} className="grid size-16 place-items-center rounded-xl bg-card-2 text-muted">
            <Loader2 size={20} className="animate-spin" />
          </div>
        ))}
      </div>
      {!full && (
        <div className="flex gap-2">
          <label className="flex flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-xl bg-card-2 py-2.5 text-sm">
            <Camera size={18} /> صوّر
            <input type="file" accept="image/*" capture="environment" className="hidden" onChange={(e) => {
                add(e.target.files);
                e.target.value = "";
              }} />
          </label>
          <label className="flex flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-xl bg-card-2 py-2.5 text-sm">
            <ImagePlus size={18} /> من الصور
            <input type="file" accept="image/*" multiple className="hidden" onChange={(e) => {
                add(e.target.files);
                e.target.value = "";
              }} />
          </label>
        </div>
      )}
      {error && <p className="text-sm text-bad">{error}</p>}
    </div>
  );
}

// --- A note -------------------------------------------------------------------------

function NoteBox({
  note,
  onChange,
  onRemove,
  onView,
  placeholder,
}: {
  note: { text: string; photos: string[] };
  onChange: (patch: (n: { text: string; photos: string[] }) => Partial<NoteDraft>) => void;
  onRemove?: () => void;
  onView: (src: string) => void;
  placeholder: string;
}) {
  return (
    <div className="flex flex-col gap-2 rounded-2xl border border-line bg-card p-3">
      <div className="flex items-start gap-2">
        <textarea
          value={note.text}
          onChange={(e) => {
            const text = e.target.value;
            onChange(() => ({ text }));
          }}
          rows={2}
          placeholder={placeholder}
          className={clsx(inputClass, "min-w-0 flex-1 resize-y")}
        />
        {onRemove && (
          <button type="button" onClick={onRemove} className="p-2 text-muted" aria-label="شيل الملاحظة">
            <Trash2 size={18} />
          </button>
        )}
      </div>
      <Photos photos={note.photos} setPhotos={(f) => onChange((n) => ({ photos: f(n.photos) }))} max={8} onView={onView} />
    </div>
  );
}

// --- The models ---------------------------------------------------------------------

type Last = NonNullable<CountStatus>;
const cellsOf = (p: CountSheetProduct) => p.colors.flatMap((c) => c.sizes.map((s) => key(p.product, c.color, s)));

export function StockCount() {
  const q = useQuery({ queryKey: ["count-sheet"], queryFn: api.countSheet });
  const [draft, setDraft] = useState<Draft>(loadDraft);
  useEffect(() => localStorage.setItem(DRAFT, JSON.stringify(draft)), [draft]);
  const [viewer, setViewer] = useState<string>();
  const [sent, setSent] = useState("");
  const [busy, setBusy] = useState(0);
  const track = useMemo(
    () => (p: Promise<unknown>) => {
      setBusy((n) => n + 1);
      void p.finally(() => setBusy((n) => n - 1));
    },
    [],
  );
  const open = (product: string) => {
    setDraft((d) => ({ ...d, open: product }));
    window.scrollTo({ top: 0 });
  };

  if (q.error) return <ErrorNote error={q.error} />;
  if (!q.data) return <p className="py-10 text-center text-muted">…</p>;
  const { sheet, models } = q.data;
  const product = sheet.find((p) => p.product === draft.open);

  return (
    <Uploads.Provider value={track}>
      {product ? (
        <Model
          key={product.product}
          product={product}
          last={models[product.product]}
          draft={draft}
          setDraft={setDraft}
          busy={busy > 0}
          onView={setViewer}
          back={() => open("")}
          onSent={() => {
            setSent(product.product);
            open("");
          }}
        />
      ) : (
        <Models sheet={sheet} models={models} draft={draft} sent={sent} open={open} />
      )}
      {viewer && <Viewer src={viewer} onClose={() => setViewer(undefined)} />}
    </Uploads.Provider>
  );
}

function Models({ sheet, models, draft, sent, open }: { sheet: CountSheetProduct[]; models: Record<string, Last>; draft: Draft; sent: string; open: (p: string) => void }) {
  return (
    <div className="flex flex-col gap-3">
      <div>
        <h2 className="flex items-center gap-2 text-xl font-bold">
          <ClipboardCheck size={22} className="text-primary" /> أي موديل بدك تعدّ؟
        </h2>
        <p className="mt-1 text-sm text-muted">عدّ موديل واحد وابعتو، وبعدين غيرو. مو لازم تخلصهم كلهم بنفس اليوم.</p>
      </div>
      {sent && (
        <div className="flex items-center gap-2 rounded-2xl bg-ok/10 p-3 text-sm">
          <CheckCircle2 className="shrink-0 text-ok" size={18} /> انبعت جرد «{sent}». اختار غيرو إذا بدك تكمّل.
        </div>
      )}
      {sheet.map((p) => {
        const cells = cellsOf(p);
        const filled = cells.filter((k) => (draft.counts[k] ?? "") !== "").length;
        const last = models[p.product];
        const photos = p.colors.flatMap((c) => c.photos.slice(0, 1)).slice(0, 3);
        return (
          <button key={p.product} type="button" onClick={() => open(p.product)} className="flex items-center gap-3 rounded-2xl bg-card p-3 text-start">
            <div className="flex shrink-0 gap-1">
              {photos.length ? (
                photos.map((f) => <img key={f} src={catalogUrl(f)} alt="" loading="lazy" className="h-16 w-11 rounded-lg object-cover object-top" />)
              ) : (
                <div className="h-16 w-11 rounded-lg bg-card-2" />
              )}
            </div>
            <div className="min-w-0 flex-1">
              <b className="block">{p.product}</b>
              <div className="mt-0.5 text-xs">
                {filled > 0 && last?.status !== "pending" ? (
                  <span className="text-warn">
                    بلّشت فيه: <span className="num">{filled}</span> من <span className="num">{cells.length}</span>
                  </span>
                ) : !last ? (
                  <span className="text-muted">لسا ما انعدّ</span>
                ) : last.status === "pending" ? (
                  <span className="text-primary">انبعت، ناطر الإدارة</span>
                ) : last.status === "rejected" ? (
                  <span className="text-bad">الإدارة رجّعتو، عدّو من جديد</span>
                ) : (
                  <span className="text-ok">
                    آخر جرد <span className="ltr num">{time(last.at)}</span>
                  </span>
                )}
              </div>
            </div>
            <ChevronLeft size={20} className="shrink-0 text-muted" />
          </button>
        );
      })}
    </div>
  );
}

function Viewer({ src, onClose }: { src: string; onClose: () => void }) {
  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/90 p-2" onClick={onClose}>
      <img src={src} alt="" className="max-h-full max-w-full rounded-xl object-contain" />
      <button className="absolute top-4 left-4 text-white" aria-label="إغلاق">
        <X size={28} />
      </button>
    </div>
  );
}

// --- One model ----------------------------------------------------------------------

function Model({
  product: p,
  last,
  draft,
  setDraft,
  busy,
  onView,
  back,
  onSent,
}: {
  product: CountSheetProduct;
  last?: Last;
  draft: Draft;
  setDraft: (f: (d: Draft) => Draft) => void;
  busy: boolean;
  onView: (src: string) => void;
  back: () => void;
  onSent: () => void;
}) {
  const queryClient = useQueryClient();
  const cells = cellsOf(p);
  const value = (k: string) => draft.counts[k] ?? "";
  const done = cells.filter((k) => value(k) !== "").length;
  const pieces = cells.reduce((n, k) => n + Number(value(k) || 0), 0);
  const extras = draft.extras.filter((e) => e.product === p.product);
  const notes = draft.notes.filter((n) => n.product === p.product);
  const fill = (values: Record<string, string>) => setDraft((d) => ({ ...d, counts: { ...d.counts, ...values } }));
  const setExtra = (id: string, patch: (e: ExtraDraft) => Partial<ExtraDraft>) =>
    setDraft((d) => ({ ...d, extras: d.extras.map((e) => (e.id === id ? { ...e, ...patch(e) } : e)) }));
  const setNote = (id: string, patch: (n: NoteDraft) => Partial<NoteDraft>) =>
    setDraft((d) => ({ ...d, notes: d.notes.map((n) => (n.id === id ? { ...n, ...patch(n) } : n)) }));

  const send = useMutation({
    mutationFn: () =>
      api.sendCount({
        product: p.product,
        counts: p.colors.flatMap((c) =>
          c.sizes.flatMap((size) => {
            const v = value(key(p.product, c.color, size));
            return v === "" ? [] : [{ product: p.product, color: c.color, size, counted: Number(v) }];
          }),
        ),
        extras: extras.map((e) => ({ product: e.product, color: e.color, size: e.size, quantity: e.quantity === "" ? null : Number(e.quantity), photos: e.photos })),
        notes: notes.map(({ text, product, color, photos }) => ({ text, product, color, photos })),
      }),
    onSuccess: async () => {
      // Only this model's draft goes; what he started on another stays.
      setDraft((d) => ({
        ...d,
        counts: Object.fromEntries(Object.entries(d.counts).filter(([k]) => !k.startsWith(`${p.product}|`))),
        extras: d.extras.filter((e) => e.product !== p.product),
        notes: d.notes.filter((n) => n.product !== p.product),
      }));
      await queryClient.invalidateQueries({ queryKey: ["count-sheet"] });
      onSent();
    },
  });

  const head = (
    <div className="sticky top-0 z-10 -mx-4 flex flex-col gap-2 bg-bg/95 px-4 py-3 backdrop-blur">
      <div className="flex items-center gap-2">
        <button type="button" onClick={back} className="flex shrink-0 items-center gap-1 rounded-xl bg-card-2 px-3 py-2 text-sm">
          <ChevronRight size={18} /> الموديلات
        </button>
        <b className="min-w-0 flex-1">{p.product}</b>
        {last?.status !== "pending" && (
          <span className="num shrink-0 text-sm text-muted">
            {done}/{cells.length}
          </span>
        )}
      </div>
      {last?.status !== "pending" && (
        <div className="h-2 overflow-hidden rounded-full bg-card-2">
          <div className="h-full bg-primary transition-all" style={{ width: `${cells.length ? (done / cells.length) * 100 : 0}%` }} />
        </div>
      )}
    </div>
  );
  if (last?.status === "pending")
    return (
      <div className="flex flex-col gap-4">
        {head}
        <Sent last={last} product={p.product} onView={onView} />
      </div>
    );

  return (
    <div className="flex flex-col gap-4">
      {head}
      {last?.status === "rejected" && (
        <div className="flex gap-3 rounded-2xl border border-bad/40 bg-bad/10 p-4 text-sm">
          <XCircle className="shrink-0 text-bad" size={20} />
          <div>
            <b>الإدارة رجّعت آخر جرد لهالموديل</b>
            {last.reason && <div className="mt-1">«{last.reason}»</div>}
            <div className="mt-1 text-muted">عدّو من جديد وابعتو.</div>
          </div>
        </div>
      )}

      <WriteIt product={p} fill={fill} />
      <Table product={p} value={value} fill={fill} onView={onView} />

      {extras.map((e) => (
        <div key={e.id} className="flex flex-col gap-2 rounded-2xl border border-dashed border-warn/60 p-3">
          <div className="flex items-center text-sm font-semibold text-warn">
            قطعة مش بالقائمة
            <button
              type="button"
              onClick={() => setDraft((d) => ({ ...d, extras: d.extras.filter((x) => x.id !== e.id) }))}
              className="ms-auto p-1 text-muted"
              aria-label="شيل"
            >
              <Trash2 size={16} />
            </button>
          </div>
          <div className="grid grid-cols-3 gap-2">
            <input value={e.color} onChange={(ev) => setExtra(e.id, () => ({ color: ev.target.value }))} placeholder="اللون" className={clsx(inputClass, "col-span-3")} />
            <input value={e.size} onChange={(ev) => setExtra(e.id, () => ({ size: western(ev.target.value) }))} placeholder="المقاس" className={clsx(inputClass, "num col-span-2")} />
            <input
              inputMode="numeric"
              value={e.quantity}
              onChange={(ev) => setExtra(e.id, () => ({ quantity: digits(ev.target.value) }))}
              placeholder="العدد"
              className={clsx(inputClass, "num text-center")}
            />
          </div>
          <Photos photos={e.photos} setPhotos={(f) => setExtra(e.id, (x) => ({ photos: f(x.photos) }))} max={4} onView={onView} />
        </div>
      ))}
      {notes.map((note) => (
        <NoteBox
          key={note.id}
          note={note}
          onChange={(patch) => setNote(note.id, patch)}
          onRemove={() => setDraft((d) => ({ ...d, notes: d.notes.filter((x) => x.id !== note.id) }))}
          onView={onView}
          placeholder="ملاحظة: قطعة معيوبة، كرتونة ما فتحتها…"
        />
      ))}
      <div className="grid grid-cols-2 gap-2">
        <button
          type="button"
          onClick={() => setDraft((d) => ({ ...d, extras: [...d.extras, { id: newId(), product: p.product, color: "", size: "", quantity: "", photos: [] }] }))}
          className="flex flex-col items-center gap-1 rounded-xl bg-card-2 px-2 py-3 text-center text-sm"
        >
          <PackagePlus size={20} className="text-warn" />
          لقيت مقاس أو لون مش بالقائمة
        </button>
        <button
          type="button"
          onClick={() => setDraft((d) => ({ ...d, notes: [...d.notes, { id: newId(), product: p.product, color: "", text: "", photos: [] }] }))}
          className="flex flex-col items-center gap-1 rounded-xl bg-card-2 px-2 py-3 text-center text-sm"
        >
          <MessageSquarePlus size={20} className="text-primary" />
          ملاحظة أو صورة
        </button>
      </div>

      <ErrorNote error={send.error} />
      {busy && <p className="text-center text-sm text-muted">ناطرين الصور تخلص رفع…</p>}
      <Button
        disabled={send.isPending || busy || (!done && !extras.length && !notes.length)}
        onClick={() =>
          window.confirm(
            `${p.product}: ${pieces} قطعة.\n${
              cells.length - done ? `في ${cells.length - done} خانة فاضية، بتوصل للإدارة «ما انعدّت». إذا ما عندك منها اكتب 0.\n` : ""
            }تبعتو هيك؟ الأعداد ما بتتعدّل بعد الإرسال.`,
          ) && send.mutate()
        }
        className="py-4 text-lg"
      >
        <Send size={18} /> {send.isPending ? "جاري الإرسال…" : "ابعت جرد هالموديل"}
      </Button>
    </div>
  );
}

// A row per color, a box per size. The arrow on the phone's keyboard goes to the next box.
function Table({
  product: p,
  value,
  fill,
  onView,
}: {
  product: CountSheetProduct;
  value: (k: string) => string;
  fill: (values: Record<string, string>) => void;
  onView: (src: string) => void;
}) {
  const sizes = [...new Set(p.colors.flatMap((c) => c.sizes))].sort((a, b) => (Number(a) || Infinity) - (Number(b) || Infinity) || a.localeCompare(b));
  const one = sizes.length === 1 && !/^\d+$/.test(sizes[0]!);
  return (
    <div className="-mx-2 overflow-x-auto rounded-2xl bg-card p-2">
      <table className="w-full border-separate border-spacing-1">
        <thead>
          <tr>
            <th className="text-start text-sm font-normal text-muted">اللون</th>
            {sizes.map((s) => (
              <th key={s} className="num text-base font-bold">
                {one ? "العدد" : s}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {p.colors.map((c) => {
            const blanks = c.sizes.map((s) => key(p.product, c.color, s)).filter((k) => value(k) === "");
            return (
              <tr key={c.color}>
                <td className="w-20 align-top">
                  <button type="button" disabled={!c.photos[0]} onClick={() => onView(catalogUrl(c.photos[0]!))} className="block w-full text-start">
                    {c.photos[0] ? (
                      <img src={catalogUrl(c.photos[0])} alt={c.color} loading="lazy" className="h-16 w-full rounded-lg object-cover object-top" />
                    ) : (
                      <div className="h-6" />
                    )}
                    <b className="text-sm leading-tight">{c.color}</b>
                  </button>
                </td>
                {sizes.map((s) => {
                  const k = key(p.product, c.color, s);
                  if (!c.sizes.includes(s)) return <td key={s} className="text-center text-muted">·</td>;
                  const v = value(k);
                  return (
                    <td key={s} className="align-top">
                      <input
                        inputMode="numeric"
                        enterKeyHint="next"
                        value={v}
                        onChange={(e) => fill({ [k]: digits(e.target.value) })}
                        onFocus={(e) => e.target.select()}
                        className={clsx(
                          "num h-12 w-full min-w-11 rounded-xl border bg-card-2 text-center text-xl font-bold outline-none focus:border-primary",
                          v === "" ? "border-dashed border-line" : "border-primary/60",
                        )}
                        aria-label={`${c.color} ${s}`}
                      />
                    </td>
                  );
                })}
                <td className="w-10 align-top">
                  {blanks.length > 0 && (
                    <button
                      type="button"
                      onClick={() => fill(Object.fromEntries(blanks.map((k) => [k, "0"])))}
                      className="h-12 w-full rounded-xl border border-dashed border-line text-xs text-muted"
                      aria-label={`الباقي من ${c.color} صفر`}
                    >
                      الباقي 0
                    </button>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

// The count typed or pasted like a WhatsApp message: it fills the table, and says what it couldn't read.
function WriteIt({ product: p, fill }: { product: CountSheetProduct; fill: (values: Record<string, string>) => void }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [result, setResult] = useState<{ filled: number; problems: string[] }>();
  const sample = p.colors.slice(0, 2).map((c) => `${c.color} ${c.sizes.length === 1 && !/^\d+$/.test(c.sizes[0]!) ? "3" : c.sizes.slice(0, 3).map((s) => `${s}/3`).join(" ")}`);
  if (!open)
    return (
      <button type="button" onClick={() => setOpen(true)} className="flex items-center justify-center gap-2 rounded-2xl bg-card-2 py-3 text-sm">
        <MessageSquareText size={18} className="text-primary" /> أسهل عليك تكتبها متل رسالة؟
      </button>
    );
  return (
    <div className="flex flex-col gap-2 rounded-2xl border border-line bg-card p-3">
      <div className="flex items-center text-sm">
        <b>اكتب اللون وجنبو المقاس/العدد، أو الصق رسالة</b>
        <button type="button" onClick={() => setOpen(false)} className="ms-auto p-1 text-muted" aria-label="إغلاق">
          <X size={18} />
        </button>
      </div>
      <textarea value={text} onChange={(e) => setText(e.target.value)} rows={4} placeholder={sample.join("\n")} className={clsx(inputClass, "resize-y")} />
      <Button
        disabled={!text.trim()}
        onClick={() => {
          const r = parseCountText(text, p.colors);
          fill(Object.fromEntries(r.counts.map((c) => [key(p.product, c.color, c.size), String(c.counted)])));
          setResult({ filled: r.counts.length, problems: r.problems });
        }}
      >
        عبّي الجدول
      </Button>
      {result && (
        <div className="flex flex-col gap-1 text-sm">
          <span className={result.filled ? "text-ok" : "text-bad"}>
            {result.filled ? `تعبّت ${result.filled} خانة بالجدول تحت. راجعها قبل ما تبعت.` : "ما قدرنا نقرا ولا عدد."}
          </span>
          {result.problems.map((t, i) => (
            <span key={i} className="text-warn">
              {t}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

// --- Sent, waiting for the team: he can still add notes -----------------------------

function Sent({ last, product, onView }: { last: Last; product: string; onView: (src: string) => void }) {
  const queryClient = useQueryClient();
  const track = useContext(Uploads);
  const [note, setNote] = useState({ text: "", photos: [] as string[] });
  const [busy, setBusy] = useState(0);
  const trackHere = useMemo(
    () => (p: Promise<unknown>) => {
      track(p);
      setBusy((n) => n + 1);
      void p.finally(() => setBusy((n) => n - 1));
    },
    [track],
  );
  const add = useMutation({
    mutationFn: () => api.addCountNote({ id: last.id, text: note.text, product, color: "", photos: note.photos }),
    onSuccess: () => {
      setNote({ text: "", photos: [] });
      void queryClient.invalidateQueries({ queryKey: ["count-sheet"] });
    },
  });
  return (
    <Uploads.Provider value={trackHere}>
      <div className="glass flex flex-col items-center gap-3 rounded-3xl p-6 text-center">
        <Clock size={36} className="text-primary" />
        <h2 className="text-lg font-bold">جرد هالموديل وصل للإدارة</h2>
        <p className="text-sm text-muted">
          بعتّو <span className="ltr num">{time(last.at)}</span>. فيك تعدّ موديل تاني هلق.
        </p>
      </div>
      <div className="flex flex-col gap-2">
        <h3 className="font-semibold">نسيت شي؟ زيد ملاحظة</h3>
        <NoteBox note={note} onChange={(patch) => setNote((n) => ({ ...n, ...patch(n) }))} onView={onView} placeholder="مثلاً: لقيت كرتونة فيها 3 قطع فضي 58" />
        <ErrorNote error={add.error} />
        <Button disabled={add.isPending || busy > 0 || (!note.text.trim() && !note.photos.length)} onClick={() => add.mutate()}>
          <Send size={16} /> {busy > 0 ? "ناطرين الصور…" : add.isPending ? "جاري الإرسال…" : "ابعت الملاحظة"}
        </Button>
      </div>
      {(last.notes.length > 0 || last.note) && (
        <div className="flex flex-col gap-2">
          <h3 className="font-semibold">ملاحظاتك على هالجرد</h3>
          {last.note && <p className="whitespace-pre-wrap rounded-2xl bg-card p-3 text-sm">{last.note}</p>}
          {last.notes.map((n, i) => (
            <div key={i} className="flex flex-col gap-2 rounded-2xl bg-card p-3 text-sm">
              {n.color && <b>{n.color}</b>}
              {n.text && <p className="whitespace-pre-wrap">{n.text}</p>}
              {n.photos.length > 0 && (
                <div className="flex flex-wrap gap-2">
                  {n.photos.map((f) => (
                    <button key={f} type="button" onClick={() => onView(countPhotoUrl(f))}>
                      <img src={countPhotoUrl(f)} alt="" className="size-16 rounded-xl object-cover" />
                    </button>
                  ))}
                </div>
              )}
              {n.late && (
                <span className="text-xs text-muted">
                  انضافت بعد الإرسال · <span className="ltr num">{time(n.at)}</span>
                </span>
              )}
            </div>
          ))}
        </div>
      )}
    </Uploads.Provider>
  );
}
