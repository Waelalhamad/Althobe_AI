// The Libya warehouse count: photos go up one by one as he takes them, his notes are separate (each with its photos,
// on one color or the whole count), and he can add a note to the count he sent while it waits for the team.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "althobe-count-"));
process.env.DATA_DIR = tmp;
process.env.DATABASE_PATH = path.join(tmp, "agent.db");
process.env.KNOWLEDGE_DIR = path.resolve("knowledge");

const { setProductStock } = await import("../src/store.ts");
const { addCountNote, approveCount, countPhotoPath, countStatus, listCounts, submitCount, uploadCountPhoto } = await import("../src/stockCount.ts");

const SET = "طقم عربي ثلاث قطع";
setProductStock(SET, [
  { color: "فضي", size: "58", quantity: 5 },
  { color: "أسود", size: "60", quantity: 2 },
]);
const JPEG = `data:image/jpeg;base64,${Buffer.from("not really a jpeg but bytes").toString("base64")}`;

test("a photo is saved on its own and only his photos can be named", () => {
  const up = uploadCountPhoto({ data: JPEG });
  assert.equal(typeof up, "object");
  const file = (up as { file: string }).file;
  assert.match(file, /^media\/count-[0-9a-f]{24}\.jpg$/);
  assert.ok(countPhotoPath(file));
  assert.equal(countPhotoPath("media/../agent.db"), undefined);
  assert.equal(countPhotoPath("media/wa-123.jpg"), undefined);
  assert.equal(typeof uploadCountPhoto({ data: "data:text/html;base64,PGI+" }), "string");

  const foreign = submitCount({ counts: [], notes: [{ text: "x", photos: ["media/wa-123.jpg"] }] }, "staff");
  assert.equal(typeof foreign, "string");
});

test("several notes, each with its photos and color, then a late note on the pending count", () => {
  const a = (uploadCountPhoto({ data: JPEG }) as { file: string }).file;
  const b = (uploadCountPhoto({ data: JPEG }) as { file: string }).file;
  const sent = submitCount(
    {
      counts: [{ product: SET, color: "فضي", size: "58", counted: 4 }],
      extras: [{ product: SET, color: "فضي", size: "62", quantity: 1, photos: [b] }],
      notes: [
        { text: "قطعة معيوبة", product: SET, color: "فضي", photos: [a] },
        { text: "كرتونة ما فتحتها", product: "", color: "", photos: [] },
        { text: "   ", photos: [] },
      ],
    },
    "staff",
  );
  assert.equal(typeof sent, "object");
  const c = listCounts(1)[0]!;
  assert.equal(c.notes.length, 2);
  assert.deepEqual(c.notes[0]!.photos, [a]);
  assert.equal(c.notes[0]!.color, "فضي");
  assert.deepEqual(c.extras[0]!.photos, [b]);

  assert.equal(typeof addCountNote({ text: "نسيت: في 2 فضي 58 بالسيارة" }, "staff"), "object");
  assert.equal(typeof addCountNote({ text: "" }, "staff"), "string");
  const after = countStatus()!;
  assert.equal(after.notes.length, 3);
  assert.equal(after.notes[2]!.late, true);

  assert.equal(typeof approveCount(c.id), "object");
  assert.equal(typeof addCountNote({ text: "بعد الاعتماد" }, "staff"), "string");
});

test("a page from before notes still sends its one note and data photos", () => {
  const sent = submitCount({ counts: [{ product: SET, color: "أسود", size: "60", counted: 2 }], note: "ملاحظة قديمة", photos: [JPEG] }, "staff");
  assert.equal(typeof sent, "object");
  const c = listCounts(1)[0]!;
  assert.equal(c.notes.length, 1);
  assert.equal(c.notes[0]!.text, "ملاحظة قديمة");
  assert.equal(c.notes[0]!.photos.length, 1);
});
