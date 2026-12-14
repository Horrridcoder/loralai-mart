/* Loralai Mart: rendering shared by the server (first paint, SEO) and the browser (updates).
   Works as a CommonJS module in Node and as window.LM in the browser. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.LM = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ESC[c]);
  const rs = (n) => Number(n).toLocaleString('en-PK');
  const off = (p) => (p.price != null && p.mrp && p.mrp > p.price ? Math.round((1 - p.price / p.mrp) * 100) : 0);
  const variant = (src, suffix) => String(src).replace(/(\.[a-z0-9]+)$/i, suffix + '$1');
  const small = (src) => variant(src, '-sm');
  const waLink = (store, text) => 'https://wa.me/' + store.whatsapp + '?text=' + encodeURIComponent(text);
  const productUrl = (p) => '/p/' + p.id;
  // Urdu (۰-۹) and Arabic (٠-٩) digits typed on a phone keyboard become 0-9.
  const asciiDigits = (s) => String(s == null ? '' : s).replace(/[\u06F0-\u06F9\u0660-\u0669]/g, (d) => String((d.charCodeAt(0) & 0xF)));

  // One icon family: 24px grid, 1.8 stroke, round joins. aria-hidden; the control carries the name.
  const ICON = {
    plus: '<path d="M12 5v14M5 12h14"/>',
    minus: '<path d="M5 12h14"/>',
    close: '<path d="M6 6l12 12M18 6 6 18"/>',
    search: '<circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.2-4.2"/>',
    cart: '<path d="M3 4h2.2l2.3 11.2a1.5 1.5 0 0 0 1.5 1.2h8.6a1.5 1.5 0 0 0 1.5-1.1L21 8H6.1"/><circle cx="9.5" cy="20" r="1.2"/><circle cx="17.5" cy="20" r="1.2"/>',
    whatsapp: '<path d="M12 3a9 9 0 0 0-7.8 13.5L3 21l4.6-1.2A9 9 0 1 0 12 3Z"/><path d="M9 8.4c.2-.4.4-.4.7-.4h.5c.2 0 .4 0 .5.4l.7 1.7c.1.2 0 .4-.1.6l-.5.6c-.1.1-.2.3 0 .5.4.8 1.5 2 2.8 2.5.2.1.4.1.5-.1l.7-.8c.2-.2.3-.2.6-.1l1.6.8c.2.1.4.2.4.4 0 .3 0 1.2-.6 1.6-.5.4-1.5.7-2.9.1-1.8-.7-3.6-2.4-4.4-4-.7-1.4-.2-2.5.4-3.2Z"/>',
    link: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>',
    up: '<path d="m6 15 6-6 6 6"/>',
    down: '<path d="m6 9 6 6 6-6"/>',
    copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h8"/>',
    trash: '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3"/>',
    download: '<path d="M12 4v11M7 10l5 5 5-5M5 20h14"/>',
    arrowLeft: '<path d="M19 12H5M11 6l-6 6 6 6"/>',
    check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
    camera: '<path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/>',
  };
  const icon = (name, cls) => '<svg class="ic' + (cls ? ' ' + cls : '') + '" viewBox="0 0 24 24" aria-hidden="true" focusable="false">' + ICON[name] + '</svg>';

  function imgHTML(p, opts) {
    opts = opts || {};
    if (!p.images || !p.images[0]) return '<div class="noimg"><span>' + esc(p.name) + '</span></div>';
    const full = '/' + p.images[0];
    const sm = small(full);
    return '<img src="' + esc(sm) + '" srcset="' + esc(sm) + ' 600w, ' + esc(full) + ' 1100w" sizes="' + (opts.sizes || '(max-width: 640px) 46vw, 270px') +
      '" alt="' + esc(opts.alt == null ? p.name : opts.alt) + '" width="600" height="600"' + (opts.eager ? '' : ' loading="lazy"') + ' decoding="async">';
  }

  function tagHTML(p) {
    if (p.price == null) return '<p class="tag tag-ask"><span>Price on WhatsApp</span></p>';
    const pct = off(p);
    return '<p class="tag">' +
      (pct ? '<span class="tag-mrp">MRP <s>Rs ' + rs(p.mrp) + '</s></span>' : '<span class="tag-mrp">Price</span>') +
      '<span class="tag-price">' + (pct ? '<span class="sr">, our price </span>' : '') + '<small>Rs</small>' + rs(p.price) + '</span>' +
      (pct ? '<span class="tag-off">' + pct + '% off</span>' : '') +
      '</p>';
  }

  function actHTML(p, qty, store) {
    if (!p.inStock) {
      const text = 'Assalam o Alaikum, please tell me when ' + p.name + (p.size ? ' (' + p.size + ')' : '') + ' is back in stock.';
      return '<a class="btn btn-line" href="' + esc(waLink(store, text)) + '" target="_blank" rel="noopener">' + icon('whatsapp') + 'Ask when it is back</a>';
    }
    if (p.price == null) {
      const text = 'Assalam o Alaikum, what is the price of ' + p.name + (p.size ? ' (' + p.size + ')' : '') + '?';
      return '<a class="btn btn-line" href="' + esc(waLink(store, text)) + '" target="_blank" rel="noopener">' + icon('whatsapp') + 'Ask price</a>';
    }
    if (!qty) return '<button class="btn btn-green" type="button" data-add="' + esc(p.id) + '">' + icon('plus') + 'Add to cart</button>';
    return '<div class="qty" role="group" aria-label="Quantity of ' + esc(p.name) + '">' +
      '<button type="button" data-dec="' + esc(p.id) + '" aria-label="Remove one ' + esc(p.name) + '">' + icon('minus') + '</button>' +
      '<output aria-live="polite">' + qty + '<span class="qty-label"> in cart</span></output>' +
      '<button type="button" data-inc="' + esc(p.id) + '" aria-label="Add one more ' + esc(p.name) + '">' + icon('plus') + '</button></div>';
  }

  // "ReSilk / ReSilk Anti-Acne Soap" reads twice: skip the brand line when the name starts with it.
  const showBrand = (p) => p.brand && !String(p.name).toLowerCase().startsWith(String(p.brand).split(/\s+/)[0].toLowerCase());

  function itemHTML(p, qty, store, i) {
    return '<li class="item' + (p.inStock ? '' : ' is-oos') + '" data-id="' + esc(p.id) + '">' +
      '<a class="item-media" href="' + productUrl(p) + '" data-open="' + esc(p.id) + '" tabindex="-1" aria-hidden="true">' +
      imgHTML(p, { alt: '', eager: i < 2 }) + (p.inStock ? '' : '<span class="oos">Out of stock</span>') + '</a>' +
      tagHTML(p) +
      '<div class="item-body">' +
      (showBrand(p) ? '<p class="item-brand">' + esc(p.brand) + '</p>' : '') +
      '<h3 class="item-name"><a href="' + productUrl(p) + '" data-open="' + esc(p.id) + '">' + esc(p.name) + '</a></h3>' +
      '<p class="item-size">' + esc(p.size) + '</p>' +
      '<div class="item-act">' + actHTML(p, qty, store) + '</div>' +
      '</div></li>';
  }

  // Roman Urdu and common spellings customers type, mapped to words used in product names.
  const SYNONYMS = {
    sabun: 'soap', saban: 'soap', shampu: 'shampoo', shampo: 'shampoo', baal: 'hair', bal: 'hair', balon: 'hair',
    jild: 'skin', chehra: 'skin', face: 'skin', bacha: 'baby', bachay: 'baby', bachon: 'baby', bachy: 'baby', kids: 'baby',
    dard: 'pain', joron: 'pain', calcium: 'calcium', vitamins: 'vitamin', serums: 'serum', goli: 'tablets', golian: 'tablets',
    pyaz: 'onion', piyaz: 'onion', khushki: 'dandruff', gora: 'whitening', gorapan: 'whitening', keel: 'acne', danay: 'acne', dane: 'acne',
  };
  function filterProducts(list, cat, q, store) {
    q = String(q || '').trim().toLowerCase();
    const words = q.split(/\s+/).filter(Boolean).map((w) => SYNONYMS[w] || w.replace(/s$/, ''));
    const catName = {};
    ((store && store.categories) || []).forEach((c) => { catName[c.id] = c.name; });
    return list.filter((p) => (!cat || cat === 'all' || p.category === cat) &&
      words.every((w) => [p.name, p.brand, p.description, p.size, catName[p.category]].join(' ').toLowerCase().includes(w)));
  }

  // With a search, products whose name holds the words come before ones matched by description.
  function nameScore(p, q) {
    const name = (p.name + ' ' + p.brand).toLowerCase();
    return String(q || '').toLowerCase().split(/\s+/).filter(Boolean)
      .reduce((n, w) => n + (name.includes(SYNONYMS[w] || w) ? (w.length > 2 ? 2 : 1) : 0), 0);
  }

  function sortProducts(list, sort, q) {
    const price = (p) => (p.price == null ? Infinity : p.price);
    if (q && (!sort || sort === 'featured')) {
      return list.slice().sort((a, b) => (b.inStock - a.inStock) || (nameScore(b, q) - nameScore(a, q)) || (b.featured - a.featured) || ((a.order || 0) - (b.order || 0)));
    }
    const by = {
      featured: (a, b) => (b.featured - a.featured) || ((a.order || 0) - (b.order || 0)),
      discount: (a, b) => off(b) - off(a) || price(a) - price(b),
      low: (a, b) => price(a) - price(b),
      high: (a, b) => (b.price == null ? -1 : b.price) - (a.price == null ? -1 : a.price),
    }[sort] || ((a, b) => (b.featured - a.featured) || ((a.order || 0) - (b.order || 0)));
    return list.slice().sort((a, b) => (b.inStock - a.inStock) || by(a, b));
  }

  function catsHTML(store, products, active) {
    const counts = {};
    products.forEach((p) => { counts[p.category] = (counts[p.category] || 0) + 1; });
    const cats = [{ id: 'all', name: 'All' }].concat((store.categories || []).filter((c) => counts[c.id]));
    return cats.map((c) => '<a class="chip" href="' + (c.id === 'all' ? '/' : '/?c=' + encodeURIComponent(c.id)) + '" data-cat="' + esc(c.id) + '"' +
      (active === c.id ? ' aria-current="page"' : '') + '>' + esc(c.name) + '<small>' + (c.id === 'all' ? products.length : counts[c.id]) + '</small></a>').join('');
  }

  return { esc, rs, off, small, waLink, productUrl, asciiDigits, showBrand, icon, imgHTML, tagHTML, actHTML, itemHTML, filterProducts, sortProducts, catsHTML };
});
