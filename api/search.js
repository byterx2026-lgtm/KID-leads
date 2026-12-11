// POST /api/search
// Corpo: { key, region, neighborhood, niche, quantity, radiusKm }
// A Key é validada no Supabase antes de qualquer busca.
// Não há lista de exemplo aqui: a busca é grátis (TomTom quando
// TOMTOM_API_KEY existe, senão OpenStreetMap — sem Google Places).
// Se o provedor falhar, a rota devolve erro explícito em vez de
// inventar leads. Nunca há leads falsos nesta rota.
const { verifyKey, searchPlaces, supabaseErrorResponse, erroBuscaAmigavel, isMobileBrazilian } = require('./lib');

const MSG_NENHUM_LEAD = 'Nenhum lead sem site e com WhatsApp encontrado nesta busca – tente outro nicho, bairro ou raio maior';

async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Use POST.' });
  const { key, region, neighborhood, niche, quantity, radiusKm } = req.body || {};
  if (!region || !niche) return res.status(400).json({ error: 'Informe a região e o nicho.' });

  let keyRow;
  try {
    keyRow = await verifyKey(key);
  } catch (e) {
    if (e && e.code === 'SUPABASE_NAO_CONFIGURADO') {
      return res.status(500).json({ error: 'Servidor de Keys não configurado. Configure SUPABASE_URL e SUPABASE_SERVICE_ROLE_KEY.' });
    }
    const d = supabaseErrorResponse(e);
    return res.status(500).json(d);
  }
  if (!keyRow) return res.status(401).json({ error: 'Key inválida, inativa ou expirada.' });

  try {
    const result = await searchPlaces({ region, neighborhood, niche, quantity, radiusKm });
    // Defesa em profundidade (REGRA DURA): a resposta desta rota só
    // leva leads sem site E com celular/WhatsApp. Qualquer sem-telefone
    // ou com-site que chegasse aqui é cortado, sem exceção.
    const leads = (result.leads || []).filter((l) => l && !l.hasSite && l.phone && isMobileBrazilian(l.displayPhone, l.phone));
    return res.json({
      ...result,
      leads,
      excluded: [],
      noPhone: [],
      message: leads.length ? '' : MSG_NENHUM_LEAD,
      searchedBy: keyRow.label || keyRow.type,
    });
  } catch (e) {
    // Busca grátis (OpenStreetMap): falha aqui é da rede/OSM, não de chave paga.
    // NUNCA devolve o erro cru ("Unexpected token '<'...") para a tela do
    // Pedro: erroBuscaAmigavel traduz para português simples.
    return res.status(502).json({ error: erroBuscaAmigavel(e) });
  }
}

module.exports = handler;
module.exports.default = handler;
