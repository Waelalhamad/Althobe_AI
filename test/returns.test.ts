// Returns and the warehouse count: a piece Darb brings back stays held until someone has it in hand («استلمت الراجع»),
// is put back once only, and a count compares the shelf with what should be on it (available + pieces of orders still
// there), so a counted piece held for an order is never sold twice.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "althobe-returns-"));
process.env.DATA_DIR = tmp;
process.env.DATABASE_PATH = path.join(tmp, "agent.db");
process.env.KNOWLEDGE_DIR = path.resolve("knowledge");
process.env.TELEGRAM_BOT_TOKEN = "";

const { db, saveOrder, setOrderStatus, setProductStock, listStock, heldStock, onShelfHeld, receiveReturn, undoReceiveReturn } = await import("../src/store.ts");
const { submitCount, approveCount } = await import("../src/stockCount.ts");

const SET = "طقم عربي ثلاث قطع";
setProductStock(SET, [
  { color: "بني", size: "58", quantity: 5 },
  { color: "فضي", size: "60", quantity: 5 },
]);
const qty = (color: string, size: string) => listStock().find((r) => r.product === SET && r.color === color && r.size === size)!.quantity;
const order = (color: string, size: string, quantity = 1) =>
  saveOrder({ customer: "218910000001", channel: "whatsapp", name: "x", phone: "0910000000", city: "طرابلس", address: "x", items: [{ product: SET, color, size, quantity }], total: "385", notes: "", status: "confirmed" });
const darb = (id: number, status: string | null) => db.prepare("UPDATE orders SET darb_id = ?, darb_status = ? WHERE id = ?").run(status ? `d${id}` : null, status, id);
const heldBy = (id: number) => heldStock().filter((h) => h.orderId === id);

test("a return is held until received, then put back once", () => {
  const id = order("بني", "58", 2);
  assert.equal(qty("بني", "58"), 3);
  darb(id, "returning");
  assert.equal(heldBy(id)[0]?.back, true);
  assert.match(String(receiveReturn(id, true, "x")), /لسا ما قالت/); // still on the road: no button
  darb(id, "released");
  assert.equal(heldBy(id).length, 1); // back with us by Darb, nobody confirmed: still held, not sold
  assert.deepEqual(receiveReturn(id, true, "موظف ليبيا"), { pieces: 2 });
  assert.equal(qty("بني", "58"), 5);
  assert.equal(heldBy(id).length, 0);
  assert.match(String(receiveReturn(id, true, "x")), /من قبل/); // a second press adds nothing
  assert.equal(qty("بني", "58"), 5);
  // Cancelled afterwards: nothing more comes back; un-cancelled: nothing is taken (the pieces are on the shelf).
  setOrderStatus(id, "cancelled");
  setOrderStatus(id, "confirmed");
  assert.equal(qty("بني", "58"), 5);
  // Undo: held and taken again.
  assert.equal(undoReceiveReturn(id), true);
  assert.equal(qty("بني", "58"), 3);
  assert.equal(heldBy(id).length, 1);
  receiveReturn(id, true, "x");
  // Darb says delivered after all: the pieces are gone again.
  setOrderStatus(id, "delivered");
  assert.equal(qty("بني", "58"), 3);
  assert.equal(db.prepare("SELECT return_received_at FROM orders WHERE id = ?").get(id)!.return_received_at, null);
});

test("an old return can let its hold go without adding the pieces (the count puts them back); undo holds again", () => {
  const id = order("فضي", "60");
  darb(id, "returned"); // in Darb's returns box: not with us yet
  assert.match(String(receiveReturn(id, false, "x")), /لسا ما قالت/);
  darb(id, "released");
  assert.equal(qty("فضي", "60"), 4);
  assert.deepEqual(receiveReturn(id, false, "الإدارة"), { pieces: 1 });
  assert.equal(qty("فضي", "60"), 4);
  assert.equal(heldBy(id).length, 0);
  assert.equal(undoReceiveReturn(id), true);
  assert.equal(qty("فضي", "60"), 4);
  assert.equal(heldBy(id).length, 1);
  receiveReturn(id, false, "x");
});

test("the count compares the shelf with available + pieces of orders still on it", () => {
  setProductStock(SET, [
    { color: "أسود", size: "56", quantity: 3 },
    { color: "أسود", size: "58", quantity: 3 },
  ]);
  const notSent = order("أسود", "56"); // on the shelf, waiting for Darb
  const booked = order("أسود", "56");
  darb(booked, "booked"); // «تم قبول طلبك من قبل … مندوب تجميع»: Darb's collection courier took it
  const onWay = order("أسود", "56");
  darb(onWay, "on-branch"); // left with the courier
  const back = order("أسود", "58");
  darb(back, "released"); // handed back, not confirmed: on the shelf
  assert.equal(qty("أسود", "56"), 0);
  assert.equal(qty("أسود", "58"), 2);
  const shelf = onShelfHeld();
  assert.equal(shelf.get(`${SET}|أسود|56`), 1); // not the ones taken by Darb
  assert.equal(shelf.get(`${SET}|أسود|58`), 1);
  assert.equal(notSent > 0, true);

  // The warehouse counts what is really there: 1 black 56 (the one still waiting) and 3 black 58 (with the return).
  const sent = submitCount({ counts: [{ product: SET, color: "أسود", size: "56", counted: 1 }, { product: SET, color: "أسود", size: "58", counted: 3 }] }, "staff");
  assert.ok(typeof sent === "object", String(sent));
  assert.deepEqual(approveCount(sent.id), { changed: 0 }); // nothing to change: no piece sold twice
  assert.equal(qty("أسود", "56"), 0);
  assert.equal(qty("أسود", "58"), 2);
  // Then the return is confirmed: its piece is sold again.
  receiveReturn(back, true, "x");
  assert.equal(qty("أسود", "58"), 3);

  // One black 56 missing from the shelf: available goes down by one (below zero means an order can't be filled).
  const again = submitCount({ counts: [{ product: SET, color: "أسود", size: "56", counted: 0 }] }, "staff");
  assert.ok(typeof again === "object", String(again));
  approveCount(again.id);
  assert.equal(qty("أسود", "56"), -1);
});

test("the returns list: handed back and held → awaiting; before the button → old (the hold is only let go)", async () => {
  const { incomingReturns } = await import("../src/darbRedirect.ts");
  setProductStock(SET, [{ color: "كريمي", size: "56", quantity: 4 }]);
  const ship = (id: number, status: string, at: number) => {
    db.prepare("INSERT INTO darb_shipments (id, reference, status, created_at, synced_at, last_event_at) VALUES (?, ?, ?, ?, ?, ?)").run(`d${id}`, `SH${id}`, status, at, at, at);
    db.prepare("UPDATE orders SET darb_id = ?, darb_ref = ?, darb_status = ? WHERE id = ?").run(`d${id}`, `SH${id}`, status, id);
  };
  const fresh = order("كريمي", "56");
  ship(fresh, "released", Date.now() + 1000);
  const old = order("كريمي", "56");
  ship(old, "released", 1);
  const atDarb = order("كريمي", "56");
  ship(atDarb, "returned", Date.now());
  const list = await incomingReturns();
  const row = (id: number) => list.find((r) => r.orderId === id);
  assert.equal(row(fresh)?.awaiting, true);
  assert.equal(row(fresh)?.old, false);
  assert.equal(row(old)?.awaiting, true);
  assert.equal(row(old)?.old, true);
  assert.equal(row(atDarb)?.awaiting, false);
  assert.equal(row(fresh)?.items[0]?.product, SET);
  receiveReturn(fresh, true, "x");
  const after = await incomingReturns();
  assert.equal(after.find((r) => r.orderId === fresh)?.awaiting, false);
  assert.ok(after.find((r) => r.orderId === fresh)?.receivedAt);
});

test("a cancel gives the pieces back only while they are on our shelf; taken by Darb, they wait for «استلمت الراجع»", async () => {
  await import("../src/darbTrack.ts");
  const { pickedUp } = await import("../src/store.ts");
  setProductStock(SET, [{ color: "رمادي", size: "60", quantity: 5 }]);
  const ship = (id: number, status: string, types: string[]) => {
    db.prepare("DELETE FROM darb_shipments WHERE id = ?").run(`d${id}`);
    db.prepare("INSERT INTO darb_shipments (id, reference, status, created_at, synced_at, timeline) VALUES (?, ?, ?, ?, ?, ?)").run(
      `d${id}`, `SH${id}`, status, 1, 1, JSON.stringify(types.map((type, i) => ({ type, text: type, at: i + 1 }))),
    );
    darb(id, status);
  };

  // Still waiting at Darb (pending): cancelling puts it back for sale.
  const waiting = order("رمادي", "60");
  ship(waiting, "pending", ["info"]);
  assert.equal(pickedUp(waiting), false);
  setOrderStatus(waiting, "cancelled");
  assert.equal(qty("رمادي", "60"), 5);

  // On the road with Darb: cancelled here, still held (shown as coming back) until the warehouse has it.
  const onRoad = order("رمادي", "60", 2);
  ship(onRoad, "delayed", ["info", "booked", "accepted", "delayed"]);
  setOrderStatus(onRoad, "cancelled");
  assert.equal(qty("رمادي", "60"), 3);
  assert.equal(heldBy(onRoad)[0]?.back, true);
  assert.equal(onShelfHeld().get(`${SET}|رمادي|60`) ?? 0, 0); // not on the shelf: a count doesn't expect it
  ship(onRoad, "released", ["info", "booked", "cancelled", "returning", "released"]);
  assert.equal(onShelfHeld().get(`${SET}|رمادي|60`), 2); // handed back: on the shelf, still held
  assert.deepEqual(receiveReturn(onRoad, true, "موظف ليبيا"), { pieces: 2 });
  assert.equal(qty("رمادي", "60"), 5);
  // Undo the receive of a cancelled order: held again.
  assert.equal(undoReceiveReturn(onRoad), true);
  assert.equal(qty("رمادي", "60"), 3);
  receiveReturn(onRoad, true, "x");
  assert.equal(qty("رمادي", "60"), 5);

  // Darb cancelled it before anyone took it (no "booked"): never left the shelf.
  const neverLeft = order("رمادي", "60");
  ship(neverLeft, "cancelled", ["info", "cancelled"]);
  assert.equal(pickedUp(neverLeft), false);
  assert.equal(onShelfHeld().get(`${SET}|رمادي|60`), 1);
  // Darb cancelled it after its courier took it (the customer refused): coming back, not on the shelf.
  ship(neverLeft, "cancelled", ["info", "booked", "delayed", "cancelled"]);
  assert.equal(pickedUp(neverLeft), true);
  assert.equal(heldBy(neverLeft)[0]?.back, true);
  assert.equal(onShelfHeld().get(`${SET}|رمادي|60`) ?? 0, 0);
});

test("cancelled while waiting at Darb, then Darb's courier takes it anyway: held again", async () => {
  const { holdIfPickedUp } = await import("../src/store.ts");
  setProductStock(SET, [{ color: "زيتي", size: "62", quantity: 2 }]);
  const id = order("زيتي", "62");
  darb(id, "pending");
  setOrderStatus(id, "cancelled");
  assert.equal(qty("زيتي", "62"), 2);
  assert.equal(holdIfPickedUp(id), false); // still pending
  darb(id, "booked");
  assert.equal(holdIfPickedUp(id), true);
  assert.equal(qty("زيتي", "62"), 1);
  assert.equal(holdIfPickedUp(id), false); // once
  assert.equal(heldBy(id)[0]?.back, true);
});

test("the stock page moves a cell by what was changed, never undoing an order taken meanwhile; each change is logged", async () => {
  const { saveProductStock, listMoves } = await import("../src/store.ts");
  setProductStock(SET, [
    { color: "كحلي", size: "56", quantity: 10 },
    { color: "كحلي", size: "58", quantity: 4 },
  ]);
  // The page loaded 10 and 4. An order takes a 56 while it is open.
  order("كحلي", "56");
  assert.equal(qty("كحلي", "56"), 9);
  // The team adds 5 new pieces to 56 (typed 15 over the 10 it saw) and only marks 58 hidden.
  const moved = saveProductStock(
    SET,
    [
      { color: "كحلي", size: "56", quantity: 15, base: 10 },
      { color: "كحلي", size: "58", quantity: 4, base: 4, hidden: true },
    ],
    "الإدارة",
    "بضاعة جديدة وصلت",
  );
  assert.equal(qty("كحلي", "56"), 14); // 9 + 5: the order's piece stays off
  assert.equal(qty("كحلي", "58"), 4);
  assert.equal(listStock().find((r) => r.color === "كحلي" && r.size === "58")!.hidden, true);
  assert.deepEqual(moved, [{ color: "كحلي", size: "56", before: 9, after: 14 }]);
  const log = listMoves(SET).filter((m) => m.color === "كحلي");
  assert.equal(log[0]!.kind, "manual");
  assert.equal(log[0]!.delta, 5);
  assert.equal(log[0]!.reason, "بضاعة جديدة وصلت");
  assert.ok(log.some((m) => m.kind === "order" && m.delta === -1));
  // A clearance-only save (same numbers) moves nothing.
  assert.deepEqual(saveProductStock(SET, [{ color: "كحلي", size: "56", quantity: 14, base: 14 }, { color: "كحلي", size: "58", quantity: 4, base: 4 }], "الإدارة", ""), []);
  assert.equal(qty("كحلي", "56"), 14);
});

test("a piece coming back is sold by the AI, once; the stock table's own numbers don't move", async () => {
  await import("../src/darbTrack.ts");
  const { sellableStock, returnsButtonFrom } = await import("../src/store.ts");
  const { missingStock, soldFromReturns, stockForPrompt } = await import("../src/stock.ts");
  setProductStock(SET, [{ color: "خمري", size: "58", quantity: 1 }]);
  const item = [{ product: SET, color: "خمري", size: "58", quantity: 1 }];
  const sellable = () => sellableStock().find((r) => r.product === SET && r.color === "خمري")!.quantity;
  const ship = (id: number, status: string, types: string[], at = Date.now() + 1000) => {
    db.prepare("DELETE FROM darb_shipments WHERE id = ?").run(`d${id}`);
    db.prepare("INSERT INTO darb_shipments (id, reference, status, created_at, synced_at, last_event_at, timeline) VALUES (?, ?, ?, ?, ?, ?, ?)").run(
      `d${id}`, `SH${id}`, status, 1, at, at, JSON.stringify(types.map((type) => ({ type, text: type, at: 1 }))),
    );
    darb(id, status);
  };

  const first = order("خمري", "58");
  ship(first, "delayed", ["booked", "delayed"]);
  assert.equal(sellable(), 0); // on its way to its customer
  assert.equal(missingStock(item).length, 1);
  setOrderStatus(first, "cancelled");
  assert.equal(sellable(), 0); // cancelled by us, Darb still carries it: may be redirected
  setOrderStatus(first, "confirmed");
  for (const status of ["returning", "returned", "released", "cancelled"]) {
    ship(first, status, ["booked", status]);
    assert.equal(sellable(), 1, status);
    assert.equal(qty("خمري", "58"), 0, status);
  }
  ship(first, "cancelled", ["cancelled"]); // never picked up
  assert.equal(sellable(), 0);
  ship(first, "released", ["booked", "released"], returnsButtonFrom() - 1); // before the button: counted already
  assert.equal(sellable(), 0);

  ship(first, "returned", ["booked", "returned"]);
  assert.match(stockForPrompt(), /خمري: available in 58/);
  assert.deepEqual(missingStock(item), []);
  assert.deepEqual(soldFromReturns(item), []); // nothing sold on it yet
  order("خمري", "58"); // sold again while still at Darb
  assert.equal(qty("خمري", "58"), -1);
  assert.equal(sellable(), 0);
  assert.equal(missingStock(item).length, 1); // not twice
  assert.match(stockForPrompt(), /خمري: SOLD OUT/);
  assert.match(soldFromReturns(item)[0]!, new RegExp(`#${first} \\(لسا عند درب\\)`));
  ship(first, "released", ["booked", "released"]);
  assert.deepEqual(receiveReturn(first, true, "x"), { pieces: 1 });
  assert.equal(qty("خمري", "58"), 0);
  assert.equal(sellable(), 0);
});
