// KID Leads — frontend com servidor.
// As chaves são validadas no servidor (/api/auth) e ficam no Supabase.
// A busca também é feita no servidor (/api/search, OpenStreetMap grátis).
// NENHUMA chave está neste arquivo. A chave digitada fica só em
// sessionStorage (só nesta aba do navegador) e nunca em localStorage.
// NÃO há leads de exemplo / falsos aqui: sem resultado real, a tela
// mostra "nenhum lead".

"use strict";

// ---------- Sessão (só sessionStorage) ----------
var LS_STATUS = "kidleads_status";
var SS_CHAVE = "kidleads_chave";
var SS_SESSAO = "kidleads_sessao";
var chaveAtual = "";
var sessaoAtual = null; // { type, label, expiresAt, daysRemaining }

function lerStatus() {
  try { return JSON.parse(localStorage.getItem(LS_STATUS) || "{}"); } catch (e) { return {}; }
}
function salvarStatus(mapa) {
  try { localStorage.setItem(LS_STATUS, JSON.stringify(mapa)); } catch (e) {}
}

// ---------- Elementos ----------
function el(id) { return document.getElementById(id); }
var telaChave = el("tela-chave");
var app = el("app");
var campoChave = el("campo-chave");
var erroChave = el("erro-chave");
var validadeChave = el("validade-chave");
var seloChave = el("selo-chave");
var abaBuscar = el("aba-buscar");
var abaAdmin = el("aba-admin");
var painelBuscar = el("painel-buscar");
var painelAdmin = el("painel-admin");

// ---------- Chamada ao servidor ----------
function erroEmPortugues(err) {
  if (!err) return "Não consegui falar com o servidor agora. Confira a internet e tente de novo.";
  if (err.name === "AbortError") return "A resposta demorou demais. Confira a internet e tente de novo.";
  if (err.message) return err.message;
  return "Não consegui falar com o servidor agora. Confira a internet e tente de novo.";
}

async function validarChaveNoServidor(chave) {
  var valor = (chave || "").trim().toUpperCase();
  if (!valor) return { ok: false, erro: "Digite sua chave." };
  var resp;
  try {
    resp = await fetch("/api/auth", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ key: valor })
    });
  } catch (e) {
    return { ok: false, erro: "Não consegui falar com o servidor agora. Confira a internet e tente de novo." };
  }
  var dados = {};
  try { dados = await resp.json(); } catch (e) { dados = {}; }
  if (!resp.ok) {
    return { ok: false, erro: dados.error || "Chave inválida. Confira e tente de novo.", expirada: dados.expired === true };
  }
  return { ok: true, type: dados.type, label: dados.label, expiresAt: dados.expiresAt, daysRemaining: dados.daysRemaining };
}

function textoDiasRestantes(dias) {
  if (dias == null) return "";
  if (dias <= 0) return "vence hoje";
  if (dias === 1) return "resta 1 dia";
  return "restam " + dias + " dias";
}

function formatarData(iso) {
  if (!iso) return "—";
  var d = new Date(iso);
  if (isNaN(d.getTime())) return "—";
  return d.toLocaleDateString("pt-BR");
}

// ---------- Entrada / saída ----------
function entrar(info) {
  sessaoAtual = info;
  try {
    sessionStorage.setItem(SS_CHAVE, chaveAtual);
    sessionStorage.setItem(SS_SESSAO, JSON.stringify(info));
  } catch (e) {}
  telaChave.hidden = true;
  app.hidden = false;
  var tipo = info.type === "admin" ? "admin" : "cliente";
  var rotulo = info.label ? info.label + " · " : "";
  seloChave.textContent = "Chave: " + rotulo + tipo + " · " + textoDiasRestantes(info.daysRemaining);
  seloChave.hidden = false;
  if (info.type === "admin") {
    abaAdmin.hidden = false;
  } else {
    // Cliente não vê o Admin: os elementos saem da página (não é só esconder).
    if (abaAdmin) abaAdmin.remove();
    if (painelAdmin) painelAdmin.remove();
    abaAdmin = null;
    painelAdmin = null;
  }
  mostrarAba("buscar");
}

function sair() {
  try { sessionStorage.removeItem(SS_CHAVE); sessionStorage.removeItem(SS_SESSAO); } catch (e) {}
  location.reload();
}

async function tentarEntrar() {
  var botao = el("botao-entrar");
  botao.disabled = true;
  botao.textContent = "Verificando…";
  var resultado = await validarChaveNoServidor(campoChave.value);
  botao.disabled = false;
  botao.textContent = "Entrar";
  if (!resultado.ok) {
    erroChave.textContent = resultado.erro;
    erroChave.hidden = false;
    return;
  }
  chaveAtual = (campoChave.value || "").trim().toUpperCase();
  erroChave.hidden = true;
  entrar({ type: resultado.type, label: resultado.label, expiresAt: resultado.expiresAt, daysRemaining: resultado.daysRemaining });
}

function mostrarAba(qual) {
  var ehAdmin = qual === "admin";
  painelBuscar.hidden = ehAdmin;
  if (painelAdmin) painelAdmin.hidden = !ehAdmin;
  abaBuscar.classList.toggle("ativa", !ehAdmin);
  if (abaAdmin) abaAdmin.classList.toggle("ativa", ehAdmin);
  if (ehAdmin) carregarChaves();
}

el("botao-entrar").addEventListener("click", tentarEntrar);
campoChave.addEventListener("keydown", function (e) { if (e.key === "Enter") tentarEntrar(); });
el("botao-sair").addEventListener("click", sair);
abaBuscar.addEventListener("click", function () { mostrarAba("buscar"); });
if (abaAdmin) abaAdmin.addEventListener("click", function () { mostrarAba("admin"); });

// Validade ao vivo enquanto digita (só a partir de 4 caracteres).
var timerValidade = null;
campoChave.addEventListener("input", function () {
  clearTimeout(timerValidade);
  var valor = campoChave.value.trim();
  if (valor.length < 4) { validadeChave.textContent = ""; erroChave.hidden = true; return; }
  timerValidade = setTimeout(async function () {
    var resultado = await validarChaveNoServidor(valor);
    if (resultado.ok) {
      var tipo = resultado.type === "admin" ? "admin" : "cliente";
      validadeChave.textContent = "Chave válida — " + tipo + " · " + textoDiasRestantes(resultado.daysRemaining);
      erroChave.hidden = true;
    } else if (resultado.expirada) {
      validadeChave.textContent = "";
      erroChave.textContent = resultado.erro;
      erroChave.hidden = false;
    } else {
      validadeChave.textContent = "";
      erroChave.textContent = resultado.erro;
      erroChave.hidden = false;
    }
  }, 500);
});

// Restaura a sessão: revalida a chave salva no servidor. Se expirou,
// foi excluída ou ficou inválida, volta para a tela de login com aviso.
(async function restaurarSessao() {
  var salva = null;
  try { salva = sessionStorage.getItem(SS_CHAVE); } catch (e) {}
  if (!salva) return;
  var resultado = await validarChaveNoServidor(salva);
  if (!resultado.ok) {
    try { sessionStorage.removeItem(SS_CHAVE); sessionStorage.removeItem(SS_SESSAO); } catch (e) {}
    erroChave.textContent = resultado.erro || "Sua chave não é mais válida. Digite outra chave.";
    erroChave.hidden = false;
    return;
  }
  chaveAtual = salva.trim().toUpperCase();
  entrar({ type: resultado.type, label: resultado.label, expiresAt: resultado.expiresAt, daysRemaining: resultado.daysRemaining });
})();

// ---------- Admin: chaves no servidor ----------
function gerarChave() {
  var letras = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  var codigo = "";
  for (var i = 0; i < 4; i++) codigo += letras[Math.floor(Math.random() * letras.length)];
  return "KID-" + codigo + "-2026";
}

function diasRestantesDe(expiresAt) {
  if (!expiresAt) return null;
  var ms = new Date(expiresAt).getTime() - Date.now();
  return Math.floor(ms / 86400000);
}

async function carregarChaves() {
  if (!painelAdmin) return;
  var ul = el("lista-chaves");
  var erro = el("erro-admin");
  erro.hidden = true;
  var resp;
  try {
    resp = await fetch("/api/keys", { headers: { "x-api-key": chaveAtual } });
  } catch (e) {
    erro.textContent = "Não consegui falar com o servidor agora. Confira a internet e tente de novo.";
    erro.hidden = false;
    return;
  }
  var dados = {};
  try { dados = await resp.json(); } catch (e) { dados = {}; }
  if (!resp.ok) {
    erro.textContent = dados.error || "Não consegui carregar as chaves.";
    erro.hidden = false;
    return;
  }
  var lista = dados.keys || [];
  el("sem-chaves").hidden = lista.length > 0;
  ul.innerHTML = "";
  lista.forEach(function (item) {
    var li = document.createElement("li");
    var info = document.createElement("div");
    var codigo = document.createElement("code");
    codigo.textContent = item.key;
    info.appendChild(codigo);
    var meta = document.createElement("div");
    meta.className = "texto-mudo pequeno";
    var dias = diasRestantesDe(item.expires_at);
    var vencida = item.expires_at && new Date(item.expires_at).getTime() <= Date.now();
    var status = !item.active ? "Inativa" : (vencida ? "Vencida" : "Ativa");
    meta.textContent = (item.label || "Sem rótulo") + " · " + (item.type === "admin" ? "admin" : "cliente") +
      " · criada em " + formatarData(item.created_at) +
      " · vence em " + formatarData(item.expires_at) +
      (dias == null ? "" : " (" + textoDiasRestantes(dias) + ")") +
      " · " + status;
    info.appendChild(meta);
    li.appendChild(info);

    var botoes = document.createElement("span");
    var copiar = document.createElement("button");
    copiar.type = "button"; copiar.className = "botao mini"; copiar.textContent = "Copiar";
    copiar.addEventListener("click", function () { copiarTexto(item.key, copiar); });
    var renovar = document.createElement("button");
    renovar.type = "button"; renovar.className = "botao mini"; renovar.textContent = "Renovar +30 dias";
    renovar.addEventListener("click", async function () {
      renovar.disabled = true;
      try {
        var r = await fetch("/api/keys?id=" + encodeURIComponent(item.id), {
          method: "PATCH",
          headers: { "Content-Type": "application/json", "x-api-key": chaveAtual },
          body: JSON.stringify({ renewDays: 30 })
        });
        var d = {};
        try { d = await r.json(); } catch (e) {}
        if (!r.ok) { erro.textContent = d.error || "Não consegui renovar a chave."; erro.hidden = false; }
        else carregarChaves();
      } catch (e) {
        erro.textContent = "Não consegui falar com o servidor agora.";
        erro.hidden = false;
      }
      renovar.disabled = false;
    });
    var excluir = document.createElement("button");
    excluir.type = "button"; excluir.className = "botao mini"; excluir.textContent = "Excluir";
    excluir.addEventListener("click", function () { pedirConfirmacaoExcluir(item); });
    botoes.appendChild(copiar); botoes.appendChild(renovar); botoes.appendChild(excluir);
    li.appendChild(botoes);
    ul.appendChild(li);
  });
}

var chaveParaExcluirId = null;
function pedirConfirmacaoExcluir(item) {
  chaveParaExcluirId = item.id;
  el("chave-para-excluir").textContent = item.key;
  el("confirmar-excluir").hidden = false;
}
el("botao-cancelar-excluir").addEventListener("click", function () {
  chaveParaExcluirId = null;
  el("confirmar-excluir").hidden = true;
});
el("botao-confirmar-excluir").addEventListener("click", async function () {
  if (!chaveParaExcluirId) return;
  var erro = el("erro-admin");
  try {
    var resp = await fetch("/api/keys?id=" + encodeURIComponent(chaveParaExcluirId), {
      method: "DELETE",
      headers: { "x-api-key": chaveAtual }
    });
    var dados = {};
    try { dados = await resp.json(); } catch (e) {}
    if (!resp.ok) { erro.textContent = dados.error || "Não consegui excluir a chave."; erro.hidden = false; }
    else { erro.hidden = true; carregarChaves(); }
  } catch (e) {
    erro.textContent = "Não consegui falar com o servidor agora.";
    erro.hidden = false;
  }
  chaveParaExcluirId = null;
  el("confirmar-excluir").hidden = true;
});

el("duracao-chave").addEventListener("change", function () {
  el("campo-dias-personalizado").hidden = el("duracao-chave").value !== "personalizado";
});
el("botao-gerar-chave").addEventListener("click", function () {
  el("nova-chave").value = gerarChave();
  el("erro-admin").hidden = true;
});
el("botao-criar-chave").addEventListener("click", async function () {
  var erro = el("erro-admin");
  var duracaoSel = el("duracao-chave").value;
  var durationDays;
  if (duracaoSel === "personalizado") {
    durationDays = parseInt(el("dias-personalizado").value, 10);
    if (!durationDays || durationDays < 1) {
      erro.textContent = "Digite quantos dias a chave personalizada vai durar (número maior que 0).";
      erro.hidden = false;
      return;
    }
  } else {
    durationDays = parseInt(duracaoSel, 10);
  }
  var corpo = {
    key: (el("nova-chave").value || "").trim().toUpperCase() || undefined,
    type: el("tipo-chave").value,
    label: (el("nome-cliente").value || "").trim(),
    durationDays: durationDays
  };
  var botao = el("botao-criar-chave");
  botao.disabled = true;
  try {
    var resp = await fetch("/api/keys", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-api-key": chaveAtual },
      body: JSON.stringify(corpo)
    });
    var dados = {};
    try { dados = await resp.json(); } catch (e) {}
    if (!resp.ok) {
      erro.textContent = dados.error || "Não consegui criar a chave.";
      erro.hidden = false;
    } else {
      el("nova-chave").value = "";
      el("nome-cliente").value = "";
      erro.hidden = true;
      carregarChaves();
    }
  } catch (e) {
    erro.textContent = "Não consegui falar com o servidor agora.";
    erro.hidden = false;
  }
  botao.disabled = false;
});

// ---------- Resultados ----------
var leadsSemSite = [];
var leadsComSite = [];
var leadsSemTelefone = []; // fallback: achados pelo nome, sem telefone no mapa
var regiaoAtual = "";
var nichoAtual = "";
var totalComWhats = 0;

function escapar(texto) {
  return String(texto == null ? "" : texto).replace(/[&<>"']/g, function (c) {
    return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
  });
}
function mensagemPara(lead) {
  return el("pitch").value.replaceAll("[nome]", lead.nome);
}
function copiarTexto(texto, botao) {
  function pronto() { if (botao) { botao.textContent = "Copiado!"; setTimeout(function () { botao.textContent = "Copiar mensagem"; }, 1500); } }
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(texto).then(pronto).catch(function () { pronto(); });
  } else {
    var area = document.createElement("textarea");
    area.value = texto; document.body.appendChild(area); area.select();
    try { document.execCommand("copy"); } catch (e) {}
    document.body.removeChild(area); pronto();
  }
}

// Salva o status no servidor; se falhar, fica só no cache local da tela.
async function salvarStatusLead(lead, status) {
  var mapa = lerStatus(); mapa[lead.id] = status; salvarStatus(mapa);
  if (!lead.celular) return; // sem telefone, não há como salvar no servidor
  try {
    await fetch("/api/leads", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ key: chaveAtual, name: lead.nome, phone: lead.celular, status: status, region: regiaoAtual, niche: nichoAtual })
    });
  } catch (e) {
    // Fica só no cache local; a tela já mostra o status novo.
  }
}

function cartaoLead(lead, ehLead) {
  var div = document.createElement("article");
  div.className = "lead";
  var statusSalvo = lerStatus()[lead.id] || "Novo";

  var titulo = document.createElement("h3");
  titulo.textContent = lead.nome;
  div.appendChild(titulo);

  var selos = document.createElement("div");
  if (ehLead) {
    selos.innerHTML = '<span class="selinho selo-sem-site">Sem site</span><span class="selinho selo-whats">WhatsApp</span>';
  } else {
    selos.innerHTML = '<span class="selinho selo-com-site">Tem site / pedidos — excluído</span>';
  }
  div.appendChild(selos);

  var endereco = document.createElement("p");
  endereco.textContent = lead.endereco;
  div.appendChild(endereco);
  var fone = document.createElement("p");
  fone.innerHTML = "<strong>" + escapar(lead.telefone) + "</strong>";
  div.appendChild(fone);
  if (lead.site) {
    var site = document.createElement("p");
    site.className = "site-info";
    site.textContent = "Site: " + lead.site + (lead.plataforma ? " (" + lead.plataforma + ")" : "");
    div.appendChild(site);
  }

  var botoes = document.createElement("div");
  botoes.className = "botoes";
  var whats = document.createElement("a");
  whats.className = "botao botao-whatsapp";
  whats.target = "_blank"; whats.rel = "noopener";
  whats.href = "https://wa.me/55" + lead.celular + "?text=" + encodeURIComponent(mensagemPara(lead));
  whats.textContent = "Chamar no WhatsApp";
  botoes.appendChild(whats);
  var copiar = document.createElement("button");
  copiar.type = "button"; copiar.className = "botao botao-copiar"; copiar.textContent = "Copiar mensagem";
  copiar.addEventListener("click", function () { copiarTexto(mensagemPara(lead), copiar); });
  botoes.appendChild(copiar);
  div.appendChild(botoes);

  var rotulo = document.createElement("label");
  rotulo.textContent = "Status do lead";
  rotulo.style.marginTop = "10px";
  var select = document.createElement("select");
  ["Novo", "Mensagem enviada", "Respondeu", "Interessado", "Cliente", "Descartado"].forEach(function (opcao) {
    var opt = document.createElement("option");
    opt.value = opcao; opt.textContent = opcao;
    if (opcao === statusSalvo) opt.selected = true;
    select.appendChild(opt);
  });
  select.addEventListener("change", function () { salvarStatusLead(lead, select.value); });
  div.appendChild(rotulo); div.appendChild(select);
  return div;
}

// Card do fallback: comércio real achado pelo nome, sem telefone no mapa.
// Não há botão de WhatsApp nem número inventado — só um link para buscar
// o número no Google. O selo deixa claro que o telefone não foi informado.
function cartaoSemTelefone(lead) {
  var div = document.createElement("article");
  div.className = "lead";
  var statusSalvo = lerStatus()[lead.id] || "Novo";

  var titulo = document.createElement("h3");
  titulo.textContent = lead.nome;
  div.appendChild(titulo);

  var selos = document.createElement("div");
  selos.innerHTML = '<span class="selinho selo-com-site">Telefone não informado</span>';
  div.appendChild(selos);

  var endereco = document.createElement("p");
  endereco.textContent = lead.endereco;
  div.appendChild(endereco);

  var aviso = document.createElement("p");
  aviso.className = "texto-mudo";
  aviso.textContent = "Confira o número no Google/Instagram antes de chamar — não inventamos nenhum telefone.";
  div.appendChild(aviso);

  var botoes = document.createElement("div");
  botoes.className = "botoes";
  var google = document.createElement("a");
  google.className = "botao";
  google.target = "_blank"; google.rel = "noopener";
  google.href = "https://www.google.com/search?q=" + encodeURIComponent(lead.nome + " " + regiaoAtual);
  google.textContent = "Buscar no Google";
  botoes.appendChild(google);
  div.appendChild(botoes);

  var rotulo = document.createElement("label");
  rotulo.textContent = "Status do lead";
  rotulo.style.marginTop = "10px";
  var select = document.createElement("select");
  ["Novo", "Mensagem enviada", "Respondeu", "Interessado", "Cliente", "Descartado"].forEach(function (opcao) {
    var opt = document.createElement("option");
    opt.value = opcao; opt.textContent = opcao;
    if (opcao === statusSalvo) opt.selected = true;
    select.appendChild(opt);
  });
  select.addEventListener("change", function () { salvarStatusLead(lead, select.value); });
  div.appendChild(rotulo); div.appendChild(select);
  return div;
}

function renderizarResultados() {
  el("estatisticas").hidden = false;
  el("stat-sem-site").textContent = leadsSemSite.length;
  el("stat-com-site").textContent = leadsComSite.length;
  el("stat-total").textContent = totalComWhats;
  el("acoes-resultados").hidden = leadsSemSite.length === 0 && leadsComSite.length === 0 && leadsSemTelefone.length === 0;

  var box = el("resultados");
  box.innerHTML = "";
  if (leadsSemSite.length === 0 && leadsSemTelefone.length === 0) {
    var vazio = document.createElement("div");
    vazio.className = "vazio";
    vazio.innerHTML = "<h2>Nenhum lead sem site com WhatsApp aqui</h2>" +
      "<p>Isso acontece porque o OpenStreetMap nem sempre tem o telefone do comércio. " +
      "Tente aumentar o raio, trocar o bairro ou o nicho — e confira o número antes de enviar.</p>" +
      "<p><strong>Não inventamos nenhum lead:</strong> se não achou, a lista fica vazia mesmo.</p>";
    box.appendChild(vazio);
  } else {
    var titulo = document.createElement("h2");
    titulo.textContent = "Leads sem site (" + leadsSemSite.length + ")";
    box.appendChild(titulo);
    var grade = document.createElement("div");
    grade.className = "resultados-grade";
    leadsSemSite.forEach(function (lead) { grade.appendChild(cartaoLead(lead, true)); });
    box.appendChild(grade);
  }

  // Fallback por nome (só aparece quando o Overpass não respondeu):
  // comércios reais, mas sem telefone cadastrado — sem botão de WhatsApp.
  if (leadsSemTelefone.length > 0) {
    var tituloSemFone = document.createElement("h2");
    tituloSemFone.textContent = "Encontrados pelo nome — telefone não cadastrado no OpenStreetMap (" + leadsSemTelefone.length + ")";
    tituloSemFone.style.marginTop = "22px";
    box.appendChild(tituloSemFone);
    var notaSemFone = document.createElement("p");
    notaSemFone.className = "texto-mudo";
    notaSemFone.textContent = "O serviço principal não respondeu, então buscamos só pelo nome. Confira o número no Google/Instagram antes de chamar.";
    box.appendChild(notaSemFone);
    var gradeSemFone = document.createElement("div");
    gradeSemFone.className = "resultados-grade";
    leadsSemTelefone.forEach(function (lead) { gradeSemFone.appendChild(cartaoSemTelefone(lead)); });
    box.appendChild(gradeSemFone);
  }

  var boxEx = el("excluidos");
  boxEx.innerHTML = "";
  if (el("mostrar-com-site").checked && leadsComSite.length > 0) {
    var tituloEx = document.createElement("h2");
    tituloEx.textContent = "Com site / página de pedidos — excluídos (" + leadsComSite.length + ")";
    tituloEx.style.marginTop = "22px";
    boxEx.appendChild(tituloEx);
    var gradeEx = document.createElement("div");
    gradeEx.className = "resultados-grade";
    leadsComSite.forEach(function (lead) { gradeEx.appendChild(cartaoLead(lead, false)); });
    boxEx.appendChild(gradeEx);
  }
}

// ---------- Busca no servidor ----------
el("form-busca").addEventListener("submit", async function (e) {
  e.preventDefault();
  var erroBox = el("erro-busca");
  var statusBox = el("status-busca");
  var botao = el("botao-buscar");
  erroBox.hidden = true;
  var regiao = el("regiao").value.trim();
  var bairro = el("bairro").value.trim();
  var nicho = el("nicho").value;
  var quantidade = parseInt(el("quantidade").value, 10);
  var raioMetros = parseInt(el("raio").value, 10);
  if (!regiao) { erroBox.textContent = "Digite a região/cidade para buscar."; erroBox.hidden = false; return; }

  botao.disabled = true;
  botao.textContent = "Buscando…";
  regiaoAtual = regiao;
  nichoAtual = nicho;
  statusBox.textContent = "Buscando comércios em " + (bairro ? bairro + ", " : "") + regiao + "…";
  try {
    var resp = await fetch("/api/search", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        key: chaveAtual,
        region: regiao,
        neighborhood: bairro,
        niche: nicho,
        quantity: quantidade,
        radiusKm: raioMetros / 1000
      })
    });
    var dados = {};
    try { dados = await resp.json(); } catch (err) { dados = {}; }
    if (!resp.ok) {
      if (resp.status === 401) {
        // Chave expirou ou foi excluída durante o uso: volta ao login.
        try { sessionStorage.removeItem(SS_CHAVE); sessionStorage.removeItem(SS_SESSAO); } catch (err2) {}
        erroChave.textContent = dados.error || "Sua chave não é mais válida. Entre de novo.";
        erroChave.hidden = false;
        telaChave.hidden = false;
        app.hidden = true;
        throw new Error("__SESSAO_EXPIRADA__");
      }
      throw new Error(dados.error || "Não consegui buscar agora. Tente de novo em alguns minutos.");
    }
    // Mapeia os campos do servidor para os campos da tela.
    function mapear(leadServidor) {
      var celular = (leadServidor.phone || "").replace(/\D/g, "");
      return {
        id: (leadServidor.name || "").toLowerCase() + "|" + celular,
        nome: leadServidor.name,
        endereco: leadServidor.address || regiao,
        celular: celular,
        telefone: leadServidor.displayPhone || "",
        site: leadServidor.website || "",
        plataforma: leadServidor.orderingPlatform || ""
      };
    }
    leadsSemSite = (dados.leads || []).map(mapear);
    leadsComSite = (dados.excluded || []).map(mapear);
    leadsSemTelefone = (dados.noPhone || []).map(function (item) {
      return {
        id: "nome|" + (item.name || "").toLowerCase(),
        nome: item.name,
        endereco: item.address || regiao,
        celular: null,
        telefone: "",
        site: "",
        plataforma: "",
        semTelefone: true
      };
    });
    totalComWhats = leadsSemSite.length + leadsComSite.length;
    if (dados.fallback && leadsSemTelefone.length > 0) {
      statusBox.textContent = "O serviço principal não respondeu — mostramos os comércios achados pelo nome, sem telefone.";
    } else {
      statusBox.textContent = "";
    }
    renderizarResultados();
  } catch (err) {
    if (err && err.message === "__SESSAO_EXPIRADA__") { statusBox.textContent = ""; return; }
    erroBox.textContent = erroEmPortugues(err);
    erroBox.hidden = false;
    statusBox.textContent = "";
  } finally {
    botao.disabled = false;
    botao.textContent = "Buscar leads grátis";
  }
});

el("mostrar-com-site").addEventListener("change", function () {
  if (leadsSemSite.length || leadsComSite.length || leadsSemTelefone.length) renderizarResultados();
});
el("botao-limpar").addEventListener("click", function () {
  leadsSemSite = []; leadsComSite = []; leadsSemTelefone = []; totalComWhats = 0;
  el("resultados").innerHTML = ""; el("excluidos").innerHTML = "";
  el("estatisticas").hidden = true; el("acoes-resultados").hidden = true;
  el("status-busca").textContent = "";
});
el("botao-csv").addEventListener("click", function () {
  var lista = leadsSemSite.concat(el("mostrar-com-site").checked ? leadsComSite : []).concat(leadsSemTelefone);
  if (!lista.length) return;
  var linhas = [["Nome", "Telefone", "Endereço", "Site", "Plataforma", "Status"]];
  var status = lerStatus();
  lista.forEach(function (lead) {
    linhas.push([lead.nome, lead.telefone, lead.endereco, lead.site || "", lead.plataforma || "", status[lead.id] || "Novo"]);
  });
  var csv = "﻿" + linhas.map(function (r) {
    return r.map(function (c) { return '"' + String(c).replaceAll('"', '""') + '"'; }).join(";");
  }).join("\n");
  var a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  a.download = "kid-leads.csv";
  a.click();
  setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
});
