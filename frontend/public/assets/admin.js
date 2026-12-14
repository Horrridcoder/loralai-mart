/* Loralai Mart admin: products, orders and shop details. */
(() => {
  'use strict';
  const LM = window.LM;
  const $ = (s, el = document) => el.querySelector(s);
  const { esc, rs, off, icon } = LM;

  let store = {};
  let products = [];
  let orders = [];

  // ---------- server ----------
  async function api(path, opts = {}) {
    let r;
    try {
      r = await fetch(path, {
        method: opts.method || 'GET',
        headers: opts.body ? { 'Content-Type': 'application/json' } : {},
        body: opts.body ? JSON.stringify(opts.body) : undefined,
        credentials: 'same-origin',
      });
    } catch {
      throw new Error('Could not reach the website. Check the internet connection and try again.');
    }
    let data = {};
    try { data = await r.json(); } catch { /* not JSON */ }
    if (r.status === 401 && path !== '/api/admin/login' && path !== '/api/admin/password') showLogin();
    if (!r.ok) throw new Error(data.error || 'Something went wrong. Try again.');
    return data;
  }

  // ---------- toast with optional undo ----------
  let tt;
  let undoFn = null;
  function toast(text, undo) {
    const t = $('#toast');
    (document.querySelector('dialog[open]') || document.body).appendChild(t);
    $('#toastText').textContent = text;
    undoFn = undo || null;
    $('#toastUndo').hidden = !undo;
    t.hidden = false;
    clearTimeout(tt);
    tt = setTimeout(() => { t.hidden = true; undoFn = null; }, undo ? 6000 : 3000);
  }
  $('#toastUndo').addEventListener('click', () => { const f = undoFn; undoFn = null; $('#toast').hidden = true; if (f) f(); });

  // Static button content that needs icons
  $('#addProduct').innerHTML = icon('plus') + 'Add product';
  $('#ordersCsv').innerHTML = icon('download') + 'Download all (Excel)';
  $('#addCat').innerHTML = icon('plus') + 'Add category';
  $('#editSheet .x').innerHTML = icon('close');
  $('#addPhotosLabel').innerHTML = icon('camera') + 'Add photos';

  // Show / hide password
  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-pw]');
    if (!b) return;
    const input = document.getElementById(b.dataset.pw);
    const show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    b.textContent = show ? 'Hide' : 'Show';
    b.setAttribute('aria-pressed', String(show));
  });

  // ---------- login ----------
  function showLogin() {
    stopPolling();
    $('#app').hidden = true;
    $('#login').hidden = false;
    $('#loginPw').focus();
  }
  $('#loginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = $('#loginErr');
    err.hidden = true;
    const pw = $('#loginPw');
    pw.removeAttribute('aria-invalid');
    if (!pw.value) { err.textContent = 'Enter the password.'; err.hidden = false; pw.setAttribute('aria-invalid', 'true'); pw.focus(); return; }
    const btn = e.target.querySelector('[type=submit]');
    btn.disabled = true;
    try {
      await api('/api/admin/login', { method: 'POST', body: { password: pw.value } });
      e.target.reset();
      await start();
    } catch (x) { err.textContent = x.message; err.hidden = false; pw.select(); }
    btn.disabled = false;
  });
  $('#logout').addEventListener('click', async () => {
    if (!(await leaveSettings())) return;
    await api('/api/admin/logout', { method: 'POST' }).catch(() => {});
    showLogin();
  });

  // ---------- tabs ----------
  let tab = 'products';
  async function showTab(name) {
    if (tab === 'settings' && name !== 'settings' && !(await leaveSettings())) return;
    tab = name;
    document.querySelectorAll('[data-tab]').forEach((b) => { if (b.dataset.tab === name) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); });
    document.querySelectorAll('[data-panel]').forEach((p) => { p.hidden = p.dataset.panel !== name; });
    if (name === 'orders') loadOrders();
    if (name === 'settings') fillSettings();
    window.scrollTo(0, 0);
  }
  $('.a-tabs').addEventListener('click', (e) => { const b = e.target.closest('[data-tab]'); if (b) showTab(b.dataset.tab); });

  // ---------- products list ----------
  const catName = (id) => (store.categories || []).find((c) => c.id === id)?.name || 'No category';
  const sorted = () => products.slice().sort((a, b) => (a.order || 0) - (b.order || 0));

  function renderProducts() {
    const q = $('#pSearch').value.trim();
    const all = sorted();
    const list = q ? LM.filterProducts(all, 'all', q, store) : all;
    $('#pCount').textContent = `(${products.length})`;
    $('#pList').innerHTML = list.map((p) => {
      const i = all.indexOf(p);
      return `<li class="p-row ${p.inStock ? '' : 'off'}" data-id="${esc(p.id)}">
        ${p.images?.[0] ? `<img src="/${esc(LM.small(p.images[0]))}" alt="" loading="lazy" width="64" height="64">` : '<div class="noimg"><span>No photo</span></div>'}
        <div class="p-main">
          <p class="p-name">${esc(p.name)}${p.featured ? ' <span class="pill grey">Near top</span>' : ''}</p>
          <p class="p-sub">${esc([p.brand, p.size].filter(Boolean).join(', '))}</p>
        </div>
        <div class="p-price">
          ${p.price == null ? '<span class="pill grey">Price on WhatsApp</span>' : `<b>Rs ${rs(p.price)}</b>${off(p) ? `<s>${rs(p.mrp)}</s><span class="pill">${off(p)}% off</span>` : ''}`}
        </div>
        <div class="p-cat muted">${esc(catName(p.category))}</div>
        <div class="p-actions">
          <label class="switch"><input type="checkbox" data-stock="${esc(p.id)}" ${p.inStock ? 'checked' : ''}><span class="state">${p.inStock ? 'In stock' : 'Out of stock'}</span></label>
          ${q ? '' : `<span class="move">
            <button type="button" data-move="up" aria-label="Move ${esc(p.name)} up" ${i === 0 ? 'disabled' : ''}>${icon('up')}</button>
            <button type="button" data-move="down" aria-label="Move ${esc(p.name)} down" ${i === all.length - 1 ? 'disabled' : ''}>${icon('down')}</button></span>`}
          <button class="btn btn-line" type="button" data-edit="${esc(p.id)}">Edit</button>
        </div>
      </li>`;
    }).join('') || `<li class="o-empty">No products match “${esc(q)}”.</li>`;
  }
  $('#pSearch').addEventListener('input', renderProducts);

  $('#pList').addEventListener('click', async (e) => {
    const edit = e.target.closest('[data-edit]');
    if (edit) { openEditor(edit.dataset.edit); return; }
    const mv = e.target.closest('[data-move]');
    if (mv) {
      const id = mv.closest('[data-id]').dataset.id;
      try {
        const list = await api(`/api/admin/products/${id}/move`, { method: 'POST', body: { direction: mv.dataset.move } });
        list.forEach((x) => { const p = products.find((y) => y.id === x.id); if (p) p.order = x.order; });
        renderProducts();
        const again = $(`#pList [data-id="${CSS.escape(id)}"] [data-move="${mv.dataset.move}"]`);
        (again && !again.disabled ? again : $(`#pList [data-id="${CSS.escape(id)}"] [data-edit]`)).focus();
      } catch (x) { toast(x.message); }
    }
  });

  async function setStock(id, inStock, withUndo) {
    const p = products.find((x) => x.id === id);
    const saved = await api('/api/admin/products/' + id, { method: 'PUT', body: { ...p, inStock } });
    Object.assign(p, saved);
    renderProducts();
    const sw = $(`#pList [data-stock="${CSS.escape(id)}"]`);
    if (sw) sw.focus();
    if (withUndo) toast(saved.inStock ? `${saved.name} is in stock` : `${saved.name} is now out of stock`, () => setStock(id, !inStock, false).catch((x) => toast(x.message)));
  }
  $('#pList').addEventListener('change', (e) => {
    const id = e.target.dataset.stock;
    if (!id) return;
    setStock(id, e.target.checked, true).catch((x) => { e.target.checked = !e.target.checked; toast(x.message); });
  });

  // ---------- product editor ----------
  const sheet = $('#editSheet');
  const form = $('#pForm');
  let editing = null; // product id, or null for a new product
  let photos = [];
  let session = 0;    // changes each time the editor opens; late uploads from an old session are ignored
  let uploading = 0;
  let snapshot = '';

  // One price parser for the preview and for saving: "Rs 2,490" and "2490" are the same.
  const parseRs = (v) => {
    const d = LM.asciiDigits(v).replace(/[^\d.]/g, '');
    if (!d) return null;
    const n = Math.round(Number(d));
    return Number.isFinite(n) ? n : null;
  };
  const values = () => JSON.stringify({
    name: form.name.value, brand: form.brand.value, size: form.size.value, category: form.category.value,
    mrp: parseRs(form.mrp.value), price: parseRs(form.price.value), description: form.description.value,
    images: photos, inStock: form.inStock.checked, featured: form.featured.checked,
  });
  const dirty = () => values() !== snapshot || uploading > 0;

  function fillCats(selected) {
    $('#catSelect').innerHTML = (store.categories || []).map((c) =>
      `<option value="${esc(c.id)}" ${c.id === selected ? 'selected' : ''}>${esc(c.name)}</option>`).join('');
  }
  function openEditor(id, copyFrom) {
    session++;
    uploading = 0;
    editing = copyFrom ? null : (id || null);
    const src = copyFrom || (id ? products.find((x) => x.id === id) : null);
    const p = src || { inStock: true, category: store.categories?.[0]?.id };
    $('#editTitle').textContent = copyFrom ? 'Copy of product' : id ? 'Edit product' : 'Add product';
    form.name.value = copyFrom ? `${p.name} (copy)` : (p.name || '');
    form.brand.value = p.brand || '';
    form.size.value = p.size || '';
    fillCats(p.category);
    form.mrp.value = p.mrp ?? '';
    form.price.value = p.price ?? '';
    form.description.value = p.description || '';
    form.inStock.checked = p.inStock !== false;
    form.featured.checked = !!p.featured;
    photos = [...(p.images || [])];
    renderPhotos();
    updateOff();
    clearErrors();
    $('#delProduct').hidden = !editing;
    $('#dupProduct').hidden = !editing;
    snapshot = copyFrom ? '' : values();
    updateSave();
    if (!sheet.open) sheet.showModal();
    $('#editBody').scrollTop = 0;
    form.name.focus();
  }
  $('#addProduct').addEventListener('click', () => openEditor(null));
  $('#dupProduct').addEventListener('click', async () => {
    const p = products.find((x) => x.id === editing);
    if (!p || (dirty() && !confirm('Make a copy without saving your changes to this product?'))) return;
    openEditor(null, p);
    toast('This is a copy. Change what you need and save.');
  });

  async function tryClose() {
    if (dirty() && !confirm(uploading ? 'Photos are still uploading. Close and lose this product?' : 'You have changes that are not saved. Close without saving?')) return;
    session++;
    sheet.close();
  }
  sheet.addEventListener('cancel', (e) => { // Escape key or the phone's back gesture
    if (dirty()) { e.preventDefault(); tryClose(); }
  });
  sheet.addEventListener('click', (e) => {
    if (e.target === sheet || e.target.closest('[data-close]')) tryClose();
  });

  function updateOff() {
    const mrp = parseRs(form.mrp.value);
    const price = parseRs(form.price.value);
    const el = $('#offPreview');
    el.className = 'off-preview';
    if (price == null) el.textContent = 'No price: the shop shows “Price on WhatsApp”.';
    else if (mrp && price > mrp) { el.textContent = 'Your price is higher than the MRP. Check both numbers.'; el.classList.add('bad'); }
    else if (mrp && price < mrp) { el.textContent = `Shown in the shop as Rs ${rs(price)}, ${Math.round((1 - price / mrp) * 100)}% off MRP Rs ${rs(mrp)}.`; el.classList.add('good'); }
    else el.textContent = `Shown in the shop as Rs ${rs(price)}, with no discount.`;
  }
  ['mrp', 'price'].forEach((k) => {
    form[k].addEventListener('input', updateOff);
    form[k].addEventListener('blur', () => { const n = parseRs(form[k].value); form[k].value = n == null ? '' : String(n); });
  });

  function updateSave() {
    const btn = $('#saveProduct');
    btn.disabled = uploading > 0;
    btn.textContent = uploading ? `Waiting for photos (${uploading})…` : 'Save product';
  }

  function renderPhotos() {
    $('#photos').innerHTML = photos.map((src, i) => `
      <li>
        <span class="ph"><img src="/${esc(LM.small(src))}" alt="Photo ${i + 1}">${i === 0 ? '<span class="first">Main</span>' : ''}</span>
        <span class="ph-act">
          ${i ? `<button type="button" data-first="${i}" aria-label="Make photo ${i + 1} the main photo">Make main</button>` : ''}
          <button class="rm" type="button" data-rm="${i}" aria-label="Remove photo ${i + 1}">Remove</button>
        </span>
      </li>`).join('') + Array.from({ length: uploading }, () => '<li><div class="busy">Uploading…</div></li>').join('');
  }
  $('#photos').addEventListener('click', (e) => {
    const rm = e.target.closest('[data-rm]');
    const first = e.target.closest('[data-first]');
    if (rm) {
      const i = Number(rm.dataset.rm);
      const [gone] = photos.splice(i, 1);
      renderPhotos();
      toast('Photo removed', () => { photos.splice(i, 0, gone); renderPhotos(); });
    } else if (first) {
      const [x] = photos.splice(Number(first.dataset.first), 1);
      photos.unshift(x);
      renderPhotos();
      $('#photos [data-rm="0"]').focus();
    }
  });

  // Phone photos are often 4 to 8 MB. Shrink them here before upload:
  // full size for the product page, small for the product grid, and a JPEG for WhatsApp link previews.
  async function loadImage(file) {
    const url = URL.createObjectURL(file);
    try {
      return await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
    } finally { setTimeout(() => URL.revokeObjectURL(url), 1000); }
  }
  function encode(img, max, type, quality) {
    const scale = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(img.naturalWidth * scale));
    c.height = Math.max(1, Math.round(img.naturalHeight * scale));
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, c.width, c.height);
    const data = c.toDataURL(type, quality);
    return data.startsWith('data:' + type) ? data : c.toDataURL('image/jpeg', quality);
  }
  $('#fileIn').addEventListener('change', async (e) => {
    const files = [...e.target.files].filter((f) => f.type.startsWith('image/') || /\.(jpe?g|png|webp|heic)$/i.test(f.name));
    e.target.value = '';
    const mine = session;
    uploading += files.length;
    renderPhotos();
    updateSave();
    for (const f of files) {
      try {
        const img = await loadImage(f);
        let full = encode(img, 1200, 'image/webp', 0.82);
        const small = encode(img, 600, full.startsWith('data:image/webp') ? 'image/webp' : 'image/jpeg', 0.78);
        const share = encode(img, 800, 'image/jpeg', 0.82);
        const { path } = await api('/api/admin/upload', { method: 'POST', body: { full, small, share, name: form.name.value || f.name.replace(/\.\w+$/, '') } });
        full = null;
        if (mine === session) photos.push(path);
      } catch (x) {
        if (mine === session) toast(x.message && !/load/i.test(x.message) ? x.message : `Could not read ${f.name}. Try a JPG or PNG photo.`);
      }
      if (mine !== session) return; // the editor was closed or another product opened
      uploading--;
      renderPhotos();
      updateSave();
    }
  });

  function clearErrors() {
    $('#pErr').hidden = true;
    form.querySelectorAll('.err.inline').forEach((x) => x.remove());
    form.querySelectorAll('[aria-invalid]').forEach((x) => { x.removeAttribute('aria-invalid'); x.removeAttribute('aria-describedby'); });
  }
  function fieldError(input, msg) {
    input.setAttribute('aria-invalid', 'true');
    input.setAttribute('aria-describedby', 'err-' + input.name);
    const host = input.closest('.rs') || input;
    host.insertAdjacentHTML('afterend', `<span class="err inline" id="err-${input.name}">${esc(msg)}</span>`);
  }
  form.addEventListener('input', (e) => {
    if (e.target.getAttribute('aria-invalid') === 'true') {
      e.target.removeAttribute('aria-invalid');
      const err = document.getElementById('err-' + e.target.name);
      if (err) err.remove();
    }
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (uploading) return;
    clearErrors();
    const mrp = parseRs(form.mrp.value);
    const price = parseRs(form.price.value);
    if (!form.name.value.trim()) fieldError(form.name, 'Enter the product name.');
    if (price != null && mrp != null && price > mrp) fieldError(form.price, 'Your price is higher than the MRP.');
    const bad = form.querySelector('[aria-invalid="true"]');
    if (bad) { bad.focus(); return; }
    const body = JSON.parse(values());
    const btn = $('#saveProduct');
    btn.disabled = true;
    btn.textContent = 'Saving…';
    try {
      if (editing) {
        const saved = await api('/api/admin/products/' + editing, { method: 'PUT', body });
        Object.assign(products.find((x) => x.id === editing), saved);
        toast('Saved. The shop shows the change now.');
      } else {
        const saved = await api('/api/admin/products', { method: 'POST', body });
        products.push(saved);
        toast('Product added. It is in the shop now.');
      }
      snapshot = values();
      session++;
      sheet.close();
      $('#pSearch').value = '';
      renderProducts();
    } catch (x) {
      $('#pErr').textContent = x.message;
      $('#pErr').hidden = false;
    }
    updateSave();
  });

  $('#delProduct').addEventListener('click', async () => {
    const p = products.find((x) => x.id === editing);
    if (!p || !confirm(`Delete “${p.name}” from the shop? This cannot be undone. To hide it for a while, mark it out of stock instead.`)) return;
    try {
      await api('/api/admin/products/' + p.id, { method: 'DELETE' });
      products = products.filter((x) => x.id !== p.id);
      session++;
      sheet.close();
      renderProducts();
      toast('Product deleted.');
    } catch (x) { toast(x.message); }
  });

  // ---------- orders ----------
  let poll = null;
  async function loadOrders(quiet) {
    try { orders = await api('/api/admin/orders'); } catch (x) { if (!quiet) toast(x.message); return; }
    renderOrders();
  }
  function startPolling() {
    stopPolling();
    poll = setInterval(() => { if (document.visibilityState === 'visible') loadOrders(true); }, 60_000);
  }
  function stopPolling() { if (poll) clearInterval(poll); poll = null; }
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && poll) loadOrders(true); });

  const waNumber = (phone) => LM.asciiDigits(phone).replace(/\D/g, '').replace(/^0092/, '92').replace(/^0/, '92');
  const STATUS = { new: 'New', confirmed: 'Confirmed', delivered: 'Delivered', cancelled: 'Cancelled' };

  function renderOrders() {
    const n = orders.filter((o) => o.status === 'new').length;
    $('#newOrders').hidden = !n;
    $('#newOrders').textContent = n;
    document.title = (n ? `(${n}) ` : '') + `${store.name || 'Shop'} admin`;
    if (!orders.length) {
      $('#oList').innerHTML = '<li class="o-empty">No orders yet. When a customer prepares an order on the site, it shows here.</li>';
      return;
    }
    const fmt = new Intl.DateTimeFormat('en-PK', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Karachi' });
    $('#oList').innerHTML = orders.map((o) => {
      const phone = LM.asciiDigits(o.customer.phone);
      const first = String(o.customer.name).split(/\s+/)[0];
      const confirmMsg = `Assalam o Alaikum ${first}, your order ${o.id} (Rs ${rs(o.total)}) from ${store.name} is confirmed. `;
      return `<li class="o-card ${o.status === 'new' ? 'is-new' : ''}" data-id="${esc(o.id)}">
        <div class="o-head">
          <b>${esc(o.id)}</b>
          <span class="muted">${fmt.format(new Date(o.createdAt))}</span>
          <select class="s-${esc(o.status)}" data-status="${esc(o.id)}" aria-label="Status of order ${esc(o.id)}">
            ${Object.entries(STATUS).map(([k, v]) => `<option value="${k}" ${o.status === k ? 'selected' : ''}>${v}</option>`).join('')}
          </select>
        </div>
        <p class="o-cust"><strong>${esc(o.customer.name)}</strong>, <span class="nowrap">${esc(phone)}</span>
          <span class="muted">${esc(o.customer.address)}</span>
          ${o.customer.note ? `<span class="muted">Note: ${esc(o.customer.note)}</span>` : ''}</p>
        <ul class="o-items">${o.items.map((it) => `<li><span>${esc(it.name)}${it.size ? ` (${esc(it.size)})` : ''} x ${it.qty}</span><span>Rs ${rs((it.price || 0) * it.qty)}</span></li>`).join('')}
          <li class="o-total"><span>Total</span><span>Rs ${rs(o.total)}</span></li></ul>
        <div class="o-act">
          <a class="btn btn-green" href="https://wa.me/${esc(waNumber(phone))}?text=${encodeURIComponent(confirmMsg)}" target="_blank" rel="noopener">${icon('whatsapp')}WhatsApp</a>
          <a class="btn btn-line" href="tel:${esc(phone.replace(/[^\d+]/g, ''))}">Call</a>
          <button class="link-btn danger" type="button" data-delorder="${esc(o.id)}">Delete</button>
        </div>
      </li>`;
    }).join('');
  }
  $('#oList').addEventListener('change', async (e) => {
    const id = e.target.dataset.status;
    if (!id) return;
    const o = orders.find((x) => x.id === id);
    const before = o.status;
    try {
      const saved = await api('/api/admin/orders/' + id, { method: 'PATCH', body: { status: e.target.value } });
      Object.assign(o, saved);
      renderOrders();
      $(`#oList [data-status="${id}"]`).focus();
      toast(`Order ${id}: ${STATUS[saved.status]}`, () => api('/api/admin/orders/' + id, { method: 'PATCH', body: { status: before } }).then((s) => { Object.assign(o, s); renderOrders(); }).catch((x) => toast(x.message)));
    } catch (x) { e.target.value = before; toast(x.message); }
  });
  $('#oList').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-delorder]');
    if (!b || !confirm(`Delete order ${b.dataset.delorder}? Use this only for test or spam orders. It cannot be undone.`)) return;
    try {
      await api('/api/admin/orders/' + b.dataset.delorder, { method: 'DELETE' });
      orders = orders.filter((o) => o.id !== b.dataset.delorder);
      renderOrders();
      toast('Order deleted.');
    } catch (x) { toast(x.message); }
  });

  // ---------- shop details ----------
  const S_FIELDS = ['name', 'nameUrdu', 'email', 'address', 'city', 'hours', 'payment', 'deliveryNote'];
  let cats = [];
  let sSnapshot = '';
  const sValues = () => {
    const f = $('#sForm');
    return JSON.stringify({ ...Object.fromEntries([...S_FIELDS, 'whatsapp'].map((k) => [k, f[k].value])), categories: cats.filter((c) => c.name.trim()) });
  };
  function fillSettings() {
    const f = $('#sForm');
    S_FIELDS.forEach((k) => { f[k].value = store[k] || ''; });
    f.whatsapp.value = store.whatsapp ? '0' + String(store.whatsapp).replace(/^92/, '') : '';
    cats = (store.categories || []).map((c) => ({ ...c }));
    renderCatsEdit();
    $('#sErr').hidden = true;
    sSnapshot = sValues();
  }
  async function leaveSettings() {
    if (tab !== 'settings' || !sSnapshot || sValues() === sSnapshot) return true;
    return confirm('Your shop details changes are not saved. Leave without saving?');
  }
  function renderCatsEdit() {
    const counts = {};
    products.forEach((p) => { counts[p.category] = (counts[p.category] || 0) + 1; });
    $('#catList').innerHTML = cats.map((c, i) => `
      <li>
        <input value="${esc(c.name)}" data-cat="${i}" aria-label="Category name" placeholder="Category name" maxlength="40">
        <small>${counts[c.id] ? counts[c.id] + ' product' + (counts[c.id] === 1 ? '' : 's') : 'Empty'}</small>
        ${counts[c.id] ? '' : `<button class="x" type="button" data-rmcat="${i}" aria-label="Remove category ${esc(c.name || 'new')}">${icon('close')}</button>`}
      </li>`).join('');
  }
  $('#catList').addEventListener('input', (e) => { const i = e.target.dataset.cat; if (i != null) cats[i].name = e.target.value; });
  $('#catList').addEventListener('click', (e) => {
    const b = e.target.closest('[data-rmcat]');
    if (b) { cats.splice(Number(b.dataset.rmcat), 1); renderCatsEdit(); $('#addCat').focus(); }
  });
  $('#addCat').addEventListener('click', () => { cats.push({ id: '', name: '' }); renderCatsEdit(); $('#catList li:last-child input').focus(); });
  $('#sForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = $('#sErr');
    err.hidden = true;
    const btn = e.target.querySelector('[type=submit]');
    btn.disabled = true;
    try {
      store = await api('/api/admin/store', { method: 'PUT', body: JSON.parse(sValues()) });
      fillSettings();
      applyName();
      toast('Shop details saved. The shop shows them now.');
    } catch (x) { err.textContent = x.message; err.hidden = false; }
    btn.disabled = false;
  });

  $('#pwForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = $('#pwErr');
    err.hidden = true;
    const f = e.target;
    if (!f.current.value) { err.textContent = 'Enter your current password.'; err.hidden = false; f.current.focus(); return; }
    if (f.next.value.length < 8) { err.textContent = 'The new password needs at least 8 characters.'; err.hidden = false; f.next.focus(); return; }
    try {
      await api('/api/admin/password', { method: 'POST', body: { current: f.current.value, next: f.next.value } });
      f.reset();
      toast('Password changed. Other phones and computers are logged out.');
    } catch (x) { err.textContent = x.message; err.hidden = false; }
  });

  function applyName() {
    document.querySelectorAll('.shop-name').forEach((el) => { el.textContent = store.name || 'Shop'; });
    document.title = `${store.name || 'Shop'} admin`;
  }

  // ---------- start ----------
  async function start() {
    const me = await api('/api/admin/me').catch(() => ({ admin: false, enabled: true }));
    if (!me.admin) {
      fetch('/api/store').then((r) => r.json()).then((s) => { store = s; applyName(); }).catch(() => {});
      $('#loginOff').hidden = me.enabled !== false;
      $('#loginForm [type=submit]').disabled = me.enabled === false;
      return showLogin();
    }
    ({ store, products } = await api('/api/admin/data'));
    applyName();
    $('#login').hidden = true;
    $('#app').hidden = false;
    renderProducts();
    loadOrders(true);
    startPolling();
  }
  window.addEventListener('beforeunload', (e) => {
    if ((sheet.open && dirty()) || (tab === 'settings' && sSnapshot && sValues() !== sSnapshot)) { e.preventDefault(); e.returnValue = ''; }
  });
  start();
})();
