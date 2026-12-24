import { GROUPS, canMark, classify, inheritsOther, isAmbiguous, laterParts, questions, ruleKey, summary } from './classify.js';
import { parseAmount, read, guess, toTx, decode } from './parse.js';
import { alreadyAdded, byDue, days, dueText, guessKind, imported, isCardBill, parseBill } from './bills.js';
import * as sync from './sync.js';
import * as vault from './vault.js';

// Endereço publicado: é para onde o QR code leva o outro aparelho.
const PUBLISHED = 'https://lhtsclaude.github.io/financas/';

const $ = id => document.getElementById(id);
const root = $('root'), dlg = $('dlg');
const brl = c => (c / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const today = () => new Date().toLocaleDateString('sv');
const dm = d => d.slice(8) + '/' + d.slice(5, 7);
const monthName = r => new Date(r + '-15T12:00').toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' });
const shift = (r, n) => { const [y, m] = r.split('-').map(Number); return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7); };

// Todo texto entra como nó de texto, nunca como HTML: descrições de extrato não são confiáveis.
function h(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null) continue;
    if (k in e && !k.startsWith('aria')) e[k] = v; else e.setAttribute(k, v);
  }
  e.append(...kids.flat().filter(x => x != null && x !== false));
  return e;
}
// Traços dos ícones, em uma grade de 24. SVG exige namespace próprio, que h() não usa.
const ICONS = {
  prev: 'M15 5l-7 7 7 7', next: 'M9 5l7 7-7 7', close: 'M6 6l12 12M18 6L6 18', plus: 'M12 5v14M5 12h14',
  file: 'M12 15V4M7.5 8.5L12 4l4.5 4.5M4 15v3a2 2 0 002 2h12a2 2 0 002-2v-3',
  lock: 'M8 11V8a4 4 0 018 0v3M6 11h12a1 1 0 011 1v7a1 1 0 01-1 1H6a1 1 0 01-1-1v-7a1 1 0 011-1z',
  person: 'M12 12a4 4 0 100-8 4 4 0 000 8zM5 20c0-3.5 3-5.5 7-5.5s7 2 7 5.5',
  devices: 'M10 18H4a1 1 0 01-1-1V6a1 1 0 011-1h14a1 1 0 011 1v1M15 10h5a1 1 0 011 1v8a1 1 0 01-1 1h-5a1 1 0 01-1-1v-8a1 1 0 011-1z',
};
function icon(name) {
  const ns = 'http://www.w3.org/2000/svg', s = document.createElementNS(ns, 'svg'), p = document.createElementNS(ns, 'path');
  for (const [k, v] of [['viewBox', '0 0 24 24'], ['class', 'icon'], ['aria-hidden', 'true']]) s.setAttribute(k, v);
  p.setAttribute('d', ICONS[name]); s.append(p);
  return s;
}
const bar = part => { const f = h('span', { className: 'fill' }); f.style.width = Math.min(100, Math.max(0, part * 100)) + '%'; return h('span', { className: 'track' }, f); };
const field = (text, input) => h('label', {}, h('span', {}, text), input);
let toastTimer;
function toast(msg) {
  const t = $('toast');
  t.textContent = msg; t.hidePopover?.();
  if (msg) t.showPopover?.(); // por cima da janela aberta
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.textContent = ''; t.hidePopover?.(); }, 6000);
}

let state, key, rev, ref = today().slice(0, 7), filter = null, skip = 0, queue = Promise.resolve();

// Grava antes de mostrar: se a gravação falhar, a tela continua com o que está salvo.
function commit(change, msg, fromSync) {
  const job = queue.then(async () => {
    const next = structuredClone(state);
    change(next);
    const rec = await vault.seal(key, next, rev + 1);
    await vault.save(rec, rev);
    state = next; rev = rec.rev;
    render();
    if (msg) toast(msg);
    if (!fromSync) scheduleSync();
    return true;
  });
  queue = job.catch(e => { toast('Não foi salvo. ' + e.message); });
  return queue;
}

/* ---------- Sincronização ---------- */
let syncText = '', syncTimer, running = null;
function setSync(t) { syncText = t; const e = $('sync'); if (e) e.textContent = t; }
function scheduleSync(ms = 1500) {
  if (!state?.sync) return;
  setSync('Sincronizando…'); clearTimeout(syncTimer); syncTimer = setTimeout(syncNow, ms);
}
function syncNow() {
  if (!state?.sync) return Promise.resolve();
  clearTimeout(syncTimer);
  return running ??= syncOnce().then(
    () => setSync('Sincronizado às ' + new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })),
    e => setSync(e.message)).finally(() => {
    running = null;
    if (state.sync && syncText.startsWith('Sincronizado') && !(state.sync.base && sync.equal(state, state.sync.base))) scheduleSync();
  });
}
async function syncOnce() {
  for (let i = 0; i < 5; i++) {
    const cfg = state.sync, snap = sync.shared(state), got = await sync.pull(cfg);
    const remote = got && await sync.readRemote(key, got.rec), merged = sync.merge(cfg.base, snap, remote);
    if (!remote || !sync.equal(merged, remote)) {
      try { await sync.push(cfg, key, merged, got?.sha); }
      catch (e) { if (e.code !== 'conflict') throw e; await new Promise(r => setTimeout(r, 300 + Math.random() * 700 * (i + 1))); continue; }
    }
    // Só depois do envio confirmado a versão vira a base comum. O que mudou aqui nesse meio tempo é mantido.
    if (!sync.equal(merged, snap) || !cfg.base || !sync.equal(merged, cfg.base)) {
      const ok = await commit(s => {
        if (s.sync?.repo !== cfg.repo) return;
        Object.assign(s, sync.merge(snap, sync.shared(s), merged)); s.sync.base = merged;
      }, null, true);
      if (!ok) throw new Error('Não consegui salvar os dados sincronizados neste aparelho.');
    }
    return;
  }
  throw new Error('Outro aparelho está sincronizando. Tento de novo em instantes.');
}
addEventListener('online', syncNow);
document.addEventListener('visibilitychange', syncNow); // ao voltar, busca; ao sair, envia
setInterval(() => { if (!document.hidden) syncNow(); }, 60_000);

// k: chave vinda do código do outro aparelho. pw: senha da sincronização, quando não há código.
async function connect(cfg, { k, pw } = {}) {
  await sync.checkRepo(cfg);
  const got = await sync.pull(cfg);
  let use = k ?? key, data = null;
  if (got) {
    if (!k && got.rec.salt !== key.salt) {
      if (!pw) throw Object.assign(new Error('Já existem dados neste repositório. Digite a senha usada neles.'), { code: 'password' });
      use = (await vault.decrypt(got.rec, pw)).k;
    }
    data = await sync.readRemote(use, got.rec);
  }
  const salt = key?.salt;
  const link = s => {
    // Trocou a chave ou reconectou: a base comum continua valendo. Sem ela, edições se perderiam e excluídos voltariam.
    const was = s.sync ?? s.past, base = was?.repo.toLowerCase() === cfg.repo.toLowerCase() && salt === use.salt ? was.base : null;
    Object.assign(s, sync.merge(base, sync.shared(s), data)); s.sync = { ...cfg, base: data }; delete s.past;
  };
  if (state) {
    const old = key;
    await queue; key = use;
    if (!await commit(link, null, true)) { key = old; throw new Error('Não consegui salvar neste aparelho.'); }
  } else {
    const fresh = emptyState(); link(fresh);
    await vault.save(await vault.seal(use, fresh, 1), 0);
    state = fresh; key = use; rev = 1; opened();
  }
  await syncNow();
}

/* ---------- Entrada ---------- */
const emptyState = () => ({ v: 1, tx: [], rules: {}, groups: [], bills: [], lastBackup: null });
// Código recebido pelo QR code; sai da barra de endereço assim que é lido.
let invite = /^#c=/.test(location.hash) ? location.hash : '';
if (invite) history.replaceState(null, '', location.pathname);

function opened() {
  state.bills ??= []; // cofres antigos não tinham contas a pagar
  navigator.storage?.persist?.();
  ref = state.tx.map(t => t.ref).sort().at(-1) ?? ref;
  watchIdle(); render(); scheduleSync(0);
  if (invite && !state.sync) joinDialog();
}

async function start() {
  if (!globalThis.crypto?.subtle || !globalThis.indexedDB) {
    root.append(h('p', { className: 'err' }, 'Abra o Finanças por HTTPS ou pelo iniciador neste computador. Sem isso, o navegador não permite criptografar seus dados.'));
    return;
  }
  const rec = await vault.load();
  const err = h('p', { className: 'err', role: 'alert' });
  const pw = h('input', { type: 'password', required: true, minLength: rec ? 1 : 10, autocomplete: rec ? 'current-password' : 'new-password' });
  const pw2 = h('input', { type: 'password', required: true, autocomplete: 'new-password' });
  const go = h('button', { className: 'main' }, rec ? 'Abrir' : 'Criar cofre');
  const submit = async e => {
    e.preventDefault(); err.textContent = '';
    if (!rec && pw.value !== pw2.value) { err.textContent = 'As duas senhas são diferentes.'; return; }
    go.disabled = true;
    try {
      if (rec) { const r = await vault.unseal(rec, pw.value); state = r.state; key = r.k; rev = rec.rev; }
      else {
        state = emptyState(); key = await vault.newKey(pw.value);
        await vault.save(await vault.seal(key, state, 1), 0); rev = 1;
      }
      opened();
    } catch (x) { err.textContent = x.message; go.disabled = false; pw.select(); }
  };
  root.replaceChildren(h('div', { className: 'lock' }, h('div', { className: 'stack' },
    h('img', { src: 'icon-192.png', alt: '' }),
    h('h1', {}, rec ? 'Suas finanças estão trancadas' : 'Crie a senha do seu cofre'),
    !rec && h('p', {}, 'Ela criptografa tudo neste aparelho. Ninguém consegue recuperá-la, então guarde em um lugar seguro.'),
    h('form', { onsubmit: submit }, field(rec ? 'Senha' : 'Senha com 10 caracteres ou mais', pw), !rec && field('Repita a senha', pw2), err, go),
    !rec && h('button', { className: 'line', onclick: joinDialog }, 'Já uso em outro aparelho'),
    h('button', { className: 'line', onclick: restoreDialog }, 'Restaurar backup'),
    rec && h('button', { className: 'bad', onclick: eraseAll }, 'Esqueci a senha: apagar tudo'))));
  if (invite && !rec) joinDialog(); else pw.focus();
}

let last = Date.now();
function watchIdle() {
  const check = () => { if (Date.now() - last > 5 * 60_000) lock(); };
  for (const e of ['pointerdown', 'keydown', 'wheel', 'touchmove']) addEventListener(e, () => { check(); last = Date.now(); }, { passive: true });
  document.addEventListener('visibilitychange', check);
  setInterval(check, 15_000);
  last = Date.now();
}
const lock = () => queue.then(() => state?.sync && Promise.race([syncNow(), new Promise(r => setTimeout(r, 3000))])).then(() => location.reload()); // recarregar descarta chave e dados da memória

/* ---------- Tela do mês ---------- */
const OTHERS = '@outras'; // filtro; nunca é id de grupo
const groups = () => [...GROUPS.slice(0, -2), ...state.groups, ...GROUPS.slice(-2)];
const groupName = id => (id ? groups().find(g => g[0] === id)?.[1] ?? 'Diversos' : 'Sem grupo');

// Um gasto não pode ser "dinheiro que entrou": viraria entrada negativa.
const groupsFor = cents => groups().filter(g => cents < 0 || g[0] !== 'receita');

function groupSelect(value, props = {}, list = groups()) {
  const s = h('select', props, !value && h('option', { value: '' }, 'Sem grupo'), list.map(([id, n]) => h('option', { value: id }, n)));
  s.value = value ?? '';
  return s;
}

function render() {
  const s = summary(state.tx, ref), prev = summary(state.tx, shift(ref, -1));
  const inMonth = state.tx.filter(t => t.ref === ref);
  const theirs = inMonth.filter(t => t.other && canMark(t));
  if (filter != null && !(filter === OTHERS ? theirs.length : s.groups.some(g => g[0] === filter))) filter = null;
  const shown = (filter === OTHERS ? theirs : inMonth.filter(t => filter == null || (!t.other && (t.cat ?? '') === filter && (t.cat || t.cents > 0)))).sort((a, b) => b.date.localeCompare(a.date));
  const max = Math.max(1, ...s.groups.map(g => g[1]));
  const diff = s.total - prev.total;
  const asks = questions(state.tx);
  const stale = !state.sync && state.tx.length && (!state.lastBackup || Date.now() - Date.parse(state.lastBackup) > 30 * 864e5);

  // Dados vindos de outro aparelho não apagam o que está sendo digitado.
  const typing = root.querySelector('.ask input'), draft = typing && { q: typing.dataset.q, v: typing.value, on: document.activeElement === typing };
  root.replaceChildren(
    h('div', { className: 'band' },
      h('header', {},
        h('div', { className: 'row nav' },
          h('button', { 'aria-label': 'Mês anterior', onclick: () => { ref = shift(ref, -1); render(); } }, icon('prev')),
          h('span', { className: 'month', 'aria-live': 'polite' }, monthName(ref)),
          h('button', { 'aria-label': 'Próximo mês', onclick: () => { ref = shift(ref, 1); render(); } }, icon('next'))),
        h('div', { className: 'row' },
          h('div', { className: 'row actions' },
            h('button', { className: 'main', onclick: pickFile }, icon('file'), h('span', {}, 'Importar', h('span', { className: 'more' }, ' extrato ou print'))),
            h('button', { className: 'line', onclick: () => addDialog() }, icon('plus'), 'Adicionar gasto')),
          h('div', { className: 'row extra' },
            h('button', { title: 'Aparelhos', onclick: dataDialog }, icon('devices'), h('span', {}, 'Aparelhos')),
            h('button', { title: 'Bloquear', onclick: lock }, icon('lock'), h('span', {}, 'Bloquear')))),
        state.sync && h('p', { id: 'sync', className: 'soft', role: 'status' }, syncText)),
      h('section', { className: 'hero' },
        h('div', {},
          h('h2', { className: 'soft' }, 'Gastos do mês'),
          h('p', { className: 'total num' }, brl(s.total)),
          theirs.length > 0 && h('p', {}, h('button', { className: 'others', 'aria-pressed': String(filter === OTHERS), onclick: () => { filter = filter === OTHERS ? null : OTHERS; render(); } },
            h('span', { className: 'num' }, `+ ${brl(s.others)}`), ' de outras pessoas'), ' ', h('span', { className: 'soft num' }, `total ${brl(s.total + s.others)}`)),
          prev.total > 0 && inMonth.length > 0 && h('p', {}, diff === 0 ? 'Igual ao mês anterior' : `${brl(Math.abs(diff))} a ${diff > 0 ? 'mais' : 'menos'} que em ${monthName(shift(ref, -1)).split(' ')[0]}`)),
        s.income > 0 && h('div', { className: 'used' }, bar(s.total / s.income), h('p', {}, `Entraram ${brl(s.income)}. Saldo do mês${theirs.length ? ', só com os seus gastos' : ''}: `, h('span', { className: 'num' }, brl(s.income - s.total)))))),
    h('div', { className: 'cols' },
      h('section', { className: 'groups' },
        s.groups.length > 0 && h('h2', {}, 'Gastos por grupo'),
        s.groups.length > 0 && h('ul', { className: 'bars' }, s.groups.map(([id, v]) =>
          h('li', {}, h('button', { 'aria-pressed': String(filter === id), onclick: () => { filter = filter === id ? null : id; render(); } },
            h('span', {}, groupName(id)), h('span', { className: 'num' }, brl(v)),
            h('span', { className: 'num pct' }, s.total > 0 ? Math.round(v / s.total * 100) + '%' : ''), bar(v / max))))),
        !inMonth.length && h('p', { className: 'soft' }, 'Nada neste mês. Importe um extrato em PDF, CSV ou OFX, um print, ou adicione um gasto.'),
        stale ? h('p', { className: 'soft warn' }, state.lastBackup ? `Último backup em ${dm(state.lastBackup)}. Vale fazer outro.` : 'Você ainda não fez backup. Se o navegador limpar os dados, eles se perdem.') : null),
      h('div', { className: 'side' }, billsCard(), asks.length > 0 && askCard(asks)),
      shown.length > 0 && h('section', { className: 'list' },
        h('div', { className: 'row between' }, h('h2', {}, filter == null ? 'Lançamentos' : filter === OTHERS ? 'Lançamentos de outras pessoas' : `Lançamentos em ${groupName(filter)}`),
          filter != null && h('button', { className: 'line', onclick: () => { filter = null; render(); } }, 'Mostrar todos')),
        shown.map(txRow))));
  const now = root.querySelector('.ask input');
  if (draft && now?.dataset.q === draft.q) { now.value = draft.v; now.oninput(); if (draft.on) now.focus(); }
}

const markButton = (t, on, onclick) => h('button', { type: 'button', className: 'mark', 'aria-pressed': String(on), 'aria-label': `${t.desc} é gasto de outra pessoa`, title: on ? 'De outra pessoa. Toque para desmarcar' : 'Marcar como gasto de outra pessoa', onclick }, icon('person'));

function mark(t) {
  const on = !t.other, ids = new Set([t, ...laterParts(t, state.tx)].map(x => x.id)), more = ids.size - 1;
  commit(s => { for (const x of s.tx) if (ids.has(x.id)) { if (on) x.other = true; else delete x.other; } },
    (on ? 'Marcado como gasto de outra pessoa.' : 'Voltou para os seus gastos.') + (more ? ` Vale também para ${more} ${more > 1 ? 'parcelas seguintes' : 'parcela seguinte'}.` : ''));
}

function txRow(t) {
  return h('div', { className: 'tx' + (t.other ? ' theirs' : '') },
    h('span', { className: 'num soft date' }, dm(t.date)),
    h('span', { className: 'd' }, t.desc, t.note && h('span', { className: 'soft' }, ` (${t.note})`), t.other && h('span', { className: 'soft' }, ' · de outra pessoa')),
    h('div', { className: 'g' }, h('label', {}, groupSelect(t.cat, { className: t.cat ? '' : 'none', 'aria-label': `Grupo de ${t.desc}`, onchange: e => regroup(t, e.target.value) }, groupsFor(t.cents))), (t.other || canMark(t)) && markButton(t, !!t.other, () => mark(t))),
    h('span', { className: 'num v' + (t.cents < 0 ? ' in' : '') }, (t.cents < 0 ? '+ ' : '') + brl(Math.abs(t.cents))),
    h('button', { className: 'x', 'aria-label': `Excluir ${t.desc}`, title: 'Excluir', onclick: () => confirm(`Excluir "${t.desc}" de ${brl(Math.abs(t.cents))}?${t.bill ? ' Ela volta para as contas a pagar.' : ''}`) && commit(s => {
      s.tx = s.tx.filter(x => x.id !== t.id);
      if (t.bill) s.bills.push(t.bill);
    }, t.bill ? 'Pagamento desfeito.' : 'Lançamento excluído.') }, icon('close')));
}

/* ---------- Contas a pagar ---------- */
function billsCard() {
  const now = today(), list = byDue(state.bills);
  const sum = f => list.filter(b => f(days(now, b.due))).reduce((a, b) => a + b.cents, 0);
  const late = sum(n => n < 0), soon = sum(n => n >= 0 && n <= 7);
  return h('section', { className: 'bills' },
    h('div', { className: 'row between' }, h('h2', {}, 'Contas a pagar'), h('button', { className: 'line', onclick: () => billDialog() }, 'Adicionar conta')),
    !list.length ? h('p', { className: 'soft' }, 'Nenhuma conta em aberto.')
      : h('p', {}, late > 0 && h('span', { className: 'err' }, `${brl(late)} em atraso. `), soon > 0 ? `${brl(soon)} vencem até daqui a 7 dias.` : 'Nada vence nos próximos 7 dias.'),
    h('ul', {}, list.map(b => h('li', {},
      h('span', { className: 'day' + (b.due < now ? ' late' : b.due === now ? ' today' : ''), 'aria-hidden': 'true' },
        h('b', {}, b.due.slice(8)), new Date(b.due + 'T12:00').toLocaleDateString('pt-BR', { month: 'short' }).replace('.', '')),
      h('button', { className: 'open', 'aria-label': `Editar ${b.desc}`, onclick: () => billDialog(b) },
        h('span', {}, b.desc), h('span', { className: 'num' }, brl(b.cents)),
        h('span', { className: days(now, b.due) < 0 ? 'err' : 'soft' }, dueText(b.due, now))),
      h('button', { className: 'line', 'aria-label': `Marcar ${b.desc} como paga`, onclick: () => pay(b) }, 'Paguei')))));
}

function pay(b) {
  const hit = b.cat ? { cat: b.cat } : classify({ desc: b.desc, src: 'manual', cents: b.cents }, state.rules), id = 'pay:' + b.id, date = today(); // id fixo: pagar em dois aparelhos conta uma vez
  const t = { id, key: id, src: 'manual', inst: null, date, ref: date.slice(0, 7), desc: b.desc, cents: b.cents, cat: hit?.cat ?? null, note: hit?.note, bill: b };
  const twin = imported(t, state.tx);
  if (twin && confirm(`O extrato já tem "${twin.desc}", ${brl(b.cents)} em ${dm(twin.date)}. É o pagamento desta conta?\n\nOK: sim, não somar de novo.\nCancelar: não, é outro gasto.`)) {
    commit(s => { s.bills = s.bills.filter(x => x.id !== b.id); const x = s.tx.find(y => y.id === twin.id); x.cat ??= t.cat; x.note ??= b.desc; }, 'Conta paga. Já estava nos seus lançamentos.');
    return;
  }
  commit(s => { s.bills = s.bills.filter(x => x.id !== b.id); s.tx.push(t); }, t.cat === 'ignorar' ? 'Conta paga. Não entra nos gastos.' : `Conta paga. Entrou nos gastos de ${monthName(t.ref)}.`);
}

const moneyInput = cents => h('input', { required: true, inputMode: 'decimal', placeholder: '0,00', autocomplete: 'off', value: cents ? (cents / 100).toFixed(2).replace('.', ',') : '' });

// b com id: conta existente. Sem id: dados lidos de um print, para conferir.
function billDialog(b = {}, src) {
  const desc = h('input', { required: true, maxLength: 120, autocomplete: 'off', value: b.desc ?? '' }), value = moneyInput(b.cents);
  const due = h('input', { type: 'date', required: true, value: b.due ?? '' }), err = h('p', { className: 'err', role: 'alert' });
  const cat = groupSelect(b.cat ?? (b.card ? 'ignorar' : null), {}, groupsFor(1));
  if (!cat.value) cat.options[0].textContent = 'Descobrir pelo nome';
  const card = h('p', { className: 'soft' }), hint = () => { card.textContent = cat.value === 'ignorar' ? '"Não contar" evita somar duas vezes: as compras do cartão entram pela fatura importada.' : ''; };
  desc.onchange = () => { if (!cat.value && isCardBill(desc.value)) { cat.value = 'ignorar'; hint(); } };
  cat.onchange = hint; hint();
  openDialog(h('form', { onsubmit: async e => {
    e.preventDefault();
    const a = parseAmount(value.value), d = desc.value.trim();
    if (!a || a.cents <= 0 || !d) { err.textContent = 'Informe a descrição e um valor maior que zero, como 25,90.'; return; }
    const next = { id: b.id ?? crypto.randomUUID(), desc: d, cents: a.cents, due: due.value, cat: cat.value || null };
    if (await commit(s => { s.bills = [...s.bills.filter(x => x.id !== next.id), next]; }, 'Conta salva.')) close();
  } }, h('h2', {}, b.id ? 'Editar conta' : 'Conta a pagar'), kindSwitch(src, 'conta'),
    field('O que é', desc), h('div', { className: 'two' }, field('Valor em reais', value), field('Vencimento', due)), field('Grupo', cat), card, err,
    h('div', { className: 'row' }, h('button', { className: 'main' }, 'Salvar conta'), cancel(),
      b.id && h('button', { type: 'button', className: 'bad', onclick: async () => { if (confirm(`Excluir a conta "${b.desc}"?`) && await commit(s => { s.bills = s.bills.filter(x => x.id !== b.id); }, 'Conta excluída.')) close(); } }, 'Excluir conta'))));
}

// Corrigir o grupo também corrige a regra; casos ambíguos (Pix, marketplace) só se já houver uma.
function regroup(t, cat) {
  const k = ruleKey(t.desc, t.cents), learn = cat && (!isAmbiguous(t.desc) || state.rules[k]);
  commit(s => {
    s.tx.find(x => x.id === t.id).cat = cat || null;
    if (learn) s.rules[k] = { ...s.rules[k], cat };
  }, learn ? `Os próximos de "${t.desc}" também irão para ${groupName(cat)}.` : 'Grupo alterado só neste lançamento.');
}

function askCard(asks) {
  const { key: qkey, items } = asks[skip % asks.length], t = items[0], incoming = t.cents < 0;
  const sum = Math.abs(items.reduce((a, x) => a + x.cents, 0));
  const note = h('input', { maxLength: 120, autocomplete: 'off', placeholder: incoming ? 'Ex.: reembolso do almoço' : 'Ex.: presente de aniversário' });
  note.dataset.q = qkey;
  const remember = h('input', { type: 'checkbox', checked: !isAmbiguous(t.desc) });
  const answer = async (cat, extra) => {
    const ids = new Set(items.map(x => x.id)), n = note.value.trim() || undefined, keep = remember.checked, m = ruleKey(t.desc, t.cents);
    await commit(s => {
      if (extra) s.groups.push(extra);
      if (keep) s.rules[m] = { cat, note: n };
      for (const x of s.tx) if (ids.has(x.id) || (keep && !x.cat && ruleKey(x.desc, x.cents) === m)) { x.cat = cat; if (n) x.note = n; }
    });
    root.querySelector('.ask input')?.focus();
  };
  const chips = h('div', { className: 'row' },
    groupsFor(t.cents).map(([id, name]) => h('button', { type: 'button', value: id, onclick: () => answer(id) }, name)),
    h('button', { type: 'button', onclick: () => {
      const name = prompt('Nome do novo grupo')?.trim().slice(0, 40);
      if (!name) return;
      const same = groups().find(g => g[1].toLowerCase() === name.toLowerCase());
      const g = same ?? ['g:' + name.toLowerCase(), name]; // mesmo nome em dois aparelhos é o mesmo grupo
      answer(g[0], same ? undefined : g);
    } }, 'Novo grupo'));
  let hint = null;
  note.oninput = () => {
    hint = classify({ desc: note.value, cents: t.cents }, {})?.cat ?? null;
    for (const b of chips.children) b.classList.toggle('pick', !!hint && b.value === hint);
  };
  return h('section', { className: 'ask' }, h('form', { onsubmit: e => { e.preventDefault(); if (hint) answer(hint); else chips.firstChild.focus(); } },
    h('h2', {}, incoming ? 'De onde veio este dinheiro?' : 'De onde é este gasto?'),
    h('div', {}, h('p', { className: 'what' }, t.desc), h('p', { className: 'num' }, `${brl(sum)}, ${items.length > 1 ? items.length + ' lançamentos' : dm(t.date)}`)),
    field('Explique, se quiser', note),
    h('p', {}, 'Escolha o grupo:'), chips,
    h('label', { className: 'check' }, remember, h('span', {}, 'Lembrar para os próximos')),
    asks.length > 1 && h('div', { className: 'row' }, h('span', {}, `Faltam ${asks.length} respostas`), h('button', { type: 'button', onclick: () => { skip++; render(); } }, 'Pular'))));
}

/* ---------- Importação ---------- */
function openDialog(...kids) { dlg.replaceChildren(...kids); if (!dlg.open) dlg.showModal(); }
const close = () => dlg.close();
let shot = null; // miniatura do print, só enquanto a janela está aberta
dlg.addEventListener('close', () => { dlg.replaceChildren(); if (shot) URL.revokeObjectURL(shot); shot = null; });
const cancel = () => h('button', { type: 'button', className: 'line', onclick: close }, 'Cancelar');

function pickFile() {
  const i = h('input', { type: 'file' });
  i.hidden = true; i.oncancel = () => i.remove();
  i.onchange = () => { const f = i.files[0]; i.remove(); if (f) importFile(f); };
  document.body.append(i); // o Safari do iOS pode ignorar um campo fora da página
  i.click();
}

async function importFile(file) {
  try {
    if (file.size > 25e6) throw new Error('O arquivo passa de 25 MB.');
    await Promise.race([syncNow(), new Promise(r => setTimeout(r, 3000))]); // para reconhecer o que já veio de outro aparelho
    const buf = new Uint8Array(await file.arrayBuffer());
    const isPdf = String.fromCharCode(...buf.subarray(0, 1024)).includes('%PDF');
    if (isPdf) toast('Lendo o PDF…');
    if (file.type.startsWith('image/') || /\.(png|jpe?g|webp|heic|heif)$/i.test(file.name)) return await importImage(file);
    const src = isPdf ? { name: file.name, lines: await pdfLines(buf) } : { name: file.name, text: decode(buf) };
    toast(''); route(src);
  } catch (e) { toast(e.message && 'Não consegui importar. ' + e.message); }
}

function route(src) {
  const kind = src.lines ? guessKind(src.lines, read(src, today().slice(0, 7)).rows.length, !!src.today) : 'lista';
  openAs(kind, src);
}
function openAs(kind, src) {
  if (kind === 'lista') return preview(src);
  const b = parseBill(src.lines, today());
  if (kind === 'conta') billDialog(b, src); else addDialog(b, src);
}
// A leitura pode errar o tipo: a pessoa vê a imagem e troca.
function kindSwitch(src, current) {
  if (!src?.lines) return null;
  const s = h('select', { onchange: () => openAs(s.value, src) }, [['conta', 'Conta a pagar'], ['gasto', 'Gasto já feito'], ['lista', 'Lista de lançamentos']].map(([v, t]) => h('option', { value: v }, t)));
  s.value = current;
  return h('div', { className: 'stack' }, field('O que é este arquivo?', s),
    shot && h('details', { open: true }, h('summary', {}, 'Confira os dados com a imagem'), h('div', { className: 'shot' }, h('img', { src: shot, alt: 'Print importado' }))));
}

// Junta trechos de texto da mesma altura em linhas, da esquerda para a direita. y cresce para cima.
function toLines(items, tolerance) {
  const rows = [];
  for (const i of items.sort((a, b) => b.y - a.y)) { const r = rows.at(-1); if (r && Math.abs(r[0].y - i.y) < tolerance(i)) r.push(i); else rows.push([i]); }
  return rows.map(r => r.sort((a, b) => a.x - b.x).reduce((t, i, j) => t + (j && i.x - r[j - 1].end > i.size * .15 ? ' ' : '') + i.s, ''));
}

async function importImage(file) {
  toast('Lendo o print neste aparelho…');
  let bmp;
  try { bmp = await createImageBitmap(file, { imageOrientation: 'from-image' }); }
  catch { throw new Error('Este navegador não abre esse formato de imagem. Salve como JPG ou PNG.'); }
  // Print pequeno é ampliado, mas letra grande demais faz o leitor perder vírgulas; foto grande é reduzida para caber na memória do celular.
  const k = Math.min(Math.max(1, Math.min(2.5, 1100 / bmp.width)), Math.sqrt(10e6 / (bmp.width * bmp.height)));
  const c = h('canvas', { width: Math.round(bmp.width * k), height: Math.round(bmp.height * k) }), g = c.getContext('2d', { willReadFrequently: true });
  g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.imageSmoothingQuality = 'high';
  g.drawImage(bmp, 0, 0, c.width, c.height); bmp.close();
  const px = g.getImageData(0, 0, c.width, c.height).data;
  let light = 0, n = 0;
  for (let i = 0; i < px.length; i += 4 * 997) { light += px[i] + px[i + 1] + px[i + 2]; n += 3; }
  if (light / n < 110) { g.globalCompositeOperation = 'difference'; g.fillRect(0, 0, c.width, c.height); } // print em modo escuro: inverte

  const { default: ocr } = await import('./vendor/ocr/tesseract.esm.min.js');
  const at = f => new URL('vendor/ocr/' + f, import.meta.url).href;
  // Tudo local: sem estes caminhos a biblioteca buscaria arquivos em servidores externos.
  let worker;
  try { worker = await ocr.createWorker('por', 1, { workerPath: at('worker.min.js'), corePath: at('tesseract-core-simd-lstm.wasm.js'), langPath: at('').replace(/\/$/, ''), workerBlobURL: false, cacheMethod: 'none' }); }
  catch { throw new Error('Este navegador não consegue ler imagens. Atualize-o ou adicione o gasto à mão.'); }
  let words;
  try {
    await worker.setParameters({ tessedit_pageseg_mode: '11' }); // texto espalhado, como em telas de app
    const { data } = await worker.recognize(c, {}, { blocks: true, text: false });
    words = data.blocks.flatMap(b => b.paragraphs).flatMap(p => p.lines).flatMap(l => l.words.map(w => ({ s: w.text, x: w.bbox.x0, end: w.bbox.x1, y: -(l.bbox.y0 + l.bbox.y1) / 2, size: l.bbox.y1 - l.bbox.y0 })));
  } finally { await worker.terminate(); }
  const lines = toLines(words, i => i.size * .5).map(l => l.replace(/[—–−]/g, '-').replace(/\bR[S5$] ?(?=-? ?\d)/g, 'R$ ').replace(/(R\$ \d{1,3}(?:\.\d{3})*) (\d{2})$/, '$1,$2'));
  if (!lines.length) throw new Error('Não encontrei texto nesta imagem.');
  toast('');
  shot = URL.createObjectURL(file);
  route({ name: file.name, lines, today: today() });
}

async function pdfLines(data) {
  const pdf = await import('./vendor/pdf.min.mjs');
  pdf.GlobalWorkerOptions.workerSrc = new URL('vendor/pdf.worker.min.mjs', import.meta.url).href;
  const task = pdf.getDocument({ data, isEvalSupported: false, useSystemFonts: true });
  let cancelled = false;
  task.onPassword = (reply, why) => askPdfPassword(why === 2).then(p => { if (p == null) { cancelled = true; task.destroy(); } else reply(p); });
  try {
    const doc = await task.promise, lines = [];
    for (let n = 1; n <= doc.numPages; n++) {
      const items = (await (await doc.getPage(n)).getTextContent()).items.filter(i => i.str?.trim())
        .map(i => ({ s: i.str, x: i.transform[4], y: i.transform[5], end: i.transform[4] + i.width, size: Math.abs(i.transform[3]) || 8 }));
      lines.push(...toLines(items, () => 3));
    }
    if (!lines.length) throw new Error('Este PDF é uma imagem escaneada, sem texto. Tire um print dele e importe a imagem.');
    return lines;
  } catch (e) {
    if (cancelled) throw new Error('');
    throw e.name === 'InvalidPDFException' ? new Error('O PDF está danificado.') : e;
  } finally { task.destroy(); }
}

function askPdfPassword(wrong) {
  return new Promise(ok => {
    const i = h('input', { type: 'password', required: true, autocomplete: 'off' });
    let sent = false;
    openDialog(h('form', { onsubmit: e => { e.preventDefault(); sent = true; ok(i.value); close(); } },
      h('h2', {}, 'Este PDF tem senha'), h('p', { className: wrong ? 'err' : 'soft' }, wrong ? 'Senha incorreta. Tente de novo.' : 'Muitos bancos usam os primeiros dígitos do CPF. A senha não é guardada.'),
      field('Senha do PDF', i), h('div', { className: 'row' }, h('button', { className: 'main' }, 'Abrir PDF'), cancel())));
    dlg.addEventListener('close', () => { if (!sent) ok(null); }, { once: true });
  });
}

function preview(src) {
  const g = guess(src, today());
  const kind = h('select', {}, h('option', { value: 'cartao' }, 'Fatura de cartão'), h('option', { value: 'conta' }, 'Extrato de conta')); kind.value = g.kind;
  // Lista em vez de input month, que o Safari do Mac não tem.
  const month = h('select', {}, Array.from({ length: 63 }, (_, i) => shift(today().slice(0, 7), 2 - i)).map(m => h('option', { value: m }, monthName(m))));
  if (![...month.options].some(o => o.value === g.ref)) month.append(h('option', { value: g.ref }, monthName(g.ref)));
  month.value = g.ref;
  const flip = h('input', { type: 'checkbox' });
  const body = h('div', { className: 'stack' }), save = h('button', { className: 'main' });
  const monthField = field('Mês da fatura (vencimento)', month);
  const marks = new Map(); // escolhas feitas aqui sobrevivem à troca de mês ou tipo
  let rows = [];
  const update = () => {
    for (const r of rows) r.btn.hidden = !r.box.checked || !r.can;
    const picked = rows.filter(r => r.box.checked), on = picked.map(r => r.t);
    const spend = on.filter(t => classify(t, state.rules)?.cat !== 'ignorar').reduce((a, t) => a + t.cents, 0);
    const theirs = picked.filter(r => r.can && r.other), others = theirs.reduce((a, r) => a + r.t.cents, 0);
    body.querySelector('.split').textContent = !theirs.length ? '' : kind.value === 'cartao' ? `Seus: ${brl(spend - others)}. De outras pessoas: ${brl(others)}.` : `De outras pessoas: ${brl(others)}.`;
    body.querySelector('.sum').textContent = kind.value === 'cartao'
      ? `${on.length} lançamentos, total de ${brl(spend)}. Confira com o total da fatura.`
      : `${on.length} lançamentos: saíram ${brl(on.reduce((a, t) => a + Math.max(0, t.cents), 0))} e entraram ${brl(on.reduce((a, t) => a + Math.max(0, -t.cents), 0))}.`;
    save.textContent = `Importar ${on.length} lançamentos`; save.disabled = !on.length;
  };
  const build = () => {
    monthField.firstChild.textContent = kind.value === 'cartao' ? 'Mês da fatura (vencimento)' : 'Mês do extrato';
    const { rows: raw, skipped } = read(src, month.value);
    const known = new Set(state.tx.map(t => t.key));
    const list = toTx(raw, { kind: kind.value, ref: month.value, flip: flip.checked });
    const keys = new Set(list.map(t => t.key));
    const manual = alreadyAdded(list.filter(t => !known.has(t.key)), state.tx.filter(t => !keys.has(t.key)), !!src.today);
    rows = list.map((t, i) => {
      const dup = known.has(t.key), again = manual.has(t), box = h('input', { type: 'checkbox', checked: !dup && !again, onchange: update });
      const r = { t, dup, again, box, can: canMark({ ...t, cat: classify(t, state.rules)?.cat }), other: marks.get(i) ?? inheritsOther(t, state.tx) };
      r.btn = markButton(t, r.other, () => { r.other = !r.other; marks.set(i, r.other); r.btn.setAttribute('aria-pressed', String(r.other)); update(); });
      return r;
    });
    const dups = rows.filter(r => r.dup).length;
    body.replaceChildren(...[
      h('p', { className: 'sum' }), h('p', { className: 'split' }),
      rows.some(r => r.can) ? h('p', { className: 'soft' }, 'Toque no ícone de pessoa para marcar o que não é seu.') : null,
      dups ? h('p', { className: 'soft' }, `${dups} já importados ficaram desmarcados.`) : null,
      manual.size ? h('p', { className: 'soft' }, `${manual.size} com valor e data de algo que você já lançou ficaram desmarcados, para não contar duas vezes.`) : null,
      rows.length ? h('div', { className: 'scroll' }, rows.map(({ t, box, again, btn }) => h('div', { className: 'item' }, h('label', {}, box, h('span', { className: 'num soft' }, dm(t.date)), h('span', {}, t.desc, again && h('span', { className: 'soft' }, ' (parece já lançado)')),
        h('span', { className: 'num' + (t.cents < 0 ? ' in' : '') }, (t.cents < 0 ? '+ ' : '') + brl(Math.abs(t.cents)))), btn)))
        : h('p', { className: 'err' }, 'Não reconheci lançamentos neste arquivo. Tente o CSV ou OFX do banco.'),
      skipped.length ? h('details', { open: !rows.length }, h('summary', {}, `${skipped.length} linhas não lidas. Veja se falta algum gasto.`),
        h('div', { className: 'skipped' }, skipped.map(l => h('p', {}, l)))) : null].filter(Boolean));
    update();
  };
  kind.onchange = month.onchange = flip.onchange = build;
  openDialog(h('form', { onsubmit: async e => {
    e.preventDefault(); save.disabled = true;
    const add = rows.filter(r => r.box.checked).map(({ t, dup, can, other }) => { const c = classify(t, state.rules); return { ...t, key: dup ? `${t.key}|${crypto.randomUUID()}` : t.key, shot: src.today ? true : undefined, id: crypto.randomUUID(), cat: c?.cat ?? null, note: c?.note, other: (can && other) || undefined }; });
    const target = add.map(t => t.ref).sort().at(-1), before = ref;
    ref = target; filter = null;
    if (await commit(s => { s.tx.push(...add); }, `${add.length} lançamentos importados.`)) close(); else { ref = before; save.disabled = false; }
  } },
    h('h2', {}, 'Confira antes de importar'), kindSwitch(src, 'lista'),
    h('div', { className: 'two' }, field('Tipo de arquivo', kind), monthField),
    h('label', { className: 'check' }, flip, h('span', {}, 'Inverter gastos e entradas')),
    body, h('div', { className: 'row' }, save, cancel())));
  build();
}

/* ---------- Gasto avulso ---------- */
function addDialog(pre = {}, src) {
  const desc = h('input', { required: true, maxLength: 120, autocomplete: 'off', value: pre.desc ?? '' }), value = moneyInput(pre.cents);
  const date = h('input', { type: 'date', required: true, value: pre.date ?? today() });
  const cat = groupSelect(null), err = h('p', { className: 'err', role: 'alert' });
  cat.options[0].textContent = 'Descobrir pelo nome';
  openDialog(h('form', { onsubmit: async e => {
    e.preventDefault();
    const a = parseAmount(value.value), d = desc.value.trim();
    if (!a || a.cents <= 0 || !d) { err.textContent = 'Informe a descrição e um valor maior que zero, como 25,90.'; return; }
    const id = crypto.randomUUID(), hit = cat.value ? { cat: cat.value } : classify({ desc: d, src: 'manual', cents: a.cents }, state.rules);
    const t = { id, key: id, src: 'manual', inst: null, date: date.value, ref: date.value.slice(0, 7), desc: d, cat: hit?.cat ?? null, note: hit?.note, cents: hit?.cat === 'receita' ? -a.cents : a.cents };
    const twin = imported(t, state.tx);
    if (twin && !confirm(`O extrato já tem "${twin.desc}", ${brl(a.cents)} em ${dm(twin.date)}. Adicionar mesmo assim?`)) return;
    const before = ref; ref = t.ref;
    if (await commit(s => { s.tx.push(t); }, 'Gasto adicionado.')) close(); else ref = before;
  } }, h('h2', {}, 'Adicionar gasto'), kindSwitch(src, 'gasto'), field('O que foi', desc), h('div', { className: 'two' }, field('Valor em reais', value), field('Data', date)), field('Grupo', cat), err,
    h('div', { className: 'row' }, h('button', { className: 'main' }, 'Adicionar gasto'), cancel())));
}

/* ---------- Backup e dados ---------- */
function download(name, content, type) {
  const a = h('a', { href: URL.createObjectURL(new Blob([content], { type })), download: name });
  a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
}

function dataDialog() {
  openDialog(h('div', { className: 'stack' }, h('h2', {}, 'Sincronizar aparelhos'), ...(state.sync ? [
      h('p', {}, `Conectado a ${state.sync.repo}. ${syncText}`),
      h('div', { className: 'row' }, h('button', { className: 'main', onclick: codeDialog }, 'Conectar outro aparelho'),
        h('button', { className: 'line', onclick: async () => { close(); await syncNow(); toast(syncText); } }, 'Sincronizar agora'),
        h('button', { className: 'line', onclick: () => connectDialog() }, 'Trocar chave de acesso'),
        h('button', { className: 'line', onclick: joinDialog }, 'Colar código novo'),
        h('button', { className: 'bad', onclick: async () => { if (confirm('Este aparelho deixa de sincronizar. Os lançamentos continuam aqui e nos outros aparelhos. Continuar?') && await commit(s => { s.past = { repo: s.sync.repo, base: s.sync.base }; delete s.sync; }, 'Aparelho desconectado.')) close(); } }, 'Desconectar'))]
    : [h('p', {}, 'Use os mesmos dados no computador, no Android e no iPhone. Eles saem daqui já criptografados com a sua senha.'),
      h('div', { className: 'row' }, h('button', { className: 'main', onclick: () => connectDialog() }, 'Começar a sincronizar'),
        h('button', { className: 'line', onclick: joinDialog }, 'Já uso em outro aparelho'))]),
    ...installHelp(),
    h('h2', {}, 'Backup'),
    h('p', {}, 'O backup leva seus dados para outro aparelho. Ele continua criptografado com a sua senha.'),
    h('p', { className: 'soft' }, state.lastBackup ? `Último backup em ${dm(state.lastBackup)}/${state.lastBackup.slice(0, 4)}.` : 'Nenhum backup feito ainda.'),
    h('div', { className: 'row' },
      h('button', { className: 'main', onclick: async () => {
        const name = `financas-backup-${today()}.json`, text = JSON.stringify(await vault.seal(key, { ...state, sync: undefined, past: undefined }, rev)), file = new File([text], name, { type: 'application/json' });
        // No celular, a folha de compartilhar deixa escolher onde guardar.
        if (matchMedia('(pointer: coarse)').matches && navigator.canShare?.({ files: [file] })) {
          try { await navigator.share({ files: [file] }); } catch (e) { if (e.name === 'AbortError') return; download(name, text, 'application/json'); }
        } else download(name, text, 'application/json');
        if (await commit(s => { s.lastBackup = today(); }, 'Backup gerado.')) close();
      } }, 'Fazer backup'),
      h('button', { className: 'line', onclick: restoreDialog }, 'Restaurar backup')),
    h('h2', {}, 'Planilha'),
    h('p', {}, 'O arquivo CSV abre no Excel e no Google Planilhas, mas sem criptografia. Qualquer pessoa com o arquivo consegue ler.'),
    h('div', { className: 'row' }, h('button', { className: 'line', onclick: exportCsv }, 'Exportar CSV')),
    h('div', { className: 'row' }, h('button', { className: 'bad', onclick: eraseAll }, 'Apagar tudo deste aparelho'), state.sync && h('span', { className: 'soft' }, 'Os outros aparelhos não são afetados.'), h('button', { className: 'line', onclick: close }, 'Fechar'))));
}

/* ---------- Conectar aparelhos ---------- */
const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const installed = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
let installer = null;
addEventListener('beforeinstallprompt', e => { e.preventDefault(); installer = e; });
function installHelp() {
  if (installed()) return [];
  return [h('h2', {}, 'Instalar neste aparelho'), installer
    ? h('div', { className: 'row' }, h('button', { className: 'line', onclick: async () => { close(); await installer.prompt(); installer = null; } }, 'Instalar o Finanças'))
    : h('p', {}, ios ? 'No Safari, toque em Compartilhar e depois em Adicionar à Tela de Início.' : 'Abra o menu do navegador e escolha Instalar app ou Adicionar à tela inicial.')];
}
const link = (href, text) => h('a', { href, target: '_blank', rel: 'noopener noreferrer' }, text);

function connectDialog() {
  const repo = h('input', { required: true, autocomplete: 'off', autocapitalize: 'off', spellcheck: false, placeholder: 'usuario/financas-dados', value: state.sync?.repo ?? '' });
  const token = h('input', { type: 'password', required: true, autocomplete: 'off' });
  const pw = h('input', { type: 'password', autocomplete: 'off' }), pwField = field('Senha usada nesses dados', pw);
  const err = h('p', { className: 'err', role: 'alert' }), go = h('button', { className: 'main' }, 'Conectar');
  pwField.hidden = true;
  openDialog(h('form', { onsubmit: async e => {
    e.preventDefault(); err.textContent = ''; go.disabled = true;
    try {
      const cfg = { repo: sync.cleanRepo(repo.value), token: token.value.trim() };
      await connect(cfg, { pw: pw.value });
      close(); toast(pw.value ? 'Conectado. Neste aparelho, a senha agora é a da sincronização.' : syncText);
    } catch (x) { err.textContent = x.message; if (x.code === 'password') { pwField.hidden = false; pw.required = true; pw.focus(); } }
    go.disabled = false;
  } }, h('h2', {}, 'Começar a sincronizar'),
    h('p', {}, 'Seus dados ficam em um repositório privado do seu GitHub. O GitHub guarda só o arquivo criptografado e não consegue ler seus gastos.'),
    h('ol', {},
      h('li', {}, link('https://github.com/new?name=financas-dados&visibility=private', 'Crie um repositório privado'), ' chamado financas-dados.'),
      h('li', {}, link('https://github.com/settings/personal-access-tokens/new?name=Financas&expires_in=366&contents=write', 'Crie a chave de acesso'), '. Em "Repository access", marque "Only select repositories" e escolha só o financas-dados.'),
      h('li', {}, 'Cole a chave aqui. Não envie a chave para ninguém.')),
    field('Repositório', repo), field('Chave de acesso', token), pwField, err,
    h('div', { className: 'row' }, go, cancel())));
}

async function codeDialog() {
  const code = await sync.makeCode(key, state.sync);
  const local = /^(localhost|127\.|\[::1\])/.test(location.hostname), home = PUBLISHED || (local ? '' : location.origin + location.pathname);
  let qr = null;
  if (home) {
    const { default: make } = await import('./vendor/qrcode.mjs');
    const q = make(0, 'L'); q.addData(home + '#c=' + code); q.make();
    const n = q.getModuleCount(), px = 4, c = h('canvas', { width: (n + 8) * px, height: (n + 8) * px, className: 'qr', role: 'img', 'aria-label': 'QR code para conectar outro aparelho' }), g = c.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.fillStyle = '#000';
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (q.isDark(y, x)) g.fillRect((x + 4) * px, (y + 4) * px, px, px);
    qr = c;
  }
  openDialog(h('div', { className: 'stack' }, h('h2', {}, 'Conectar outro aparelho'),
    qr && h('p', {}, 'Aponte a câmera do celular para o QR code. Depois, digite a senha deste cofre.'), qr,
    h('p', {}, qr ? 'No iPhone, instale o app antes. Depois copie o código, abra o app instalado e toque em Já uso em outro aparelho.' : 'Copie o código. No outro aparelho, abra o Finanças e toque em Já uso em outro aparelho.'),
    h('p', { className: 'soft' }, 'O código só funciona com a sua senha. Mesmo assim, não o publique.'),
    h('div', { className: 'row' }, h('button', { className: qr ? 'line' : 'main', onclick: () => navigator.clipboard.writeText(code).then(() => toast('Código copiado.'), () => prompt('Copie o código:', code)) }, 'Copiar código'),
      h('button', { className: 'line', onclick: close }, 'Fechar'))));
}

function joinDialog() {
  const code = h('input', { required: true, autocomplete: 'off', autocapitalize: 'off', spellcheck: false, value: invite.replace('#c=', '') });
  const pw = h('input', { type: 'password', required: true, autocomplete: 'current-password' });
  const err = h('p', { className: 'err', role: 'alert' }), go = h('button', { className: 'main' }, 'Conectar');
  // No iPhone, o app instalado não enxerga os dados do Safari: conectar aqui não valeria lá.
  const move = invite && ios && !installed();
  openDialog(h('form', { onsubmit: async e => {
    e.preventDefault(); err.textContent = ''; go.disabled = true;
    try {
      const { k, data: cfg } = await vault.decrypt(sync.readCode(code.value), pw.value), had = !!state;
      await connect(cfg, { k }); invite = '';
      close(); toast(had ? 'Conectado. Neste aparelho, a senha agora é a da sincronização.' : syncText);
    } catch (x) { err.textContent = x.message.replace(' ou arquivo danificado', ''); }
    go.disabled = false;
  } }, h('h2', {}, 'Já uso em outro aparelho'),
    move && h('div', { className: 'stack' }, h('p', {}, 'Primeiro instale: copie o código, toque em Compartilhar, em Adicionar à Tela de Início e abra o Finanças por lá.'),
      h('div', { className: 'row' }, h('button', { type: 'button', className: 'main', onclick: () => navigator.clipboard.writeText(code.value).then(() => toast('Código copiado.')) }, 'Copiar código'))),
    !invite && h('p', {}, 'No aparelho que já tem seus dados, abra Aparelhos e toque em Conectar outro aparelho.'),
    field('Código de conexão', code), field('Senha do cofre no outro aparelho', pw), err,
    h('div', { className: 'row' }, go, cancel())));
}

function exportCsv() {
  // O apóstrofo impede que a planilha execute uma descrição como fórmula.
  const q = s => '"' + String(s ?? '').replace(/^[=+\-@\t\r]/, "'$&").replace(/"/g, '""') + '"';
  const lines = [...state.tx].sort((a, b) => a.date.localeCompare(b.date)).map(t =>
    [t.date, t.ref, q(t.desc), q(groupName(t.cat)), q(t.note), (t.cents / 100).toFixed(2).replace('.', ','), t.other ? 'sim' : ''].join(';'));
  download(`financas-${today()}.csv`, '\ufeff' + ['data;mes;descricao;grupo;observacao;valor;de_outra_pessoa', ...lines].join('\r\n'), 'text/csv');
}

function restoreDialog() {
  const file = h('input', { type: 'file', accept: '.json,application/json', required: true });
  const pw = h('input', { type: 'password', required: true, autocomplete: 'current-password' });
  const err = h('p', { className: 'err', role: 'alert' }), go = h('button', { className: 'main' }, 'Restaurar backup');
  openDialog(h('form', { onsubmit: async e => {
    e.preventDefault(); go.disabled = true; err.textContent = '';
    try {
      let rec; try { rec = JSON.parse(await file.files[0].text()); } catch { throw new Error('Este arquivo não é um backup do Finanças.'); }
      const { state: s } = await vault.unseal(rec, pw.value); // valida antes de substituir qualquer coisa
      const cur = await vault.load();
      if (!cur || confirm(`O backup tem ${s.tx.length} lançamentos e vai substituir tudo que está neste aparelho.${state?.sync ? ' A sincronização será desligada e você poderá conectar de novo.' : ''} Continuar?`)) {
        await queue; await vault.save({ ...rec, rev: (cur?.rev ?? 0) + 1 }, cur?.rev ?? 0);
        location.reload(); return;
      }
    } catch (x) { err.textContent = x.message; }
    go.disabled = false;
  } }, h('h2', {}, 'Restaurar backup'), field('Arquivo de backup', file), field('Senha usada nesse backup', pw), err, h('div', { className: 'row' }, go, cancel())));
}

async function eraseAll() {
  if (prompt('Isso apaga todos os lançamentos deste aparelho e não pode ser desfeito. Digite APAGAR para confirmar.') !== 'APAGAR') return;
  await queue; await vault.erase(); location.reload();
}

// Colar um print (Cmd+V ou Ctrl+V) também importa.
addEventListener('paste', e => { const f = e.clipboardData?.files[0]; if (f && state && !dlg.open) { e.preventDefault(); importFile(f); } });

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
start().catch(e => root.replaceChildren(h('p', { className: 'err' }, 'Não consegui abrir seus dados. ' + e.message)));
