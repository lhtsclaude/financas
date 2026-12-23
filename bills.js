// Contas a pagar, leitura de boletos/comprovantes e gastos repetidos. Sem DOM.
import { classify, norm } from './classify.js';
import { DATE, MONEY, parseAmount, parseDate } from './parse.js';

export const days = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5);
// Prioridade: vence antes, vem antes; no mesmo dia, a maior primeiro.
export const byDue = bills => [...bills].sort((a, b) => a.due.localeCompare(b.due) || b.cents - a.cents);
export function dueText(due, today) {
  const n = days(today, due), d = `${due.slice(8)}/${due.slice(5, 7)}`;
  if (n < 0) return n === -1 ? 'Venceu ontem' : `Venceu há ${-n} dias (${d})`;
  return n === 0 ? 'Vence hoje' : n === 1 ? 'Vence amanhã' : `Vence em ${n} dias (${d})`;
}

// Pagar a fatura não é gasto novo: as compras já entram pela fatura importada.
export const isCardBill = s => /\bFATURA\b.*\b(CARTAO|NUBANK|ITAU|ITAUCARD|BRADESCO|SANTANDER|INTER|C6|CAIXA|BB|BANCO|XP|PICPAY|WILL|NEON|PAN|VISA|MASTERCARD|ELO)\b|\bCARTAO DE CREDITO\b/.test(norm(s));

const find = (text, re, len, what) => {
  for (const m of text.matchAll(re)) {
    const hit = new RegExp(what, 'i').exec(text.slice(m.index + m[0].length, m.index + m[0].length + len));
    if (hit) return hit[0];
  }
};
// Sem ano no texto, vale a data mais próxima de hoje.
function nearDate(s, today) {
  if (!s) return null;
  if (/\d{4}|\/\d+\/\d{2}$/.test(s)) return parseDate(s, today.slice(0, 7));
  const y = +today.slice(0, 4);
  return [y - 1, y, y + 1].map(a => parseDate(s, `${a}-12`)).filter(Boolean)
    .sort((a, b) => Math.abs(days(today, a)) - Math.abs(days(today, b)))[0] ?? null;
}

// Campo em dúvida fica vazio: a pessoa confirma olhando a imagem.
export function parseBill(lines, today) {
  const text = lines.join('\n');
  const money = find(text, /total a pagar|valor (?:do documento|total|cobrado|a pagar|da fatura|pago)|total da fatura/gi, 70, MONEY)
    ?? find(text, /\b(?:valor|total)\b/gi, 40, MONEY);
  const all = new Set([...text.matchAll(new RegExp(MONEY, 'g'))].map(m => Math.abs(parseAmount(m[0])?.cents ?? 0)).filter(Boolean));
  let desc = '';
  for (let i = 0; i < lines.length && !desc; i++) {
    const m = /^\s*(?:nome do )?(benefici[aá]rio|cedente|favorecido|recebedor|estabelecimento|destino|para)\b(?: final)?\s*:?\s*(.*)$/i.exec(lines[i]);
    if (m) desc = /[a-z]{3}/i.test(m[2]) ? m[2] : lines[i + 1] ?? '';
  }
  if (!desc) desc = lines.find(l => l.length < 60 && classify({ desc: l, cents: 1 })) ?? '';
  desc = desc.replace(/\s*(-\s*)?(CNPJ|CPF)\b.*$/i, '').replace(/\s*\d{2}\.?\d{3}\.?\d{3}\/\d{4}.*$/, '').trim().slice(0, 120);
  const cents = money ? Math.abs(parseAmount(money)?.cents ?? 0) : all.size === 1 ? [...all][0] : 0;
  return {
    desc, cents: cents || null,
    due: nearDate(find(text, /vencimento|vence(?: em)?\b|pagar at[eé]|data limite/gi, 120, `(?<![\\d/])(?:${DATE})`), today),
    date: nearDate(new RegExp(`(?<![\\d/])(?:${DATE})`, 'i').exec(text)?.[0], today),
    // No texto inteiro só valem sinais fortes: conta de luz também cita "banco" e "cartão de crédito".
    card: isCardBill(desc) || /PAGAMENTO MINIMO|FATURA DO (SEU )?CARTAO|LIMITE (DISPONIVEL|TOTAL)|CREDITO ROTATIVO/.test(norm(text)),
  };
}

// 'conta' (a pagar), 'gasto' (já feito) ou 'lista' (vários lançamentos).
export function guessKind(lines, rows, image) {
  const s = norm(lines.join(' '));
  if (rows >= 2) return 'lista';
  if (/\bCOMPROVANTE\b|\b(PAGAMENTO|TRANSFERENCIA|PIX|COMPRA) (REALIZAD|EFETUAD|ENVIAD|APROVAD|CONCLUID)/.test(s)) return 'gasto';
  if (/VENCIMENTO|\bVENCE\b|BOLETO|PAGAR ATE|TOTAL A PAGAR|LINHA DIGITAVEL/.test(s)) return 'conta';
  return rows || !image ? 'lista' : 'gasto';
}

// Mesmo gasto vindo de duas fontes: mesmo valor e data próxima. Conta paga aceita do vencimento ao dia do "Paguei".
function same(t, r) {
  const [a, b] = [t.date, t.bill?.due ?? t.date].sort();
  return t.cents === r.cents && days(a, r.date) >= -4 && days(r.date, b) >= -4;
}
const closest = (list, r) => list.sort((a, b) => Math.abs(days(a.date, r.date)) - Math.abs(days(b.date, r.date)))[0];

// Linhas do arquivo que já existem por outro caminho, um para um. Um print pode repetir qualquer lançamento;
// um extrato oficial só pode repetir o que veio de print ou foi lançado à mão.
export function alreadyAdded(rows, tx, isShot) {
  const pool = tx.filter(t => isShot || t.shot || t.src === 'manual'), hit = new Set();
  for (const r of rows) {
    const t = closest(pool.filter(x => same(x, r)), r);
    if (t) { pool.splice(pool.indexOf(t), 1); hit.add(r); }
  }
  return hit;
}
// Lançamento importado que corresponde a um gasto digitado ou conta paga agora.
export const imported = (t, tx) => closest(tx.filter(x => x.src !== 'manual' && same(t, x)), t);
