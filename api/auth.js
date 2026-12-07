// POST /api/auth
// Corpo: { key }
// Valida a Key no Supabase e devolve tipo, rótulo, expiração e dias restantes.
// 401 para Key inválida, inativa ou vencida (vencida tem mensagem própria).
// 500 só quando o Supabase não está configurado.
// A Key em si nunca é guardada no código; só no banco.
const { verifyKey, isKeyExpired, daysRemaining } = require('./lib');

async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Use POST.' });
  const { key } = req.body || {};
  if (!key) return res.status(400).json({ error: 'Informe a Key.' });
  try {
    const row = await verifyKey(key);
    if (!row) {
      let expirada = false;
      try { expirada = await isKeyExpired(key); } catch (e) { expirada = false; }
      if (expirada) {
        return res.status(401).json({ error: 'Essa chave expirou. Peça uma chave nova ao administrador.', expired: true });
      }
      return res.status(401).json({ error: 'Key inválida ou inativa.' });
    }
    return res.json({
      ok: true,
      type: row.type,
      label: row.label,
      expiresAt: row.expires_at || null,
      daysRemaining: daysRemaining(row.expires_at),
    });
  } catch (e) {
    if (e && e.code === 'SUPABASE_NAO_CONFIGURADO') {
      return res.status(500).json({ error: 'Servidor de Keys não configurado. Configure SUPABASE_URL e SUPABASE_SERVICE_ROLE_KEY.' });
    }
    return res.status(500).json({ error: 'Servidor de Keys não configurado. Configure SUPABASE_URL e SUPABASE_SERVICE_ROLE_KEY.' });
  }
}

module.exports = handler;
module.exports.default = handler;
