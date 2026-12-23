// Leitura de extratos (CSV, OFX e linhas de texto de PDF). Sem DOM. Valores sempre em centavos.
import { norm } from './classify.js';

const MONTHS = { JAN: 1, FEV: 2, MAR: 3, ABR: 4, MAI: 5, JUN: 6, JUL: 7, AGO: 8, SET: 9, OUT: 10, NOV: 11, DEZ: 12 };
const pad = n => String(n).padStart(2, '0');

export function parseAmount(raw) {
  let s = String(raw ?? '').replace(/[\s\u00a0]|R\$/g, '').replace(/[−–]/g, '-');
  const dc = /[DC]$/i.exec(s)?.[0].toUpperCase();
  if (dc) s = s.slice(0, -1);
  const neg = /^\(.*\)$/.test(s) || s.startsWith('-') || s.endsWith('-');
  s = s.replace(/^[(+-]+|[)+-]+$/g, '');
  if (!/^\d[\d.,]*$/.test(s)) return null;
  const m = /^(.*?)(?:[.,](\d{1,2}))?$/.exec(s);
  const cents = Number(m[1].replace(/[.,]/g, '')) * 100 + Number((m[2] ?? '0').padEnd(2, '0'));
  return Number.isSafeInteger(cents) ? { cents: neg ? -cents : cents, dir: dc && (dc === 'D' ? 'out' : 'in') } : null;
}

// Sem ano no texto, o ano vem do mês de referência (dezembro numa fatura de janeiro é do ano anterior).
export function parseDate(raw, ref) {
  const s = norm(String(raw ?? ''));
  let y, m, d, x;
  if ((x = /^(\d{4}) (\d{1,2}) (\d{1,2})\b/.exec(s)) || (x = /^(\d{4})(\d{2})(\d{2})/.exec(s))) [, y, m, d] = x;
  else if ((x = /^(\d{1,2}) (\d{1,2})(?: (\d{4}|\d{2}))?(?!\d)/.exec(s))) [, d, m, y] = x;
  else if ((x = /^(\d{1,2}) ?(?:DE )?([A-Z]{3})[A-Z]*(?: (?:DE )?(\d{4}|\d{2}))?\b/.exec(s))) { [, d, m, y] = x; m = MONTHS[m]; }
  else return null;
  m = +m; d = +d;
  if (!y) { const [ry, rm] = ref.split('-').map(Number); y = m > rm ? ry - 1 : ry; }
  y = +y < 100 ? 2000 + +y : +y;
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCMonth() === m - 1 && t.getUTCDate() === d ? `${y}-${pad(m)}-${pad(d)}` : null;
}

function csvRows(text) {
  const head = text.split(/\r?\n/).slice(0, 15).join('\n').replace(/"[^"]*"/g, '');
  const count = c => head.split(c).length;
  const sep = [';', '\t', ','].reduce((a, b) => (count(b) > count(a) ? b : a));
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cell += c; i++; } else q = false; } else cell += c; }
    else if (c === '"' && !cell.trim()) { q = true; cell = ''; }
    else if (c === sep) { row.push(cell.trim()); cell = ''; }
    else if (c === '\n') { row.push(cell.trim()); rows.push(row); row = []; cell = ''; }
    else if (c !== '\r') cell += c;
  }
  row.push(cell.trim()); rows.push(row);
  return rows.filter(r => r.some(Boolean));
}

function columns(row) {
  const h = row.map(norm), find = re => h.findIndex(x => re.test(x));
  const c = {
    date: find(/^(DATA|DATE|DT)\b/), parc: find(/^PARCELA/),
    amount: h.findIndex(x => /^(VALOR|AMOUNT|QUANTIA|MONTANTE)\b/.test(x) && !/\bUS\b|USD|DOLAR/.test(x)),
    out: find(/^(VALOR )?(DEBITO|SAIDA)/), in: find(/^(VALOR )?(CREDITO|ENTRADA)/),
  };
  c.desc = h.flatMap((x, i) => (i !== c.date && /^(DESCRI|TITLE|TITULO|ESTABELEC|HISTORICO|LANCAMENTO|MEMO|DETALHE)/.test(x) ? [i] : []));
  return c.date >= 0 && c.desc.length && (c.amount >= 0 || c.out >= 0) ? c : null;
}

function parseCsv(text, ref) {
  const all = csvRows(text), rows = [], skipped = [];
  const at = all.slice(0, 25).findIndex(r => columns(r));
  const c = at >= 0 ? columns(all[at]) : null;
  for (const r of all.slice(at + 1)) {
    let date, desc, amt;
    if (c) {
      date = parseDate(r[c.date], ref);
      desc = [...new Set(c.desc.map(i => r[i]).filter(Boolean))].join(' ');
      if (r[c.parc] && /\d+\s*(\/|de)\s*\d+/i.test(r[c.parc])) desc += ' ' + r[c.parc];
      if (c.amount >= 0) amt = parseAmount(r[c.amount]);
      else {
        const o = parseAmount(r[c.out]), i = parseAmount(r[c.in]);
        amt = o?.cents ? { cents: o.cents, dir: 'out' } : i && { cents: i.cents, dir: 'in' };
      }
    } else { // sem cabeçalho: data, texto mais longo e primeiro valor
      const di = r.findIndex(x => /^\d+[/-]\d+[/-]\d+$/.test(x) && parseDate(x, ref));
      const ai = r.findIndex((x, i) => i !== di && parseAmount(x));
      date = parseDate(r[di], ref); amt = parseAmount(r[ai]);
      desc = r.filter((x, i) => i !== di && i !== ai && !parseAmount(x)).sort((a, b) => b.length - a.length)[0];
    }
    if (date && desc && amt) rows.push({ date, desc, ...amt });
    else skipped.push(r.join(' | '));
  }
  return { rows, skipped };
}

function parseOfx(text) {
  const rows = [], skipped = [];
  const un = s => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').trim();
  for (const b of text.split(/<STMTTRN>/i).slice(1)) {
    const get = t => un(new RegExp(`<${t}>([^<\\r\\n]*)`, 'i').exec(b)?.[1] ?? '');
    const date = parseDate(get('DTPOSTED')), amt = parseAmount(get('TRNAMT'));
    const desc = [...new Set([get('NAME'), get('MEMO')].filter(Boolean))].join(' ');
    if (date && desc && amt) rows.push({ date, desc, ...amt }); else skipped.push(b.replace(/\s+/g, ' ').slice(0, 160));
  }
  return { rows, skipped };
}

export const DATE = String.raw`\d{2}/\d{2}(?:/\d{4}|/\d{2})?|\d{1,2} ?(?:de )?(?:jan|fev|mar|abr|mai|jun|jul|ago|set|out|nov|dez)[a-zç]*\.?(?: (?:de )?\d{4})?`;
export const MONEY = String.raw`[-−–+]? ?(?:R\$ ?)?[-−–]? ?\d{1,3}(?:\.?\d{3})*,\d{2}(?: ?[-DC](?![\wÀ-ú]))?`;
const LINE = new RegExp(String.raw`(?<![\d/])(${DATE})\s+(\S.*?)\s+(${MONEY})(?!\d)`, 'gi');

// Em prints, o app do banco põe a data como título ("12 DEZ", "Hoje") acima dos lançamentos.
function heading(line, ref, today) {
  const s = line.replace(/^(segunda|terça|terca|quarta|quinta|sexta|s[aá]bado|domingo|seg|ter|qua|qui|sex|s[aá]b|dom)(-feira)?\.?,?\s+/i, '');
  const near = /^(hoje|ontem)\b/i.exec(s)?.[1].toLowerCase();
  if (near) return new Date(Date.parse(today) - (near === 'ontem' ? 864e5 : 0)).toISOString().slice(0, 10);
  return new RegExp(`^(?:${DATE})(?:\\s|$)`, 'i').test(s) ? parseDate(s, ref) : null;
}

export function parseLines(lines, ref, today) {
  const rows = [], skipped = [];
  let current = null, above = [];
  for (const raw of lines) {
    // Remove valor em moeda estrangeira e final do cartão, que confundiriam a leitura.
    const line = raw.replace(/(US\$|USD|EUR|€) ?[\d.,]+/g, ' ').replace(/[•*]{2,} ?\d{4}/g, ' ').replace(/\s+/g, ' ').trim();
    let hit = false;
    for (const [, d, desc, v] of line.matchAll(LINE)) {
      const date = parseDate(d, ref), amt = parseAmount(v);
      if (date && amt && /[a-zà-ú]/i.test(desc)) { rows.push({ date, desc, ...amt }); hit = true; }
    }
    if (!hit && today) {
      const end = new RegExp(`^(.*?)\\s*(${MONEY})$`, 'i').exec(line), head = heading(line, ref, today);
      if (head) { current = head; above = []; }
      // Nome em cima e valor sozinho embaixo, comum em apps de banco.
      else if (end && !/[a-z]/i.test(end[1]) && current && above.length) { rows.push({ date: current, desc: above.slice(-2).join(' '), ...parseAmount(end[2]) }); above = []; hit = true; }
      else if (!end && /[a-zà-ú]{2}/i.test(line)) above.push(line);
      if (current && end && /[a-zà-ú]{2}/i.test(end[1]) && !head) { rows.push({ date: current, desc: end[1].trim(), ...parseAmount(end[2]) }); above = []; hit = true; }
    }
    if (!hit && /\d,\d{2}(?!\d)/.test(line)) skipped.push(raw);
  }
  return { rows, skipped };
}

export function decode(buf) {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buf); }
  catch { return new TextDecoder('windows-1252').decode(buf); }
}

// src: { name, text }, { name, lines } (PDF) ou { name, lines, today } (print). opts.ref: mês de referência escolhido.
export function read(src, ref) {
  const body = src.lines ? src.lines.join('\n') : src.text, ofx = /<OFX>/i.test(body);
  const out = src.lines ? parseLines(src.lines, ref, src.today) : ofx ? parseOfx(body) : parseCsv(body, ref);
  if (src.today) for (const r of out.rows) if (r.cents > 0 && /RECEBID|DEPOSITO|ESTORNO|REEMBOLSO/.test(norm(r.desc))) r.dir = 'in'; // print sem sinal
  const drop = out.rows.filter(r => /^(SALDO|TOTAL|S A L D O)\b/.test(norm(r.desc)));
  return {
    rows: out.rows.filter(r => r.cents && !drop.includes(r)),
    skipped: [...out.skipped, ...drop.map(r => `${r.date} ${r.desc} ${r.cents / 100}`)],
  };
}

export function guess(src, today) {
  const body = src.lines ? src.lines.join('\n') : src.text, n = norm(body.slice(0, 20000)), file = norm(src.name);
  const ref0 = today.slice(0, 7);
  let kind = 'cartao';
  if (src.today) kind = read(src, ref0).rows.some(r => r.cents < 0) ? 'conta' : 'cartao';
  else if (/<OFX>/i.test(body)) kind = /<CREDITCARDMSGSRSV1>|<CCSTMTRS>/i.test(body) ? 'cartao' : 'conta';
  else if (/FATURA/.test(file)) kind = 'cartao';
  else if (/EXTRATO/.test(file) || /\b(SALDO (DO DIA|ANTERIOR|FINAL|DISPONIVEL)|IDENTIFICADOR|AGENCIA)\b/.test(n.slice(0, 3000)) && !/VENCIMENTO/.test(n)) kind = 'conta';
  let ref = ref0, m;
  if (kind === 'cartao' && (m = /VENCIMENTO\D{0,40}(\d{1,2} \d{1,2} \d{4}|\d{1,2} (?:DE )?[A-Z]{3,9} (?:DE )?\d{4})/.exec(n)) && parseDate(m[1], ref)) ref = parseDate(m[1], ref).slice(0, 7);
  else if (kind === 'cartao' && (m = /(20\d\d) ?(0[1-9]|1[0-2])/.exec(file))) ref = `${m[1]}-${m[2]}`;
  else {
    const last = read(src, ref).rows.map(r => r.date).sort().at(-1);
    if (last) ref = last.slice(0, 7);
  }
  return { kind, ref };
}

// Converte para lançamentos: centavos positivos = gasto, negativos = entrada ou estorno.
export function toTx(rows, { kind, ref, flip = false }) {
  let sign = -1;
  if (kind === 'cartao') { // bancos divergem no sinal: o sinal da maioria é o das compras
    const v = rows.filter(r => !r.dir && !/\b(PAGAMENTO|PAGTO|PGTO)\b/.test(norm(r.desc)));
    sign = v.filter(r => r.cents < 0).length > v.length / 2 ? -1 : 1;
  }
  const seen = new Map();
  return rows.map(r => {
    const cents = (r.dir ? Math.abs(r.cents) * (r.dir === 'out' ? 1 : -1) : r.cents * sign) * (flip ? -1 : 1);
    const p = kind === 'cartao' && /(\d{1,2})\s*(?:\/|de)\s*(\d{1,2})\s*$/i.exec(r.desc);
    const inst = p && +p[1] >= 1 && +p[1] <= +p[2] && +p[2] > 1 ? `${+p[1]}/${+p[2]}` : null;
    // O número da ocorrência preserva duas compras idênticas no mesmo dia.
    const base = [kind, r.date, norm(r.desc), cents].join('|');
    const n = (seen.get(base) ?? 0) + 1; seen.set(base, n);
    return { date: r.date, desc: r.desc, cents, inst, src: kind, ref: kind === 'cartao' ? ref : r.date.slice(0, 7), key: `${base}|${n}` };
  });
}
