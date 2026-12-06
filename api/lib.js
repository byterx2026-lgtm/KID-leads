// Biblioteca compartilhada pelas rotas /api/*
// Não contém nenhuma chave real. Todas as credenciais vêm de variáveis de ambiente.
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

function getSupabase() {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  return createClient(url, key, { auth: { persistSession: false } });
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

async function verifyKey(keyValue) {
  if (!keyValue) return null;
  const supabase = getSupabase();
  if (!supabase) throw new Error('SUPABASE_NAO_CONFIGURADO');
  const { data, error } = await supabase
    .from('keys')
    .select('key, type, label, active')
    .eq('key', keyValue)
    .eq('active', true)
    .maybeSingle();
  if (error) throw error;
  return data || null;
}

async function requireAdmin(req, res) {
  const keyValue = req.headers['x-api-key'] || req.body?.key;
  let key;
  try {
    key = await verifyKey(keyValue);
  } catch (e) {
    res.status(500).json({ error: 'Servidor de Keys não configurado. Configure SUPABASE_URL e SUPABASE_SERVICE_ROLE_KEY.' });
    return null;
  }
  if (!key || key.type !== 'admin') {
    res.status(403).json({ error: 'Acesso negado. É preciso uma Key de administrador ativa.' });
    return null;
  }
  return key;
}

async function searchPlaces({ region, neighborhood, niche, quantity, radiusKm }) {
  const apiKey = process.env.GOOGLE_PLACES_API_KEY;
  if (!apiKey) throw new Error('GOOGLE_PLACES_API_KEY_NAO_CONFIGURADA');

  const nicheLabel = {
    lanchonete: 'lanchonete',
    pizzaria: 'pizzaria',
    hamburgueria: 'hamburgueria',
    restaurante: 'restaurante',
    salao: 'salão de beleza',
    barbearia: 'barbearia',
    petshop: 'pet shop',
    academia: 'academia',
    loja: 'loja de roupas',
    outro: 'comércio',
  }[niche] || 'comércio';

  const textQuery = [nicheLabel, neighborhood, region].filter(Boolean).join(' ');
  const url = 'https://places.googleapis.com/v1/places:searchText';
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Goog-Api-Key': apiKey,
      // Campos pedidos à API nova do Places. Não pedir website aqui seria
      // perder o filtro principal, por isso websiteUri está incluído.
      'X-Goog-FieldMask': 'places.displayName,places.formattedAddress,places.internationalPhoneNumber,places.websiteUri,places.rating,places.id',
    },
    body: JSON.stringify({
      textQuery,
      maxResultCount: Math.min(Math.max(parseInt(quantity, 10) || 10, 1), 50),
      // O raio é aplicado pelo cliente como filtro de exibição; a API nova
      // usa locationBias quando houver coordenadas. Sem coordenadas, a busca
      // por texto já é centrada na região informada.
    }),
  });

  if (!response.ok) {
    const text = await response.text().catch(() => '');
    throw new Error(`GOOGLE_PLACES_ERRO_${response.status}: ${text.slice(0, 500)}`);
  }
  const data = await response.json();
  const places = data.places || [];

  const seen = new Set();
  const leads = [];
  const excluded = [];

  for (const p of places) {
    const name = p.displayName?.text || '';
    if (!name) continue;
    const { display, e164 } = normalizePhone(p.internationalPhoneNumber, '');
    if (!display || !isMobileBrazilian(display, e164)) continue; // descarta fixo / sem telefone
    const dedupeKey = `${name.toLowerCase()}|${e164}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    const website = p.websiteUri || '';
    const platform = detectOrderingPlatform(website);
    const hasSite = Boolean(website) || Boolean(platform);
    const lead = {
      name,
      address: p.formattedAddress || '',
      neighborhood: neighborhood || '',
      phone: e164,
      displayPhone: display,
      rating: p.rating ?? null,
      website: website || null,
      orderingPlatform: platform || null,
      hasSite,
      status: 'Novo',
    };
    if (hasSite) excluded.push(lead);
    else leads.push(lead);
  }

  return { leads, excluded, totalFound: places.length };
}

module.exports = {
  ORDERING_PLATFORMS,
  getSupabase,
  isMobileBrazilian,
  detectOrderingPlatform,
  normalizePhone,
  verifyKey,
  requireAdmin,
  searchPlaces,
};
