import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { AlertTriangle, Boxes, ImagePlus, Pencil, Loader2, Plus, Save, Trash2, X } from "lucide-react";
import { api, mediaUrl, type CatalogItem, type Receipt, type StockMove, type StockProduct, type UnmatchedItem } from "../api";
import { prepareImage } from "../image";
import { Badge, Button, Card, Empty, ErrorNote, PageHeader } from "../components/ui";
import { ago, num } from "../format";
import { IncomingReturns } from "../components/IncomingReturns";

const inputClass = "rounded-xl border border-line bg-card-2 px-3 py-2 text-sm outline-none focus:border-primary";

// A product's table while the team edits it: quantities as typed, by "color|size"; offer: the pieces marked for the
// special price (النمر المكسرة), by the same key, and that price as typed.
// hidden: the colors sold only to a customer who names them (never shown or offered).
// base: each saved cell's quantity when the page loaded it: saving moves a cell by what was typed − base, so an order
// taken meanwhile is never undone.
type Draft = {
  product: string;
  colors: string[];
  sizes: string[];
  q: Record<string, string>;
  base?: Record<string, number>;
  offer?: string[];
  offerPrice?: string;
  hidden?: string[];
};

const REASONS = ["بضاعة جديدة وصلت", "تصحيح بعد عدّ", "غلط بالإدخال", "قطعة تالفة أو ضايعة", "غير هيك"];

const key = (color: string, size: string) => `${color}|${size}`;

function toDraft(p: StockProduct): Draft {
  return {
    product: p.product,
    colors: p.colors,
    sizes: p.sizes,
    q: Object.fromEntries(p.cells.map((c) => [key(c.color, c.size), String(c.quantity)])),
    base: Object.fromEntries(p.cells.map((c) => [key(c.color, c.size), c.quantity])),
    offer: p.clearance?.cells.map((c) => key(c.color, c.size)) ?? [],
    offerPrice: p.clearance ? String(p.clearance.price) : "",
    hidden: p.colors.filter((c) => p.cells.some((x) => x.color === c && x.hidden)),
  };
}

export function Stock() {
  const q = useQuery({ queryKey: ["stock"], queryFn: api.stock });
  const [adding, setAdding] = useState<Draft>();

  const tracked = q.data?.products ?? [];
  const untracked = (q.data?.suggestions ?? []).filter((s) => !tracked.some((p) => p.product === s.product));

  return (
    <div className="mx-auto flex max-w-5xl flex-col gap-6">
      <PageHeader
        title="المخزون"
        subtitle="شو باقي من كل لون ومقاس. كل طلب بينقّص من هون لحالو، والطلب الملغي بيرجّع. المساعد ما بيبيع شي خلص، وبيقول للزبون إنو خلص وبيعرض الموجود."
      />
      <ErrorNote error={q.error} />

      <PendingReceipts />

      <IncomingReturns />

      <Unmatched items={q.data?.unmatched ?? []} />

      {tracked.map((p) => (
        <ProductTable key={p.product} initial={toDraft(p)} saved={p} />
      ))}

      {adding && <ProductTable initial={adding} onCancel={() => setAdding(undefined)} onSaved={() => setAdding(undefined)} />}

      {!adding && (
        <Card className="flex flex-col gap-3">
          <h2 className="font-semibold">{tracked.length ? "منتج تاني" : "ابدأ بالمخزون"}</h2>
          <div className="flex flex-wrap gap-2">
            {untracked.map((s) => (
              <Button key={s.product} variant="ghost" onClick={() => setAdding({ product: s.product, colors: s.colors, sizes: [], q: {} })}>
                <Plus size={16} /> {s.product} ({s.colors.length} لون)
              </Button>
            ))}
            <Button variant="ghost" onClick={() => setAdding({ product: "", colors: [], sizes: [], q: {} })}>
              <Plus size={16} /> منتج باسم جديد
            </Button>
          </div>
          {!tracked.length && !q.isLoading && <Empty icon={Boxes} text="لسا ما في مخزون: المساعد بيبيع كل الألوان والمقاسات." />}
        </Card>
      )}
    </div>
  );
}

// Open orders with a piece the system couldn't put on any product: it took no stock and won't give any back.
// Never guessed onto "the nearest" product; fix the order's product name, color or size (or the stock table).
function Unmatched({ items }: { items: UnmatchedItem[] }) {
  if (!items.length) return null;
  return (
    <Card className="flex flex-col gap-2 border-amber-500/50">
      <h2 className="flex items-center gap-2 font-semibold">
        <AlertTriangle size={18} className="text-amber-500" /> قطع بطلبات مفتوحة مش مربوطة بالمخزون ({items.length})
      </h2>
      <p className="text-sm text-muted">
        هالقطع ما انخصمت من أي منتج، ولما ينلغى الطلب ما بترجع لأي منتج. الاسم أو اللون أو المقاس مش متل المخزون. صلّحها من صفحة الطلبات أو زيد اللون والمقاس عالمخزون.
      </p>
      <ul className="flex flex-col gap-1 text-sm">
        {items.map((u, i) => (
          <li key={i} className="flex flex-wrap items-center gap-2">
            <Badge>طلب #{u.orderId}</Badge>
            <span>{[u.item.product || "بدون اسم منتج", u.item.color, u.item.size && `مقاس ${u.item.size}`, u.item.quantity > 1 && `×${u.item.quantity}`].filter(Boolean).join(" · ")}</span>
          </li>
        ))}
      </ul>
    </Card>
  );
}

// The same names the server compares by: "الأسود" = "اسود", "موديل ١" = "موديل 1".
const same = (a: string, b: string) => {
  const n = (t: string) =>
    t
      .trim()
      .replace(/^اللون\s*[:：]?\s*/, "")
      .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
      .replace(/[أإآ]/g, "ا")
      .replace(/ة$/, "ه")
      .replace(/ى/g, "ي")
      .replace(/^ال(?=\S{3,})/, "")
      .replace(/\s+/g, " ");
  return n(a) === n(b);
};

// A color's (or model's) photos: the product photos with this product and this name, the same ones the assistant
// sends to customers. Several per color; added here, they go to the product photos (and the other way round).
function ColorPhotos({ product, color }: { product: string; color: string }) {
  const queryClient = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const catalog = useQuery({ queryKey: ["catalog"], queryFn: api.catalog });
  const photos = catalog.data?.filter((c: CatalogItem) => same(c.product ?? "", product) && same(c.name, color)) ?? [];
  const refresh = () => void queryClient.invalidateQueries({ queryKey: ["catalog"] });
  const add = useMutation({
    // One after another, so the photo ids keep the order they were picked in.
    mutationFn: async (files: File[]) => {
      for (const file of files) {
        const img = await prepareImage(file);
        await api.addPhoto({ product: product.trim(), name: color, description: "", mime: img.mime, data: img.data });
      }
    },
    onSettled: refresh,
  });
  const remove = useMutation({ mutationFn: (id: string) => api.deletePhoto(id), onSuccess: refresh });
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      {photos.map((p) => (
        <span key={p.id} className="group relative">
          <a href={mediaUrl(p.file)} target="_blank" rel="noreferrer" title={`${color}: المساعد بيبعتها للزباين`}>
            <img src={mediaUrl(p.file)} alt={color} loading="lazy" className="size-10 rounded-lg object-cover" />
          </a>
          <button
            onClick={() => window.confirm(`نحذف هالصورة من صور ${color}؟ المساعد ما عاد يبعتها.`) && remove.mutate(p.id)}
            className="absolute -end-1 -top-1 hidden size-4 place-items-center rounded-full bg-bad text-white group-hover:grid"
            aria-label="احذف الصورة"
          >
            <X size={10} />
          </button>
        </span>
      ))}
      <button
        onClick={() => input.current?.click()}
        disabled={!product.trim() || add.isPending}
        className={clsx("grid size-10 place-items-center rounded-lg border border-dashed text-muted hover:text-primary", add.isError ? "border-bad" : "border-line")}
        title={product.trim() ? `ضيف صور ${color} (فيك تختار كذا صورة)` : "اكتب اسم المنتج أول"}
      >
        {add.isPending ? <Loader2 size={16} className="animate-spin" /> : <ImagePlus size={16} />}
      </button>
      <input
        ref={input}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        multiple
        hidden
        onChange={(e) => {
          const files = [...(e.target.files ?? [])];
          e.target.value = "";
          if (files.length) add.mutate(files);
        }}
      />
    </span>
  );
}

// A sale on the whole product: the assistant says the words with the price, and never a price «before».
function ProductSale({ product, saved }: { product: string; saved: StockProduct["sale"] }) {
  const queryClient = useQueryClient();
  const [percent, setPercent] = useState(saved?.percent ? String(saved.percent) : "");
  const [label, setLabel] = useState(saved?.label ?? "");
  useEffect(() => {
    setPercent(saved?.percent ? String(saved.percent) : "");
    setLabel(saved?.label ?? "");
  }, [saved?.percent, saved?.label]);
  const save = useMutation({
    mutationFn: () => api.saveSale(product, percent.trim() ? Number(percent) : null, label),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ["stock"] }),
  });
  const dirty = percent !== (saved?.percent ? String(saved.percent) : "") || label !== (saved?.label ?? "");
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-xl border border-line p-3">
      <h3 className="text-sm font-semibold">تنزيلات</h3>
      {saved && <Badge tone="warn">{saved.label || `تنزيلات ${saved.percent}%`}</Badge>}
      <input value={percent} onChange={(e) => setPercent(e.target.value.replace(/[^\d]/g, "").slice(0, 2))} placeholder="%" className={clsx(inputClass, "num w-16 text-center")} aria-label="نسبة التنزيلات" />
      <input value={label} onChange={(e) => setLabel(e.target.value.slice(0, 80))} placeholder="الجملة (اختياري): تنزيلات 20%" className={clsx(inputClass, "w-56")} />
      <span className="text-xs text-muted">المساعد بيقولها مع السعر، وما بيحسب سعر «قبل». فضّيهن لتشيل التنزيلات.</span>
      <ErrorNote error={save.error} />
      <Button className="ms-auto" onClick={() => save.mutate()} disabled={!dirty || save.isPending}>
        <Save size={16} /> احفظ
      </Button>
    </div>
  );
}

// Many photos at once for one product: each file's name is its color («بني.jpg», «بني 2.jpg» → بني).
const colorFromFile = (name: string) =>
  name
    .replace(/\.[^.]+$/, "")
    .replace(/[\s_-]*[(（]?\s*[\d٠-٩]+\s*[)）]?$/, "")
    .replace(/[_]+/g, " ")
    .trim();

function BulkPhotos({ product }: { product: string }) {
  const queryClient = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const [done, setDone] = useState<string>();
  const add = useMutation({
    // One after another, in name order, so «بني» comes before «بني 2».
    mutationFn: async (files: File[]) => {
      const sorted = [...files].sort((a, b) => a.name.localeCompare(b.name, "ar", { numeric: true }));
      const colors = new Map<string, number>();
      for (const file of sorted) {
        const color = colorFromFile(file.name);
        if (!color) continue;
        const img = await prepareImage(file);
        await api.addPhoto({ product: product.trim(), name: color, description: "", mime: img.mime, data: img.data });
        colors.set(color, (colors.get(color) ?? 0) + 1);
      }
      return colors;
    },
    onSuccess: (colors) => setDone([...colors].map(([c, n]) => `${c} (${n})`).join("، ")),
    onSettled: () => void queryClient.invalidateQueries({ queryKey: ["catalog"] }),
  });
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-xl border border-line p-3">
      <h3 className="text-sm font-semibold">رفع صور مجمّع</h3>
      <span className="text-xs text-muted">اختار كل الصور مرة وحدة. اسم الملف هو اللون: «بني.jpg»، «بني 2.jpg»، «رصاصي غامق 3.jpg».</span>
      <Button className="ms-auto" variant="ghost" onClick={() => input.current?.click()} disabled={add.isPending}>
        {add.isPending ? <Loader2 size={16} className="animate-spin" /> : <ImagePlus size={16} />} اختار الصور
      </Button>
      <input
        ref={input}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        multiple
        hidden
        onChange={(e) => {
          const files = [...(e.target.files ?? [])];
          e.target.value = "";
          setDone(undefined);
          if (files.length) add.mutate(files);
        }}
      />
      <ErrorNote error={add.error} />
      {done && <div className="w-full text-xs text-ok">انرفعت: {done}</div>}
    </div>
  );
}

const DETAILS_MAX = 1500;

// What the assistant says about the product when a customer asks (fabric, material…): only what's written here.
function ProductDetails({ product, saved }: { product: string; saved: string }) {
  const queryClient = useQueryClient();
  const [text, setText] = useState(saved);
  useEffect(() => setText(saved), [saved]);
  const save = useMutation({
    mutationFn: () => api.saveProductDetails(product, text),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ["stock"] }),
  });
  const dirty = text.trim() !== saved.trim();
  return (
    <div className="flex flex-col gap-2 rounded-xl border border-line p-3">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-sm font-semibold">تفاصيل المنتج للمساعد</h3>
        {!saved.trim() && <Badge tone="warn">فاضي</Badge>}
        <span className="text-xs text-muted">المساعد بيحكي عن المنتج من هون لما يسأل الزبون، وما بيزيد شي مو مكتوب.</span>
      </div>
      <textarea
        value={text}
        onChange={(e) => setText(e.target.value.slice(0, DETAILS_MAX))}
        rows={5}
        placeholder={
          "مثلاً:\n- القماش والخامة: …\n- الملمس: خفيف ولا تقيل، ناعم، دافي…\n- لأي موسم: شتوي، صيفي، كل المواسم\n- الغسيل والكوي: …\n- شي بيميّزه أو بيسأل عنه الزباين: التطريز، التبطين، الطول، بلد الصنع…"
        }
        className={clsx(inputClass, "w-full leading-relaxed")}
      />
      <div className="flex items-center gap-2">
        <span className="text-xs text-muted num">
          {num(text.length)} / {num(DETAILS_MAX)}
        </span>
        <ErrorNote error={save.error} />
        <Button className="ms-auto" onClick={() => save.mutate()} disabled={!dirty || save.isPending}>
          {save.isPending ? <Loader2 size={16} className="animate-spin" /> : <Save size={16} />} احفظ التفاصيل
        </Button>
      </div>
    </div>
  );
}

function ProductTable({ initial, saved, onCancel, onSaved }: { initial: Draft; saved?: StockProduct; onCancel?: () => void; onSaved?: () => void }) {
  const queryClient = useQueryClient();
  const [d, setD] = useState(initial);
  const [newColor, setNewColor] = useState("");
  const [newSizes, setNewSizes] = useState("");
  const [dirty, setDirty] = useState(!saved);
  const [reason, setReason] = useState("");
  const [note, setNote] = useState("");
  useEffect(() => {
    if (saved && !dirty) setD(toDraft(saved));
  }, [saved]); // eslint-disable-line react-hooks/exhaustive-deps

  const change = (patch: Partial<Draft>) => {
    setD((prev) => ({ ...prev, ...patch }));
    setDirty(true);
  };
  const held = (color: string, size: string) => saved?.cells.find((c) => c.color === color && c.size === size)?.held ?? 0;
  const back = (color: string, size: string) => saved?.cells.find((c) => c.color === color && c.size === size)?.back ?? 0;
  const value = (color: string, size: string) => Number(d.q[key(color, size)] || 0);
  // Marked pieces still in the table (a removed color or size drops its marks).
  const offered = (d.offer ?? []).filter((k) => d.colors.some((c) => d.sizes.some((s) => key(c, s) === k)));
  const isOffered = (color: string, size: string) => offered.includes(key(color, size));
  const toggleOffer = (color: string, size: string) =>
    change({ offer: isOffered(color, size) ? offered.filter((k) => k !== key(color, size)) : [...offered, key(color, size)] });

  const isHidden = (color: string) => (d.hidden ?? []).includes(color);
  const toggleHidden = (color: string) => change({ hidden: isHidden(color) ? (d.hidden ?? []).filter((c) => c !== color) : [...(d.hidden ?? []), color] });

  // The quantities typed that differ from what was loaded (and saved cells taken off the table): these need a reason.
  const base = d.base ?? {};
  const inTable = new Set(d.colors.flatMap((c) => d.sizes.map((s) => key(c, s))));
  const changes = [
    ...d.colors.flatMap((color) =>
      d.sizes.flatMap((size) => {
        const was = base[key(color, size)];
        const now = value(color, size);
        return (was ?? 0) !== now ? [{ color, size, was: was ?? 0, now }] : [];
      }),
    ),
    ...Object.entries(base)
      .filter(([k, q]) => !inTable.has(k) && q !== 0)
      .map(([k, q]) => {
        const [color = "", size = ""] = k.split("|");
        return { color, size, was: q, now: 0 };
      }),
  ];
  const fullReason = [reason, note.trim()].filter(Boolean).join(": ");
  const needsReason = changes.length > 0 && !reason;

  const save = useMutation({
    mutationFn: () =>
      api.saveStock(
        d.product.trim(),
        d.colors.flatMap((color) =>
          d.sizes.map((size) => ({ color, size, quantity: value(color, size), base: base[key(color, size)], hidden: isHidden(color) })),
        ),
        {
          price: Number(d.offerPrice) || 0,
          cells: offered.map((k) => {
            const [color = "", size = ""] = k.split("|");
            return { color, size };
          }),
        },
        fullReason,
      ),
    onSuccess: () => {
      setDirty(false);
      setReason("");
      setNote("");
      void queryClient.invalidateQueries({ queryKey: ["stock-moves", d.product] });
      void queryClient.invalidateQueries({ queryKey: ["stock"] });
      onSaved?.();
    },
  });
  const remove = useMutation({
    mutationFn: () => api.deleteStock(d.product),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ["stock"] }),
  });

  // A new name everywhere at once: stock, details, offer, open orders and the photos; the old name keeps working.
  const rename = useMutation({
    mutationFn: (to: string) => api.renameStock(d.product, to),
    onSuccess: (r) => {
      void queryClient.invalidateQueries({ queryKey: ["stock"] });
      void queryClient.invalidateQueries({ queryKey: ["catalog"] });
      window.alert(`تغيّر الاسم: ${r.orders} طلب مفتوح و${r.photos} صورة.`);
    },
    onError: (e) => window.alert(e instanceof Error ? e.message : String(e)),
  });
  const askRename = () => {
    if (dirty && !window.confirm("في تعديلات مش محفوظة بهالجدول رح تضيع. نكمل؟")) return;
    const to = window.prompt(`الاسم الجديد لـ «${d.product}»
(بيتغيّر بالمخزون والصور والطلبات المفتوحة، والاسم القديم بيضل مفهوم)`, d.product)?.trim();
    if (to && to !== d.product) rename.mutate(to);
  };

  const addColor = () => {
    const color = newColor.trim();
    if (color && !d.colors.includes(color)) change({ colors: [...d.colors, color] });
    setNewColor("");
  };
  const addSizes = () => {
    const sizes = newSizes.split(/[\s,،]+/).map((s) => s.trim()).filter((s) => s && !d.sizes.includes(s));
    if (sizes.length) change({ sizes: [...d.sizes, ...sizes] });
    setNewSizes("");
  };
  const total = d.colors.reduce((n, c) => n + d.sizes.reduce((m, s) => m + Math.max(0, value(c, s)), 0), 0);
  const out = d.colors.flatMap((c) => d.sizes.filter((s) => value(c, s) <= 0).map((s) => `${c} ${s}`));

  return (
    <Card className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-3">
        {saved ? (
          <h2 className="text-lg font-bold">{d.product}</h2>
        ) : (
          <input value={d.product} onChange={(e) => change({ product: e.target.value })} placeholder="اسم المنتج" className={clsx(inputClass, "font-semibold")} />
        )}
        <Badge tone="primary">{num(total)} قطعة</Badge>
        {out.length > 0 && <Badge tone="bad">{out.length} خلص</Badge>}
        {saved && <span className="text-xs text-muted">آخر تعديل {ago(saved.updatedAt)}</span>}
        <div className="ms-auto flex gap-2">
          {saved && (
            <Button variant="ghost" onClick={askRename} disabled={rename.isPending} title="غيّر اسم المنتج">
              <Pencil size={16} />
            </Button>
          )}
          {saved && (
            <Button
              variant="ghost"
              onClick={() => window.confirm(`نوقف عدّ مخزون ${d.product}؟ المساعد رح يرجع يبيع كل الألوان والمقاسات، وتفاصيل المنتج بتنمحى.`) && remove.mutate()}
              disabled={remove.isPending}
              title="وقف عدّ المخزون لهالمنتج"
            >
              <Trash2 size={16} />
            </Button>
          )}
          {onCancel && (
            <Button variant="ghost" onClick={onCancel}>
              إلغاء
            </Button>
          )}
          <Button
            onClick={() => save.mutate()}
            disabled={!dirty || needsReason || save.isPending || !d.product.trim() || !d.colors.length || !d.sizes.length}
            title={needsReason ? "اختار سبب تغيير الأعداد تحت" : undefined}
          >
            <Save size={16} /> احفظ
          </Button>
        </div>
      </div>
      <ErrorNote error={save.error ?? remove.error} />
      {changes.length > 0 && (
        <div className="flex flex-col gap-2 rounded-xl border border-primary/40 bg-primary/5 p-3 text-sm">
          <div className="font-semibold">رح تتغيّر الأعداد ({num(changes.length)} خانة). ليش؟</div>
          <div className="flex flex-wrap gap-1 text-xs">
            {changes.map((c) => (
              <Badge key={key(c.color, c.size)} tone={c.now > c.was ? "ok" : "bad"}>
                {c.color} {c.size}: <span className="num">{c.was} ← {c.now} ({c.now > c.was ? "+" : ""}{c.now - c.was})</span>
              </Badge>
            ))}
          </div>
          <div className="flex flex-wrap gap-2">
            {REASONS.map((r) => (
              <button
                key={r}
                onClick={() => setReason(r)}
                className={clsx("rounded-lg border px-3 py-1", reason === r ? "border-primary bg-primary text-white" : "border-line text-muted hover:text-fg")}
              >
                {r}
              </button>
            ))}
          </div>
          <input
            value={note}
            onChange={(e) => setNote(e.target.value.slice(0, 150))}
            placeholder="تفاصيل (اختياري): مثلاً فاتورة المورد، مين عدّ…"
            className={clsx(inputClass, "w-full")}
          />
          <p className="text-xs text-muted">
            بينحسب الفرق بس (اللي كتبتو ناقص اللي كان لما فتحت الصفحة): إذا إجا طلب وانت عم تعدّل، خصمو بيضل. وكل تغيير بينكتب بالسجل تحت.
          </p>
        </div>
      )}

      {d.colors.length > 0 && d.sizes.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full min-w-max border-separate border-spacing-1 text-sm">
            <thead>
              <tr>
                <th className="text-start text-xs font-normal text-muted">اللون \ المقاس</th>
                {d.sizes.map((size) => (
                  <th key={size} className="px-1">
                    <span className="inline-flex items-center gap-1 font-semibold num">
                      {size}
                      <button onClick={() => change({ sizes: d.sizes.filter((s) => s !== size) })} className="text-muted hover:text-bad" aria-label={`شيل مقاس ${size}`}>
                        <X size={12} />
                      </button>
                    </span>
                  </th>
                ))}
                <th className="text-xs font-normal text-muted">المجموع</th>
              </tr>
            </thead>
            <tbody>
              {d.colors.map((color) => (
                <tr key={color}>
                  <td className="pe-2 font-semibold whitespace-nowrap">
                    <span className="inline-flex items-center gap-1">
                      <button onClick={() => change({ colors: d.colors.filter((c) => c !== color) })} className="text-muted hover:text-bad" aria-label={`شيل ${color}`}>
                        <X size={12} />
                      </button>
                      <ColorPhotos product={d.product} color={color} />
                      <span className={clsx(isHidden(color) && "text-muted line-through decoration-dotted")}>{color}</span>
                      <button
                        onClick={() => toggleHidden(color)}
                        className={clsx("rounded-md px-1 text-[11px]", isHidden(color) ? "bg-card-2 font-semibold text-muted" : "text-muted opacity-60 hover:opacity-100")}
                        title={isHidden(color) ? "رجّعه ينعرض" : "خفيه: محسوب بالمخزون بس المساعد ما بيعرضه ولا بيبعت صوره، إلا إذا الزبون طلب هاللون بالاسم"}
                      >
                        {isHidden(color) ? "🙈 مخفي" : "+ مخفي"}
                      </button>
                    </span>
                  </td>
                  {d.sizes.map((size) => {
                    const v = value(color, size);
                    const h = held(color, size);
                    return (
                      <td key={size} className="text-center align-top">
                        <input
                          type="number"
                          value={d.q[key(color, size)] ?? ""}
                          onChange={(e) => change({ q: { ...d.q, [key(color, size)]: e.target.value } })}
                          placeholder="0"
                          className={clsx(
                            inputClass,
                            "num w-16 text-center",
                            v <= 0 ? "border-bad/50 bg-bad/10 text-bad" : v <= 2 ? "border-warn/50 bg-warn/10" : "",
                          )}
                          aria-label={`${color} مقاس ${size}`}
                        />
                        {h > 0 && <div className="mt-0.5 text-[11px] text-muted">+{h} بطلبات</div>}
                        {back(color, size) > 0 && (
                          <div className="mt-0.5 text-[11px] text-warn" title="بطلبات رجعت أو راجعة حسب درب، ولسا ما حدا كبس «استلمت الراجع»: محجوزة لهيك ما بتنباع">
                            +{back(color, size)} راجعة
                          </div>
                        )}
                        <button
                          onClick={() => toggleOffer(color, size)}
                          className={clsx(
                            "mt-0.5 block w-full rounded-md px-1 text-[11px]",
                            isOffered(color, size) ? "bg-warn/15 font-semibold text-warn" : "text-muted opacity-60 hover:opacity-100",
                          )}
                          title={isOffered(color, size) ? "شيلها من التصريف" : "صرّفها: المساعد بيعرضها بالأول (وبسعر العرض إذا كتبتو سعر)"}
                        >
                          {isOffered(color, size) ? "🏷 تصريف" : "+ تصريف"}
                        </button>
                      </td>
                    );
                  })}
                  <td className="text-center font-semibold num">{num(d.sizes.reduce((n, s) => n + Math.max(0, value(color, s)), 0))}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <input
          value={newColor}
          onChange={(e) => setNewColor(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && addColor()}
          placeholder="لون جديد"
          className={clsx(inputClass, "w-32")}
        />
        <Button variant="ghost" onClick={addColor} disabled={!newColor.trim()}>
          <Plus size={16} /> لون
        </Button>
        <input
          value={newSizes}
          onChange={(e) => setNewSizes(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && addSizes()}
          placeholder="مقاسات: 56 58 60 62"
          className={clsx(inputClass, "ltr num w-44")}
        />
        <Button variant="ghost" onClick={addSizes} disabled={!newSizes.trim()}>
          <Plus size={16} /> مقاس
        </Button>
        {/* A product in one size: the assistant asks no size and the weight table doesn't apply to it. */}
        {d.sizes.length === 0 && (
          <Button variant="ghost" onClick={() => change({ sizes: ["ستاندرد"] })} title="المنتج إلو مقاس واحد: المساعد ما بيسأل عن مقاس">
            <Plus size={16} /> مقاس واحد (ستاندرد)
          </Button>
        )}
      </div>
      {offered.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-warn/40 bg-warn/5 p-3 text-sm">
          <span className="font-semibold">🏷 تصريف {num(offered.length)} خانة</span>
          <input
            type="number"
            value={d.offerPrice ?? ""}
            onChange={(e) => change({ offerPrice: e.target.value })}
            placeholder="بلا"
            className={clsx(inputClass, "num w-24 text-center")}
            aria-label="سعر العرض الخاص"
          />
          <span>دينار سعر عرض (اختياري)، والتوصيل مجاني متل العادة.</span>
          <span className="w-full text-xs text-muted">
            بلا سعر: المساعد بيعرض هالألوان بالأول وبينصح فيها، بسعرها العادي. مع سعر: بيعرضها كـ«عرض خاص» بهالسعر. بالحالتين بس على الزبون اللي مقاسه نفس مقاس القطعة، وما بيغيّر مقاس حدا، وما بيقول «تصفية» ولا «مكسرة» ولا كم قطعة باقي. واضغط «احفظ» فوق.
          </span>
        </div>
      )}

      {saved && <StockHistory product={saved.product} />}
      {saved && <ProductSale product={saved.product} saved={saved.sale ?? null} />}
      {saved && <ProductDetails product={saved.product} saved={saved.details ?? ""} />}
      {saved && <BulkPhotos product={saved.product} />}

      <p className="text-xs text-muted">
        الرقم هو الباقي للبيع: الطلبات يلي انسجلت انقصت منو. "+N بطلبات" يعني في N قطعة بطلبات مفتوحة (محجوزة). "+N راجعة" يعني قطع مع درب
        راجعة أو بمكتبها، بترجع للبيع بس لما تكبسو «استلمت الراجع». فاضي أو 0 يعني خلص.
      </p>
    </Card>
  );
}

const MOVE_LABEL: Record<StockMove["kind"], string> = {
  manual: "تعديل يدوي",
  "new-cell": "خانة جديدة",
  "removed-cell": "خانة انشالت",
  count: "جرد",
  order: "طلب",
  cancel: "إلغاء طلب",
  "order-edit": "تعديل طلب",
  return: "راجع انستلم",
  incoming: "وارد جديد",
};

// Every change to the product's stock, newest first: who, why, and the number before and after.
function StockHistory({ product }: { product: string }) {
  const [open, setOpen] = useState(false);
  const [onlyManual, setOnlyManual] = useState(false);
  const q = useQuery({ queryKey: ["stock-moves", product], queryFn: () => api.stockMoves(product, 300), enabled: open });
  const moves = (q.data?.moves ?? []).filter((m) => !onlyManual || !["order", "cancel", "order-edit"].includes(m.kind));
  return (
    <div className="rounded-xl border border-line p-3">
      <button onClick={() => setOpen(!open)} className="flex w-full items-center gap-2 text-sm font-semibold">
        <Boxes size={16} /> سجل الحركة {open ? "▲" : "▼"}
      </button>
      {open && (
        <div className="mt-2 flex flex-col gap-2">
          <label className="flex items-center gap-2 text-xs text-muted">
            <input type="checkbox" checked={onlyManual} onChange={(e) => setOnlyManual(e.target.checked)} /> بلا الطلبات (بس التعديلات والجرد والرواجع)
          </label>
          <ErrorNote error={q.error} />
          {q.isLoading && <Loader2 size={16} className="animate-spin" />}
          {q.data && !moves.length && <p className="text-xs text-muted">لسا ما في حركة مسجّلة (السجل بلّش من هالتحديث).</p>}
          <ul className="flex max-h-80 flex-col divide-y divide-line overflow-y-auto text-xs">
            {moves.map((m) => (
              <li key={m.id} className="flex flex-wrap items-center gap-2 py-1.5">
                <span className="text-muted">{ago(m.at)}</span>
                <Badge tone={m.delta > 0 ? "ok" : "bad"}>
                  <span className="num">
                    {m.delta > 0 ? "+" : ""}
                    {m.delta}
                  </span>
                </Badge>
                <span className="font-semibold">
                  {m.color} · <span className="num">{m.size}</span>
                </span>
                <span>{MOVE_LABEL[m.kind]}</span>
                {m.orderId && <span className="text-muted">طلب #{m.orderId}</span>}
                {m.before !== null && m.after !== null && (
                  <span className="num text-muted">
                    {m.before} ← {m.after}
                  </span>
                )}
                {m.reason && <span className="text-muted">«{m.reason}»</span>}
                {m.by && <span className="text-muted">{m.by}</span>}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

// What the Libya employee wrote came in with no order (new goods, or a return nobody made an order for): added to the
// stock only once the team approves it here.
function PendingReceipts() {
  const queryClient = useQueryClient();
  const q = useQuery({ queryKey: ["staff-receipts", "team"], queryFn: () => api.receipts(30), refetchInterval: 60_000 });
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ["staff-receipts"] });
    void queryClient.invalidateQueries({ queryKey: ["stock"] });
    void queryClient.invalidateQueries({ queryKey: ["stock-moves"] });
  };
  const approve = useMutation({ mutationFn: (id: number) => api.approveReceipt(id), onSuccess: refresh });
  const reject = useMutation({ mutationFn: ({ id, reason }: { id: number; reason: string }) => api.rejectReceipt(id, reason), onSuccess: refresh });
  const pending = (q.data ?? []).filter((r: Receipt) => r.status === "pending");
  if (!pending.length) return null;
  return (
    <Card className="flex flex-col gap-3 border-primary/50">
      <h2 className="flex items-center gap-2 font-semibold">
        <Boxes size={18} className="text-primary" /> وصل للمستودع من غير طلب ({pending.length}): وافقوا لينضاف
      </h2>
      <ErrorNote error={approve.error ?? reject.error} />
      {pending.map((r) => (
        <div key={r.id} className="flex flex-col gap-2 rounded-xl border border-line p-3 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={r.kind === "incoming" ? "primary" : "warn"}>{r.kind === "incoming" ? "بضاعة جديدة" : "راجع بدون طلب"}</Badge>
            <span className="text-muted">
              {r.by} · {ago(r.at)}
            </span>
          </div>
          <ul className="flex flex-col gap-0.5">
            {r.items.map((i, n) => (
              <li key={n}>
                {i.product} · <b>{i.color}</b> · <span className="num">{i.size}</span> × <b className="num">{i.quantity}</b>
              </li>
            ))}
          </ul>
          {r.note && <p className="text-muted">«{r.note}»</p>}
          <div className="flex gap-2">
            <Button
              onClick={() => window.confirm(`نضيف ${r.items.reduce((n, i) => n + i.quantity, 0)} قطعة للمخزون؟`) && approve.mutate(r.id)}
              disabled={approve.isPending}
            >
              وافق وزيد عالمخزون
            </Button>
            <Button
              variant="ghost"
              onClick={() => {
                const reason = window.prompt("ليش رفضتو؟ (الموظف بيشوف السبب)");
                if (reason !== null) reject.mutate({ id: r.id, reason });
              }}
              disabled={reject.isPending}
            >
              ارفض
            </Button>
          </div>
        </div>
      ))}
    </Card>
  );
}
