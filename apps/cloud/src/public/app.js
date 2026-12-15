'use strict';
// All text is inserted with textContent (never innerHTML) so data from the PC can never run as script.
const app = document.getElementById('app');
const whoEl = document.getElementById('who');
const logoutBtn = document.getElementById('logout');

function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid != null) el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  return el;
}
const money = (paise) => '₹' + (Number(paise) / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const when = (iso) => (iso ? new Date(iso).toLocaleString() : 'never');

async function api(path, method = 'GET', body) {
  const res = await fetch(path, {
    method, credentials: 'same-origin',
    headers: body ? { 'content-type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = {};
  try { data = await res.json(); } catch (e) { /* no body */ }
  if (!res.ok) { const err = new Error(data.message || ('Error ' + res.status)); err.status = res.status; throw err; }
  return data;
}

function field(label, id, type = 'text', value = '') {
  return [h('label', { for: id }, label), h('input', { id, type, value, autocomplete: type === 'password' ? 'current-password' : 'off' })];
}
const val = (id) => document.getElementById(id).value;

function showLogin(message) {
  whoEl.textContent = ''; logoutBtn.hidden = true;
  const err = h('div', { class: 'err' }, message || '');
  app.replaceChildren(
    h('div', { class: 'card' }, h('h2', null, 'Owner login'),
      ...field('Username', 'u'), ...field('Password', 'p', 'password'),
      h('p', null, h('button', { onclick: async () => {
        try { await api('/api/owner/login', 'POST', { username: val('u'), password: val('p') }); start(); }
        catch (e) { err.textContent = e.message; }
      } }, 'Log in')), err,
      h('p', { class: 'muted' }, 'First time? ', h('a', { href: '#', onclick: (e) => { e.preventDefault(); showSetup(); } }, 'Set up a new restaurant'))));
}

function showSetup() {
  const out = h('div', { class: 'err' });
  app.replaceChildren(h('div', { class: 'card' }, h('h2', null, 'Set up a restaurant'),
    h('p', { class: 'muted' }, 'The setup key is the SETUP_KEY value shown in your Render dashboard (Environment tab). Choose your own owner username and password.'),
    ...field('Setup key', 'sk', 'password'), ...field('Restaurant name', 'rn'),
    ...field('Owner username', 'su'), ...field('Owner password (10+ characters)', 'sp', 'password'),
    h('p', null, h('button', { onclick: async () => {
      try {
        await api('/api/setup/restaurant', 'POST', { setupKey: val('sk'), restaurantName: val('rn'), username: val('su'), password: val('sp') });
        showLogin('Restaurant created. Please log in.');
      } catch (e) { out.textContent = e.message; }
    } }, 'Create'), ' ', h('button', { class: 'secondary', onclick: () => showLogin() }, 'Back')), out));
}

let tab = 'today';
async function start() {
  try { const me = await api('/api/owner/me'); whoEl.textContent = me.restaurantName; logoutBtn.hidden = false; render(); }
  catch (e) { showLogin(); }
}

function tabs() {
  return h('div', { class: 'tabs' }, ...[['today', 'Today'], ['menu', 'Menu & prices'], ['devices', 'Billing PCs'], ['problems', 'Problems']]
    .map(([k, t]) => h('button', { class: k === tab ? '' : 'secondary', onclick: () => { tab = k; render(); } }, t)));
}

async function render() {
  const content = h('div', null, 'Loading…');
  app.replaceChildren(tabs(), content);
  try {
    const view = { today: viewToday, menu: viewMenu, devices: viewDevices, problems: viewProblems }[tab];
    content.replaceChildren(await view());
  } catch (e) { if (e.status === 401) showLogin('Please log in again.'); else content.replaceChildren(h('div', { class: 'err' }, e.message)); }
}

function freshness(s) {
  const last = s.devices.map((d) => d.lastExchangeAt).filter(Boolean).sort().pop();
  if (!last) return h('div', { class: 'banner bad' }, 'No billing PC has sent data yet. Nothing below is live.');
  const mins = Math.round((Date.parse(s.serverTime) - Date.parse(last)) / 60000);
  const pend = s.devices.reduce((n, d) => n + (d.pendingOnPc || 0), 0);
  const age = mins < 1 ? 'less than a minute ago' : mins < 120 ? mins + ' minutes ago' : Math.round(mins / 60) + ' hours ago';
  const cls = mins <= 30 ? 'ok' : mins <= 360 ? 'warn' : 'bad';
  const note = cls === 'ok' ? '' : ' These numbers may be OLD: the billing PC has not reported recently (PC off, no internet, or sync paused).';
  return h('div', { class: 'banner ' + cls }, 'Last update from the billing PC: ' + age + ' (' + when(last) + ').' + (pend ? ' ' + pend + ' record(s) were still waiting on the PC.' : '') + note);
}

async function viewToday() {
  const s = await api('/api/owner/summary' + (window.__date ? '?date=' + window.__date : ''));
  const dateIn = h('input', { type: 'date', value: s.date, style: 'max-width:200px' });
  dateIn.addEventListener('change', () => { window.__date = dateIn.value; render(); });
  return h('div', null, freshness(s),
    h('div', { class: 'card' }, h('h2', null, 'Day'), dateIn, h('span', { class: 'muted' }, ' ' + s.timezone)),
    h('div', { class: 'grid' },
      h('div', { class: 'card' }, h('div', { class: 'muted' }, 'Billed (not voided)'), h('div', { class: 'stat' }, money(s.sales.billedTotal)), h('div', { class: 'muted' }, s.sales.billCount + ' bills')),
      h('div', { class: 'card' }, h('div', { class: 'muted' }, 'Payments confirmed'), h('div', { class: 'stat' }, money(s.payments.confirmedTotal))),
      h('div', { class: 'card' }, h('div', { class: 'muted' }, 'Payments waiting for confirmation'), h('div', { class: 'stat' }, money(s.payments.pendingTotal))),
      h('div', { class: 'card' }, h('div', { class: 'muted' }, 'Voided bills'), h('div', { class: 'stat' }, String(s.sales.voidedCount)), h('div', { class: 'muted' }, money(s.sales.voidedTotal)))),
    h('div', { class: 'card' }, h('h2', null, 'Payments by method'),
      table(['Method', 'Status', 'On voided bill', 'Count', 'Amount'], s.payments.rows.map((p) => [p.method, p.status, p.billVoided ? 'yes' : '', p.count, money(p.total)]), [3, 4])),
    h('div', { class: 'card' }, h('h2', null, 'Bills'),
      table(['Time', 'Bill no.', 'Table', 'Status', 'Total', 'Paid'], s.bills.map((b) => [when(b.created_at), b.bill_number, b.table_name || '', b.status, money(b.grand_total), money(b.paid)]), [4, 5])));
}

function table(head, rows, numCols = []) {
  return h('table', null, h('thead', null, h('tr', null, head.map((t, i) => h('th', { class: numCols.includes(i) ? 'num' : '' }, t)))),
    h('tbody', null, rows.length ? rows.map((r) => h('tr', null, r.map((c, i) => h('td', { class: numCols.includes(i) ? 'num' : '' }, c)))) : h('tr', null, h('td', { colspan: head.length, class: 'muted' }, 'Nothing yet'))));
}

async function viewMenu() {
  const [m, changes] = await Promise.all([api('/api/owner/menu'), api('/api/owner/config')]);
  const msg = h('div', { class: 'err' });
  const send = async (entity, entityId, patch) => { try { await api('/api/owner/config', 'POST', { entity, entityId, patch }); render(); } catch (e) { msg.textContent = e.message; } };
  const rows = m.items.map((it) => {
    const price = h('input', { type: 'number', step: '0.01', min: '0', value: (Number(it.base_price) / 100).toFixed(2), style: 'width:110px' });
    return h('tr', null, h('td', null, it.name), h('td', null, price),
      h('td', null, h('button', { onclick: () => send('menu_item', it.id, { base_price: Math.round(parseFloat(price.value) * 100) }) }, 'Change price'), ' ',
        h('button', { class: 'secondary', onclick: () => send('menu_item', it.id, { is_available: !it.is_available }) }, it.is_available ? 'Mark sold out' : 'Mark available')));
  });
  return h('div', null,
    h('div', { class: 'card' }, h('p', { class: 'muted' },
      'Changes are sent to the billing PC at its next sync (it checks in every few minutes). Old bills are never changed. If someone edits the same item on the PC first, the PC version is kept and the change shows as "rejected" below.')),
    h('div', { class: 'card' }, h('h2', null, 'Menu items'), msg,
      h('table', null, h('thead', null, h('tr', null, h('th', null, 'Item'), h('th', null, 'Price (₹)'), h('th', null, ''))), h('tbody', null, rows))),
    h('div', { class: 'card' }, h('h2', null, 'Recent changes'),
      table(['#', 'What', 'Status', 'Note', 'Sent'], changes.map((c) => [c.version, c.entity + ' ' + JSON.stringify(c.patch), c.status, c.reason || '', when(c.created_at)]))));
}

async function viewDevices() {
  const devs = await api('/api/owner/devices');
  const box = h('div');
  return h('div', null,
    h('div', { class: 'card' }, h('h2', null, 'Link a billing PC'),
      h('p', { class: 'muted' }, 'On the billing PC open Admin → Cloud Sync, type this site’s address and the code. The code works once and expires in 15 minutes.'),
      h('button', { onclick: async () => { const r = await api('/api/owner/pairing-codes', 'POST', {}); box.replaceChildren(h('div', { class: 'code' }, r.code), h('div', { class: 'muted' }, 'Expires ' + when(r.expiresAt))); } }, 'Make a pairing code'), box),
    h('div', { class: 'card' }, h('h2', null, 'Linked PCs'),
      h('table', null, h('thead', null, h('tr', null, ['Name', 'Linked', 'Last contact', 'Waiting on PC', ''].map((t) => h('th', null, t)))),
        h('tbody', null, devs.map((d) => h('tr', null, h('td', null, d.label || 'PC'), h('td', null, when(d.created_at)), h('td', null, when(d.last_exchange_at)),
          h('td', null, d.last_pending == null ? '' : d.last_pending),
          h('td', null, d.revoked_at ? 'Removed' : h('button', { class: 'danger', onclick: async () => { if (confirm('Remove this PC? It will stop syncing.')) { await api('/api/owner/devices/' + d.id + '/revoke', 'POST', {}); render(); } } }, 'Remove'))))))));
}

async function viewProblems() {
  const c = await api('/api/owner/conflicts');
  return h('div', { class: 'card' }, h('h2', null, 'Records the cloud refused'),
    h('p', { class: 'muted' }, 'The cloud never overwrites a finalized bill or confirmed payment. If the PC sent a changed copy, it is listed here and the original is kept.'),
    table(['When', 'Type', 'Id', 'Reason'], c.map((x) => [when(x.detected_at), x.entity_type, x.entity_id, x.reason])));
}

logoutBtn.addEventListener('click', async () => { try { await api('/api/owner/logout', 'POST', {}); } catch (e) { /* ignore */ } showLogin(); });
start();
