// Cofre: AES-256-GCM com chave derivada da senha (PBKDF2). Só o conteúdo cifrado é gravado.
const ITER = 600_000;
const b64 = u8 => { let s = ''; for (let i = 0; i < u8.length; i += 8192) s += String.fromCharCode(...u8.subarray(i, i + 8192)); return btoa(s); };
const raw = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));

async function derive(pw, salt, iter) {
  const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(pw.normalize('NFC')), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: iter }, k,
    { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

export async function newKey(pw) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return { key: await derive(pw, salt, ITER), salt: b64(salt), iter: ITER };
}

export async function seal(k, state, rev) {
  const iv = crypto.getRandomValues(new Uint8Array(12)); // nunca reutilizar com a mesma chave
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, k.key, new TextEncoder().encode(JSON.stringify(state)));
  return { app: 'financas', v: 1, rev, salt: k.salt, iter: k.iter, iv: b64(iv), data: b64(new Uint8Array(data)) };
}

export async function decryptWith(k, rec) {
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: raw(rec.iv) }, k.key, raw(rec.data));
  return JSON.parse(new TextDecoder().decode(plain));
}
export async function decrypt(rec, pw) {
  if (rec?.app !== 'financas' || rec.v !== 1 || !(rec.iter >= ITER && rec.iter <= 5_000_000)) throw new Error('Este arquivo não é um backup do Finanças.');
  try {
    const k = { key: await derive(pw, raw(rec.salt), rec.iter), salt: rec.salt, iter: rec.iter };
    return { k, data: await decryptWith(k, rec) };
  } catch { throw new Error('Senha incorreta ou arquivo danificado.'); }
}
export async function unseal(rec, pw) {
  const { k, data: state } = await decrypt(rec, pw);
  if (!Array.isArray(state?.tx) || !Array.isArray(state.groups) || typeof state.rules !== 'object') throw new Error('Backup com conteúdo inválido.');
  return { k, state };
}

// Compactar antes de cifrar deixa cada sincronização umas 5 vezes menor.
const through = async (u8, t) => new Uint8Array(await new Response(new Blob([u8]).stream().pipeThrough(t)).arrayBuffer());
export const pack = async v => b64(await through(new TextEncoder().encode(JSON.stringify(v)), new CompressionStream('gzip')));
export const unpack = async s => JSON.parse(new TextDecoder().decode(await through(raw(s), new DecompressionStream('gzip'))));

const done = r => new Promise((ok, no) => { r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
async function store(mode) {
  const open = indexedDB.open('financas', 1);
  open.onupgradeneeded = () => open.result.createObjectStore('kv');
  const db = await done(open), t = db.transaction('kv', mode, { durability: 'strict' });
  const finished = new Promise((ok, no) => { t.oncomplete = ok; t.onabort = t.onerror = () => no(t.error); });
  finished.catch(() => {}).finally(() => db.close());
  return { s: t.objectStore('kv'), finished };
}
export async function load() { return done((await store('readonly')).s.get('vault')); }

// Grava só se ninguém gravou depois da revisão lida (outra aba aberta).
export async function save(rec, expected) {
  const { s, finished } = await store('readwrite');
  const cur = await done(s.get('vault'));
  if ((cur?.rev ?? 0) !== expected) throw new Error('Os dados mudaram em outra aba. Bloqueie e abra de novo para continuar.');
  s.put(rec, 'vault');
  await finished;
}
export async function erase() { const { s, finished } = await store('readwrite'); s.delete('vault'); await finished; }
