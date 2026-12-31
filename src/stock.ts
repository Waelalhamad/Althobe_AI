// Stock for the AI and the team: what is left per color and size, so nobody sells what we don't have.
import { focusProduct, hasSizes, isPaused, pausedProducts, SET_NAME, stockProductFor, listClearance, listProductDetails, listSales, listStock, returningStock, saleText, sellableStock, stockName, stockRowFor, whenStockRunsOut, type OrderItem, type StockRow } from "./store.js";
import { esc, notify } from "./telegram.js";

// Telegram: a color/size just ran out.
whenStockRunsOut((row) => {
  notify("order", `📦 <b>خلص</b>: ${esc(row.product)} · ${esc(row.color)} · مقاس ${esc(row.size)} (الباقي ${row.quantity}). حدّث المخزون من اللوحة إذا وصل جديد.`);
});

// A color with this many pieces or fewer (all sizes) is almost gone: the AI stops showing it first. In Nov 2026 the
// fur's silver had 3 pieces left and the AI kept sending its photo to every customer.
const FEW_LEFT = 3;

// What the team wrote about each product on the stock page (fabric, material…), above the knowledge documents.
function detailsForPrompt(): string {
  const paused = pausedProducts();
  const focus = focusProduct();
  const all = listProductDetails().filter((d) => !isPaused(d.product, paused)).sort((a, b) => Number(b.product === focus) - Number(a.product === focus));
  if (!all.length) return "";
  return `

# Product details from the team
What our team wrote about each product (its fabric, material, feel, season, care…). It is true, and above the knowledge documents wherever they differ or say we don't know something about that product (like «لا نعرف عنه أكثر من اسمه»): when the customer asks, answer from it in a few words, proudly and in their dialect, then carry on selling. Bring a detail up yourself only where it helps (a price objection, «شن الخامة؟», «يدفّي؟»), one at a time, never the whole list. Never add anything that isn't written here or in the knowledge: if it isn't there, say «نتأكدلك استاذ».
${all.map((d) => `## ${d.product}\n${d.details}`).join("\n\n")}`;
}

// The prompt section: per product, each color with the sizes still available, after the team's product details.
// Empty when neither is kept.
export function stockForPrompt(): string {
  return detailsForPrompt() + stockTable() + pausedNote() + focusNote();
}

// One product is advertised: it's what everybody is sold; the others only to who asks for them.
function focusNote(): string {
  const focus = focusProduct();
  const paused = pausedProducts();
  const others = [...new Set(listStock().map((r) => r.product))].filter((p) => p !== focus && !isPaused(p, paused));
  if (!focus || !others.length) return "";
  return `

# The product we push now: ${focus}
This is above every other rule here about which product to pitch, ask about or offer.
- Every customer is offered «${focus}»: our ad, «الطقم», «الثوب», «بكم؟», «التفاصيل؟», a size or a weight, a message with no product. Never ask which product they mean.
- The others (${others.join(" / ")}) are for sale too, but only to a customer who asks for one: by its name or words only it has («الرسمي», «الفروة», «المطرز», «وجهين», «اللي بـ385»), by a photo or an ad of it, or when this chat was already about it. Then sell it as gladly as any: its own price, photos, colors, document and stock, and keep to it. Don't turn them to «${focus}», and don't say it's stopped, even if we said so earlier in this chat.
- Never bring the others up yourself, name them, list them or send their photos to a customer of «${focus}»: not for a color it lacks (offer its closest color), not for «غالي», not for «في غيره؟» asked in general (there: name in one line that we also have the formal set, the embroidered ones and the fur, and ask which they'd like to see). One exception: their size is bigger than any «${focus}» has; then offer the set that has it.
- In submit_order and the summary write the product's exact name from the stock list («${focus}», «طقم عربي ثلاث قطع» for the 385 one…), never only «طقم عربي»: these sets share colors and sizes, and a wrong name ships the wrong set.`;
}

// The paused products by name only: a customer who asks for one hears about what we sell now.
function pausedNote(): string {
  const paused = pausedProducts();
  if (!paused.length) return "";
  const now = [...new Set(listStock().map((r) => r.product))].filter((p) => !isPaused(p, paused));
  return `

# On sale now
We sell only: ${now.join(" / ") || "(nothing)"}. This is above everything else here. ${now.length === 1 ? `«الطقم», «الثوب», «بكم؟», an ad with no words: always this product, so never ask which product they mean.` : ""}
Not on sale now: ${paused.join(" / ")}. Never offer them, never give their price or say they are sold out, and don't bring them up. A customer who asks for one by name, or whose old ad or photo shows one: say in one short line that this model isn't on sale right now («هالموديل موقفينه توا استاذ»), then show what we sell now with its photos, and carry on. Our earlier messages in this chat may be about one of them (its name, photos, price or colors): those no longer count; never continue that sale at its old price. A question about an order they already made is answered as usual.`;
}

function stockTable(): string {
  const paused = pausedProducts();
  const rows = sellableStock().filter((r) => !isPaused(r.product, paused));
  if (!rows.length) return "";
  const products = new Map<string, Map<string, StockRow[]>>();
  const first = focusProduct();
  for (const r of [...rows].sort((a, b) => Number(b.product === first) - Number(a.product === first))) {
    const colors = products.get(r.product) ?? new Map<string, StockRow[]>();
    colors.set(r.color, [...(colors.get(r.color) ?? []), r]);
    products.set(r.product, colors);
  }
  const clearance = listClearance();
  let anyClearance = false;
  let anyPush = false; // marked pieces with no special price: shown first at their usual price
  const lines: string[] = [];
  const hiddenLines: string[] = [];
  const sales = listSales();
  // Sizes come from the stock, per product (the main set 56-62, one clearance set up to 64): never a fixed range.
  const bySize = (a: string, b: string) => (Number(a) || Infinity) - (Number(b) || Infinity) || a.localeCompare(b);
  const sizeLines: string[] = [];
  for (const [product, colors] of products) {
    if (!hasSizes(product, rows)) continue;
    const left = [...new Set([...colors.values()].flat().filter((c) => !c.hidden && c.quantity > 0).map((c) => c.size))].sort(bySize);
    if (left.length) sizeLines.push(`- ${product}: ${left.join(", ")}`);
  }
  const numeric = (product: string) => [...(products.get(product)?.values() ?? [])].flat().filter((c) => !c.hidden && c.quantity > 0).map((c) => Number(c.size)).filter((n) => n > 0);
  // Several products kept: a request that fits more than one ("طقم مطرز", "طقم سادة رصاصي 62") is narrowed by what is
  // really available, and shown with photos instead of asking "X or Y?" in words (the customer can't tell the
  // embroideries or the collars apart by name).
  const focus = focusProduct();
  const several = products.size > 1 && !focus;
  // The same color in more than one product, with each one's sizes: the filter is written out, not left to the model
  // (it asked "وجهين ولا حادّة ولا مدوّرة؟" for a grey 62 only the two-face set has).
  const byColor = new Map<string, { name: string; where: string[] }>();
  for (const [product, colors] of products)
    for (const [color, cells] of colors) {
      const left = cells.filter((c) => !c.hidden && c.quantity > 0).map((c) => c.size).sort(bySize);
      if (!left.length) continue;
      const k = stockName(color);
      const entry = byColor.get(k) ?? { name: color, where: [] };
      entry.where.push(hasSizes(product, rows) ? `${product} (${left.join(", ")})` : product);
      byColor.set(k, entry);
    }
  const colorLines = [...byColor.values()].filter((e) => e.where.length > 1).map((e) => `- ${e.name}: ${e.where.join(" · ")}`);
  // The main set sold out in a color and size another set has (grey 56: the plain sharp-collar set): written out,
  // or the model says "خلص" and loses the sale.
  const mainSet = stockProductFor("", rows);
  const subLines: string[] = [];
  const sameColor = (a: string, b: string) => {
    const x = stockName(a);
    const y = stockName(b);
    return x === y || x.includes(y) || y.includes(x);
  };
  if (mainSet && !focus && hasSizes(mainSet, rows)) {
    for (const [color, cells] of products.get(mainSet) ?? []) {
      for (const cell of cells.filter((c) => c.quantity <= 0)) {
        const others = rows.filter(
          (r) => r.product !== mainSet && SET_NAME.test(r.product) && !r.hidden && r.quantity > 0 && sameColor(r.color, color) && stockName(r.size) === stockName(cell.size),
        );
        if (others.length) subLines.push(`- ${color} ${cell.size} (sold out in ${mainSet}) → offer: ${others.map((o) => `${o.product} · ${o.color} ${o.size}`).join(" / ")}`);
      }
    }
  }
  const largest = Math.max(0, ...[...products.keys()].flatMap(numeric));
  const withLargest = [...products.keys()].filter((p) => numeric(p).includes(largest));
  for (const [product, all] of products) {
    const oneSize = !hasSizes(product, rows);
    const sale = sales.find((x) => stockName(x.product) === stockName(product));
    // Hidden pieces are left out of the product's list and named apart, for a customer who asks for that color.
    const colors = new Map([...all].map(([color, cells]) => [color, cells.filter((c) => !c.hidden)] as const).filter(([, cells]) => cells.length > 0));
    for (const [color, cells] of all) {
      const left = cells.filter((c) => c.hidden && c.quantity > 0).map((c) => c.size);
      if (left.length) hiddenLines.push(`- ${product} · ${color}${oneSize ? "" : `: ${left.join(", ")}`}`);
    }
    const onSale = sale ? ` — ON SALE «${saleText(sale)}»` : "";
    lines.push(oneSize ? `${product}${onSale} (ONE standard size: never ask a size for it, never use the size table; ask the weight only if its knowledge document says so; size "ستاندرد" in submit_order):` : `${product}${onSale}:`);
    const offer = clearance.find((c) => stockName(c.product) === stockName(product));
    for (const [color, sizes] of colors) {
      const left = sizes.filter((s) => s.quantity > 0).map((s) => s.size);
      const out = sizes.filter((s) => s.quantity <= 0).map((s) => s.size);
      const pieces = sizes.reduce((n, s) => n + Math.max(0, s.quantity), 0);
      // Marked pieces still in stock.
      const onOffer = offer
        ? left.filter((size) => offer.cells.some((c) => stockName(c.color) === stockName(color) && stockName(c.size) === stockName(size)))
        : [];
      const priced = onOffer.length > 0 && offer!.price > 0;
      if (priced) anyClearance = true;
      if (onOffer.length && !priced) anyPush = true;
      lines.push(
        left.length
          ? `- ${color}: available in ${left.join(", ")}${out.length ? ` (sold out: ${out.join(", ")})` : ""}` +
              // A color on offer is shown even when few are left: the offer is how they go.
              (priced
                ? ` — CLEARANCE OFFER${oneSize ? "" : ` in size ${onOffer.join(", ")}`}: ${offer!.price} دينار instead of the usual price`
                : onOffer.length
                  ? ` — PUSH FIRST${oneSize ? "" : ` in size ${onOffer.join(", ")}`}`
                  : pieces <= FEW_LEFT
                    ? " — ONLY A FEW LEFT"
                    : "")
          : `- ${color}: SOLD OUT in every size`,
      );
    }
  }
  const clearanceRules = anyClearance
    ? `
- A "CLEARANCE OFFER" is our team's own special price for those exact pieces (a color in a size): it's allowed, above «السعر ثابت» and «ما في خصم» in the knowledge, but only for those pieces. Everything else keeps its usual price, and the delivery stays free and the payment the same.
  - For a product with sizes, offer it only once you know the customer's size (they said it, or the size table gave it from their weight) and it's exactly an offer size. Never change their size to fit an offer, and never offer it to someone whose size isn't on offer.
  - Then, once in the chat, tell them in a few words and as good news, with the color's photo if they haven't seen it: «وعندنا عرض خاص على البني مقاس 58: 300 دينار بدل 385 الكمية محدودة». A color they already chose that is on offer in their size: tell them it's on offer at that price. If they want another color, fine: its usual price.
  - For a one-size product, the offer colors can be named first when you show the colors.
  - Say «عرض خاص» or «سعر خاص», never «تصفية», «مكسرة» or «باقي قطع قليلة». Never the number of pieces.
  - In the summary and in submit_order, an offer piece's price is the offer price (total = the sum of each piece's price). The total holds that one number only («الإجمالي: 300 دينار»), never the usual price next to it: the courier collects the number written there.`
    : "";
  // In Nov 2026 the fur's last honey حلزون and beige سلسلة pieces were to go first, at the usual price.
  const pushRules = anyPush
    ? `
- A color marked "PUSH FIRST" is one our team wants sold first (the last pieces of that color), at its usual price:
  - When you show or list the colors (of the product, or of the model they chose), send its photo first and name it first, and recommend it in a few words as a beautiful choice («العسلي لونه فخم ومميز»). You may add «الكمية محدودة» once in the chat. For a product with sizes, only when the customer's size is one marked.
  - Never say it's the last pieces, leftovers or a clearance, never the number of pieces, and never press: if they prefer another color, sell that one gladly.
  - This holds every time colors are shown, a first reply too (a customer from a model's ad gets that model's colors right away: the marked one goes first). Only a message that shows the models (one photo per model, to choose the embroidery) keeps the photos its knowledge document names.`
    : "";
  return `

# Stock right now
This list is the truth about what we have, above anything the knowledge documents say about availability. Never take an order for a color or size that isn't available here.
- If the customer wants a color or size that is sold out, say kindly that exact color or size is finished right now (e.g. "البيج خلص حالياً استاذ", or for one size "مقاس 58 خلص بالأسود حالياً") and offer what we have in their size (other colors), or another size only if it would fit them. Never say how many pieces are left.
- Don't send photos of a color that is sold out in every size, and don't offer it.
- A color marked "ONLY A FEW LEFT" is almost gone: don't send its photo or name it when you show or list the colors yourself (show the others). If the customer asks for it, picks it from a photo or our ad names it, it is available: say so with "الكمية محدودة" in a few words (never the number) and carry on with their order.
- Before calling submit_order, check every item against this list. If one is sold out (even when the summary was already sent and the customer confirmed), don't call submit_order: tell them kindly it just ran out and offer what we have in their size.
- A product missing from this list isn't kept in stock here: answer from the knowledge documents. A product in this list has only the colors and sizes it lists: any other color or size of it is not available, even when we have its photo or the knowledge names it.${clearanceRules}${pushRules}${
    sales.length
      ? `
- A product marked "ON SALE «…»" is on sale: say those words as written every time you give its price, in the same sentence, as good news («${saleText(sales[0]!)}»). Its price is the price the knowledge gives it, already reduced: never work out, guess or say a price «before» or «بدل», and never give the sale to another product. A product not marked has no sale.`
      : ""
  }${
    sizeLines.length
      ? `${several ? `
- A request that fits more than one product here ("طقم مطرز", "طقم سادة", a color more than one set has): first keep only the products that have what the customer asked for available (that color, and their size if you know it; HIDDEN pieces don't count). ONE left: offer that one straight away with its name, price and the photo of that color; don't ask which one. Several left: in ONE reply, send one photo of each (that color's photo if they asked a color) and name each with its price, then ask which one they liked. Never ask "موج ولا زخرفة؟" or "أي فرملة؟" in words without the photos. "Colors in more than one product" below already shows which products have each such color in which sizes: use it. This is above the knowledge documents' rules about photos ("once in the chat", "only that color") and about asking. None has it: say so kindly and offer what we have in their size.` : ""}
- The sizes each product has right now are listed under "Sizes in stock", above any size range in the knowledge documents (which may give one product's range as if it were all). The largest size we have right now is ${largest || "?"} (${withLargest.join(" / ")}). A customer who needs a size bigger than the product he asked for has: offer the product that has it, before saying we don't have it. A customer asking about a size (a number like 62 or 64, «أكبر مقاس», or his weight to know his size) is asking about our sets, even in his first message: answer from the sizes here (and offer the product that has his size), never ask «الطقم ولا الفروة؟». This is above the knowledge rule for an unknown product.`
      : ""
  }${
    hiddenLines.length
      ? `
- "HIDDEN" pieces below are in stock but not shown: never name them, list them, send their photo or offer them yourself, and they don't count when you say which colors a product comes in. Only when the customer names that exact color himself (in their words, not from our list) for that product: it's available in those sizes, carry on as usual (its photo may be sent then).`
      : ""
  }
${sizeLines.length ? `Sizes in stock (any color):\n${sizeLines.join("\n")}\n` : ""}${colorLines.length && !focus ? `Colors in more than one product (where each is available, in which sizes):\n${colorLines.join("\n")}\n` : ""}${subLines.length ? `SOLD OUT IN THE MAIN SET, BUT ANOTHER SET HAS IT (never say «خلص» alone: in the same reply, one line that ours is finished in that size, then offer the set on the right as good news by its name, its price from the knowledge, what it is in a few words, and its photo of that color):\n${subLines.join("\n")}\n` : ""}${lines.join("\n")}${hiddenLines.length ? `\nHIDDEN (only for a customer who names the color himself):\n${hiddenLines.join("\n")}` : ""}`;
}

// A photo of a color whose every piece is hidden: never sent unless the customer named that color.
// Also a color of a stock product that its stock doesn't have at all (the wave set's dark grey has photos, but the
// team kept it out of the stock on purpose).
export function isHiddenPhoto(photo: { product?: string; name: string }, rows = listStock()): boolean {
  return photoStock(photo, rows) !== "shown";
}

// "shown": offered as usual (or not a stock product); "hidden": counted but only for who names it; "absent": the
// product is kept in stock but not this color.
export function photoStock(photo: { product?: string; name: string }, rows = listStock()): "shown" | "hidden" | "absent" {
  const product = photo.product?.trim() ? rows.find((r) => stockName(r.product) === stockName(photo.product!))?.product : undefined;
  if (isPaused(product ?? photo.product)) return "absent";
  if (!product) return "shown";
  const cells = rows.filter((r) => r.product === product && stockName(r.color) === stockName(photo.name));
  if (!cells.length) return "absent";
  return cells.every((c) => c.hidden) ? "hidden" : "shown";
}

// Did the customer name this color in the chat (their own words)? "رصاصي غامق" in «عندك رصاصي غامق؟».
export function customerNamed(color: string, customerTexts: string[]): boolean {
  // Word by word, each without its «ال»: «الرصاصي الغامق» names «رصاصي غامق».
  const words = (t: string) => stockName(t).split(/[^\p{L}\p{N}]+/u).map((w) => w.replace(/^ال(?=\S{3,})/, "")).filter(Boolean);
  const c = words(color).join(" ");
  return c.length > 0 && customerTexts.some((t) => ` ${words(t).join(" ")} `.includes(` ${c} `));
}

// Photos with the colors the team marked (to sell first, or on offer) first, the rest in the AI's order: the AI
// named the marked color first but still sent its photo second (Nov 2026).
export function markedFirst<T extends { product?: string; name: string }>(photos: T[]): T[] {
  const marked = listClearance();
  const rows = sellableStock();
  const isMarked = (p: T) =>
    marked.some(
      (m) =>
        stockName(m.product) === stockName(p.product ?? "") &&
        m.cells.some(
          (c) =>
            stockName(c.color) === stockName(p.name) &&
            rows.some((r) => r.product === m.product && stockName(r.color) === stockName(c.color) && stockName(r.size) === stockName(c.size) && r.quantity > 0),
        ),
    );
  return [...photos.filter(isMarked), ...photos.filter((p) => !isMarked(p))];
}

// An order at a product's offer price where not every piece is on offer: the model gave the special price to the
// wrong color or size. Only the model ties the price to the piece, so this is checked before saving.
export function offerPriceProblems(items: OrderItem[], total: string): string[] {
  const amount = Number(total.replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660)).replace(/[,٬]/g, "").match(/\d+/)?.[0]);
  if (!amount) return [];
  const rows = sellableStock();
  const count = items.reduce((n, i) => n + (Number(i.quantity) || 1), 0);
  for (const offer of listClearance()) {
    if (!(offer.price > 0) || amount !== offer.price * count) continue;
    const notOnOffer = items.filter((i) => {
      const row = stockRowFor(i, rows);
      return !(
        row &&
        stockName(row.product) === stockName(offer.product) &&
        row.quantity > 0 &&
        offer.cells.some((c) => stockName(c.color) === stockName(row.color) && stockName(c.size) === stockName(row.size))
      );
    });
    if (notOnOffer.length)
      return [
        `The total ${amount} is the special offer price, but ${notOnOffer.map((i) => `${i.color} ${i.size}`.trim()).join(", ")} isn't on offer: only the pieces marked "CLEARANCE OFFER" in the stock list have that price. Put that piece's usual price in the total and send the summary again.`,
      ];
  }
  return [];
}

// Items of an order that we don't have enough of (only colors/sizes kept in stock are checked).
export function missingStock(items: OrderItem[]): string[] {
  const rows = sellableStock();
  const wanted = new Map<StockRow, number>();
  for (const item of items) {
    const row = stockRowFor(item, rows);
    if (row) wanted.set(row, (wanted.get(row) ?? 0) + item.quantity);
  }
  return [...wanted]
    .filter(([row, n]) => row.quantity < n)
    .map(([row, n]) => `${row.color} مقاس ${row.size} (طلب ${n}، الباقي ${Math.max(0, row.quantity)})`);
}

// For the team, once an order is saved: its pieces that are only there because of a return (their cell went below
// zero), and whether that return is still with Darb (wait for it) or handed back (on the shelf, not confirmed).
export function soldFromReturns(items: OrderItem[]): string[] {
  const rows = listStock();
  const back = returningStock();
  const cells = new Set(items.map((i) => stockRowFor(i, rows)).filter((r) => r !== undefined));
  return [...cells]
    .filter((r) => r.quantity < 0)
    .flatMap((r) => {
      const mine = back.filter((b) => b.product === r.product && b.color === r.color && b.size === r.size);
      if (!mine.length) return [];
      const orders = mine.map((b) => `#${b.orderId}${b.atDarb ? " (لسا عند درب)" : " (درب سلّمتها، لسا ما انكبس «استلمت الراجع»)"}`);
      return [`${r.product} · ${r.color} · ${r.size}: من راجع طلب ${orders.join(" أو ")}`];
    });
}
