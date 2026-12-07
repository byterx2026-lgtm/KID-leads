// Servidor local / de produção simples (Express).
// Em produção na Vercel, as funções em /api/*.js rodam como serverless
// e este arquivo não é necessário — ele existe para rodar localmente com
// `npm install && npm run dev` e para hospedagens Node tradicionais.
// Nenhuma credencial está neste arquivo.
// Busca: OpenStreetMap (grátis). Não há Google Places.
const path = require('path');
const express = require('express');
const { getSupabase, expiresAtFromDays } = require('./api/lib');
const auth = require('./api/auth');
const search = require('./api/search');
const keys = require('./api/keys');
const leads = require('./api/leads');

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname)));

function adapt(handler) {
  return (req, res) => handler(req, res);
}
app.post('/api/auth', adapt(auth));
app.post('/api/search', adapt(search));
app.get('/api/keys', adapt(keys));
app.post('/api/keys', adapt(keys));
app.patch('/api/keys', adapt(keys));
app.delete('/api/keys', adapt(keys));
app.get('/api/leads', adapt(leads));
app.post('/api/leads', adapt(leads));
app.get('/api/health', (req, res) => res.json({
  ok: true,
  searchProvider: 'openstreetmap',
  supabaseConfigured: Boolean(process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY),
}));

async function seedAdminKey() {
  // Cria a Key de admin inicial (ADMIN_SEED_KEY) apenas se ainda não
  // existir nenhuma Key de admin no banco. Depois disso, crie e gerencie
  // Keys pelo painel administrativo e apague/rotacione a seed se quiser.
  // A chave de admin inicial vale 365 dias.
  const seed = process.env.ADMIN_SEED_KEY;
  if (!seed) return;
  const supabase = getSupabase();
  if (!supabase) return;
  const { data } = await supabase.from('keys').select('id').eq('type', 'admin').limit(1);
  if (data && data.length) return;
  await supabase.from('keys').insert({
    key: String(seed).trim().toUpperCase(),
    type: 'admin',
    label: 'Admin principal',
    active: true,
    expires_at: expiresAtFromDays(365),
  });
  console.log('Key de admin inicial criada no banco (a partir de ADMIN_SEED_KEY).');
}

const port = process.env.PORT || 3000;
app.listen(port, async () => {
  await seedAdminKey().catch((e) => console.error('Falha ao verificar Key de admin inicial:', e.message));
  console.log(`KID Leads rodando em http://localhost:${port}`);
  console.log('Busca: OpenStreetMap (grátis)');
  console.log('Supabase configurado:', Boolean(process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY));
});
