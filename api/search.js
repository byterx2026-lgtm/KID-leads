// POST /api/search
// Corpo: { key, region, neighborhood, niche, quantity, radiusKm }
// A Key é validada no Supabase antes de qualquer busca.
// Não há lista de exemplo aqui: sem Google Places configurado, a rota
// devolve erro explícito em vez de inventar leads.
const { verifyKey, searchPlaces } = require('./lib');

async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Use POST.' });
  const { key, region, neighborhood, niche, quantity, radiusKm } = req.body || {};
  if (!region || !niche) return res.status(400).json({ error: 'Informe a região e o nicho.' });

  let keyRow;
  try {
    keyRow = await verifyKey(key);
  } catch (e) {
    return res.status(500).json({ error: 'Servidor de Keys não configurado. Configure SUPABASE_URL e SUPABASE_SERVICE_ROLE_KEY.' });
  }
  if (!keyRow) return res.status(401).json({ error: 'Key inválida ou inativa.' });

  try {
    const result = await searchPlaces({ region, neighborhood, niche, quantity, radiusKm });
    return res.json({ ...result, searchedBy: keyRow.label || keyRow.type });
  } catch (e) {
    if (String(e.message).includes('GOOGLE_PLACES_API_KEY')) {
      return res.status(500).json({ error: 'Busca real não configurada: falta a chave GOOGLE_PLACES_API_KEY no servidor.' });
    }
    return res.status(502).json({ error: `Falha na busca no Google Places: ${e.message}` });
  }
}

module.exports = handler;
module.exports.default = handler;
