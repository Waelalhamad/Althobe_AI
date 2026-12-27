// A count written like a WhatsApp message («كحلي 54/11 56/11», or the sizes on their own lines with the color under or
// over them) → the cells of one model's table. Nothing is guessed: what doesn't fit one color and size is left out
// and named in `problems`, and he checks the table before sending.
export type CountText = { counts: { color: string; size: string; counted: number }[]; problems: string[] };

const digits = (t: string) => t.replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660)).replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0));
const plain = (t: string) =>
  digits(t)
    .toLowerCase()
    .replace(/[\u064B-\u0652\u0640]/g, "")
    .replace(/[أإآ]/g, "ا")
    .replace(/ة(?=\s|$)/g, "ه")
    .replace(/ى/g, "ي")
    .split(/\s+/)
    .map((w) => w.replace(/^ال(?=\S{3,})/, ""))
    .filter(Boolean)
    .join(" ");
// Words around the numbers that name nothing.
const FILLER = new Set(["مقاس", "قياس", "لون", "عدد", "قطعه", "قطع", "حبه", "حبات", "و", "في", "من", "عندي"]);
// "[2026/12/24, 5:50:49 PM] name: " and "12/24/26, 5:50 PM - name: ", as WhatsApp copies messages.
const HEADER = /^[\u200e\u200f\s]*(?:\[[^\]]*\d:\d\d[^\]]*\]|\d{1,4}[/.-]\d{1,2}[/.-]\d{1,4}[,،]?\s+\d{1,2}:\d\d[^-]*-)\s*[^:]*:\s?/;

type Group = { label: string; color?: string; numbers: number[][] };

export function parseCountText(text: string, colors: { color: string; sizes: string[] }[]): CountText {
  const known = new Map(colors.map((c) => [plain(c.color), c]));
  type Token = { word: string } | { numbers: number[] };
  const tokens: Token[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = digits(raw.replace(HEADER, "").replace(/[\u200e\u200f\u202a-\u202e]/g, ""))
      .split(/\s+/)
      .filter((w) => !FILLER.has(plain(w.replace(/[:،,]+$/, ""))))
      .join(" ");
    // Runs of words and runs of numbers, in the order written.
    for (const run of line.match(/\d+(?:[^\p{L}\d]+\d+)*|\p{L}[\p{L}\p{M}\s]*/gu) ?? []) {
      if (/^\d/.test(run)) tokens.push({ numbers: (run.match(/\d+/g) ?? []).map(Number) });
      else {
        const word = run.trim();
        tokens.push({ word });
      }
    }
  }

  const problems: string[] = [];
  const groups: Group[] = [];
  const first = tokens[0];
  const colorFirst = !!first && "word" in first;
  let open: number[][] = [];
  let mixed = false;
  for (const t of tokens) {
    if ("numbers" in t) {
      if (colorFirst) groups[groups.length - 1]!.numbers.push(t.numbers);
      else open.push(t.numbers);
      continue;
    }
    const group: Group = { label: t.word, color: known.get(plain(t.word))?.color, numbers: colorFirst ? [] : open };
    if (!colorFirst) {
      // Sizes come before their color here, but the last color had none: whose these are isn't clear.
      if (mixed && open.length) {
        problems.push(`«${t.word}»: الترتيب مخلوط، ما عرفنا هالأعداد لأي لون. عبّيه بإيدك`);
        group.numbers = [];
        mixed = false;
        groups.push({ ...group, label: "" });
        open = [];
        continue;
      }
      mixed = open.length === 0;
      open = [];
    }
    groups.push(group);
  }
  if (open.length) problems.push(`أعداد بدون لون: ${open.map((l) => l.join(" ")).join("، ")}`);

  const cells = new Map<string, { color: string; size: string; counted: number }>();
  const clash = new Set<string>();
  const put = (color: string, size: string, counted: number) => {
    const k = `${color}|${size}`;
    const was = cells.get(k);
    if (was && was.counted !== counted) clash.add(k);
    cells.set(k, { color, size, counted });
  };
  for (const g of groups) {
    if (!g.label) continue;
    if (!g.color) {
      problems.push(`«${g.label}» مو لون من هالموديل`);
      continue;
    }
    if (!g.numbers.length) {
      problems.push(`«${g.color}» ما في جنبو أعداد`);
      continue;
    }
    const sizes = known.get(plain(g.color))!.sizes;
    const only = sizes.length === 1 && !/^\d+$/.test(sizes[0]!) ? sizes[0]! : undefined;
    for (const line of g.numbers) {
      if (only !== undefined) {
        if (line.length === 1) put(g.color, only, line[0]!);
        else problems.push(`«${g.color}»: اكتب عدد واحد بس (${line.join(" ")})`);
        continue;
      }
      if (line.length % 2) {
        problems.push(`«${g.color}»: ناقص مقاس أو عدد (${line.join(" ")})`);
        continue;
      }
      for (let i = 0; i < line.length; i += 2) {
        const size = String(line[i]);
        if (sizes.includes(size)) put(g.color, size, line[i + 1]!);
        else problems.push(`«${g.color}»: مقاس ${size} مو بالقائمة (العدد ${line[i + 1]})`);
      }
    }
  }
  for (const k of clash) {
    const c = cells.get(k)!;
    problems.push(`«${c.color}» ${c.size} مكتوب مرتين بعددين مختلفين`);
    cells.delete(k);
  }
  return { counts: [...cells.values()], problems };
}
