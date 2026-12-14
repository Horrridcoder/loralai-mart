/* Loralai Mart storefront. The server sends the page with products already in it;
   this script adds the cart, filters, product sheet and WhatsApp checkout. */
(() => {
  'use strict';
  const LM = window.LM;
  const $ = (s, el = document) => el.querySelector(s);
  const { esc, rs, off, icon } = LM;

  const boot = JSON.parse($('#lm-data').textContent);
  const store = boot.store;
  const products = boot.products;
  const byId = new Map(products.map((p) => [p.id, p]));
  const state = { cat: boot.cat || 'all', q: boot.q || '', sort: 'featured' };
  const homeTitle = `${store.name}: vitamins, skin care and medicines below MRP`;

  // ---------- saved on this phone only ----------
  const saved = (key, fallback) => { try { return JSON.parse(localStorage.getItem(key)) || fallback; } catch { return fallback; } };
  const keep = (key, v) => { try { if (v == null) localStorage.removeItem(key); else localStorage.setItem(key, JSON.stringify(v)); } catch { /* private mode */ } };
  let cart = saved('lm_cart', {});
  let customer = saved('lm_customer', {});
  let pending = saved('lm_pending', null); // an order prepared but not yet confirmed as sent

  // Items that were removed, lost their price or went out of stock leave the cart, and we say so.
  const dropped = [];
  for (const id of Object.keys(cart)) {
    const p = byId.get(id);
    if (!p || p.price == null || !p.inStock || !(cart[id] > 0)) {
      if (p) dropped.push(p.name);
      delete cart[id];
    }
  }
  keep('lm_cart', cart);
  if (pending && (dropped.length || !Object.keys(cart).length)) { pending = null; keep('lm_pending', null); }

  // ---------- grid ----------
  function listUrl() {
    const u = new URLSearchParams();
    if (state.cat !== 'all') u.set('c', state.cat);
    if (state.q) u.set('q', state.q);
    const s = u.toString();
    return '/' + (s ? '?' + s : '');
  }
  const listTitle = () => {
    const cat = (store.categories || []).find((c) => c.id === state.cat);
    return state.q ? `Results for “${state.q}”` : (cat ? cat.name : 'All products');
  };
  function renderGrid(announce) {
    const list = LM.sortProducts(LM.filterProducts(products, state.cat, state.q, store), state.sort, state.q);
    $('#grid').innerHTML = list.map((p, i) => LM.itemHTML(p, cart[p.id] || 0, store, i)).join('');
    const n = `${list.length} product${list.length === 1 ? '' : 's'}`;
    $('#listTitle').textContent = listTitle();
    $('#resultCount').textContent = n;
    $('#empty').hidden = list.length > 0;
    $('#emptyQ').textContent = state.q;
    $('#emptyWa').href = LM.waLink(store, `Assalam o Alaikum ${store.name}, do you have ${state.q || 'this product'}?`);
    if (announce) $('#status').textContent = state.q ? `${n} found for ${state.q}` : `${listTitle()}, ${n}`;
    if (!sheet.open) document.title = state.q || state.cat !== 'all' ? `${listTitle()} | ${store.name}` : homeTitle;
  }
  function setList(changes) {
    Object.assign(state, changes);
    history.replaceState(history.state, '', listUrl());
    $('#cats').innerHTML = LM.catsHTML(store, products, state.cat);
    renderGrid(true);
  }
  function refreshItem(id) {
    const p = byId.get(id);
    if (!p) return;
    document.querySelectorAll(`.item[data-id="${CSS.escape(id)}"] .item-act`).forEach((el) => { el.innerHTML = LM.actHTML(p, cart[id] || 0, store); });
    if (sheet.open && sheet.dataset.id === id) renderBuy(p);
  }
  // After filtering from far down the page, bring the results into view.
  function showResults() {
    const shop = $('#shop');
    if (shop.getBoundingClientRect().top < 0) shop.scrollIntoView();
  }

  $('#cats').addEventListener('click', (e) => {
    const a = e.target.closest('[data-cat]');
    if (!a || e.metaKey || e.ctrlKey || e.shiftKey) return;
    e.preventDefault();
    $('#q').value = '';
    setList({ cat: a.dataset.cat, q: '' });
    const chip = $(`#cats [data-cat="${CSS.escape(a.dataset.cat)}"]`);
    if (chip) { chip.focus({ preventScroll: true }); chip.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }
    showResults();
  });

  let qt;
  $('#q').addEventListener('input', (e) => {
    clearTimeout(qt);
    const q = e.target.value.trim().slice(0, 80);
    qt = setTimeout(() => setList({ q, cat: q ? 'all' : state.cat }), 150);
  });
  $('.search').addEventListener('submit', (e) => {
    e.preventDefault();
    clearTimeout(qt);
    setList({ q: $('#q').value.trim().slice(0, 80), cat: 'all' });
    $('#q').blur();
    $('#shop').scrollIntoView();
  });
  $('#sort').addEventListener('change', (e) => { state.sort = e.target.value; renderGrid(true); });
  $('#clearSearch').addEventListener('click', (e) => {
    e.preventDefault();
    $('#q').value = '';
    setList({ q: '', cat: 'all' });
    showResults();
  });

  // ---------- cart ----------
  const lines = () => Object.entries(cart).map(([id, qty]) => ({ p: byId.get(id), qty })).filter((l) => l.p);
  const totals = () => lines().reduce((t, l) => ({
    n: t.n + l.qty, total: t.total + l.p.price * l.qty, mrp: t.mrp + (l.p.mrp || l.p.price) * l.qty,
  }), { n: 0, total: 0, mrp: 0 });

  function setQty(id, q) {
    q = Math.max(0, Math.min(99, q));
    if (q) cart[id] = q; else delete cart[id];
    keep('lm_cart', cart);
    if (pending) { pending = null; keep('lm_pending', null); } // the cart changed: the prepared message is out of date
    updateCount(true);
    refreshItem(id);
    if (cartSheet.open) renderCart();
  }
  function updateCount(bump) {
    const t = totals();
    const c = $('#cartCount');
    c.hidden = !t.n;
    c.textContent = t.n;
    $('#openCart').setAttribute('aria-label', t.n ? `Open cart, ${t.n} item${t.n === 1 ? '' : 's'}` : 'Open cart');
    if (bump && t.n) { c.classList.remove('bump'); void c.offsetWidth; c.classList.add('bump'); }
    $('#cartBar').hidden = !t.n;
    document.body.classList.toggle('has-cartbar', t.n > 0);
    $('#cartBarTotal').textContent = `Rs ${rs(t.total)}`;
    $('#cartBarN').textContent = `${t.n} item${t.n === 1 ? '' : 's'}` + (t.mrp > t.total ? `, you save Rs ${rs(t.mrp - t.total)}` : '');
    $('#cartBar .cartbar-go').textContent = pending ? 'Send order' : 'View cart';
  }

  // Re-rendering replaces the buttons; put keyboard focus back on the matching one.
  function keepFocus(fn) {
    const a = document.activeElement;
    const key = a && a.dataset && ['add', 'inc', 'dec'].map((k) => (a.dataset[k] ? [k, a.dataset[k]] : null)).find(Boolean);
    const item = a && a.closest && a.closest('.item');
    const scope = !a || !a.closest ? null : a.closest('#cartBody') ? '#cartBody' : a.closest('#pdBuy') ? '#pdBuy' : item ? `.item[data-id="${CSS.escape(item.dataset.id)}"]` : null;
    fn();
    if (!key || !scope) return;
    const [k, id] = key;
    const order = k === 'add' ? ['inc', 'add'] : k === 'dec' ? ['dec', 'add', 'inc'] : ['inc', 'dec'];
    for (const kk of order) {
      const el = document.querySelector(`${scope} [data-${kk}="${CSS.escape(id)}"]`);
      if (el) { el.focus({ preventScroll: true }); return; }
    }
    if (scope === '#cartBody') ($('#cartBody .lines button') || $('#cartTitle')).focus({ preventScroll: true });
  }

  document.addEventListener('click', (e) => {
    const t = e.target.closest('[data-add],[data-inc],[data-dec],[data-open],[data-close],[data-opencart]');
    if (!t) return;
    if (t.dataset.add) { keepFocus(() => setQty(t.dataset.add, 1)); toast('Added to cart'); }
    else if (t.dataset.inc) keepFocus(() => setQty(t.dataset.inc, (cart[t.dataset.inc] || 0) + 1));
    else if (t.dataset.dec) keepFocus(() => setQty(t.dataset.dec, (cart[t.dataset.dec] || 0) - 1));
    else if (t.dataset.open) {
      if (e.metaKey || e.ctrlKey || e.shiftKey) return;
      e.preventDefault();
      openProduct(t.dataset.open, true);
    } else if (t.hasAttribute('data-opencart')) {
      if (sheet.open) sheet.close();
      openCart();
    } else if (t.hasAttribute('data-close')) t.closest('dialog').close();
  });

  // ---------- product sheet ----------
  const sheet = $('#productSheet');
  let pushed = false;
  let lastFocus = null;

  function renderBuy(p) {
    const q = cart[p.id] || 0;
    $('#pdBuy').innerHTML = LM.actHTML(p, q, store) +
      (q ? '<button class="btn btn-sticker" type="button" data-opencart>View cart and order</button>' : '');
  }
  function showImg(p, i) {
    const src = '/' + p.images[i];
    $('#pdMain').innerHTML = `<img src="${esc(src)}" alt="${esc(p.name)}${p.images.length > 1 ? `, photo ${i + 1} of ${p.images.length}` : ''}" width="800" height="800">`;
    $('#pdThumbs').querySelectorAll('button').forEach((b, j) => b.setAttribute('aria-current', String(i === j)));
  }
  function openProduct(id, push) {
    const p = byId.get(id);
    if (!p) return;
    if (!sheet.open) lastFocus = document.activeElement;
    sheet.dataset.id = id;
    $('#pdBrand').textContent = p.brand;
    $('#pdBrand').hidden = !p.brand;
    $('#pdName').textContent = p.name;
    $('#pdSize').textContent = p.size;
    $('#pdSize').hidden = !p.size;
    $('#pdTag').innerHTML = LM.tagHTML(p);
    $('#pdDesc').textContent = p.description || '';
    $('#pdDesc').hidden = !p.description;
    if (p.images && p.images.length) {
      $('#pdThumbs').innerHTML = p.images.length > 1 ? p.images.map((src, i) =>
        `<button type="button" data-thumb="${i}" aria-label="Show photo ${i + 1} of ${p.images.length}"><img src="${esc(LM.small('/' + src))}" alt="" loading="lazy" width="64" height="64"></button>`).join('') : '';
      showImg(p, 0);
    } else {
      $('#pdMain').innerHTML = `<div class="noimg"><span>${esc(p.name)}</span></div>`;
      $('#pdThumbs').innerHTML = '';
    }
    renderBuy(p);
    const url = location.origin + LM.productUrl(p);
    const price = p.price == null ? '' : ` Rs ${rs(p.price)}${off(p) ? ` (${off(p)}% off MRP)` : ''}.`;
    $('#pdWaShare').href = 'https://wa.me/?text=' + encodeURIComponent(`${p.name}${p.size ? ', ' + p.size : ''} at ${store.name}.${price}\n${url}`);

    const more = LM.sortProducts(products.filter((x) => x.id !== p.id && x.category === p.category && x.inStock), 'featured').slice(0, 4);
    const cat = (store.categories || []).find((c) => c.id === p.category);
    $('#pdMore').hidden = !more.length;
    $('#pdMoreTitle').textContent = `More in ${cat ? cat.name : 'this category'}`;
    $('#pdMoreList').innerHTML = more.map((x) => `<li><a href="${LM.productUrl(x)}" data-open="${esc(x.id)}">
      <span class="thumb">${LM.imgHTML(x, { alt: '', sizes: '150px' })}</span>
      <span class="nm">${esc(x.name)}</span>
      <span class="pr">${x.price == null ? 'Price on WhatsApp' : `<b>Rs ${rs(x.price)}</b>${off(x) ? `, ${off(x)}% off` : ''}`}</span></a></li>`).join('');

    const path = LM.productUrl(p);
    if (push && location.pathname !== path) {
      if (sheet.open) history.replaceState({ lm: 'p' }, '', path);
      else { history.pushState({ lm: 'p' }, '', path); pushed = true; }
    }
    document.title = `${p.name} | ${store.name}`;
    if (!sheet.open) sheet.showModal();
    sheet.scrollTop = 0;
    $('#pdName').focus({ preventScroll: true });
  }
  $('#pdName').tabIndex = -1;
  $('#pdThumbs').addEventListener('click', (e) => {
    const b = e.target.closest('[data-thumb]');
    if (b) showImg(byId.get(sheet.dataset.id), Number(b.dataset.thumb));
  });
  sheet.addEventListener('close', () => {
    if (location.pathname.startsWith('/p/')) {
      if (pushed) { pushed = false; history.back(); } else history.replaceState(null, '', listUrl());
    }
    renderGrid(false);
    if (lastFocus && document.contains(lastFocus) && lastFocus !== document.body) lastFocus.focus({ preventScroll: true });
  });
  window.addEventListener('popstate', () => {
    const m = location.pathname.match(/^\/p\/([a-z0-9-]+)$/);
    if (m) openProduct(m[1], false);
    else { pushed = false; if (sheet.open) sheet.close(); }
  });
  $('#pdCopy').addEventListener('click', async () => {
    const url = location.origin + '/p/' + sheet.dataset.id;
    try { await navigator.clipboard.writeText(url); toast('Link copied'); } catch { window.prompt('Copy this link', url); }
  });

  // ---------- cart sheet ----------
  const cartSheet = $('#cartSheet');

  function lineHTML({ p, qty }) {
    const img = p.images && p.images[0] ? `<img src="${esc(LM.small('/' + p.images[0]))}" alt="" width="64" height="64" loading="lazy">` : `<div class="noimg"><span>${esc(p.name)}</span></div>`;
    return `<li class="line">${img}
      <div><p class="line-name">${esc(p.name)}</p><p class="line-meta">${p.size ? esc(p.size) + ', ' : ''}Rs ${rs(p.price)} each</p></div>
      <div class="line-right"><span class="line-total">Rs ${rs(p.price * qty)}</span>
        <div class="mini-qty" role="group" aria-label="Quantity of ${esc(p.name)}">
          <button type="button" data-dec="${esc(p.id)}" aria-label="Remove one ${esc(p.name)}">${icon('minus')}</button>
          <span>${qty}</span>
          <button type="button" data-inc="${esc(p.id)}" aria-label="Add one more ${esc(p.name)}">${icon('plus')}</button>
        </div></div></li>`;
  }

  function orderText(id, ls, total, d) {
    return [
      `Assalam o Alaikum ${store.name}`,
      id ? `New order ${id}` : 'New order',
      '',
      ...ls.map((l, i) => `${i + 1}. ${l.p.name}${l.p.size ? ' (' + l.p.size + ')' : ''} x ${l.qty} = Rs ${rs(l.p.price * l.qty)}`),
      '',
      `Total: Rs ${rs(total)}`,
      '',
      `Name: ${d.name}`,
      `Phone: ${d.phone}`,
      `Address: ${d.address}`,
      d.note ? `Note: ${d.note}` : '',
    ].filter((x, i, a) => !(x === '' && a[i - 1] === '')).join('\n').trim();
  }

  function renderSend() {
    const ls = lines();
    $('#cartTitle').textContent = 'Send your order';
    $('#cartBody').innerHTML = `<div class="done">
      <h3>${pending.id ? `Order ${esc(pending.id)}: one more step` : 'One more step'}</h3>
      <p>Your order reaches us when you press <b>Send</b> in WhatsApp. The message is already written for you.</p>
      <a class="btn btn-green" id="sendWa" href="${esc(LM.waLink(store, pending.text))}" target="_blank" rel="noopener">${icon('whatsapp')}Open WhatsApp and send</a>
      <ul class="recap">${ls.map((l) => `<li><span>${esc(l.p.name)} x ${l.qty}</span><span>Rs ${rs(l.p.price * l.qty)}</span></li>`).join('')}
        <li class="recap-total"><span>Total</span><span>Rs ${rs(pending.total)}</span></li></ul>
      <p class="fine">WhatsApp did not open? <button class="link-btn" type="button" id="copyOrder">${icon('copy')}Copy the order</button> and paste it in a message to <span class="nowrap">${esc(store.whatsappDisplay)}</span>, or <a class="link-btn" href="tel:+${esc(store.whatsapp)}">call us</a>.</p>
      <div class="done-foot">
        <button class="btn btn-line" type="button" id="sentDone">${icon('check')}I sent it, clear my cart</button>
        <button class="link-btn" type="button" id="editOrder">Change the order</button>
      </div>
    </div>`;
  }

  function renderCart() {
    const body = $('#cartBody');
    if (pending && lines().length) { renderSend(); return; }
    $('#cartTitle').textContent = 'Your cart';
    const ls = lines();
    const note = dropped.length ? `<p class="ask-note">${esc(dropped.join(', '))} ${dropped.length === 1 ? 'is' : 'are'} no longer available and ${dropped.length === 1 ? 'was' : 'were'} taken out of your cart.</p>` : '';
    if (!ls.length) {
      body.innerHTML = `${note}<div class="cart-empty"><p>Your cart is empty.</p>
        <button class="btn btn-green" type="button" data-close>Browse products</button>
        <p class="fine">Looking for something not on the site? <a href="${esc(LM.waLink(store, `Assalam o Alaikum ${store.name}, do you have `))}" target="_blank" rel="noopener">Ask on WhatsApp</a>.</p></div>`;
      return;
    }
    const t = totals();
    const c = customer;
    const hasSaved = c.name || c.phone || c.address;
    body.innerHTML = `${note}<ul class="lines">${ls.map(lineHTML).join('')}</ul>
      <div class="sums">
        ${t.mrp > t.total ? `<div><span>MRP total</span><s>Rs ${rs(t.mrp)}</s></div><div class="save"><span>You save</span><span>Rs ${rs(t.mrp - t.total)}</span></div>` : ''}
        <div class="total"><span>Total</span><span>Rs ${rs(t.total)}</span></div>
        <p class="fine">Delivery charges, if any, are confirmed on WhatsApp.${store.payment ? ' ' + esc(store.payment) : ''}</p>
      </div>
      <form class="checkout" id="checkout" novalidate>
        <div class="checkout-head"><h3>Delivery details</h3>${hasSaved ? '<button class="link-btn" type="button" id="forgetMe">Clear my details</button>' : ''}</div>
        <label class="field"><span>Your name</span><input name="name" autocomplete="name" required maxlength="80" value="${esc(c.name)}"></label>
        <label class="field"><span>Phone number</span><input name="phone" type="tel" inputmode="tel" autocomplete="tel" placeholder="03xx xxxxxxx" required maxlength="30" value="${esc(c.phone)}"></label>
        <label class="field"><span>Full address</span><textarea name="address" autocomplete="street-address" placeholder="House or shop, mohalla, near (landmark)" required maxlength="400">${esc(c.address)}</textarea></label>
        <label class="field"><span>Note (optional)</span><input name="note" maxlength="500" placeholder="For example: call before delivery" value="${esc(c.note)}"></label>
        <div class="hp" aria-hidden="true"><label>Leave this empty <input name="website" tabindex="-1" autocomplete="off"></label></div>
        <p class="form-err" id="formErr" role="alert" hidden></p>
        <div class="checkout-go">
          <button class="btn btn-green" type="submit">Next: send on WhatsApp</button>
          <p class="fine">We save your details on this phone for next time.</p>
        </div>
      </form>`;
  }
  function openCart() {
    renderCart();
    if (!cartSheet.open) cartSheet.showModal();
  }
  $('#openCart').addEventListener('click', openCart);
  cartSheet.addEventListener('close', () => { dropped.length = 0; });

  $('#cartBody').addEventListener('input', (e) => {
    const f = e.target.form;
    if (!f || f.id !== 'checkout' || e.target.name === 'website') return;
    customer[e.target.name] = e.target.value;
    keep('lm_customer', customer);
    if (e.target.getAttribute('aria-invalid') === 'true') {
      e.target.removeAttribute('aria-invalid');
      e.target.removeAttribute('aria-describedby');
      const err = e.target.parentElement.querySelector('.err');
      if (err) err.remove();
    }
  });

  $('#cartBody').addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    const id = b && b.id;
    if (id === 'forgetMe') {
      customer = {};
      keep('lm_customer', null);
      renderCart();
      $('#checkout [name=name]').focus();
      toast('Your details were removed from this phone');
    } else if (id === 'copyOrder') {
      try { await navigator.clipboard.writeText(pending.text); toast('Order copied. Paste it in WhatsApp.'); } catch { window.prompt('Copy your order', pending.text); }
    } else if (id === 'sentDone') {
      const ids = Object.keys(cart);
      cart = {};
      pending = null;
      keep('lm_cart', cart);
      keep('lm_pending', null);
      updateCount(false);
      ids.forEach(refreshItem);
      cartSheet.close();
      toast('Thank you. We will reply on WhatsApp.');
    } else if (id === 'editOrder') {
      pending = null;
      keep('lm_pending', null);
      updateCount(false);
      renderCart();
      $('#cartTitle').focus();
    }
  });
  $('#cartTitle').tabIndex = -1;

  function validate(d) {
    const errors = {};
    if (!d.name) errors.name = 'Enter your name.';
    const digits = LM.asciiDigits(d.phone).replace(/\D/g, '').length;
    if (digits < 10 || digits > 13) errors.phone = 'Enter your phone number, like 0300 1234567.';
    if (d.address.length < 6) errors.address = 'Enter your full address so we can deliver.';
    return errors;
  }

  $('#cartBody').addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.target;
    form.querySelectorAll('.err').forEach((x) => x.remove());
    form.querySelectorAll('[aria-invalid]').forEach((x) => { x.removeAttribute('aria-invalid'); x.removeAttribute('aria-describedby'); });
    $('#formErr').hidden = true;
    const d = Object.fromEntries(new FormData(form));
    for (const k in d) d[k] = String(d[k]).trim();
    d.phone = LM.asciiDigits(d.phone);
    const errors = validate(d);
    for (const [k, msg] of Object.entries(errors)) {
      const el = form.elements[k];
      el.setAttribute('aria-invalid', 'true');
      el.setAttribute('aria-describedby', `err-${k}`);
      el.insertAdjacentHTML('afterend', `<span class="err" id="err-${k}">${msg}</span>`);
    }
    if (Object.keys(errors).length) { form.elements[Object.keys(errors)[0]].focus(); return; }

    const btn = form.querySelector('[type=submit]');
    btn.disabled = true;
    btn.textContent = 'Preparing your order…';
    const ls = lines();
    let id = '';
    let total = totals().total;
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 8000);
      const r = await fetch('/api/orders', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: ctrl.signal,
        body: JSON.stringify({ customer: { name: d.name, phone: d.phone, address: d.address, note: d.note }, website: d.website, items: ls.map((l) => ({ id: l.p.id, qty: l.qty })) }),
      });
      clearTimeout(timer);
      const res = await r.json().catch(() => ({}));
      if (r.ok) { id = res.id; total = res.total || total; }
      else if (r.status === 400) {
        $('#formErr').textContent = res.error || 'Please check your order.';
        $('#formErr').hidden = false;
        btn.disabled = false;
        btn.textContent = 'Next: send on WhatsApp';
        return;
      }
    } catch { /* slow or no connection: the WhatsApp message still carries the whole order */ }

    // The cart stays until the customer says they sent it, so nothing is lost if WhatsApp does not open.
    pending = { id, total, text: orderText(id, ls, total, d) };
    keep('lm_pending', pending);
    updateCount(false);
    renderSend();
    $('#sendWa').focus();
  });

  // Close a sheet by tapping outside it
  document.querySelectorAll('dialog').forEach((d) => d.addEventListener('click', (e) => { if (e.target === d) d.close(); }));

  // ---------- toast (shown above an open sheet, not behind it) ----------
  let tt;
  function toast(text) {
    const t = $('#toast');
    (document.querySelector('dialog[open]') || document.body).appendChild(t);
    t.textContent = text;
    t.hidden = false;
    clearTimeout(tt);
    tt = setTimeout(() => { t.hidden = true; }, 2400);
  }

  // ---------- start ----------
  // The server already drew the grid; only items in the cart need their controls updated.
  Object.keys(cart).forEach(refreshItem);
  updateCount(false);
  if (boot.product) openProduct(boot.product, false);
})();
