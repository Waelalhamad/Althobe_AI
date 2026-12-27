// The count typed like a WhatsApp message: what it fills in the table, and what it refuses to guess.
import assert from "node:assert/strict";
import { test } from "node:test";
import { parseCountText } from "../dashboard/src/countText.ts";

const S = ["54", "56", "58", "60", "62"];
const COLORS = ["بني فاتح", "أسود", "رصاصي", "بيج", "كحلي", "بني غامق", "كموني"].map((color) => ({ color, sizes: S }));
const read = (text: string, colors = COLORS) => {
  const r = parseCountText(text, colors);
  return { cells: Object.fromEntries(r.counts.map((c) => [`${c.color} ${c.size}`, c.counted])), problems: r.problems };
};

test("the color first, on one line or over its sizes", () => {
  assert.deepEqual(read("كحلي 54/11 56/11\nاسود: ٥٨ / ٩ و 60-13"), { cells: { "كحلي 54": 11, "كحلي 56": 11, "أسود 58": 9, "أسود 60": 13 }, problems: [] });
  assert.deepEqual(read("البني الغامق\nمقاس 54 عدد 12\n56 = 13"), { cells: { "بني غامق 54": 12, "بني غامق 56": 13 }, problems: [] });
});

test("the sizes first and the color under them, copied from WhatsApp", () => {
  const r = read("[2026/12/24, 5:50:49 PM] فداء أفضل: 62/12\n60/11\n [2026/12/24, 5:50:49 PM] فداء أفضل: بني فاتح\n [2026/12/24, 5:52:15 PM] فداء أفضل: 54/11\n62//13\n [2026/12/24, 5:52:15 PM] فداء أفضل: كحلي");
  assert.deepEqual(r, { cells: { "بني فاتح 62": 12, "بني فاتح 60": 11, "كحلي 54": 11, "كحلي 62": 13 }, problems: [] });
});

test("mixed order is not guessed", () => {
  const r = read("54/11\nكحلي\nبني غامق\n54/12\n56/13\n58/11\nكموني");
  assert.deepEqual(r.cells, { "كحلي 54": 11 });
  assert.equal(r.problems.length, 2);
});

test("an unknown color, size, a missing number or two different numbers are named, never filled", () => {
  const r = read("زيتي 58/3\nأسود 64/2 58/4\nبيج 58/1 60\nكحلي 56/1\nكحلي 56/2\nبني محروق 58/7");
  assert.deepEqual(r.cells, { "أسود 58": 4 });
  assert.equal(r.problems.length, 5);
});

test("a one-size product: the color and its number", () => {
  const fur = ["بني", "بني فاتح", "عسلي"].map((color) => ({ color, sizes: ["ستاندرد"] }));
  assert.deepEqual(read("بني 47\nبني فاتح: 3\nعسلي 0", fur), { cells: { "بني ستاندرد": 47, "بني فاتح ستاندرد": 3, "عسلي ستاندرد": 0 }, problems: [] });
});
