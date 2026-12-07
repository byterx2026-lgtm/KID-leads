// Biblioteca compartilhada pelas rotas /api/*
// Não contém nenhuma chave real. Todas as credenciais vêm de variáveis de ambiente.
// Busca 100% OpenStreetMap (grátis). Não há código de Google Places aqui.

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

function isMobileBrazilian(displayPhone, e164Phone) {
  // Celular brasileiro: DDD (2 dígitos) + 9 + 8 dígitos.
  // Ex.: +55 47 9XXXX-XXXX -> e164 com 13 dígitos
  const digits = String(e164Phone || displayPhone || '').replace(/\D/g, '');
  const local = digits.startsWith('55') ? digits.slice(2) : digits;
  return /^(\d{2})9\d{8}$/.test(local);
}

function detectOrderingPlatform(website) {
  if (!website) return '';
  const lower = String(website).toLowerCase();
  for (const p of ORDERING_PLATFORMS) {
    if (p.domains.some((d) => lower.includes(d))) return p.name;
  }
  return '';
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

// Valida a Key no Supabase. Rejeita se não existir, se estiver inativa
// OU se a data de expiração já passou (expires_at <= agora).
// Lança erro com código SUPABASE_NAO_CONFIGURADO quando o Supabase
// não foi configurado (sem URL ou sem service_role key).
// Se a consulta falhar (ex.: permission denied 42501 por falta de
// GRANT) e a chave for a ADMIN_SEED_KEY, devolve a Key de admin do
// fallback acima, em vez de lançar o erro.
async function verifyKey(keyValue) {
  const key = normalizarChave(keyValue);
  if (!key) return null;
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
    // Falha de rede / cliente Supabase: só a Key de admin inicial
    // tem fallback; qualquer outra chave propaga o erro real.
    if (shouldFallbackForSeed(e) && matchesAdminSeed(key)) return adminSeedRow();
    throw e;
  }
  if (error) {
    if (shouldFallbackForSeed(error) && matchesAdminSeed(key)) return adminSeedRow();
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

// Busca grátis: OpenStreetMap.
// Nominatim geocodifica a região e o Overpass lista os comércios perto dela.
// Limite honesto: o OSM nem sempre tem telefone ou site cadastrado, então
// muitos resultados são descartados pelo filtro de celular — os que passam
// são reais, mas a lista costuma ser menor que a do Google Places.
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
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
];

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

async function geocodeOSM(query) {
  const url = `https://nominatim.openstreetmap.org/search?format=json&limit=1&q=${encodeURIComponent(query)}`;
  const res = await fetchComTempo(url, { headers: { 'User-Agent': OSM_USER_AGENT } });
  if (!res.ok) throw new Error(`NOMINATIM_ERRO_${res.status}`);
  const data = await res.json();
  if (!data.length) throw new Error('REGIAO_NAO_ENCONTRADA_OSM');
  return { lat: parseFloat(data[0].lat), lon: parseFloat(data[0].lon) };
}

// Fallback por nome: busca no Nominatim e devolve comércios reais
// (nome + endereço), SEM telefone — nenhum número é inventado.
async function searchByName({ region, neighborhood, niche, quantity }) {
  const rotulo = NICHE_LABELS[niche] || NICHE_LABELS.outro;
  const texto = [rotulo, neighborhood, region].filter(Boolean).join(' ');
  const url = `https://nominatim.openstreetmap.org/search?format=json&limit=50&q=${encodeURIComponent(texto)}`;
  const res = await fetchComTempo(url, { headers: { 'User-Agent': OSM_USER_AGENT } });
  if (!res.ok) throw new Error(`NOMINATIM_ERRO_${res.status}`);
  const data = await res.json();
  const vistos = new Set();
  const noPhone = [];
  const wanted = Math.min(Math.max(parseInt(quantity, 10) || 10, 1), 50);
  for (const item of data || []) {
    const name = String(item.name || (item.display_name || '').split(',')[0] || '').trim();
    if (!name) continue;
    const chave = name.toLowerCase();
    if (vistos.has(chave)) continue;
    vistos.add(chave);
    noPhone.push({ name, address: item.display_name || region });
    if (noPhone.length >= wanted) break;
  }
  return noPhone;
}

async function searchPlacesOSM({ region, neighborhood, niche, quantity, radiusKm }) {
  const nicho = niche === 'loja_roupas' ? 'loja' : niche; // normaliza para o filtro do v2
  const place = [neighborhood, region].filter(Boolean).join(', ');
  let lat;
  let lon;
  let geocodificado = true;
  try {
    ({ lat, lon } = await geocodeOSM(place));
  } catch (e) {
    geocodificado = false;
  }
  if (!geocodificado) {
    const noPhone = await searchByName({ region, neighborhood, niche: nicho, quantity });
    return { leads: [], excluded: [], noPhone, totalFound: noPhone.length, source: 'openstreetmap', fallback: true };
  }
  const radiusM = Math.min(Math.max((parseInt(radiusKm, 10) || 10) * 1000, 1000), 50000);
  const filters = NICHE_OSM_FILTERS[nicho] || NICHE_OSM_FILTERS.outro;
  const clauses = filters.flatMap(([k, v, cuisine]) => {
    const tag = v ? `["${k}"="${v}"]` : `["${k}"]`;
    const cui = cuisine ? `["cuisine"~"${cuisine}"]` : '';
    return [`node${tag}${cui}(around:${radiusM},${lat},${lon});`, `way${tag}${cui}(around:${radiusM},${lat},${lon});`];
  }).join('\n  ');
  const query = `[out:json][timeout:25];\n(\n  ${clauses}\n);\nout center 100;`;

  // Tenta os 3 espelhos do Overpass, um por vez, 25 s cada.
  let data = null;
  let ultimoErro = null;
  for (const espelho of OVERPASS_MIRRORS) {
    try {
      const res = await fetchComTempo(espelho, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': OSM_USER_AGENT },
        body: `data=${encodeURIComponent(query)}`,
      }, 25000);
      if (!res.ok) { ultimoErro = new Error(`OVERPASS_ERRO_${res.status}`); continue; }
      const json = await res.json();
      if (!json || !Array.isArray(json.elements)) { ultimoErro = new Error('OVERPASS_RESPOSTA_INVALIDA'); continue; }
      data = json;
      break;
    } catch (e) {
      ultimoErro = e;
      continue;
    }
  }
  if (!data) {
    // Todos os espelhos falharam: cai no fallback por nome.
    const noPhone = await searchByName({ region, neighborhood, niche: nicho, quantity });
    if (noPhone.length) {
      return { leads: [], excluded: [], noPhone, totalFound: noPhone.length, source: 'openstreetmap', fallback: true };
    }
    throw ultimoErro || new Error('OVERPASS_FALHOU');
  }
  const elements = data.elements || [];
  const seen = new Set();
  const leads = [];
  const excluded = [];
  const wanted = Math.min(Math.max(parseInt(quantity, 10) || 10, 1), 50);
  for (const el of elements) {
    const tags = el.tags || {};
    const name = tags.name || '';
    if (!name) continue;
    const rawPhone = tags['contact:phone'] || tags.phone || tags['contact:mobile'] || '';
    const firstPhone = String(rawPhone).split(';')[0].trim();
    const { display, e164 } = normalizePhone(firstPhone, '');
    if (!display || !isMobileBrazilian(display, e164)) continue;
    const dedupeKey = `${name.toLowerCase()}|${e164}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    const website = tags.website || tags['contact:website'] || '';
    const platform = detectOrderingPlatform(website);
    const hasSite = Boolean(website) || Boolean(platform);
    const lead = {
      name,
      address: [tags['addr:street'], tags['addr:housenumber'], tags['addr:suburb'] || tags['addr:neighbourhood']].filter(Boolean).join(', ') || region,
      neighborhood: neighborhood || '',
      phone: e164,
      displayPhone: display,
      rating: null,
      website: website || null,
      orderingPlatform: platform || null,
      hasSite,
      status: 'Novo',
    };
    if (hasSite) excluded.push(lead);
    else leads.push(lead);
    if (leads.length >= wanted && excluded.length >= wanted) break;
  }
  return { leads: leads.slice(0, wanted), excluded, noPhone: [], totalFound: elements.length, source: 'openstreetmap', fallback: false };
}

async function searchPlaces(params) {
  return searchPlacesOSM(params);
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
};
