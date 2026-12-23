// Sincronização: um arquivo cifrado em um repositório privado do GitHub. O GitHub nunca recebe texto legível.
import { seal, decryptWith, pack, unpack } from './vault.js';

const PARTS = ['tx', 'bills', 'groups'];
const FILE = 'financas.json';
const idOf = x => (Array.isArray(x) ? x[0] : x.id);
const sorted = v => (v && typeof v === 'object' && !Array.isArray(v)
  ? Object.fromEntries(Object.keys(v).sort().map(k => [k, sorted(v[k])])) : Array.isArray(v) ? v.map(sorted) : v);
export const canon = v => JSON.stringify(sorted(v)) ?? '';

// Só isto sai do aparelho: chave de acesso e data do backup ficam locais.
export const shared = s => ({ ...Object.fromEntries(PARTS.map(p => [p, [...(s[p] ?? [])].sort((a, b) => (idOf(a) < idOf(b) ? -1 : 1))])), rules: { ...s.rules } });
export const equal = (a, b) => canon(shared(a)) === canon(shared(b));

// União de três vias, item por item. base: última versão comum; null na primeira conexão.
function three(base, local, remote, first) {
  const out = new Map();
  for (const id of new Set([...remote.keys(), ...local.keys()])) {
    const [b, l, r] = [base, local, remote].map(m => canon(m.get(id)));
    let pick;
    if (l === r || l === b) pick = remote.get(id);
    else if (r === b) pick = local.get(id);
    else if (l && r) pick = (first ? remote : local).get(id); // os dois mudaram: vale quem sincroniza por último
    else pick = local.get(id) ?? remote.get(id); // edição vence exclusão
    if (pick !== undefined) out.set(id, pick);
  }
  return out;
}

export function merge(base, local, remote) {
  if (!remote) return shared(local);
  const b = base ?? {}, out = {};
  for (const p of PARTS) {
    const map = s => new Map((s[p] ?? []).map(x => [idOf(x), x]));
    out[p] = [...three(map(b), map(local), map(remote), !base).values()];
  }
  const map = s => new Map(Object.entries(s.rules ?? {}));
  out.rules = Object.fromEntries(three(map(b), map(local), map(remote), !base));
  // O mesmo extrato importado em dois aparelhos tem ids diferentes e a mesma chave: fica um só.
  const byKey = new Map();
  out.tx = out.tx.map(t => ({ ...t })).filter(t => {
    if (t.src === 'manual') return true;
    const seen = byKey.get(t.key);
    if (!seen) { byKey.set(t.key, t); return true; }
    if (t.other) seen.other = true;
    if (!seen.cat && t.cat) { seen.cat = t.cat; if (t.note) seen.note = t.note; }
    return false;
  });
  // Conta paga em um aparelho não volta a ficar aberta por causa do outro.
  const paid = new Set(out.tx.map(t => t.id));
  out.bills = out.bills.filter(x => !paid.has('pay:' + x.id));
  return shared(out);
}

/* ---------- GitHub ---------- */
const fail = (msg, code) => Object.assign(new Error(msg), { code });
export function cleanRepo(s) {
  const r = s.trim().replace(/^https:\/\/github\.com\//i, '').replace(/(\.git)?\/?$/, '');
  if (!/^[\w.-]+\/[\w.-]+$/.test(r)) throw fail('Escreva o repositório como usuario/financas-dados.');
  return r;
}
async function call({ repo, token }, path, body, accept = 'application/vnd.github+json') {
  let res;
  try {
    res = await fetch(`https://api.github.com/repos/${repo}${path}`, {
      method: body ? 'PUT' : 'GET', body: body && JSON.stringify(body), cache: 'no-store', signal: AbortSignal.timeout(30_000), credentials: 'omit', referrerPolicy: 'no-referrer',
      headers: { Authorization: `Bearer ${token}`, Accept: accept, 'X-GitHub-Api-Version': '2022-11-28', ...(body && { 'Content-Type': 'application/json' }) },
    });
  } catch { throw fail('Sem conexão. Suas mudanças serão enviadas depois.', 'offline'); }
  if (res.ok) return res.json();
  if (res.status === 409 || res.status === 422) throw fail('Outro aparelho está sincronizando. Tente de novo.', 'conflict');
  if (res.status === 401) throw fail('A chave de acesso venceu ou foi cancelada. Crie outra e conecte de novo.', 'auth');
  if (res.status === 404) throw fail('Repositório não encontrado, ou a chave não tem acesso a ele.', 'missing');
  if (res.status === 429 || res.headers.get('x-ratelimit-remaining') === '0') throw fail('O GitHub pediu para esperar. Tento de novo mais tarde.', 'wait');
  if (res.status === 403) throw fail('A chave de acesso não pode gravar neste repositório.', 'auth');
  throw fail(`O GitHub respondeu com erro ${res.status}.`, 'server');
}

export async function checkRepo(cfg) {
  const r = await call(cfg, '');
  if (r.private !== true) throw fail('Este repositório é público. Use um repositório privado.');
}
export async function pull(cfg) {
  let f;
  try { f = await call(cfg, '/contents/' + FILE, null, 'application/vnd.github.object+json'); } catch (e) { if (e.code === 'missing') return null; throw e; }
  // Acima de 1 MB a API não devolve o conteúdo junto.
  const content = f.content || (await call(cfg, '/git/blobs/' + f.sha)).content;
  return { sha: f.sha, rec: JSON.parse(atob(content.replace(/\s/g, ''))) };
}
export const push = async (cfg, k, data, sha) => call(cfg, '/contents/' + FILE,
  { message: 'sincronizar', content: btoa(JSON.stringify(await seal(k, { z: await pack(data) }, 0))), ...(sha && { sha }) });

export async function readRemote(k, rec) {
  if (rec.salt !== k.salt) throw fail('A senha da sincronização é outra. Conecte este aparelho de novo.', 'auth');
  return checkData(await unpack((await decryptWith(k, rec)).z));
}
export function checkData(d) {
  if (!PARTS.every(p => Array.isArray(d?.[p])) || typeof d.rules !== 'object') throw fail('O arquivo sincronizado tem conteúdo inválido.');
  return d;
}

/* ---------- Código para conectar outro aparelho: também cifrado com a senha do cofre ---------- */
const url64 = s => s.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export async function makeCode(k, { repo, token }) {
  const r = await seal(k, { repo, token }, 0);
  return [r.iter, ...[r.salt, r.iv, r.data].map(url64)].join('.');
}
export function readCode(text) {
  const m = /(?:^|#c=)(\d{6,7})\.([\w-]{22})\.([\w-]{16})\.([\w-]{40,2000})$/.exec(text.trim());
  if (!m) throw fail('Este código não é do Finanças. Copie de novo no outro aparelho.');
  const std = s => { const x = s.replace(/-/g, '+').replace(/_/g, '/'); return x + '='.repeat((4 - x.length % 4) % 4); };
  return { app: 'financas', v: 1, iter: +m[1], salt: std(m[2]), iv: std(m[3]), data: std(m[4]) };
}
