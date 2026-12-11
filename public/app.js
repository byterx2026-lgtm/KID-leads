"use strict";

// KID Leads — versão deploy (servidor): chaves e busca validadas no servidor.
// Busca grátis no servidor: OpenStreetMap, sem pagar nada.
// NÃO há leads de exemplo / falsos: sem resultado real, a tela mostra "nenhum lead".
// Chaves: validadas em POST /api/auth e gerenciadas em /api/keys (servidor +
// Supabase). A sessão fica só em sessionStorage. Nenhuma chave fixa existe
// no frontend. Status/favoritos/histórico/créditos continuam locais
// (localStorage, neste aparelho) — só o status também é enviado ao servidor
// (POST /api/leads, sem bloquear a tela se falhar).

// ---------- Chaves com prazo (validadas no servidor) ----------
// Modelo da chave em sessão: { code, type: "cliente"|"admin", label,
// expiresAt } — expiresAt em ms (ou null quando o servidor não informa).
// A lista do Admin vem de GET /api/keys; criar/renovar/excluir usam
// POST/PATCH/DELETE /api/keys com o header x-api-key. A sessão (quem
// entrou) fica só em sessionStorage (kid_leads_session) e é revalidada
// em POST /api/auth a cada carregamento da página.
var SESSAO_STORAGE = "kid_leads_session";
var UM_DIA_MS = 24 * 60 * 60 * 1000;
var chavesCriadas = [];   // objetos de chave vindos do servidor (só Admin)
var chaveSessaoAtual = null; // objeto da chave usada para entrar
var statusLeads = {};     // status de cada lead no funil (salvo neste aparelho)
var favoritos = {};       // id -> lead salvo
var historicoContatos = []; // [{id,nome,telefone,quando,status}]
var vistosAntes = {};     // id -> primeira data vista (detector de duplicados)
var leadsPorId = {};      // id -> lead atual (funil, favoritos, prévia)
var leadPreviaAtual = null;
var leadAbordagemAtual = null;
var FUNIL_ETAPAS = ["Novo", "Contatado", "Interessado", "Negociação", "Cliente"];
function _carregarJSON(chave, padrao) { try { var v = localStorage.getItem(chave); return v ? JSON.parse(v) : padrao; } catch (e) { return padrao; } }
function _salvarJSON(chave, valor) { try { localStorage.setItem(chave, JSON.stringify(valor)); } catch (e) {} }
statusLeads = _carregarJSON("kid_leads_status_v1", {});
favoritos = _carregarJSON("kid_leads_favs_v1", {});
historicoContatos = _carregarJSON("kid_leads_history_v1", []);
vistosAntes = _carregarJSON("kid_leads_seen_v1", {});
function salvarStatus() { _salvarJSON("kid_leads_status_v1", statusLeads); }
function salvarFavoritos() { _salvarJSON("kid_leads_favs_v1", favoritos); }
function salvarHistorico() { _salvarJSON("kid_leads_history_v1", historicoContatos); }
// Sincroniza o status de um lead com o servidor (POST /api/leads) sem
// bloquear a tela: falha silenciosa. O servidor só aceita estes status,
// por isso Contatado vira "Mensagem enviada" e Negociação vira
// "Interessado" lá — o funil completo continua salvo neste aparelho.
var STATUS_SERVIDOR = { Novo: "Novo", Contatado: "Mensagem enviada", Interessado: "Interessado", "Negociação": "Interessado", Cliente: "Cliente", Descartado: "Descartado", "Mensagem enviada": "Mensagem enviada", Respondeu: "Interessado" };
function sincronizarStatusLead(lead, status) {
  try {
    if (!lead || !chaveSessaoAtual) return;
    var fone = lead.celular ? "55" + lead.celular : (lead.telefone || "");
    if (!fone) return;
    fetch("/api/leads", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key: chaveSessaoAtual.code, name: lead.nome, phone: fone, status: STATUS_SERVIDOR[status] || "Novo", region: regiaoAtual || "", niche: (el("nicho") && el("nicho").value) || "" }) }).catch(function () {});
  } catch (e) {}
}
function registrarContato(lead, status) {
  if (!lead) return;
  var hoje = new Date().toLocaleString("pt-BR");
  var existe = historicoContatos.some(function (h) { return h.id === lead.id; });
  if (!existe) historicoContatos.unshift({ id: lead.id, nome: lead.nome, telefone: lead.telefone || lead.fixo || "", quando: hoje, status: status || "Contatado" });
  else historicoContatos.forEach(function (h) { if (h.id === lead.id) { h.quando = hoje; h.status = status || h.status; } });
  salvarHistorico();
}
function marcarVistos(lista) {
  var agora = new Date().toISOString().slice(0, 10);
  var novos = 0;
  (lista || []).forEach(function (l) { if (l && l.id) { leadsPorId[l.id] = l; if (!vistosAntes[l.id]) { vistosAntes[l.id] = agora; novos++; } } });
  _salvarJSON("kid_leads_seen_v1", vistosAntes);
  return novos;
}

// Valida uma chave no servidor. Devolve { ok: true, papel, chave } ou
// { ok: false, erro, expirada }. O erro já vem em português do servidor.
async function validarChaveNoServidor(valor) {
  var codigo = String(valor || "").trim().toUpperCase();
  if (!codigo) return { ok: false, erro: "Digite sua chave." };
  var resp;
  try {
    resp = await fetch("/api/auth", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key: codigo }) });
  } catch (e) {
    return { ok: false, erro: "Não consegui falar com o servidor agora. Confira a internet e tente de novo." };
  }
  var dados = null;
  try { dados = await resp.json(); } catch (e) { dados = null; }
  if (resp.ok && dados && dados.ok) {
    return { ok: true, papel: dados.type, chave: { code: codigo, type: dados.type, label: dados.label || "", expiresAt: dados.expiresAt ? Date.parse(dados.expiresAt) : null, daysRemaining: dados.daysRemaining } };
  }
  var msg = (dados && dados.error) || "Chave inválida. Confira e tente de novo.";
  return { ok: false, erro: msg, expirada: !!(dados && dados.expired) };
}
function chaveExpirada(k) {
  return !!(k && k.expiresAt && Date.now() > k.expiresAt);
}
function formatarData(ms) {
  if (!ms) return "—";
  try { return new Date(ms).toLocaleDateString("pt-BR"); } catch (e) { return "—"; }
}
// Texto de validade usado na tela da chave, no chip da sessão e no Admin.
function textoValidade(k) {
  if (!k) return "";
  if (!k.expiresAt) return "Sem data de expiração informada.";
  if (chaveExpirada(k)) return "Expirada em " + formatarData(k.expiresAt) + ".";
  var resto = k.expiresAt - Date.now();
  var dias = Math.round(resto / UM_DIA_MS);
  if (resto >= UM_DIA_MS) return "Válida por mais " + dias + (dias === 1 ? " dia" : " dias") + " — expira em " + formatarData(k.expiresAt) + ".";
  var horas = Math.floor(resto / (60 * 60 * 1000));
  if (horas >= 1) return "Válida por mais " + horas + (horas === 1 ? " hora" : " horas") + " — expira em " + formatarData(k.expiresAt) + ".";
  var minutos = Math.max(1, Math.floor(resto / 60000));
  return "Válida por mais " + minutos + (minutos === 1 ? " minuto" : " minutos") + " — expira em " + formatarData(k.expiresAt) + ".";
}
// (A validação de chave é feita no servidor por validarChaveNoServidor;
// não existe mais nenhuma verificação de chave no navegador.)

// ---------- Elementos ----------
function el(id) { return document.getElementById(id); }

// Menu dos 3 tracinhos: os cliques são ligados AQUI, logo no começo do
// script, para funcionarem mesmo se algum código mais abaixo falhar
// neste aparelho. abrirDrawer/fecharDrawer são declarações de função
// (o navegador as conhece antes de rodar o script inteiro).
(function () {
  var bm = document.getElementById("botao-menu");
  if (bm) bm.addEventListener("click", function () {
    var d = document.getElementById("drawer");
    if (d && d.classList.contains("aberto")) fecharDrawer(); else abrirDrawer();
  });
  var bf = document.getElementById("drawer-fechar");
  if (bf) bf.addEventListener("click", fecharDrawer);
  var fd = document.getElementById("drawer-fundo");
  if (fd) fd.addEventListener("click", fecharDrawer);
  // TODAS as opções do menu lateral também são ligadas AQUI, neste bloco
  // inicial: mostrarAba e sair são declarações de função (conhecidas antes
  // de o script rodar inteiro). Ligar as opções só mais abaixo era o bug:
  // quando a página reabria com a sessão salva, restaurarSessao() rodava no
  // meio do script, chamava entrar() → atualizarContagensExibidas() →
  // renderizarChipsCidades(), que lia CIDADES_RAPIDAS antes de ela existir
  // (a atribuição fica ~1500 linhas abaixo) — o erro matava o script inteiro
  // e nenhum clique das opções do menu (nem de quase nada) era ligado. O
  // botão dos tracinhos abria o menu (ligado aqui), mas as opções não
  // respondiam. Por isso TODAS as ligações do menu ficam neste bloco.
  var itensMenu = [
    ["aba-buscar", "buscar"], ["aba-criarsite", "criarsite"],
    ["aba-sites", "sites"], ["aba-contatos", "contatos"],
    ["aba-financeiro", "financeiro"], ["aba-feedback", "feedback"],
    ["aba-favoritos", "favoritos"], ["aba-funil", "funil"],
    ["aba-historico", "historico"], ["aba-agente", "agente"],
    ["aba-admin", "admin"]
  ];
  itensMenu.forEach(function (par) {
    var b = document.getElementById(par[0]);
    if (b) b.addEventListener("click", function () { mostrarAba(par[1]); });
  });
  var bs = document.getElementById("botao-sair");
  if (bs) bs.addEventListener("click", sair);
})();
var telaChave = el("tela-chave");
var app = el("app");
var campoChave = el("campo-chave");
var erroChave = el("erro-chave");
var abaBuscar = el("aba-buscar");
var abaAdmin = el("aba-admin");
var painelBuscar = el("painel-buscar");
var painelAdmin = el("painel-admin");

// ---------- Entrada / saída ----------
function atualizarChipSessao() {
  var chip = el("chip-sessao");
  if (!chaveSessaoAtual) { chip.hidden = true; return; }
  el("chip-chave-texto").textContent = chaveSessaoAtual.code;
  var validade = el("chip-validade-texto");
  validade.textContent = textoValidade(chaveSessaoAtual);
  validade.classList.toggle("expirada", chaveExpirada(chaveSessaoAtual));
  var dch = el("drawer-chave-txt");
  if (dch) dch.textContent = "Chave " + chaveSessaoAtual.code + " • " + (chaveSessaoAtual.type === "admin" ? "Admin" : "Cliente");
  chip.hidden = false;
}
function entrar(resultado) {
  chaveSessaoAtual = resultado.chave;
  try { sessionStorage.setItem(SESSAO_STORAGE, resultado.chave.code); } catch (e) {}
  document.body.classList.remove("tela-login");
  telaChave.hidden = true;
  app.hidden = false;
  if (resultado.papel === "admin") {
    abaAdmin.hidden = false;
  } else {
    // Chave normal (cliente): a função de admin não aparece de jeito nenhum —
    // a aba e o painel são removidos da página nesta sessão, não só escondidos.
    // Ao sair, a página recarrega (ver sair()) e tudo volta ao estado inicial.
    abaAdmin.hidden = true;
    painelAdmin.hidden = true;
    if (abaAdmin.parentNode) abaAdmin.parentNode.removeChild(abaAdmin);
    if (painelAdmin.parentNode) painelAdmin.parentNode.removeChild(painelAdmin);
  }
  atualizarChipSessao();
  atualizarSaldoCreditos();
  atualizarContagensExibidas();
  mostrarAba("buscar");
}
function sair() {
  try { sessionStorage.removeItem(SESSAO_STORAGE); } catch (e) {}
  chaveSessaoAtual = null;
  location.reload();
}
async function tentarEntrar() {
  var botao = el("botao-entrar");
  botao.disabled = true;
  botao.textContent = "Entrando…";
  try {
    var resultado = await validarChaveNoServidor(campoChave.value);
    if (!resultado.ok) {
      erroChave.textContent = resultado.erro;
      erroChave.hidden = false;
      return;
    }
    erroChave.hidden = true;
    entrar(resultado);
  } finally {
    botao.disabled = false;
    botao.textContent = "Entrar";
  }
}
// Mostra a validade da chave enquanto a pessoa digita na tela de entrada.
// Consulta o servidor (POST /api/auth) com espera de 400 ms depois da
// última tecla e só a partir de 4 caracteres, para não disparar a cada letra.
var _validadeTimer = null;
var _validadeSeq = 0;
function atualizarInfoValidade() {
  var info = el("info-validade-chave");
  var valor = (campoChave.value || "").trim();
  if (_validadeTimer) clearTimeout(_validadeTimer);
  if (!valor || valor.length < 4) { info.hidden = true; return; }
  _validadeTimer = setTimeout(function () {
    var seq = ++_validadeSeq;
    var atual = (campoChave.value || "").trim();
    validarChaveNoServidor(atual).then(function (r) {
      if (seq !== _validadeSeq) return; // outra tecla já disparou uma nova consulta
      if (!r.ok) {
        if (r.expirada) {
          info.className = "info-validade expirada";
          info.textContent = r.erro;
          info.hidden = false;
        } else {
          info.hidden = true;
        }
        return;
      }
      info.className = "info-validade ok";
      info.textContent = "Chave reconhecida: " + textoValidade(r.chave);
      info.hidden = false;
    });
  }, 400);
}
campoChave.addEventListener("input", atualizarInfoValidade);
// Sessão salva: se a chave guardada ainda vale, entra direto; se expirou
// ou foi apagada, volta para a tela da chave com o aviso certo.
// ATENÇÃO: esta função só é CHAMADA no fim do script (procure por
// "restaurarSessao();" no fim do arquivo). Ela chama entrar(), que usa
// tabelas definidas no fim do arquivo (CIDADES_RAPIDAS, créditos) —
// chamá-la aqui no meio matava o script na reabertura com sessão salva
// e deixava os cliques do menu sem ligação nenhuma.
async function restaurarSessao() {
  var codigo = null;
  try { codigo = sessionStorage.getItem(SESSAO_STORAGE); } catch (e) {}
  if (!codigo) return;
  var resultado = await validarChaveNoServidor(codigo);
  if (resultado && resultado.ok) {
    entrar(resultado);
    return;
  }
  try { sessionStorage.removeItem(SESSAO_STORAGE); } catch (e) {}
  campoChave.value = codigo;
  erroChave.textContent = (resultado && resultado.erro) || "Sua chave não é mais válida. Entre de novo.";
  erroChave.hidden = false;
  atualizarInfoValidade();
}
function mostrarAba(qual) {
  // Trava: sem chave de admin nesta sessão, o painel admin nunca abre —
  // qualquer pedido para mostrar a aba "admin" volta para a busca.
  if (qual === "admin" && (!chaveSessaoAtual || chaveSessaoAtual.type !== "admin")) {
    qual = "buscar";
  }
  var paineis = { buscar: painelBuscar, admin: painelAdmin, favoritos: el("painel-favoritos"), funil: el("painel-funil"), historico: el("painel-historico"), agente: el("painel-agente"), criarsite: el("painel-criar-site"), sites: el("painel-sites"), contatos: el("painel-contatos"), financeiro: el("painel-financeiro"), feedback: el("painel-feedback") };
  Object.keys(paineis).forEach(function (k) { if (paineis[k]) paineis[k].hidden = k !== qual; });
  var botoes = { buscar: abaBuscar, admin: abaAdmin, favoritos: el("aba-favoritos"), funil: el("aba-funil"), historico: el("aba-historico"), agente: el("aba-agente"), criarsite: el("aba-criarsite"), sites: el("aba-sites"), contatos: el("aba-contatos"), financeiro: el("aba-financeiro"), feedback: el("aba-feedback") };
  Object.keys(botoes).forEach(function (k) { if (botoes[k]) botoes[k].classList.toggle("ativa", qual === k); });
  if (qual === "admin") renderizarChaves();
  if (qual === "favoritos") renderizarFavoritos();
  if (qual === "funil") renderizarFunil();
  if (qual === "historico") renderizarHistorico();
  if (qual === "agente") { atualizarSelectAgente(); iniciarChatSePreciso(); }
  if (qual === "sites") renderizarSites();
  if (qual === "contatos") renderizarContatos();
  if (qual === "financeiro") renderizarFinanceiro();
  if (qual === "feedback") renderizarFeedback();
  fecharDrawer();
}

el("botao-entrar").addEventListener("click", tentarEntrar);
campoChave.addEventListener("keydown", function (e) { if (e.key === "Enter") tentarEntrar(); });
// Os cliques das opções do menu lateral (Buscar, Criar site, Sites,
// Contatos, Financeiro, Feedback, Favoritos, Funil, Histórico, Agente,
// Admin) e do botão Sair são ligados no bloco inicial do script, logo
// após a função el — não ligar de novo aqui, senão cada clique dispararia
// mostrarAba/sair duas vezes.

// ---------- Admin: criar / copiar / renovar / excluir chaves ----------
function gerarChave() {
  var letras = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  function bloco(n) {
    var s = "";
    for (var i = 0; i < n; i++) s += letras[Math.floor(Math.random() * letras.length)];
    return s;
  }
  return "KID-" + bloco(4) + "-" + bloco(4);
}
function mostrarSucessoAdmin(texto) {
  var ok = el("sucesso-admin");
  ok.textContent = texto;
  ok.hidden = false;
  el("erro-admin").hidden = true;
}
function mostrarErroAdmin(texto) {
  var erro = el("erro-admin");
  erro.textContent = texto;
  erro.hidden = false;
  el("sucesso-admin").hidden = true;
}
// Chaves de cliente sem banco (stateless): o servidor não consegue
// guardar no Supabase (tabela sem permissão), então a chave criada
// fica salva também NESTE aparelho (localStorage), para o Pedro ver
// a lista das chaves que ele já emitiu quando abrir o Admin de novo.
// A chave em si vale no celular do cliente sem o banco (o servidor
// valida pelo checksum), mas a LISTA dela só existe neste aparelho
// até o banco ser liberado.
var CHAVES_EMITIDAS_LS = "kid_leads_chaves_emitidas";
function lerChavesEmitidas() {
  try {
    var v = JSON.parse(localStorage.getItem(CHAVES_EMITIDAS_LS) || "[]");
    return Array.isArray(v) ? v : [];
  } catch (e) { return []; }
}
function salvarChavesEmitidas(lista) {
  try { localStorage.setItem(CHAVES_EMITIDAS_LS, JSON.stringify(lista)); } catch (e) {}
}
function guardarChaveEmitida(k) {
  var lista = lerChavesEmitidas().filter(function (x) { return x.code !== k.code; });
  lista.push(k);
  salvarChavesEmitidas(lista);
}
function removerChaveEmitida(code) {
  salvarChavesEmitidas(lerChavesEmitidas().filter(function (x) { return x.code !== code; }));
}
async function renderizarChaves() {
  var ul = el("lista-chaves");
  var erro = el("erro-admin");
  ul.innerHTML = "";
  el("sem-chaves").hidden = true;
  var resp;
  try {
    resp = await fetch("/api/keys", { headers: { "x-api-key": chaveSessaoAtual ? chaveSessaoAtual.code : "" } });
  } catch (e) {
    mostrarErroAdmin("Não consegui falar com o servidor agora. Confira a internet e tente de novo.");
    return;
  }
  if (resp.status === 403) {
    // A chave perdeu o acesso de admin: esconde o Admin como para cliente.
    if (abaAdmin && abaAdmin.parentNode) abaAdmin.parentNode.removeChild(abaAdmin);
    if (painelAdmin && painelAdmin.parentNode) painelAdmin.parentNode.removeChild(painelAdmin);
    mostrarAba("buscar");
    return;
  }
  var dados = null;
  try { dados = await resp.json(); } catch (e) { dados = null; }
  if (!resp.ok) {
    mostrarErroAdmin((dados && dados.error) || "Não consegui carregar as chaves.");
    return;
  }
  chavesCriadas = (dados.keys || []).map(function (row) {
    return {
      id: row.id,
      code: String(row.key || "").trim().toUpperCase(),
      type: row.type === "admin" ? "admin" : "cliente",
      label: row.label || "",
      active: row.active !== false,
      createdAt: row.created_at ? Date.parse(row.created_at) : Date.now(),
      expiresAt: row.expires_at ? Date.parse(row.expires_at) : null
    };
  });
  // Mescla as chaves stateless emitidas neste aparelho (salvas no
  // localStorage), que o servidor não guarda no banco: sem isso o
  // Pedro criaria a chave e ela sumiria da lista ao recarregar.
  var locais = lerChavesEmitidas().map(function (x) {
    return {
      id: x.id || ("stateless:" + x.code),
      code: String(x.code || "").toUpperCase(),
      type: x.type || "cliente",
      label: x.label || "",
      active: x.active !== false,
      createdAt: x.createdAt || Date.now(),
      expiresAt: x.expiresAt || null,
      stateless: true
    };
  });
  var codigosServidor = {};
  chavesCriadas.forEach(function (k) { codigosServidor[k.code] = true; });
  locais.forEach(function (k) { if (k.code && !codigosServidor[k.code]) chavesCriadas.push(k); });
  // Aviso honesto quando o Admin está no modo sem banco.
  var avisoEl = el("aviso-chaves-estateless");
  if (avisoEl) {
    avisoEl.hidden = !(dados.stateless || locais.length > 0);
    if (dados.aviso) avisoEl.textContent = dados.aviso;
  }
  el("sem-chaves").hidden = chavesCriadas.length > 0;
  // Mais recentes primeiro.
  var ordenadas = chavesCriadas.slice().sort(function (a, b) { return (b.createdAt || 0) - (a.createdAt || 0); });
  ordenadas.forEach(function (k) {
    var expirada = chaveExpirada(k) || k.active === false;
    var li = document.createElement("li");
    li.className = "chave-item";

    var info = document.createElement("div");
    info.className = "chave-info";
    var codigo = document.createElement("code");
    codigo.textContent = k.code;
    info.appendChild(codigo);
    info.appendChild(document.createTextNode(" "));
    var seloTipo = document.createElement("span");
    seloTipo.className = "selinho " + (k.type === "admin" ? "selo-tipo-admin" : "selo-tipo-cliente");
    seloTipo.textContent = k.type === "admin" ? "Admin" : "Cliente";
    info.appendChild(seloTipo);
    var seloStatus = document.createElement("span");
    seloStatus.className = "selinho " + (expirada ? "selo-expirada" : "selo-ativa");
    seloStatus.textContent = expirada ? "Expirada" : "Ativa";
    info.appendChild(seloStatus);
    if (k.stateless) {
      var seloEst = document.createElement("span");
      seloEst.className = "selinho selo-sem-fone";
      seloEst.textContent = "Sem banco";
      info.appendChild(seloEst);
    }
    var meta = document.createElement("span");
    meta.className = "chave-meta";
    var partes = [];
    if (k.label) partes.push("Cliente: " + k.label);
    partes.push("Criada em " + formatarData(k.createdAt));
    if (k.expiresAt) partes.push("Expira em " + formatarData(k.expiresAt));
    else partes.push("Sem expiração");
    partes.push(textoValidade(k));
    meta.textContent = partes.join(" • ");
    info.appendChild(meta);
    li.appendChild(info);

    var botoes = document.createElement("span");
    botoes.className = "chave-botoes";
    var copiar = document.createElement("button");
    copiar.type = "button"; copiar.className = "botao mini"; copiar.textContent = "Copiar";
    copiar.addEventListener("click", function () { copiarTexto(k.code, copiar); });
    var renovar = document.createElement("button");
    renovar.type = "button"; renovar.className = "botao mini"; renovar.textContent = "Renovar +30 dias";
    renovar.addEventListener("click", async function () {
      renovar.disabled = true;
      try {
        var r = await fetch("/api/keys?id=" + encodeURIComponent(k.id), { method: "PATCH", headers: { "Content-Type": "application/json", "x-api-key": chaveSessaoAtual.code }, body: JSON.stringify({ renewDays: 30 }) });
        var d = null; try { d = await r.json(); } catch (e) {}
        if (!r.ok) { mostrarErroAdmin((d && d.error) || "Não consegui renovar a chave."); renovar.disabled = false; return; }
        // Chave sem banco: a renovação gera uma NOVA chave (a antiga
        // continua valendo até expirar). Troca na lista deste aparelho.
        if (d && d.stateless && d.key && d.key.key) {
          var novoCodigo = String(d.key.key).toUpperCase();
          removerChaveEmitida(k.code);
          guardarChaveEmitida({ id: d.key.id, code: novoCodigo, type: "cliente", label: d.key.label || k.label, createdAt: Date.parse(d.key.created_at || new Date().toISOString()), expiresAt: d.key.expires_at ? Date.parse(d.key.expires_at) : null });
          await renderizarChaves();
          mostrarSucessoAdmin("Chave renovada. Use a NOVA chave " + novoCodigo + " — a antiga continua valendo até expirar. " + (d.aviso || ""));
          renovar.disabled = false;
          return;
        }
        if (chaveSessaoAtual && chaveSessaoAtual.code === k.code) { var rv = await validarChaveNoServidor(k.code); if (rv.ok) { chaveSessaoAtual = rv.chave; atualizarChipSessao(); } }
        await renderizarChaves();
        mostrarSucessoAdmin("Chave " + k.code + " renovada por mais 30 dias.");
      } catch (e) { mostrarErroAdmin("Não consegui falar com o servidor agora."); }
      renovar.disabled = false;
    });
    var excluir = document.createElement("button");
    excluir.type = "button"; excluir.className = "botao mini botao-perigo"; excluir.textContent = "Excluir";
    excluir.addEventListener("click", function () {
      // Confirmação dentro da própria página, sem janela do navegador.
      if (li.querySelector(".confirmacao-box")) return;
      var caixa = document.createElement("div");
      caixa.className = "confirmacao-box";
      var pergunta = document.createElement("span");
      pergunta.textContent = "Excluir a chave " + k.code + "? Ela para de funcionar na hora e não tem como desfazer.";
      caixa.appendChild(pergunta);
      var acoes = document.createElement("span");
      acoes.className = "chave-botoes";
      var sim = document.createElement("button");
      sim.type = "button"; sim.className = "botao mini botao-perigo"; sim.textContent = "Sim, excluir";
      sim.addEventListener("click", async function () {
        try {
          var r = await fetch("/api/keys?id=" + encodeURIComponent(k.id), { method: "DELETE", headers: { "x-api-key": chaveSessaoAtual.code } });
          var d = null; try { d = await r.json(); } catch (e) {}
          if (!r.ok) { mostrarErroAdmin((d && d.error) || "Não consegui excluir a chave."); return; }
          if (k.stateless) removerChaveEmitida(k.code);
          await renderizarChaves();
          mostrarSucessoAdmin("Chave " + k.code + " excluída da lista." + (d && d.aviso ? " " + d.aviso : " Ela já não entra mais."));
        } catch (e) { mostrarErroAdmin("Não consegui falar com o servidor agora."); }
      });
      var nao = document.createElement("button");
      nao.type = "button"; nao.className = "botao mini"; nao.textContent = "Cancelar";
      nao.addEventListener("click", function () { caixa.remove(); });
      acoes.appendChild(sim); acoes.appendChild(nao);
      caixa.appendChild(document.createElement("br"));
      caixa.appendChild(acoes);
      li.appendChild(caixa);
    });
    botoes.appendChild(copiar); botoes.appendChild(renovar); botoes.appendChild(excluir);
    li.appendChild(botoes);
    ul.appendChild(li);
  });
}
el("duracao-chave").addEventListener("change", function () {
  el("campo-dias-custom").hidden = this.value !== "custom";
});
el("botao-gerar-chave").addEventListener("click", function () {
  el("nova-chave").value = gerarChave();
  el("erro-admin").hidden = true;
});
el("botao-criar-chave").addEventListener("click", async function () {
  var chave = (el("nova-chave").value || "").trim().toUpperCase();
  if (chave && chave.length < 4) { mostrarErroAdmin("A chave precisa ter pelo menos 4 caracteres."); return; }
  var tipo = el("tipo-chave").value === "admin" ? "admin" : "cliente";
  var rotulo = (el("rotulo-chave").value || "").trim();
  var dias;
  if (el("duracao-chave").value === "custom") {
    dias = parseInt(el("dias-custom").value, 10);
    if (!dias || dias < 1 || dias > 3650) { mostrarErroAdmin("Na duração personalizada, digite um número de dias entre 1 e 3650."); return; }
  } else {
    dias = parseInt(el("duracao-chave").value, 10);
  }
  var corpo = { type: tipo, label: rotulo, durationDays: dias };
  if (chave) corpo.key = chave; // vazio = o servidor gera uma chave automática
  var resp;
  try {
    resp = await fetch("/api/keys", { method: "POST", headers: { "Content-Type": "application/json", "x-api-key": chaveSessaoAtual.code }, body: JSON.stringify(corpo) });
  } catch (e) {
    mostrarErroAdmin("Não consegui falar com o servidor agora. Confira a internet e tente de novo.");
    return;
  }
  var dados = null;
  try { dados = await resp.json(); } catch (e) { dados = null; }
  if (!resp.ok) { mostrarErroAdmin((dados && dados.error) || "Não consegui criar a chave."); return; }
  var criada = (dados && dados.key) || {};
  var codigoCriado = String(criada.key || chave || "").toUpperCase();
  // Chave sem banco: guarda também neste aparelho, senão ela some da
  // lista ao recarregar (o servidor não a guarda no Supabase).
  if (codigoCriado && (dados.stateless || codigoCriado.indexOf("KID-C-") === 0)) {
    guardarChaveEmitida({ id: criada.id, code: codigoCriado, type: tipo, label: rotulo, createdAt: Date.parse(criada.created_at || new Date().toISOString()), expiresAt: criada.expires_at ? Date.parse(criada.expires_at) : null });
  }
  el("nova-chave").value = "";
  el("rotulo-chave").value = "";
  await renderizarChaves();
  mostrarSucessoAdmin("Chave " + codigoCriado + " criada (" + (tipo === "admin" ? "admin" : "cliente") + ", " + dias + (dias === 1 ? " dia" : " dias") + ") — expira em " + formatarData(criada.expires_at ? Date.parse(criada.expires_at) : null) + ". Toque em Copiar na lista para enviar ao cliente.");
});

// ---------- Nichos -> etiquetas do OpenStreetMap ----------

// Plataformas de pedido / cardápio: contam como "com site" e são excluídas dos leads.
var PLATAFORMAS = [
  "ifood.com.br", "pedir.delivery", "menudino.com", "whatsmenu.com.br",
  "instadelivery.com.br", "goomer.app", "deliverymuch.com.br", "aiqfome.com.br",
  "cardapioweb.com.br"
];

// ---------- Telefone: só celular brasileiro ----------
// Regra: DDD (2 dígitos) + 9 + 8 dígitos = 11 dígitos. Ex.: 47 9XXXX-XXXX.
// Telefone fixo (10 dígitos) e número sem telefone são descartados.
function normalizarCelular(valor) {
  if (!valor) return null;
  var digitos = String(valor).replace(/\D/g, "");
  if (digitos.indexOf("55") === 0 && digitos.length > 11) digitos = digitos.slice(2);
  if (digitos.length !== 11) return null;
  if (digitos.charAt(2) !== "9") return null;
  return digitos;
}
function normalizarFixo(valor) {
  if (!valor) return null;
  var digitos = String(valor).replace(/\D/g, "");
  if (digitos.indexOf("55") === 0 && digitos.length > 10) digitos = digitos.slice(2);
  if (digitos.length !== 10) return null;
  return digitos;
}
function formatarTelefone(digitos) {
  return "+55 " + digitos.slice(0, 2) + " " + digitos.slice(2, 7) + "-" + digitos.slice(7);
}
function formatarFixo(digitos) {
  return "+55 " + digitos.slice(0, 2) + " " + digitos.slice(2, 6) + "-" + digitos.slice(6);
}
// Um comércio pode ter mais de um número no mesmo campo, separados por ; ou ,
// (ex.: fixo e celular juntos). Antes, os dígitos eram juntados e o número
// era descartado por "não bater" — agora cada parte é testada separada.
function telefonesDasEtiquetas(tags) {
  var candidatos = [tags["contact:mobile"], tags["phone:mobile"], tags["contact:whatsapp"], tags["contact:phone"], tags.phone, tags.mobile];
  var celular = null, fixo = null;
  for (var i = 0; i < candidatos.length; i++) {
    if (!candidatos[i]) continue;
    var partes = String(candidatos[i]).split(/[;,]/);
    for (var j = 0; j < partes.length; j++) {
      if (!celular) celular = normalizarCelular(partes[j]);
      if (!fixo) fixo = normalizarFixo(partes[j]);
    }
    if (celular && fixo) break;
  }
  return { celular: celular, fixo: fixo };
}
function celularDasEtiquetas(tags) {
  return telefonesDasEtiquetas(tags).celular;
}
function siteDasEtiquetas(tags) {
  // Site, link de cardápio (website:menu — página de pedidos conta
  // como site) e url genérica do mapa.
  return tags.website || tags["contact:website"] || tags["website:menu"] || tags["contact:website:menu"] || tags.url || "";
}
function redesDasEtiquetas(tags) {
  var redes = [];
  var insta = tags["contact:instagram"] || tags.instagram || "";
  var face = tags["contact:facebook"] || tags.facebook || "";
  var tt = tags["contact:twitter"] || tags.twitter || "";
  if (insta) redes.push({ tipo: "Instagram", valor: String(insta) });
  if (face) redes.push({ tipo: "Facebook", valor: String(face) });
  if (tt) redes.push({ tipo: "Twitter/X", valor: String(tt) });
  // Alguns cadastros colocam o Instagram dentro do campo de site/contato.
  var site = siteDasEtiquetas(tags).toLowerCase();
  if (site.indexOf("instagram.com") !== -1 && !redes.some(function (r) { return r.tipo === "Instagram"; })) redes.push({ tipo: "Instagram", valor: siteDasEtiquetas(tags) });
  if (site.indexOf("facebook.com") !== -1 && !redes.some(function (r) { return r.tipo === "Facebook"; })) redes.push({ tipo: "Facebook", valor: siteDasEtiquetas(tags) });
  return redes;
}
var DDDS_VALIDOS = [11,12,13,14,15,16,17,18,19,21,22,24,27,28,31,32,33,34,35,37,38,41,42,43,44,45,46,47,48,49,51,53,54,55,61,62,63,64,65,66,67,68,69,71,73,74,75,77,79,81,82,83,84,85,86,87,88,89,91,92,93,94,95,96,97,98,99];
function verificarContato(lead) {
  if (lead && lead.celular) {
    var ddd = parseInt(lead.celular.slice(0, 2), 10);
    if (DDDS_VALIDOS.indexOf(ddd) === -1) return { ok: false, texto: "DDD não reconhecido — confira o número" };
    if (lead.celular.length === 11 && lead.celular.charAt(2) === "9") return { ok: true, texto: "Contato verificado: celular válido (" + lead.telefone + ")" };
    return { ok: false, texto: "Número incompleto — confira antes de chamar" };
  }
  if (lead && lead.fixo) return { ok: false, texto: "Só fixo no mapa — confira se também é WhatsApp" };
  return { ok: false, texto: "Sem telefone no mapa — busque no Google" };
}
function calcularPotencial(lead) {
  var p = 20;
  var temSiteReal = lead.site && !lead.plataforma && (lead.site.toLowerCase().indexOf("instagram.com") === -1 && lead.site.toLowerCase().indexOf("facebook.com") === -1);
  if (!temSiteReal && !lead.plataforma) p += 30;
  if (lead.celular) p += 25;
  if (lead.redes && lead.redes.length && !temSiteReal) p += 20;
  if (lead.endereco && lead.endereco.indexOf("não informado") === -1) p += 5;
  if (p > 100) p = 100;
  var nivel = p >= 75 ? "Alto" : (p >= 50 ? "Médio" : "Baixo");
  return { pontos: p, nivel: nivel };
}
// ---------- Clivra: serviços, valor sugerido, créditos e filtros ----------
var SERVICOS = {
  sites: { rotulo: "Criação de sites", faixa: [300, 700] },
  design: { rotulo: "Design gráfico", faixa: [150, 400] },
  trafego: { rotulo: "Tráfego pago", faixa: [300, 800] },
  social: { rotulo: "Social media", faixa: [250, 600] },
  gestao: { rotulo: "Gestão de redes sociais", faixa: [300, 700] },
  video: { rotulo: "Edição de vídeo", faixa: [150, 450] },
  chatbots: { rotulo: "Chatbots / IA", faixa: [400, 900] }
};
function servicoAtual() {
  var s = el("servico");
  return (s && SERVICOS[s.value]) ? SERVICOS[s.value] : SERVICOS.sites;
}
// Valor sugerido: interpolação da faixa do serviço pelo potencial (0-100).
// É uma sugestão da ferramenta, não um preço de mercado confirmado.
function valorSugerido(lead) {
  var f = servicoAtual().faixa;
  var p = calcularPotencial(lead).pontos / 100;
  var min = Math.round((f[0] + (f[1] - f[0]) * p * 0.5) / 10) * 10;
  var max = Math.round((f[0] + (f[1] - f[0]) * (0.5 + p * 0.5)) / 10) * 10;
  if (max <= min) max = min + 100;
  return { min: min, max: max, texto: "R$" + min + " - R$" + max };
}
function dataAdicao(lead) {
  var iso = vistosAntes[lead.id];
  if (!iso) return new Date().toLocaleDateString("pt-BR");
  var partes = iso.split("-");
  return partes.length === 3 ? partes[2] + "/" + partes[1] + "/" + partes[0] : iso;
}
function cidadeDoLead(lead) {
  var reg = (el("cidade") && el("cidade").value.trim()) || (regiaoAtual || "").split(",")[0] || "";
  var end = lead.endereco || "";
  return reg || end.split("—").pop().trim() || "—";
}
// Créditos por busca (controle local, neste aparelho): 8 por busca.
// Admin não gasta. Saldo inicial: 100 por chave (controle local).
var CREDITOS_STORAGE = "kid_leads_credits_v1";
var CUSTO_BUSCA = 8;
function saldoCreditos() {
  if (chaveSessaoAtual && chaveSessaoAtual.type === "admin") return Infinity;
  var todos = _carregarJSON(CREDITOS_STORAGE, {});
  var cod = chaveSessaoAtual ? chaveSessaoAtual.code : "";
  if (typeof todos[cod] !== "number") { todos[cod] = 100; _salvarJSON(CREDITOS_STORAGE, todos); }
  return todos[cod];
}
function atualizarSaldoCreditos() {
  var v = saldoCreditos();
  var txt = v === Infinity ? "Ilimitado (admin)" : String(v);
  var s = el("creditos-saldo");
  if (s) s.textContent = txt;
  var t = el("topbar-creditos-valor");
  if (t) t.textContent = txt;
}
function cobrarBusca() {
  if (chaveSessaoAtual && chaveSessaoAtual.type === "admin") return true;
  var todos = _carregarJSON(CREDITOS_STORAGE, {});
  var cod = chaveSessaoAtual ? chaveSessaoAtual.code : "";
  var atual = typeof todos[cod] === "number" ? todos[cod] : 100;
  if (atual < CUSTO_BUSCA) return false;
  todos[cod] = atual - CUSTO_BUSCA;
  _salvarJSON(CREDITOS_STORAGE, todos);
  registrarFinanceiro("Busca de leads", CUSTO_BUSCA);
  atualizarSaldoCreditos();
  return true;
}
// Filtros avançados (botões liga/desliga, sem checkbox).
var filtrosAv = { whats: false, semsite: false, desatualizado: false, avaliacoes: false, seguidores: false };
function ehPlataformaOuSite(site) {
  var s = (site || "").toLowerCase();
  if (!s) return { temSite: false, plataforma: "" };
  for (var i = 0; i < PLATAFORMAS.length; i++) {
    if (s.indexOf(PLATAFORMAS[i]) !== -1) return { temSite: true, plataforma: PLATAFORMAS[i] };
  }
  // Link que é só rede social (Instagram, Facebook etc.) NÃO é site
  // próprio — rede social sem site continua sendo lead.
  var partes = s.split(/[;,]/).map(function (p) { return p.trim(); }).filter(Boolean);
  var soRedeSocial = partes.length > 0 && partes.every(function (p) {
    return p.indexOf("instagram.com") !== -1 || p.indexOf("facebook.com") !== -1 || p.indexOf("fb.com") !== -1
      || p.indexOf("twitter.com") !== -1 || p.indexOf("tiktok.com") !== -1 || p.indexOf("wa.me") !== -1 || p.indexOf("linktr.ee") !== -1;
  });
  if (soRedeSocial) return { temSite: false, plataforma: "" };
  return { temSite: true, plataforma: "" };
}
// Leads reprovados à mão (telefone do mapa não confere / sem
// verificação): nunca aparecem como lead, nem na conferência por
// nome. Mesmo motivo do servidor (api/lib.js) — manter sincronizado.
var NOMES_BLOQUEADOS = ["x do gaucho", "assado s tres rios"];
function nomeBloqueado(nome) {
  var n = String(nome || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase().replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
  if (!n) return false;
  return NOMES_BLOQUEADOS.some(function (b) { return n === b || n.indexOf(b) !== -1 || b.indexOf(n) !== -1; });
}
function enderecoDoLocal(tags) {
  var partes = [];
  if (tags["addr:street"]) partes.push(tags["addr:street"] + (tags["addr:housenumber"] ? ", " + tags["addr:housenumber"] : ""));
  if (tags["addr:suburb"]) partes.push(tags["addr:suburb"]);
  if (tags["addr:district"]) partes.push(tags["addr:district"]);
  if (tags["addr:city"]) partes.push(tags["addr:city"]);
  return partes.join(" — ") || "Endereço não informado no OpenStreetMap";
}
function escapar(texto) {
  return String(texto == null ? "" : texto).replace(/[&<>"']/g, function (c) {
    return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
  });
}

// ---------- Rede: tempo limite e erros sempre em português ----------
// O navegador devolve erros de rede em inglês ("Failed to fetch") — aqui eles
// são traduzidos e nunca chegam à tela do usuário.
var ERRO_CONEXAO = "Não consegui conectar no serviço de busca agora. Confira a internet e toque em Buscar de novo.";
var ERRO_LENTO = "A busca demorou demais e foi cancelada. Confira a internet e toque em Buscar de novo.";

function erroEmPortugues(err) {
  if (!err) return ERRO_CONEXAO;
  if (err.name === "AbortError") return ERRO_LENTO;
  if (err.name === "TypeError" || err.name === "NetworkError") return ERRO_CONEXAO;
  if (err.message && /timed out|timeout/i.test(err.message)) return ERRO_LENTO;
  if (err.message && !/failed to fetch|load failed|networkerror/i.test(err.message)) return err.message;
  return ERRO_CONEXAO;
}

// fetch com tempo limite (45 s por tentativa — o servidor gratuito pode demorar).
function fetchComTempo(url, opcoes, tempoMs) {
  var limite = tempoMs || 45000;
  var controle = new AbortController();
  var timer = setTimeout(function () { controle.abort(); }, limite);
  var opts = opcoes || {};
  opts.signal = controle.signal;
  return fetch(url, opts).then(function (resp) {
    clearTimeout(timer);
    return resp;
  }).catch(function (err) {
    clearTimeout(timer);
    if (err && err.name === "AbortError") throw err;
    var e = new Error(ERRO_CONEXAO);
    e.name = "TypeError";
    throw e;
  });
}


// Rótulos do nicho em português, usados na busca por nome (fallback).

// ---------- Busca no servidor: POST /api/search (OpenStreetMap grátis) ----------
var leadsSemSite = [];        // sem site + com WhatsApp (os leads de verdade)
var leadsSemSiteSemWhats = []; // sem site, mas só com fixo ou sem telefone no mapa
var leadsComSite = [];        // já têm site ou página de pedidos
var regiaoAtual = "";
var totalComWhats = 0;
var totalEncontrados = 0;
var totalSemSite = 0;
var totalComSite = 0;
var mostrarComSite = false; // REGRA DURA: com-site nunca entra na lista de leads; o botão fica desligado por padrão.
var mensagemBuscaVazia = "Nenhum lead sem site e com WhatsApp encontrado nesta busca – tente outro nicho, bairro ou raio maior";
// De onde veio a lista mostrada: "completa" (Overpass, cidade inteira) ou
// "emergencia" (busca por nome do Nominatim, parcial). A tela mostra isso
// num aviso — antes o fallback era silencioso e parecia busca normal.
var fonteResultados = "completa";

function porNome(a, b) { return a.nome.localeCompare(b.nome, "pt-BR"); }








// NENHUM comércio com nome é descartado: cada um entra num grupo e o card
// mostra se tem site ou não, e o telefone que existe (celular, fixo ou
// nenhum). Antes, quem não tinha celular válido sumia da lista — era por
// isso que comércio conhecido não aparecia.

// Converte um lead do servidor (/api/search) para o formato que os cards
// já usam: nome, endereço, celular (11 dígitos), telefone formatado,
// site, redes, plataforma. Leads sem telefone viram cards "sem telefone".
function leadDoServidor(s, prefixo) {
  var fone = String((s && (s.phone || s.displayPhone)) || "").replace(/\D/g, "");
  var celular = null;
  if (fone.indexOf("55") === 0 && fone.length === 13) celular = fone.slice(2);
  else if (fone.length === 11) celular = fone;
  if (!celular) celular = normalizarCelular((s && s.displayPhone) || "");
  var site = (s && s.website) || "";
  var redes = [];
  if (site.toLowerCase().indexOf("instagram.com") !== -1) redes.push({ tipo: "Instagram", valor: site });
  if (site.toLowerCase().indexOf("facebook.com") !== -1) redes.push({ tipo: "Facebook", valor: site });
  return {
    id: prefixo + "|" + String((s && s.name) || "").toLowerCase() + "|" + (celular || fone || ""),
    nome: (s && s.name) || "",
    endereco: (s && s.address) || regiaoAtual || "",
    celular: celular,
    telefone: (s && s.displayPhone) || (celular ? formatarTelefone(celular) : ""),
    fixo: "",
    site: site,
    redes: redes,
    horario: "",
    imagem: "",
    plataforma: (s && s.orderingPlatform) || ""
  };
}
function leadSemTelefoneDoServidor(s) {
  return {
    id: "srv-semfone|" + String(s.name || "").toLowerCase(),
    nome: s.name || "",
    endereco: s.address || regiaoAtual || "",
    celular: null,
    telefone: "",
    fixo: "",
    site: "",
    redes: [],
    horario: "",
    imagem: "",
    plataforma: ""
  };
}

el("form-busca").addEventListener("submit", async function (e) {
  e.preventDefault();
  var erroBox = el("erro-busca");
  var statusBox = el("status-busca");
  var botao = el("botao-buscar");
  erroBox.hidden = true;
  sincronizarRegiao();
  var regiao = el("regiao").value.trim();
  var bairro = el("bairro").value.trim();
  var nicho = el("nicho").value;
  var quantidade = parseInt(el("quantidade").value, 10);
  var raio = parseInt(el("raio").value, 10);
  if (!regiao) { erroBox.textContent = "Digite a região/cidade para buscar."; erroBox.hidden = false; return; }
  if (saldoCreditos() < CUSTO_BUSCA) { erroBox.textContent = "Seus créditos acabaram (" + saldoCreditos() + " restantes, a busca custa " + CUSTO_BUSCA + "). Fale com quem te vendeu o acesso para recarregar."; erroBox.hidden = false; return; }

  botao.disabled = true;
  botao.textContent = "Buscando…";
  regiaoAtual = regiao;
  statusBox.textContent = "Buscando comércios em " + (bairro ? bairro + ", " : "") + regiao + "…";
  try {
    // A busca roda no servidor (POST /api/search): ele valida a chave,
    // consulta o OpenStreetMap grátis e devolve leads, excluídos (com site)
    // e sem-telefone já separados. Nada é buscado direto daqui.
    var resp = await fetchComTempo("/api/search", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ key: chaveSessaoAtual ? chaveSessaoAtual.code : "", region: regiao, neighborhood: bairro, niche: nicho, quantity: quantidade, radiusKm: raio })
    }, 90000);
    var dados = null;
    try { dados = await resp.json(); } catch (errJson) { dados = null; }
    if (resp.status === 401) {
      erroBox.textContent = (dados && dados.error) || "Sua chave expirou ou foi desativada. Entre de novo com uma chave válida.";
      erroBox.hidden = false;
      statusBox.textContent = "";
      return;
    }
    if (!resp.ok) {
      erroBox.textContent = (dados && dados.error) || "A busca falhou no servidor. Tente de novo em alguns minutos.";
      erroBox.hidden = false;
      statusBox.textContent = "";
      return;
    }
    fonteResultados = dados.fallback ? "emergencia" : "completa";
    mensagemBuscaVazia = dados.message || "Nenhum lead sem site e com WhatsApp encontrado nesta busca – tente outro nicho, bairro ou raio maior";
    // REGRA DURA: a tela só mostra leads SEM site E COM WhatsApp.
    // O servidor já corta sem-telefone e com-site, mas aqui também
    // ignoramos qualquer excluded/noPhone que chegasse na resposta —
    // eles nunca viram card, lista, estatística ou exportação.
    var semSite = (dados.leads || []).map(function (s) { return leadDoServidor(s, "srv"); })
      .filter(function (l) { return l.celular && !l.site && !l.plataforma; });
    semSite.sort(porNome);
    leadsSemSite = semSite.slice(0, quantidade);
    leadsSemSiteSemWhats = [];
    leadsComSite = [];
    totalComWhats = leadsSemSite.length;
    totalEncontrados = typeof dados.totalFound === "number" ? dados.totalFound : leadsSemSite.length;
    totalSemSite = leadsSemSite.length;
    totalComSite = 0;
    cobrarBusca();
    statusBox.textContent = "";
    renderizarResultados();
  } catch (err) {
    erroBox.textContent = erroEmPortugues(err);
    erroBox.hidden = false;
    statusBox.textContent = "";
  } finally {
    botao.disabled = false;
    botao.textContent = "Buscar leads";
  }
});

// ---------- Resultados ----------
function mensagemPara(lead) {
  var nichoSel = el("nicho");
  var nichoTxt = nichoSel && nichoSel.selectedIndex >= 0 ? nichoSel.options[nichoSel.selectedIndex].text : "comércio";
  var cidadeTxt = (el("regiao").value || regiaoAtual || "").split(",")[0] || "sua cidade";
  return el("pitch").value.split("[nome]").join(lead.nome).split("[nicho]").join(nichoTxt).split("[cidade]").join(cidadeTxt);
}
function preencherModelo(modeloTexto, lead) {
  var nichoSel = el("nicho");
  var nichoTxt = nichoSel && nichoSel.selectedIndex >= 0 ? nichoSel.options[nichoSel.selectedIndex].text : "comércio";
  var cidadeTxt = (el("regiao").value || regiaoAtual || "").split(",")[0] || "sua cidade";
  return String(modeloTexto || "").split("[nome]").join(lead.nome).split("[nicho]").join(nichoTxt).split("[cidade]").join(cidadeTxt);
}
function gerarAbordagemAuto(lead) {
  var servSel = el("servico");
  var servChave = servSel ? servSel.value : "sites";
  if (servChave !== "sites") {
    var servRot = servicoAtual().rotulo;
    var cidadeS = (el("cidade") && el("cidade").value.trim()) || "sua cidade";
    return "Olá! Tudo bem? Aqui é o Pedro, de " + cidadeS + ". Vi a " + lead.nome + " e percebi uma oportunidade: trabalho com " + servRot.toLowerCase() + " para negócios locais e consigo ajudar vocês a atrair mais clientes. Quer que eu monte uma amostra grátis do meu trabalho para você ver como ficaria, sem compromisso?";
  }
  var cidadeTxt = (el("regiao").value || regiaoAtual || "Joinville").split(",")[0].trim() || "Joinville";
  var nichoSel = el("nicho");
  var nichoTxt = nichoSel && nichoSel.selectedIndex >= 0 ? nichoSel.options[nichoSel.selectedIndex].text : "comércio";
  var temSocial = lead.redes && lead.redes.length > 0;
  if (temSocial) {
    var rede = lead.redes[0].tipo;
    return "Olá! Tudo bem? Aqui é o Pedro, de " + cidadeTxt + ". Vi a " + lead.nome + " no " + rede + " e percebi que vocês ainda não têm um site próprio — quem procura no Google acaba não chegando direto em vocês. Eu crio sites simples para " + nichoTxt.toLowerCase() + ", com cardápio, endereço e botão direto para este WhatsApp. Quer que eu monte uma prévia grátis para você ver como ficaria, sem compromisso?";
  }
  if (lead.site) {
    return preencherModelo(MODELOS_MSG.padrao, lead);
  }
  return "Olá! Tudo bem? Aqui é o Pedro, de " + cidadeTxt + ". Vi a " + lead.nome + " e percebi que vocês ainda não têm um site próprio — hoje quem procura " + nichoTxt.toLowerCase() + " em " + cidadeTxt + " no Google acaba pedindo em quem aparece primeiro. Eu crio um site simples para o seu negócio, com cardápio, endereço e botão direto para este WhatsApp, para o cliente pedir sem sair da página. Quer que eu monte uma prévia grátis para você ver como ficaria, sem compromisso?";
}
function gerarAbordagemPorEstilo(lead, estilo) {
  if (!lead) return "";
  if (estilo === "automatica" || !estilo) return gerarAbordagemAuto(lead);
  if (MODELOS_MSG[estilo]) return preencherModelo(MODELOS_MSG[estilo], lead);
  return mensagemPara(lead);
}
function atualizarLinkWhatsAbordagem() {
  var link = el("abordagem-whats");
  var txt = el("abordagem-texto");
  if (!link || !txt || !leadAbordagemAtual) return;
  if (leadAbordagemAtual.celular) {
    link.href = "https://wa.me/55" + leadAbordagemAtual.celular + "?text=" + encodeURIComponent(txt.value || "");
    link.style.display = "";
    var sem = el("abordagem-sem-fone"); if (sem) sem.hidden = true;
  } else {
    link.href = "#";
    link.style.display = "none";
    var sem2 = el("abordagem-sem-fone"); if (sem2) sem2.hidden = false;
  }
}
function abrirAbordagem(lead) {
  if (!lead) return;
  leadAbordagemAtual = lead;
  leadsPorId[lead.id] = lead;
  el("abordagem-titulo").textContent = lead.nome;
  var pot = calcularPotencial(lead);
  var verif = verificarContato(lead);
  el("abordagem-subtitulo").textContent = (lead.site ? "Este comércio já tem site — confira antes de abordar." : "Sem site próprio • Potencial " + pot.nivel + " (" + pot.pontos + "/100)") + " • " + verif.texto;
  var selos = el("abordagem-selos");
  var htmlSelos = "";
  htmlSelos += lead.site ? '<span class="selinho selo-com-site">Tem site</span>' : '<span class="selinho selo-sem-site">Sem site</span>';
  if (lead.celular) htmlSelos += '<span class="selinho selo-whats">WhatsApp</span>';
  else if (lead.fixo) htmlSelos += '<span class="selinho selo-fixo">Só fixo</span>';
  else htmlSelos += '<span class="selinho selo-sem-fone">Sem telefone no mapa</span>';
  if (lead.redes && lead.redes.length) lead.redes.forEach(function(r){ htmlSelos += '<span class="selinho selo-social">' + escapar(r.tipo) + '</span>'; });
  htmlSelos += verif.ok ? '<span class="selinho selo-verificado">✓ Contato verificado</span>' : '';
  selos.innerHTML = htmlSelos;
  el("abordagem-telefone").textContent = lead.telefone || lead.fixo || "Telefone não informado no mapa";
  el("abordagem-endereco").textContent = lead.endereco || "";
  var horEl = el("abordagem-horario");
  if (horEl) horEl.textContent = "Horário de funcionamento: " + (lead.horario ? lead.horario : "não informado no mapa — confira no Google/Maps deste lead.");
  var palLead = paletaPorNicho(el("nicho") ? el("nicho").value : "outro");
  var coresEl = el("como-cores");
  if (coresEl) coresEl.innerHTML = "<span class='cor-amostra' style='background:" + palLead.c1 + "'></span><span class='cor-amostra' style='background:" + palLead.c2 + "'></span><span class='pequeno' style='font-weight:700'>" + escapar(palLead.nome) + "</span>";
  var opusBtn = el("opus-toggle"); if (opusBtn) opusBtn.setAttribute("aria-pressed", "false");
  var spBox = el("site-pronto"); if (spBox) spBox.hidden = true;
  var sprBox = el("site-progresso"); if (sprBox) sprBox.hidden = true;
  var serrBox = el("site-erro"); if (serrBox) serrBox.hidden = true;
  // Detalhe estilo Clivra: valor, data, canais, Instagram.
  var vsugD = valorSugerido(lead);
  el("detalhe-valor").textContent = vsugD.texto;
  el("detalhe-data").textContent = dataAdicao(lead);
  var temInsta = false, temFace = false;
  (lead.redes || []).forEach(function (r) { if (r.tipo === "Instagram") temInsta = true; if (r.tipo === "Facebook") temFace = true; });
  var canais = [
    { nome: "Instagram", ok: temInsta },
    { nome: "Facebook", ok: temFace },
    { nome: "Site", ok: !!lead.site },
    { nome: "Maps", ok: true },
    { nome: "WhatsApp", ok: !!lead.celular }
  ];
  el("detalhe-canais").innerHTML = canais.map(function (c) { return '<span class="canal-chip' + (c.ok ? " ok" : "") + '">' + (c.ok ? "✓ " : "— ") + c.nome + "</span>"; }).join("");
  var qMaps = encodeURIComponent(lead.nome + " " + (lead.endereco || regiaoAtual));
  el("detalhe-maps").href = "https://www.google.com/maps/search/?api=1&query=" + qMaps;
  el("detalhe-google").href = "https://www.google.com/search?q=" + qMaps;
  var copiarFone = el("detalhe-copiar-fone");
  copiarFone.onclick = function () { copiarTexto(lead.telefone || lead.fixo || "", copiarFone); };
  // Perfil do Instagram: o mapa só traz o @/link quando o comércio cadastrou.
  // Posts, seguidores, seguindo e bio não existem no OpenStreetMap — nada é
  // inventado; o botão abre a busca real do negócio para conferir.
  var instaBox = el("detalhe-insta");
  var instaRedeD = null;
  (lead.redes || []).forEach(function (r) { if (r.tipo === "Instagram") instaRedeD = r; });
  var cardapioHtml = lead.plataforma ? "<p><strong>Link do cardápio/pedidos:</strong> " + escapar(lead.site || "") + " (" + escapar(lead.plataforma) + ")</p>" : (lead.site ? "<p><strong>Site:</strong> " + escapar(lead.site) + "</p>" : "<p><strong>Link do cardápio:</strong> não informado no mapa</p>");
  if (instaRedeD) {
    var instaUrl = instaRedeD.valor.indexOf("http") === 0 ? instaRedeD.valor : "https://www.instagram.com/" + instaRedeD.valor.replace(/^@/, "");
    instaBox.innerHTML =
      "<p><strong>" + escapar(instaRedeD.valor) + "</strong></p>" +
      "<div class='insta-nums'><span><strong>—</strong>posts</span><span><strong>—</strong>seguidores</span><span><strong>—</strong>seguindo</span></div>" +
      "<p>Posts, seguidores, seguindo e bio não vêm no mapa gratuito — toque abaixo para ver o perfil real e conferir.</p>" +
      "<p><strong>Telefone de delivery:</strong> " + escapar(lead.telefone || lead.fixo || "não informado no mapa") + "</p>" +
      cardapioHtml +
      "<p style='margin-top:8px'><a class='botao mini' href='" + escapar(instaUrl) + "' target='_blank' rel='noopener'>Abrir Instagram</a></p>";
  } else {
    instaBox.innerHTML =
      "<p>Este comércio não cadastrou Instagram no mapa.</p>" +
      "<p><strong>Telefone de delivery:</strong> " + escapar(lead.telefone || lead.fixo || "não informado no mapa") + "</p>" +
      cardapioHtml +
      "<p style='margin-top:8px'><a class='botao mini' href='https://www.google.com/search?q=" + encodeURIComponent(lead.nome + " instagram") + "' target='_blank' rel='noopener'>Procurar o Instagram no Google</a></p>";
  }
  var estBox = el("estrategia-box"); if (estBox) estBox.hidden = true;
  var selModelo = el("abordagem-modelo"); if (selModelo) selModelo.value = "automatica";
  el("abordagem-texto").value = gerarAbordagemPorEstilo(lead, "automatica");
  atualizarLinkWhatsAbordagem();
  el("modal-abordagem").hidden = false;
  document.body.style.overflow = "hidden";
}
function fecharAbordagem() {
  var m = el("modal-abordagem"); if (m) m.hidden = true;
  document.body.style.overflow = "";
}

var MODELOS_MSG = {
  padrao: "Olá! Aqui é o Pedro, de Joinville. Vi que a [nome] ainda não tem site próprio — e hoje quem procura lanche no Google acaba pedindo no concorrente que aparece primeiro. Eu crio um site simples pra lanchonete, com cardápio, botão de WhatsApp e pedido direto. Quer que eu monte uma prévia grátis pra você ver como ficaria, sem compromisso?",
  direta: "Olá! Vi que a [nome] ([nicho] em [cidade]) ainda não tem site próprio. Eu monto sites simples com cardápio e botão de WhatsApp. Quer uma prévia grátis, sem compromisso?",
  social: "Olá! Vi a [nome] nas redes sociais, mas percebi que vocês ainda não têm um site próprio — quem busca no Google não acha vocês. Eu crio o site com botão direto pro WhatsApp de vocês. Quer que eu monte uma prévia grátis pra você ver?",
  previa: "Olá! Montei uma prévia de como ficaria o site da [nome], com telefone, endereço e botão de WhatsApp. Posso te mandar pra você ver? É grátis e sem compromisso."
};
function copiarTexto(texto, botao) {
  function pronto() {
    if (botao) {
      var original = botao.textContent;
      botao.textContent = "Copiado!";
      setTimeout(function () { botao.textContent = original; }, 1500);
    }
  }
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(texto).then(pronto).catch(function () { pronto(); });
  } else {
    var area = document.createElement("textarea");
    area.value = texto; document.body.appendChild(area); area.select();
    try { document.execCommand("copy"); } catch (e) {}
    document.body.removeChild(area); pronto();
  }
}
function seletorStatus(lead) {
  var frag = document.createDocumentFragment();
  var rotulo = document.createElement("label");
  rotulo.textContent = "Status no funil";
  rotulo.style.marginTop = "10px";
  var select = document.createElement("select");
  var salvo = statusLeads[lead.id] || "Novo";
  // Compatibilidade: status antigos viram etapa do funil novo.
  if (salvo === "Mensagem enviada") salvo = "Contatado";
  if (salvo === "Respondeu") salvo = "Interessado";
  FUNIL_ETAPAS.concat(["Descartado"]).forEach(function (opcao) {
    var opt = document.createElement("option");
    opt.value = opcao; opt.textContent = opcao;
    if (opcao === salvo) opt.selected = true;
    select.appendChild(opt);
  });
  select.addEventListener("change", function () {
    statusLeads[lead.id] = select.value; salvarStatus(); sincronizarStatusLead(lead, select.value);
    if (select.value === "Contatado" || select.value === "Interessado" || select.value === "Negociação" || select.value === "Cliente") registrarContato(lead, select.value);
    if (select.value === "Descartado") renderizarResultados();
  });
  frag.appendChild(rotulo); frag.appendChild(select);
  return frag;
}
// Card único para todo comércio encontrado. Sempre mostra:
//  - selo SEM SITE ou TEM SITE (com o endereço do site, quando tem);
//  - o telefone: celular grande com botão de WhatsApp; se só tiver fixo,
//    o fixo aparece com aviso; se não tiver nenhum, isso fica escrito e
//    entra um botão pra buscar o número no Google. Nada é inventado.
function cartaoLead(lead, grupo) {
  leadsPorId[lead.id] = lead;
  var div = document.createElement("article");
  div.className = "lead";
  div.setAttribute("data-nome", (lead.nome || "").toLowerCase());
  div.setAttribute("data-id", lead.id);
  var pot = calcularPotencial(lead);
  var verif = verificarContato(lead);
  div.setAttribute("data-potencial", pot.pontos);
  div.setAttribute("data-verificado", verif.ok ? "1" : "0");
  div.setAttribute("data-social-sem-site", (lead.redes && lead.redes.length && grupo !== "comsite") ? "1" : "0");
  div.setAttribute("data-favorito", favoritos[lead.id] ? "1" : "0");
  div.setAttribute("data-status", statusLeads[lead.id] || "Novo");

  var foto = document.createElement("div");
  foto.className = "lead-foto";
  var palCard = paletaPorNicho(el("nicho") ? el("nicho").value : "outro");
  foto.style.setProperty("--c1", palCard.c1);
  foto.style.setProperty("--c2", palCard.c2);
  function fotoSemFoto() {
    var ini = document.createElement("span");
    ini.textContent = (lead.nome || "K").charAt(0).toUpperCase();
    var tag = document.createElement("small");
    tag.className = "sem-foto-tag";
    tag.textContent = "Sem foto no mapa";
    foto.appendChild(ini);
    foto.appendChild(tag);
  }
  if (lead.imagem) {
    var imgFoto = document.createElement("img");
    imgFoto.src = lead.imagem;
    imgFoto.alt = "Foto de " + lead.nome;
    imgFoto.loading = "lazy";
    imgFoto.addEventListener("error", function () { imgFoto.remove(); fotoSemFoto(); });
    foto.appendChild(imgFoto);
  } else {
    fotoSemFoto();
  }
  div.appendChild(foto);

  var titulo = document.createElement("h3");
  titulo.textContent = lead.nome;
  div.appendChild(titulo);

  var selos = document.createElement("div");
  var selosHtml = "";
  if (grupo === "comsite") {
    selosHtml += '<span class="selinho selo-com-site">Tem site</span>';
  } else {
    selosHtml += '<span class="selinho selo-sem-site">Sem site</span>';
  }
  if (lead.celular) selosHtml += '<span class="selinho selo-whats">WhatsApp</span>';
  else if (lead.fixo) selosHtml += '<span class="selinho selo-fixo">Só telefone fixo</span>';
  else selosHtml += '<span class="selinho selo-sem-fone">Sem telefone no mapa</span>';
  if (lead.redes && lead.redes.length) lead.redes.forEach(function (r) { selosHtml += '<span class="selinho selo-social">' + escapar(r.tipo) + '</span>'; });
  if (lead.redes && lead.redes.length && grupo !== "comsite") selosHtml += '<span class="selinho selo-oportunidade">★ Rede social, sem site</span>';
  selosHtml += verif.ok ? '<span class="selinho selo-verificado">✓ Contato verificado</span>' : '<span class="selinho selo-conferir">⚠ ' + escapar(verif.texto.split(" — ")[0].split(" - ")[0]) + '</span>';
  if (vistosAntes[lead.id] && vistosAntes[lead.id] !== new Date().toISOString().slice(0, 10)) selosHtml += '<span class="selinho selo-duplicado">Já visto antes — duplicado</span>';
  if (historicoContatos.some(function (h) { return h.id === lead.id; })) selosHtml += '<span class="selinho selo-duplicado">Já contatado</span>';
  if (favoritos[lead.id]) selosHtml += '<span class="selinho selo-favorito">★ Favorito</span>';
  selos.innerHTML = selosHtml;
  div.appendChild(selos);
  var potBox = document.createElement("div");
  potBox.innerHTML = '<div class="potencial-txt">Potencial de compra: ' + pot.nivel + ' — ' + pot.pontos + '/100</div><div class="potencial-bar"><div class="potencial-fill" style="width:' + pot.pontos + '%"></div></div><p class="texto-mudo pequeno" style="margin:2px 0">' + escapar(verif.texto) + '</p>';
  div.appendChild(potBox);
  // Bloco Clivra: nicho, cidade, Instagram, avaliações, valor e data.
  // Seguidores e avaliações NÃO vêm no mapa gratuito: sem inventar número,
  // o card diz "não informado" e o detalhe do lead tem os atalhos reais.
  var vsug = valorSugerido(lead);
  var instaRede = null;
  (lead.redes || []).forEach(function (r) { if (r.tipo === "Instagram") instaRede = r; });
  var nichoSelCard = el("nicho");
  var nichoCardTxt = nichoSelCard && nichoSelCard.selectedIndex >= 0 ? nichoSelCard.options[nichoSelCard.selectedIndex].text : "Comércio";
  var meta = document.createElement("div");
  meta.className = "lead-meta";
  meta.innerHTML =
    "<p><strong>" + escapar(nichoCardTxt) + "</strong> • " + escapar(cidadeDoLead(lead)) + "</p>" +
    "<p>Instagram: " + (instaRede ? "<strong>" + escapar(instaRede.valor) + "</strong> • Seguidores: não informados no mapa" : "não informado no mapa") + "</p>" +
    "<p>Avaliações: conferir no Google — o mapa gratuito não traz notas</p>" +
    "<p>Valor sugerido: <span class='valor-sugerido'>" + vsug.texto + "</span></p>" +
    "<p>Adicionado em: " + dataAdicao(lead) + "</p>";
  div.appendChild(meta);

  var endereco = document.createElement("p");
  endereco.textContent = lead.endereco;
  div.appendChild(endereco);

  var fone = document.createElement("p");
  if (lead.celular) {
    var strong = document.createElement("strong");
    strong.textContent = lead.telefone;
    fone.appendChild(strong);
  } else if (lead.fixo) {
    var strongFixo = document.createElement("strong");
    strongFixo.textContent = lead.fixo;
    fone.appendChild(strongFixo);
    var notaFixo = document.createElement("span");
    notaFixo.className = "texto-mudo pequeno";
    notaFixo.textContent = " (fixo — confira se esse número também é WhatsApp)";
    fone.appendChild(notaFixo);
  } else {
    fone.className = "texto-mudo";
    fone.textContent = "Telefone não cadastrado no OpenStreetMap.";
  }
  div.appendChild(fone);

  if (lead.site) {
    var site = document.createElement("p");
    site.className = "site-info";
    site.textContent = "Site: " + lead.site + (lead.plataforma ? " (" + lead.plataforma + ")" : "");
    div.appendChild(site);
  }

  var botoes = document.createElement("div");
  botoes.className = "botoes";
  if (lead.celular) {
    var whats = document.createElement("a");
    whats.className = "botao botao-whatsapp botao-whatsapp-grande";
    whats.target = "_blank"; whats.rel = "noopener";
    whats.href = "https://wa.me/55" + lead.celular + "?text=" + encodeURIComponent(mensagemPara(lead));
    whats.textContent = "Chamar no WhatsApp";
    whats.addEventListener("click", function () { if ((statusLeads[lead.id] || "Novo") === "Novo") { statusLeads[lead.id] = "Contatado"; salvarStatus(); } registrarContato(lead, "Contatado"); sincronizarStatusLead(lead, "Contatado"); });
    botoes.appendChild(whats);
    var copiar = document.createElement("button");
    copiar.type = "button"; copiar.className = "botao botao-copiar"; copiar.textContent = "Copiar mensagem";
    copiar.addEventListener("click", function () { copiarTexto(mensagemPara(lead), copiar); });
    botoes.appendChild(copiar);
  } else {
    var google = document.createElement("a");
    google.className = "botao";
    google.target = "_blank"; google.rel = "noopener";
    google.href = "https://www.google.com/search?q=" + encodeURIComponent(lead.nome + " " + regiaoAtual + " telefone WhatsApp");
    google.textContent = "Buscar telefone no Google";
    botoes.appendChild(google);
  }
  var abordBtn = document.createElement("button");
  abordBtn.type = "button"; abordBtn.className = "botao botao-abordagem"; abordBtn.textContent = "Ver lead";
  abordBtn.addEventListener("click", function (ev) { ev.stopPropagation(); abrirAbordagem(lead); });
  botoes.appendChild(abordBtn);
  var favBtn = document.createElement("button");
  favBtn.type = "button"; favBtn.className = "botao botao-fav" + (favoritos[lead.id] ? " ativo" : ""); favBtn.textContent = favoritos[lead.id] ? "★ Salvo" : "Salvar";
  favBtn.addEventListener("click", function () { if (favoritos[lead.id]) delete favoritos[lead.id]; else favoritos[lead.id] = lead; salvarFavoritos(); if (!el("painel-favoritos").hidden) renderizarFavoritos(); else if (todosLeadsAtuais().length) renderizarResultados(); else { favBtn.textContent = favoritos[lead.id] ? "★ Salvo" : "Salvar"; favBtn.classList.toggle("ativo", !!favoritos[lead.id]); } });
  botoes.appendChild(favBtn);
  var previaBtn = document.createElement("button");
  previaBtn.type = "button"; previaBtn.className = "botao botao-previa"; previaBtn.textContent = "Gerar prévia do site";
  previaBtn.addEventListener("click", function () { abrirPrevia(lead); });
  botoes.appendChild(previaBtn);
  var atualBtn = document.createElement("button");
  atualBtn.type = "button"; atualBtn.className = "botao"; atualBtn.textContent = "↻ Atualizar dados";
  atualBtn.addEventListener("click", function () { atualBtn.textContent = "Atualizando…"; atualBtn.disabled = true; el("nome-conferir").value = lead.nome; conferirPeloNome().finally(function () { atualBtn.textContent = "✓ Atualizado — veja a conferência acima"; }); window.scrollTo({ top: 0, behavior: "smooth" }); });
  botoes.appendChild(atualBtn);
  var descBtn = document.createElement("button");
  descBtn.type = "button"; descBtn.className = "botao botao-descartar";
  var ehDesc = (statusLeads[lead.id] === "Descartado");
  descBtn.textContent = ehDesc ? "Restaurar lead" : "Descartar";
  descBtn.addEventListener("click", function () { statusLeads[lead.id] = ehDesc ? "Novo" : "Descartado"; salvarStatus(); sincronizarStatusLead(lead, statusLeads[lead.id]); renderizarResultados(); });
  botoes.appendChild(descBtn);
  div.appendChild(botoes);

  div.appendChild(seletorStatus(lead));
  div.title = "Toque para ver a abordagem automática deste lead";
  div.addEventListener("click", function (ev) {
    var alvo = ev.target;
    while (alvo && alvo !== div) {
      var tag = (alvo.tagName || "").toLowerCase();
      if (tag === "button" || tag === "a" || tag === "select" || tag === "option" || tag === "input" || tag === "textarea" || tag === "label") return;
      alvo = alvo.parentNode;
    }
    abrirAbordagem(lead);
  });
  return div;
}
function todosLeadsAtuais() { return leadsSemSite.slice(); }
function renderizarFavoritos() {
  var box = el("lista-favoritos"); box.innerHTML = "";
  var lista = Object.keys(favoritos).map(function (k) { return favoritos[k]; });
  el("sem-favoritos").hidden = lista.length > 0;
  if (!lista.length) return;
  var grade = document.createElement("div"); grade.className = "resultados-grade";
  lista.forEach(function (l) { grade.appendChild(cartaoLead(l, l.site ? "comsite" : "lead")); });
  box.appendChild(grade);
}
function renderizarFunil() {
  var grade = el("funil-grade"); grade.innerHTML = "";
  var todos = {}; Object.keys(leadsPorId).forEach(function (k) { todos[k] = leadsPorId[k]; }); Object.keys(favoritos).forEach(function (k) { todos[k] = favoritos[k]; });
  var lista = Object.keys(todos).map(function (k) { return todos[k]; });
  el("funil-vazio").hidden = lista.length > 0;
  FUNIL_ETAPAS.forEach(function (etapa) {
    var col = document.createElement("div"); col.className = "funil-col";
    var itens = lista.filter(function (l) { var s = statusLeads[l.id] || "Novo"; if (s === "Mensagem enviada") s = "Contatado"; if (s === "Respondeu") s = "Interessado"; return s === etapa; });
    col.innerHTML = "<h3>" + etapa + "</h3><div class='funil-num'>" + itens.length + "</div>";
    itens.forEach(function (l) { var m = document.createElement("div"); m.className = "funil-mini"; m.innerHTML = "<strong>" + escapar(l.nome) + "</strong>" + escapar(l.telefone || l.fixo || "Sem telefone"); col.appendChild(m); });
    grade.appendChild(col);
  });
}
function renderizarHistorico() {
  var box = el("lista-historico"); box.innerHTML = "";
  el("sem-historico").hidden = historicoContatos.length > 0;
  historicoContatos.forEach(function (h) { var d = document.createElement("div"); d.className = "hist-item"; d.innerHTML = "<span><strong>" + escapar(h.nome) + "</strong><br><span class='texto-mudo pequeno'>" + escapar(h.telefone || "") + "</span></span><span class='texto-mudo pequeno'>" + escapar(h.status || "") + " • " + escapar(h.quando || "") + "</span>"; box.appendChild(d); });
}
function renderizarOportunidades() {
  var hoje = new Date().toISOString().slice(0, 10);
  var novos = todosLeadsAtuais().filter(function (l) { return vistosAntes[l.id] === hoje && !historicoContatos.some(function (h) { return h.id === l.id; }) && (statusLeads[l.id] || "Novo") === "Novo"; });
  novos.sort(function (a, b) { return calcularPotencial(b).pontos - calcularPotencial(a).pontos; });
  var boxSec = el("oportunidades-dia"); var box = el("lista-oportunidades");
  if (!novos.length) { boxSec.hidden = true; return; }
  boxSec.hidden = false; box.innerHTML = "";
  novos.slice(0, 6).forEach(function (l) { var p = document.createElement("p"); p.innerHTML = "<strong>" + escapar(l.nome) + "</strong> — " + escapar(l.telefone || l.fixo || "sem telefone no mapa") + " • Potencial " + calcularPotencial(l).pontos + "/100"; box.appendChild(p); });
}
function htmlPrevia(lead) {
  var cor = "#6d28d9";
  var whatsLink = lead.celular ? "https://wa.me/55" + lead.celular : "#";
  return "<!DOCTYPE html><html lang='pt-BR'><head><meta charset='utf-8'><meta name='viewport' content='width=device-width,initial-scale=1'><title>" + escapar(lead.nome) + "</title><style>body{font-family:system-ui;margin:0;color:#111}header{background:" + cor + ";color:#fff;padding:36px 20px;text-align:center}main{padding:20px;max-width:640px;margin:auto}.btn{display:block;background:#25d366;color:#fff;text-align:center;padding:14px;border-radius:12px;font-weight:800;text-decoration:none}footer{background:#f1f5f9;padding:16px;text-align:center;color:#64748b}</style></head><body><header><h1>" + escapar(lead.nome) + "</h1><p>Bem-vindo! Peça pelo WhatsApp, rápido e direto.</p></header><main><h2>Sobre nós</h2><p>" + escapar(lead.endereco || "") + "</p><h2>Atendimento</h2><p>Telefone: " + escapar(lead.telefone || lead.fixo || "Consulte pelo WhatsApp") + "</p><a class='btn' href='" + whatsLink + "'>Pedir pelo WhatsApp</a></main><footer>Prévia gerada pelo KID Leads</footer></body></html>";
}
function abrirPrevia(lead) {
  leadPreviaAtual = lead;
  var cor = "#6d28d9";
  var c = el("previa-conteudo");
  c.innerHTML = "<div class='celular-mock'><div class='celular-hero' style='background:" + cor + "'><h3>" + escapar(lead.nome) + "</h3><p>Bem-vindo! Peça pelo WhatsApp, rápido e direto.</p></div><div class='celular-corpo'><p><strong>Endereço:</strong> " + escapar(lead.endereco || "") + "</p><p><strong>Telefone:</strong> " + escapar(lead.telefone || lead.fixo || "—") + "</p><p>Cardápio, fotos e pedidos — tudo num site simples feito para o seu celular.</p><a class='btn-mock' href='" + (lead.celular ? "https://wa.me/55" + lead.celular : "#") + "' target='_blank' rel='noopener'>Pedir pelo WhatsApp</a></div></div>";
  el("modal-previa").hidden = false;
}
function secaoResultados(box, tituloTexto, notaTexto, leads, grupo) {
  var titulo = document.createElement("h2");
  titulo.textContent = tituloTexto;
  titulo.style.marginTop = "22px";
  box.appendChild(titulo);
  if (notaTexto) {
    var nota = document.createElement("p");
    nota.className = "texto-mudo";
    nota.textContent = notaTexto;
    box.appendChild(nota);
  }
  var grade = document.createElement("div");
  grade.className = "resultados-grade";
  leads.forEach(function (lead) { grade.appendChild(cartaoLead(lead, grupo)); });
  box.appendChild(grade);
}

function ordenarLeads(lista) {
  var modo = el("filtro-ordenar") ? el("filtro-ordenar").value : "potencial";
  var copia = lista.slice();
  if (modo === "nome") copia.sort(porNome);
  else if (modo === "verificado") copia.sort(function (a, b) { return (verificarContato(b).ok ? 1 : 0) - (verificarContato(a).ok ? 1 : 0) || calcularPotencial(b).pontos - calcularPotencial(a).pontos; });
  else copia.sort(function (a, b) { return calcularPotencial(b).pontos - calcularPotencial(a).pontos; });
  return copia;
}
function filtrarPorTipo(lista) {
  var tipo = el("filtro-tipo") ? el("filtro-tipo").value : "todos";
  var st = el("filtro-status") ? el("filtro-status").value : "";
  return lista.filter(function (l) {
    if (st && (statusLeads[l.id] || "Novo") !== st) return false;
    if (tipo === "social-sem-site" && !(l.redes && l.redes.length && !l.site)) return false;
    if (tipo === "favoritos" && !favoritos[l.id]) return false;
    if (tipo === "verificados" && !verificarContato(l).ok) return false;
    if (tipo === "sem-site" && l.site) return false;
    return true;
  });
}
function renderizarResultados() {
  registrarContagemLocal();
  // Detector de duplicados: conta quantos desta busca já tinham aparecido antes.
  var todosAntes = todosLeadsAtuais();
  var jaVistos = todosAntes.filter(function (l) { return !!vistosAntes[l.id]; }).length;
  marcarVistos(todosAntes);
  el("estatisticas").hidden = false;
  el("stat-sem-site").textContent = totalSemSite;
  el("stat-com-site").textContent = totalComSite;
  el("stat-total").textContent = totalComWhats;
  el("stat-encontrados").textContent = totalEncontrados;
  var temAlgo = leadsSemSite.length > 0;
  var infoDup = el("info-duplicados");
  if (infoDup) infoDup.textContent = temAlgo ? ("Detector de duplicados: " + jaVistos + " empresa(s) desta lista já tinham aparecido em buscas anteriores e estão marcadas como “Já visto antes”. Dentro desta busca, nomes + telefone repetidos já foram removidos automaticamente.") : "";
  renderizarOportunidades();
  el("acoes-resultados").hidden = !temAlgo;
  el("filtro-resultados").hidden = !temAlgo;
  el("filtro-nome").value = "";
  el("filtro-vazio").hidden = true;

  var box = el("resultados");
  box.innerHTML = "";
  if (temAlgo) {
    // Aviso da fonte: o usuário precisa saber se a lista é a completa ou a
    // de emergência. A de emergência (busca por nome) pode deixar de fora
    // comércio conhecido — sem esse aviso, parecia que a ferramenta tinha
    // "procurado e não achado", quando na verdade a busca completa falhou.
    var banner = document.createElement("div");
    if (fonteResultados === "emergencia") {
      banner.className = "aviso";
      var textoBanner = document.createElement("span");
      textoBanner.innerHTML = "<strong>Busca de emergência — lista parcial:</strong> o servidor da lista completa não respondeu, então estes resultados vieram da busca por nome. Ela pode deixar de fora comércios conhecidos cujo nome não combina com o nicho. Tente a busca completa de novo, ou confira um nome específico no campo “Conferir um comércio pelo nome”.";
      banner.appendChild(textoBanner);
      var deNovo = document.createElement("button");
      deNovo.type = "button";
      deNovo.className = "botao mini";
      deNovo.style.marginTop = "10px";
      deNovo.textContent = "Tentar a busca completa de novo";
      deNovo.addEventListener("click", function () { el("botao-buscar").click(); });
      banner.appendChild(document.createElement("br"));
      banner.appendChild(deNovo);
    } else {
      banner.className = "fonte-ok";
      banner.textContent = "Lista do mapa: " + totalEncontrados + " comércios conferidos. Aqui só aparecem leads sem site e com WhatsApp.";
    }
    box.appendChild(banner);
  }
  if (!temAlgo) {
    var vazio = document.createElement("div");
    vazio.className = "vazio";
    vazio.innerHTML = "<h2>Nenhum lead sem site e com WhatsApp encontrado</h2>" +
      "<p>" + escapar(mensagemBuscaVazia) + "</p>" +
      "<p><strong>Não inventamos nenhum comércio:</strong> se não achou, a lista fica vazia mesmo.</p>";
    box.appendChild(vazio);
  }
  var ativosSem = leadsSemSite.filter(function (l) { return statusLeads[l.id] !== "Descartado"; });
  var desc = todosLeadsAtuais().filter(function (l) { return statusLeads[l.id] === "Descartado"; });
  var visSem = ordenarLeads(filtrarPorTipo(ativosSem));
  if (visSem.length > 0) {
    secaoResultados(box,
      "Leads sem site — com WhatsApp (" + visSem.length + ")",
      "Ordenados por potencial de compra. Esses não têm site próprio e têm celular: é só tocar em “Chamar no WhatsApp”.",
      visSem, "lead");
  }

  // REGRA DURA: sem-telefone e com-site nunca são mostrados como
  // resultado de busca — nem nesta lista, nem na caixa "excluídos".
  var boxEx = el("excluidos");
  boxEx.innerHTML = "";
  var boxDesc = el("descartados-box");
  if (boxDesc) {
    boxDesc.innerHTML = "";
    if (desc.length > 0) secaoResultados(boxDesc, "Descartados (" + desc.length + ")", "Leads que você descartou. Toque em “Restaurar lead” no card para trazer de volta.", desc, "lead");
  }
}
// Filtro por nome sobre os cards já mostrados: esconde os cards que não
// combinam e também o título da seção que ficar vazia.
function aplicarFiltro() {
  var termo = (el("filtro-nome").value || "").trim().toLowerCase();
  var algumVisivel = false;
  ["resultados", "excluidos"].forEach(function (id) {
    var grades = el(id).querySelectorAll(".resultados-grade");
    grades.forEach(function (grade) {
      var visiveis = 0;
      var cards = grade.querySelectorAll(".lead");
      cards.forEach(function (card) {
        var ok = !termo || (card.getAttribute("data-nome") || "").indexOf(termo) !== -1;
        card.hidden = !ok;
        if (ok) visiveis++;
      });
      grade.hidden = visiveis === 0;
      var ant = grade.previousElementSibling;
      while (ant && (ant.tagName === "H2" || ant.tagName === "P")) {
        ant.hidden = visiveis === 0;
        ant = ant.previousElementSibling;
      }
      if (visiveis > 0) algumVisivel = true;
    });
  });
  el("filtro-vazio").hidden = !termo || algumVisivel;
}
el("filtro-nome").addEventListener("input", aplicarFiltro);

el("mostrar-com-site").addEventListener("click", function () {
  mostrarComSite = !mostrarComSite;
  this.setAttribute("aria-pressed", mostrarComSite ? "true" : "false");
  if (leadsSemSite.length || leadsComSite.length || leadsSemSiteSemWhats.length) renderizarResultados();
});
el("botao-limpar").addEventListener("click", function () {
  leadsSemSite = []; leadsComSite = []; leadsSemSiteSemWhats = []; totalComWhats = 0; totalEncontrados = 0; totalSemSite = 0; totalComSite = 0;
  el("resultados").innerHTML = ""; el("excluidos").innerHTML = ""; var bd = el("descartados-box"); if (bd) bd.innerHTML = "";
  el("estatisticas").hidden = true; el("acoes-resultados").hidden = true;
  el("filtro-resultados").hidden = true; el("filtro-nome").value = ""; el("filtro-vazio").hidden = true;
  el("status-busca").textContent = ""; el("oportunidades-dia").hidden = true;
});
if (el("modelo-mensagem")) el("modelo-mensagem").addEventListener("change", function () { el("pitch").value = MODELOS_MSG[this.value] || MODELOS_MSG.padrao; });
["filtro-ordenar", "filtro-tipo", "filtro-status"].forEach(function (id) { var n = el(id); if (n) n.addEventListener("change", function () { if (todosLeadsAtuais().length) renderizarResultados(); }); });
if (el("botao-excel")) el("botao-excel").addEventListener("click", function () {
  var lista = todosLeadsAtuais(); if (!lista.length) return;
  var linhas = lista.map(function (l) { var p = calcularPotencial(l); return "<tr><td>" + escapar(l.nome) + "</td><td>" + escapar(l.telefone || l.fixo || "") + "</td><td>" + (l.site ? "Sim" : "Não") + "</td><td>" + escapar(l.site || "") + "</td><td>" + escapar((l.redes || []).map(function (r) { return r.tipo; }).join(", ")) + "</td><td>" + escapar(l.endereco) + "</td><td>" + p.pontos + "</td><td>" + escapar(statusLeads[l.id] || "Novo") + "</td></tr>"; }).join("");
  var html = "<html xmlns:x='urn:schemas-microsoft-com:office:excel'><head><meta charset='utf-8'></head><body><table border='1'><tr><th>Nome</th><th>Telefone</th><th>Tem site</th><th>Site</th><th>Redes sociais</th><th>Endereço</th><th>Potencial</th><th>Status</th></tr>" + linhas + "</table></body></html>";
  var a = document.createElement("a"); a.href = URL.createObjectURL(new Blob(["\ufeff" + html], { type: "application/vnd.ms-excel;charset=utf-8" })); a.download = "kid-leads.xls"; a.click(); setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
});
if (el("botao-atualizar-todos")) el("botao-atualizar-todos").addEventListener("click", function () { el("botao-buscar").click(); });
if (el("fechar-previa")) el("fechar-previa").addEventListener("click", function () { el("modal-previa").hidden = true; });
if (el("fechar-abordagem")) el("fechar-abordagem").addEventListener("click", fecharAbordagem);
if (el("modal-abordagem")) el("modal-abordagem").addEventListener("click", function (e) { if (e.target === this) fecharAbordagem(); });
if (el("abordagem-modelo")) el("abordagem-modelo").addEventListener("change", function () { if (leadAbordagemAtual) { el("abordagem-texto").value = gerarAbordagemPorEstilo(leadAbordagemAtual, this.value); atualizarLinkWhatsAbordagem(); } });
if (el("abordagem-texto")) el("abordagem-texto").addEventListener("input", atualizarLinkWhatsAbordagem);
if (el("abordagem-copiar")) el("abordagem-copiar").addEventListener("click", function () { copiarTexto(el("abordagem-texto").value, this); });
if (el("abordagem-previa")) el("abordagem-previa").addEventListener("click", function () { if (leadAbordagemAtual) { fecharAbordagem(); abrirPrevia(leadAbordagemAtual); } });
if (el("abordagem-whats")) el("abordagem-whats").addEventListener("click", function () { if (leadAbordagemAtual) { if ((statusLeads[leadAbordagemAtual.id] || "Novo") === "Novo") { statusLeads[leadAbordagemAtual.id] = "Contatado"; salvarStatus(); } registrarContato(leadAbordagemAtual, "Contatado"); sincronizarStatusLead(leadAbordagemAtual, "Contatado"); } });

// ---------- Clivra: estratégia do lead + Agente de Vendas ----------
function textoEstrategia(lead) {
  var serv = servicoAtual();
  var pot = calcularPotencial(lead);
  var vs = valorSugerido(lead);
  var itens = [];
  itens.push("Dor principal: " + (lead.site ? "já tem site/página, mas pode estar perdendo cliente no celular — ofereça modernização." : "não aparece com site próprio no Google — quem procura o nicho na cidade acha o concorrente primeiro."));
  if (lead.redes && lead.redes.length) itens.push("Ele já investe em rede social (" + lead.redes.map(function (r) { return r.tipo; }).join(", ") + "), mas sem site: a oferta encaixa como 'o próximo passo' do que ele já faz.");
  itens.push("Oferta: " + serv.rotulo + " com valor sugerido de " + vs.texto + " (potencial " + pot.pontos + "/100). Comece pela prévia/amostra grátis antes de falar preço.");
  itens.push("Canal: " + (lead.celular ? "WhatsApp direto pelo botão verde — melhor em horário comercial, fora do pico do almoço/jantar." : "sem celular no mapa — ache o número pelo botão do Google no card antes de abordar."));
  itens.push("Próximo passo: se ele responder com interesse, mude o status para Interessado no card e gere a prévia do site para enviar no mesmo dia.");
  return itens;
}
if (el("abordagem-estrategia")) el("abordagem-estrategia").addEventListener("click", function () {
  if (!leadAbordagemAtual) return;
  var box = el("estrategia-box");
  if (!box.hidden) { box.hidden = true; return; }
  var itens = textoEstrategia(leadAbordagemAtual);
  box.innerHTML = "<strong>Estratégia para este lead</strong><ul style='margin:6px 0 0;padding-left:18px'>" + itens.map(function (i) { return "<li>" + escapar(i) + "</li>"; }).join("") + "</ul>";
  box.hidden = false;
});
if (el("abordagem-agente")) el("abordagem-agente").addEventListener("click", function () {
  var lead = leadAbordagemAtual;
  fecharAbordagem();
  mostrarAba("agente");
  if (lead) { atualizarSelectAgente(lead.id); agenteDiz("Lead em foco: " + lead.nome + ". Me pergunte como abordar, o que responder se ele achar caro, ou toque em 'Faça um post profissional' que eu gero a legenda pronta."); }
});
function atualizarSelectAgente(selecionarId) {
  var sel = el("agente-lead");
  if (!sel) return;
  var todos = {};
  todosLeadsAtuais().forEach(function (l) { todos[l.id] = l; });
  Object.keys(favoritos).forEach(function (k) { todos[k] = favoritos[k]; });
  if (leadAbordagemAtual) todos[leadAbordagemAtual.id] = leadAbordagemAtual;
  var lista = Object.keys(todos).map(function (k) { return todos[k]; });
  sel.innerHTML = "";
  if (!lista.length) { var o0 = document.createElement("option"); o0.value = ""; o0.textContent = "Nenhum lead ainda — faça uma busca primeiro"; sel.appendChild(o0); return; }
  lista.forEach(function (l) { var o = document.createElement("option"); o.value = l.id; o.textContent = l.nome; sel.appendChild(o); });
  if (selecionarId && todos[selecionarId]) sel.value = selecionarId;
}
function leadDoAgente() {
  var sel = el("agente-lead");
  if (!sel || !sel.value) return leadAbordagemAtual || null;
  return leadsPorId[sel.value] || favoritos[sel.value] || null;
}
function agenteDiz(texto) {
  var box = el("chat-mensagens");
  if (!box) return;
  var d = document.createElement("div");
  d.className = "chat-msg agente";
  d.textContent = texto;
  box.appendChild(d);
  box.scrollTop = box.scrollHeight;
}
function usuarioDiz(texto) {
  var box = el("chat-mensagens");
  var d = document.createElement("div");
  d.className = "chat-msg usuario";
  d.textContent = texto;
  box.appendChild(d);
  box.scrollTop = box.scrollHeight;
}
function gerarPostProfissional(lead) {
  var nichoSel = el("nicho");
  var nichoTxt = nichoSel && nichoSel.selectedIndex >= 0 ? nichoSel.options[nichoSel.selectedIndex].text : "comércio";
  var cidade = cidadeDoLead(lead);
  var fone = lead.telefone || lead.fixo || "";
  return "📣 Post pronto para " + lead.nome + " (copie e cole):\n\n" +
    "🍽️ Bateu aquela fome? A " + lead.nome + " resolve!\n" +
    "Qualidade, sabor e aquele atendimento que só quem é de " + cidade + " conhece. 😋\n\n" +
    "📍 " + (lead.endereco || cidade) + "\n" +
    (fone ? "📲 Peça agora pelo WhatsApp: " + fone + "\n" : "📲 Peça pelo WhatsApp — número na bio!\n") +
    "\nChama no WhatsApp e garanta o seu! 👇\n\n" +
    "#" + nichoTxt.replace(/\s+/g, "") + " #" + cidade.replace(/\s+/g, "") + " #ComidaBoa #Delivery #" + lead.nome.replace(/[^A-Za-zÀ-ÿ0-9]/g, "");
}
function responderAgente(perguntaBruta) {
  var lead = leadDoAgente();
  var nome = lead ? lead.nome : "o negócio";
  var serv = servicoAtual();
  var p = (perguntaBruta || "").toLowerCase();
  if (/post|legenda|instagram/.test(p) && /post|legenda/.test(p)) {
    if (!lead) return "Escolha um lead no campo 'Lead em foco' aqui em cima (ou abra um lead e toque em 'Pedir ajuda ao Agente') que eu gero o post com nome, endereço e WhatsApp dele.";
    return gerarPostProfissional(lead);
  }
  if (/caro|preço alto|desconto/.test(p)) {
    var vs = lead ? valorSugerido(lead).texto : "R$300 - R$700";
    return "Quando " + nome + " diz que está caro, não baixe o preço de primeira. Responda assim:\n\n" +
      "'Entendo! Só pra você ter uma ideia: hoje, quem procura no Google e não acha vocês acaba pedindo no concorrente. O investimento é " + vs + " (sugerido pra este lead) e se paga com poucos pedidos novos no mês. Quer que eu monte a prévia grátis primeiro? Você só decide depois de ver.'\n\n" +
      "Se ele insistir, ofereça parcelar ou começar pelo pacote mais simples — nunca desconto sem contrapartida.";
  }
  if (/pensar|depois|retorno|retorna/.test(p)) {
    return "'Vou pensar' quase sempre é medo de decidir, não falta de interesse. Responda:\n\n" +
      "'Perfeito, pensa com calma! Enquanto isso, deixo a prévia do site da " + nome + " pronta e te mando — assim você decide vendo como ficaria, sem compromisso. Posso mandar amanhã?'\n\n" +
      "E anote: marque o lead como Negociação no funil e faça follow-up em 2 dias com a prévia pronta. Quem some depois do 'vou pensar' perde a venda.";
  }
  if (/começ|comec|abord|primeira|oi\b|olá/.test(p)) {
    if (lead) return "Para " + nome + ", a abordagem automática já está pronta: abra o lead na busca e toque em 'Ver lead' — a mensagem já vem personalizada com nome, nicho e cidade, e o botão verde abre o WhatsApp direto. Dica: mande em horário comercial e fora do pico (evite 11h–13h e 18h–20h para comida).";
    return "Abra um lead na busca e toque em 'Ver lead': a abordagem já vem pronta e personalizada. Comece sempre com o nome do negócio e a dor dele (sem site = cliente indo pro concorrente), e termine com a prévia grátis — é o que mais gera resposta.";
  }
  if (/respondeu|resposta|falou|disse/.test(p)) {
    return "Me conta o que ele respondeu, com as palavras dele, que eu te digo o próximo passo. Atalhos:\n• Achou caro → toque em 'O cliente disse que está caro'.\n• Disse 'vou pensar' → toque em 'Ele respondeu: vou pensar'.\n• Pediu preço → sugira a faixa do lead (" + (lead ? valorSugerido(lead).texto : "R$300 - R$700") + ") e ofereça a prévia grátis antes de fechar.\n• Topou ver a prévia → gere em 'Ver prévia do site' no lead e envie no mesmo dia.";
  }
  if (/quanto|preço|prec|cobrar|valor/.test(p)) {
    return "Para " + nome + ", a sugestão da ferramenta é " + (lead ? valorSugerido(lead).texto : "R$300 - R$700") + " para " + serv.rotulo.toLowerCase() + ", calculada pelo potencial do lead. Na conversa, só fale preço depois de mostrar valor (prévia pronta). Se precisar fechar, parcele — não desconte à vista sem contrapartida.";
  }
  return "Posso te ajudar com: como começar a conversa, o que responder quando acham caro, quando dizem 'vou pensar', quanto cobrar e até gerar um post profissional para o lead. Toque numa pergunta pronta aqui em cima ou escreva sua dúvida.";
}
function enviarChat(texto) {
  var t = (texto || "").trim();
  if (!t) return;
  usuarioDiz(t);
  setTimeout(function () { agenteDiz(responderAgente(t)); }, 250);
}
document.querySelectorAll(".chat-chip").forEach(function (chip) {
  chip.addEventListener("click", function () { enviarChat(chip.textContent); });
});
if (el("chat-enviar")) el("chat-enviar").addEventListener("click", function () { var i = el("chat-input"); enviarChat(i.value); i.value = ""; });
if (el("chat-input")) el("chat-input").addEventListener("keydown", function (e) { if (e.key === "Enter") { e.preventDefault(); enviarChat(this.value); this.value = ""; } });
var chatIniciado = false;
function iniciarChatSePreciso() {
  if (chatIniciado) return;
  chatIniciado = true;
  agenteDiz("Olá! Sou seu Agente de Vendas. Escolha um lead aqui em cima e toque numa pergunta pronta — eu te passo o roteiro certo pra fechar. Também gero post profissional pro Instagram do lead.");
}
document.addEventListener("keydown", function (e) { if (e.key === "Escape") { fecharAbordagem(); var mp = el("modal-previa"); if (mp) mp.hidden = true; document.body.style.overflow = ""; } });

if (el("modal-previa")) el("modal-previa").addEventListener("click", function (e) { if (e.target === this) this.hidden = true; });
if (el("baixar-previa")) el("baixar-previa").addEventListener("click", function () { if (!leadPreviaAtual) return; var a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([htmlPrevia(leadPreviaAtual)], { type: "text/html;charset=utf-8" })); a.download = "previa-" + leadPreviaAtual.nome.toLowerCase().replace(/[^a-z0-9]+/gi, "-") + ".html"; a.click(); setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000); });
if (el("copiar-previa-msg")) el("copiar-previa-msg").addEventListener("click", function (btn) { if (leadPreviaAtual) copiarTexto("Olá! Montei uma prévia de como ficaria o site da " + leadPreviaAtual.nome + ", com telefone, endereço e botão de WhatsApp. Posso te mandar pra você ver? É grátis e sem compromisso.", btn.target); });
if (el("botao-limpar-historico")) el("botao-limpar-historico").addEventListener("click", function () { historicoContatos = []; salvarHistorico(); renderizarHistorico(); });
el("botao-csv").addEventListener("click", function () {
  var lista = leadsSemSite.slice();
  if (!lista.length) return;
  var linhas = [["Nome", "Telefone", "Tem site", "Site", "Redes sociais", "Endereço", "Potencial", "Favorito", "Status"]];
  lista.forEach(function (lead) {
    linhas.push([lead.nome, lead.telefone || lead.fixo || "", lead.site ? "Sim" : "Não", lead.site || "", (lead.redes || []).map(function (r) { return r.tipo; }).join(", "), lead.endereco, calcularPotencial(lead).pontos, favoritos[lead.id] ? "Sim" : "Não", statusLeads[lead.id] || "Novo"]);
  });
  var csv = "﻿" + linhas.map(function (r) {
    return r.map(function (c) { return '"' + String(c).split('"').join('""') + '"'; }).join(";");
  }).join("\n");
  var a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  a.download = "kid-leads.csv";
  a.click();
  setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
});

// ---------- Clivra: estado/cidade, filtros avançados e serviço ----------
// Cidades rápidas por estado (só atalhos de digitação — a busca é a mesma).
var CIDADES_RAPIDAS = {
  SP: ["São Paulo", "Guarulhos", "Campinas", "Santos", "São Bernardo do Campo"],
  SC: ["Joinville", "Florianópolis", "Blumenau", "São José", "Itajaí"],
  PR: ["Curitiba", "Londrina", "Maringá", "Ponta Grossa", "Cascavel"],
  RJ: ["Rio de Janeiro", "Niterói", "Duque de Caxias", "Nova Iguaçu"],
  MG: ["Belo Horizonte", "Uberlândia", "Contagem", "Juiz de Fora"],
  RS: ["Porto Alegre", "Caxias do Sul", "Pelotas", "Canoas"],
  BA: ["Salvador", "Feira de Santana", "Vitória da Conquista"]
};
function sincronizarRegiao() {
  var cidade = (el("cidade").value || "").trim();
  var uf = el("estado").value;
  el("regiao").value = cidade ? cidade + ", " + uf : uf;
  regiaoAtual = el("regiao").value;
}
// Contagens REAIS por cidade/estado: quantos comércios esta ferramenta já
// encontrou em buscas feitas neste aparelho (salvo em kid_leads_counts_v1).
// Não é o banco de dados de outro serviço — é a contagem das suas buscas.
function contagensLocais() { return _carregarJSON("kid_leads_counts_v1", {}); }
function registrarContagemLocal() {
  if (!regiaoAtual || !totalEncontrados) return;
  var c = contagensLocais();
  c[regiaoAtual] = totalEncontrados;
  _salvarJSON("kid_leads_counts_v1", c);
  atualizarContagensExibidas();
}
function atualizarContagensExibidas() {
  var c = contagensLocais();
  var sel = el("estado");
  if (sel) {
    var porUF = {};
    Object.keys(c).forEach(function (k) { var uf = k.split(",").pop().trim(); porUF[uf] = (porUF[uf] || 0) + c[k]; });
    for (var i = 0; i < sel.options.length; i++) {
      var uf = sel.options[i].value;
      var base = sel.options[i].textContent.split(" — ")[0];
      sel.options[i].textContent = porUF[uf] ? base + " — " + porUF[uf] + " leads já achados por você" : base;
    }
  }
  renderizarChipsCidades();
}
function renderizarChipsCidades() {
  var box = el("cidades-chips");
  if (!box) return;
  box.innerHTML = "";
  var c = contagensLocais();
  var uf = el("estado").value;
  // Blindado: se esta função rodar antes de CIDADES_RAPIDAS existir,
  // devolve lista vazia em vez de derrubar o script inteiro (foi esse
  // erro que deixava as opções do menu sem funcionar ao reabrir a página).
  var lista = (typeof CIDADES_RAPIDAS !== "undefined" && CIDADES_RAPIDAS[uf]) || [];
  lista.forEach(function (nome) {
    var b = document.createElement("button");
    b.type = "button"; b.className = "chip-cidade";
    var n = c[nome + ", " + uf];
    b.textContent = n ? nome + " • " + n + " leads" : nome;
    b.addEventListener("click", function () { el("cidade").value = nome; sincronizarRegiao(); });
    box.appendChild(b);
  });
}
if (el("estado")) { el("estado").addEventListener("change", function () { sincronizarRegiao(); renderizarChipsCidades(); }); renderizarChipsCidades(); }
if (el("cidade")) el("cidade").addEventListener("input", sincronizarRegiao);
if (el("toggle-filtros")) el("toggle-filtros").addEventListener("click", function () {
  var box = el("filtros-avancados");
  var aberto = box.hidden;
  box.hidden = !aberto;
  this.setAttribute("aria-expanded", aberto ? "true" : "false");
  el("toggle-filtros-seta").textContent = aberto ? "▾" : "▸";
});
document.querySelectorAll(".filtro-toggle").forEach(function (btn) {
  btn.addEventListener("click", function () {
    var chave = btn.getAttribute("data-filtro");
    var novo = btn.getAttribute("aria-pressed") !== "true";
    btn.setAttribute("aria-pressed", novo ? "true" : "false");
    filtrosAv[chave] = novo;
    if (chave === "semsite") { mostrarComSite = !novo; var mc = el("mostrar-com-site"); if (mc) mc.setAttribute("aria-pressed", mostrarComSite ? "true" : "false"); }
    if (todosLeadsAtuais().length) renderizarResultados();
  });
});
if (el("servico")) el("servico").addEventListener("change", function () { if (todosLeadsAtuais().length) renderizarResultados(); });

// ---------- Conferir um comércio pelo nome ----------
// Busca direta pelo nome no Nominatim (com extratags: telefone e site).
// Serve para conferir qualquer comércio específico — a ferramenta não
// depende de um nome só aparecer na lista do nicho. Testado ao vivo:
// "X do Gaúcho" em Joinville volta com telefone +55 47 99140-5107 e sem
// site, ou seja, cai no card como lead sem site com WhatsApp.
async function conferirPeloNome() {
  var erro = el("erro-conferir");
  var status = el("status-conferir");
  var box = el("resultado-conferir");
  var botao = el("botao-conferir");
  erro.hidden = true;
  box.innerHTML = "";
  var nome = el("nome-conferir").value.trim();
  var regiao = el("regiao").value.trim() || regiaoAtual || "Joinville, SC";
  if (!nome) { erro.textContent = "Digite o nome do comércio para conferir."; erro.hidden = false; return; }
  regiaoAtual = regiao;
  botao.disabled = true;
  botao.textContent = "Conferindo…";
  status.textContent = "Buscando “" + nome + "” no mapa de " + regiao + "…";
  try {
    var url = "https://nominatim.openstreetmap.org/search?format=json&limit=8&extratags=1&q=" + encodeURIComponent(nome + " " + regiao);
    var resp = await fetchComTempo(url, { headers: { Accept: "application/json" } });
    if (!resp.ok) throw new Error("A busca pelo nome não respondeu agora. Confira a internet e tente de novo.");
    var dados = await resp.json();
    var vistos = {};
    var achados = [];
    (dados || []).forEach(function (item) {
      var nomeItem = ((item.name || (item.display_name || "").split(",")[0] || "").trim());
      if (!nomeItem) return;
      var chave = nomeItem.toLowerCase() + "|" + (item.display_name || "");
      if (vistos[chave]) return;
      vistos[chave] = true;
      var et = item.extratags || {};
      var fones = telefonesDasEtiquetas(et);
      var site = siteDasEtiquetas(et);
      var analise = ehPlataformaOuSite(site);
      achados.push({
        id: "conf|" + chave,
        nome: nomeItem,
        endereco: item.display_name || regiao,
        celular: fones.celular,
        telefone: fones.celular ? formatarTelefone(fones.celular) : "",
        fixo: fones.fixo ? formatarFixo(fones.fixo) : "",
        site: site,
        redes: redesDasEtiquetas(et),
        horario: et.opening_hours || "",
        imagem: et.image || "",
        plataforma: analise.plataforma,
        temSite: analise.temSite
      });
    });
    status.textContent = "";
    // REGRA DURA (mesma da busca): só mostra o comércio como lead se
    // ele NÃO tem site E TEM celular/WhatsApp no mapa. Se tem site ou
    // não tem celular, mostra só o aviso em texto, sem card de lead.
    // Nomes bloqueados (telefone não confere / sem verificação) nunca
    // aparecem como lead, mesmo que o mapa traga celular.
    var validos = achados.filter(function (l) { return l.celular && !l.temSite && !l.plataforma && !nomeBloqueado(l.nome); });
    if (!achados.length) {
      var p = document.createElement("p");
      p.className = "texto-mudo";
      p.textContent = "Não achei “" + nome + "” no mapa de " + regiao + ". Confira a grafia: no mapa, o comércio pode estar cadastrado com outro nome.";
      box.appendChild(p);
      return;
    }
    if (!validos.length) {
      var primeiro = achados[0];
      var p2 = document.createElement("p");
      p2.className = "texto-mudo";
      p2.textContent = "“" + primeiro.nome + "” não é um lead: " + (primeiro.temSite || primeiro.plataforma ? "já tem site ou página de pedidos." : "não tem celular/WhatsApp cadastrado no mapa.") + " Por isso ele não aparece na lista de leads.";
      box.appendChild(p2);
      return;
    }
    var titulo = document.createElement("h3");
    titulo.textContent = "Resultado da conferência (" + validos.length + ")";
    box.appendChild(titulo);
    var grade = document.createElement("div");
    grade.className = "resultados-grade";
    validos.forEach(function (lead) { grade.appendChild(cartaoLead(lead, "lead")); });
    box.appendChild(grade);
  } catch (err) {
    erro.textContent = erroEmPortugues(err);
    erro.hidden = false;
    status.textContent = "";
  } finally {
    botao.disabled = false;
    botao.textContent = "Conferir pelo nome";
  }
}
el("botao-conferir").addEventListener("click", conferirPeloNome);
el("nome-conferir").addEventListener("keydown", function (e) { if (e.key === "Enter") { e.preventDefault(); conferirPeloNome(); } });

// ---------- Menu lateral (os 3 tracinhos) ----------
function abrirDrawer() {
  var d = el("drawer");
  if (d) {
    d.hidden = false;
    void d.offsetWidth; // força o navegador a pintar fora da tela antes de deslizar
    d.classList.add("aberto");
  }
  var f = el("drawer-fundo"); if (f) f.hidden = false;
  var b = el("botao-menu"); if (b) b.setAttribute("aria-expanded", "true");
  document.body.style.overflow = "hidden";
}
function fecharDrawer() {
  var d = el("drawer");
  if (d) {
    var estavaAberto = d.classList.contains("aberto");
    d.classList.remove("aberto");
    if (estavaAberto) {
      var alvo = d;
      setTimeout(function () { if (!alvo.classList.contains("aberto")) alvo.hidden = true; }, 300);
    } else {
      d.hidden = true;
    }
  }
  var f = el("drawer-fundo"); if (f) f.hidden = true;
  var b = el("botao-menu"); if (b) b.setAttribute("aria-expanded", "false");
  document.body.style.overflow = "";
}
// Os cliques do botão de menu, do ✕, do fundo e de TODAS as opções do
// menu lateral são ligados no começo do script (logo após a função el),
// não aqui — ligar duas vezes faria o menu abrir e fechar no mesmo
// clique e cada opção dispararia mostrarAba em dobro.

// ---------- Financeiro: registro de créditos usados ----------
var FIN_STORAGE = "kid_leads_fin_v1";
function dadosFinanceiro() {
  var d = _carregarJSON(FIN_STORAGE, null);
  if (!d || typeof d !== "object") d = { usados: 0, movimentos: [] };
  if (typeof d.usados !== "number") d.usados = 0;
  if (!Array.isArray(d.movimentos)) d.movimentos = [];
  return d;
}
function registrarFinanceiro(desc, valor) {
  if (!valor) return;
  var d = dadosFinanceiro();
  d.usados += valor;
  d.movimentos.unshift({ quando: new Date().toLocaleString("pt-BR"), desc: desc, valor: valor });
  if (d.movimentos.length > 60) d.movimentos = d.movimentos.slice(0, 60);
  _salvarJSON(FIN_STORAGE, d);
}
function cobrarCreditos(valor, desc) {
  if (chaveSessaoAtual && chaveSessaoAtual.type === "admin") return true;
  var todos = _carregarJSON(CREDITOS_STORAGE, {});
  var cod = chaveSessaoAtual ? chaveSessaoAtual.code : "";
  var atual = typeof todos[cod] === "number" ? todos[cod] : 100;
  if (atual < valor) return false;
  todos[cod] = atual - valor;
  _salvarJSON(CREDITOS_STORAGE, todos);
  registrarFinanceiro(desc, valor);
  atualizarSaldoCreditos();
  return true;
}
function renderizarFinanceiro() {
  var s = saldoCreditos();
  el("fin-saldo").textContent = s === Infinity ? "Ilimitado (admin)" : String(s);
  var d = dadosFinanceiro();
  el("fin-usados").textContent = String(d.usados);
  el("fin-buscas").textContent = String(d.movimentos.filter(function (m) { return /Busca/.test(m.desc); }).length);
  el("fin-sites").textContent = String(sitesGerados.length);
  var box = el("fin-lista");
  box.innerHTML = "";
  el("fin-vazio").hidden = d.movimentos.length > 0;
  d.movimentos.forEach(function (m) {
    var row = document.createElement("div");
    row.className = "hist-item";
    row.innerHTML = "<span><strong>" + escapar(m.desc) + "</strong><br><span class='texto-mudo pequeno'>" + escapar(m.quando) + "</span></span><span><strong>− " + m.valor + " créditos</strong></span>";
    box.appendChild(row);
  });
}

// ---------- Criação de sites: paletas, serviços e o site gerado ----------
var PALETAS = {
  lanchonete: { c1: "#b91c1c", c2: "#f59e0b", nome: "Vermelho e âmbar — desperta apetite" },
  pizzaria: { c1: "#7f1d1d", c2: "#16a34a", nome: "Vinho e verde — clássico italiano" },
  hamburgueria: { c1: "#111827", c2: "#f59e0b", nome: "Preto e âmbar — premium" },
  restaurante: { c1: "#1f2937", c2: "#b45309", nome: "Grafite e dourado — sofisticado" },
  padaria: { c1: "#92400e", c2: "#f59e0b", nome: "Marrom e dourado — artesanal" },
  cafeteria: { c1: "#44403c", c2: "#a16207", nome: "Café e caramelo — acolhedor" },
  salao: { c1: "#831843", c2: "#db2777", nome: "Rosa profundo — beleza" },
  barbearia: { c1: "#111827", c2: "#9ca3af", nome: "Preto e prata — clássico" },
  petshop: { c1: "#065f46", c2: "#f59e0b", nome: "Verde e âmbar — confiança" },
  academia: { c1: "#111827", c2: "#dc2626", nome: "Preto e vermelho — energia" },
  clinica: { c1: "#0e7490", c2: "#38bdf8", nome: "Azul-petróleo — saúde e confiança" },
  farmacia: { c1: "#047857", c2: "#34d399", nome: "Verde — saúde" },
  oficina: { c1: "#1e3a8a", c2: "#f97316", nome: "Azul e laranja — serviço" },
  loja_roupas: { c1: "#111827", c2: "#db2777", nome: "Preto e rosa — moda" },
  outro: { c1: "#6d28d9", c2: "#2563eb", nome: "Roxo e azul — marca KID Leads" }
};
function paletaPorNicho(k) { return PALETAS[k] || PALETAS.outro; }
var SERVICOS_SITE = {
  lanchonete: ["Lanches caprichados", "Porções e acompanhamentos", "Combos para a família", "Delivery rápido"],
  pizzaria: ["Pizzas salgadas", "Pizzas doces", "Combos e bordas recheadas", "Delivery"],
  hamburgueria: ["Smash burgers", "Combos com fritas", "Milk-shakes", "Delivery"],
  restaurante: ["Pratos executivos", "Marmitas", "Pratos da casa", "Delivery"],
  padaria: ["Pães fresquinhos", "Bolos e doces", "Salgados", "Café da manhã"],
  cafeteria: ["Cafés especiais", "Bolos e tortas", "Salgados", "Brunch"],
  salao: ["Corte e escova", "Coloração", "Tratamentos capilares", "Manicure e pedicure"],
  barbearia: ["Corte", "Barba", "Pigmentação", "Produtos para cabelo"],
  petshop: ["Banho e tosa", "Rações e petiscos", "Acessórios", "Atendimento parceiro"],
  academia: ["Musculação", "Aulas coletivas", "Personal trainer", "Avaliação física"],
  clinica: ["Avaliação", "Procedimentos", "Limpeza e prevenção", "Agendamento fácil"],
  farmacia: ["Medicamentos", "Perfumaria", "Genéricos", "Entrega rápida"],
  oficina: ["Revisão completa", "Freios e suspensão", "Troca de óleo", "Diagnóstico eletrônico"],
  loja_roupas: ["Novidades da estação", "Moda feminina e masculina", "Acessórios", "Troca fácil"],
  outro: ["Atendimento personalizado", "Produtos e serviços sob medida", "Orçamento sem compromisso", "Atendimento na região"]
};
var CARDAPIO_SITE = {
  lanchonete: [["X-Tudo da casa", "R$ 28"], ["X-Bacon", "R$ 26"], ["Porção de fritas", "R$ 22"], ["Combo casal", "R$ 49"]],
  pizzaria: [["Pizza grande (8 fatias)", "R$ 55"], ["Pizza média (6 fatias)", "R$ 45"], ["Pizza broto", "R$ 30"], ["Borda recheada", "R$ 10"]],
  hamburgueria: [["Smash duplo", "R$ 29"], ["Smash simples", "R$ 22"], ["Combo fritas + refri", "R$ 38"], ["Milk-shake", "R$ 16"]],
  restaurante: [["Prato executivo", "R$ 25"], ["Marmita completa", "R$ 20"], ["Prato da casa", "R$ 32"], ["Feijoada (sábado)", "R$ 35"]],
  padaria: [["Pão francês (kg)", "R$ 18"], ["Bolo caseiro", "R$ 25"], ["Salgado assado", "R$ 7"], ["Café + pão na chapa", "R$ 12"]],
  cafeteria: [["Espresso", "R$ 8"], ["Cappuccino", "R$ 14"], ["Fatia de bolo", "R$ 12"], ["Combo café da manhã", "R$ 24"]]
};
var PRECOS_SERVICO = [["Serviço básico", "a partir de R$ 50"], ["Serviço completo", "a partir de R$ 120"], ["Pacote mensal", "a partir de R$ 199"], ["Atendimento premium", "sob consulta"]];

function gerarSiteHTML(d) {
  var p = d.paleta || paletaPorNicho(d.nichoKey);
  var whats = d.celular ? "https://wa.me/55" + d.celular : "#";
  var serv = SERVICOS_SITE[d.nichoKey] || SERVICOS_SITE.outro;
  var servHtml = serv.map(function (s) {
    return "<div class='serv'><h3>" + escapar(s) + "</h3><p>Qualidade e atendimento que só a " + escapar(d.nome) + " oferece em " + escapar(d.cidade || "sua cidade") + ".</p></div>";
  }).join("");
  var sobreTxt = d.descricao ? escapar(d.descricao) : "A " + escapar(d.nome) + " é um negócio de " + escapar((d.nichoTxt || "comércio").toLowerCase()) + " em " + escapar(d.cidade || "sua cidade") + ", feito para atender bem quem mora na região. Aqui você encontra qualidade, preço justo e atendimento direto pelo WhatsApp.";
  var extra = "";
  if (d.opus) {
    var ehCardapio = !!CARDAPIO_SITE[d.nichoKey];
    var tabela = ehCardapio ? CARDAPIO_SITE[d.nichoKey] : PRECOS_SERVICO;
    var linhas = tabela.map(function (l) { return "<tr><td>" + escapar(l[0]) + "</td><td class='preco'>" + escapar(l[1]) + "</td></tr>"; }).join("");
    extra =
      "<section class='bloco destaque'><h2>Especialidade da casa</h2><p>Seção feita sob medida para " + escapar((d.nichoTxt || "o negócio").toLowerCase()) + ": o que o cliente mais procura, em destaque, com pedido em um toque.</p><a class='btn' href='" + whats + "'>Pedir agora no WhatsApp</a></section>" +
      "<section class='bloco'><h2>" + (ehCardapio ? "Cardápio" : "Tabela de preços") + "</h2><table>" + linhas + "</table><p class='nota'>Valores de exemplo do modelo — confirme os valores atuais pelo WhatsApp.</p></section>" +
      "<section class='bloco'><h2>Como funciona</h2><div class='passos'><div><strong>1</strong><p>Chame no WhatsApp</p></div><div><strong>2</strong><p>Faça seu pedido ou agende</p></div><div><strong>3</strong><p>Confirme e receba</p></div></div></section>" +
      "<section class='bloco'><h2>O que dizem os clientes</h2><div class='depo'><p class='estrelas'>★★★★★</p><p>Espaço reservado para as avaliações reais do Google deste negócio — cole aqui os depoimentos verdadeiros dos clientes.</p></div></section>" +
      "<section class='bloco'><h2>Perguntas frequentes</h2>" +
      "<details><summary>Vocês atendem em " + escapar(d.cidade || "minha cidade") + "?</summary><p>Sim, atendemos a região. Chame no WhatsApp para confirmar.</p></details>" +
      "<details><summary>Quais as formas de pagamento?</summary><p>Aceitamos Pix, cartão e dinheiro. Confirme no atendimento.</p></details>" +
      "<details><summary>Qual o horário de funcionamento?</summary><p>" + escapar(d.horario || "Consulte pelo WhatsApp") + ".</p></details>" +
      "<details><summary>Como faço um pedido?</summary><p>Toque no botão de WhatsApp desta página e fale direto com a gente.</p></details></section>";
  }
  return "<!DOCTYPE html><html lang='pt-BR'><head><meta charset='utf-8'><meta name='viewport' content='width=device-width,initial-scale=1'>" +
    "<title>" + escapar(d.nome) + " — " + escapar(d.cidade || "") + "</title>" +
    "<link href='https://fonts.googleapis.com/css2?family=Manrope:wght@500;700;800&display=swap' rel='stylesheet'>" +
    "<style>body{font-family:'Manrope',system-ui,sans-serif;margin:0;color:#14141c;background:#fafafa}header{background:linear-gradient(135deg," + p.c1 + "," + p.c2 + ");color:#fff;padding:52px 20px 40px;text-align:center}header h1{margin:0 0 8px;font-size:34px}header p{margin:0;opacity:.92}.btn{display:inline-block;background:#22c55e;color:#fff;font-weight:800;padding:14px 26px;border-radius:12px;text-decoration:none;margin-top:18px}.bloco{max-width:760px;margin:0 auto;padding:28px 20px}.bloco h2{margin:0 0 12px;font-size:24px}.grade{display:grid;grid-template-columns:1fr 1fr;gap:12px}.serv{background:#fff;border:1px solid #e5e7eb;border-radius:12px;padding:16px}.serv h3{margin:0 0 6px;font-size:17px}.serv p{margin:0;color:#475569;font-size:14.5px}.destaque{background:#fff7ed;border-radius:16px;margin-top:20px}table{width:100%;border-collapse:collapse;background:#fff;border:1px solid #e5e7eb;border-radius:12px;overflow:hidden}td{padding:11px 14px;border-bottom:1px solid #eef2f7;font-size:15px}.preco{text-align:right;font-weight:800;color:" + p.c1 + "}.nota{color:#64748b;font-size:13px}.passos{display:grid;grid-template-columns:1fr 1fr 1fr;gap:12px;text-align:center}.passos div{background:#fff;border:1px solid #e5e7eb;border-radius:12px;padding:16px}.passos strong{display:block;font-size:24px;color:" + p.c1 + "}.depo{background:#fff;border:1px solid #e5e7eb;border-radius:12px;padding:18px}.estrelas{color:#f59e0b;font-size:20px;margin:0 0 6px}details{background:#fff;border:1px solid #e5e7eb;border-radius:10px;padding:12px 14px;margin:8px 0}summary{font-weight:800;cursor:pointer}footer{background:#111827;color:#cbd5e1;padding:26px 20px;text-align:center;font-size:14px}footer a{color:#fff}@media(max-width:560px){.grade,.passos{grid-template-columns:1fr}}</style></head><body>" +
    "<header><h1>" + escapar(d.nome) + "</h1><p>" + escapar(d.nichoTxt || "Comércio") + " em " + escapar(d.cidade || "") + " — peça direto pelo WhatsApp.</p><a class='btn' href='" + whats + "'>Chamar no WhatsApp</a></header>" +
    "<section class='bloco'><h2>Sobre</h2><p>" + sobreTxt + "</p><p><strong>Endereço:</strong> " + escapar(d.endereco || "Consulte pelo WhatsApp") + "</p></section>" +
    "<section class='bloco'><h2>Serviços</h2><div class='grade'>" + servHtml + "</div></section>" +
    extra +
    "<section class='bloco'><h2>Contato</h2><p><strong>Telefone/WhatsApp:</strong> " + escapar(d.telefone || "—") + "</p><p><strong>Horário:</strong> " + escapar(d.horario || "Consulte pelo WhatsApp") + "</p><a class='btn' href='" + whats + "'>Falar agora no WhatsApp</a></section>" +
    "<footer>© " + escapar(d.nome) + " • Site criado com KID Leads" + (d.opus ? " • Identidade: " + escapar(p.nome) + " • Tipografia: Manrope" : "") + "</footer>" +
    "</body></html>";
}

// ---------- Sites gerados (projetos salvos) ----------
var SITES_STORAGE = "kid_leads_sites_v1";
var sitesGerados = _carregarJSON(SITES_STORAGE, []);
if (!Array.isArray(sitesGerados)) sitesGerados = [];
var projetoAtual = null;
function salvarSites() { _salvarJSON(SITES_STORAGE, sitesGerados); }
function criarProjeto(dados) {
  var proj = {
    id: "site-" + Date.now(),
    nome: dados.nome, nichoKey: dados.nichoKey, nichoTxt: dados.nichoTxt,
    cidade: dados.cidade || "", telefone: dados.telefone || "", celular: dados.celular || "",
    endereco: dados.endereco || "", opus: !!dados.opus, publicado: false,
    criadoEm: new Date().toLocaleString("pt-BR"),
    html: gerarSiteHTML(dados)
  };
  sitesGerados.unshift(proj);
  salvarSites();
  return proj;
}
function animarProgresso(fill, txt, passos, duracao, feito) {
  var inicio = Date.now();
  var iv = setInterval(function () {
    var pct = Math.min(100, Math.round((Date.now() - inicio) / duracao * 100));
    if (fill) fill.style.width = pct + "%";
    if (txt) txt.textContent = passos[Math.min(passos.length - 1, Math.floor(pct / 100 * passos.length))];
    if (pct >= 100) { clearInterval(iv); feito(); }
  }, 120);
}
function mensagemSitePronto(p) {
  return "Olá! Aqui é o Pedro. O site da " + p.nome + " ficou pronto! Montei com as informações do negócio, seções Sobre, Serviços e Contato e botão direto para este WhatsApp. Quer que eu te mostre como ficou?";
}
function acaoMensagemProjeto(p, btn) {
  if (p && p.celular) window.open("https://wa.me/55" + p.celular + "?text=" + encodeURIComponent(mensagemSitePronto(p)), "_blank");
  else if (p) copiarTexto(mensagemSitePronto(p), btn);
}
function acaoPublicarProjeto(p, btn) {
  if (!p) return;
  p.publicado = true;
  salvarSites();
  if (btn) btn.textContent = "✓ Publicado";
}
function baixarArquivoProjeto(p) {
  if (!p) return;
  var a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([p.html], { type: "text/html;charset=utf-8" }));
  a.download = "site-" + p.nome.toLowerCase().replace(/[^a-z0-9]+/gi, "-") + ".html";
  a.click();
  setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
}
function baixarPDF(p) {
  if (!p) return;
  try {
    if (window.jspdf && window.jspdf.jsPDF) {
      var doc = new window.jspdf.jsPDF();
      var y = 20;
      function linha(t, tam) {
        doc.setFontSize(tam || 12);
        doc.splitTextToSize(String(t || ""), 180).forEach(function (parte) {
          if (y > 282) { doc.addPage(); y = 20; }
          doc.text(parte, 14, y);
          y += 7;
        });
      }
      linha(p.nome, 20);
      linha((p.nichoTxt || "") + " — " + (p.cidade || ""), 12);
      y += 4;
      linha("SOBRE", 14);
      linha("Site criado pelo KID Leads para " + p.nome + ", com seções Sobre, Serviços e Contato e botão de WhatsApp.");
      y += 3;
      linha("SERVIÇOS", 14);
      linha((SERVICOS_SITE[p.nichoKey] || SERVICOS_SITE.outro).join(" • "));
      if (p.opus) { y += 3; linha("VERSÃO OPUS 5", 14); linha("Inclui seção sob medida para o nicho, cardápio/tabela de preços, etapas de atendimento, identidade de marca, tipografia definida e perguntas frequentes."); }
      y += 3;
      linha("CONTATO", 14);
      linha("Endereço: " + (p.endereco || "—"));
      linha("Telefone/WhatsApp: " + (p.telefone || "—"));
      doc.save("site-" + p.nome.toLowerCase().replace(/[^a-z0-9]+/gi, "-") + ".pdf");
      return;
    }
  } catch (e) {}
  baixarArquivoProjeto(p);
}
function abrirSitePreview(p) {
  if (!p) return;
  projetoAtual = p;
  el("site-titulo").textContent = "Site — " + p.nome;
  el("site-frame").srcdoc = p.html;
  var pub = el("site-acoes-publicar");
  if (pub) pub.textContent = p.publicado ? "✓ Publicado" : "Publicar";
  el("modal-site").hidden = false;
}
function fecharSitePreview() { var m = el("modal-site"); if (m) m.hidden = true; }
function renderizarSites() {
  var box = el("lista-sites");
  if (!box) return;
  box.innerHTML = "";
  el("sem-sites").hidden = sitesGerados.length > 0;
  if (!sitesGerados.length) return;
  var grade = document.createElement("div");
  grade.className = "resultados-grade";
  sitesGerados.forEach(function (p) {
    var card = document.createElement("article");
    card.className = "lead projeto-card";
    var pal = paletaPorNicho(p.nichoKey);
    var foto = document.createElement("div");
    foto.className = "lead-foto";
    foto.style.setProperty("--c1", pal.c1);
    foto.style.setProperty("--c2", pal.c2);
    foto.textContent = (p.nome || "S").charAt(0).toUpperCase();
    card.appendChild(foto);
    var h = document.createElement("h3");
    h.textContent = p.nome;
    card.appendChild(h);
    var selos = document.createElement("div");
    selos.innerHTML = "<span class='selinho selo-sem-site'>" + escapar(p.nichoTxt || "Site") + "</span>" +
      (p.opus ? "<span class='selinho selo-oportunidade'>Opus 5</span>" : "<span class='selinho selo-whats'>Padrão</span>") +
      (p.publicado ? "<span class='selinho pub-selo'>✓ Publicado</span>" : "");
    card.appendChild(selos);
    var info = document.createElement("p");
    info.textContent = (p.cidade || "") + (p.telefone ? " • " + p.telefone : "") + " • Criado em " + p.criadoEm;
    card.appendChild(info);
    var botoes = document.createElement("div");
    botoes.className = "botoes";
    function mkBtn(txt, cls, fn) {
      var b = document.createElement("button");
      b.type = "button"; b.className = "botao " + (cls || ""); b.textContent = txt;
      b.addEventListener("click", function (ev) { ev.stopPropagation(); fn(b); });
      botoes.appendChild(b);
      return b;
    }
    mkBtn("Ver site", "", function () { abrirSitePreview(p); });
    mkBtn(p.publicado ? "✓ Publicado" : "Publicar", "", function (b) { acaoPublicarProjeto(p, b); renderizarSites(); });
    mkBtn("Mensagem", "botao-whatsapp", function (b) { acaoMensagemProjeto(p, b); });
    mkBtn("Baixar PDF", "", function () { baixarPDF(p); });
    mkBtn("Excluir", "botao-descartar", function (b) {
      if (b.getAttribute("data-conf") === "1") {
        sitesGerados = sitesGerados.filter(function (x) { return x.id !== p.id; });
        salvarSites();
        renderizarSites();
      } else {
        b.setAttribute("data-conf", "1");
        b.textContent = "Confirmar exclusão?";
      }
    });
    card.appendChild(botoes);
    card.addEventListener("click", function () { abrirSitePreview(p); });
    grade.appendChild(card);
  });
  box.appendChild(grade);
}

// ---------- Criar site a partir do lead (detalhe do lead) ----------
var criandoSite = false;
function criarSiteDoLead() {
  if (criandoSite || !leadAbordagemAtual) return;
  var lead = leadAbordagemAtual;
  var opus = el("opus-toggle").getAttribute("aria-pressed") === "true";
  var custo = opus ? 10 : 5;
  var erro = el("site-erro");
  erro.hidden = true;
  if (!cobrarCreditos(custo, opus ? "Criação de site (Opus 5)" : "Criação de site")) {
    erro.textContent = "Créditos insuficientes: criar site custa " + custo + " e seu saldo é " + saldoCreditos() + ". Veja a aba Financeiro no menu.";
    erro.hidden = false;
    return;
  }
  criandoSite = true;
  var box = el("site-progresso");
  box.hidden = false;
  el("site-pronto").hidden = true;
  var btn = el("detalhe-criar-site");
  btn.disabled = true;
  animarProgresso(el("site-progresso-fill"), el("site-progresso-txt"),
    ["Escolhendo as cores deste negócio…", "Montando Sobre, Serviços e Contato…", "Escrevendo os textos do site…", "Ajustando o site para celular…", "Finalizando…"], 4200,
    function () {
      var selN = el("nicho");
      var nichoKey = selN ? selN.value : "outro";
      var nichoTxt = selN && selN.selectedIndex >= 0 ? selN.options[selN.selectedIndex].text : "Comércio";
      var proj = criarProjeto({
        nome: lead.nome, nichoKey: nichoKey, nichoTxt: nichoTxt,
        cidade: cidadeDoLead(lead), telefone: lead.telefone || lead.fixo || "",
        celular: lead.celular || "", endereco: lead.endereco || "",
        descricao: "", horario: lead.horario || "", opus: opus
      });
      projetoAtual = proj;
      box.hidden = true;
      btn.disabled = false;
      criandoSite = false;
      var pronto = el("site-pronto");
      pronto.hidden = false;
      var pubBtn = el("site-pronto-publicar");
      if (pubBtn) pubBtn.textContent = "Publicar";
    });
}
if (el("opus-toggle")) el("opus-toggle").addEventListener("click", function () {
  var v = this.getAttribute("aria-pressed") !== "true";
  this.setAttribute("aria-pressed", v ? "true" : "false");
});
if (el("detalhe-criar-site")) el("detalhe-criar-site").addEventListener("click", criarSiteDoLead);
if (el("site-pronto-ver")) el("site-pronto-ver").addEventListener("click", function () { abrirSitePreview(projetoAtual); });
if (el("site-pronto-publicar")) el("site-pronto-publicar").addEventListener("click", function () { acaoPublicarProjeto(projetoAtual, this); });
if (el("site-pronto-mensagem")) el("site-pronto-mensagem").addEventListener("click", function () { acaoMensagemProjeto(projetoAtual, this); });
if (el("site-pronto-pdf")) el("site-pronto-pdf").addEventListener("click", function () { baixarPDF(projetoAtual); });
if (el("fechar-site")) el("fechar-site").addEventListener("click", fecharSitePreview);
if (el("modal-site")) el("modal-site").addEventListener("click", function (e) { if (e.target === this) fecharSitePreview(); });
if (el("site-acoes-publicar")) el("site-acoes-publicar").addEventListener("click", function () { acaoPublicarProjeto(projetoAtual, this); });
if (el("site-acoes-mensagem")) el("site-acoes-mensagem").addEventListener("click", function () { acaoMensagemProjeto(projetoAtual, this); });
if (el("site-acoes-pdf")) el("site-acoes-pdf").addEventListener("click", function () { baixarPDF(projetoAtual); });
if (el("site-acoes-baixar")) el("site-acoes-baixar").addEventListener("click", function () { baixarArquivoProjeto(projetoAtual); });

// ---------- Criar site avulso (aba Criar site) ----------
var criandoAvulso = false;
if (el("cs-opus")) el("cs-opus").addEventListener("click", function () {
  var v = this.getAttribute("aria-pressed") !== "true";
  this.setAttribute("aria-pressed", v ? "true" : "false");
});
if (el("cs-criar")) el("cs-criar").addEventListener("click", function () {
  if (criandoAvulso) return;
  var erro = el("cs-erro");
  var ok = el("cs-ok");
  erro.hidden = true; ok.hidden = true;
  var nome = (el("cs-nome").value || "").trim();
  if (!nome) { erro.textContent = "Digite o nome do negócio para criar o site."; erro.hidden = false; return; }
  var opus = el("cs-opus").getAttribute("aria-pressed") === "true";
  var custo = opus ? 10 : 5;
  if (!cobrarCreditos(custo, opus ? "Criação de site (Opus 5)" : "Criação de site")) {
    erro.textContent = "Créditos insuficientes: criar site custa " + custo + " e seu saldo é " + saldoCreditos() + ". Veja a aba Financeiro no menu.";
    erro.hidden = false;
    return;
  }
  var selN = el("cs-nicho");
  var foneTxt = (el("cs-telefone").value || "").trim();
  var digitos = foneTxt.replace(/\D/g, "");
  if (digitos.indexOf("55") === 0 && digitos.length > 11) digitos = digitos.slice(2);
  var celular = digitos.length === 11 && digitos.charAt(2) === "9" ? digitos : "";
  criandoAvulso = true;
  var btn = el("cs-criar");
  btn.disabled = true;
  var box = el("cs-progresso");
  box.hidden = false;
  animarProgresso(el("cs-progresso-fill"), el("cs-progresso-txt"),
    ["Escolhendo as cores do negócio…", "Montando Sobre, Serviços e Contato…", "Escrevendo os textos do site…", "Ajustando para celular…", "Finalizando…"], 4200,
    function () {
      var proj = criarProjeto({
        nome: nome, nichoKey: selN.value,
        nichoTxt: selN.selectedIndex >= 0 ? selN.options[selN.selectedIndex].text : "Comércio",
        cidade: (el("cs-cidade").value || "").trim(), telefone: foneTxt, celular: celular,
        endereco: "", descricao: (el("cs-descricao").value || "").trim(), horario: "", opus: opus
      });
      projetoAtual = proj;
      box.hidden = true;
      btn.disabled = false;
      criandoAvulso = false;
      ok.textContent = "Site de " + nome + " criado e salvo em “Sites gerados”. Toque no menu (3 tracinhos) → Sites gerados para ver, publicar, enviar a mensagem ou baixar o PDF.";
      ok.hidden = false;
    });
});

// ---------- Mensagens de abordagem (primeiro contato, seguimento, ligação) ----------
var msgLeadAtual = null;
var msgTipoAtual = "primeiro";
function textosAbordagem(lead) {
  var cidade = (el("cidade") && el("cidade").value.trim()) || "sua cidade";
  return {
    primeiro: gerarAbordagemAuto(lead),
    seguimento: "Olá! Tudo bem? Aqui é o Pedro, de " + cidade + ". Passando só para saber se você conseguiu pensar sobre o site da " + lead.nome + ". A prévia continua grátis e sem compromisso: monto com cardápio, endereço e botão de WhatsApp e te mando para você ver como ficaria. Posso preparar hoje?",
    ligacao: "ROTEIRO DE LIGAÇÃO — " + lead.nome + "\n\n1) Apresente-se: “Bom dia! Aqui é o Pedro, de " + cidade + ". Falo com o dono da " + lead.nome + "?”\n\n2) Motivo da ligação: “Vi que vocês ainda não têm um site próprio. Hoje, quem procura no Google acaba indo para quem aparece primeiro.”\n\n3) Proposta: “Eu crio sites simples para comércios da região, com cardápio, endereço e botão de WhatsApp. Posso montar uma prévia grátis para você ver, sem compromisso?”\n\n4) Se disser que vai pensar: combine o retorno — “Te mando a prévia pelo WhatsApp hoje e a gente conversa amanhã, pode ser?”\n\n5) Despedida: agradeça o tempo e confirme o melhor horário para retornar."
  };
}
function trocarMsgTipo(tipo) {
  if (!msgLeadAtual) return;
  msgTipoAtual = tipo;
  document.querySelectorAll(".msg-tab").forEach(function (t) { t.classList.toggle("ativa", t.getAttribute("data-msgtab") === tipo); });
  var textos = textosAbordagem(msgLeadAtual);
  el("mensagens-texto").value = textos[tipo] || "";
  var w = el("mensagens-whats");
  if (msgLeadAtual.celular && tipo !== "ligacao") {
    w.style.display = "";
    w.href = "https://wa.me/55" + msgLeadAtual.celular + "?text=" + encodeURIComponent(el("mensagens-texto").value);
  } else {
    w.style.display = "none";
  }
}
function abrirMensagens(lead) {
  if (!lead) return;
  msgLeadAtual = lead;
  el("mensagens-titulo").textContent = "Mensagens — " + lead.nome;
  trocarMsgTipo("primeiro");
  el("modal-mensagens").hidden = false;
}
function fecharMensagens() { var m = el("modal-mensagens"); if (m) m.hidden = true; }
if (el("btn-mensagens-abordagem")) el("btn-mensagens-abordagem").addEventListener("click", function () { abrirMensagens(leadAbordagemAtual); });
if (el("fechar-mensagens")) el("fechar-mensagens").addEventListener("click", fecharMensagens);
if (el("modal-mensagens")) el("modal-mensagens").addEventListener("click", function (e) { if (e.target === this) fecharMensagens(); });
document.querySelectorAll(".msg-tab").forEach(function (t) {
  t.addEventListener("click", function () { trocarMsgTipo(t.getAttribute("data-msgtab")); });
});
if (el("mensagens-texto")) el("mensagens-texto").addEventListener("input", function () {
  var w = el("mensagens-whats");
  if (msgLeadAtual && msgLeadAtual.celular && msgTipoAtual !== "ligacao") w.href = "https://wa.me/55" + msgLeadAtual.celular + "?text=" + encodeURIComponent(this.value);
});
if (el("mensagens-copiar")) el("mensagens-copiar").addEventListener("click", function () { copiarTexto(el("mensagens-texto").value, this); });
if (el("mensagens-whats")) el("mensagens-whats").addEventListener("click", function () {
  if (msgLeadAtual) {
    if ((statusLeads[msgLeadAtual.id] || "Novo") === "Novo") { statusLeads[msgLeadAtual.id] = "Contatado"; salvarStatus(); } sincronizarStatusLead(msgLeadAtual, "Contatado");
    registrarContato(msgLeadAtual, "Contatado");
  }
});

// ---------- Meus contatos ----------
function renderizarContatos() {
  var box = el("lista-contatos");
  if (!box) return;
  box.innerHTML = "";
  el("sem-contatos").hidden = historicoContatos.length > 0;
  historicoContatos.forEach(function (h) {
    var row = document.createElement("div");
    row.className = "hist-item";
    var digitos = String(h.telefone || "").replace(/\D/g, "");
    if (digitos.length === 11) digitos = "55" + digitos;
    var whatsHtml = digitos.length >= 12 ? " <a class='botao mini botao-whatsapp' target='_blank' rel='noopener' href='https://wa.me/" + digitos + "'>WhatsApp</a>" : "";
    row.innerHTML = "<span><strong>" + escapar(h.nome) + "</strong><br><span class='texto-mudo pequeno'>" + escapar(h.telefone || "Sem telefone") + "</span></span><span style='display:inline-flex;gap:8px;align-items:center;flex-wrap:wrap'><span class='texto-mudo pequeno'>" + escapar(h.status || "") + " • " + escapar(h.quando || "") + "</span>" + whatsHtml + "</span>";
    box.appendChild(row);
  });
}

// ---------- Feedback ----------
var FB_STORAGE = "kid_leads_feedback_v1";
var fbNota = 0;
function pintarEstrelas() {
  document.querySelectorAll(".fb-estrela").forEach(function (b) {
    b.classList.toggle("ativa", parseInt(b.getAttribute("data-nota"), 10) <= fbNota);
  });
}
document.querySelectorAll(".fb-estrela").forEach(function (b) {
  b.addEventListener("click", function () {
    fbNota = parseInt(b.getAttribute("data-nota"), 10);
    pintarEstrelas();
    atualizarEmailFeedback();
  });
});
function atualizarEmailFeedback() {
  var a = el("fb-email");
  if (!a) return;
  var corpo = "Nota: " + (fbNota ? fbNota + "/5" : "—") + "\n\n" + (el("fb-texto") ? el("fb-texto").value : "");
  a.href = "mailto:?subject=" + encodeURIComponent("Feedback KID Leads") + "&body=" + encodeURIComponent(corpo);
}
if (el("fb-texto")) el("fb-texto").addEventListener("input", atualizarEmailFeedback);
function renderizarFeedback() {
  var lista = _carregarJSON(FB_STORAGE, []);
  if (!Array.isArray(lista)) lista = [];
  var box = el("fb-lista");
  if (!box) return;
  box.innerHTML = "";
  el("fb-vazio").hidden = lista.length > 0;
  lista.forEach(function (f) {
    var row = document.createElement("div");
    row.className = "hist-item";
    row.innerHTML = "<span><strong>" + (f.nota ? "★".repeat(f.nota) : "Sem nota") + "</strong><br>" + escapar(f.texto || "") + "</span><span class='texto-mudo pequeno'>" + escapar(f.quando || "") + "</span>";
    box.appendChild(row);
  });
}
if (el("fb-enviar")) el("fb-enviar").addEventListener("click", function () {
  var erro = el("fb-erro");
  var ok = el("fb-ok");
  erro.hidden = true; ok.hidden = true;
  var texto = (el("fb-texto").value || "").trim();
  if (!fbNota && !texto) { erro.textContent = "Dê uma nota ou escreva uma mensagem para salvar o feedback."; erro.hidden = false; return; }
  var lista = _carregarJSON(FB_STORAGE, []);
  if (!Array.isArray(lista)) lista = [];
  lista.unshift({ nota: fbNota, texto: texto, quando: new Date().toLocaleString("pt-BR") });
  _salvarJSON(FB_STORAGE, lista);
  el("fb-texto").value = "";
  fbNota = 0;
  pintarEstrelas();
  atualizarEmailFeedback();
  ok.textContent = "Feedback salvo! Ele fica guardado aqui embaixo, e você pode mandar a cópia por e-mail no botão ao lado.";
  ok.hidden = false;
  renderizarFeedback();
});

// Escape fecha também os modais novos.
document.addEventListener("keydown", function (e) {
  if (e.key === "Escape") { fecharMensagens(); fecharSitePreview(); fecharDrawer(); }
});

// Por último, com TODAS as tabelas, painéis e cliques já ligados, entra
// direto se houver uma sessão salva válida neste aparelho. Chamar isto
// antes da hora foi o bug que matava o script e deixava as opções do
// menu dos tracinhos sem responder ao reabrir a página já logado.
restaurarSessao();
