// /api/keys — só para administradores (Key de admin no header x-api-key).
// GET    /api/keys        lista Keys (id, key, type, label, active, expires_at, created_at)
// POST   /api/keys        cria Key { key?, type: cliente|admin, label, durationDays }
// PATCH  /api/keys?id=.. { active: true|false } e/ou { renewDays: número }
// DELETE /api/keys?id=.. recusa excluir a última Key de admin ativa.
// durationDays: 7, 30, 90, 365 ou um número inteiro positivo (padrão 30).
// Se "key" não for informada na criação, o servidor gera uma (KID-XXXX).
// A Key de admin inicial vem de ADMIN_SEED_KEY e é criada no servidor
// (server.js) se ainda não existir nenhuma Key de admin — nunca no frontend.
//
// CHAVES DE CLIENTE SEM BANCO (stateless): criar/listar Keys de cliente
// está bloqueado porque a tabela public.keys nega acesso ao service_role
// (42501, falta o GRANT no Supabase) e o Pedro não consegue fazer o
// login do GitHub para rodar o GRANT. Enquanto o banco não está liberado,
// as chaves de CLIENTE são geradas como stateless (KID-C-..., ver
// gerarChaveEstateless em lib.js): o servidor valida sem consultar
// nenhuma tabela, então funcionam no celular do cliente. As rotas
// abaixo tentam o Supabase primeiro e só usam o modo stateless quando
// o banco falha por permissão (42501), banco inalcançável ou sem
// configuração — quando o GRANT for rodado, o caminho do banco volta
// a valer sozinho, e as chaves stateless antigas continuam valendo
// até expirar. Limite honesto: sem o banco, uma chave stateless NÃO
// pode ser revogada antes de expirar — a exclusão só tira ela da
// lista do Admin (o aviso diz isso).
const crypto = require('crypto');
const {
  getSupabase, requireAdmin, normalizarChave, expiresAtFromDays,
  supabaseErrorResponse, isPermissionError, isSupabaseUnavailable,
  gerarChaveEstateless, gerarChaveEstatelessAte, linhaChaveEstateless,
  ehChaveEstateless,
} = require('./lib');

const AVISO_STATELESS = 'Chaves criadas aqui funcionam no celular do cliente sem precisar do banco; para apagar uma chave de verdade, ainda falta liberar a tabela no Supabase.';

function generateKey() {
  return `KID-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
}

function validarDurationDays(valor) {
  if (valor === undefined || valor === null || valor === '') return 30;
  const n = parseInt(valor, 10);
  if (!Number.isInteger(n) || n < 1) return null;
  return n;
}

// O banco não consegue guardar a chave (permissão negada, banco
// inalcançável ou sem configuração): vale o modo stateless.
function bancoFalhou(e) {
  return isPermissionError(e) || isSupabaseUnavailable(e);
}

function linhaStateless(code, label, diasOuExpiracao) {
  const expiresAt = typeof diasOuExpiracao === 'string'
    ? diasOuExpiracao
    : expiresAtFromDays(diasOuExpiracao);
  return {
    id: `stateless:${code}`,
    key: code,
    type: 'cliente',
    label: (label || '').trim() || 'Sem rótulo',
    active: true,
    expires_at: expiresAt,
    created_at: new Date().toISOString(),
  };
}

async function handler(req, res) {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const supabase = getSupabase();

  if (req.method === 'GET') {
    if (!supabase) return res.json({ keys: [], stateless: true, aviso: AVISO_STATELESS });
    try {
      const { data, error } = await supabase.from('keys').select('id, key, type, label, active, expires_at, created_at').order('created_at', { ascending: false });
      if (error) {
        if (bancoFalhou(error)) return res.json({ keys: [], stateless: true, aviso: AVISO_STATELESS });
        return res.status(500).json(supabaseErrorResponse(error));
      }
      return res.json({ keys: data });
    } catch (e) {
      if (bancoFalhou(e)) return res.json({ keys: [], stateless: true, aviso: AVISO_STATELESS });
      return res.status(500).json(supabaseErrorResponse(e));
    }
  }

  if (req.method === 'POST') {
    const { key, type, label, durationDays } = req.body || {};
    if (!['cliente', 'admin'].includes(type)) return res.status(400).json({ error: 'Tipo deve ser cliente ou admin.' });
    const dias = validarDurationDays(durationDays);
    if (dias === null) return res.status(400).json({ error: 'Duração inválida. Use 7, 30, 90, 365 dias ou um número inteiro positivo.' });
    const rotulo = (label || '').trim() || 'Sem rótulo';

    // Cliente: tenta o banco primeiro; se o banco não consegue guardar
    // (42501 / inalcançável / sem configuração), gera a chave stateless,
    // que funciona no celular do cliente sem o banco.
    if (type === 'cliente' && !supabase) {
      const code = gerarChaveEstateless(rotulo, dias);
      if (!code) return res.status(500).json({ error: 'Não consegui gerar a chave sem o banco. Verifique a configuração do servidor.' });
      return res.status(201).json({ key: linhaStateless(code, rotulo, dias), stateless: true, aviso: AVISO_STATELESS });
    }
    if (type === 'cliente') {
      const value = normalizarChave(key) || generateKey();
      try {
        const { data, error } = await supabase.from('keys').insert({
          key: value,
          type,
          label: rotulo,
          active: true,
          expires_at: expiresAtFromDays(dias),
        }).select().single();
        if (error) {
          if (bancoFalhou(error)) {
            const code = gerarChaveEstateless(rotulo, dias);
            if (!code) return res.status(500).json({ error: 'Não consegui gerar a chave sem o banco. Verifique a configuração do servidor.' });
            return res.status(201).json({ key: linhaStateless(code, rotulo, dias), stateless: true, aviso: AVISO_STATELESS });
          }
          return res.status(400).json(supabaseErrorResponse(error));
        }
        return res.status(201).json({ key: data });
      } catch (e) {
        if (bancoFalhou(e)) {
          const code = gerarChaveEstateless(rotulo, dias);
          if (!code) return res.status(500).json({ error: 'Não consegui gerar a chave sem o banco. Verifique a configuração do servidor.' });
          return res.status(201).json({ key: linhaStateless(code, rotulo, dias), stateless: true, aviso: AVISO_STATELESS });
        }
        return res.status(400).json(supabaseErrorResponse(e));
      }
    }

    // Admin: só pelo banco (chave de admin nunca é stateless).
    if (!supabase) return res.status(500).json({ error: 'Supabase não configurado.' });
    const value = normalizarChave(key) || generateKey();
    const { data, error } = await supabase.from('keys').insert({
      key: value,
      type,
      label: rotulo,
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

    // Chave stateless (id "stateless:KID-C-..."): renovar gera uma
    // NOVA chave com o prazo estendido (a antiga continua valendo até
    // expirar, porque sem o banco não dá para apagar a antiga — o
    // Admin tira a antiga da lista e mostra a nova).
    if (String(id).startsWith('stateless:')) {
      const code = String(id).slice('stateless:'.length);
      const linha = linhaChaveEstateless(code);
      if (!linha) return res.status(404).json({ error: 'Key não encontrada ou expirada.' });
      if (renewDays === undefined) {
        return res.status(400).json({ error: 'Essa chave funciona sem o banco: não dá para desativar antes de expirar. Para trocar o prazo, use Renovar.' });
      }
      const dias = parseInt(renewDays, 10);
      if (!Number.isInteger(dias) || dias < 1) return res.status(400).json({ error: 'renewDays deve ser um número inteiro maior que 0.' });
      const base = Math.max(Date.now(), new Date(linha.expires_at).getTime());
      const novaExpiracao = new Date(base + dias * 86400000).toISOString();
      const novoCode = gerarChaveEstatelessAte(linha.label, novaExpiracao);
      if (!novoCode) return res.status(500).json({ error: 'Não consegui renovar a chave sem o banco.' });
      return res.json({
        key: linhaStateless(novoCode, linha.label, novaExpiracao),
        stateless: true,
        aviso: 'Chave renovada: use a NOVA chave abaixo. A antiga continua valendo até expirar, porque sem o banco não dá para apagar uma chave. ' + AVISO_STATELESS,
      });
    }

    if (!supabase) return res.status(500).json({ error: 'Supabase não configurado.' });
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
    // Chave stateless: só tira da lista do Admin. Sem o banco, a
    // chave continua válida até expirar — o aviso diz isso, sem
    // fingir que ela foi revogada no servidor.
    if (String(id).startsWith('stateless:')) {
      return res.json({
        ok: true,
        stateless: true,
        aviso: 'Chave removida da lista. Atenção: sem o banco liberado, ela continua válida até expirar — para apagar uma chave de verdade, ainda falta liberar a tabela no Supabase.',
      });
    }
    if (!supabase) return res.status(500).json({ error: 'Supabase não configurado.' });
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
