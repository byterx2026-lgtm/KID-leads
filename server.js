// Servidor KID Leads (Express).
//
// COMO ISSO RODA NA VERCEL (documentação oficial da Vercel, guia
// "Ship A Express App On Vercel"):
// - A Vercel detecta o Express e roda o app como UMA única Function;
//   TODAS as requisições chegam a este app e o roteador do Express decide.
// - O `express.static()` é IGNORADO na Vercel: arquivos estáticos têm que
//   estar em `public/` — a Vercel os serve pelo CDN. Por isso index.html,
//   styles.css e app.js ficam em `public/` (o `express.static(public)`
//   abaixo só vale para rodar localmente com `npm run dev`).
// - Sem rota GET / explícita, o Express devolvia "Cannot GET /" — era o
//   erro que aparecia no site publicado. Agora GET / e qualquer GET fora
//   de /api/* devolvem public/index.html.
// - Na Vercel não há servidor sempre ligado: `app.listen` só roda quando
//   este arquivo é executado direto (`npm run dev`). No serverless, o app
//   é exportado (module.exports) e a Vercel o invoca por requisição.
// - A chave de admin inicial (ADMIN_SEED_KEY) é criada na primeira
//   requisição a /api/* (middleware abaixo), porque no serverless não há
//   "subida do servidor" — sem isso, o login de admin nunca funcionaria
//   no deploy.
// Busca: OpenStreetMap (grátis). Não há Google Places.
// Nenhuma credencial está neste arquivo.
const fs = require('fs');
const path = require('path');
const express = require('express');
const { getSupabase, expiresAtFromDays } = require('./api/lib');
const auth = require('./api/auth');
const search = require('./api/search');
const keys = require('./api/keys');
const leads = require('./api/leads');

const app = express();
app.use(express.json());

// Arquivos estáticos: na Vercel eles são servidos pelo CDN a partir de
// public/. Localmente, este middleware faz o mesmo papel.
const publicDir = path.join(__dirname, 'public');
app.use(express.static(publicDir));

// Arquivo da tela de login: public/index.html, com o index.html da raiz
// como reserva (layouts antigos).
const INDEX_HTML = fs.existsSync(path.join(publicDir, 'index.html'))
  ? path.join(publicDir, 'index.html')
  : path.join(__dirname, 'index.html');

function adapt(handler) {
  return (req, res) => handler(req, res);
}

// No serverless não há "subida do servidor": garante a chave de admin
// inicial antes da primeira rota de API — o login depende dela.
// (Precisa ficar ANTES das rotas /api/*, senão o Express responde antes.)
app.use('/api', (req, res, next) => {
  seedAdminKeyOnce().then(() => next(), () => next());
});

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

// Página inicial: a tela de login do KID Leads.
app.get('/', (req, res) => {
  res.sendFile(INDEX_HTML);
});

// Qualquer outro GET que não seja API nem arquivo estático volta para a
// tela de login (o app é de página única). Rotas /api/* sem handler dão 404.
app.get('*', (req, res) => {
  if (req.path === '/api' || req.path.startsWith('/api/')) {
    return res.status(404).json({ error: 'Rota não encontrada.' });
  }
  res.sendFile(INDEX_HTML);
});

// Erros explícitos (a Vercel recomenda não deixar o Express devolver o
// erro padrão sem tratamento).
app.use((err, req, res, next) => {
  console.error(err);
  if (req.path && req.path.startsWith('/api')) {
    return res.status(500).json({ error: 'Erro interno do servidor.' });
  }
  res.status(500).send('Erro interno do servidor.');
});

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

// A seed roda no máximo uma vez por processo. Se falhar (ex.: Supabase
// fora do ar no cold start), tenta de novo na próxima requisição.
let seedPromise = null;
function seedAdminKeyOnce() {
  if (!seedPromise) {
    seedPromise = seedAdminKey().catch((e) => {
      seedPromise = null;
      console.error('Falha ao verificar Key de admin inicial:', e.message);
    });
  }
  return seedPromise;
}

// Exporta o app para a Vercel (que o invoca por requisição) e para
// api/index.js. O servidor só escuta uma porta quando executado direto.
module.exports = app;
module.exports.default = app;

if (require.main === module) {
  const port = process.env.PORT || 3000;
  app.listen(port, async () => {
    await seedAdminKeyOnce();
    console.log(`KID Leads rodando em http://localhost:${port}`);
    console.log('Busca: OpenStreetMap (grátis)');
    console.log('Supabase configurado:', Boolean(process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY));
  });
}
