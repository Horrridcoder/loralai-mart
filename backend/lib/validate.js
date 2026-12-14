'use strict';
// Input cleaning for everything the server saves. Anything not listed here is dropped.

const badRequest = (message) => Object.assign(new Error(message), { status: 400 });

const str = (v, max = 300) => (typeof v === 'string' ? v.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim().slice(0, max) : '');
const money = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Math.round(Number(String(v).replace(/[^\d.]/g, '')));
  return Number.isFinite(n) && n >= 0 && n <= 10_000_000 ? n : null;
};
const slugify = (s) => String(s).toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'item';
const IMAGE_PATH = /^uploads\/[a-z0-9-]+\.(webp|jpg|jpeg|png)$/;
// Urdu (۰-۹) and Arabic (٠-٩) digits from phone keyboards count as 0-9.
const asciiDigits = (s) => String(s || '').replace(/[\u06F0-\u06F9\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) & 0xF));
const digits = (s) => asciiDigits(s).replace(/\D/g, '');

// Pakistani numbers: 03xx xxxxxxx, +92 3xx xxxxxxx or 92 3xx...
function normalizePkPhone(s) {
  let d = digits(s);
  if (d.startsWith('0092')) d = d.slice(2);
  if (d.startsWith('0')) d = '92' + d.slice(1);
  if (d.startsWith('3') && d.length === 10) d = '92' + d;
  return d;
}

function cleanProduct(input, existing, categories) {
  const p = existing ? { ...existing } : {};
  p.name = str(input.name, 120);
  if (!p.name) throw badRequest('Enter the product name.');
  p.brand = str(input.brand, 80);
  p.size = str(input.size, 40);
  p.description = str(input.description, 2000);
  const catIds = new Set((categories || []).map((c) => c.id));
  p.category = catIds.has(input.category) ? input.category : ((categories && categories[0] && categories[0].id) || '');
  p.mrp = money(input.mrp);
  p.price = money(input.price);
  if (p.price !== null && p.mrp !== null && p.price > p.mrp) throw badRequest('Your price is higher than the MRP. Check both numbers.');
  p.images = Array.isArray(input.images) ? [...new Set(input.images.filter((x) => typeof x === 'string' && IMAGE_PATH.test(x)))].slice(0, 12) : (p.images || []);
  p.inStock = input.inStock !== false;
  p.featured = input.featured === true;
  return p;
}

function cleanStore(input, current) {
  const s = { ...current };
  s.name = str(input.name, 60) || current.name;
  s.nameUrdu = str(input.nameUrdu, 60);
  const wa = normalizePkPhone(input.whatsapp);
  if (!/^92\d{10}$/.test(wa)) throw badRequest('Enter the WhatsApp number like 03355595811.');
  s.whatsapp = wa;
  s.whatsappDisplay = '0' + wa.slice(2, 5) + ' ' + wa.slice(5); // always matches the number orders go to
  s.email = str(input.email, 100);
  if (s.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s.email)) throw badRequest('That email address does not look right.');
  s.city = str(input.city, 100);
  s.address = str(input.address, 200);
  s.hours = str(input.hours, 100);
  s.payment = str(input.payment, 200);
  s.deliveryNote = str(input.deliveryNote, 400);
  if (Array.isArray(input.categories)) {
    const seen = new Set();
    const cats = [];
    for (const c of input.categories.slice(0, 40)) {
      const name = str(c && c.name, 40);
      if (!name) continue;
      let id = str(c.id, 40) || slugify(name);
      id = slugify(id);
      while (seen.has(id)) id += '-2';
      seen.add(id);
      cats.push({ id, name });
    }
    if (!cats.length) throw badRequest('Keep at least one category.');
    s.categories = cats;
  }
  return s;
}

function cleanOrder(input, products) {
  const byId = new Map(products.map((p) => [p.id, p]));
  const raw = Array.isArray(input.items) ? input.items.slice(0, 60) : [];
  const merged = new Map();
  for (const it of raw) {
    const p = it && byId.get(it.id);
    if (!p || p.price == null || !p.inStock) continue;
    const qty = Math.min(99, Math.max(1, Math.floor(Number(it.qty)) || 1));
    merged.set(p.id, Math.min(99, (merged.get(p.id) || 0) + qty));
  }
  const items = [...merged].map(([id, qty]) => {
    const p = byId.get(id);
    return { id, name: p.name, size: p.size, price: p.price, mrp: p.mrp, qty };
  });
  if (!items.length) throw badRequest('Your cart is empty, or its products are no longer available.');
  const c = input.customer || {};
  const customer = {
    name: str(c.name, 80), phone: str(asciiDigits(c.phone), 30), address: str(c.address, 400), note: str(c.note, 500),
  };
  if (!customer.name) throw badRequest('Enter your name.');
  const d = digits(customer.phone);
  if (d.length < 10 || d.length > 13) throw badRequest('Enter a phone number with 10 to 13 digits.');
  if (customer.address.length < 6) throw badRequest('Enter your full address.');
  const total = items.reduce((s, it) => s + it.price * it.qty, 0);
  return { items, customer, total };
}

module.exports = { str, money, slugify, digits, asciiDigits, normalizePkPhone, cleanProduct, cleanStore, cleanOrder, IMAGE_PATH, badRequest };
