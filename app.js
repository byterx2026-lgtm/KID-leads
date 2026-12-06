// KID Leads — frontend (pt-BR)
// O frontend NÃO inventa leads e NÃO guarda Keys como fonte da verdade.
// Toda validação de Key, toda busca e toda criação de Key passam por /api/*,
// que por sua vez falam com o Supabase e com o Google Places no servidor.
// Se o backend não estiver configurado, a tela mostra o erro, em vez de
// mostrar uma lista de exemplos como se fosse real.

let sessionKey = sessionStorage.getItem('kid_session_key') || '';
let sessionType = sessionStorage.getItem('kid_session_type') || '';
let sessionLabel = sessionStorage.getItem('kid_session_label') || '';
let currentResults = [];
let excludedResults = [];

function apiHeaders() {
  return { 'Content-Type': 'application/json', 'x-api-key': sessionKey };
}

async function postJson(path, body) {
  const res = await fetch(path, { method: 'POST', headers: apiHeaders(), body: JSON.stringify(body || {}) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Erro ${res.status}`);
  return data;
}

async function getJson(path) {
  const res = await fetch(path, { headers: apiHeaders() });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Erro ${res.status}`);
  return data;
}

async function login() {
  const value = document.getElementById('keyInput').value.trim();
  const err = document.getElementById('gateError');
  err.classList.add('hidden');
  if (!value) { err.textContent = 'Digite sua Key.'; err.classList.remove('hidden'); return; }
  try {
    const data = await postJson('/api/auth', { key: value });
    sessionKey = value; sessionType = data.type; sessionLabel = data.label || data.type;
    sessionStorage.setItem('kid_session_key', sessionKey);
    sessionStorage.setItem('kid_session_type', sessionType);
    sessionStorage.setItem('kid_session_label', sessionLabel);
    enterApp();
  } catch (e) {
    err.textContent = e.message;
    err.classList.remove('hidden');
  }
}

function enterApp() {
  document.getElementById('gate').classList.add('hidden');
  document.getElementById('app').classList.remove('hidden');
  document.getElementById('userBox').classList.remove('hidden');
  document.getElementById('userLabel').textContent = `${sessionLabel} (${sessionType})`;
  if (sessionType === 'admin') {
    document.getElementById('tabAdminBtn').classList.remove('hidden');
    loadKeys();
  }
}

function logout() {
  sessionStorage.clear();
  location.reload();
}

function showTab(tab) {
  document.getElementById('tab-tool').classList.toggle('hidden', tab !== 'tool');
  document.getElementById('tab-admin').classList.toggle('hidden', tab !== 'admin');
  document.getElementById('tabToolBtn').classList.toggle('active', tab === 'tool');
  document.getElementById('tabAdminBtn').classList.toggle('active', tab === 'admin');
}

function pitchFor(name) {
  return document.getElementById('pitch').value.replaceAll('[nome]', name);
}

function leadCard(lead, i) {
  const msg = pitchFor(lead.name);
  const url = `https://wa.me/${lead.phone}?text=${encodeURIComponent(msg)}`;
  const badge = lead.hasSite
    ? `<span class="badge bad">Tem site / pedidos: ${lead.orderingPlatform || 'site próprio'}</span>`
    : `<span class="badge ok">Sem site</span><span class="badge ok">WhatsApp</span>`;
  return `<div class="lead">
    <h3>${escapeHtml(lead.name)}</h3>
    <div class="meta">${escapeHtml(lead.address || '')} · ⭐ ${lead.rating ?? '—'} · ${escapeHtml(lead.displayPhone || lead.phone)}</div>
    ${badge}
    ${lead.website ? `<div class="meta">Site: ${escapeHtml(lead.website)}</div>` : ''}
    <div class="row">
      <a href="${url}" target="_blank" rel="noopener"><button>Chamar no WhatsApp</button></a>
      <button class="secondary small" onclick="copyMsg(${i})">Copiar mensagem</button>
      <select onchange="setStatus(${i}, this.value)">
        ${['Novo', 'Mensagem enviada', 'Respondeu', 'Interessado', 'Cliente', 'Descartado'].map((s) => `<option ${lead.status === s ? 'selected' : ''}>${s}</option>`).join('')}
      </select>
    </div>
    <p class="note" id="st-${i}">Status: ${escapeHtml(lead.status || 'Novo')}</p>
  </div>`;
}

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

async function searchLeads() {
  const btn = document.getElementById('searchBtn');
  const box = document.getElementById('results');
  const stats = document.getElementById('stats');
  btn.disabled = true;
  btn.textContent = 'Buscando...';
  box.innerHTML = '<div class="card"><p>Buscando no Google Places... Isso pode levar alguns segundos.</p></div>';
  try {
    const data = await postJson('/api/search', {
      key: sessionKey,
      region: document.getElementById('region').value.trim(),
      neighborhood: document.getElementById('neighborhood').value.trim(),
      niche: document.getElementById('niche').value,
      quantity: parseInt(document.getElementById('qty').value, 10),
      radiusKm: parseInt(document.getElementById('radius').value, 10),
    });
    currentResults = data.leads || [];
    excludedResults = data.excluded || [];
    const showExcluded = document.getElementById('showExcluded').checked;
    const shown = showExcluded ? [...currentResults, ...excludedResults] : currentResults;
    stats.innerHTML = `
      <div class="stat"><b>${currentResults.length}</b><span>Sem site (neste filtro)</span></div>
      <div class="stat"><b>${excludedResults.length}</b><span>Com site / pedidos — excluídos</span></div>
      <div class="stat"><b>${data.totalFound ?? shown.length}</b><span>Encontrados no Google</span></div>`;
    if (!shown.length) {
      box.innerHTML = '<div class="card"><h2>Nenhum lead sem site neste filtro</h2><p>Tente outro bairro, outro nicho ou marque “Mostrar também os com site”.</p></div>';
    } else {
      // Quando os excluídos são mostrados, eles entram no final da lista.
      const ordered = showExcluded ? [...currentResults, ...excludedResults] : currentResults;
      currentResults = ordered;
      box.innerHTML = `<h2 style="margin:6px 0 12px">Leads encontrados — ${escapeHtml(document.getElementById('region').value)}</h2>` + ordered.map(leadCard).join('');
    }
  } catch (e) {
    stats.innerHTML = '';
    box.innerHTML = `<div class="card"><h2>Não foi possível buscar</h2><p>${escapeHtml(e.message)}</p><p class="note">Se a mensagem falar de chave não configurada, o servidor ainda precisa de GOOGLE_PLACES_API_KEY e das credenciais do Supabase. Veja o README.md.</p></div>`;
  } finally {
    btn.disabled = false;
    btn.textContent = 'Buscar leads';
  }
}

function copyMsg(i) {
  navigator.clipboard.writeText(pitchFor(currentResults[i].name));
  alert('Mensagem copiada!');
}

async function setStatus(i, value) {
  const lead = currentResults[i];
  lead.status = value;
  document.getElementById(`st-${i}`).textContent = `Status: ${value}`;
  try {
    await postJson('/api/leads', {
      key: sessionKey, name: lead.name, phone: lead.phone, status: value,
      region: document.getElementById('region').value.trim(), niche: document.getElementById('niche').value,
    });
  } catch (e) {
    // O status já mudou na tela; o erro só significa que não foi salvo no servidor.
    document.getElementById(`st-${i}`).textContent = `Status: ${value} (não salvo no servidor: ${e.message})`;
  }
}

function exportCSV() {
  if (!currentResults.length) { alert('Busque leads primeiro.'); return; }
  const rows = [['Nome', 'Endereço', 'Telefone', 'Avaliação', 'Tem site', 'Plataforma', 'Status']]
    .concat(currentResults.map((l) => [l.name, l.address, l.displayPhone || l.phone, l.rating ?? '', l.hasSite ? 'Sim' : 'Não', l.orderingPlatform || '', l.status || 'Novo']));
  const csv = rows.map((r) => r.map((c) => `"${String(c).replaceAll('"', '""')}"`).join(';')).join('\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
  a.download = 'kid-leads.csv';
  a.click();
}

async function loadKeys() {
  try {
    const data = await getJson('/api/keys');
    renderKeys(data.keys || []);
    renderKeyStats(data.keys || []);
  } catch (e) {
    document.getElementById('keyList').innerHTML = `<p class="error">${escapeHtml(e.message)}</p>`;
  }
}

function renderKeyStats(keys) {
  document.getElementById('keyStats').innerHTML = `
    <div class="stat"><b>${keys.length}</b><span>Total de Keys</span></div>
    <div class="stat"><b>${keys.filter((x) => x.type === 'cliente').length}</b><span>Clientes</span></div>
    <div class="stat"><b>${keys.filter((x) => x.type === 'admin').length}</b><span>Admins</span></div>
    <div class="stat"><b>${keys.filter((x) => x.active).length}</b><span>Ativas</span></div>`;
}

function renderKeys(keys) {
  if (!keys.length) { document.getElementById('keyList').innerHTML = '<p>Nenhuma Key cadastrada.</p>'; return; }
  document.getElementById('keyList').innerHTML = `<table>
    <tr><th>Key</th><th>Tipo</th><th>Rótulo</th><th>Status</th><th>Ações</th></tr>
    ${keys.map((x) => `<tr>
      <td><code>${escapeHtml(x.key)}</code></td><td>${escapeHtml(x.type)}</td><td>${escapeHtml(x.label)}</td><td>${x.active ? 'Ativa' : 'Inativa'}</td>
      <td>
        <button class="small secondary" onclick="copyKey('${escapeHtml(x.key)}')">Copiar</button>
        <button class="small secondary" onclick="toggleKey('${x.id}', ${!x.active})">${x.active ? 'Desativar' : 'Ativar'}</button>
        <button class="small danger" onclick="deleteKey('${x.id}')">Excluir</button>
      </td></tr>`).join('')}
  </table>`;
}

function copyKey(value) {
  navigator.clipboard.writeText(value);
  alert('Key copiada!');
}

async function toggleKey(id, active) {
  await fetch(`/api/keys?id=${encodeURIComponent(id)}`, { method: 'PATCH', headers: apiHeaders(), body: JSON.stringify({ active }) });
  loadKeys();
}

async function deleteKey(id) {
  if (!confirm('Excluir esta Key? Quem estiver usando ela perde o acesso.')) return;
  const res = await fetch(`/api/keys?id=${encodeURIComponent(id)}`, { method: 'DELETE', headers: apiHeaders() });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { alert(data.error || 'Não foi possível excluir.'); return; }
  loadKeys();
}

async function createKey() {
  const msg = document.getElementById('adminMsg');
  msg.textContent = '';
  try {
    const data = await postJson('/api/keys', {
      key: document.getElementById('newKey').value.trim(),
      type: document.getElementById('newType').value,
      label: document.getElementById('newLabel').value.trim(),
    });
    msg.textContent = `Key criada: ${data.key.key} (${data.key.type})`;
    document.getElementById('newLabel').value = '';
    document.getElementById('newKey').value = '';
    loadKeys();
  } catch (e) {
    msg.textContent = e.message;
  }
}

(function init() {
  if (sessionKey && sessionType) enterApp();
})();
