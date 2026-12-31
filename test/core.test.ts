// The checks that decide whether a customer's order is saved, confirmed or flagged. Run before every deploy
// (npm run build): a broken one silently refuses every order, as a regex that lost its backslashes once did.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

// A throwaway database and the repo's knowledge files, never the live ones.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "althobe-test-"));
process.env.DATA_DIR = tmp;
process.env.DATABASE_PATH = path.join(tmp, "agent.db");
process.env.KNOWLEDGE_DIR = path.resolve("knowledge");

const { libyanMobile, sizeForWeight, summaryAnswered, orderSummary, addressGaps } = await import("../src/agent.ts");
const { BOOKED } = await import("../src/supervisor.ts");

test("Libyan mobile numbers in every form customers write them", () => {
  for (const ok of ["0944569150", "944569150", "218944569150", "+218 94 456 9150", "00218944569150", "092-531-6390", "٠٩٢٥٣١٦٣٩٠"]) {
    assert.ok(libyanMobile(ok), ok);
  }
  for (const bad of ["094456915", "09445691500", "0964569150", "0214569150", "905529834877", ""]) {
    assert.ok(!libyanMobile(bad), bad);
  }
});

test("size for weight follows the size table", () => {
  assert.equal(sizeForWeight(60), "56");
  assert.equal(sizeForWeight(80), "56");
  assert.equal(sizeForWeight(81), "58");
  assert.equal(sizeForWeight(95), "60");
  assert.equal(sizeForWeight(105), "62");
  assert.equal(sizeForWeight(130), undefined);
});

test("the set that also comes in 54 gives it up to 70 kg; the others start at 56", async () => {
  const { setProductStock } = await import("../src/store.ts");
  setProductStock("طقم عربي ثلاث قطع", [{ color: "أسود", size: "56", quantity: 1 }]);
  setProductStock("طقم عربي رسمي", [{ color: "أسود", size: "54", quantity: 1 }, { color: "أسود", size: "56", quantity: 1 }]);
  assert.equal(sizeForWeight(68, "طقم عربي رسمي"), "54");
  assert.equal(sizeForWeight(70, "طقم عربي رسمي"), "54");
  assert.equal(sizeForWeight(71, "طقم عربي رسمي"), "56");
  assert.equal(sizeForWeight(68, "طقم عربي ثلاث قطع"), "56");
  assert.equal(sizeForWeight(68, ""), "56");
});

test("an order needs a summary the customer answered", () => {
  const details = { role: "customer" as const, text: "علي الهادي طبرق جوار قهوت الاقواس 0944569150" };
  const summary = { role: "business" as const, text: "المنتج: طقم عربي 3 قطع\nنثبّتلك الطلب استاذ؟" };
  assert.equal(summaryAnswered([details]), false);
  assert.equal(summaryAnswered([details, { role: "business", text: "باهي استاذ" }]), false);
  assert.equal(summaryAnswered([details, summary]), false);
  assert.equal(summaryAnswered([details, summary, { role: "customer", text: "تم" }]), true);
});

test("a summary without «المنتج:» still counts once confirmed; a booking with no order is caught", async () => {
  const { saysBooked, bookedBefore } = await import("../src/agent.ts");
  const summary = { role: "business" as const, text: "المقاس: 62\nالاسم: محمد\nالرقم: 0912345678\nالمدينة: بنغازي\nاللون: رصاصي\nنثبّت الطلب استاذ؟" };
  assert.equal(summaryAnswered([summary, { role: "customer", text: "تمام" }]), true);
  // Asking for the details isn't a summary.
  assert.equal(summaryAnswered([{ role: "business", text: "مقاسه 58.\nالاسم: ؟\nالرقم: ؟" }, { role: "customer", text: "تمام" }]), false);
  assert.ok(saysBooked("تمام استاذ، تم الحجز 🙏"));
  assert.ok(!saysBooked("إذا تم الحجز اليوم يوصلك بكرا"));
  assert.ok(!saysBooked("نحجزلك الكحلي؟"));
  assert.equal(bookedBefore([summary]), false);
  assert.equal(bookedBefore([{ role: "business", text: "تم الحجز 🙏" }]), true);
  assert.equal(bookedBefore([], "Has order #12 (status: confirmed, 1 days ago)."), true);
  assert.equal(bookedBefore([], "Has order #12 (status: delivered, 30 days ago)."), false);
});

test("an ad screenshot's caption names the product", async () => {
  const { productInCaption } = await import("../src/agent.ts");
  const products = ["طقم عربي ثلاث قطع", "طقم عربي رسمي", "طقم سادة فرملة وجهين", "طقم سادة فرملة حادّة", "طقم مطرز موج/شتوي", "فروة أبو شهري مطرز شبك"];
  assert.equal(productInCaption("شركة الثوب العربي الزي العربي والطقم الرسمي... في لبسة وحدة ... المزيد", products), "طقم عربي رسمي");
  assert.equal(productInCaption("شركة الثوب العربي دردشة على واتساب", products), undefined);
  assert.equal(productInCaption("طقم عربي ثلاث قطع", products), undefined); // every set is three pieces: the look decides
  assert.equal(productInCaption("", products), undefined);
});

test("the assistant's note to itself is never a message to the customer", async () => {
  const { talksAboutCustomer, styleProblems } = await import("../src/agent.ts");
  for (const bad of [
    "بما أن المستخدم وافق على مشاهدة الألوان، نرسل صور طقم سادة فرملة وجهين المتوفرة في المقاسات المناسبة.",
    "الزبون وافق على الصور، نبعتوله الألوان", "نستدعي submit_order", "هذي p131 و p132", "The user wants photos", "نرد للعميل بالسعر",
  ]) assert.ok(talksAboutCustomer(bad), bad);
  for (const ok of ["هذي ألوانه 👌 شن اللون اللي عجبك؟", "كل زبون يقيسه قدام المندوب", "الزباين يحبوه هلبا", "485 دينار، والتوصيل مجاني", "https://fb.me/p131", "LY38046003000001234567890"]) assert.ok(!talksAboutCustomer(ok), ok);
  const { silenceNote } = await import("../src/agent.ts");
  for (const quiet of ["لا يحتاج رد، مجرد ملصق بدون سؤال أو طلب جديد.", "ما يحتاجش رد", "لا حاجة للرد", "No reply needed"]) assert.ok(silenceNote(quiet), quiet);
  for (const ok of ["بمجرد يطلع يتابعوه معاك على طول", "ما تحتاج تدفع شي قبل الاستلام", "نردوا عليك توا", "ما في داعي تحوّل، كاش عند الاستلام"]) assert.ok(!silenceNote(ok), ok);
  assert.ok(styleProblems("بما أن المستخدم وافق، نرسل الصور").some((p) => p.includes("note to yourself")));
});

test("the same question isn't asked twice in a chat", async () => {
  const { repeatedQuestion } = await import("../src/agent.ts");
  const history = [{ role: "business" as const, text: "حياك الله استاذ 😊\nشن اللون اللي عجبك؟" }, { role: "customer" as const, text: "كم السعر" }];
  assert.equal(repeatedQuestion("485 دينار، والدفع عند الاستلام 👌 شن اللون اللي عجبك استاذ؟", history), "شن اللون اللي عجبك");
  assert.equal(repeatedQuestion("485 دينار 👌 قولي وزنك تقريباً ونقولك مقاسك؟", history), undefined);
  assert.equal(repeatedQuestion("باهي استاذ", history), undefined);
  const summary = "المنتج: طقم عربي رسمي\nاللون: كحلي\nنثبّتلك الطلب استاذ؟";
  assert.equal(repeatedQuestion(summary, [{ role: "business", text: summary }]), undefined);
});

test("a short yes while buying goes on; after a goodbye or a booking it doesn't", async () => {
  const { goesOn, barePrice } = await import("../src/agent.ts");
  assert.ok(goesOn("تمام", "كاش عند الاستلام أو تحويل، اللي يريحك 👌"));
  assert.ok(goesOn("ماشى", "أكبر مقاس عندنا فيه 62، وإذا تبي نوريك طقم فيه 64 نقدر 👌"));
  for (const [t, ours] of [["تمام", "على راحتك استاذ، وقت ما تبي احنا حاضرين 🙏"], ["تمام", "تم الحجز استاذ 🙏 الفريق يتواصل معاك لتأكيد موعد التوصيل"], ["شكرا", "485 دينار والتوصيل مجاني"], ["👍", "485 دينار والتوصيل مجاني"]]) assert.ok(!goesOn(t!, ours!), t + ours);
  assert.ok(barePrice("485 دينار، والتوصيل مجاني", []));
  assert.equal(barePrice("485 دينار، قماش تويوبو ياباني، والتوصيل مجاني", []), undefined);
  assert.equal(barePrice("485 دينار", [{ role: "business", text: "485 دينار، قماش ياباني" }]), undefined);
  assert.equal(barePrice("385 دينار، والتوصيل مجاني", []), undefined);
});

test("customers read «التوصيل مجاني», never «شامل التوصيل»", async () => {
  const { freeDelivery } = await import("../src/agent.ts");
  assert.equal(freeDelivery("الإجمالي: 485 دينار (شامل التوصيل)\nالدفع: كاش"), "الإجمالي: 485 دينار، والتوصيل مجاني\nالدفع: كاش");
  assert.equal(freeDelivery("إيه استاذ، 485 دينار شامل التوصيل 👌"), "إيه استاذ، 485 دينار، والتوصيل مجاني 👌");
  assert.equal(freeDelivery("السعر نهائي، وهو شامل التوصيل لباب بيتك والدفع عند الاستلام"), "السعر نهائي، والتوصيل مجاني لباب بيتك والدفع عند الاستلام");
  assert.equal(freeDelivery("السعر ثابت، وشامل التوصيل لباب بيتك"), "السعر ثابت، والتوصيل مجاني لباب بيتك");
  assert.equal(freeDelivery("485 دينار\nشامل التوصيل"), "485 دينار\nالتوصيل مجاني");
  assert.equal(freeDelivery("التوصيل مجاني استاذ، داخل في السعر 👌"), "التوصيل مجاني استاذ 👌");
  for (const same of ["485 دينار، والتوصيل مجاني لباب بيتك", "كان ما جاش عليك، تدفع كلفة التوصيل للمندوب", "الطقم شامل 3 قطع"]) assert.equal(freeDelivery(same), same);
});

test("«اوكي» to the summary saves the order; it isn't asked again", async () => {
  const { asksAgain, confirmedSummary, goesOn } = await import("../src/agent.ts");
  const summary = { role: "business" as const, text: "المنتج: طقم عربي رسمي\nالعدد: 2\nالإجمالي: 970 دينار، والتوصيل مجاني\nنثبّتلك الطلب استاذ؟" };
  assert.ok(confirmedSummary([summary, { role: "customer", text: "اوكي" }]));
  assert.ok(!confirmedSummary([summary, { role: "customer", text: "خلي المقاس 58" }]));
  assert.ok(asksAgain("نثبّت استاذ؟"));
  assert.ok(asksAgain("باهي، نثبّتلك الطلب استاذ؟"));
  assert.ok(!asksAgain(summary.text)); // a changed summary asks again, rightly
  assert.ok(!asksAgain("شن اللون اللي عجبك؟"));
  assert.ok(goesOn("تمام", "مصرف الصحارى\nرقم الحساب: LY91\nبعد التحويل ابعتلنا صورة الإيصال استاذ 🙏"));
});

test("an order's color and size are the ones the customer read in the summary (#394: asked black, shipped beige)", async () => {
  const { notInSummary, summaryLacks, confirmedSummary } = await import("../src/agent.ts");
  const { config } = await import("../src/config.ts");
  assert.ok(config.historyLimit >= 60);
  const without = "المنتج: طقم عربي رسمي\nالمقاس: 58\nالعدد: 1\nالاسم: صلاح\nالرقم: 0912123777\nنثبّتلك الطلب استاذ؟";
  const withColor = without.replace("المقاس", "اللون: أسود\nالمقاس");
  const history = (text: string) => [{ role: "customer" as const, text: "اسود" }, { role: "business" as const, text }, { role: "customer" as const, text: "نعم" }];
  const item = (color: string, size = "58") => [{ product: "طقم عربي رسمي", color, size, quantity: 1 }];
  assert.equal(notInSummary(item("بيج"), history(without)).length, 1);
  assert.equal(notInSummary(item("بيج"), history(withColor)).length, 1);
  assert.equal(notInSummary(item("اسود"), history(withColor)).length, 0);
  assert.equal(notInSummary(item("الأسود", "60"), history(withColor)).length, 1);
  assert.equal(notInSummary(item("بني فاتح"), history(without.replace("المقاس", "- بني فاتح مقاس 58\nالمقاس"))).length, 0);
  assert.match(summaryLacks(without)!, /color/);
  assert.equal(summaryLacks(withColor), undefined);
  assert.equal(summaryLacks("شن المقاس اللي تبيه؟"), undefined);
  assert.ok(confirmedSummary([{ role: "business", text: withColor }, { role: "customer", text: "أن شاء الله" }]));
});

test("no summary and no order without an address, or with only the WhatsApp profile's name (#421)", async () => {
  const { noPlace, summaryNoPlace, profileName } = await import("../src/agent.ts");
  const summary = "المنتج: طقم عربي رسمي\nاللون: بيج\nالمقاس: 58\nالعدد: 1\nالاسم: المهدي عبدالله الخاص\nالرقم: 0927494891\nالإجمالي: 485 دينار\nنثبّتلك الطلب استاذ؟";
  assert.ok(summaryNoPlace(summary));
  assert.ok(summaryNoPlace(summary.replace("الإجمالي", "العنوان: -\nالإجمالي")));
  assert.ok(!summaryNoPlace(summary.replace("الإجمالي", "العنوان: ودان\nالإجمالي")));
  assert.ok(!summaryNoPlace("ووين بالزبط؟"));
  assert.ok(noPlace({ city: "", address: " - " }));
  assert.ok(!noPlace({ city: "بنغازي", address: "" }));
  assert.ok(!noPlace({ city: "", address: "https://maps.app.goo.gl/x" }));
  const them = (text: string) => [{ role: "customer" as const, text }];
  const context = { customerName: "المهدي  عبدالله الخاص" };
  assert.ok(profileName("المهدي عبدالله الخاص", them("تم"), context));
  assert.ok(!profileName("المهدي عبدالله الخاص", them("المهدى عبدالله"), context));
  assert.ok(!profileName("علي سالم", them("تم"), context));
});

test("a customer who wants two gets two (#418: summary of one fur for 670, one saved for 335)", async () => {
  const { otherTotal, summaryMiscount, piecesAsked, orderSummary } = await import("../src/agent.ts");
  const us = (text: string) => ({ role: "business" as const, text });
  const them = (text: string) => ({ role: "customer" as const, text });
  const fur = (color: string) => ({ product: "فروة أبو شهري مطرز حلزون", color, size: "ستاندرد", quantity: 1 });
  const summary = "المنتج: فروة أبو شهري مطرز حلزون\nاللون: أسود\nالعدد: 1\nالاسم: مهند\nالرقم: 0918459771\nالإجمالي: 670 دينار، والتوصيل مجاني\nنثبّتلك الطلب استاذ؟";
  const chat = [us("السعر ثابت 335 للوحدة"), them("اسمعني عطني لثنين الاسود ولبني")];
  assert.match(summaryMiscount(summary, chat)!, /price of 2/);
  assert.match(summaryMiscount(summary.replace("670", "335"), chat)!, /asked for two/);
  assert.equal(summaryMiscount(summary.replace("670", "335"), [...chat, them("خلاص وحدة بس")]), undefined);
  assert.equal(summaryMiscount(summary.replace("670", "335"), [chat[0]!, them("نبي الاسود")]), undefined);
  const said = [...chat, us(summary), them("اي")];
  assert.equal(otherTotal({ items: [fur("أسود")], total: "335 دينار" }, said).length, 1);
  const both = { name: "مهند", phone: "0918459771", city: "الكفرة", address: "الجوف", items: [fur("أسود"), fur("بني")], total: "670 دينار", notes: "" };
  const good = orderSummary(both);
  assert.equal(summaryMiscount(good, chat), undefined);
  assert.deepEqual(otherTotal(both, [...chat, us(good), them("اي")]), []);
  assert.deepEqual(otherTotal({ ...both, total: "1,455 دينار" }, [us(good.replace("670", "1455")), them("اي")]), []);
  assert.deepEqual(otherTotal(both, said), []); // «العدد: 1» with the price of both: saved, not asked again
  for (const two of ["انا نبي اثنين", "يجي اخد اثنين", "لا نبي لثنين", "نبي زوز", "طقمين"]) assert.equal(piecesAsked([them(two)]), 2, two);
  for (const other of ["يوصل يوم الاثنين؟", "العدد وحدة", "نحجز اثنين وستين", "السلام عليكم"]) assert.notEqual(piecesAsked([them(other)]), 2, other);
});

test("the bot sends no 👌 or 🙏; the team's own words stay as written", async () => {
  const { noHands, saveMessage, getHistory } = await import("../src/store.ts");
  assert.equal(noHands("485 دينار 👌 شن اللون؟"), "485 دينار شن اللون؟");
  assert.equal(noHands("حاضر استاذ 🙏🏽\nشن المقاس؟ 👌"), "حاضر استاذ\nشن المقاس؟");
  assert.equal(noHands("👌"), "تمام 😊");
  assert.equal(noHands("حياك الله 😊 ❤️ 👍"), "حياك الله 😊 ❤️ 👍");
  saveMessage({ customer: "218910000777", role: "business", source: "ai", text: "تمام استاذ 🙏" });
  saveMessage({ customer: "218910000777", role: "business", source: "staff", text: "أهلا 🙏" });
  assert.deepEqual(getHistory("218910000777").map((t) => t.text), ["تمام استاذ", "أهلا"]); // the model never reads them back
});

test("our own summary has every line the team expects", () => {
  const text = orderSummary({
    name: "علي الهادي",
    phone: "0944569150",
    city: "طبرق",
    address: "طبرق - جوار قهوت الاقواس",
    items: [{ product: "طقم عربي 3 قطع", color: "كريمي", size: "56", quantity: 1 }],
    total: "385 دينار",
    notes: "",
  });
  for (const line of ["المنتج:", "اللون: كريمي", "المقاس: 56", "العدد: 1", "الاسم: علي الهادي", "الرقم: 0944569150", "العنوان: طبرق", "الإجمالي: 385 دينار", "الدفع: كاش", "نثبّتلك"]) {
    assert.ok(text.includes(line), line);
  }
});

test("address gaps", () => {
  assert.deepEqual(addressGaps({ city: "طبرق", address: "طبرق - جوار قهوت الاقواس" }), []);
  assert.ok(addressGaps({ city: "", address: "" }).length);
});

test("'booked' words the supervisor watches for", () => {
  for (const said of ["تمام استاذ، تم الحجز 🙏", "تم تثبيت طلبك", "ثبتنالك الطلب", "تم تأكيد الطلب"]) assert.ok(BOOKED.test(said), said);
  assert.ok(!BOOKED.test("ابعتلي اسمك ورقمك باش نحجزلك"));
});

// Regexes written through a script once lost their backslashes ("[1-5]d{7}" instead of "[1-5]\d{7}") and
// every phone was refused. A regex class letter right after a bracket, bar or slash with no backslash is that.
test("no regex lost its backslashes", () => {
  const files = ["src", "dashboard/src"].flatMap((dir) =>
    fs.readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((f) => /\.tsx?$/.test(f)).map((f) => path.join(dir, f)),
  );
  const broken = files.flatMap((file) =>
    fs
      .readFileSync(file, "utf8")
      .split("\n")
      .flatMap((line, i) => (/(?<=[\]\)\/|(?:^])[dDsSwW](?:[*+?]|\{\d)|(?<![\\\w])p\{L\}/.test(line) ? [`${file}:${i + 1}`] : [])),
  );
  assert.deepEqual(broken, []);
});

test("the price goes with free delivery and cash on delivery", async () => {
  const { priceProblems, withPaymentTerms } = await import("../src/agent.ts");
  const asked = [{ role: "customer" as const, text: "[from the ad: «الثوب العربي» 385] السلام عليكم، بكم؟" }];
  assert.deepEqual(priceProblems("385 دينار، والتوصيل مجاني لباب بيتك والدفع عند الاستلام 😊", asked), []);
  assert.equal(priceProblems("سعره 385 دينار 😊", asked).length, 1);
  // From the ad without asking: no price in the first reply ("عليكم" isn't "كم").
  const notAsked = [{ role: "customer" as const, text: "[from the ad: «الثوب العربي» 385] السلام عليكم، نبي نطلب الثوب العربي" }];
  assert.equal(priceProblems("385 دينار، والتوصيل مجاني والدفع عند الاستلام", notAsked).length, 1);
  assert.deepEqual(priceProblems("حياك الله استاذ 😊 طقم كامل 3 قطع", notAsked), []);
  // A summary isn't checked.
  assert.deepEqual(priceProblems("المنتج: طقم\nالإجمالي: 385 دينار", notAsked), []);

  assert.equal(withPaymentTerms("سعره 385 دينار، والتوصيل مجاني 😊\nشن اللون اللي عجبك؟", asked), "سعره 385 دينار، والتوصيل مجاني، والدفع عند الاستلام 😊\nشن اللون اللي عجبك؟");
  assert.equal(withPaymentTerms("385 دينار.", asked), "385 دينار، والتوصيل مجاني لباب بيتك والدفع عند الاستلام");
  const said = [...asked, { role: "business" as const, text: "385 دينار والدفع عند الاستلام" }];
  assert.equal(withPaymentTerms("385 دينار بس", said), "385 دينار بس");
});

test("one color is never booked in two sizes (try both, return one)", async () => {
  const { twoSizesOneColor } = await import("../src/agent.ts");
  assert.deepEqual(twoSizesOneColor([{ color: "أسود", size: "56" }, { color: "أسود", size: "58" }]), ["أسود"]);
  assert.deepEqual(twoSizesOneColor([{ color: "أبيض", size: "58" }, { color: "أسود", size: "58" }]), []);
  assert.deepEqual(twoSizesOneColor([{ color: "بني", size: "56" }, { color: "بني", size: 56 }]), []);
});

test("a message that corrects itself is caught", async () => {
  const { selfCorrects, styleProblems } = await import("../src/agent.ts");
  assert.ok(selfCorrects("باهي استاذة، المقاسات 62 المتوفرة عندنا: أبيض، أبيض؟ لا — غلط. نعيد: أبيض، أسود، بيج، فضي."));
  assert.ok(selfCorrects("المتوفر: أسود، أسود، بني"));
  assert.ok(selfCorrects("مقاس 58 لا - غلط، 60"));
  assert.ok(!selfCorrects("المتوفر عندنا: أبيض، أسود، بيج، فضي. شن اللون اللي تبيه؟"));
  assert.ok(!selfCorrects("لا استاذ، التوصيل مجاني لباب بيتك"));
  assert.ok(styleProblems("شن اللون اللي تريديه؟").some((p) => p.includes("تريديه")));
});

test("a phone number found inside what the customer wrote", async () => {
  const { libyanMobileIn } = await import("../src/almostOrders.ts");
  assert.equal(libyanMobileIn("عبدو الفرجاني0911398059"), "0911398059");
  assert.equal(libyanMobileIn("رقمي ٠٩٢٣٢٦١١٤٩"), "0923261149");
  assert.equal(libyanMobileIn("+218 94 456 9150 بنغازي"), "0944569150");
  assert.equal(libyanMobileIn("الوزن 95 والطول 170"), undefined);
  assert.equal(libyanMobileIn("09445691500"), undefined);
});

test("Dualhook's upstream failure is a passing send error", async () => {
  const { isPassingSendError } = await import("../src/channels/whatsapp.ts");
  assert.ok(isPassingSendError(404, '{"error":{"message":"Upstream request failed"}}'));
  assert.ok(!isPassingSendError(400, '{"error":{"message":"Recipient phone number not in allowed list","code":131030}}'));
});

test("a color with only a few pieces left is marked for the AI", async () => {
  const { stockForPrompt } = await import("../src/stock.ts");
  const { db } = await import("../src/store.ts");
  const put = db.prepare("INSERT OR REPLACE INTO stock (product, color, size, quantity, updated_at) VALUES (?, ?, ?, ?, 0)");
  put.run("فروة تجربة", "فضي", "ستاندرد", 2);
  put.run("فروة تجربة", "بني", "ستاندرد", 40);
  const text = stockForPrompt();
  assert.match(text, /- فضي: available in ستاندرد — ONLY A FEW LEFT/);
  assert.doesNotMatch(text, /- بني: available in ستاندرد — ONLY A FEW LEFT/);
});

test("a photo we send is named with its model, except the set's", async () => {
  const { photoLabel } = await import("../src/catalog.ts");
  const { SET_NAME } = await import("../src/store.ts");
  const item = { id: "p36", name: "بني", description: "", file: "", mime: "", createdAt: 0 };
  assert.equal(photoLabel({ ...item, product: "فروة أبو شهري مطرز حلزون" }, SET_NAME), "فروة أبو شهري مطرز حلزون - بني");
  assert.equal(photoLabel({ ...item, product: "الطقم العربي" }, SET_NAME), "بني");
  assert.equal(photoLabel(item, SET_NAME), "بني");
});

test("an order for the set in a chat about the fur only is caught", async () => {
  const { wrongProduct } = await import("../src/agent.ts");
  const set = [{ product: "طقم عربي ثلاث قطع", color: "أسود", size: "56", quantity: 1 }];
  const fur = [{ product: "فروة أبو شهري مطرز حلزون", color: "أسود", size: "ستاندرد", quantity: 1 }];
  assert.equal(wrongProduct(set, { fur: true, set: false }).length, 1);
  assert.equal(wrongProduct(fur, { fur: true, set: false }).length, 0);
  assert.equal(wrongProduct(set, { fur: true, set: true }).length, 0);
  assert.equal(wrongProduct(fur, { fur: false, set: true }).length, 1);
  assert.equal(wrongProduct(set, undefined).length, 0);
});

test("only a real courier's number goes to the customer", async () => {
  const { delivererPhone } = await import("../src/darbTrack.ts");
  assert.equal(delivererPhone("حمزة ابوساسية", "+218919667744"), "0919667744");
  assert.equal(delivererPhone("احميد مندوب سبها", "+218920430877"), "0920430877");
  assert.equal(delivererPhone("في طريق الي المنطقة الشرقية", "+21899999999956"), undefined);
  assert.equal(delivererPhone("في الطريق المنطقة الوسطى", "+218978987456132"), undefined);
  assert.equal(delivererPhone("في الطريق غرب طرابلس", "+218945660101"), undefined);
  assert.equal(delivererPhone("علي بن عبدالله موظف رواجع HB", "+218931328062"), undefined);
  assert.equal(delivererPhone("صالح هميله منسق رحلات", "+218912345678"), undefined);
  assert.equal(delivererPhone("مصطفى عبدالرحمن", "+218981234567"), undefined);
  assert.equal(delivererPhone("مندوب", null), undefined);
});

test("the team's product details go to the assistant, above the knowledge", async () => {
  const { stockForPrompt } = await import("../src/stock.ts");
  const { setProductDetails, setProductStock, listStock } = await import("../src/store.ts");
  setProductDetails("فروة تفاصيل", "القماش: أبو شهري ناعم وتقيل");
  const text = stockForPrompt();
  assert.match(text, /# Product details from the team/);
  assert.match(text, /## فروة تفاصيل\nالقماش: أبو شهري ناعم وتقيل/);
  // Saving the quantities doesn't touch the details.
  setProductStock("فروة تفاصيل", [{ color: "بني", size: "ستاندرد", quantity: 5 }]);
  assert.ok(listStock().some((r) => r.product === "فروة تفاصيل"));
  assert.match(stockForPrompt(), /أبو شهري ناعم وتقيل/);
  setProductDetails("فروة تفاصيل", "  ");
  assert.doesNotMatch(stockForPrompt(), /أبو شهري ناعم وتقيل/);
});

test("pieces on the team's special price are offered to the right size only", async () => {
  const { stockForPrompt } = await import("../src/stock.ts");
  const { setProductStock, setClearance, deleteProductStock } = await import("../src/store.ts");
  setProductStock("طقم تجربة العرض", [
    { color: "بني", size: "56", quantity: 1 },
    { color: "بني", size: "58", quantity: 1 },
    { color: "بني", size: "62", quantity: 0 },
    { color: "أسود", size: "58", quantity: 9 },
  ]);
  // 62 is sold out: marked, but not offered.
  setClearance("طقم تجربة العرض", 300, [
    { color: "بني", size: "56" },
    { color: "بني", size: "58" },
    { color: "بني", size: "62" },
  ]);
  const text = stockForPrompt();
  assert.match(text, /- بني: available in 56, 58 \(sold out: 62\) — CLEARANCE OFFER in size 56, 58: 300 دينار/);
  assert.doesNotMatch(text, /- بني:[^\n]*ONLY A FEW LEFT/); // on offer: not hidden as almost gone
  assert.doesNotMatch(text, /- أسود:[^\n]*CLEARANCE/);
  assert.match(text, /never change their size to fit an offer/i);
  const { offerPriceProblems } = await import("../src/stock.ts");
  const item = (color, size) => ({ product: "طقم تجربة العرض", color, size, quantity: 1 });
  assert.equal(offerPriceProblems([item("بني", "58")], "300 دينار").length, 0);
  assert.equal(offerPriceProblems([item("أسود", "58")], "300 دينار").length, 1);
  assert.equal(offerPriceProblems([item("أسود", "58")], "385 دينار").length, 0);
  assert.equal(offerPriceProblems([item("بني", "62")], "300 دينار").length, 1); // sold out: not on offer
  deleteProductStock("طقم تجربة العرض");
  assert.doesNotMatch(stockForPrompt(), /طقم تجربة العرض/);
});

test("pieces marked with no price are pushed first at their usual price", async () => {
  const { stockForPrompt, offerPriceProblems } = await import("../src/stock.ts");
  const { setProductStock, setClearance, deleteProductStock } = await import("../src/store.ts");
  setProductStock("فروة تجربة التصريف", [
    { color: "عسلي", size: "ستاندرد", quantity: 3 },
    { color: "بني", size: "ستاندرد", quantity: 40 },
  ]);
  setClearance("فروة تجربة التصريف", 0, [{ color: "عسلي", size: "ستاندرد" }]);
  const text = stockForPrompt();
  assert.match(text, /- عسلي: available in ستاندرد — PUSH FIRST\n/);
  assert.doesNotMatch(text, /- عسلي:[^\n]*(ONLY A FEW LEFT|CLEARANCE)/);
  assert.match(text, /"PUSH FIRST" is one our team wants sold first/);
  assert.equal(offerPriceProblems([{ product: "فروة تجربة التصريف", color: "بني", size: "ستاندرد", quantity: 1 }], "0").length, 0);
  deleteProductStock("فروة تجربة التصريف");
});

test("the marked color's photo goes first", async () => {
  const { markedFirst } = await import("../src/stock.ts");
  const { setProductStock, setClearance, deleteProductStock } = await import("../src/store.ts");
  setProductStock("فروة تجربة الصور", [
    { color: "عسلي", size: "ستاندرد", quantity: 4 },
    { color: "بني", size: "ستاندرد", quantity: 49 },
  ]);
  setClearance("فروة تجربة الصور", 0, [{ color: "عسلي", size: "ستاندرد" }]);
  const photos = [
    { id: "a", product: "فروة تجربة الصور", name: "بني" },
    { id: "b", product: "فروة تجربة الصور", name: "عسلي" },
  ];
  assert.deepEqual(markedFirst(photos).map((p) => p.id), ["b", "a"]);
  deleteProductStock("فروة تجربة الصور");
  assert.deepEqual(markedFirst(photos).map((p) => p.id), ["a", "b"]);
});

test("a cash order paid by transfer instead: the order changes and goes back with the bank details (#417)", async () => {
  const { bankDetails } = await import("../src/agent.ts");
  const { orderConfirmation, transferConfirmation } = await import("../src/channels/whatsapp.ts");
  const { db, saveOrder, saveMessage, cashOrderOf, payByTransfer, sentAfterBankDetails } = await import("../src/store.ts");
  const order = { name: "محمود", phone: "0911110813", city: "طرابلس", address: "غوط الشعال", items: [{ product: "طقم عربي رسمي", color: "أسود", size: "60", quantity: 1 }], total: "485 دينار", notes: "", payment: "cash" as const };
  const cash = orderConfirmation(order);
  assert.match(cash, /الدفع: كاش عند الاستلام\nوكان تحب تدفع بتحويل مصرفي، قوللنا استاذ$/);
  assert.doesNotMatch(orderConfirmation({ ...order, payment: "transfer" }), /وكان تحب/);

  const details = bankDetails()!;
  assert.match(details, /^مصرف الصحارى\nرقم الحساب: LY\d{23}\nالاسم: /);
  assert.equal(bankDetails("> بلا رقم\nنص"), undefined);
  const text = transferConfirmation(order, details, "استاذة");
  assert.match(text, /^تم تعديل طلبك استاذة 😊\nالاسم: محمود\n/);
  assert.match(text, /الدفع: تحويل مصرفي\nمصرف الصحارى\n/);
  assert.match(text, /ابعتلنا صورة الإيصال استاذة/);
  assert.doesNotMatch(text, /كاش|وكان تحب/);

  const customer = "218911110813";
  const id = saveOrder({ customer, channel: "whatsapp", ...order, status: "confirmed" });
  assert.equal(cashOrderOf(customer), id);
  // Already at Darb: not changed from here.
  db.prepare("UPDATE orders SET darb_ref = 'SH1' WHERE id = ?").run(id);
  assert.equal(cashOrderOf(customer), undefined);
  assert.equal(payByTransfer(id), false);
  db.prepare("UPDATE orders SET darb_ref = NULL WHERE id = ?").run(id);
  // Two open orders: which one? The team answers.
  const other = saveOrder({ customer, channel: "whatsapp", ...order, status: "confirmed" });
  assert.equal(cashOrderOf(customer), undefined);
  db.prepare("DELETE FROM orders WHERE id = ?").run(other);
  assert.equal(payByTransfer(id), true);
  assert.equal(cashOrderOf(customer), undefined);

  const photo = (wamid: string) => saveMessage({ customer, role: "customer", source: "customer", text: "[sent a photo]", wamid, media: { type: "image", file: "x", mime: "image/jpeg" } });
  photo("t417-1"); // before the details: not a receipt
  saveMessage({ customer, role: "business", source: "ai", text, wamid: "t417-2" });
  assert.equal(sentAfterBankDetails(customer, 0), false);
  photo("t417-3");
  assert.equal(sentAfterBankDetails(customer, 0), true);
});

test("a yes with a word more still books, and two summaries in a row are one (Dec 2026: three orders lost)", async () => {
  const { confirmedSummary, notInSummary, otherTotal, withoutToolJson, repeatedQuestion } = await import("../src/agent.ts");
  const us = (text: string) => ({ role: "business" as const, text });
  const them = (text: string) => ({ role: "customer" as const, text });
  const one = (color: string, end = "") => us(`المنتج: طقم عربي رسمي\nاللون: ${color}\nالمقاس: 58\nالعدد: 1\nالاسم: عبدالعزيز\nالرقم: 0912727111\nالعنوان: مصراتة - جهانات\nالإجمالي: 485 دينار، والتوصيل مجاني\nالدفع: كاش عند الاستلام${end}`);
  const two = [one("كحلي"), one("بني غامق", "\nالإجمالي الكل: 970 دينار، والتوصيل مجاني\nنثبّتلك الطلب استاذة؟")];
  for (const yes of ["[answering our message «المنتج: طقم عربي رسمي اللون: بني غامق المقاس: 58»] تمام تبت الحجز", "تمام بالحوالة المصرفية", "تمام تحويل مصرفي", "نعم", "اوكي ثبت الطلب"])
    assert.ok(confirmedSummary([...two, them(yes)]), yes);
  for (const no of ["كم السعر", "الحجز كيف؟", "تحويل", "تمام بس نبي اللون الأسود", "لا"]) assert.ok(!confirmedSummary([...two, them(no)]), no);
  const items = ["كحلي", "بني غامق"].map((color) => ({ product: "طقم عربي رسمي", color, size: "58", quantity: 1 }));
  assert.deepEqual(notInSummary(items, [...two, them("تمام")]), []);
  assert.deepEqual(otherTotal({ items, total: "970 دينار" }, [...two, them("تمام")]), []);
  assert.equal(otherTotal({ items: [items[0]!], total: "300 دينار" }, [...two, them("تمام")]).length, 1);

  assert.equal(withoutToolJson('{"reason":"الزبون شكر فقط.","silent":false}حاضر استاذ 😊'), "حاضر استاذ 😊");
  // Asking to book again is fine later in the chat, not twice in a row.
  assert.equal(repeatedQuestion("نحجزلك الكحلي؟", [us("نحجزلك الكحلي؟"), them("كم يوم؟"), us("يومين، شن المدينة؟"), them("طرابلس")]), undefined);
  assert.ok(repeatedQuestion("نحجزلك الكحلي؟", [us("نحجزلك الكحلي؟"), them("كم يوم؟")]));
});

test("who is near booking gets a sooner reminder and a second one", async () => {
  const { nearBooking } = await import("../src/followup.ts");
  const us = (text: string) => ({ role: "business", text });
  const them = (text: string) => ({ role: "customer", text });
  assert.equal(nearBooking([them("بكم"), us("485 دينار")]), undefined);
  assert.equal(nearBooking([them("85"), us("على وزنك يجيك مقاس 58 استاذ")]), "size");
  assert.equal(nearBooking([them("محمد ٠٩١٥٠٧١٣٩٦")]), "details");
  assert.equal(nearBooking([us("الاسم: محمد\nالإجمالي: 485 دينار\nنثبّتلك الطلب؟")]), "details");
});

test("the assistant doesn't let go at the first «نفكر», and does after the second or a clear no", async () => {
  const { gaveUp } = await import("../src/agent.ts");
  const us = (text: string) => ({ role: "business" as const, text });
  const them = (text: string) => ({ role: "customer" as const, text });
  const bye = "على راحتك استاذ، وقت ما تجهز ابعتلنا";
  const price = [them("بكم"), us("485 دينار استاذ")];
  assert.ok(gaveUp(bye, [...price, them("نفكر ونرد عليك")]));
  assert.ok(gaveUp(bye, [...price, them("شكرا")]));
  assert.ok(!gaveUp("باهي استاذ، نحجزهولك؟", [...price, them("نفكر")]));
  assert.ok(!gaveUp(bye, [...price, them("نفكر"), us("نحجزلك مقاسك من توا؟"), them("لا بعدين")]));
  assert.ok(!gaveUp(bye, [...price, them("لا شكراً")]));
  assert.ok(!gaveUp(bye, [...price, them("ما نبيش")]));
  assert.ok(!gaveUp(bye, [them("السلام عليكم"), us("وعليكم السلام"), them("شكرا")])); // no sale yet
});

test("a reminder never names a color the chat doesn't have", async () => {
  const { newColor } = await import("../src/agent.ts");
  const chat = [{ role: "business" as const, text: "[sent product photo: بني فاتح]" }, { role: "customer" as const, text: "بيج" }, { role: "business" as const, text: "نحجزهولك البيج 58؟" }];
  assert.ok(newColor("البني 58 موجود استاذ، نحجزهولك؟", chat));
  assert.ok(!newColor("البيج 58 جاهز باسمك استاذ", chat));
  assert.ok(!newColor("مقاسك 58 موجود، نحجزهولك؟", chat));
});

test("paused products: gone from the prompt and refused in an order; the bare set name is the one on sale", async () => {
  const { setProductStock, setPausedProducts, onSaleName, listStock, deleteProductStock } = await import("../src/store.ts");
  const { stockForPrompt, photoStock, missingStock } = await import("../src/stock.ts");
  const { pausedItems, barePrice, priceProblems } = await import("../src/agent.ts");
  const had = [...new Set(listStock().map((r) => r.product))];
  setProductStock("طقم عربي ثلاث قطع", [{ color: "بني", size: "58", quantity: 5 }]);
  setProductStock("طقم عربي رسمي", [{ color: "بيج", size: "58", quantity: 5 }]);
  setProductStock("طقم السفاري", [{ color: "بني", size: "58", quantity: 1 }]);
  assert.equal(onSaleName("طقم عربي"), "طقم عربي"); // nothing paused: as before
  setPausedProducts([...had, "طقم عربي ثلاث قطع", "طقم عربي رسمي"].filter((p) => p !== "طقم السفاري"));
  const text = stockForPrompt();
  assert.match(text, /We sell only: طقم السفاري\./);
  assert.match(text, /طقم السفاري:\n- بني: available in 58/);
  assert.doesNotMatch(text, /طقم عربي رسمي:\n/);
  for (const name of ["", "طقم عربي 3 قطع", "الثوب العربي", "السفاري", "طقم سفاري"]) assert.match(onSaleName(name) || "x", name.includes("سفاري") ? /سفاري/ : /^طقم السفاري$/, name);
  assert.equal(onSaleName("طقم عربي رسمي"), "طقم عربي رسمي");
  assert.equal(pausedItems([{ product: "طقم عربي رسمي", color: "بيج", size: "58", quantity: 1 }]).length, 1);
  assert.equal(pausedItems([{ product: "طقم السفاري", color: "بني", size: "58", quantity: 1 }]).length, 0);
  // Its own stock is checked, not the paused set's 5.
  assert.equal(missingStock([{ product: onSaleName("طقم عربي"), color: "بني", size: "58", quantity: 2 }]).length, 1);
  assert.equal(photoStock({ product: "طقم عربي رسمي", name: "بيج" }), "absent");
  assert.equal(photoStock({ product: "طقم السفاري", name: "بني" }), "shown");
  assert.ok(barePrice("400 دينار استاذ، والتوصيل مجاني", []));
  assert.equal(barePrice("400 دينار استاذ، قماش ياباني", []), undefined);
  assert.ok(priceProblems("400 دينار استاذ", [{ role: "customer", text: "بكم" }]).length > 0);
  setPausedProducts([]);
  for (const p of ["طقم عربي ثلاث قطع", "طقم عربي رسمي", "طقم السفاري"]) if (!had.includes(p)) deleteProductStock(p);
});

test("one product is pushed, the others are sold to who asks; sets that share colors aren't mixed up", async () => {
  const { setProductStock, setFocusProduct, onSaleName, deleteProductStock, listStock } = await import("../src/store.ts");
  const { stockForPrompt } = await import("../src/stock.ts");
  const { otherProduct, orderSummary, repeatedFabric } = await import("../src/agent.ts");
  const us = (text: string) => ({ role: "business" as const, text });
  const them = (text: string) => ({ role: "customer" as const, text });
  const had = [...new Set(listStock().map((r) => r.product))];
  const names = ["طقم عربي ثلاث قطع", "طقم عربي رسمي", "طقم السفاري"];
  for (const p of names) setProductStock(p, [{ color: "بني", size: "58", quantity: 5 }]);
  setFocusProduct("طقم السفاري");
  const text = stockForPrompt();
  assert.match(text, /# The product we push now: طقم السفاري/);
  assert.match(text, /طقم عربي رسمي:\n- بني: available in 58/); // still for sale
  assert.doesNotMatch(text, /Colors in more than one product \(where/);
  assert.equal(onSaleName(""), "طقم السفاري");
  assert.equal(onSaleName("طقم عربي رسمي"), "طقم عربي رسمي");
  const item = (product: string) => [{ product, color: "بني", size: "58", quantity: 1 }];
  const said = (product: string) => [us(`المنتج: ${product}\nاللون: بني\nالمقاس: 58\nالعدد: 1\nالاسم: سالم\nالرقم: 0912345678\nالعنوان: طرابلس\nالإجمالي: 400 دينار\nنثبّتلك الطلب استاذ؟`), them("نعم")];
  assert.equal(otherProduct(item("طقم السفاري"), said("طقم السفاري")).length, 0);
  assert.equal(otherProduct(item("طقم عربي رسمي"), said("طقم السفاري")).length, 1);
  assert.equal(otherProduct(item("طقم عربي"), said("طقم السفاري")).length, 1);
  assert.equal(otherProduct(item("طقم عربي رسمي"), said("طقم عربي رسمي")).length, 0);
  const order = { name: "سالم", phone: "0912345678", city: "طرابلس", address: "تاجوراء", total: "400 دينار", notes: "" };
  assert.match(orderSummary({ ...order, items: item("") }), /المنتج: طقم السفاري/);
  assert.match(orderSummary({ ...order, items: item("طقم عربي ثلاث قطع") }), /المنتج: طقم عربي ثلاث قطع/);

  const chat = [them("بكم"), us("400 دينار، قماش ياباني"), them("كم يوم توصل؟")];
  assert.ok(repeatedFabric("يومين استاذ، وقماشه ياباني، نحجزلك؟", chat));
  assert.equal(repeatedFabric("يومين استاذ، نحجزلك؟", chat), undefined);
  assert.equal(repeatedFabric("قماشه ياباني استاذ", [...chat.slice(0, 2), them("شن القماش؟")]), undefined);
  assert.equal(repeatedFabric("400 دينار، قماش ياباني", [them("بكم")]), undefined);
  setFocusProduct("");
  for (const p of names) if (!had.includes(p)) deleteProductStock(p);
});

test("an answer to a question goes on with the sale", async () => {
  const { deadEnd } = await import("../src/agent.ts");
  const them = (text: string) => ({ role: "customer" as const, text });
  const us = (text: string) => ({ role: "business" as const, text });
  assert.ok(deadEnd("اي نعم، التوصيل مجاني لباب البيت 😊", [them("فيه توصل؟")]));
  assert.ok(deadEnd("طرابلس يوم إلى يومين", [us("شن اللون؟"), them("كم يوم توصل")]));
  assert.equal(deadEnd("اي نعم، التوصيل مجاني. شن اللون اللي عجبك؟", [them("فيه توصل؟")]), undefined);
  assert.equal(deadEnd("الله يبارك فيك استاذ", [them("بارك الله فيك")]), undefined);
  assert.equal(deadEnd("تمام استاذ، على راحتك", [them("لا شكرا، ما نبيش")]), undefined);
});
