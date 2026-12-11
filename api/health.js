// GET /api/health — mesma resposta do Express (server.js), como função
// serverless independente. Não precisa de Supabase configurado.
const { provedorBusca } = require('./lib');

function handler(req, res) {
  if (req.method !== 'GET') return res.status(405).json({ error: 'Use GET.' });
  return res.json({
    ok: true,
    searchProvider: provedorBusca(),
    supabaseConfigured: Boolean(process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY),
  });
}

module.exports = handler;
module.exports.default = handler;
