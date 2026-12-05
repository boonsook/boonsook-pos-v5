// Phase 649 — POS: เพดานจำนวนตามสต็อกตั้งแต่ตอนกดเพิ่ม + หน้าตรวจรายการก่อนเก็บเงิน
//
// Why: owner เจอหน้างาน (build 645) — สินค้าคงเหลือ 2 ชิ้น แต่กด "+" ได้ไม่จำกัด และปุ่มยอดรวมพาไปจอ
// "เก็บเงินด้วย" ทันทีโดยไม่มีหน้าให้ดู/แก้รายการ. ด่านกันขายเกิน (precheck Phase 473/480) มีอยู่แล้ว
// แต่ทำงานตอน checkout เท่านั้น → แคชเชียร์รู้ช้า และลดจำนวนไม่ได้นอกจากล้างทั้งบิล.
// Invariant ที่ล็อก:
//   (A) helper เพดาน = สต็อก "คลังเดียวที่ deduct จะตัดจริง" — เงื่อนไขเดียวกับ precheck ใน doCheckout
//   (B) ทุกทางเพิ่มสินค้าใน POS (การ์ด "+", สแกน, ปุ่ม + ในตะกร้า) เช็คเพดานก่อนเพิ่ม
//   (C) หน้าเลือกสินค้า → cart (ตรวจรายการ) → payment-select — ไม่ข้ามไปจ่ายเงินตรง ๆ
//       (ปุ่ม "เก็บเงิน" บนหน้า home ยังไป payment-select ตรง ๆ ตามเดิม เพราะ home แสดงรายการอยู่แล้ว — precheck คุม)
//   (D) precheck ใน doCheckout ยังอยู่ครบ (หน้าใหม่เป็น UX gate ไม่ใช่ตัวแทนด่านจริง)
// Run: node --test tests/pos_cart_stock_cap_guard.test.js
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { posCartAvail, posCanAddToCart, posCartShortages } from "../modules/pos.js";

const pos = fs.readFileSync(path.resolve("modules/pos.js"), "utf8");
function fnBody(src, decl) {
  const start = src.indexOf(decl);
  assert.notEqual(start, -1, `ไม่พบ ${decl}`);
  const ends = ["\nexport function ", "\nfunction ", "\nasync function "].map(s => src.indexOf(s, start + decl.length)).filter(i => i !== -1);
  return src.slice(start, ends.length ? Math.min(...ends) : undefined);
}
function viewBranch(name) {
  const start = pos.indexOf(`posView === "${name}") {`);
  assert.notEqual(start, -1, `ไม่พบ branch ${name}`);
  const next = pos.indexOf("} else if (posView === ", start + 10);
  return pos.slice(start, next === -1 ? undefined : next);
}

const HOME = 1, SIKHON = 2;
function mkState(cart = []) {
  return {
    products: [
      { id: 10, name: "กล่องรับสัญญาณ", stock: 7, product_type: "stock" },
      { id: 11, name: "ค่าบริการ", stock: 0, product_type: "service" },
      { id: 12, name: "ของไม่นับสต็อก", stock: 0, product_type: "non_stock" },
      { id: 13, name: "legacy ไม่มีแถวคลัง", stock: 4 },
      { id: 14, name: "หมดทุกคลัง", stock: 0 },
    ],
    warehouses: [{ id: HOME, name: "คลังในร้านบุญสุข (บ้าน)" }, { id: SIKHON, name: "คลังสินค้า (ศีขร)" }],
    warehouseStock: [
      { product_id: 10, warehouse_id: HOME, stock: 2 },
      { product_id: 10, warehouse_id: SIKHON, stock: 5 },
      { product_id: 14, warehouse_id: HOME, stock: 0 },
    ],
    cart,
  };
}

test("(A1) เลือกคลัง → เพดาน = สต็อกคลังนั้น ไม่ใช่ผลรวมทุกคลัง / products.stock", () => {
  const s = mkState();
  assert.equal(posCartAvail(s, 10, HOME), 2);
  assert.equal(posCartAvail(s, 10, String(SIKHON)), 5, "id เป็น string (จาก localStorage) ต้องเทียบได้");
  assert.equal(posCartAvail(s, 13, HOME), 0, "เลือกคลังแต่ไม่มีแถวในคลังนั้น = 0 (ตรง precheck)");
});

test("(A2) อัตโนมัติ → คลังเดียวที่ pickAutoWarehouseStock เลือก (บ้านก่อน); ไม่มีแถวคลัง → products.stock", () => {
  const s = mkState();
  for (const auto of ["", "auto", null, undefined]) {
    assert.equal(posCartAvail(s, 10, auto), 2, `auto=${JSON.stringify(auto)} → บ้าน (2) ไม่ใช่ 7`);
  }
  assert.equal(posCartAvail(s, 13, ""), 4, "legacy fallback products.stock");
  assert.equal(posCartAvail(s, 14, ""), 0, "ไม่มีคลังไหนมีของ → 0");
});

test("(A3) service / non_stock / ไม่พบสินค้า → null (ไม่จำกัด — precheck ก็ข้าม)", () => {
  const s = mkState();
  assert.equal(posCartAvail(s, 11, HOME), null);
  assert.equal(posCartAvail(s, 12, ""), null);
  assert.equal(posCartAvail(s, 999, HOME), null);
});

test("(A4) posCanAddToCart: คงเหลือ 2 → เพิ่มได้ 2 ชิ้น ชิ้นที่ 3 ไม่ได้ (เคสที่ owner เจอ)", () => {
  assert.deepEqual(posCanAddToCart(mkState([]), 10, HOME), { ok: true, avail: 2, inCart: 0 });
  assert.deepEqual(posCanAddToCart(mkState([{ id: 10, qty: 1 }]), 10, HOME), { ok: true, avail: 2, inCart: 1 });
  assert.deepEqual(posCanAddToCart(mkState([{ id: 10, qty: 2 }]), 10, HOME), { ok: false, avail: 2, inCart: 2 });
  assert.equal(posCanAddToCart(mkState([{ id: 10, qty: 9 }]), 10, HOME).ok, false, "ตะกร้าเกินอยู่แล้วก็ต้องไม่ให้เพิ่ม");
  assert.equal(posCanAddToCart(mkState([]), 14, "").ok, false, "ของหมด → เพิ่มไม่ได้");
  assert.equal(posCanAddToCart(mkState([{ id: 11, qty: 50 }]), 11, HOME).ok, true, "service ไม่จำกัด");
  assert.equal(posCanAddToCart(mkState([{ id: "10", qty: 2 }]), 10, HOME).ok, false, "id ใน cart เป็น string ก็ต้องนับ");
});

test("(A5) posCartShortages: คืนเฉพาะรายการที่เกิน + ไม่ mutate state", () => {
  const s = mkState([{ id: 10, name: "กล่องรับสัญญาณ", qty: 9 }, { id: 13, name: "legacy", qty: 1 }, { id: 11, name: "ค่าบริการ", qty: 99 }]);
  const before = JSON.stringify(s);
  assert.deepEqual(posCartShortages(s, HOME), [
    { id: 10, name: "กล่องรับสัญญาณ", qty: 9, avail: 2 },
    { id: 13, name: "legacy", qty: 1, avail: 0 },
  ]);
  assert.deepEqual(posCartShortages(s, ""), [{ id: 10, name: "กล่องรับสัญญาณ", qty: 9, avail: 2 }]);
  assert.equal(JSON.stringify(s), before, "helper ต้อง pure");
  assert.deepEqual(posCartShortages(mkState([{ id: 10, qty: 2 }]), HOME), [], "เท่าสต็อกพอดี = ไม่เกิน");
});

test("(A6) helper ใช้เงื่อนไขชุดเดียวกับ precheck ใน doCheckout (กัน drift)", () => {
  const helper = fnBody(pos, "export function posCartAvail");
  const checkout = fnBody(pos, "async function doCheckout");
  for (const frag of [
    'product_type === "service"',
    'product_type === "non_stock"',
    'String(_posWarehouseId) !== "auto"',
    "pickAutoWarehouseStock(state,",
  ]) {
    assert.ok(checkout.includes(frag), `precheck ต้องยังมี ${frag}`);
  }
  assert.match(helper, /product_type === "service" \|\| p\.product_type === "non_stock"\) return null/);
  assert.match(helper, /String\(whId\) !== "auto"/);
  assert.match(helper, /if \(picked\) return _posWhStock\(state, productId, whId\)/);
  assert.match(helper, /pickAutoWarehouseStock\(state, productId\)/);
  assert.match(helper, /Number\(p\.stock \|\| 0\)/, "fallback products.stock เหมือน precheck");
  assert.ok(!/fetch\(|localStorage|state\.[a-zA-Z]+\s*=[^=]/.test(helper), "helper ต้องไม่ fetch / เขียน state");
});

test("(B1) การ์ด '+' เช็คเพดานก่อน ctx.addToCart", () => {
  const body = fnBody(pos, "function bindProductList");
  const iChk = body.indexOf("posCanAddToCart(state, id, _posWarehouseId, 1)");
  const iAdd = body.indexOf("ctx.addToCart(");
  assert.ok(iChk !== -1 && iAdd !== -1 && iChk < iAdd, "ต้องเช็คก่อนเพิ่ม");
  assert.match(body.slice(iChk, iAdd), /if \(!chk\.ok\) \{[\s\S]*?return;\s*\}/, "ไม่ผ่าน → return ไม่เพิ่ม");
  assert.match(body, /_posLastAdd\.id && \(now - _posLastAdd\.t\) < 350/, "guard double-add (Phase 464) ยังอยู่");
});

test("(B2) สแกนบาร์โค้ดเช็คเพดานก่อน ctx.addToCart", () => {
  const body = fnBody(pos, "function handleScanResult");
  const iChk = body.indexOf("posCanAddToCart(ctx.state, product.id, _posWarehouseId, 1)");
  const iAdd = body.indexOf("ctx.addToCart(");
  assert.ok(iChk !== -1 && iAdd !== -1 && iChk < iAdd);
  assert.match(body.slice(iChk, iAdd), /if \(!chk\.ok\) \{[\s\S]*?return;\s*\}/);
});

test("(B3) ปุ่ม + ในหน้าตรวจรายการเช็คเพดาน + กัน double-fire จอสัมผัส", () => {
  const cart = viewBranch("cart");
  assert.match(cart, /_posCartTouchGuard\.shouldSkip\(act \+ ":" \+ id\)/);
  const iInc = cart.indexOf('act === "inc"');
  const iQty = cart.indexOf("item.qty = Number(item.qty || 0) + 1");
  assert.ok(iInc !== -1 && iQty !== -1 && iInc < iQty);
  assert.match(cart.slice(iInc, iQty), /posCanAddToCart\(state, id, _posWarehouseId, 1\)[\s\S]*?if \(!chk\.ok\) \{[\s\S]*?return;\s*\}/);
});

test("(B4) หลังแถวหาย (ลบ / ลดจนเหลือ 0) พักทุก action 350ms — กัน click ซ้อนไปโดนแถวถัดไป", () => {
  const cart = viewBranch("cart");
  const iWin = cart.indexOf("if (Date.now() - _posCartRowRemovedAt < 350) return;");
  const iGuard = cart.indexOf("_posCartTouchGuard.shouldSkip(");
  const iMut = cart.indexOf('act === "inc"');
  assert.ok(iWin !== -1 && iWin < iGuard && iGuard < iMut, "เช็คหน้าต่างเวลา ก่อน guard ราย id ก่อนแก้ตะกร้า");
  assert.match(cart, /const _rowsBefore = state\.cart\.length;/);
  assert.match(cart, /if \(state\.cart\.length < _rowsBefore\) _posCartRowRemovedAt = Date\.now\(\);/);
});

test("(C1) หน้าเลือกสินค้า: ปุ่มยอดรวมไปหน้า cart ไม่ข้ามไป payment-select", () => {
  const products = viewBranch("products");
  const i = products.indexOf('getElementById("posStickyPayBtn")');
  assert.notEqual(i, -1);
  const handler = products.slice(i, products.indexOf("}, { signal });", i));
  assert.match(handler, /posView = "cart"; renderPosView\(ctx\);/);
  assert.ok(!handler.includes('"payment-select"'), "ห้ามข้ามไปจอจ่ายเงินจากหน้าเลือกสินค้า");
});

test("(C2) หน้า cart: ตะกร้าว่างเด้งกลับ, เช็คของเกินก่อนไปจ่ายเงิน, ตั้ง quickPayAmount จาก cartSum", () => {
  const cart = viewBranch("cart");
  assert.match(cart, /if \(state\.cart\.length === 0\) \{ posView = "products"; renderPosView\(ctx\); return; \}/);
  const i = cart.indexOf('getElementById("posCartPayBtn")');
  assert.notEqual(i, -1);
  const handler = cart.slice(i);
  const iShort = handler.indexOf("posCartShortages(state, _posWarehouseId)");
  const iPay = handler.indexOf('posView = "payment-select"');
  assert.ok(iShort !== -1 && iPay !== -1 && iShort < iPay, "เช็ค shortage ก่อนไป payment-select");
  assert.match(handler.slice(iShort, iPay), /if \(short\.length > 0\) \{[\s\S]*?return;\s*\}/);
  assert.match(handler.slice(iShort, iPay), /quickPayAmount = cartSum\(state\.cart\);/);
});

test("(C3) หน้า cart เป็น UI/local-state ล้วน: ไม่ fetch / ไม่เรียก checkout / deduct / supabase", () => {
  const cart = viewBranch("cart");
  for (const bad of ["fetch(", "xhrPostPOS(", "doCheckout(", "ctx.checkout(", "_deductStock", "supabase", "_checkoutKey = "]) {
    assert.ok(!cart.includes(bad), `หน้า cart ต้องไม่มี ${bad}`);
  }
  assert.match(cart, /localStorage\.setItem\("bsk_cart_v2", JSON\.stringify\(state\.cart\)\)/, "persist ตะกร้า key เดิม");
});

test("(C4) กด back จากจอจ่ายเงิน (มาจากตะกร้า) กลับหน้า cart", () => {
  const pay = viewBranch("payment-select");
  assert.match(pay, /if \(state\.cart\.length > 0 && quickPayAmount === cartTotal\) \{\s*posView = "cart";/);
});

test("(D1) precheck ใน doCheckout ยังบล็อกก่อนสร้างบิล (ด่านจริงไม่ถูกแตะ)", () => {
  const checkout = fnBody(pos, "async function doCheckout");
  const iPre = checkout.indexOf("if (Number(_it.qty || 0) > _avail)");
  const iBlock = checkout.indexOf("if (_short.length > 0)");
  const iOrder = checkout.indexOf('const orderNo = "BSK-"');
  assert.ok(iPre !== -1 && iBlock !== -1 && iOrder !== -1 && iPre < iBlock && iBlock < iOrder);
  assert.match(checkout.slice(iBlock, iOrder), /return;/);
});

test("(E1) XSS: renderCartReview escape ชื่อสินค้า + id ก่อนลง innerHTML", () => {
  const body = fnBody(pos, "function renderCartReview");
  assert.match(body, /escHtml\(item\.name\)/);
  assert.match(body, /const id = escHtml\(String\(item\.id\)\)/);
  assert.ok(!/\$\{item\.(name|sku|id)\}/.test(body), "ห้ามใส่ค่าดิบจาก cart ลง template");
  const cart = viewBranch("cart");
  assert.match(cart, /escHtml\(_whLabel\)/);
});
