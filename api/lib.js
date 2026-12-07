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
  // Ordem de tentativa (a consulta é em paralelo e vence o mais rápido).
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
// "contact:phone" ou "contact:mobile". A busca é phone-first: só
// pede ao Overpass comércios que TENHAM uma dessas tags, para a lista
// não vir cheia de comércios sem telefone.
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
  const website = t.website || t['contact:website'] || '';
  return { rawPhone: String(raw || ''), website: String(website || '') };
}

function leadDeTags({ name, address, rawPhone, phone, displayPhone, website, region, neighborhood }) {
  // Aceita tanto { rawPhone } (Overpass/Nominatim) quanto um lead já
  // montado { phone, displayPhone } (2ª passada do fallback).
  const firstPhone = String(rawPhone || displayPhone || phone || '').split(';')[0].trim();
  const { display, e164 } = normalizePhone(firstPhone, '');
  const platform = detectOrderingPlatform(website);
  const hasSite = Boolean(website) || Boolean(platform);
  return {
    name,
    address: address || region,
    neighborhood: neighborhood || '',
    phone: e164 || '',
    displayPhone: display || '',
    rating: null,
    website: website || null,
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
  const leads = (resultado.leads || []).filter((l) => l && !l.hasSite && l.phone && isMobileBrazilian(l.displayPhone, l.phone));
  return {
    leads,
    excluded: [],
    noPhone: [],
    totalFound: resultado.totalFound || 0,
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
  return { lat: parseFloat(data[0].lat), lon: parseFloat(data[0].lon) };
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

// Consulta o Overpass em TODOS os espelhos ao mesmo tempo e fica com
// o primeiro que devolver JSON válido com "elements". Antes, os
// espelhos eram tentados um por vez com 25 s cada — o lento travava
// a busca e o servidor (Vercel) matava a requisição antes do fim.
// Em paralelo, o espelho mais rápido vence (em geral 1–8 s) e os
// espelhos mortos (XML de erro, 502, 405) falham rápido sem travar
// os outros. Se nenhum devolver JSON válido, tenta uma 2ª rodada.
async function consultarOverpass(query, tempoMs) {
  const limite = tempoMs || 15000;
  const tentativas = OVERPASS_MIRRORS.map((espelho) => (async () => {
    const controle = new AbortController();
    const timer = setTimeout(() => controle.abort(), limite);
    try {
      const res = await fetch(espelho, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': OSM_USER_AGENT },
        body: `data=${encodeURIComponent(query)}`,
        signal: controle.signal,
      });
      if (!res.ok) throw new Error(`OVERPASS_ERRO_${res.status}`);
      const json = await lerJsonSeguro(res);
      if (!json || !Array.isArray(json.elements)) throw new Error('OVERPASS_RESPOSTA_INVALIDA');
      // Espelho que devolve JSON válido mas com 0 elementos (ex.:
      // overpass.osm.ch devolveu 0 para Joinville, que tem ~150
      // comércios) NÃO vale como sucesso: o banco dele está
      // incompleto/desatualizado. Trata como falha e deixa os outros
      // espelhos tentarem. Só vale 0 se todos concordarem (cidade
      // realmente sem comércios do nicho) — aí o fallback por nome
      // decide.
      if (!json.elements.length) throw new Error('OVERPASS_SEM_ELEMENTOS');
      return { espelho, json };
    } finally {
      clearTimeout(timer);
    }
  })());
  return new Promise((resolve, reject) => {
    let falhas = 0;
    let ultimoErro = null;
    let resolvido = false;
    tentativas.forEach((p) => {
      p.then((r) => {
        if (!resolvido) {
          resolvido = true;
          console.log(`Overpass OK via ${r.espelho} (${(r.json.elements || []).length} elementos)`);
          resolve(r);
        }
      }).catch((e) => {
        ultimoErro = e;
        falhas += 1;
        if (falhas === tentativas.length && !resolvido) reject(ultimoErro || new Error('OVERPASS_FALHOU'));
      });
    });
  });
}

async function searchPlacesOSM({ region, neighborhood, niche, quantity, radiusKm }) {
  const nicho = niche === 'loja_roupas' ? 'loja' : niche; // normaliza para o filtro do v2
  const place = [neighborhood, region].filter(Boolean).join(', ');
  const wanted = Math.min(Math.max(parseInt(quantity, 10) || 10, 1), 50);

  // Fallback por nome (com enriquecimento de telefone). Se até ele
  // falhar, devolve lista vazia com aviso em português — nunca joga
  // erro cru ("Unexpected token") para a tela do Pedro.
  async function fallbackPorNome() {
    try {
      const itens = await searchByName({ region, neighborhood, niche: nicho, quantity });
      const dividido = dividirPorTelefone(itens, region, neighborhood, wanted);
      const enriquecidos = await enriquecerTelefones(dividido.noPhone, region, quantity);
      const dividido2 = dividirPorTelefone(enriquecidos, region, neighborhood, wanted);
      const merged = {
        leads: dividido.leads.concat(dividido2.leads).slice(0, wanted),
        excluded: dividido.excluded.concat(dividido2.excluded).slice(0, wanted),
        noPhone: dividido2.noPhone,
        totalFound: itens.length,
        source: 'openstreetmap',
        fallback: true,
        aviso: 'Lista parcial: a busca completa estava indisponível, mostrando comércios encontrados pelo nome.',
      };
      // REGRA DURA: só leads sem site e com WhatsApp na resposta.
      return somenteLeadsValidos(merged);
    } catch (e) {
      console.log('Fallback por nome falhou:', erroBuscaAmigavel(e));
      return {
        leads: [], excluded: [], noPhone: [], totalFound: 0,
        source: 'openstreetmap', fallback: true,
        aviso: erroBuscaAmigavel(e),
        message: MSG_NENHUM_LEAD,
      };
    }
  }

  let lat;
  let lon;
  try {
    ({ lat, lon } = await geocodeOSM(place));
  } catch (e) {
    console.log('Geocodificação falhou, usando fallback por nome:', erroBuscaAmigavel(e));
    return fallbackPorNome();
  }
  const radiusM = Math.min(Math.max((parseInt(radiusKm, 10) || 10) * 1000, 1000), 50000);
  const filters = NICHE_OSM_FILTERS[nicho] || NICHE_OSM_FILTERS.outro;
  // Phone-first: cada filtro de nicho é cruzado com cada chave de
  // telefone — só voltam comércios que têm telefone cadastrado no mapa.
  // Leve: timeout 15 s no servidor Overpass e no máximo 50 resultados.
  const clauses = filters.flatMap(([k, v, cuisine]) => {
    const tag = v ? `["${k}"="${v}"]` : `["${k}"]`;
    const cui = cuisine ? `["cuisine"~"${cuisine}"]` : '';
    return PHONE_KEYS.flatMap((pk) => [
      `node${tag}${cui}["${pk}"](around:${radiusM},${lat},${lon});`,
      `way${tag}${cui}["${pk}"](around:${radiusM},${lat},${lon});`,
    ]);
  }).join('\n  ');
  const query = `[out:json][timeout:15];\n(\n  ${clauses}\n);\nout center 50;`;

  // 2 rodadas em paralelo (15 s cada): se a 1ª falhar em todos os
  // espelhos, tenta de novo — o overpass-api.de costuma voltar
  // depois de um 502 de capacidade.
  let data = null;
  let ultimoErro = null;
  for (let rodada = 1; rodada <= 2; rodada += 1) {
    try {
      const r = await consultarOverpass(query, 15000);
      data = r.json;
      break;
    } catch (e) {
      ultimoErro = e;
      console.log(`Overpass rodada ${rodada} falhou em todos os espelhos:`, String(e.message || e));
    }
  }
  if (!data) {
    // Todos os espelhos falharam nas 2 rodadas: cai no fallback por nome.
    console.log('Overpass falhou, usando fallback por nome. Último erro:', String((ultimoErro && ultimoErro.message) || ultimoErro));
    return fallbackPorNome();
  }
  const elements = data.elements || [];
  const itens = elements.map((el) => {
    const tags = el.tags || {};
    const { rawPhone, website } = {
      rawPhone: tags['contact:phone'] || tags.phone || tags['contact:mobile'] || '',
      website: tags.website || tags['contact:website'] || '',
    };
    return {
      name: tags.name || '',
      address: [tags['addr:street'], tags['addr:housenumber'], tags['addr:suburb'] || tags['addr:neighbourhood']].filter(Boolean).join(', ') || region,
      rawPhone,
      website,
    };
  }).filter((it) => it.name);
  const dividido = dividirPorTelefone(itens, region, neighborhood, wanted);
  // REGRA DURA: a resposta só leva leads sem site e com WhatsApp.
  // Excluídos (com site) e sem-telefone não vão na resposta.
  return somenteLeadsValidos({ ...dividido, totalFound: elements.length, source: 'openstreetmap', fallback: false });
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
  erroBuscaAmigavel,
  lerJsonSeguro,
};
