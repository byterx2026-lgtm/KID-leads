// POST /api/auth
// Corpo: { key }
// Valida a Key no Supabase e devolve o tipo (cliente/admin).
// A Key em si nunca é guardada no código; só no banco.
const { verifyKey } = require('./lib');

async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Use POST.' });
  const { key } = req.body || {};
  if (!key) return res.status(400).json({ error: 'Informe a Key.' });
  try {
    const row = await verifyKey(key);
    if (!row) return res.status(401).json({ error: 'Key inválida ou inativa.' });
    return res.json({ ok: true, type: row.type, label: row.label });
  } catch (e) {
    return res.status(500).json({ error: 'Servidor de Keys não configurado. Configure SUPABASE_URL e SUPABASE_SERVICE_ROLE_KEY.' });
  }
}

module.exports = handler;
module.exports.default = handler;
