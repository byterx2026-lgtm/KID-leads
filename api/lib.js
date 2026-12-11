// Biblioteca compartilhada pelas rotas /api/*
// Não contém nenhuma chave real. Todas as credenciais vêm de variáveis de ambiente.
// Busca grátis: TomTom (quando TOMTOM_API_KEY existe) ou OpenStreetMap.
// Não há código de Google Places aqui.

const crypto = require('crypto');
const { createClient } = require('@supabase/supabase-js');

const ORDERING_PLATFORMS = [
  { name: 'iFood', domains: ['ifood.com.br'] },
  { name: 'Pedir Delivery', domains: ['pedir.delivery'] },
  { name: 'Menudino', domains: ['menudino.com', 'app.menudino.com'] },
  { name: 'WhatsMenu', domains: ['whatsmenu.com.br'] },
  { name: 'InstaDelivery', domains: ['instadelivery.com.br'] },
  { name: 'Goomer', domains: ['goomer.app', 'goomer.com.br'] },
  { name: 'Delivery Much', domains: ['deliverymuch.com.br'] },
  { name: 'aiqfome', domains: ['aiqfome.com.br'] },
  // CardápioWeb: link de cardápio/pedidos — conta como site e é excluído.
  { name: 'CardápioWeb', domains: ['cardapioweb.com.br'] },
];

// URL correta do projeto Supabase "KID leads" (endpoint público, NÃO é
// segredo — aparece no painel do Supabase e num print do Pedro).
// Correção de erro de digitação: o valor que foi parar na variável
// SUPABASE_URL do Vercel era "lkzwgqfzfqqtybvdbcsl" (com "vdbcsl"),
// um host que não existe (NXDOMAIN / ENOTFOUND). O certo, conferido no
// print do Supabase do Pedro, é "lkzwgqfzfqqtybvdvcsl" ("vdvcsl").
// Como o Pedro não quer mexer no Vercel, corrigimos aqui, em código:
// se a variável vier vazia ou com o erro de digitação, usamos a certa.
const SUPABASE_URL_CORRETA = 'https://lkzwgqfzfqqtybvdvcsl.supabase.co';

function resolveSupabaseUrl() {
  const env = String(process.env.SUPABASE_URL || '').trim();
  if (!env || env.includes('vdbcsl')) return SUPABASE_URL_CORRETA;
  return env;
}

function getSupabase() {
  const url = resolveSupabaseUrl();
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  return createClient(url, key, { auth: { persistSession: false } });
}

// --- Diagnóstico de erros do Supabase (sem vazar credenciais) ---
// Erros do Supabase (ex.: JWT inválido, tabela inexistente, rede) NÃO
// podem ser devolvidos como "Servidor não configurado": isso esconde a
// causa real. Estas funções formatam a mensagem real, removendo qualquer
// valor que pareça credencial (URL, service_role, ADMIN_SEED_KEY ou
// trechos longos no formato de token/JWT) antes de devolver ao cliente.
function sanitizeErrorText(text) {
  let t = String(text || '');
  // Erros de rede do Node trazem pilha de execução (linhas "at ..." e
  // "Caused by: ..."): remover — a causa está na primeira linha.
  t = t.split('\n').filter((l) => !/^\s*at\s/.test(l) && !/^\s*Caused by:/i.test(l)).join(' ');
  t = t.replace(/\s+/g, ' ').trim();
  for (const v of [process.env.SUPABASE_URL, SUPABASE_URL_CORRETA, process.env.SUPABASE_SERVICE_ROLE_KEY, process.env.ADMIN_SEED_KEY]) {
    if (v && v.length >= 8) t = t.split(v).join('[oculto]');
  }
  // Trechos longos no formato de token/JWT (ex.: eyJhbGciOi...): nunca exibir.
  t = t.replace(/[A-Za-z0-9_-]{32,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, '[token oculto]');
  t = t.replace(/sb_(secret|publishable)_[A-Za-z0-9_-]+/g, '[token oculto]');
  return t.slice(0, 300);
}

function describeSupabaseError(e) {
  if (!e) return { message: 'Erro desconhecido no Supabase.', code: null, details: null, hint: null };
  return {
    message: sanitizeErrorText(e.message || e.msg || String(e)),
    code: e.code ? sanitizeErrorText(String(e.code)) : (e.status ? String(e.status) : null),
    details: e.details ? sanitizeErrorText(e.details) : null,
    hint: e.hint ? sanitizeErrorText(e.hint) : null,
  };
}

// Corpo de resposta 500 com a mensagem REAL do Supabase, já higienizada.
// EXCEÇÃO: erro de permissão (42501 / "permission denied") — o painel
// do Admin e a tela de login mostravam o texto em inglês do banco, que
// o Pedro não entende. Aqui ele vira português claro, com o comando
// exato que libera as tabelas no SQL Editor do Supabase. Sem o GRANT,
// criar/listar Keys de cliente e salvar status de leads não funcionam
// (o login de admin continua funcionando pelo fallback da ADMIN_SEED_KEY).
function mensagemPermissaoNegada() {
  return 'Permissão negada no banco: as tabelas de Keys e leads ainda não liberaram acesso para a chave do servidor. No SQL Editor do Supabase, cole e aperte Run: GRANT ALL ON public.keys TO service_role; GRANT ALL ON public.leads TO service_role;';
}

function supabaseErrorResponse(e) {
  const d = describeSupabaseError(e);
  if (isPermissionError(e)) {
    const body = { error: mensagemPermissaoNegada() };
    if (d.code) body.code = d.code;
    return body;
  }
  const parts = [d.message];
  if (d.details) parts.push(`Detalhes: ${d.details}`);
  if (d.hint) parts.push(`Dica: ${d.hint}`);
  const body = { error: `Erro no Supabase: ${parts.join(' ')}` };
  if (d.code) body.code = d.code;
  return body;
}

// Cria a Key de admin inicial (ADMIN_SEED_KEY) se ainda não existir
// nenhuma Key de admin no banco. Idempotente e compartilhada: roda tanto
// no Express (server.js, via middleware /api) quanto nas funções
// serverless isoladas da Vercel (api/auth.js, api/keys.js), que NÃO
// passam pelo middleware do Express — sem isso, no deploy a seed nunca
// rodava e a Key de admin não existia no banco.
// Devolve { seeded } ou { seeded: false, error } — nunca joga a
// credencial no erro e nunca lança (o chamador decide o que fazer).
// Se falhar por erro real do Supabase, permite nova tentativa na
// próxima requisição (o cache por processo é limpo nesse caso).
let seedPromise = null;
async function ensureAdminSeed() {
  if (seedPromise) return seedPromise;
  seedPromise = (async () => {
    const seed = process.env.ADMIN_SEED_KEY;
    const supabase = getSupabase();
    if (!seed) return { seeded: false, reason: 'ADMIN_SEED_KEY não definida' };
    if (!supabase) return { seeded: false, reason: 'Supabase não configurado' };
    try {
      const { data, error } = await supabase.from('keys').select('id').eq('type', 'admin').limit(1);
      if (error) return { seeded: false, error: describeSupabaseError(error) };
      if (data && data.length) return { seeded: false, reason: 'admin já existe' };
      const { error: insErr } = await supabase.from('keys').insert({
        key: String(seed).trim().toUpperCase(),
        type: 'admin',
        label: 'Admin principal',
        active: true,
        expires_at: expiresAtFromDays(365),
      });
      if (insErr) return { seeded: false, error: describeSupabaseError(insErr) };
      console.log('Key de admin inicial criada no banco (a partir de ADMIN_SEED_KEY).');
      return { seeded: true };
    } catch (e) {
      return { seeded: false, error: describeSupabaseError(e) };
    }
  })();
  seedPromise.then((r) => { if (r && r.error) seedPromise = null; }).catch(() => { seedPromise = null; });
  return seedPromise;
}

function normalizarChave(valor) {
  return String(valor || '').trim().toUpperCase();
}

// Dias inteiros que faltam até a data de expiração (null = sem prazo).
function daysRemaining(expiresAt) {
  if (!expiresAt) return null;
  const ms = new Date(expiresAt).getTime() - Date.now();
  return Math.floor(ms / 86400000);
}

// Data de expiração a partir de hoje + N dias.
function expiresAtFromDays(days) {
  const n = parseInt(days, 10);
  if (!n || n < 1) return null;
  return new Date(Date.now() + n * 86400000).toISOString();
}

const DDDS_BRASIL = new Set([11, 12, 13, 14, 15, 16, 17, 18, 19, 21, 22, 24, 27, 28, 31, 32, 33, 34, 35, 37, 38, 41, 42, 43, 44, 45, 46, 47, 48, 49, 51, 53, 54, 55, 61, 62, 63, 64, 65, 66, 67, 68, 69, 71, 73, 74, 75, 77, 79, 81, 82, 83, 84, 85, 86, 87, 88, 89, 91, 92, 93, 94, 95, 96, 97, 98, 99]);

function isMobileBrazilian(displayPhone, e164Phone) {
  // Celular brasileiro: DDD válido (2 dígitos) + 9 + 8 dígitos.
  // Ex.: +55 47 9XXXX-XXXX -> e164 com 13 dígitos
  // O DDD tem que existir de verdade: sem isso, um número como
  // "02 95733-2601" (DDD 02 não existe) passava no regex antigo.
  const digits = String(e164Phone || displayPhone || '').replace(/\D/g, '');
  const local = digits.startsWith('55') ? digits.slice(2) : digits;
  const m = /^(\d{2})9\d{8}$/.exec(local);
  return Boolean(m) && DDDS_BRASIL.has(parseInt(m[1], 10));
}

function detectOrderingPlatform(website) {
  if (!website) return '';
  const lower = String(website).toLowerCase();
  for (const p of ORDERING_PLATFORMS) {
    if (p.domains.some((d) => lower.includes(d))) return p.name;
  }
  return '';
}

// Uma URL que é só perfil de rede social (Instagram, Facebook,
// TikTok, link de WhatsApp, Linktree) NÃO é site próprio — é rede
// social, e rede social sem site continua sendo lead. Só é site de
// verdade uma URL que não é rede social nem plataforma de pedidos.
function ehUrlRedeSocial(url) {
  const u = String(url || '').toLowerCase();
  return u.includes('instagram.com') || u.includes('facebook.com') || u.includes('fb.com')
    || u.includes('twitter.com') || u.includes('x.com') || u.includes('tiktok.com')
    || u.includes('wa.me') || u.includes('linktr.ee');
}

// Analisa o campo de site do mapa (pode ter várias URLs separadas
// por ";" ou ","): tem site se alguma parte for site de verdade ou
// plataforma de pedidos. Rede social sozinha não conta como site.
function analisarSite(website) {
  const partes = String(website || '').split(/[;,]/).map((s) => s.trim()).filter(Boolean);
  let platform = '';
  let siteReal = '';
  for (const p of partes) {
    const plat = detectOrderingPlatform(p);
    if (plat) { platform = plat; continue; }
    if (ehUrlRedeSocial(p)) continue;
    if (p) siteReal = siteReal || p;
  }
  return { hasSite: Boolean(siteReal) || Boolean(platform), platform, siteReal: siteReal || null };
}

// --- Lista de bloqueio: leads que NÃO podem aparecer ---
// Nomes verificados à mão e reprovados — o telefone do mapa não
// confere ou o comércio não foi achado em lugar nenhum. O mapa
// (OSM) continua devolvendo esses registros, então o bloqueio é
// aqui, em código: nenhum deles vira lead, por nenhuma origem
// (mapa, web ou fallback por nome). Para desbloquear um nome,
// confirme o número real do negócio e apague a linha.
// - X do Gaúcho: o celular do mapa (+55 47 99140-5107) não confere —
//   na web o comércio aparece com outro endereço (Rua Canelinha) e
//   só o fixo 47 3278-1031. Não usar esse celular.
// - Assado's Três Rios: não foi achado em mapa nem na web — sem
//   verificação, não usar.
const LEADS_BLOQUEADOS = [
  { nome: "X do Gaúcho", motivo: 'telefone do mapa não confere (só fixo 47 3278-1031 na web)' },
  { nome: "Assado's Três Rios", motivo: 'comércio não encontrado em mapa nem na web' },
];

function normalizarNome(nome) {
  return String(nome || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
}

function leadBloqueado(nome) {
  const n = normalizarNome(nome);
  if (!n) return false;
  return LEADS_BLOQUEADOS.some((b) => {
    const alvo = normalizarNome(b.nome);
    return n === alvo || n.includes(alvo) || alvo.includes(n);
  });
}

function normalizePhone(displayPhone, e164Phone) {
  const digits = String(e164Phone || displayPhone || '').replace(/\D/g, '');
  if (!digits) return { display: '', e164: '' };
  const e164 = digits.startsWith('55') ? digits : `55${digits}`;
  // Formata +55 DD 9XXXX-XXXX quando tiver 13 dígitos.
  let display = `+${e164}`;
  if (/^55\d{11}$/.test(e164)) {
    display = `+55 ${e164.slice(2, 4)} ${e164.slice(4, 9)}-${e164.slice(9)}`;
  }
  return { display, e164 };
}

// --- Fallback da Key de admin (ADMIN_SEED_KEY) ---
// Se a consulta à tabela public.keys no Supabase falhar e a chave
// enviada for EXATAMENTE a ADMIN_SEED_KEY (variável de ambiente do
// servidor, nunca escrita no código), o servidor confia na variável
// de ambiente e devolve a Key de admin válida, em vez de lançar o erro.
// Caso ao vivo: "permission denied for table keys" (42501) porque
// falta o GRANT SELECT ON public.keys TO service_role no banco —
// o GRANT só pode ser rodado no SQL Editor do Supabase, e o Pedro
// não quer abrir o Supabase. Sem este fallback, nem o admin consegue
// entrar. No sandbox, a mesma falha aparece como "Invalid API key" /
// falha de rede com chave falsa — o fallback cobre esses casos também.
// Só a Key de admin inicial tem este fallback; qualquer outra chave
// continua devolvendo o erro real do Supabase (ou 401, se inválida).
// Sem saber o valor secreto de ADMIN_SEED_KEY, ninguém ganha admin
// por aqui — e a criação/lista de Keys de cliente no Admin continua
// precisando do Supabase (e do GRANT) para funcionar.
function isPermissionError(e) {
  if (!e) return false;
  if (String(e.code || '') === '42501') return true;
  const text = `${e.message || ''} ${e.details || ''} ${e.hint || ''}`.toLowerCase();
  return text.includes('permission denied');
}

// Supabase inalcançável / chave de API inválida (ex.: no sandbox, com
// chave falsa, o cliente devolve "Invalid API key" ou "fetch failed"):
// o banco não conseguiu validar nada — mesma situação prática da
// permissão negada para a Key de admin inicial.
function isSupabaseUnavailable(e) {
  if (!e) return false;
  const text = `${e.message || ''} ${e.details || ''} ${e.hint || ''}`.toLowerCase();
  return text.includes('fetch failed') || text.includes('invalid api key')
    || text.includes('network') || text.includes('econnrefused')
    || text.includes('enotfound') || text.includes('timeout');
}

// O fallback da Key de admin só vale quando o Supabase falhou de um
// jeito que impede qualquer validação (permissão negada ou banco
// inalcançável). Outros erros continuam sendo lançados.
function shouldFallbackForSeed(e) {
  return isPermissionError(e) || isSupabaseUnavailable(e);
}

function matchesAdminSeed(key) {
  const seed = process.env.ADMIN_SEED_KEY;
  if (!seed) return false;
  const a = normalizarChave(key);
  const b = normalizarChave(seed);
  if (!a || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function adminSeedRow() {
  return {
    key: normalizarChave(process.env.ADMIN_SEED_KEY),
    type: 'admin',
    label: 'Admin principal',
    active: true,
    expires_at: expiresAtFromDays(365),
  };
}

// --- Chaves de cliente sem banco (stateless) ---
// Criar/listar Keys de cliente no Admin está bloqueado porque a tabela
// public.keys nega acesso ao service_role (42501, falta o GRANT no
// Supabase) e o Pedro não consegue fazer o login do GitHub para rodar
// o GRANT. Em vez de deixar ele sem vender, as chaves de CLIENTE
// passam a ser "stateless": a própria chave carrega o prazo de
// validade e um checksum HMAC com o segredo do servidor, então o
// servidor valida sem consultar nenhuma tabela.
// Formato: KID-C-<expiração em base36>.<rótulo em hex>-<checksum de 12 hex>
// Tudo em maiúsculas (a validação normaliza a chave para maiúsculas),
// então base36 e hex continuam decodificáveis. O rótulo é só um nome
// para o Pedro identificar o cliente; não é segredo.
// Segurança: sem o segredo do servidor (SUPABASE_SERVICE_ROLE_KEY,
// só em variável de ambiente, nunca no código) ninguém forja uma
// chave — o checksum não bate. Chave vencida é recusada. Chave de
// ADMIN nunca é stateless: admin continua só pela ADMIN_SEED_KEY /
// banco. Limite honesto: sem o banco, uma chave stateless NÃO pode
// ser revogada antes de expirar — só dá para esperar o prazo acabar
// (o Admin avisa isso). Se o segredo do servidor mudar, as chaves
// stateless antigas param de valer.
const PREFIXO_CHAVE_ESTATELESS = 'KID-C-';

function ehChaveEstateless(keyValue) {
  return normalizarChave(keyValue).startsWith(PREFIXO_CHAVE_ESTATELESS);
}

// Segredo do servidor para assinar as chaves stateless: o mesmo
// service_role key do Vercel; se não houver, usa a ADMIN_SEED_KEY
// (também só em variável de ambiente). Nunca vai para o código nem
// para nenhuma resposta.
function segredoEstateless() {
  return process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.ADMIN_SEED_KEY || '';
}

function checksumEstateless(payload) {
  const segredo = segredoEstateless();
  if (!segredo) return null;
  return crypto.createHmac('sha256', segredo).update(payload).digest('hex').slice(0, 12).toUpperCase();
}

// Decodifica o formato KID-C-... e confere o checksum. Devolve
// { expiraUnix, label, checksumOk } ou null se o formato for inválido.
function decodificarChaveEstateless(keyValue) {
  const key = normalizarChave(keyValue);
  if (!key.startsWith(PREFIXO_CHAVE_ESTATELESS)) return null;
  const resto = key.slice(PREFIXO_CHAVE_ESTATELESS.length);
  const m = /^([0-9A-Z]+)\.([0-9A-F]*)-([0-9A-F]{12})$/.exec(resto);
  if (!m) return null;
  const payload = `${m[1]}.${m[2]}`;
  const esperado = checksumEstateless(payload);
  if (!esperado) return null;
  const a = Buffer.from(m[3], 'utf8');
  const b = Buffer.from(esperado, 'utf8');
  // Comparação em tempo constante para não vazar o checksum.
  const checksumOk = a.length === b.length && crypto.timingSafeEqual(a, b);
  const expiraUnix = parseInt(m[1], 36);
  if (!Number.isFinite(expiraUnix)) return null;
  let label = '';
  try { label = Buffer.from(m[2], 'hex').toString('utf8'); } catch (e) { label = ''; }
  return { expiraUnix, label, checksumOk };
}

// Gera uma chave de cliente stateless válida por N dias a partir de
// uma data de expiração exata (usada pela renovação: expiração atual
// + dias). Devolve a chave ou null se não houver segredo no servidor.
function gerarChaveEstatelessAte(label, expiresAt) {
  // Arredonda para cima: sem isso, truncar para segundos tira até 1 s
  // e uma chave de 30 dias mostrava "29 dias restantes" no login.
  const expiraUnix = Math.ceil(new Date(expiresAt).getTime() / 1000);
  if (!Number.isFinite(expiraUnix) || expiraUnix * 1000 <= Date.now()) return null;
  const payload = `${expiraUnix.toString(36).toUpperCase()}.${Buffer.from(String(label || '').trim(), 'utf8').toString('hex').toUpperCase()}`;
  const checksum = checksumEstateless(payload);
  if (!checksum) return null;
  return `${PREFIXO_CHAVE_ESTATELESS}${payload}-${checksum}`;
}

// Gera uma chave de cliente stateless válida por durationDays dias
// a partir de agora. Devolve a chave ou null (duração inválida ou
// sem segredo no servidor).
function gerarChaveEstateless(label, durationDays) {
  const dias = parseInt(durationDays, 10);
  if (!Number.isInteger(dias) || dias < 1) return null;
  return gerarChaveEstatelessAte(label, new Date(Date.now() + dias * 86400000));
}

// Valida uma chave stateless: checksum certo e dentro do prazo.
// Devolve { ok, type:'cliente', label, expiresAt, daysRemaining }
// ou null (forjada, malformada ou vencida).
function verificarChaveEstateless(keyValue) {
  const d = decodificarChaveEstateless(keyValue);
  if (!d || !d.checksumOk) return null;
  if (d.expiraUnix * 1000 <= Date.now()) return null;
  const expiresAt = new Date(d.expiraUnix * 1000).toISOString();
  return { ok: true, type: 'cliente', label: d.label, expiresAt, daysRemaining: daysRemaining(expiresAt) };
}

// Linha no formato do banco (para verifyKey devolver igual às do
// Supabase). Null se a chave não for uma stateless válida.
function linhaChaveEstateless(keyValue) {
  const v = verificarChaveEstateless(keyValue);
  if (!v) return null;
  return { key: normalizarChave(keyValue), type: 'cliente', label: v.label, active: true, expires_at: v.expiresAt };
}

// Valida a Key no Supabase. Rejeita se não existir, se estiver inativa
// OU se a data de expiração já passou (expires_at <= agora).
// Lança erro com código SUPABASE_NAO_CONFIGURADO quando o Supabase
// não foi configurado (sem URL ou sem service_role key).
// Se a consulta falhar (ex.: permission denied 42501 por falta de
// GRANT) e a chave for a ADMIN_SEED_KEY, devolve a Key de admin do
// fallback acima, em vez de lançar o erro. Qualquer outra chave
// devolve null (inválida) nesse caso — o banco não conseguiu validar
// nada, e o erro cru do banco não pode virar 500 na tela de login.
// Outros erros (ex.: tabela inexistente) continuam sendo lançados.
async function verifyKey(keyValue) {
  const key = normalizarChave(keyValue);
  if (!key) return null;
  // Chave de cliente sem banco (KID-C-...): valida pelo checksum e
  // pelo prazo, sem tocar no Supabase — é assim que as chaves
  // criadas no Admin funcionam enquanto a tabela do banco está sem
  // permissão. Formato certo mas checksum errado = chave forjada:
  // inválida, sem cair no banco.
  if (ehChaveEstateless(key)) return linhaChaveEstateless(key);
  const supabase = getSupabase();
  if (!supabase) {
    const e = new Error('Supabase não configurado');
    e.code = 'SUPABASE_NAO_CONFIGURADO';
    throw e;
  }
  let data;
  let error;
  try {
    ({ data, error } = await supabase
      .from('keys')
      .select('key, type, label, active, expires_at')
      .eq('key', key)
      .maybeSingle());
  } catch (e) {
    // Falha de rede / cliente Supabase: a Key de admin inicial vale
    // pelo fallback; qualquer outra chave NÃO pode ser validada no
    // banco (as stateless já foram checadas antes, no início desta
    // função) — devolve inválida (401), em vez do erro cru do banco.
    if (shouldFallbackForSeed(e)) {
      if (matchesAdminSeed(key)) return adminSeedRow();
      return null;
    }
    throw e;
  }
  if (error) {
    if (shouldFallbackForSeed(error)) {
      if (matchesAdminSeed(key)) return adminSeedRow();
      return null;
    }
    throw error;
  }
  if (!data) return null;
  if (!data.active) return null;
  if (data.expires_at && new Date(data.expires_at).getTime() <= Date.now()) return null;
  return data;
}

// Verifica se uma Key existe mas está vencida (para a mensagem certa no login).
async function isKeyExpired(keyValue) {
  const key = normalizarChave(keyValue);
  if (!key) return false;
  // Stateless: vencida só se o checksum for válido e o prazo passou
  // (forjada não é "vencida", é inválida).
  if (ehChaveEstateless(key)) {
    const d = decodificarChaveEstateless(key);
    return Boolean(d && d.checksumOk && d.expiraUnix * 1000 <= Date.now());
  }
  const supabase = getSupabase();
  if (!supabase) return false;
  const { data } = await supabase
    .from('keys')
    .select('expires_at')
    .eq('key', key)
    .maybeSingle();
  if (!data || !data.expires_at) return false;
  return new Date(data.expires_at).getTime() <= Date.now();
}

async function requireAdmin(req, res) {
  const keyValue = req.headers['x-api-key'] || req.body?.key;
  let key;
  try {
    key = await verifyKey(keyValue);
  } catch (e) {
    if (e && e.code === 'SUPABASE_NAO_CONFIGURADO') {
      res.status(500).json({ error: 'Servidor de Keys não configurado. Configure SUPABASE_URL e SUPABASE_SERVICE_ROLE_KEY.' });
    } else {
      // Erro real do Supabase (ex.: JWT inválido, tabela inexistente):
      // mostrar a causa, nunca a mensagem genérica de "não configurado".
      res.status(500).json(supabaseErrorResponse(e));
    }
    return null;
  }
  if (!key || key.type !== 'admin') {
    res.status(403).json({ error: 'Acesso negado. É preciso uma Key de administrador ativa.' });
    return null;
  }
  return key;
}

// Busca grátis: OpenStreetMap + busca na web (grátis, sem chave).
// Provedor primário é o TomTom (ver searchPlacesTomTom abaixo), quando
// TOMTOM_API_KEY está em variável de ambiente — sem a chave, a busca
// continua 100% OpenStreetMap, como antes.
// O OSM sozinho tem poucos comércios com celular cadastrado em
// Joinville (numa lista completa de ~166 comércios, só 6 tinham
// celular no mapa) — por isso a lista ficava vazia. Agora a busca
// pega a lista COMPLETA de comércios sem site do nicho e, para os
// que não têm telefone no mapa, procura o número na web (DuckDuckGo
// e Bing, sem API paga e sem Google Places): só entra na lista o
// número realmente encontrado na web para aquele comércio — nenhum
// número é inventado.
const OSM_USER_AGENT = 'KID-Leads/2.0 (prospeccao-local Joinville, SC)';
const NICHE_OSM_FILTERS = {
  lanchonete: [['amenity', 'fast_food'], ['amenity', 'restaurant'], ['amenity', 'cafe']],
  pizzaria: [['amenity', 'fast_food', 'pizza'], ['amenity', 'restaurant', 'pizza']],
  hamburgueria: [['amenity', 'fast_food', 'burger'], ['amenity', 'restaurant', 'burger']],
  restaurante: [['amenity', 'restaurant']],
  salao: [['shop', 'hairdresser'], ['shop', 'beauty']],
  barbearia: [['shop', 'hairdresser']],
  petshop: [['shop', 'pet']],
  academia: [['leisure', 'fitness_centre']],
  loja: [['shop', 'clothes']],
  loja_roupas: [['shop', 'clothes']],
  outro: [['amenity', 'fast_food'], ['amenity', 'restaurant'], ['shop', null]],
};

const NICHE_LABELS = {
  lanchonete: 'lanchonete',
  pizzaria: 'pizzaria',
  hamburgueria: 'hamburgueria',
  restaurante: 'restaurante',
  salao: 'salão de beleza',
  barbearia: 'barbearia',
  petshop: 'pet shop',
  academia: 'academia',
  loja: 'loja de roupas',
  loja_roupas: 'loja de roupas',
  outro: 'comércio',
};

const OVERPASS_MIRRORS = [
  // Ordem SEQUENCIAL (um por vez, 20 s cada, até um devolver JSON
  // válido com elementos). O paralelo "vence o mais rápido" causava
  // variação: numa rodada vinham Rei do Pastel + X do Gaúcho, noutra
  // só Rei do Pastel, porque cada espelho tem dados/estados
  // diferentes. Sequencial é determinístico: o primeiro espelho que
  // responde vale, e só se ele falhar o próximo é tentado.
  // mail.ru: o caminho SEM /api/interpreter devolve 405; COM
  // /api/interpreter o endpoint existe (400 sem parâmetro = vivo).
  // kumi/private.coffee devolviam XML de erro com HTTP 200 quando o
  // banco deles estava quebrado — lerJsonSeguro trata isso como falha
  // do espelho, sem quebrar a busca. Nenhum espelho aqui é pago.
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
  'https://overpass.nchc.org.tw/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
];

// Chaves de telefone do OSM: o negócio pode ter o número em "phone",
// "contact:phone" ou "contact:mobile". A busca phone-first foi
// ABANDONADA (2026-12-07): ela devolvia 1-2 leads e, quando o
// Overpass caía, zero — a tela do Pedro ficava vazia. Agora a busca
// pede a lista COMPLETA do nicho (sem filtro de telefone) e os
// sem-telefone são enriquecidos pela busca na web (ver
// enriquecerViaWeb). PHONE_KEYS fica só para ler as tags do mapa.
const PHONE_KEYS = ['phone', 'contact:phone', 'contact:mobile'];

// fetch com tempo limite. O fetch do Node 18+ aceita AbortSignal.timeout.
async function fetchComTempo(url, opcoes, tempoMs) {
  const limite = tempoMs || 25000;
  const controle = new AbortController();
  const timer = setTimeout(() => controle.abort(), limite);
  try {
    const resp = await fetch(url, { ...(opcoes || {}), signal: controle.signal });
    return resp;
  } finally {
    clearTimeout(timer);
  }
}

function esperar(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// --- Parse JSON seguro (correção do erro "Unexpected token '<'") ---
// Espelhos do Overpass devolvem página de erro em XML/HTML com HTTP 200
// (ex.: kumi: "<?xml version..." com "runtime error: open64...") e o
// Nominatim pode devolver página HTML de erro quando é limitado.
// res.json() direto quebra com "Unexpected token '<', ..." e esse erro
// cru chegava até a tela do Pedro. Aqui, qualquer resposta que não seja
// JSON vira falha daquele serviço (nunca uma exceção crua com "<") e o
// chamador tenta o próximo espelho / o fallback por nome.
async function lerJsonSeguro(res) {
  const texto = await res.text();
  const t = texto.trim();
  if (!t.startsWith('{') && !t.startsWith('[')) {
    const e = new Error('RESPOSTA_NAO_JSON');
    e.code = 'RESPOSTA_NAO_JSON';
    throw e;
  }
  try {
    return JSON.parse(t);
  } catch (e) {
    const err = new Error('RESPOSTA_NAO_JSON');
    err.code = 'RESPOSTA_NAO_JSON';
    throw err;
  }
}

// Mensagem final para o Pedro: português simples, sem "Unexpected
// token", sem "<", sem pilha de erro. Nunca devolve o erro cru.
function erroBuscaAmigavel(e) {
  if (e && String(e.message || '').includes('REGIAO_NAO_ENCONTRADA_OSM')) {
    return 'Não encontrei essa região. Confira o nome da cidade e tente de novo.';
  }
  return 'A busca gratuita está indisponível no momento. Tente de novo em alguns minutos.';
}

// Extrai telefone/site das extratags do Nominatim (tags do OSM).
// Nunca inventa telefone: só devolve o que o mapa realmente tem.
function telefoneDeExtratags(extratags) {
  const t = extratags || {};
  const raw = t['contact:phone'] || t.phone || t['contact:mobile'] || t.telephone || t['contact:telephone'] || '';
  // Site: website, contact:website, link de cardápio (website:menu —
  // página de pedidos conta como site) e url genérica do OSM.
  const website = t.website || t['contact:website'] || t['website:menu'] || t['contact:website:menu'] || t.url || '';
  return { rawPhone: String(raw || ''), website: String(website || '') };
}

function leadDeTags({ name, address, rawPhone, phone, displayPhone, website, region, neighborhood }) {
  // Aceita tanto { rawPhone } (Overpass/Nominatim) quanto um lead já
  // montado { phone, displayPhone } (2ª passada do fallback).
  const firstPhone = String(rawPhone || displayPhone || phone || '').split(';')[0].trim();
  const { display, e164 } = normalizePhone(firstPhone, '');
  // Site de verdade ou plataforma de pedidos (analisarSite): link de
  // cardápio e URL de rede social sozinha NÃO contam igual — rede
  // social sem site continua sendo lead.
  const analise = analisarSite(website);
  const hasSite = analise.hasSite;
  const platform = analise.platform;
  return {
    name,
    address: address || region,
    neighborhood: neighborhood || '',
    phone: e164 || '',
    displayPhone: display || '',
    rating: null,
    website: analise.siteReal,
    orderingPlatform: platform || null,
    hasSite,
    status: 'Novo',
  };
}

// REGRA DURA (Pedro, 2026-12-07): todo resultado de busca é SÓ lead
// SEM site E COM celular/WhatsApp. Sem exceções: sem-telefone e
// com-site NÃO entram na lista principal — nem na API, nem na tela.
// Se nenhum lead assim for achado, a lista fica vazia com a mensagem
// abaixo, e nenhum número é inventado.
const MSG_NENHUM_LEAD = 'Nenhum lead sem site e com WhatsApp encontrado nesta busca – tente outro nicho, bairro ou raio maior';

function somenteLeadsValidos(resultado) {
  const leads = (resultado.leads || []).filter((l) => l && !l.hasSite && l.phone && isMobileBrazilian(l.displayPhone, l.phone) && !leadBloqueado(l.name));
  return {
    leads,
    excluded: [],
    noPhone: [],
    totalFound: resultado.totalFound || 0,
    enriquecidosWeb: resultado.enriquecidosWeb || 0,
    source: resultado.source || 'openstreetmap',
    fallback: !!resultado.fallback,
    aviso: resultado.aviso || '',
    message: leads.length ? '' : MSG_NENHUM_LEAD,
  };
}

// Divide itens (do Overpass ou do Nominatim) em leads com celular,
// excluídos (com site) e sem-telefone. Uso interno: a API só devolve
// os leads válidos (ver somenteLeadsValidos) — excluídos e sem-telefone
// existem só para classificar, nunca vão para a resposta.
function dividirPorTelefone(itens, region, neighborhood, wanted) {
  const leads = [];
  const excluded = [];
  const noPhone = [];
  const seen = new Set();
  for (const it of itens || []) {
    const lead = leadDeTags({ ...it, region, neighborhood });
    if (!lead.name) continue;
    // Bloqueados (telefone não confere / sem verificação): nunca
    // viram lead, nem candidato a enriquecimento.
    if (leadBloqueado(lead.name)) continue;
    const chave = `${lead.name.toLowerCase()}|${lead.phone || lead.address}`;
    if (seen.has(chave)) continue;
    seen.add(chave);
    if (lead.phone && isMobileBrazilian(lead.displayPhone, lead.phone)) {
      if (lead.hasSite) excluded.push(lead);
      else leads.push(lead);
    } else {
      noPhone.push(lead);
    }
  }
  return {
    leads: leads.slice(0, wanted),
    excluded: excluded.slice(0, wanted),
    noPhone: noPhone.slice(0, 100),
  };
}

async function geocodeOSM(query) {
  const url = `https://nominatim.openstreetmap.org/search?format=json&limit=1&q=${encodeURIComponent(query)}`;
  const res = await fetchComTempo(url, { headers: { 'User-Agent': OSM_USER_AGENT } });
  if (!res.ok) throw new Error(`NOMINATIM_ERRO_${res.status}`);
  const data = await lerJsonSeguro(res);
  if (!data.length) throw new Error('REGIAO_NAO_ENCONTRADA_OSM');
  // boundingbox do Nominatim: [sul, norte, oeste, leste] (strings).
  let bbox = null;
  const bb = data[0].boundingbox;
  if (Array.isArray(bb) && bb.length === 4) {
    const [sul, norte, oeste, leste] = bb.map((v) => parseFloat(v));
    if ([sul, norte, oeste, leste].every((v) => Number.isFinite(v))) bbox = { sul, norte, oeste, leste };
  }
  return { lat: parseFloat(data[0].lat), lon: parseFloat(data[0].lon), bbox };
}

// Fallback por nome: busca no Nominatim e devolve comércios reais
// (nome + endereço). Com extratags=1, quando o mapa tem telefone ou
// site cadastrado eles já vêm junto — nenhum número é inventado.
async function searchByName({ region, neighborhood, niche, quantity }) {
  const rotulo = NICHE_LABELS[niche] || NICHE_LABELS.outro;
  const texto = [rotulo, neighborhood, region].filter(Boolean).join(' ');
  const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&extratags=1&addressdetails=1&limit=50&q=${encodeURIComponent(texto)}`;
  const res = await fetchComTempo(url, { headers: { 'User-Agent': OSM_USER_AGENT } });
  if (!res.ok) throw new Error(`NOMINATIM_ERRO_${res.status}`);
  const data = await lerJsonSeguro(res);
  const vistos = new Set();
  const itens = [];
  const wanted = Math.min(Math.max(parseInt(quantity, 10) || 10, 1), 50);
  for (const item of data || []) {
    const name = String(item.name || (item.display_name || '').split(',')[0] || '').trim();
    if (!name) continue;
    const chave = name.toLowerCase();
    if (vistos.has(chave)) continue;
    vistos.add(chave);
    const { rawPhone, website } = telefoneDeExtratags(item.extratags);
    itens.push({ name, address: item.display_name || region, rawPhone, website });
    if (itens.length >= wanted * 2) break;
  }
  return itens;
}

// Enriquece os sem-telefone do fallback: para cada nome, uma busca
// por nome no Nominatim com extratags, tentando achar o telefone que
// a busca geral não trouxe. Respeita o limite do Nominatim (1 req/s):
// sequencial, com pausa de 1 s entre as consultas. Nunca inventa
// telefone — só usa o que o mapa devolve.
async function enriquecerTelefones(noPhone, region, quantity) {
  const wanted = Math.min(Math.max(parseInt(quantity, 10) || 10, 1), 50);
  const alvos = (noPhone || []).slice(0, wanted);
  const restantes = (noPhone || []).slice(wanted);
  const achados = [];
  for (const item of alvos) {
    try {
      const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&extratags=1&addressdetails=1&limit=3&q=${encodeURIComponent(`${item.name}, ${region}`)}`;
      const res = await fetchComTempo(url, { headers: { 'User-Agent': OSM_USER_AGENT } }, 8000);
      if (res.ok) {
        const data = await lerJsonSeguro(res);
        const melhor = (data || []).find((d) => String(d.name || '').toLowerCase().includes(item.name.toLowerCase().split(' ')[0])) || (data || [])[0];
        if (melhor) {
          const { rawPhone, website } = telefoneDeExtratags(melhor.extratags);
          if (rawPhone || website) {
            achados.push({ name: item.name, address: melhor.display_name || item.address, rawPhone: rawPhone || item.displayPhone || item.phone || '', website: website || item.website || '' });
            await esperar(1000);
            continue;
          }
        }
      }
    } catch (e) {
      // Falha de enriquecimento de UM comércio não derruba a busca.
    }
    achados.push(item);
    await esperar(1000);
  }
  return achados.concat(restantes);
}

// --- Enriquecimento de telefone pela busca na web (grátis, sem API) ---
// O OSM tem poucos comércios com celular em Joinville, mas o número
// deles quase sempre existe na web (site de avaliações, Instagram,
// Facebook, listas de comércios). Para cada comércio sem site e sem
// telefone no mapa, procuramos "<nome> <cidade> telefone WhatsApp"
// no DuckDuckGo HTML e, se não achar, no Bing, e extraímos o celular
// do texto dos resultados. NUNCA inventamos número: só entra o número
// que apareceu de fato nos resultados da busca daquele comércio, e
// só vale se aparecer perto do nome do comércio no texto (para não
// pegar o telefone de outro comércio da mesma página).
const WEB_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';
const PALAVRAS_GENERICAS = new Set(['lanchonete', 'lanches', 'restaurante', 'pizzaria', 'hamburgueria', 'bar', 'cafe', 'cafeteria', 'pet', 'shop', 'petshop', 'salao', 'barbearia', 'academia', 'loja', 'mercearia', 'padaria', 'sorveteria', 'espetinho', 'pastelaria', 'doceria', 'confeitaria', 'churrascaria', 'marmita', 'delivery', 'comercio', 'emporio', 'casa', 'do', 'da', 'de', 'dos', 'das', 'e', 'o', 'a', 'x']);

function semAcento(s) {
  return String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

// Palavra mais distintiva do nome (a maior palavra não-genérica):
// "Lanchonete Juarez" -> "juarez"; "Rei do Pastel" -> "pastel".
function tokenDistintivo(nome) {
  const palavras = semAcento(nome).toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter(Boolean);
  let melhor = '';
  for (const p of palavras) {
    if (p.length >= 4 && !PALAVRAS_GENERICAS.has(p) && p.length > melhor.length) melhor = p;
  }
  if (!melhor) melhor = palavras.find((p) => p.length >= 4) || palavras[0] || '';
  return melhor;
}

// Extrai celulares brasileiros de um texto: (DD) 9XXXX-XXXX, com ou
// sem +55, parênteses, espaços ou hífen. Devolve dígitos normalizados
// (55 + DDD + 9 + 8 dígitos), só os válidos por isMobileBrazilian.
function extrairCelulares(texto) {
  const achados = [];
  const vistos = new Set();
  const re = /(?:\+?55[\s.\-]?)?\(?(\d{2})\)?[\s.\-]?9(\d{4})[\s.\-]?(\d{4})/g;
  let m;
  while ((m = re.exec(String(texto || ''))) !== null) {
    const e164 = `55${m[1]}9${m[2]}${m[3]}`;
    if (vistos.has(e164)) continue;
    vistos.add(e164);
    const { display } = normalizePhone('', e164);
    if (isMobileBrazilian(display, e164)) achados.push({ e164, display });
  }
  return achados;
}

// Pontuação de um bloco de resultado para o comércio procurado:
// 3 = o título do resultado tem a palavra distintiva do nome
//     (ex.: "X do Gaúcho" no título);
// 2 = o texto do bloco tem o nome completo do comércio;
// 1 = o texto do bloco só menciona a palavra distintiva;
// 0 = não tem nada a ver com o comércio (telefone de outro lugar).
// BÔNUS +2 se o bloco menciona a cidade da busca: sem isso, um
// "Rei do Pastel" do Rio de Janeiro (DDD 22) ganhava do "Rei do
// Pastel" de Joinville (DDD 47), porque o token "pastel" é genérico.
function pontuarBloco(textoBloco, titulo, nome, cidade) {
  const t = semAcento(textoBloco).toLowerCase();
  const tt = semAcento(titulo).toLowerCase();
  const token = tokenDistintivo(nome);
  const nomeNorm = semAcento(nome).toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
  let pontos = 0;
  if (token && tt.includes(token)) pontos = 3;
  else if (nomeNorm && t.includes(nomeNorm)) pontos = 2;
  else if (token && t.includes(token)) pontos = 1;
  if (pontos && cidade) {
    const cid = semAcento(cidade).toLowerCase().trim();
    if (cid && cid.length >= 3 && t.includes(cid)) pontos += 2;
  }
  return pontos;
}

function textoPlanoDeHtml(html) {
  return String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ');
}

// Divide a página de resultados em um bloco por resultado, para o
// telefone só ser aceito do bloco que fala daquele comércio.
function blocosDeResultados(html, fonte) {
  const marcador = fonte === 'duckduckgo' ? /<div class="result(?:\s|")/g : /<li class="b_algo(?:\s|")/g;
  return String(html || '').split(marcador).slice(1);
}

function tituloDoBloco(bloco, fonte) {
  const re = fonte === 'duckduckgo'
    ? /class="result__a"[^>]*>([\s\S]*?)<\/a>/
    : /<h2[^>]*>\s*<a[^>]*>([\s\S]*?)<\/a>/;
  const m = re.exec(bloco);
  return m ? textoPlanoDeHtml(m[1]) : '';
}

// Reserva quando a página não tem blocos reconhecíveis (o Bing
// muda o HTML): procura o celular no texto inteiro, mas só aceita
// se ele estiver perto (500 caracteres) de uma menção ao nome do
// comércio E a cidade da busca aparecer na página.
function telefoneNaPagina(plano, nome, cidade) {
  const texto = semAcento(plano).toLowerCase();
  const token = tokenDistintivo(nome);
  const cid = cidade ? semAcento(cidade).toLowerCase().trim() : '';
  if (!token || !texto.includes(token)) return null;
  if (cid && cid.length >= 3 && !texto.includes(cid)) return null;
  const celulares = extrairCelulares(plano);
  if (!celulares.length) return null;
  const re = /(?:\+?55[\s.\-]?)?\(?\d{2}\)?[\s.\-]?9\d{4}[\s.\-]?(\d{4})/g;
  let m;
  let pos = 0;
  const mencoes = [];
  let idx = 0;
  while (true) {
    const i = texto.indexOf(token, idx);
    if (i < 0) break;
    mencoes.push(i);
    idx = i + token.length;
  }
  while ((m = re.exec(plano)) !== null) {
    if (mencoes.some((mi) => Math.abs(m.index - mi) <= 500)) return celulares[pos] || celulares[0];
    pos += 1;
  }
  return null;
}

// Uma fonte de busca na web. Devolve o celular encontrado ou null.
// Só vale o telefone do bloco com a MELHOR pontuação para o comércio;
// em empate, vale o número que mais se repete entre os blocos.
// Nunca lança: falha de uma fonte só faz tentar a próxima.
async function buscarTelefoneNumaFonte(nome, regiao, fonte, prazoMs, comAspas) {
  // Nome entre aspas (frase exata) + região brasileira: sem isso o
  // Bing entendia "Rei do Pastel" como a loja americana REI e o
  // DuckDuckGo devolvia resultados genéricos. comAspas=false é a
  // última tentativa no Bing (sem aspas ele acha Instagram/Facebook/
  // Solutudo que a busca com aspas enterra).
  const termo = comAspas === false ? `${nome} ${regiao} telefone WhatsApp` : `"${nome}" ${regiao} telefone WhatsApp`;
  const q = encodeURIComponent(termo);
  const url = fonte === 'duckduckgo'
    ? `https://html.duckduckgo.com/html/?q=${q}&kl=br-pt`
    : `https://www.bing.com/search?q=${q}&mkt=pt-BR&setlang=pt-BR&cc=BR`;
  try {
    const res = await fetchComTempo(url, {
      headers: { 'User-Agent': WEB_UA, Accept: 'text/html', 'Accept-Language': 'pt-BR,pt;q=0.9' },
    }, 6000);
    if (!res.ok) return null;
    const html = await res.text();
    if (Date.now() > prazoMs) return null;
    const blocos = blocosDeResultados(html, fonte);
    const cidade = String(regiao || '').split(',')[0].trim();
    const cidadeNorm = semAcento(cidade).toLowerCase().trim();
    if (!blocos.length) {
      // Página sem blocos reconhecíveis: reserva pelo texto inteiro.
      return telefoneNaPagina(textoPlanoDeHtml(html), nome, cidade);
    }
    const candidatos = [];
    for (const bloco of blocos) {
      const texto = textoPlanoDeHtml(bloco);
      const titulo = tituloDoBloco(bloco, fonte);
      const pontos = pontuarBloco(texto, titulo, nome, cidade);
      if (!pontos) continue;
      // REGRA ANTI-TELEFONE-ERRADO: o telefone só vale se a CIDADE da
      // busca aparece no mesmo bloco do resultado. Sem isso, um
      // comércio com o mesmo nome em outra cidade (ex.: "Rei do
      // Pastel" no RJ, DDD 22) emprestava o número dele para o de
      // Joinville. Bloco sem a cidade = telefone de outro lugar.
      const textoNorm = semAcento(texto).toLowerCase();
      if (!cidadeNorm || cidadeNorm.length < 3 || !textoNorm.includes(cidadeNorm)) continue;
      for (const fone of extrairCelulares(texto)) {
        candidatos.push({ ...fone, pontos });
      }
    }
    if (!candidatos.length) return null;
    // Melhor pontuação; em empate, o número mais frequente.
    const melhorPonto = Math.max(...candidatos.map((c) => c.pontos));
    const top = candidatos.filter((c) => c.pontos === melhorPonto);
    const freq = new Map();
    for (const c of top) freq.set(c.e164, (freq.get(c.e164) || 0) + 1);
    top.sort((a, b) => (freq.get(b.e164) - freq.get(a.e164)) || 0);
    const melhor = top[0];
    return { e164: melhor.e164, display: melhor.display };
  } catch (e) {
    return null;
  }
}

// Bing sem aspas no nome (última tentativa — ver buscarTelefoneNaWeb).
async function buscarTelefoneNumaFonteSemAspas(nome, regiao, prazoMs) {
  return buscarTelefoneNumaFonte(nome, regiao, 'bing', prazoMs, false);
}

// Busca o telefone de UM comércio na web: DuckDuckGo primeiro,
// Bing depois (com aspas), e Bing sem aspas por último — sem aspas
// o Bing devolveu resultados relevantes (Instagram/Facebook/
// Solutudo) que a busca com aspas enterrava com lixo (ex.: x.com).
// Devolve { e164, display, fonte } ou null.
async function buscarTelefoneNaWeb(nome, regiao, prazoMs) {
  const ddg = await buscarTelefoneNumaFonte(nome, regiao, 'duckduckgo', prazoMs);
  if (ddg) return { ...ddg, fonte: 'duckduckgo' };
  if (Date.now() > prazoMs) return null;
  const bing = await buscarTelefoneNumaFonte(nome, regiao, 'bing', prazoMs);
  if (bing) return { ...bing, fonte: 'bing' };
  if (Date.now() > prazoMs) return null;
  const bing2 = await buscarTelefoneNumaFonteSemAspas(nome, regiao, prazoMs);
  if (bing2) return { ...bing2, fonte: 'bing' };
  return null;
}

// Enriquece candidatos sem telefone (sem site) com o número achado
// na web. Paralelo em lotes de 4, respeitando o prazo total. Cada
// candidato que ganha telefone vira um lead com origemTelefone 'web'.
// Quem não ganha telefone é descartado (não entra na resposta).
async function enriquecerViaWeb(candidatos, regiao, wanted, prazoMs) {
  const alvos = (candidatos || []).filter((c) => c && !c.hasSite && !leadBloqueado(c.name)).slice(0, wanted);
  const resultados = [];
  const CONCORRENCIA = 4;
  for (let i = 0; i < alvos.length; i += CONCORRENCIA) {
    if (Date.now() > prazoMs) break;
    const lote = alvos.slice(i, i + CONCORRENCIA);
    const saidas = await Promise.all(lote.map(async (c) => {
      if (Date.now() > prazoMs) return null;
      const achado = await buscarTelefoneNaWeb(c.name, regiao, prazoMs);
      if (!achado) return null;
      console.log(`Telefone na web para "${c.name}": ${achado.display} (${achado.fonte})`);
      return leadDeTags({
        name: c.name,
        address: c.address,
        rawPhone: achado.e164,
        website: c.website || '',
        region: regiao,
      });
    }));
    for (const lead of saidas) {
      if (lead && lead.phone && isMobileBrazilian(lead.displayPhone, lead.phone)) {
        lead.origemTelefone = 'web';
        resultados.push(lead);
      }
    }
  }
  return resultados;
}

// Consulta o Overpass SEQUENCIALMENTE: tenta os espelhos um por vez,
// na ordem de OVERPASS_MIRRORS, com 20 s cada, até um devolver JSON
// válido com "elements" não vazio. Determinístico — o paralelo
// "vence o mais rápido" fazia a mesma busca devolver leads diferentes
// a cada rodada. Se um espelho devolver JSON válido com 0 elementos,
// é tratado como falha (banco incompleto, ex.: overpass.osm.ch
// devolveu 0 para Joinville, que tem ~150 comércios) e o próximo
// espelho é tentado. prazoMs é o teto total desta fase: depois dele,
// nem começa um novo espelho (a Function da Vercel morre perto de
// 60 s, então a busca inteira tem que caber nisso).
async function consultarOverpassSequencial(query, tempoMs, prazoMs) {
  const limite = tempoMs || 20000;
  let ultimoErro = null;
  for (const espelho of OVERPASS_MIRRORS) {
    if (prazoMs && Date.now() > prazoMs) {
      console.log('Overpass: prazo da fase estourou, parando de tentar espelhos.');
      break;
    }
    try {
      const res = await fetchComTempo(espelho, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': OSM_USER_AGENT },
        body: `data=${encodeURIComponent(query)}`,
      }, limite);
      if (!res.ok) throw new Error(`OVERPASS_ERRO_${res.status}`);
      const json = await lerJsonSeguro(res);
      if (!json || !Array.isArray(json.elements)) throw new Error('OVERPASS_RESPOSTA_INVALIDA');
      if (!json.elements.length) throw new Error('OVERPASS_SEM_ELEMENTOS');
      console.log(`Overpass OK via ${espelho} (${json.elements.length} elementos)`);
      return { espelho, json };
    } catch (e) {
      ultimoErro = e;
      console.log(`Overpass falhou em ${espelho}:`, String(e.message || e));
    }
  }
  throw ultimoErro || new Error('OVERPASS_FALHOU');
}

async function searchPlacesOSM({ region, neighborhood, niche, quantity, radiusKm }, opts) {
  const nicho = niche === 'loja_roupas' ? 'loja' : niche; // normaliza para o filtro do v2
  const place = [neighborhood, region].filter(Boolean).join(', ');
  const wanted = Math.min(Math.max(parseInt(quantity, 10) || 10, 1), 50);
  const inicio = Date.now();
  // Prazos internos (a Function da Vercel morre perto de 60 s):
  // Overpass até ~40 s, enriquecimento web até ~52 s no total.
  // opts.prazoGlobal (timestamp absoluto, passado pelo dispatcher
  // quando o TomTom já gastou tempo antes): os prazos são cortados
  // para caber no que sobrou — sem ele, valem os prazos normais.
  const prazoGlobal = (opts && opts.prazoGlobal) || Infinity;
  const prazoOverpass = Math.min(inicio + 40000, prazoGlobal - 12000);
  const prazoWeb = Math.min(inicio + 52000, prazoGlobal);

  // Monta um lead enriquecido via web a partir de um candidato
  // sem-telefone, marcando a origem do telefone.
  function mesclarComEnriquecidos(leadsOsm, candidatosSemFone, totalFound, source, fallback, aviso) {
    return (async () => {
      const validos = (leadsOsm || []).filter((l) => l && !l.hasSite && l.phone && isMobileBrazilian(l.displayPhone, l.phone));
      validos.forEach((l) => { l.origemTelefone = l.origemTelefone || 'osm'; });
      let enriquecidos = [];
      const falta = wanted - validos.length;
      if (falta > 0 && (candidatosSemFone || []).length) {
        enriquecidos = await enriquecerViaWeb(candidatosSemFone, region, falta, prazoWeb);
      }
      const vistos = new Set(validos.map((l) => l.name.toLowerCase()));
      const todos = validos.concat(enriquecidos.filter((l) => !vistos.has(l.name.toLowerCase())));
      return somenteLeadsValidos({
        leads: todos.slice(0, wanted),
        totalFound,
        enriquecidosWeb: enriquecidos.length,
        source,
        fallback,
        aviso,
      });
    })();
  }

  // Fallback por nome (com enriquecimento web). Se até ele falhar,
  // devolve lista vazia com aviso em português — nunca joga erro cru
  // ("Unexpected token") para a tela do Pedro.
  async function fallbackPorNome() {
    try {
      const itens = await searchByName({ region, neighborhood, niche: nicho, quantity });
      const dividido = dividirPorTelefone(itens, region, neighborhood, wanted);
      return mesclarComEnriquecidos(
        dividido.leads, dividido.noPhone, itens.length,
        'openstreetmap', true,
        'Lista parcial: a busca completa estava indisponível, mostrando comércios encontrados pelo nome.',
      );
    } catch (e) {
      console.log('Fallback por nome falhou:', erroBuscaAmigavel(e));
      return {
        leads: [], excluded: [], noPhone: [], totalFound: 0,
        enriquecidosWeb: 0,
        source: 'openstreetmap', fallback: true,
        aviso: erroBuscaAmigavel(e),
        message: MSG_NENHUM_LEAD,
      };
    }
  }

  let geo;
  try {
    geo = await geocodeOSM(place);
  } catch (e) {
    console.log('Geocodificação falhou, usando fallback por nome:', erroBuscaAmigavel(e));
    return fallbackPorNome();
  }
  const { lat, lon, bbox } = geo;
  const radiusM = Math.min(Math.max((parseInt(radiusKm, 10) || 10) * 1000, 1000), 50000);
  const filters = NICHE_OSM_FILTERS[nicho] || NICHE_OSM_FILTERS.outro;
  // Consulta COMPLETA (sem filtro de telefone): todos os comércios
  // do nicho na área, até 150 resultados. Os sem-telefone são
  // enriquecidos depois pela busca na web, em vez de descartados.
  function montarQuery(area) {
    const clauses = filters.flatMap(([k, v, cuisine]) => {
      const tag = v ? `["${k}"="${v}"]` : `["${k}"]`;
      const cui = cuisine ? `["cuisine"~"${cuisine}"]` : '';
      return [
        `node${tag}${cui}${area};`,
        `way${tag}${cui}${area};`,
      ];
    }).join('\n  ');
    return `[out:json][timeout:20];\n(\n  ${clauses}\n);\nout center 150;`;
  }

  const areas = [];
  if (bbox) areas.push(`(${bbox.sul},${bbox.oeste},${bbox.norte},${bbox.leste})`);
  areas.push(`(around:${radiusM},${lat},${lon})`);

  // Tenta o Overpass nas áreas (bbox da cidade, depois raio), espelhos
  // sequenciais, 20 s cada, até o prazo dado. Devolve
  // { data, totalElementos } ou null se todos os espelhos falharem.
  async function tentarOverpass(prazoMs) {
    let ultimoErro = null;
    for (const area of areas) {
      if (Date.now() > prazoMs) break;
      try {
        const r = await consultarOverpassSequencial(montarQuery(area), 20000, prazoMs);
        return { data: r.json, totalElementos: (r.json.elements || []).length };
      } catch (e) {
        ultimoErro = e;
        console.log(`Overpass falhou para a área ${area}:`, String(e.message || e));
      }
    }
    if (ultimoErro) console.log('Overpass falhou em todas as áreas. Último erro:', String(ultimoErro.message || ultimoErro));
    return null;
  }

  // Processa os elementos do Overpass (lista completa do nicho):
  // leads com celular do mapa primeiro; sem-telefone (sem site) são
  // enriquecidos pela busca na web. REGRA DURA mantida: a resposta só
  // leva leads sem site e com WhatsApp.
  function processarElementos(data, totalElementos) {
    const elements = data.elements || [];
    const itens = elements.map((el) => {
      const tags = el.tags || {};
      return {
        name: tags.name || '',
        address: [tags['addr:street'], tags['addr:housenumber'], tags['addr:suburb'] || tags['addr:neighbourhood']].filter(Boolean).join(', ') || region,
        rawPhone: tags['contact:phone'] || tags.phone || tags['contact:mobile'] || '',
        // Site: website, contact:website, link de cardápio (website:menu)
        // e url — qualquer um deles com site de verdade ou plataforma de
        // pedidos marca o comércio como com-site (ver leadDeTags).
        website: tags.website || tags['contact:website'] || tags['website:menu'] || tags['contact:website:menu'] || tags.url || '',
      };
    }).filter((it) => it.name);
    const dividido = dividirPorTelefone(itens, region, neighborhood, wanted);
    return mesclarComEnriquecidos(
      dividido.leads, dividido.noPhone, totalElementos,
      'openstreetmap', false, '',
    );
  }

  // 1ª tentativa: caixa da cidade (bbox do Nominatim). 2ª: raio ao
  // redor do centro. Sequencial, 20 s por espelho, até o prazo.
  const tentativa = await tentarOverpass(prazoOverpass);
  if (tentativa) return processarElementos(tentativa.data, tentativa.totalElementos);

  // Todos os espelhos falharam nas áreas: cai no fallback por nome.
  console.log('Overpass falhou, usando fallback por nome.');
  const resultadoFallback = await fallbackPorNome();
  if (resultadoFallback.leads && resultadoFallback.leads.length) return resultadoFallback;

  // RETRY AUTOMÁTICO (grátis, sem Google Places): o Overpass falhou
  // em todos os espelhos E o fallback por nome também não trouxe
  // nenhum lead válido — os espelhos podem ter voltado nesse
  // meio-tempo (eles caem e voltam o dia todo). Espera ~8 s e tenta o
  // Overpass MAIS UMA VEZ, só uma rodada (espelhos sequenciais, 20 s
  // cada, teto de 40 s). Se também falhar / voltar sem leads, devolve
  // a mensagem honesta de lista vazia do fallback. Exatamente 1
  // rodada de retry — nunca repete em loop.
  // Sem tempo no prazo global (o TomTom já gastou parte dos ~60 s da
  // Function), pula o retry e devolve o fallback.
  if (Date.now() + 8000 > prazoGlobal - 5000) {
    console.log('Sem tempo para o retry automático — devolvendo o fallback.');
    return resultadoFallback;
  }
  console.log('Fallback sem leads válidos — esperando 8 s e tentando o Overpass mais uma vez...');
  await esperar(8000);
  const prazoRetry = Math.min(Date.now() + 40000, prazoGlobal);
  const retry = await tentarOverpass(prazoRetry);
  if (retry) return processarElementos(retry.data, retry.totalElementos);
  return resultadoFallback;
}

// --- TomTom Search API (grátis, sem cartão) ---
// Provedor PRIMÁRIO quando TOMTOM_API_KEY está em variável de ambiente
// (Vercel). Plano grátis: 2.500 requisições/dia, sem cartão. Sem a
// chave, a busca continua 100% OpenStreetMap, como antes — nada muda.
// Endpoint (docs oficiais da TomTom, Fuzzy Search, versão 2):
// GET https://api.tomtom.com/search/2/search/{query}.json
//   ?key=...&countrySet=BR&idxSet=POI&lat=..&lon=..&radius=..&limit=..&language=pt-BR
// Resposta: results[] com type "POI", poi: { name, phone, url, categories },
// address: { freeformAddress }, position: { lat, lon }.
// A mesma REGRA DURA do OSM vale aqui: só vira lead quem não tem site
// de verdade (analisarSite: rede social sozinha não é site; plataforma
// de pedidos conta como site) e tem celular brasileiro válido
// (isMobileBrazilian — fixo do TomTom é descartado). Nomes bloqueados
// (X do Gaúcho, Assado's Três Rios) nunca aparecem, por nenhuma origem.
// Sem telefone no TomTom, o candidato (sem site) é enriquecido pela
// busca na web, igual ao OSM. Se o TomTom falhar ou não trouxer nenhum
// lead válido, a busca cai para o OpenStreetMap (searchPlacesOSM).
// A geocodificação da região reusa o Nominatim (grátis), igual ao OSM.
const TOMTOM_BASE = 'https://api.tomtom.com/search/2/search';

function chaveTomTom() {
  return String(process.env.TOMTOM_API_KEY || '').trim();
}

function provedorBusca() {
  return chaveTomTom() ? 'tomtom' : 'openstreetmap';
}

async function searchPlacesTomTom({ region, neighborhood, niche, quantity, radiusKm }, inicioGlobal) {
  const key = chaveTomTom();
  if (!key) return null;
  const wanted = Math.min(Math.max(parseInt(quantity, 10) || 10, 1), 50);
  const inicio = inicioGlobal || Date.now();
  // Prazo curto desta fase: geocodificação + TomTom + enriquecimento
  // web cabem em ~20 s, para sobrar tempo do fallback OSM dentro dos
  // ~60 s da Function da Vercel.
  const prazoWeb = inicio + 20000;
  const place = [neighborhood, region].filter(Boolean).join(', ');
  const geo = await geocodeOSM(place);
  const radiusM = Math.min(Math.max((parseInt(radiusKm, 10) || 10) * 1000, 1000), 50000);
  const rotulo = NICHE_LABELS[niche] || NICHE_LABELS.outro;
  const url = `${TOMTOM_BASE}/${encodeURIComponent(rotulo)}.json?key=${encodeURIComponent(key)}&countrySet=BR&idxSet=POI&lat=${geo.lat}&lon=${geo.lon}&radius=${radiusM}&limit=100&language=pt-BR`;
  const res = await fetchComTempo(url, {}, 15000);
  if (!res.ok) throw new Error(`TOMTOM_ERRO_${res.status}`);
  const json = await lerJsonSeguro(res);
  const results = (json && Array.isArray(json.results)) ? json.results : [];
  const itens = results
    .filter((r) => r && r.type === 'POI' && r.poi && r.poi.name)
    .map((r) => ({
      name: String(r.poi.name || '').trim(),
      address: (r.address && r.address.freeformAddress) || region,
      rawPhone: r.poi.phone || '',
      website: r.poi.url || '',
    }))
    .filter((it) => it.name);
  const dividido = dividirPorTelefone(itens, region, neighborhood, wanted);
  const validos = (dividido.leads || []).filter((l) => l && !l.hasSite && l.phone && isMobileBrazilian(l.displayPhone, l.phone));
  validos.forEach((l) => { l.origemTelefone = 'tomtom'; });
  let enriquecidos = [];
  const falta = wanted - validos.length;
  if (falta > 0 && (dividido.noPhone || []).length) {
    enriquecidos = await enriquecerViaWeb(dividido.noPhone, region, falta, prazoWeb);
    enriquecidos.forEach((l) => { l.origemTelefone = l.origemTelefone || 'tomtom'; });
  }
  const vistos = new Set(validos.map((l) => l.name.toLowerCase()));
  const todos = validos.concat(enriquecidos.filter((l) => !vistos.has(l.name.toLowerCase())));
  return somenteLeadsValidos({
    leads: todos.slice(0, wanted),
    totalFound: itens.length,
    enriquecidosWeb: enriquecidos.length,
    source: 'tomtom',
    fallback: false,
    aviso: '',
  });
}

async function searchPlaces(params) {
  const inicioGlobal = Date.now();
  const prazoGlobal = inicioGlobal + 55000;
  // TomTom primeiro quando a chave existe (grátis, 2.500/dia, sem
  // cartão). Sem lead válido ou com erro, cai para o OpenStreetMap
  // com o tempo que sobrou dentro dos ~60 s da Function.
  if (chaveTomTom()) {
    try {
      const r = await searchPlacesTomTom(params, inicioGlobal);
      if (r && r.leads && r.leads.length) return r;
      console.log('TomTom sem leads válidos — caindo para o OpenStreetMap.');
    } catch (e) {
      console.log('TomTom falhou, usando OpenStreetMap:', String(e.message || e));
    }
  }
  return searchPlacesOSM(params, { prazoGlobal });
}

module.exports = {
  ORDERING_PLATFORMS,
  getSupabase,
  sanitizeErrorText,
  describeSupabaseError,
  supabaseErrorResponse,
  mensagemPermissaoNegada,
  ensureAdminSeed,
  isPermissionError,
  isSupabaseUnavailable,
  shouldFallbackForSeed,
  matchesAdminSeed,
  adminSeedRow,
  isMobileBrazilian,
  detectOrderingPlatform,
  normalizePhone,
  normalizarChave,
  daysRemaining,
  expiresAtFromDays,
  verifyKey,
  isKeyExpired,
  requireAdmin,
  searchPlaces,
  searchPlacesOSM,
  searchPlacesTomTom,
  provedorBusca,
  chaveTomTom,
  erroBuscaAmigavel,
  lerJsonSeguro,
  gerarChaveEstateless,
  gerarChaveEstatelessAte,
  verificarChaveEstateless,
  linhaChaveEstateless,
  ehChaveEstateless,
  buscarTelefoneNaWeb,
  enriquecerViaWeb,
  extrairCelulares,
  tokenDistintivo,
  analisarSite,
  leadBloqueado,
  consultarOverpassSequencial,
  blocosDeResultados,
  pontuarBloco,
  tituloDoBloco,
  textoPlanoDeHtml,
};
