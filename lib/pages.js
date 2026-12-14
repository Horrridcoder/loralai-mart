'use strict';
// Server-rendered pages: the shop opens with products already on the page (fast on slow
// connections, readable by Google), and product links carry their own title and photo
// so WhatsApp and Facebook show a preview card when a link is shared.
const fs = require('node:fs');
const path = require('node:path');
const LM = require('../../frontend/public/assets/render.js');

const { esc, rs, off } = LM;
let tpl = { mtimeMs: 0, html: '' };

function template(viewsDir) {
  const file = path.join(viewsDir, 'index.html');
  const st = fs.statSync(file);
  if (st.mtimeMs !== tpl.mtimeMs) tpl = { mtimeMs: st.mtimeMs, html: fs.readFileSync(file, 'utf8') };
  return tpl.html;
}

const fill = (html, values) => html
  .replace(/\{\{icon:(\w+)\}\}/g, (m, k) => LM.icon(k))
  .replace(/\{\{(\w+)\}\}/g, (m, k) => (k in values ? values[k] : ''));
const scriptJSON = (v) => JSON.stringify(v).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
const imageUrl = (base, src, kind) => base + '/' + String(src).replace(/(\.[a-z0-9]+)$/i, kind === 'og' ? '-og.jpg' : '$1');

function storeLd(store, base) {
  return {
    '@context': 'https://schema.org', '@type': 'Store', name: store.name, url: base + '/',
    telephone: '+' + store.whatsapp, email: store.email || undefined,
    address: store.city ? { '@type': 'PostalAddress', addressLocality: store.city.split(',')[0].trim(), addressCountry: 'PK' } : undefined,
    image: base + '/assets/og.jpg',
  };
}

function productLd(p, store, base) {
  const ld = {
    '@context': 'https://schema.org', '@type': 'Product', name: p.name, sku: p.id,
    brand: p.brand ? { '@type': 'Brand', name: p.brand } : undefined,
    description: p.description || undefined,
    image: (p.images || []).map((src) => imageUrl(base, src)),
    url: base + LM.productUrl(p),
  };
  if (p.price != null) {
    ld.offers = {
      '@type': 'Offer', price: p.price, priceCurrency: 'PKR', url: ld.url,
      availability: p.inStock ? 'https://schema.org/InStock' : 'https://schema.org/OutOfStock',
      seller: { '@type': 'Organization', name: store.name },
    };
  }
  return ld;
}

function headHTML({ title, description, canonical, image, type, ld, preload }) {
  return [
    `<title>${esc(title)}</title>`,
    preload || '',
    `<meta name="description" content="${esc(description)}">`,
    `<link rel="canonical" href="${esc(canonical)}">`,
    `<meta property="og:title" content="${esc(title)}">`,
    `<meta property="og:description" content="${esc(description)}">`,
    `<meta property="og:type" content="${type}">`,
    `<meta property="og:url" content="${esc(canonical)}">`,
    `<meta property="og:image" content="${esc(image)}">`,
    `<meta name="twitter:card" content="summary_large_image">`,
    `<script type="application/ld+json">${scriptJSON(ld)}</script>`,
  ].join('\n');
}

function shelfHTML(products) {
  const withImg = products.filter((p) => p.images && p.images[0] && p.inStock);
  const pick = LM.sortProducts(withImg, 'featured').slice(0, 3);
  // Phones hide the shelf, and hidden lazy images are never downloaded. On wide screens the
  // front photo (b) is the largest image above the fold, so it is preloaded in the head instead.
  return pick.map((p, i) => `<img class="shelf-${'abc'[i]}" src="${esc(LM.small('/' + p.images[0]))}" alt="" width="600" height="600" loading="lazy"${i === 1 ? ' fetchpriority="high"' : ''}>`).join('');
}

function shelfFront(products) {
  const withImg = products.filter((p) => p.images && p.images[0] && p.inStock);
  const front = LM.sortProducts(withImg, 'featured')[1];
  return front ? `<link rel="preload" as="image" href="${esc(LM.small('/' + front.images[0]))}" media="(min-width: 641px)" fetchpriority="high">` : '';
}

function renderShop({ viewsDir, store, products, base, cat, q, productId }) {
  const visible = products;
  const validCat = (store.categories || []).some((c) => c.id === cat) ? cat : 'all';
  q = String(q || '').slice(0, 80);
  const list = LM.sortProducts(LM.filterProducts(visible, validCat, q, store), 'featured', q);
  const product = productId ? visible.find((p) => p.id === productId) : null;
  const maxOff = Math.max(0, ...visible.map(off));
  const catName = (store.categories || []).find((c) => c.id === validCat)?.name;

  let head;
  if (product) {
    const price = product.price == null ? 'Ask for the price on WhatsApp.'
      : `Rs ${rs(product.price)}` + (off(product) ? ` (MRP Rs ${rs(product.mrp)}, ${off(product)}% off).` : '.');
    head = headHTML({
      title: `${product.name}${product.size ? ', ' + product.size : ''} | ${store.name}`,
      description: `${price} ${product.description || ''}`.trim().slice(0, 300),
      canonical: base + LM.productUrl(product),
      image: product.images && product.images[0] ? imageUrl(base, product.images[0], 'og') : base + '/assets/og.jpg',
      type: 'product',
      ld: productLd(product, store, base),
      preload: product.images && product.images[0] ? `<link rel="preload" as="image" href="/${esc(product.images[0])}" fetchpriority="high">` : '',
    });
  } else {
    head = headHTML({
      title: catName ? `${catName} | ${store.name}` : `${store.name}: vitamins, skin care and medicines below MRP`,
      description: `Order vitamins, skin care, hair care, soaps and medicines from ${store.name} on WhatsApp.` + (maxOff ? ` Up to ${maxOff}% off MRP.` : ''),
      canonical: base + (catName ? '/?c=' + encodeURIComponent(validCat) : '/'),
      image: base + '/assets/og.jpg',
      preload: shelfFront(visible),
      type: 'website',
      ld: storeLd(store, base),
    });
  }

  const hello = `Assalam o Alaikum ${store.name}, `;
  const urdu = store.nameUrdu ? `<span class="brand-ur" lang="ur" dir="rtl">${esc(store.nameUrdu)}</span>` : '';
  return fill(template(viewsDir), {
    head,
    name: esc(store.name),
    brandUrdu: urdu,
    footUrdu: urdu,
    urduFontText: encodeURIComponent([...new Set(String(store.nameUrdu || 'x'))].join('')),
    whatsappDisplay: esc(store.whatsappDisplay || store.whatsapp),
    waHello: esc(LM.waLink(store, hello)),
    emailItem: store.email ? `<li><a href="mailto:${esc(store.email)}">${esc(store.email)}</a></li>` : '',
    whatsapp: esc(store.whatsapp),
    footInfo: [store.address, store.city, store.hours].filter(Boolean).map((x) => `<p>${esc(x)}</p>`).join(''),
    paymentNote: store.payment ? ' ' + esc(store.payment) : '',
    deliveryNote: esc(store.deliveryNote || 'We reply to confirm stock, delivery charges and time.'),
    bigTag: maxOff ? `<div class="big-tag"><span class="big-tag-top">Up to</span><span class="big-tag-num">${maxOff}%</span><span class="big-tag-bot">off MRP</span></div>` : '',
    shelf: shelfHTML(visible),
    cats: LM.catsHTML(store, visible, validCat),
    q: esc(q),
    listTitle: esc(q ? `Results for “${q}”` : (catName || 'All products')),
    grid: list.map((p, i) => LM.itemHTML(p, 0, store, i)).join(''),
    count: `${list.length} product${list.length === 1 ? '' : 's'}`,
    emptyHidden: list.length ? 'hidden' : '',
    emptyQ: esc(q),
    waAsk: esc(LM.waLink(store, `Assalam o Alaikum ${store.name}, do you have ${q || 'this product'}?`)),
    data: scriptJSON({ store, products: visible, cat: validCat, q, product: product ? product.id : null }),
  });
}

function notFoundHTML(store) {
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Page not found | ${esc(store.name)}</title><meta name="robots" content="noindex"><link rel="icon" href="/assets/mark.svg" type="image/svg+xml">
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Funnel+Display:wght@300..600&family=Funnel+Sans:wght@400..700&display=swap">
<link rel="stylesheet" href="/assets/tokens.css?v=7"><link rel="stylesheet" href="/assets/style.css?v=8"></head>
<body class="lost"><main class="lost-in"><p class="tag lost-tag"><span class="tag-price">404</span></p>
<h1>This page is not on our shelf.</h1><p>The link may be old, or the product was removed.</p>
<a class="btn btn-green" href="/">Go to all products</a></main></body></html>`;
}

function sitemapXML(store, products, base) {
  const urls = ['/'].concat((store.categories || []).filter((c) => products.some((p) => p.category === c.id)).map((c) => '/?c=' + encodeURIComponent(c.id)))
    .concat(products.map((p) => LM.productUrl(p)));
  return '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
    urls.map((u) => `<url><loc>${esc(base + u)}</loc></url>`).join('\n') + '\n</urlset>\n';
}

const robotsTXT = (base) => `User-agent: *\nAllow: /\nDisallow: /admin\nDisallow: /api/\nSitemap: ${base}/sitemap.xml\n`;

module.exports = { renderShop, notFoundHTML, sitemapXML, robotsTXT };
