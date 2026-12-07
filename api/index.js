// Entrada explícita do Express na Vercel.
// A Vercel já detecta server.js na raiz, mas este arquivo deixa o
// roteamento explícito: qualquer requisição que chegar aqui é tratada
// pelo mesmo app Express (rotas /api/*, GET / e fallback para index.html).
// Não chama app.listen: no serverless a Vercel invoca o app exportado.
const app = require('../server');

module.exports = app;
module.exports.default = app;
