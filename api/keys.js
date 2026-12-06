// /api/keys — só para administradores (Key de admin no header x-api-key).
// GET    /api/keys        lista Keys (sem expor nada além do necessário ao admin)
// POST   /api/keys        cria Key { key?, type: cliente|admin, label }
// PATCH  /api/keys?id=.. { active: true|false }
// DELETE /api/keys?id=..
// Se "key" não for informada na criação, o servidor gera uma.
// A Key de admin inicial vem de ADMIN_SEED_KEY e é criada no servidor
// (server.js) se ainda não existir nenhuma Key de admin — nunca no frontend.
const crypto = require('crypto');
const { getSupabase, requireAdmin } = require('./lib');

function generateKey() {
  return `KID-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
}

async function handler(req, res) {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const supabase = getSupabase();
  if (!supabase) return res.status(500).json({ error: 'Supabase não configurado.' });

  if (req.method === 'GET') {
    const { data, error } = await supabase.from('keys').select('id, key, type, label, active, created_at').order('created_at', { ascending: false });
    if (error) return res.status(500).json({ error: error.message });
    return res.json({ keys: data });
  }

  if (req.method === 'POST') {
    const { key, type, label } = req.body || {};
    if (!['cliente', 'admin'].includes(type)) return res.status(400).json({ error: 'Tipo deve ser cliente ou admin.' });
    const value = (key || '').trim() || generateKey();
    const { data, error } = await supabase.from('keys').insert({ key: value, type, label: (label || '').trim() || 'Sem rótulo', active: true }).select().single();
    if (error) return res.status(400).json({ error: error.message });
    return res.status(201).json({ key: data });
  }

  if (req.method === 'PATCH') {
    const { id } = req.query || {};
    const { active } = req.body || {};
    if (!id || typeof active !== 'boolean') return res.status(400).json({ error: 'Informe id e active (true/false).' });
    const { data, error } = await supabase.from('keys').update({ active }).eq('id', id).select().single();
    if (error) return res.status(400).json({ error: error.message });
    return res.json({ key: data });
  }

  if (req.method === 'DELETE') {
    const { id } = req.query || {};
    if (!id) return res.status(400).json({ error: 'Informe id.' });
    // Proteção: não permitir excluir a última Key de admin ativa.
    const { data: admins } = await supabase.from('keys').select('id').eq('type', 'admin').eq('active', true);
    const { data: target } = await supabase.from('keys').select('type').eq('id', id).maybeSingle();
    if (target?.type === 'admin' && (admins || []).length <= 1) {
      return res.status(400).json({ error: 'Não é possível excluir a última Key de administrador ativa. Crie outra Key de admin antes.' });
    }
    const { error } = await supabase.from('keys').delete().eq('id', id);
    if (error) return res.status(400).json({ error: error.message });
    return res.json({ ok: true });
  }

  return res.status(405).json({ error: 'Método não suportado.' });
}

module.exports = handler;
module.exports.default = handler;
module.exports.generateKey = generateKey;
