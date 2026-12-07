// POST /api/auth
// Corpo: { key }
// Valida a Key no Supabase e devolve tipo, rótulo, expiração e dias restantes.
// 401 para Key inválida, inativa ou vencida (vencida tem mensagem própria).
// 500 só quando o Supabase não está configurado (sem URL ou sem
// service_role key). Qualquer OUTRO erro do Supabase (ex.: JWT inválido,
// tabela inexistente, rede) devolve a mensagem REAL do Supabase, já
// higienizada — nunca a mensagem genérica de "não configurado", que
// escondia a causa real. Nenhuma credencial é devolvida na resposta.
// A Key em si nunca é guardada no código; só no banco.
const { verifyKey, isKeyExpired, daysRemaining, ensureAdminSeed, describeSupabaseError } = require('./lib');

async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Use POST.' });
  const { key } = req.body || {};
  if (!key) return res.status(400).json({ error: 'Informe a Key.' });
  try {
    // Garante a Key de admin inicial (ADMIN_SEED_KEY) também nas funções
    // serverless isoladas da Vercel, que não passam pelo middleware do
    // Express em server.js. Se a seed falhar, o login continua e o erro
    // real aparece abaixo, na validação da Key.
    const seed = await ensureAdminSeed();
    if (seed && seed.error) console.error('Seed da Key de admin falhou:', seed.error);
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
    const d = describeSupabaseError(e);
    const parts = [d.message];
    if (d.details) parts.push(`Detalhes: ${d.details}`);
    if (d.hint) parts.push(`Dica: ${d.hint}`);
    const body = { error: `Erro no Supabase: ${parts.join(' ')}` };
    if (d.code) body.code = d.code;
    return res.status(500).json(body);
  }
}

module.exports = handler;
module.exports.default = handler;
