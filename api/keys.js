// /api/keys — só para administradores (Key de admin no header x-api-key).
// GET    /api/keys        lista Keys (id, key, type, label, active, expires_at, created_at)
// POST   /api/keys        cria Key { key?, type: cliente|admin, label, durationDays }
// PATCH  /api/keys?id=.. { active: true|false } e/ou { renewDays: número }
// DELETE /api/keys?id=.. recusa excluir a última Key de admin ativa.
// durationDays: 7, 30, 90, 365 ou um número inteiro positivo (padrão 30).
// Se "key" não for informada na criação, o servidor gera uma (KID-XXXX).
// A Key de admin inicial vem de ADMIN_SEED_KEY e é criada no servidor
// (server.js) se ainda não existir nenhuma Key de admin — nunca no frontend.
const crypto = require('crypto');
const { getSupabase, requireAdmin, normalizarChave, expiresAtFromDays, supabaseErrorResponse } = require('./lib');

function generateKey() {
  return `KID-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
}

function validarDurationDays(valor) {
  if (valor === undefined || valor === null || valor === '') return 30;
  const n = parseInt(valor, 10);
  if (!Number.isInteger(n) || n < 1) return null;
  return n;
}

async function handler(req, res) {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const supabase = getSupabase();
  if (!supabase) return res.status(500).json({ error: 'Supabase não configurado.' });

  if (req.method === 'GET') {
    const { data, error } = await supabase.from('keys').select('id, key, type, label, active, expires_at, created_at').order('created_at', { ascending: false });
    if (error) return res.status(500).json(supabaseErrorResponse(error));
    return res.json({ keys: data });
  }

  if (req.method === 'POST') {
    const { key, type, label, durationDays } = req.body || {};
    if (!['cliente', 'admin'].includes(type)) return res.status(400).json({ error: 'Tipo deve ser cliente ou admin.' });
    const dias = validarDurationDays(durationDays);
    if (dias === null) return res.status(400).json({ error: 'Duração inválida. Use 7, 30, 90, 365 dias ou um número inteiro positivo.' });
    const value = normalizarChave(key) || generateKey();
    const { data, error } = await supabase.from('keys').insert({
      key: value,
      type,
      label: (label || '').trim() || 'Sem rótulo',
      active: true,
      expires_at: expiresAtFromDays(dias),
    }).select().single();
    if (error) return res.status(400).json(supabaseErrorResponse(error));
    return res.status(201).json({ key: data });
  }

  if (req.method === 'PATCH') {
    const { id } = req.query || {};
    const { active, renewDays } = req.body || {};
    if (!id) return res.status(400).json({ error: 'Informe id.' });
    if (typeof active !== 'boolean' && renewDays === undefined) {
      return res.status(400).json({ error: 'Informe active (true/false) e/ou renewDays (número de dias).' });
    }
    const atualizacao = {};
    if (typeof active === 'boolean') atualizacao.active = active;
    if (renewDays !== undefined) {
      const dias = parseInt(renewDays, 10);
      if (!Number.isInteger(dias) || dias < 1) return res.status(400).json({ error: 'renewDays deve ser um número inteiro maior que 0.' });
      // Renova a partir da maior data entre agora e a expiração atual.
      const { data: atual, error: erroAtual } = await supabase.from('keys').select('expires_at').eq('id', id).maybeSingle();
      if (erroAtual) return res.status(400).json(supabaseErrorResponse(erroAtual));
      if (!atual) return res.status(404).json({ error: 'Key não encontrada.' });
      const base = atual.expires_at ? Math.max(Date.now(), new Date(atual.expires_at).getTime()) : Date.now();
      atualizacao.expires_at = new Date(base + dias * 86400000).toISOString();
      atualizacao.active = true;
    }
    const { data, error } = await supabase.from('keys').update(atualizacao).eq('id', id).select().single();
    if (error) return res.status(400).json(supabaseErrorResponse(error));
    return res.json({ key: data });
  }

  if (req.method === 'DELETE') {
    const { id } = req.query || {};
    if (!id) return res.status(400).json({ error: 'Informe id.' });
    // Proteção: não permitir excluir a última Key de admin ativa.
    const { data: admins, error: erroAdmins } = await supabase.from('keys').select('id').eq('type', 'admin').eq('active', true);
    if (erroAdmins) return res.status(400).json(supabaseErrorResponse(erroAdmins));
    const { data: target, error: erroTarget } = await supabase.from('keys').select('type').eq('id', id).maybeSingle();
    if (erroTarget) return res.status(400).json(supabaseErrorResponse(erroTarget));
    if (target?.type === 'admin' && (admins || []).length <= 1) {
      return res.status(400).json({ error: 'Não é possível excluir a última Key de administrador ativa. Crie outra Key de admin antes.' });
    }
    const { error } = await supabase.from('keys').delete().eq('id', id);
    if (error) return res.status(400).json(supabaseErrorResponse(error));
    return res.json({ ok: true });
  }

  return res.status(405).json({ error: 'Método não suportado.' });
}

module.exports = handler;
module.exports.default = handler;
module.exports.generateKey = generateKey;
