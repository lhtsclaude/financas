// Grupos, reconhecimento de estabelecimentos e somas. Sem DOM.
export const GROUPS = [
  ['mercado', 'Mercado'], ['restaurantes', 'Restaurantes e delivery'], ['transporte', 'Transporte'],
  ['moradia', 'Moradia e contas'], ['saude', 'Saúde'], ['educacao', 'Educação'], ['lazer', 'Lazer e viagens'],
  ['assinaturas', 'Assinaturas'], ['compras', 'Compras'], ['pessoal', 'Cuidados pessoais'], ['pets', 'Pets'],
  ['impostos', 'Impostos e tarifas'], ['outros', 'Diversos'],
  ['receita', 'Dinheiro que entrou'], ['ignorar', 'Não contar'],
];
export const NOT_SPENDING = new Set(['receita', 'ignorar']);

export const norm = s => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase()
  .replace(/[^A-Z0-9]+/g, ' ').trim();

// Nome estável do estabelecimento: sem intermediador de pagamento, parcela ou números.
export function merchant(desc) {
  const s = norm(desc.replace(/^\s*(PAG|PG|MP|EC|DL|HTM|ZP|ASA|SUMUP|EBANX|EBN)\s*\*\s*/i, '')
    .replace(/(parc(ela)?\.?\s*)?\d{1,2}\s*(\/|de)\s*\d{1,2}\s*$/i, ''));
  return s.replace(/\b\d+\b/g, ' ').replace(/ +/g, ' ').trim() || s || norm(desc);
}

const words = s => new RegExp(`\\b(${s})\\b`);
const AMBIGUOUS = words('PIX|TRANSF|TRANSFERENCIA|TED|DOC|BOLETO|SAQUE|PAGAMENTO|MERCADO ?LIVRE|MERCADO ?PAGO|AMAZON|AMZN|SHOPEE|ALIEXPRESS|MAGALU|MAGAZINE LUIZA|PAYPAL|PICPAY|PAGSEGURO');
const SUBSCRIPTIONS = words('NETFLIX|SPOTIFY|DISNEY|HBO|MAX COM|GLOBOPLAY|YOUTUBE|DEEZER|PRIME VIDEO|AMAZON ?PRIME|APPLE COM BILL|ICLOUD|GOOGLE ONE|OPENAI|CHATGPT|CLAUDE|ANTHROPIC|MICROSOFT|ADOBE|CANVA|DROPBOX|CRUNCHYROLL|PARAMOUNT|ASSINATURA|STREAMING');
const KNOWN = [
  ['receita', words('SALARIO|PROVENTOS|FOLHA DE PAGAMENTO|RENDIMENTO|RENDIMENTOS')],
  ['impostos', words('IOF|IPVA|IPTU|IRPF|DARF|DETRAN|ANUIDADE|TARIFA|JUROS|MULTA|IMPOSTO|RECEITA FEDERAL')],
  ['restaurantes', words('IFOOD|IFD|RAPPI|UBER ?EATS|RESTAURANTE|LANCHONETE|LANCHES|PIZZARIA|PIZZA|HAMBURGUERIA|BURGER|MC ?DONALDS|SUBWAY|STARBUCKS|HABIBS|OUTBACK|CAFE|CAFETERIA|CHURRASCARIA|SUSHI|BAR|SORVETERIA|ACAI|ALMOCO|JANTAR|DELIVERY')],
  ['pets', words('PETZ|COBASI|PETLOVE|PET ?SHOP|PET|VETERINARIA|VETERINARIO')],
  ['saude', words('FARMACIA|FARMACIAS|DROGARIA|DROGASIL|DROGA ?RAIA|PANVEL|PAGUE MENOS|HOSPITAL|CLINICA|LABORATORIO|MEDICO|MEDICA|CONSULTA|DENTISTA|ODONTO|ODONTOLOGIA|UNIMED|PSICOLOGA|PSICOLOGO|REMEDIO|EXAME')],
  ['pessoal', words('BARBEARIA|SALAO|CABELEIREIRO|CABELO|MANICURE|BOTICARIO|NATURA|SEPHORA|SMARTFIT|SMART FIT|BLUEFIT|ACADEMIA|PERFUMARIA')],
  ['transporte', words('UBER|99 ?(APP|POP|TAXI|RIDE)|POSTO|SHELL|IPIRANGA|COMBUSTIVEL|COMBUSTIVEIS|GASOLINA|ESTACIONAMENTO|ESTAPAR|SEM PARAR|CONECTCAR|VELOE|PEDAGIO|METRO|ONIBUS|TAXI|MOTORISTA|OFICINA')],
  ['moradia', words('ALUGUEL|CONDOMINIO|ENERGIA|LUZ|ENEL|CEMIG|CPFL|COPEL|CEEE|EQUATORIAL|LIGHT|SABESP|CORSAN|DMAE|SANEPAR|COPASA|COMGAS|AGUA|INTERNET|VIVO|CLARO|TIM|LEROY MERLIN|FERRAGEM')],
  ['mercado', words('SUPERMERCADO|SUPERMERCADOS|SUPERMERC|MERCADO|MERCEARIA|HORTIFRUTI|ATACADAO|ATACADISTA|ASSAI|CARREFOUR|ZAFFARI|PAO DE ACUCAR|SAMS CLUB|ACOUGUE|PADARIA|PANIFICADORA|FEIRA|QUITANDA|OXXO')],
  ['educacao', words('ESCOLA|COLEGIO|FACULDADE|UNIVERSIDADE|CURSO|CURSOS|UDEMY|ALURA|HOTMART|LIVRARIA|LIVRO|LIVROS|PAPELARIA|MENSALIDADE')],
  ['lazer', words('CINEMA|CINEMARK|INGRESSO|INGRESSOS|SYMPLA|EVENTIM|TICKET360|HOTEL|POUSADA|AIRBNB|BOOKING|DECOLAR|LATAM|GOL LINHAS|AZUL LINHAS|STEAM|PLAYSTATION|XBOX|NINTENDO|TEATRO|SHOW|VIAGEM')],
  ['compras', words('RENNER|RIACHUELO|CEA|ZARA|SHEIN|HAVAN|AMERICANAS|CASAS BAHIA|KABUM|DECATHLON|NIKE|ADIDAS|CENTAURO|NETSHOES|IKEA|LOJA|ROUPA|ROUPAS|CALCADOS|PRESENTE')],
];

export const isAmbiguous = desc => !SUBSCRIPTIONS.test(norm(desc)) && AMBIGUOUS.test(norm(desc));
export const isBillPayment = (desc, src, cents) => {
  const s = norm(desc);
  if (src === 'cartao') return cents < 0 && /\b(PAGAMENTO|PAGTO|PGTO)\b/.test(s);
  if (/\bCARTAO (DE )?DEB/.test(s)) return false;
  return /\b(PAGAMENTO|PAGTO|PGTO|PAG|DEB AUT)\b.*\b(FATURA|CARTAO)\b/.test(s) || /^FATURA (DO )?CARTAO/.test(s);
};

// Gasto e entrada do mesmo nome têm regras separadas: uma nunca reclassifica a outra.
export const ruleKey = (desc, cents) => merchant(desc) + (cents < 0 ? '|in' : '');

// Grupo ou null; null vira pergunta para a pessoa.
export function classify({ desc, src, cents }, rules = {}) {
  const rule = rules[ruleKey(desc, cents)] ?? (cents < 0 && !isAmbiguous(desc) && rules[merchant(desc)]); // estorno abate do grupo da compra
  if (rule) return rule;
  if (isBillPayment(desc, src, cents)) return { cat: 'ignorar' };
  const s = norm(desc);
  if (SUBSCRIPTIONS.test(s)) return { cat: 'assinaturas' };
  if (AMBIGUOUS.test(s)) return null;
  const hit = KNOWN.find(([cat, re]) => re.test(s) && (cat !== 'receita' || cents < 0));
  return hit ? { cat: hit[0] } : null;
}

// Perguntas pendentes: uma por estabelecimento; casos ambíguos (Pix, marketplace) um a um.
export function questions(tx) {
  const map = new Map();
  for (const t of tx) if (!t.cat && !t.other) {
    const k = isAmbiguous(t.desc) ? t.id : ruleKey(t.desc, t.cents);
    if (!map.has(k)) map.set(k, []);
    map.get(k).push(t);
  }
  return [...map].map(([key, items]) => ({ key, items }));
}

// Gasto de outra pessoa no cartão emprestado: other = true. Entradas de conta e o que não conta não têm dono a marcar.
export const canMark = t => !NOT_SPENDING.has(t.cat) && (t.cents > 0 || t.src === 'cartao');

// Outra parcela da mesma compra: os números andam junto com os meses das faturas. Bancos arredondam centavos entre parcelas.
const months = r => r.slice(0, 4) * 12 + +r.slice(5, 7);
function gap(a, b) {
  if (!a.inst || !b.inst || a.src !== 'cartao' || b.src !== 'cartao') return 0;
  const [i, n] = a.inst.split('/').map(Number), [j, m] = b.inst.split('/').map(Number);
  return n === m && j - i === months(b.ref) - months(a.ref) && a.cents * b.cents > 0 && Math.abs(a.cents - b.cents) <= n && merchant(a.desc) === merchant(b.desc) ? j - i : 0;
}
// A parcela anterior mais recente decide. Duas compras iguais com donos diferentes: na dúvida, não marca.
export function inheritsOther(t, tx) {
  const past = tx.filter(x => gap(x, t) > 0), near = Math.min(...past.map(x => gap(x, t)));
  return past.length > 0 && past.filter(x => gap(x, t) === near).every(x => x.other);
}
// Parcelas seguintes já importadas; um mês com duas iguais fica de fora.
export function laterParts(t, tx) {
  const next = tx.filter(x => gap(t, x) > 0);
  return next.filter(x => next.filter(y => y.ref === x.ref).length === 1);
}

export function summary(tx, ref) {
  const by = new Map();
  let income = 0, total = 0, others = 0;
  for (const t of tx) {
    if (t.ref !== ref) continue;
    if (t.cat === 'receita') income -= t.cents;
    if (NOT_SPENDING.has(t.cat)) continue;
    if (t.other) { others += t.cents; continue; }
    if (!t.cat && t.cents < 0) continue;
    total += t.cents;
    by.set(t.cat ?? '', (by.get(t.cat ?? '') ?? 0) + t.cents);
  }
  return { total, income, others, groups: [...by].sort((a, b) => b[1] - a[1]) };
}
