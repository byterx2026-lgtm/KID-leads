// /api/leads — salva o status de prospecção de um lead no Supabase.
// POST /api/leads { key, name, phone, status, region, niche }
// GET  /api/leads?key=... lista os status salvos por telefone.
// O status também fica visível na tela imediatamente; o banco é a fonte
// compartilhada entre dispositivos.
const { getSupabase, verifyKey, describeSupabaseError } = require('./lib');

const VALID = ['Novo', 'Mensagem enviada', 'Respondeu', 'Interessado', 'Cliente', 'Descartado'];

async function handler(req, res) {
  let keyRow;
  try {
    keyRow = await verifyKey(req.body?.key || req.query?.key);
  } catch (e) {
    if (e && e.code === 'SUPABASE_NAO_CONFIGURADO') {
      return res.status(500).json({ error: 'Servidor de Keys não configurado.' });
    }
    const d = describeSupabaseError(e);
    return res.status(500).json({ error: `Erro no Supabase: ${d.message}`, code: d.code || undefined });
  }
  if (!keyRow) return res.status(401).json({ error: 'Key inválida, inativa ou expirada.' });
  const supabase = getSupabase();
  if (!supabase) return res.status(500).json({ error: 'Supabase não configurado.' });

  if (req.method === 'POST') {
    const { name, phone, status, region, niche } = req.body || {};
    if (!name || !phone || !VALID.includes(status)) return res.status(400).json({ error: 'Informe nome, telefone e um status válido.' });
    const { data, error } = await supabase.from('leads').upsert(
      { name, phone, status, region: region || null, niche: niche || null, updated_by: keyRow.label || keyRow.type },
      { onConflict: 'phone' }
    ).select().single();
    if (error) return res.status(400).json({ error: error.message });
    return res.json({ lead: data });
  }

  if (req.method === 'GET') {
    const { data, error } = await supabase.from('leads').select('name, phone, status, region, niche, updated_at').order('updated_at', { ascending: false }).limit(200);
    if (error) return res.status(500).json({ error: error.message });
    return res.json({ leads: data });
  }

  return res.status(405).json({ error: 'Método não suportado.' });
}

module.exports = handler;
module.exports.default = handler;
