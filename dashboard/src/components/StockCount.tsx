// The Libya warehouse count on the keeper's phone, one color at a time: its catalog photos, an empty box per size,
// «ما في ولا قطعة» for a color he has none of, a size or color he found that isn't on the list, and notes with photos
// on that color. A list shows where he is and jumps anywhere; the last screen has his general notes and sends it all.
// He never sees the system's numbers and can't add or change a product. Everything he does is kept on the phone
// until he sends, and each photo goes up as soon as he takes it, so a page the phone closes loses nothing.
// After sending he can still add notes until the team approves or rejects the count.
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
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
  LayoutList,
  Loader2,
  MessageSquarePlus,
  Minus,
  PackagePlus,
  Plus,
  Send,
  Trash2,
  X,
  XCircle,
} from "lucide-react";
import { api, countPhotoUrl, type CountNote, type CountSheetColor, type CountSheetProduct } from "../api";
import { Button, ErrorNote } from "./ui";
import { time } from "../format";

const DRAFT = "stock-count-draft";
// from: the color card it was written on (where it shows); the color sent is the one he typed (extras) or the card's (notes).
type ExtraDraft = { id: string; from: string; product: string; color: string; size: string; quantity: string; photos: string[] };
type NoteDraft = { id: string; from: string; product: string; color: string; text: string; photos: string[] };
type Draft = { counts: Record<string, string>; extras: ExtraDraft[]; notes: NoteDraft[]; step: number };
const EMPTY: Draft = { counts: {}, extras: [], notes: [], step: 0 };
const key = (product: string, color: string, size: string) => `${product}|${color}|${size}`;
const cardKey = (product: string, color: string) => `${product}|${color}`;
const digits = (t: string) => t.replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660)).replace(/\D/g, "").slice(0, 6);
const western = (t: string) => t.replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660));
const newId = () => Math.random().toString(36).slice(2, 10);
const inputClass = "rounded-xl border border-line bg-card-2 px-3 py-2.5 outline-none focus:border-primary";

// Catalog photos are public (/catalog/<file>), so they load for him without the team's routes.
const catalogUrl = (file: string) => `/${file}`;

// The draft on the phone; one from before notes were separate keeps its counts, lines and note.
function loadDraft(): Draft {
  try {
    const d = JSON.parse(localStorage.getItem(DRAFT) ?? "null") as (Partial<Draft> & { note?: string }) | null;
    if (!d) return EMPTY;
    const notes = Array.isArray(d.notes) ? d.notes : [];
    if (!notes.length && d.note?.trim()) notes.push({ id: newId(), from: "", product: "", color: "", text: d.note, photos: [] });
    return {
      counts: d.counts ?? {},
      extras: (d.extras ?? []).map((e) => ({ ...e, id: e.id ?? newId(), from: e.from ?? cardKey(e.product, e.color), photos: e.photos ?? [] })),
      notes,
      step: d.step ?? 0,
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

// --- The page -----------------------------------------------------------------------

export function StockCount() {
  const queryClient = useQueryClient();
  const q = useQuery({ queryKey: ["count-sheet"], queryFn: api.countSheet });
  const [draft, setDraft] = useState<Draft>(loadDraft);
  useEffect(() => localStorage.setItem(DRAFT, JSON.stringify(draft)), [draft]);
  const [list, setList] = useState(false);
  const [viewer, setViewer] = useState<string>();
  const [busy, setBusy] = useState(0);
  const track = useMemo(
    () => (p: Promise<unknown>) => {
      setBusy((n) => n + 1);
      void p.finally(() => setBusy((n) => n - 1));
    },
    [],
  );

  const sheet = q.data?.sheet ?? [];
  const cards = useMemo(() => sheet.flatMap((p) => p.colors.map((c) => ({ product: p, color: c }))), [sheet]);
  const cells = useMemo(() => cards.flatMap(({ product: p, color: c }) => c.sizes.map((s) => key(p.product, c.color, s))), [cards]);
  const done = cells.filter((k) => (draft.counts[k] ?? "") !== "").length;
  const step = Math.min(draft.step, cards.length);
  const go = (n: number) => {
    setDraft((d) => ({ ...d, step: n }));
    setList(false);
    window.scrollTo({ top: 0 });
  };

  const send = useMutation({
    mutationFn: () =>
      api.sendCount({
        counts: cells.flatMap((k) => {
          const v = draft.counts[k] ?? "";
          if (v === "") return [];
          const [product, color, size] = k.split("|") as [string, string, string];
          return [{ product, color, size, counted: Number(v) }];
        }),
        extras: draft.extras.map((e) => ({
          product: e.product,
          color: e.color,
          size: e.size,
          quantity: e.quantity === "" ? null : Number(e.quantity),
          photos: e.photos,
        })),
        notes: draft.notes.map(({ text, product, color, photos }) => ({ text, product, color, photos })),
      }),
    onSuccess: () => {
      localStorage.removeItem(DRAFT);
      setDraft(EMPTY);
      void queryClient.invalidateQueries({ queryKey: ["count-sheet"] });
      window.scrollTo({ top: 0 });
    },
  });

  if (q.error) return <ErrorNote error={q.error} />;
  if (!q.data) return <p className="py-10 text-center text-muted">…</p>;
  const last = q.data.last;

  if (last?.status === "pending") return <Sent last={last} onView={setViewer} viewer={viewer} />;

  const card = cards[step];
  return (
    <Uploads.Provider value={track}>
      <div className="flex flex-col gap-4">
        {last?.status === "rejected" && step === 0 && (
          <div className="flex gap-3 rounded-2xl border border-bad/40 bg-bad/10 p-4 text-sm">
            <XCircle className="shrink-0 text-bad" size={20} />
            <div>
              <b>الإدارة رجّعت آخر جرد</b>
              {last.reason && <div className="mt-1">«{last.reason}»</div>}
              <div className="mt-1 text-muted">عدّ من جديد وابعتو.</div>
            </div>
          </div>
        )}
        {last?.status === "approved" && step === 0 && (
          <div className="flex items-center gap-2 rounded-2xl bg-ok/10 p-3 text-sm">
            <CheckCircle2 className="shrink-0 text-ok" size={18} /> آخر جرد انعتمد <span className="ltr num">{time(last.decidedAt ?? last.at)}</span>
          </div>
        )}

        <div className="sticky top-0 z-10 -mx-4 flex flex-col gap-2 bg-bg/95 px-4 py-3 backdrop-blur">
          <div className="flex items-center gap-2">
            <ClipboardCheck size={20} className="text-primary" />
            <b>جرد المستودع</b>
            <span className="num text-sm text-muted">
              {done}/{cells.length}
            </span>
            <button
              type="button"
              onClick={() => setList(!list)}
              className={clsx("ms-auto flex items-center gap-1 rounded-xl px-3 py-1.5 text-sm", list ? "bg-primary text-white" : "bg-card-2")}
            >
              <LayoutList size={16} /> {list ? "رجوع" : "كل الألوان"}
            </button>
          </div>
          <div className="h-2 overflow-hidden rounded-full bg-card-2">
            <div className="h-full bg-primary transition-all" style={{ width: `${cells.length ? (done / cells.length) * 100 : 0}%` }} />
          </div>
        </div>

        {list ? (
          <Overview sheet={sheet} draft={draft} step={step} go={go} />
        ) : card ? (
          <>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={step === 0}
                onClick={() => go(step - 1)}
                className="flex items-center gap-1 rounded-xl bg-card-2 px-3 py-2 text-sm disabled:opacity-40"
              >
                <ChevronRight size={18} /> السابق
              </button>
              <span className="num flex-1 text-center text-sm text-muted">
                لون {step + 1} من {cards.length}
              </span>
              <button type="button" onClick={() => go(step + 1)} className="flex items-center gap-1 rounded-xl bg-card-2 px-3 py-2 text-sm">
                التالي <ChevronLeft size={18} />
              </button>
            </div>
            <ColorCard key={cardKey(card.product.product, card.color.color)} product={card.product} color={card.color} draft={draft} setDraft={setDraft} onView={setViewer} />
            <Button onClick={() => go(step + 1)} className="py-4 text-lg">
              {step + 1 < cards.length ? (
                <>
                  التالي <ChevronLeft size={20} />
                </>
              ) : (
                "خلصت العدّ، روح للإرسال"
              )}
            </Button>
          </>
        ) : (
          <Summary
            cards={cards}
            draft={draft}
            setDraft={setDraft}
            go={go}
            onView={setViewer}
            footer={
              <>
                <ErrorNote error={send.error} />
                {busy > 0 && <p className="text-center text-sm text-muted">ناطرين الصور تخلص رفع…</p>}
                <Button
                  disabled={send.isPending || busy > 0 || (!done && !draft.extras.length && !draft.notes.length)}
                  onClick={() =>
                    window.confirm(
                      cells.length - done
                        ? `في ${cells.length - done} خانة فاضية، بتوصل للإدارة «ما انعدّت». تبعت الجرد هيك؟`
                        : "تبعت الجرد للإدارة؟ بعدها فيك تزيد ملاحظات بس، الأعداد ما بتتعدّل.",
                    ) && send.mutate()
                  }
                  className="py-4 text-lg"
                >
                  <Send size={18} /> {send.isPending ? "جاري الإرسال…" : "إرسال الجرد"}
                </Button>
              </>
            }
          />
        )}

        {viewer && <Viewer src={viewer} onClose={() => setViewer(undefined)} />}
      </div>
    </Uploads.Provider>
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

// --- One color ----------------------------------------------------------------------

function ColorCard({
  product,
  color,
  draft,
  setDraft,
  onView,
}: {
  product: CountSheetProduct;
  color: CountSheetColor;
  draft: Draft;
  setDraft: (f: (d: Draft) => Draft) => void;
  onView: (src: string) => void;
}) {
  const [shown, setShown] = useState(0);
  const photo = color.photos[shown];
  const here = cardKey(product.product, color.color);
  const setCount = (k: string, v: string) => setDraft((d) => ({ ...d, counts: { ...d.counts, [k]: v } }));
  const blanks = color.sizes.filter((s) => (draft.counts[key(product.product, color.color, s)] ?? "") === "");
  const extras = draft.extras.filter((e) => e.from === here);
  const notes = draft.notes.filter((n) => n.from === here);
  const setExtra = (id: string, patch: (e: ExtraDraft) => Partial<ExtraDraft>) =>
    setDraft((d) => ({ ...d, extras: d.extras.map((e) => (e.id === id ? { ...e, ...patch(e) } : e)) }));
  const setNote = (id: string, patch: (n: NoteDraft) => Partial<NoteDraft>) =>
    setDraft((d) => ({ ...d, notes: d.notes.map((n) => (n.id === id ? { ...n, ...patch(n) } : n)) }));

  return (
    <div className="glass flex flex-col overflow-hidden rounded-3xl">
      <div className="px-4 pt-4">
        <div className="text-sm text-muted">{product.product}</div>
        <h2 className="text-2xl font-bold">{color.color}</h2>
      </div>
      {photo ? (
        <button type="button" onClick={() => onView(catalogUrl(photo))} className="mt-3 block w-full bg-card-2">
          <img src={catalogUrl(photo)} alt={`${product.product} ${color.color}`} className="mx-auto max-h-[38vh] w-full object-contain" />
        </button>
      ) : (
        <div className="mt-3 grid h-24 place-items-center bg-card-2 text-sm text-muted">ما في صورة</div>
      )}
      {color.photos.length > 1 && (
        <div className="flex gap-2 overflow-x-auto px-4 pt-2">
          {color.photos.map((f, n) => (
            <button key={f} type="button" onClick={() => setShown(n)} className={clsx("shrink-0 rounded-lg ring-2", n === shown ? "ring-primary" : "ring-transparent")}>
              <img src={catalogUrl(f)} alt="" loading="lazy" className="size-12 rounded-lg object-cover" />
            </button>
          ))}
        </div>
      )}

      <div className="flex flex-col gap-3 p-4">
        <div className="text-sm text-muted">كم قطعة في من كل مقاس؟</div>
        {color.sizes.map((size) => {
          const k = key(product.product, color.color, size);
          const v = draft.counts[k] ?? "";
          return (
            <div key={size} className="flex items-center gap-3">
              <span className="num w-16 text-lg font-bold">{size}</span>
              <button
                type="button"
                onClick={() => setCount(k, String(Math.max(0, (Number(v) || 0) - 1)))}
                className="grid size-12 place-items-center rounded-xl bg-card-2 active:scale-90"
                aria-label="ناقص"
              >
                <Minus size={20} />
              </button>
              <input
                inputMode="numeric"
                value={v}
                onChange={(e) => setCount(k, digits(e.target.value))}
                onFocus={(e) => e.target.select()}
                placeholder="—"
                className={clsx(
                  "num w-20 rounded-xl border bg-card-2 py-2.5 text-center text-2xl font-bold outline-none focus:border-primary",
                  v === "" ? "border-dashed border-line" : "border-primary/60",
                )}
                aria-label={`${product.product} ${color.color} ${size}`}
              />
              <button
                type="button"
                onClick={() => setCount(k, String((Number(v) || 0) + 1))}
                className="grid size-12 place-items-center rounded-xl bg-card-2 active:scale-90"
                aria-label="زايد"
              >
                <Plus size={20} />
              </button>
            </div>
          );
        })}
        {blanks.length > 0 && (
          <button
            type="button"
            onClick={() =>
              setDraft((d) => ({ ...d, counts: { ...d.counts, ...Object.fromEntries(blanks.map((s) => [key(product.product, color.color, s), "0"])) } }))
            }
            className="rounded-xl border border-dashed border-line py-3 text-sm"
          >
            {blanks.length === color.sizes.length ? "ما في ولا قطعة من هاللون (كلو 0)" : "الباقي ما في منو (0)"}
          </button>
        )}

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
            placeholder={`ملاحظة على ${color.color}: قطعة معيوبة، ناقصها شي…`}
          />
        ))}

        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() =>
              setDraft((d) => ({ ...d, extras: [...d.extras, { id: newId(), from: here, product: product.product, color: color.color, size: "", quantity: "", photos: [] }] }))
            }
            className="flex flex-col items-center gap-1 rounded-xl bg-card-2 px-2 py-3 text-center text-sm"
          >
            <PackagePlus size={20} className="text-warn" />
            لقيت مقاس أو لون مش بالقائمة
          </button>
          <button
            type="button"
            onClick={() =>
              setDraft((d) => ({ ...d, notes: [...d.notes, { id: newId(), from: here, product: product.product, color: color.color, text: "", photos: [] }] }))
            }
            className="flex flex-col items-center gap-1 rounded-xl bg-card-2 px-2 py-3 text-center text-sm"
          >
            <MessageSquarePlus size={20} className="text-primary" />
            ملاحظة أو صورة على هاللون
          </button>
        </div>
      </div>
    </div>
  );
}

// --- Every color at a glance --------------------------------------------------------

function Overview({ sheet, draft, step, go }: { sheet: CountSheetProduct[]; draft: Draft; step: number; go: (n: number) => void }) {
  let n = -1;
  const total = sheet.reduce((m, p) => m + p.colors.length, 0);
  return (
    <div className="flex flex-col gap-4">
      {sheet.map((p) => (
        <div key={p.product} className="flex flex-col gap-2">
          <h3 className="px-1 font-bold">{p.product}</h3>
          {p.colors.map((c) => {
            n += 1;
            const i = n;
            const filled = c.sizes.filter((s) => (draft.counts[key(p.product, c.color, s)] ?? "") !== "").length;
            const here = cardKey(p.product, c.color);
            const extra = draft.extras.filter((e) => e.from === here).length + draft.notes.filter((x) => x.from === here).length;
            return (
              <button
                key={c.color}
                type="button"
                onClick={() => go(i)}
                className={clsx("flex items-center gap-3 rounded-2xl bg-card p-2 text-start", i === step && "ring-2 ring-primary")}
              >
                {c.photos[0] ? (
                  <img src={catalogUrl(c.photos[0])} alt="" loading="lazy" className="size-12 shrink-0 rounded-xl object-cover" />
                ) : (
                  <div className="size-12 shrink-0 rounded-xl bg-card-2" />
                )}
                <span className="flex-1 font-semibold">{c.color}</span>
                {extra > 0 && <MessageSquarePlus size={16} className="text-primary" />}
                <span
                  className={clsx(
                    "num rounded-lg px-2 py-1 text-sm",
                    filled === c.sizes.length ? "bg-ok/15 text-ok" : filled ? "bg-warn/15 text-warn" : "bg-card-2 text-muted",
                  )}
                >
                  {filled === c.sizes.length ? "✓" : `${filled}/${c.sizes.length}`}
                </span>
              </button>
            );
          })}
        </div>
      ))}
      <Button onClick={() => go(total)} className="py-3">
        الملاحظات العامة والإرسال
      </Button>
    </div>
  );
}

// --- Before sending -----------------------------------------------------------------

function Summary({
  cards,
  draft,
  setDraft,
  go,
  onView,
  footer,
}: {
  cards: { product: CountSheetProduct; color: CountSheetColor }[];
  draft: Draft;
  setDraft: (f: (d: Draft) => Draft) => void;
  go: (n: number) => void;
  onView: (src: string) => void;
  footer: ReactNode;
}) {
  const missing = cards
    .map((c, i) => ({ ...c, i, left: c.color.sizes.filter((s) => (draft.counts[key(c.product.product, c.color.color, s)] ?? "") === "").length }))
    .filter((c) => c.left > 0);
  const general = draft.notes.filter((n) => !n.from);
  const onColors = draft.notes.filter((n) => n.from);
  const where = (from: string) => cards.findIndex((c) => cardKey(c.product.product, c.color.color) === from);
  const setNote = (id: string, patch: (n: NoteDraft) => Partial<NoteDraft>) =>
    setDraft((d) => ({ ...d, notes: d.notes.map((n) => (n.id === id ? { ...n, ...patch(n) } : n)) }));

  return (
    <div className="flex flex-col gap-4">
      <h2 className="text-xl font-bold">قبل ما تبعت</h2>

      {missing.length > 0 ? (
        <div className="flex flex-col gap-2 rounded-2xl bg-warn/10 p-3">
          <div className="text-sm">
            <b>ألوان لسا ما خلصت</b> (اكبس عاللون لترجعلو):
          </div>
          <div className="flex flex-wrap gap-2">
            {missing.map((c) => (
              <button key={c.i} type="button" onClick={() => go(c.i)} className="rounded-xl bg-card px-3 py-1.5 text-sm">
                {c.product.product} · {c.color.color} <span className="num text-muted">({c.left})</span>
              </button>
            ))}
          </div>
        </div>
      ) : (
        <div className="flex items-center gap-2 rounded-2xl bg-ok/10 p-3 text-sm">
          <CheckCircle2 size={18} className="text-ok" /> عدّيت كل الألوان والمقاسات.
        </div>
      )}

      {draft.extras.length > 0 && (
        <div className="flex flex-col gap-1">
          <h3 className="font-semibold text-warn">قطع مش بالقائمة ({draft.extras.length})</h3>
          {draft.extras.map((e) => (
            <button key={e.id} type="button" onClick={() => go(Math.max(0, where(e.from)))} className="text-start text-sm">
              {e.product} · {e.color || "—"} · <span className="num">{e.size || "—"}</span> · <b className="num">{e.quantity || "؟"}</b> قطعة
              {e.photos.length > 0 && <span className="text-muted"> · 📷 {e.photos.length}</span>}
            </button>
          ))}
        </div>
      )}

      {onColors.length > 0 && (
        <div className="flex flex-col gap-1">
          <h3 className="font-semibold">ملاحظات على الألوان ({onColors.length})</h3>
          {onColors.map((n) => (
            <button key={n.id} type="button" onClick={() => go(Math.max(0, where(n.from)))} className="text-start text-sm">
              <b>
                {n.product} · {n.color}:
              </b>{" "}
              {n.text || "صور بس"}
              {n.photos.length > 0 && <span className="text-muted"> · 📷 {n.photos.length}</span>}
            </button>
          ))}
        </div>
      )}

      <div className="flex flex-col gap-2">
        <h3 className="font-semibold">ملاحظات عامة</h3>
        {general.map((n) => (
          <NoteBox
            key={n.id}
            note={n}
            onChange={(patch) => setNote(n.id, patch)}
            onRemove={() => setDraft((d) => ({ ...d, notes: d.notes.filter((x) => x.id !== n.id) }))}
            onView={onView}
            placeholder="ملاحظة: كرتونة ما فتحتها، بضاعة بمكان تاني…"
          />
        ))}
        <button
          type="button"
          onClick={() => setDraft((d) => ({ ...d, notes: [...d.notes, { id: newId(), from: "", product: "", color: "", text: "", photos: [] }] }))}
          className="flex items-center justify-center gap-1.5 rounded-xl bg-card-2 py-3 text-sm"
        >
          <MessageSquarePlus size={18} /> {general.length ? "ملاحظة تانية" : "زيد ملاحظة"}
        </button>
      </div>

      {footer}
    </div>
  );
}

// --- Sent, waiting for the team: he can still add notes -----------------------------

function Sent({
  last,
  onView,
  viewer,
}: {
  last: NonNullable<Awaited<ReturnType<typeof api.countSheet>>["last"]>;
  onView: (src: string) => void;
  viewer?: string;
}) {
  const queryClient = useQueryClient();
  const [note, setNote] = useState({ text: "", photos: [] as string[] });
  const [busy, setBusy] = useState(0);
  const track = useMemo(
    () => (p: Promise<unknown>) => {
      setBusy((n) => n + 1);
      void p.finally(() => setBusy((n) => n - 1));
    },
    [],
  );
  const add = useMutation({
    mutationFn: () => api.addCountNote({ text: note.text, product: "", color: "", photos: note.photos }),
    onSuccess: () => {
      setNote({ text: "", photos: [] });
      void queryClient.invalidateQueries({ queryKey: ["count-sheet"] });
    },
  });
  const notes: CountNote[] = last.notes ?? [];
  return (
    <Uploads.Provider value={track}>
      <div className="flex flex-col gap-4">
        <div className="glass flex flex-col items-center gap-3 rounded-3xl p-8 text-center">
          <Clock size={40} className="text-primary" />
          <h2 className="text-lg font-bold">الجرد وصل للإدارة</h2>
          <p className="text-sm text-muted">
            بعتّو <span className="ltr num">{time(last.at)}</span>. لما الإدارة تراجعو وتردّ، فيك تبعت جرد جديد من هون.
          </p>
        </div>

        <div className="flex flex-col gap-2">
          <h3 className="font-semibold">نسيت شي؟ زيد ملاحظة عالجرد</h3>
          <NoteBox
            note={note}
            onChange={(patch) => setNote((n) => ({ ...n, ...patch(n) }))}
            onView={onView}
            placeholder="مثلاً: لقيت كرتونة فيها 3 قطع فضي 58"
          />
          <ErrorNote error={add.error} />
          <Button disabled={add.isPending || busy > 0 || (!note.text.trim() && !note.photos.length)} onClick={() => add.mutate()}>
            <Send size={16} /> {busy > 0 ? "ناطرين الصور…" : add.isPending ? "جاري الإرسال…" : "ابعت الملاحظة"}
          </Button>
        </div>

        {(notes.length > 0 || last.note) && (
          <div className="flex flex-col gap-2">
            <h3 className="font-semibold">ملاحظاتك على هالجرد</h3>
            {last.note && <p className="whitespace-pre-wrap rounded-2xl bg-card p-3 text-sm">{last.note}</p>}
            {notes.map((n, i) => (
              <div key={i} className="flex flex-col gap-2 rounded-2xl bg-card p-3 text-sm">
                {n.color && (
                  <b>
                    {n.product} · {n.color}
                  </b>
                )}
                {n.text && <p className="whitespace-pre-wrap">{n.text}</p>}
                {n.photos.length > 0 && (
                  <div className="flex flex-wrap gap-2">
                    {n.photos.map((p) => (
                      <button key={p} type="button" onClick={() => onView(countPhotoUrl(p))}>
                        <img src={countPhotoUrl(p)} alt="" className="size-16 rounded-xl object-cover" />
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
        {viewer && <Viewer src={viewer} onClose={() => onView("")} />}
      </div>
    </Uploads.Provider>
  );
}
