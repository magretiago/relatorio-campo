/* =================================================================
   RELATÓRIO DE SERVIÇO DE CAMPO — app.js
   Cadastro permanente (nomes/grupos) + atividade mensal (status/horas).
   Marcar "Não" 6 meses seguidos move a pessoa automaticamente para
   Inativos (a regra roda no backend, no momento de salvar o mês).
   ================================================================= */

// >>> Cole aqui a URL do seu Apps Script (menu Implantar > App da Web) <<<
const APPS_SCRIPT_URL = "https://script.google.com/macros/s/AKfycbyg6-zWuT_y2uwLvO7_myDBAtOtnPJhXN_Q1j2WUvbM_HjdmNKX0LkUKvmXXLI0lwJk/exec";

const GRUPOS = [
  { key: "Grupo 1 - Sup. de Grupo: Claudinei", cls: "g1" },
  { key: "Grupo 2 - Sup. de Grupo: Leandro", cls: "g2" },
  { key: "Grupo 3 - Sup. de Grupo: Tiago", cls: "g3" },
];

// Migração automática: quem já tinha publicadores cadastrados com os nomes
// antigos dos grupos continua funcionando normalmente — o app traduz na
// hora de carregar, e a próxima vez que "Salvar" for clicado, o nome novo
// já fica gravado na Planilha Google.
const MIGRACAO_NOMES_GRUPO = {
  "Alto da Colina": "Grupo 1 - Sup. de Grupo: Claudinei",
  "Brejinho": "Grupo 2 - Sup. de Grupo: Leandro",
  "Nova Carolina": "Grupo 3 - Sup. de Grupo: Tiago",
};
function migrarNomeGrupo(grupo) {
  return MIGRACAO_NOMES_GRUPO[grupo] || grupo;
}

const STATUS_OPTIONS = ["", "Sim", "Não", "Pion. Aux."];

function uid() {
  return "id-" + Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
}

function currentMonthStr() {
  const d = new Date();
  return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0");
}

// O relatório é sempre preenchido/fechado referente ao mês ANTERIOR
// (ex.: em agosto, até o dia 10, fecha-se os dados de julho). Por isso
// o app abre, por padrão, no mês anterior — não no mês atual.
function mesAnteriorStr() {
  const d = new Date();
  d.setDate(1); // evita problemas de "dia 31" ao voltar um mês
  d.setMonth(d.getMonth() - 1);
  return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0");
}

// ---------------------------------------------------------------
// Estado em memória (um "mês" por vez)
// ---------------------------------------------------------------
let state = {
  cadastro: [],
  publicadores: [],
  pioneirosRegulares: [],
  pioneirosAuxiliares: [],
  assistencia: [],
  fechado: false,
};

let currentMonth = mesAnteriorStr();
let dirty = false;

// ---------------------------------------------------------------
// Rascunho local (evita perder o que foi digitado se a página for
// recarregada ou a sincronização falhar). Guarda também se esse
// rascunho já foi (ou não) enviado com sucesso para a Planilha —
// isso é o que permite recuperar o trabalho não salvo ao recarregar.
// ---------------------------------------------------------------
function localKey(mes) { return "relatorio-campo:" + mes; }
function saveLocal() {
  try { localStorage.setItem(localKey(currentMonth), JSON.stringify({ state, dirty })); } catch (e) {}
}
function loadLocalEnvelope(mes) {
  try { const raw = localStorage.getItem(localKey(mes)); return raw ? JSON.parse(raw) : null; } catch (e) { return null; }
}

// ---------------------------------------------------------------
// Sincronização com Google Sheets (Apps Script)
// ---------------------------------------------------------------
function setSyncStatus(kind, label) {
  const el = document.getElementById("syncStatus");
  const lab = document.getElementById("syncLabel");
  el.className = "sync-status " + kind;
  lab.textContent = label;
}

function backendConfigured() {
  return APPS_SCRIPT_URL && !APPS_SCRIPT_URL.startsWith("COLE_AQUI");
}

async function apiGet(params) {
  const res = await fetch(`${APPS_SCRIPT_URL}?${params}`);
  return res.json();
}
async function apiPost(body) {
  const res = await fetch(APPS_SCRIPT_URL, {
    method: "POST",
    headers: { "Content-Type": "text/plain;charset=utf-8" }, // evita preflight CORS
    body: JSON.stringify(body),
  });
  return res.json();
}

async function fetchMonth(mes) {
  if (!backendConfigured()) { setSyncStatus("err", "Sem conexão configurada"); return null; }
  setSyncStatus("busy", "Carregando…");
  try {
    const json = await apiGet(`action=getMonth&mes=${encodeURIComponent(mes)}`);
    if (!json.ok) throw new Error(json.error || "Erro desconhecido");
    setSyncStatus("ok", "Sincronizado");
    return json.data;
  } catch (err) {
    console.error(err);
    setSyncStatus("err", "Falha ao carregar");
    return null;
  }
}

function limparRegistrosSemNome() {
  // Remove entradas criadas por engano (cadastro sem nome preenchido) antes
  // de sincronizar, para não sujar a planilha com linhas vazias.
  const idsValidos = new Set(state.cadastro.filter((c) => c.Nome.trim() !== "").map((c) => c.Id));
  state.cadastro = state.cadastro.filter((c) => c.Nome.trim() !== "");
  state.publicadores = state.publicadores.filter((p) => idsValidos.has(p.CadastroId));
  state.pioneirosRegulares = state.pioneirosRegulares.filter((p) => idsValidos.has(p.CadastroId));
  state.pioneirosAuxiliares = state.pioneirosAuxiliares.filter(
    (p) => !p.CadastroId || idsValidos.has(p.CadastroId) || (p.NomeLivre && p.NomeLivre.trim() !== "")
  );
}

async function saveMonth(mes) {
  if (!backendConfigured()) { setSyncStatus("err", "Sem conexão configurada"); return false; }
  limparRegistrosSemNome();
  setSyncStatus("busy", "Salvando…");
  try {
    const json = await apiPost({ action: "saveMonth", mes, data: state });
    if (!json.ok) {
      if (json.error === "MES_FECHADO") {
        setSyncStatus("err", "Mês fechado — reabra para editar");
      } else {
        throw new Error(json.error || "Erro desconhecido");
      }
      return false;
    }
    state.cadastro = json.cadastro; // pode ter sido alterado (ex.: alguém virou Inativo)
    setSyncStatus("ok", "Sincronizado");
    dirty = false;
    saveLocal(); // atualiza o rascunho local marcando que já foi sincronizado
    renderAll();
    return true;
  } catch (err) {
    console.error(err);
    setSyncStatus("err", "Falha ao salvar (rascunho local mantido)");
    return false;
  }
}

async function iniciarMes(mes) {
  setSyncStatus("busy", "Iniciando mês…");
  try {
    const json = await apiPost({ action: "iniciarMes", mes });
    if (!json.ok) throw new Error(json.error || "Erro desconhecido");
    setSyncStatus("ok", "Sincronizado");
    return json.data;
  } catch (err) {
    console.error(err);
    setSyncStatus("err", "Falha ao iniciar o mês");
    return null;
  }
}

async function alternarFechado(mes, fechar) {
  setSyncStatus("busy", fechar ? "Fechando mês…" : "Reabrindo mês…");
  try {
    const json = await apiPost({ action: fechar ? "fecharMes" : "reabrirMes", mes });
    if (!json.ok) throw new Error(json.error || "Erro desconhecido");
    state.fechado = fechar;
    setSyncStatus("ok", "Sincronizado");
    renderAll();
  } catch (err) {
    console.error(err);
    setSyncStatus("err", "Falha ao atualizar o mês");
  }
}

// ---------------------------------------------------------------
// Carregar mês
// ---------------------------------------------------------------
async function loadMonth(mes) {
  currentMonth = mes;

  // Se existir um rascunho deste mês que ainda NÃO foi salvo com sucesso na
  // Planilha, restaura ele em vez de buscar do servidor — senão o trabalho
  // digitado (e ainda não sincronizado) seria perdido ao recarregar a página.
  const draftAntesDeBuscar = loadLocalEnvelope(mes);
  if (draftAntesDeBuscar && draftAntesDeBuscar.dirty) {
    state = draftAntesDeBuscar.state;
    dirty = true;
    renderAll();
    setSyncStatus("err", "Rascunho não salvo restaurado — clique em Salvar");
    return;
  }

  const remote = await fetchMonth(mes);
  if (remote) {
    state = {
      cadastro: (remote.cadastro || []).map(normalizeCadastro),
      publicadores: (remote.publicadores || []).map((r) => ({ Id: r.Id, CadastroId: r.CadastroId, Status: r.Status || "", EB: r.EB === undefined ? "" : r.EB, Observacoes: r.Observacoes || "" })),
      pioneirosRegulares: (remote.pioneirosRegulares || []).map((r) => ({ Id: r.Id, CadastroId: r.CadastroId, Horas: r.Horas === undefined ? "" : r.Horas, CreditoHoras: r.CreditoHoras === undefined ? "" : r.CreditoHoras, EB: r.EB === undefined ? "" : r.EB, Observacoes: r.Observacoes || "" })),
      pioneirosAuxiliares: (remote.pioneirosAuxiliares || []).map((r) => ({ Id: r.Id, CadastroId: r.CadastroId || "", NomeLivre: r.NomeLivre || "", Horas: r.Horas === undefined ? "" : r.Horas, CreditoHoras: r.CreditoHoras === undefined ? "" : r.CreditoHoras, EB: r.EB === undefined ? "" : r.EB, Observacoes: r.Observacoes || "" })),
      assistencia: (remote.assistencia || []).map((r) => ({ Id: r.Id, Data: r.Data || "", Total: r.Total === undefined ? "" : r.Total })),
      fechado: !!remote.fechado,
    };
    dirty = false;
  } else {
    const draft = loadLocalEnvelope(mes);
    state = (draft && draft.state) || { cadastro: [], publicadores: [], pioneirosRegulares: [], pioneirosAuxiliares: [], assistencia: [], fechado: false };
    dirty = !!(draft && draft.dirty);
  }
  renderAll();
}

// Se o Google Sheets converter uma data (Nascimento/Batismo) por conta
// própria, ela chega aqui como algo do tipo "1990-05-12T00:00:00.000Z" em
// vez de "1990-05-12" — e o campo <input type="date"> da tela rejeita
// esse formato silenciosamente, aparecendo em branco mesmo com o dado
// salvo na planilha. Isso extrai só a parte "AAAA-MM-DD" que o campo entende.
function normalizarDataCurta(valor) {
  if (!valor) return "";
  const m = String(valor).match(/^(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : "";
}

function normalizeCadastro(r) {
  return {
    Id: String(r.Id),
    Nome: r.Nome || "",
    Tipo: r.Tipo || "Publicador",
    Grupo: migrarNomeGrupo(r.Grupo || ""),
    Ativo: r.Ativo !== false,
    IrregularStreak: Number(r.IrregularStreak) || 0,
    MotivoInativo: r.MotivoInativo || "",
    InativoDesde: r.InativoDesde || "",
    DataNascimento: normalizarDataCurta(r.DataNascimento),
    DataBatismo: normalizarDataCurta(r.DataBatismo),
    Sexo: r.Sexo || "",
    Ovelhas: r.Ovelhas || "",
    Cargo: r.Cargo || "",
    TelefonePublicador: r.TelefonePublicador || "",
    ContatoEmergenciaNome: r.ContatoEmergenciaNome || "",
    ContatoEmergenciaTelefone: r.ContatoEmergenciaTelefone || "",
    ContatoEmergenciaParentesco: r.ContatoEmergenciaParentesco || "",
    ContatoEmergenciaObs: r.ContatoEmergenciaObs || "",
  };
}

// ---------------------------------------------------------------
// Helpers de cadastro / linhas mensais
// ---------------------------------------------------------------
function cadastroById(id) { return state.cadastro.find((c) => c.Id === id); }

function ensureRow(list, cadastroId, factory) {
  let row = list.find((r) => r.CadastroId === cadastroId);
  if (!row) {
    row = factory();
    list.push(row);
  }
  return row;
}

function ativosPorTipo(tipo) { return state.cadastro.filter((c) => c.Tipo === tipo && c.Ativo); }

function irregularesAuto() {
  return state.publicadores
    .filter((p) => p.Status === "Não")
    .map((p) => ({ ...p, cadastro: cadastroById(p.CadastroId) }))
    .filter((p) => p.cadastro);
}
function pionAuxAuto() {
  return state.publicadores
    .filter((p) => p.Status === "Pion. Aux.")
    .map((p) => ({ ...p, cadastro: cadastroById(p.CadastroId) }))
    .filter((p) => p.cadastro);
}
function relatoriosPublicadoresCount() { return state.publicadores.filter((p) => p.Status === "Sim").length; }
function sumEB(list) { return list.reduce((s, x) => s + (Number(x.EB) || 0), 0); }
// "Horas" aqui já é o total (trabalhadas + crédito) — é essa soma que conta
// para o requisito de pioneiro. Onde precisar dos dois separados (PDF
// consolidado, ficha S-21), usa Horas e CreditoHoras diretamente.
function sumHoras(list) { return list.reduce((s, x) => s + (Number(x.Horas) || 0) + (Number(x.CreditoHoras) || 0), 0); }

const LIMITE_HORAS_COM_CREDITO = 55;
function excedeLimiteComCredito(horas, credito) {
  const h = Number(horas) || 0;
  const c = Number(credito) || 0;
  return c > 0 && (h + c) > LIMITE_HORAS_COM_CREDITO;
}
function mapCampoPioneiro(field) {
  if (field === "horas") return "Horas";
  if (field === "creditoHoras") return "CreditoHoras";
  if (field === "eb") return "EB";
  if (field === "nomeLivre") return "NomeLivre";
  if (field === "observacoes") return "Observacoes";
  return field;
}

// Atualiza só o aviso visual de limite excedido na própria linha, sem
// redesenhar a tabela inteira (evita perder o foco/cursor durante a digitação).
function atualizarAvisoLimiteNaLinha(tr, horas, credito) {
  const tdCredito = tr.querySelector('[data-field="creditoHoras"]')?.closest("td");
  if (!tdCredito) return;
  const avisoExistente = tdCredito.querySelector(".aviso-limite");
  if (avisoExistente) avisoExistente.remove();
  const excedeu = excedeLimiteComCredito(horas, credito);
  tr.classList.toggle("status-nao", excedeu);
  if (excedeu) {
    const div = document.createElement("div");
    div.className = "empty-hint aviso-limite";
    div.style.padding = "2px 0 0";
    div.style.color = "#9c2020";
    div.textContent = `⚠ acima de ${LIMITE_HORAS_COM_CREDITO}h com crédito`;
    tdCredito.appendChild(div);
  }
}

// ---------------------------------------------------------------
// Render
// ---------------------------------------------------------------
function statusClass(status) {
  if (status === "Sim") return "status-sim";
  if (status === "Não") return "status-nao";
  if (status === "Pion. Aux.") return "status-aux";
  return "";
}
function statusSelectClass(status) {
  if (status === "Sim") return "v-sim";
  if (status === "Não") return "v-nao";
  if (status === "Pion. Aux.") return "v-aux";
  return "";
}
function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function renderBanners() {
  document.getElementById("mesFechadoAviso").style.display = state.fechado ? "flex" : "none";
  document.getElementById("app").classList.toggle("locked", state.fechado);

  const semDados = state.publicadores.length === 0 && ativosPorTipo("Publicador").length > 0;
  document.getElementById("mesNaoIniciadoAviso").style.display = !state.fechado && semDados ? "flex" : "none";

  const btn = document.getElementById("btnFecharReabrir");
  const temDados = state.publicadores.length > 0 || state.pioneirosRegulares.length > 0;
  btn.style.display = temDados ? "inline-block" : "none";
  btn.textContent = state.fechado ? "Reabrir mês" : "Fechar mês";
}

function renderGrupos() {
  const container = document.getElementById("gruposContainer");
  container.innerHTML = "";
  GRUPOS.forEach((g) => {
    const pessoas = ativosPorTipo("Publicador").filter((c) => c.Grupo === g.key);
    const card = document.createElement("div");
    card.className = "group-card " + g.cls;
    const linhas = pessoas.map((c) => ensureRow(state.publicadores, c.Id, () => ({ Id: uid(), CadastroId: c.Id, Status: "", EB: "", Observacoes: "" })));
    const simCount = linhas.filter((r) => r.Status === "Sim").length;
    card.innerHTML = `
      <div class="group-head"><span>${g.key}</span><span class="count">${simCount} de ${pessoas.length} · Sim</span></div>
      <table>
        <thead><tr><th>Nome</th><th class="col-status">Status (H)</th><th class="col-narrow">EB</th><th>Obs.</th><th class="col-btn"></th></tr></thead>
        <tbody data-grupo="${g.key}"></tbody>
      </table>
      <div class="add-row"><button class="btn" data-add-grupo="${g.key}">+ Adicionar publicador</button></div>
    `;
    container.appendChild(card);
    const tbody = card.querySelector("tbody");
    pessoas.forEach((c) => {
      const row = linhas.find((r) => r.CadastroId === c.Id);
      tbody.appendChild(renderPublicadorRow(c, row));
    });
  });
}

function renderPublicadorRow(cadastro, row) {
  const tr = document.createElement("tr");
  tr.className = statusClass(row.Status);
  tr.dataset.cadastroId = cadastro.Id;
  tr.innerHTML = `
    <td><input type="text" value="${escapeHtml(cadastro.Nome)}" data-field="nome-cadastro" placeholder="Nome" /></td>
    <td>
      <select class="status-select ${statusSelectClass(row.Status)}" data-field="status">
        ${STATUS_OPTIONS.map((o) => `<option value="${o}" ${o === row.Status ? "selected" : ""}>${o || "—"}</option>`).join("")}
      </select>
    </td>
    <td><input type="number" min="0" value="${row.EB === "" ? "" : row.EB}" data-field="eb" /></td>
    <td><input type="text" value="${escapeHtml(row.Observacoes || "")}" data-field="observacoes" placeholder="Obs." /></td>
    <td><button class="icon-btn warn" data-inativar="${cadastro.Id}" title="Marcar inativo manualmente">🕒</button></td>
  `;
  return tr;
}

function renderPioneirosRegulares() {
  const tbody = document.getElementById("tbody-pioneirosRegulares");
  const pessoas = ativosPorTipo("PioneiroRegular");
  tbody.innerHTML = "";
  if (pessoas.length === 0) {
    tbody.innerHTML = `<tr><td colspan="6" class="empty-hint">Nenhum pioneiro regular cadastrado ainda.</td></tr>`;
  }
  pessoas.forEach((c) => {
    const row = ensureRow(state.pioneirosRegulares, c.Id, () => ({ Id: uid(), CadastroId: c.Id, Horas: "", CreditoHoras: "", EB: "", Observacoes: "" }));
    const tr = document.createElement("tr");
    tr.dataset.cadastroId = c.Id;
    const excedeu = excedeLimiteComCredito(row.Horas, row.CreditoHoras);
    tr.innerHTML = `
      <td><input type="text" value="${escapeHtml(c.Nome)}" data-field="nome-cadastro" placeholder="Nome" /></td>
      <td><input type="number" min="0" value="${row.Horas === "" ? "" : row.Horas}" data-field="horas" /></td>
      <td><input type="number" min="0" value="${row.CreditoHoras === "" ? "" : row.CreditoHoras}" data-field="creditoHoras" title="Crédito de horas (soma com Horas, mas o total não pode passar de 55h quando há crédito)" /></td>
      <td><input type="number" min="0" value="${row.EB === "" ? "" : row.EB}" data-field="eb" /></td>
      <td><input type="text" value="${escapeHtml(row.Observacoes || "")}" data-field="observacoes" placeholder="Obs." /></td>
      <td><button class="icon-btn warn" data-inativar="${c.Id}" title="Marcar inativo manualmente">🕒</button></td>
    `;
    if (excedeu) {
      tr.classList.add("status-nao");
      const tdCredito = tr.children[2];
      tdCredito.innerHTML += `<div class="empty-hint" style="padding:2px 0 0; color:#9c2020;">⚠ acima de ${LIMITE_HORAS_COM_CREDITO}h com crédito</div>`;
    }
    tbody.appendChild(tr);
  });
  document.getElementById("count-pr").textContent = pessoas.length + " no total";
}

function renderPioneirosAuxiliares() {
  const tbody = document.getElementById("tbody-pioneirosAuxiliares");
  const auto = pionAuxAuto();
  const manual = state.pioneirosAuxiliares.filter((p) => !p.CadastroId);
  tbody.innerHTML = "";
  if (auto.length === 0 && manual.length === 0) {
    tbody.innerHTML = `<tr><td colspan="6" class="empty-hint">Nenhum pioneiro auxiliar neste mês.</td></tr>`;
  }
  auto.forEach((p) => {
    const extra = ensureRow(state.pioneirosAuxiliares, p.CadastroId, () => ({ Id: uid(), CadastroId: p.CadastroId, NomeLivre: "", Horas: "", CreditoHoras: "", EB: "", Observacoes: "" }));
    const tr = document.createElement("tr");
    tr.dataset.autoCadastroId = p.CadastroId;
    // O limite de 55h com crédito só vale para Pioneiros Regulares — aqui não há aviso.
    tr.innerHTML = `
      <td>${escapeHtml(p.cadastro.Nome)} <span class="badge-auto">auto · Publicadores</span></td>
      <td><input type="number" min="0" value="${extra.Horas === "" ? "" : extra.Horas}" data-field="horas" /></td>
      <td><input type="number" min="0" value="${extra.CreditoHoras === "" ? "" : extra.CreditoHoras}" data-field="creditoHoras" title="Crédito de horas" /></td>
      <td><input type="number" min="0" value="${p.EB === "" ? "" : p.EB}" data-field="eb-publicador" /></td>
      <td><input type="text" value="${escapeHtml(extra.Observacoes || "")}" data-field="observacoes" placeholder="Obs." /></td>
      <td></td>
    `;
    tbody.appendChild(tr);
  });
  manual.forEach((p) => {
    const tr = document.createElement("tr");
    tr.dataset.id = p.Id;
    tr.innerHTML = `
      <td><input type="text" value="${escapeHtml(p.NomeLivre)}" data-field="nomeLivre" placeholder="Nome" /></td>
      <td><input type="number" min="0" value="${p.Horas === "" ? "" : p.Horas}" data-field="horas" /></td>
      <td><input type="number" min="0" value="${p.CreditoHoras === "" ? "" : p.CreditoHoras}" data-field="creditoHoras" title="Crédito de horas" /></td>
      <td><input type="number" min="0" value="${p.EB === "" ? "" : p.EB}" data-field="eb" /></td>
      <td><input type="text" value="${escapeHtml(p.Observacoes || "")}" data-field="observacoes" placeholder="Obs." /></td>
      <td><button class="icon-btn" data-remove="pioneirosAuxiliares" title="Remover">✕</button></td>
    `;
    tbody.appendChild(tr);
  });
  document.getElementById("count-pa").textContent = (auto.length + manual.length) + " no total";
}

function renderIrregularesAuto() {
  const tbody = document.getElementById("tbody-irregularesAuto");
  const list = irregularesAuto();
  tbody.innerHTML = list.length
    ? list.map((p) => `<tr><td>${escapeHtml(p.cadastro.Nome)} <span class="badge-auto">auto</span></td><td>${escapeHtml(p.cadastro.Grupo)}</td><td>${p.cadastro.IrregularStreak}</td></tr>`).join("")
    : `<tr><td colspan="3" class="empty-hint">Nenhum publicador marcado como "Não" neste mês.</td></tr>`;
}

function renderInativos() {
  const tbody = document.getElementById("tbody-inativos");
  const list = state.cadastro.filter((c) => !c.Ativo);
  tbody.innerHTML = list.length
    ? list.map((c) => `
        <tr data-cadastro-id="${c.Id}">
          <td>${escapeHtml(c.Nome)}</td>
          <td>${c.Tipo === "Publicador" ? escapeHtml(c.Grupo) : "Pioneiro Regular"}</td>
          <td>${escapeHtml(c.MotivoInativo || "Manual")}</td>
          <td>${escapeHtml(c.InativoDesde || "—")}</td>
          <td><button class="icon-btn" data-reativar="${c.Id}" title="Reativar">↩︎</button></td>
        </tr>`).join("")
    : `<tr><td colspan="5" class="empty-hint">Nenhum inativo por aqui.</td></tr>`;
}

function renderSimpleTable(tbodyId, list, key, fields) {
  const tbody = document.getElementById(tbodyId);
  tbody.innerHTML = "";
  if (list.length === 0) {
    tbody.innerHTML = `<tr><td colspan="${fields.length + 1}" class="empty-hint">Nenhum registro ainda.</td></tr>`;
    return;
  }
  list.forEach((item) => {
    const tr = document.createElement("tr");
    tr.dataset.id = item.Id;
    const cells = fields.map((f) => {
      if (f.type === "select") {
        return `<td><select data-field="${f.key}">${f.options.map((o) => `<option value="${o}" ${o === item[f.key] ? "selected" : ""}>${o}</option>`).join("")}</select></td>`;
      }
      return `<td><input type="${f.type}" value="${item[f.key] === undefined ? "" : escapeHtml(String(item[f.key]))}" data-field="${f.key}" /></td>`;
    }).join("");
    tr.innerHTML = cells + `<td><button class="icon-btn" data-remove="${key}" title="Remover">✕</button></td>`;
    tbody.appendChild(tr);
  });
}

function classificarReuniao(dataStr) {
  if (!dataStr) return "";
  const d = new Date(dataStr + "T00:00:00");
  const dia = d.getDay(); // 0=domingo ... 6=sábado
  return (dia === 0 || dia === 6) ? "Fim de Semana" : "Meio de Semana";
}

function renderAssistencia() {
  const tbody = document.getElementById("tbody-assistencia");
  tbody.innerHTML = "";
  if (state.assistencia.length === 0) {
    tbody.innerHTML = `<tr><td colspan="4" class="empty-hint">Nenhum registro ainda.</td></tr>`;
  }
  state.assistencia.forEach((item) => {
    const tr = document.createElement("tr");
    tr.dataset.id = item.Id;
    const tipo = classificarReuniao(item.Data);
    tr.innerHTML = `
      <td><input type="date" value="${item.Data || ""}" data-field="Data" /></td>
      <td>${tipo ? `<span class="badge-auto">${tipo}</span>` : `<span class="empty-hint" style="padding:0;">informe a data</span>`}</td>
      <td><input type="number" min="0" value="${item.Total === "" ? "" : item.Total}" data-field="Total" /></td>
      <td><button class="icon-btn" data-remove="assistencia" title="Remover">✕</button></td>
    `;
    tbody.appendChild(tr);
  });

  const classificados = state.assistencia.map((a) => ({ ...a, _tipo: classificarReuniao(a.Data) }));
  const meio = classificados.filter((a) => a._tipo === "Meio de Semana");
  const fds = classificados.filter((a) => a._tipo === "Fim de Semana");
  const avg = (arr) => (arr.length ? arr.reduce((s, a) => s + (Number(a.Total) || 0), 0) / arr.length : 0);
  const sum = (arr) => arr.reduce((s, a) => s + (Number(a.Total) || 0), 0);
  const cards = [
    { label: "Meio de Semana", value: meio.length, sub: `Média ${avg(meio).toFixed(1)} · Total ${sum(meio)}` },
    { label: "Fim de Semana", value: fds.length, sub: `Média ${avg(fds).toFixed(1)} · Total ${sum(fds)}` },
  ];
  document.getElementById("assistenciaResumo").innerHTML = cards.map(cardHtml).join("");
}

function cardHtml(c) {
  const idAttr = c.extraId ? ` id="${c.extraId}"` : "";
  return `<div class="summary-card"><div class="label">${c.label}</div><div class="value"${idAttr}>${c.value}</div><div class="sub">${c.sub || ""}</div></div>`;
}

function auxAllCombined() {
  const auto = pionAuxAuto().map((p) => {
    const extra = state.pioneirosAuxiliares.find((x) => x.CadastroId === p.CadastroId);
    return { Horas: extra ? extra.Horas : "", CreditoHoras: extra ? extra.CreditoHoras : "", EB: p.EB };
  });
  const manual = state.pioneirosAuxiliares.filter((x) => !x.CadastroId);
  return [...auto, ...manual];
}

// ---------------------------------------------------------------
// "Publicadores ativos" (Resumo) — quem relatou (Publicador ou
// Pioneiro Regular) em qualquer um dos últimos 6 meses, contando a
// partir do mês que está sendo visualizado na tela. Uma mesma pessoa
// nunca é contada duas vezes (ex.: publicador que fez Pion. Aux. num
// desses meses conta uma única vez).
// ---------------------------------------------------------------
function ultimosSeisMeses(mesReferencia) {
  const meses = [];
  let [ano, mes] = mesReferencia.split("-").map(Number);
  for (let i = 0; i < 6; i++) {
    meses.push(`${ano}-${String(mes).padStart(2, "0")}`);
    mes--;
    if (mes === 0) { mes = 12; ano--; }
  }
  return meses;
}

async function calcularAtivosUltimos6Meses(mesReferencia) {
  const meses = ultimosSeisMeses(mesReferencia);
  const idsAtivos = new Set();

  const processarDados = (publicadores, pioneirosRegulares) => {
    (publicadores || []).forEach((p) => { if (p.Status) idsAtivos.add(p.CadastroId); });
    (pioneirosRegulares || []).forEach((p) => { if (p.Horas !== "" || p.CreditoHoras !== "") idsAtivos.add(p.CadastroId); });
  };

  for (const mes of meses) {
    if (mes === currentMonth) {
      processarDados(state.publicadores, state.pioneirosRegulares);
      continue;
    }
    const d = await fetchMonth(mes);
    if (d) processarDados(d.publicadores, d.pioneirosRegulares);
  }

  return idsAtivos.size;
}

async function atualizarCardAtivos6Meses() {
  const mesRef = currentMonth;
  const total = await calcularAtivosUltimos6Meses(mesRef);
  if (mesRef !== currentMonth) return; // o usuário já trocou de mês nesse meio-tempo
  const valorEl = document.getElementById("valorAtivos6Meses");
  if (valorEl) valorEl.textContent = total;
}

function renderResumoAssistencia() {
  const el = document.getElementById("resumoAssistencia");
  if (!el) return;
  const classificadas = state.assistencia.map((a) => ({ ...a, _tipo: classificarReuniao(a.Data) }));
  const meio = classificadas.filter((a) => a._tipo === "Meio de Semana");
  const fds = classificadas.filter((a) => a._tipo === "Fim de Semana");
  const avg = (arr) => (arr.length ? arr.reduce((s, a) => s + (Number(a.Total) || 0), 0) / arr.length : 0);
  el.innerHTML = [
    cardHtml({ label: "Média Meio de Semana", value: avg(meio).toFixed(1), sub: `${meio.length} reunião(ões)` }),
    cardHtml({ label: "Média Fim de Semana", value: avg(fds).toFixed(1), sub: `${fds.length} reunião(ões)` }),
  ].join("");
}

function renderResumo() {
  document.getElementById("resumoPublicadores").innerHTML = [
    cardHtml({ label: "Ativos (últimos 6 meses)", value: "…", sub: "calculando…", extraId: "valorAtivos6Meses" }),
    cardHtml({ label: "Relatórios (Sim)", value: relatoriosPublicadoresCount() }),
    cardHtml({ label: "Estudos bíblicos", value: sumEB(state.publicadores) }),
    cardHtml({ label: "Irregulares (Não)", value: irregularesAuto().length }),
  ].join("");
  atualizarCardAtivos6Meses();

  document.getElementById("resumoPioneirosRegulares").innerHTML = [
    cardHtml({ label: "Relatórios", value: ativosPorTipo("PioneiroRegular").length }),
    cardHtml({ label: "Horas", value: sumHoras(state.pioneirosRegulares) }),
    cardHtml({ label: "Estudos bíblicos", value: sumEB(state.pioneirosRegulares) }),
  ].join("");

  const auxAll = auxAllCombined();
  document.getElementById("resumoPioneirosAuxiliares").innerHTML = [
    cardHtml({ label: "Relatórios", value: auxAll.length }),
    cardHtml({ label: "Horas", value: sumHoras(auxAll) }),
    cardHtml({ label: "Estudos bíblicos", value: sumEB(auxAll) }),
  ].join("");

  renderResumoAssistencia();
}

function applyLockToDom() {
  const seletor = "#gruposContainer input, #gruposContainer select, #gruposContainer button, " +
    "#panel-pioneiros input, #panel-pioneiros select, #panel-pioneiros button, " +
    "#panel-irregulares button[data-reativar], " +
    "#panel-assistencia input, #panel-assistencia select, #panel-assistencia button";
  document.querySelectorAll(seletor).forEach((el) => { el.disabled = state.fechado; });
}

function renderDadosPessoais() {
  const tbody = document.getElementById("tbody-dadosPessoais");
  if (!tbody) return;
  const pessoas = state.cadastro.filter((c) => c.Nome && c.Nome.trim() !== "");
  if (pessoas.length === 0) {
    tbody.innerHTML = `<tr><td colspan="6" class="empty-hint">Nenhum publicador cadastrado ainda.</td></tr>`;
    return;
  }
  tbody.innerHTML = pessoas.map((c) => `
    <tr data-cadastro-id="${c.Id}">
      <td>${escapeHtml(c.Nome)}${c.Ativo ? "" : ' <span class="badge-auto">inativo</span>'}</td>
      <td><input type="date" value="${c.DataNascimento || ""}" data-field="DataNascimento" /></td>
      <td><input type="date" value="${c.DataBatismo || ""}" data-field="DataBatismo" /></td>
      <td><select data-field="Sexo">
        <option value="" ${!c.Sexo ? "selected" : ""}>—</option>
        <option value="Masculino" ${c.Sexo === "Masculino" ? "selected" : ""}>Masculino</option>
        <option value="Feminino" ${c.Sexo === "Feminino" ? "selected" : ""}>Feminino</option>
      </select></td>
      <td><select data-field="Ovelhas">
        <option value="" ${!c.Ovelhas ? "selected" : ""}>—</option>
        <option value="Outras ovelhas" ${c.Ovelhas === "Outras ovelhas" ? "selected" : ""}>Outras ovelhas</option>
        <option value="Ungido" ${c.Ovelhas === "Ungido" ? "selected" : ""}>Ungido</option>
      </select></td>
      <td><select data-field="Cargo">
        <option value="" ${!c.Cargo ? "selected" : ""}>—</option>
        <option value="Ancião" ${c.Cargo === "Ancião" ? "selected" : ""}>Ancião</option>
        <option value="Servo ministerial" ${c.Cargo === "Servo ministerial" ? "selected" : ""}>Servo ministerial</option>
        <option value="Pioneiro especial" ${c.Cargo === "Pioneiro especial" ? "selected" : ""}>Pioneiro especial</option>
        <option value="Missionário em campo" ${c.Cargo === "Missionário em campo" ? "selected" : ""}>Missionário em campo</option>
      </select></td>
    </tr>
  `).join("");
}

function renderContatosEmergencia() {
  const tbody = document.getElementById("tbody-contatosEmergencia");
  if (!tbody) return;
  const pessoas = state.cadastro.filter((c) => c.Nome && c.Nome.trim() !== "");
  if (pessoas.length === 0) {
    tbody.innerHTML = `<tr><td colspan="6" class="empty-hint">Nenhum publicador cadastrado ainda.</td></tr>`;
    return;
  }
  const PARENTESCOS = ["Cônjuge", "Pai/Mãe", "Filho(a)", "Irmão(ã)", "Outro"];
  tbody.innerHTML = pessoas.map((c) => `
    <tr data-cadastro-id="${c.Id}">
      <td>${escapeHtml(c.Nome)}${c.Ativo ? "" : ' <span class="badge-auto">inativo</span>'}</td>
      <td><input type="tel" value="${escapeHtml(c.TelefonePublicador || "")}" data-field="TelefonePublicador" placeholder="(00) 00000-0000" /></td>
      <td><input type="text" value="${escapeHtml(c.ContatoEmergenciaNome || "")}" data-field="ContatoEmergenciaNome" placeholder="Nome" /></td>
      <td><input type="tel" value="${escapeHtml(c.ContatoEmergenciaTelefone || "")}" data-field="ContatoEmergenciaTelefone" placeholder="(00) 00000-0000" /></td>
      <td><select data-field="ContatoEmergenciaParentesco">
        <option value="" ${!c.ContatoEmergenciaParentesco ? "selected" : ""}>—</option>
        ${PARENTESCOS.map((p) => `<option value="${p}" ${c.ContatoEmergenciaParentesco === p ? "selected" : ""}>${p}</option>`).join("")}
      </select></td>
      <td><input type="text" value="${escapeHtml(c.ContatoEmergenciaObs || "")}" data-field="ContatoEmergenciaObs" placeholder="Ex.: alergia, condição de saúde…" /></td>
    </tr>
  `).join("");
}

function renderAll() {
  document.getElementById("monthPicker").value = currentMonth;
  renderBanners();
  renderGrupos();
  renderPioneirosRegulares();
  renderPioneirosAuxiliares();
  renderInativos();
  renderIrregularesAuto();
  renderAssistencia();
  renderResumo();
  renderDadosPessoais();
  renderContatosEmergencia();
  renderSeletorPessoaFicha();
  applyLockToDom();
}

// ---------------------------------------------------------------
// Eventos
// ---------------------------------------------------------------
document.addEventListener("input", (e) => {
  const tr = e.target.closest("tr");
  if (!tr) return;
  const field = e.target.dataset.field;
  if (!field) return;

  // Dados Pessoais / Contatos de Emergência não são informação mensal —
  // continuam editáveis mesmo com o mês atual fechado, e não interferem
  // na trava dos dados do mês.
  if ((tr.closest("#tbody-dadosPessoais") || tr.closest("#tbody-contatosEmergencia")) && tr.dataset.cadastroId) {
    const c = cadastroById(tr.dataset.cadastroId);
    if (c) { c[field] = e.target.value; markDirty(); }
    return;
  }

  if (state.fechado) return;

  // Nome de alguém do cadastro (Publicadores ou Pioneiros Regulares)
  if (field === "nome-cadastro" && tr.dataset.cadastroId) {
    const c = cadastroById(tr.dataset.cadastroId);
    if (c) { c.Nome = e.target.value; renderDadosPessoais(); markDirty(); }
    return;
  }

  // Linha automática de Pioneiros Auxiliares (publicador marcado "Pion. Aux.")
  if (tr.dataset.autoCadastroId) {
    const cadastroId = tr.dataset.autoCadastroId;
    if (field === "eb-publicador") {
      const pub = state.publicadores.find((p) => p.CadastroId === cadastroId);
      if (pub) pub.EB = e.target.value;
    } else {
      const extra = ensureRow(state.pioneirosAuxiliares, cadastroId, () => ({ Id: uid(), CadastroId: cadastroId, NomeLivre: "", Horas: "", CreditoHoras: "", EB: "", Observacoes: "" }));
      extra[mapCampoPioneiro(field)] = e.target.value;
      // Limite de 55h com crédito não se aplica a Pioneiros Auxiliares.
    }
    renderResumo();
    markDirty();
    return;
  }

  // Linha de publicador (status/EB/observações) — ligada por CadastroId
  if (tr.dataset.cadastroId && tr.closest("#gruposContainer")) {
    const row = state.publicadores.find((p) => p.CadastroId === tr.dataset.cadastroId);
    if (row) {
      const key = field === "status" ? "Status" : field === "observacoes" ? "Observacoes" : "EB";
      row[key] = e.target.value;
      if (field === "status") {
        tr.className = statusClass(row.Status);
        e.target.className = "status-select " + statusSelectClass(row.Status);
        renderPioneirosAuxiliares();
        renderIrregularesAuto();
      }
      renderResumo();
      markDirty();
    }
    return;
  }

  // Linha de pioneiro regular (horas/crédito/EB) — ligada por CadastroId
  if (tr.dataset.cadastroId && tr.closest("#tbody-pioneirosRegulares")) {
    const row = state.pioneirosRegulares.find((p) => p.CadastroId === tr.dataset.cadastroId);
    if (row) {
      row[mapCampoPioneiro(field)] = e.target.value;
      if (field === "horas" || field === "creditoHoras") atualizarAvisoLimiteNaLinha(tr, row.Horas, row.CreditoHoras);
      renderResumo();
      markDirty();
    }
    return;
  }

  // Linhas simples por Id (auxiliares avulsos, inativos*, assistência)
  const id = tr.dataset.id;
  if (id) {
    for (const col of ["pioneirosAuxiliares", "assistencia"]) {
      const item = state[col].find((x) => x.Id === id);
      if (item) {
        const key = col === "pioneirosAuxiliares" ? mapCampoPioneiro(field) : field;
        item[key] = e.target.value;
        if (col === "assistencia") renderAssistencia();
        if (col === "pioneirosAuxiliares") {
          // Limite de 55h com crédito não se aplica a Pioneiros Auxiliares.
          renderResumo();
        }
        markDirty();
        return;
      }
    }
  }
});

// ---------------------------------------------------------------
// Menu principal (Home / Congregação / Estatísticas / Banco de Dados)
// e os submenus de abas dentro de cada um.
// ---------------------------------------------------------------
const GRUPO_DO_TAB = {
  resumo: "home",
  publicadores: "congregacao", pioneiros: "congregacao", irregulares: "congregacao",
  assistencia: "congregacao", fichas: "congregacao",
  analise: "estatisticas", estatisticas: "estatisticas",
  dadospessoais: "bancodados", contatosemergencia: "bancodados",
};
const PRIMEIRA_ABA_DO_GRUPO = { congregacao: "publicadores", estatisticas: "analise", bancodados: "dadospessoais" };
const ultimaAbaPorGrupo = { ...PRIMEIRA_ABA_DO_GRUPO };

function ativarTab(tabId) {
  document.querySelectorAll(".tab-btn").forEach((b) => b.classList.remove("active"));
  document.querySelectorAll(".panel").forEach((p) => p.classList.remove("active"));
  document.querySelector(`.tab-btn[data-tab="${tabId}"]`)?.classList.add("active");
  document.getElementById("panel-" + tabId)?.classList.add("active");

  const grupo = GRUPO_DO_TAB[tabId];
  document.querySelectorAll(".menu-item").forEach((b) => b.classList.remove("active"));
  document.querySelector(`.menu-item[data-menu="${grupo}"]`)?.classList.add("active");

  if (grupo && grupo !== "home") {
    ultimaAbaPorGrupo[grupo] = tabId;
    document.querySelectorAll(".tabs[data-submenu]").forEach((el) => { el.style.display = "none"; });
    const submenuEl = document.getElementById("tabs-" + grupo);
    if (submenuEl) submenuEl.style.display = "flex";
  } else {
    document.querySelectorAll(".tabs[data-submenu]").forEach((el) => { el.style.display = "none"; });
  }

  if (tabId === "analise") {
    carregarAnalise().catch((err) => {
      console.error(err);
      document.getElementById("analiseStatus").textContent = "Erro ao carregar análise: " + err.message;
    });
  }
  if (tabId === "resumo") {
    renderResumo(); // garante que reflita qualquer alteração feita em outras abas
  }
  if (tabId === "estatisticas") {
    carregarEstatisticas().catch((err) => {
      console.error(err);
      document.getElementById("estatisticasStatus").textContent = "Erro ao carregar estatísticas: " + err.message;
    });
  }
}

function ativarMenu(grupo) {
  if (grupo === "home") {
    ativarTab("resumo");
    return;
  }
  ativarTab(ultimaAbaPorGrupo[grupo] || PRIMEIRA_ABA_DO_GRUPO[grupo]);
}

document.addEventListener("click", async (e) => {
  const addGrupo = e.target.dataset && e.target.dataset.addGrupo;
  if (addGrupo && !state.fechado) {
    const novo = { Id: uid(), Nome: "", Tipo: "Publicador", Grupo: addGrupo, Ativo: true, IrregularStreak: 0, MotivoInativo: "", InativoDesde: "", DataNascimento: "", DataBatismo: "", Sexo: "", Ovelhas: "", Cargo: "" };
    state.cadastro.push(novo);
    state.publicadores.push({ Id: uid(), CadastroId: novo.Id, Status: "", EB: "", Observacoes: "" });
    renderGrupos();
    renderDadosPessoais();
    markDirty();
    return;
  }

  const addCadastroTipo = e.target.dataset && e.target.dataset.addCadastro;
  if (addCadastroTipo && !state.fechado) {
    const novo = { Id: uid(), Nome: "", Tipo: addCadastroTipo, Grupo: "", Ativo: true, IrregularStreak: 0, MotivoInativo: "", InativoDesde: "", DataNascimento: "", DataBatismo: "", Sexo: "", Ovelhas: "", Cargo: "" };
    state.cadastro.push(novo);
    state.pioneirosRegulares.push({ Id: uid(), CadastroId: novo.Id, Horas: "", CreditoHoras: "", EB: "", Observacoes: "" });
    renderPioneirosRegulares();
    renderDadosPessoais();
    markDirty();
    return;
  }

  const addKey = e.target.dataset && e.target.dataset.add;
  if (addKey && !state.fechado) {
    if (addKey === "pioneirosAuxiliaresManual") state.pioneirosAuxiliares.push({ Id: uid(), CadastroId: "", NomeLivre: "", Horas: "", CreditoHoras: "", EB: "", Observacoes: "" });
    if (addKey === "assistencia") state.assistencia.push({ Id: uid(), Data: "", Total: "" });
    renderAll();
    markDirty();
    return;
  }

  const removeKey = e.target.dataset && e.target.dataset.remove;
  if (removeKey && !state.fechado) {
    const tr = e.target.closest("tr");
    const id = tr.dataset.id;
    state[removeKey] = state[removeKey].filter((x) => x.Id !== id);
    renderAll();
    markDirty();
    return;
  }

  const inativarId = e.target.dataset && e.target.dataset.inativar;
  if (inativarId && !state.fechado) {
    const c = cadastroById(inativarId);
    if (c && confirm(`Marcar "${c.Nome || "esta pessoa"}" como inativo(a)?`)) {
      c.Ativo = false;
      c.MotivoInativo = "Manual";
      c.InativoDesde = currentMonth;
      c.IrregularStreak = 0;
      renderAll();
      markDirty();
    }
    return;
  }

  const reativarId = e.target.dataset && e.target.dataset.reativar;
  if (reativarId) {
    const c = cadastroById(reativarId);
    if (c) {
      c.Ativo = true;
      c.MotivoInativo = "";
      c.InativoDesde = "";
      c.IrregularStreak = 0;
      renderAll();
      markDirty();
    }
    return;
  }

  const menuItem = e.target.closest(".menu-item");
  if (menuItem) {
    ativarMenu(menuItem.dataset.menu);
    return;
  }

  const tabBtn = e.target.closest(".tab-btn");
  if (tabBtn) {
    ativarTab(tabBtn.dataset.tab);
    return;
  }

  if (e.target.id === "btnIniciarMes") {
    const data = await iniciarMes(currentMonth);
    if (data) {
      state.publicadores = data.publicadores.map((r) => ({ Id: r.Id, CadastroId: r.CadastroId, Status: r.Status || "", EB: r.EB === undefined ? "" : r.EB, Observacoes: r.Observacoes || "" }));
      state.pioneirosRegulares = data.pioneirosRegulares.map((r) => ({ Id: r.Id, CadastroId: r.CadastroId, Horas: r.Horas === undefined ? "" : r.Horas, EB: r.EB === undefined ? "" : r.EB, Observacoes: r.Observacoes || "" }));
      renderAll();
      saveLocal();
    }
    return;
  }

  if (e.target.id === "btnFecharReabrir") {
    await alternarFechado(currentMonth, !state.fechado);
    return;
  }
});

document.getElementById("monthPicker").addEventListener("change", async (e) => {
  if (dirty) await saveMonth(currentMonth);
  await loadMonth(e.target.value);
});

document.getElementById("btnSalvar").addEventListener("click", async () => {
  saveLocal();
  await saveMonth(currentMonth);
});

function markDirty() { dirty = true; saveLocal(); }

window.addEventListener("beforeunload", () => { if (dirty) saveLocal(); });

// ---------------------------------------------------------------
// Gerar PDF — Resumo visual (cards) no início, seguido das tabelas
// detalhadas em pares lado a lado (parecido com o layout da planilha
// Excel original que deu origem a este sistema).
// ---------------------------------------------------------------
function nomeMesExtenso(mes) {
  const [ano, m] = mes.split("-").map(Number);
  const nomes = ["Janeiro", "Fevereiro", "Março", "Abril", "Maio", "Junho", "Julho", "Agosto", "Setembro", "Outubro", "Novembro", "Dezembro"];
  return `${nomes[m - 1]} de ${ano}`;
}

const COR_SIM = [173, 226, 247];
const COR_NAO = [250, 205, 205];
const COR_AUX = [205, 235, 195];

function desenharCardResumoPdf(doc, x, y, largura, altura, label, valor) {
  doc.setDrawColor(228, 225, 216);
  doc.setLineWidth(0.75);
  doc.rect(x, y, largura, altura);
  doc.setFontSize(8);
  doc.setTextColor(107, 112, 120);
  const linhasLabel = doc.splitTextToSize(label, largura - 14);
  doc.text(linhasLabel, x + 7, y + 14);
  doc.setFontSize(16);
  doc.setFont(undefined, "bold");
  doc.setTextColor(30, 30, 30);
  doc.text(String(valor), x + 7, y + altura - 10);
  doc.setFont(undefined, "normal");
  doc.setTextColor(0, 0, 0);
}

function desenharLinhaCardsPdf(doc, x, yInicial, larguraTotal, cards, alturaCard) {
  const gap = 8;
  const n = cards.length;
  const larguraCard = (larguraTotal - gap * (n - 1)) / n;
  cards.forEach((c, i) => {
    desenharCardResumoPdf(doc, x + i * (larguraCard + gap), yInicial, larguraCard, alturaCard, c.label, c.valor);
  });
  return yInicial + alturaCard;
}

// Desenha uma tabela "compacta" (estilo planilha original: Nome/H/EB, sem
// Observações) numa posição/largura específica, para permitir pares lado a
// lado. Retorna o Y final dessa tabela.
function desenharTabelaCompacta(doc, titulo, head, body, corPorLinha, x, y, largura) {
  doc.setFontSize(10.5);
  doc.setTextColor(0, 0, 0);
  doc.text(titulo, x, y);
  doc.autoTable({
    startY: y + 5,
    head: [head],
    body,
    margin: { left: x },
    tableWidth: largura,
    styles: { fontSize: 7.5, cellPadding: 3 },
    headStyles: { fillColor: [230, 228, 221], textColor: [40, 40, 40] },
    didParseCell: (data) => {
      if (data.section === "body" && corPorLinha) {
        const cor = corPorLinha(data.row.raw, data.row.index);
        if (cor) data.cell.styles.fillColor = cor;
      }
    },
  });
  return doc.lastAutoTable.finalY;
}

async function gerarPdfDoMes() {
  if (!window.jspdf) { alert("A biblioteca de geração de PDF ainda não carregou. Verifique sua conexão e tente de novo."); return; }
  const { jsPDF } = window.jspdf;
  const doc = new jsPDF({ unit: "pt", format: "a4" });
  const pageWidth = doc.internal.pageSize.getWidth();
  const margin = 40;
  const larguraUtil = pageWidth - margin * 2;
  let y = 40;

  doc.setFontSize(16);
  doc.text("Relatório de Serviço de Campo", margin, y);
  y += 18;
  doc.setFontSize(11);
  doc.text(nomeMesExtenso(currentMonth), margin, y);
  y += 22;

  // ---- Resumo visual (cards), no início do PDF ----
  const ativos6Meses = await calcularAtivosUltimos6Meses(currentMonth);
  const auxAllResumo = auxAllCombined();
  const classificadasAssist = state.assistencia.map((a) => ({ ...a, _tipo: classificarReuniao(a.Data) }));
  const mediaAssist = (tipo) => {
    const arr = classificadasAssist.filter((a) => a._tipo === tipo);
    return arr.length ? (arr.reduce((s, a) => s + (Number(a.Total) || 0), 0) / arr.length).toFixed(1) : "0.0";
  };

  const alturaCard = 44;

  doc.setFontSize(11);
  doc.setFont(undefined, "bold");
  doc.text("Publicadores", margin, y);
  doc.setFont(undefined, "normal");
  y += 8;
  y = desenharLinhaCardsPdf(doc, margin, y, larguraUtil, [
    { label: "Ativos (6 meses)", valor: ativos6Meses },
    { label: "Relatórios (Sim)", valor: relatoriosPublicadoresCount() },
    { label: "Estudos bíblicos", valor: sumEB(state.publicadores) },
    { label: "Irregulares (Não)", valor: irregularesAuto().length },
  ], alturaCard);
  y += 16;

  doc.setFontSize(11);
  doc.setFont(undefined, "bold");
  doc.text("Pioneiros Regulares", margin, y);
  doc.setFont(undefined, "normal");
  y += 8;
  y = desenharLinhaCardsPdf(doc, margin, y, larguraUtil, [
    { label: "Relatórios", valor: ativosPorTipo("PioneiroRegular").length },
    { label: "Horas", valor: sumHoras(state.pioneirosRegulares) },
    { label: "Estudos bíblicos", valor: sumEB(state.pioneirosRegulares) },
  ], alturaCard);
  y += 16;

  doc.setFontSize(11);
  doc.setFont(undefined, "bold");
  doc.text("Pioneiros Auxiliares", margin, y);
  doc.setFont(undefined, "normal");
  y += 8;
  y = desenharLinhaCardsPdf(doc, margin, y, larguraUtil, [
    { label: "Relatórios", valor: auxAllResumo.length },
    { label: "Horas", valor: sumHoras(auxAllResumo) },
    { label: "Estudos bíblicos", valor: sumEB(auxAllResumo) },
  ], alturaCard);
  y += 16;

  doc.setFontSize(11);
  doc.setFont(undefined, "bold");
  doc.text("Assistência", margin, y);
  doc.setFont(undefined, "normal");
  y += 8;
  y = desenharLinhaCardsPdf(doc, margin, y, larguraUtil, [
    { label: "Média Meio de Semana", valor: mediaAssist("Meio de Semana") },
    { label: "Média Fim de Semana", valor: mediaAssist("Fim de Semana") },
  ], alturaCard);
  y += 26;

  doc.addPage();
  y = 40;

  // ---- Tabelas detalhadas, em pares lado a lado (estilo planilha original) ----
  const larguraPar = (larguraUtil - 16) / 2;
  const xEsquerda = margin;
  const xDireita = margin + larguraPar + 16;

  const corStatus = (row) => {
    const status = row[1];
    if (status === "Sim") return COR_SIM;
    if (status === "Não") return COR_NAO;
    if (status === "Pion. Aux.") return COR_AUX;
    return null;
  };

  const dadosGrupo = (g) => {
    const pessoas = ativosPorTipo("Publicador").filter((c) => c.Grupo === g.key);
    return pessoas.map((c) => {
      const row = state.publicadores.find((p) => p.CadastroId === c.Id) || { Status: "", EB: "" };
      return [c.Nome, row.Status || "—", row.EB === "" ? "" : String(row.EB)];
    });
  };

  const dadosPioneirosRegulares = () => {
    const pessoas = ativosPorTipo("PioneiroRegular");
    return pessoas.map((c) => {
      const row = state.pioneirosRegulares.find((p) => p.CadastroId === c.Id) || { Horas: "", CreditoHoras: "", EB: "" };
      return [c.Nome, row.Horas === "" ? "" : String(row.Horas), row.CreditoHoras === "" ? "" : String(row.CreditoHoras), row.EB === "" ? "" : String(row.EB)];
    });
  };

  const dadosPioneirosAuxiliares = () => auxAllResumo.map((p) => [p.nome, p.horas === "" ? "" : String(p.horas), p.creditoHoras === "" ? "" : String(p.creditoHoras), p.eb === "" ? "" : String(p.eb)]);

  // Par 1: Grupo 1 + Grupo 2
  {
    const corpoG1 = dadosGrupo(GRUPOS[0]);
    const corpoG2 = dadosGrupo(GRUPOS[1]);
    const yFinalEsq = corpoG1.length ? desenharTabelaCompacta(doc, GRUPOS[0].key, ["Nome", "Status", "EB"], corpoG1, corStatus, xEsquerda, y, larguraPar) : y;
    const yFinalDir = corpoG2.length ? desenharTabelaCompacta(doc, GRUPOS[1].key, ["Nome", "Status", "EB"], corpoG2, corStatus, xDireita, y, larguraPar) : y;
    y = Math.max(yFinalEsq, yFinalDir) + 20;
  }
  if (y > 680) { doc.addPage(); y = 40; }

  // Par 2: Grupo 3 + Pioneiros Regulares
  {
    const corpoG3 = dadosGrupo(GRUPOS[2]);
    const corpoPR = dadosPioneirosRegulares();
    const yFinalEsq = corpoG3.length ? desenharTabelaCompacta(doc, GRUPOS[2].key, ["Nome", "Status", "EB"], corpoG3, corStatus, xEsquerda, y, larguraPar) : y;
    const yFinalDir = corpoPR.length ? desenharTabelaCompacta(doc, "Pioneiros Regulares", ["Nome", "Horas", "Créd.", "EB"], corpoPR, null, xDireita, y, larguraPar) : y;
    y = Math.max(yFinalEsq, yFinalDir) + 20;
  }
  if (y > 680) { doc.addPage(); y = 40; }

  // Pioneiros Auxiliares, sozinho
  {
    const corpoPA = dadosPioneirosAuxiliares();
    if (corpoPA.length) {
      y = desenharTabelaCompacta(doc, "Pioneiros Auxiliares", ["Nome", "Horas", "Créd.", "EB"], corpoPA, null, xEsquerda, y, larguraPar) + 20;
    }
  }

  doc.save(`relatorio-campo-${currentMonth}.pdf`);
}

document.getElementById("btnGerarPdfMes")?.addEventListener("click", () => {
  gerarPdfDoMes().catch((err) => {
    console.error(err);
    alert("Erro ao gerar o PDF: " + err.message);
  });
});

// ---------------------------------------------------------------
// Fichas Anuais (S-21-T) — uma ficha por publicador cadastrado,
// com os 12 meses (Setembro a Agosto) do ano de serviço escolhido.
// ---------------------------------------------------------------
const MESES_SERVICO = ["09", "10", "11", "12", "01", "02", "03", "04", "05", "06", "07", "08"];

function mesesDoAnoServico(anoInicio) {
  // Ano de serviço "anoInicio" começa em Setembro/anoInicio e termina em Agosto/(anoInicio+1)
  return MESES_SERVICO.map((mm, i) => {
    const ano = i < 4 ? anoInicio : anoInicio + 1; // Set,Out,Nov,Dez = anoInicio; Jan..Ago = anoInicio+1
    return `${ano}-${mm}`;
  });
}

function anoServicoDoMes(mesStr) {
  const [ano, mm] = mesStr.split("-").map(Number);
  return mm >= 9 ? ano : ano - 1;
}

// Só busca/preenche os meses realmente dentro do intervalo escolhido; os
// demais meses do ano de serviço ficam com a linha em branco na ficha.
function calcularIntervaloFicha() {
  const anoInicio = Number(document.getElementById("anoServicoSelect").value);
  const periodo = document.getElementById("periodoSelect").value;
  const todosMeses = mesesDoAnoServico(anoInicio);

  if (periodo === "completo") return { anoInicio, todosMeses, mesInicio: todosMeses[0], mesFim: todosMeses[11] };
  if (periodo === "semestre1") return { anoInicio, todosMeses, mesInicio: todosMeses[0], mesFim: todosMeses[5] };
  if (periodo === "semestre2") return { anoInicio, todosMeses, mesInicio: todosMeses[6], mesFim: todosMeses[11] };

  // personalizado
  const mesInicio = document.getElementById("mesInicioCustom").value;
  const mesFim = document.getElementById("mesFimCustom").value;
  if (!mesInicio || !mesFim) return { erro: "Informe os dois meses do período personalizado." };
  const anoServicoIni = anoServicoDoMes(mesInicio);
  const anoServicoFim = anoServicoDoMes(mesFim);
  if (anoServicoIni !== anoServicoFim) {
    return { erro: `O período precisa caber num único ano de serviço. "${mesInicio}" e "${mesFim}" pertencem a anos de serviço diferentes.` };
  }
  const todosMesesCustom = mesesDoAnoServico(anoServicoIni);
  const idxIni = todosMesesCustom.indexOf(mesInicio);
  const idxFim = todosMesesCustom.indexOf(mesFim);
  if (idxIni === -1 || idxFim === -1 || idxIni > idxFim) {
    return { erro: "O mês final precisa ser igual ou posterior ao mês inicial, dentro do mesmo ano de serviço." };
  }
  return { anoInicio: anoServicoIni, todosMeses: todosMesesCustom, mesInicio, mesFim };
}

document.getElementById("periodoSelect")?.addEventListener("change", (e) => {
  document.getElementById("periodoPersonalizado").style.display = e.target.value === "personalizado" ? "flex" : "none";
});

function preencherOpcoesAnoServico(idSelect = "anoServicoSelect") {
  const select = document.getElementById(idSelect);
  if (!select) return;
  // Usa o mês de referência (mês anterior, que é o que normalmente está sendo
  // fechado) em vez de "hoje" — evita que o padrão pule pro ano de serviço
  // errado logo no início de setembro, quando na verdade ainda se está
  // fechando agosto (que pertence ao ano de serviço anterior).
  const [anoRef, mesRef] = mesAnteriorStr().split("-").map(Number);
  const anoServicoAtual = mesRef >= 9 ? anoRef : anoRef - 1;
  const opcoes = [];
  for (let a = anoServicoAtual + 1; a >= anoServicoAtual - 3; a--) {
    opcoes.push(a);
  }
  select.innerHTML = opcoes.map((a) => `<option value="${a}">Setembro/${a} a Agosto/${a + 1}</option>`).join("");
  select.value = anoServicoAtual;
}

// Coordenadas extraídas diretamente do PDF oficial S-21-T (ficha de cima da
// página). Sistema de coordenadas "top-down" (like pdfplumber); convertidas
// para o sistema do pdf-lib (origem no canto inferior esquerdo) no momento do desenho.
const FICHA = {
  nome: { x: 55, topY: 51.5, size: 10 },
  nascimento: { x: 130, topY: 65.9, size: 9 },
  batismo: { x: 112, topY: 80.5, size: 9 },
  sexo: { Masculino: { x: 385.5, topY: 63.4 }, Feminino: { x: 486.9, topY: 63.4 } },
  ovelhas: { "Outras ovelhas": { x: 385.5, topY: 77.9 }, "Ungido": { x: 486.9, topY: 77.9 } },
  cargo: {
    "Ancião": { x: 18.3, topY: 92.3 },
    "Servo ministerial": { x: 84.7, topY: 92.3 },
    "Pioneiro especial": { x: 331.9, topY: 92.3 },
    "Missionário em campo": { x: 456.1, topY: 92.3 },
  },
  pioneiroRegular: { x: 211.7, topY: 92.4, size: 10 },
  colunas: { participouX: 131.6, ebX: 190, pioneiroAuxX: 272.8, horasX: 330, obsX: 390 },
  linhasMes: [161.0, 178.7, 196.4, 214.2, 231.9, 249.6, 267.4, 285.1, 302.8, 320.6, 338.3, 356.0],
  offsetCheck: 10.2,
  offsetTexto: 10.2,
  totalHoras: { x: 330, topY: 384 },
};

function formatarDataBR(iso) {
  if (!iso) return "";
  const [ano, mes, dia] = iso.split("-");
  return `${dia}/${mes}/${ano}`;
}

// No S-21, o campo "Horas" registra o total que conta para o requisito
// (trabalhadas + crédito). O crédito, quando houver, também é anotado por
// extenso no campo Observações daquele mês.
function somaHorasCredito(horas, credito) {
  const h = Number(horas) || 0;
  const c = Number(credito) || 0;
  if (h === 0 && c === 0) return "";
  return h + c;
}
function observacaoCredito(credito) {
  const c = Number(credito) || 0;
  return c > 0 ? `Crédito de Horas: ${c}` : "";
}

// Combina a observação automática de crédito de horas com a observação
// manual digitada pelo usuário (item 1 das melhorias pedidas).
function combinarObservacao(credito, manual) {
  const partes = [];
  const textoCredito = observacaoCredito(credito);
  if (textoCredito) partes.push(textoCredito);
  if (manual && manual.trim()) partes.push(manual.trim());
  return partes.join("; ");
}

async function carregarTemplateFicha() {
  const bytes = await fetch("assets/S-21-T-modelo.pdf").then((r) => r.arrayBuffer());
  return bytes;
}

async function gerarFichaPdf(templateBytes, pessoa, dadosMeses) {
  const { PDFDocument, StandardFonts, rgb } = window.PDFLib;
  const pdfDoc = await PDFDocument.load(templateBytes);
  const fonte = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const page = pdfDoc.getPages()[0];
  const { height } = page.getSize();
  const draw = (x, topY, text, size) => {
    page.drawText(String(text), { x, y: height - topY, size, font: fonte, color: rgb(0, 0, 0) });
  };

  draw(FICHA.nome.x, FICHA.nome.topY, pessoa.Nome, FICHA.nome.size);
  if (pessoa.DataNascimento) draw(FICHA.nascimento.x, FICHA.nascimento.topY, formatarDataBR(pessoa.DataNascimento), FICHA.nascimento.size);
  if (pessoa.DataBatismo) draw(FICHA.batismo.x, FICHA.batismo.topY, formatarDataBR(pessoa.DataBatismo), FICHA.batismo.size);
  if (pessoa.Sexo && FICHA.sexo[pessoa.Sexo]) draw(FICHA.sexo[pessoa.Sexo].x, FICHA.sexo[pessoa.Sexo].topY, "X", 10);
  if (pessoa.Ovelhas && FICHA.ovelhas[pessoa.Ovelhas]) draw(FICHA.ovelhas[pessoa.Ovelhas].x, FICHA.ovelhas[pessoa.Ovelhas].topY, "X", 10);
  if (pessoa.Cargo && FICHA.cargo[pessoa.Cargo]) draw(FICHA.cargo[pessoa.Cargo].x, FICHA.cargo[pessoa.Cargo].topY, "X", 10);
  if (pessoa.Tipo === "PioneiroRegular") {
    draw(FICHA.pioneiroRegular.x, FICHA.pioneiroRegular.topY, "X", FICHA.pioneiroRegular.size);
  }

  let totalHoras = 0;
  dadosMeses.forEach((m, i) => {
    const top = FICHA.linhasMes[i];
    if (m.participou) draw(FICHA.colunas.participouX, top + FICHA.offsetCheck, "X", 10);
    if (m.eb !== "" && m.eb != null) draw(FICHA.colunas.ebX, top + FICHA.offsetTexto, m.eb, 8);
    if (m.pioneiroAux) draw(FICHA.colunas.pioneiroAuxX, top + FICHA.offsetCheck, "X", 10);
    if (m.horas !== "" && m.horas != null) {
      draw(FICHA.colunas.horasX, top + FICHA.offsetTexto, m.horas, 8);
      totalHoras += Number(m.horas) || 0;
    }
    if (m.obs) draw(FICHA.colunas.obsX, top + FICHA.offsetTexto, m.obs, 8);
  });
  if (totalHoras > 0) draw(FICHA.totalHoras.x, FICHA.totalHoras.topY, totalHoras, 9);

  return pdfDoc.save();
}

function slugifyNome(nome) {
  return (nome || "sem-nome")
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-zA-Z0-9]+/g, "-").replace(/^-+|-+$/g, "").toLowerCase() || "publicador";
}

// Busca (ou monta em branco) os dados mensais de um intervalo, reaproveitado
// tanto pela geração em lote quanto pela geração individual.
async function carregarDadosDoIntervalo(intervalo, statusEl) {
  const { todosMeses, mesInicio, mesFim } = intervalo;
  const idxIni = todosMeses.indexOf(mesInicio);
  const idxFim = todosMeses.indexOf(mesFim);
  const mesesIncluidos = new Set(todosMeses.slice(idxIni, idxFim + 1));

  if (statusEl) statusEl.textContent = `Carregando dados de ${mesesIncluidos.size} mês(es)…`;
  const dadosPorMes = {};
  let cadastroFinal = state.cadastro;
  for (const mes of todosMeses) {
    if (!mesesIncluidos.has(mes)) {
      dadosPorMes[mes] = { publicadores: [], pioneirosRegulares: [], pioneirosAuxiliares: [] };
      continue;
    }
    const d = await fetchMonth(mes);
    dadosPorMes[mes] = d || { publicadores: [], pioneirosRegulares: [], pioneirosAuxiliares: [] };
    if (d && d.cadastro) cadastroFinal = d.cadastro.map(normalizeCadastro);
  }
  return { dadosPorMes, cadastroFinal };
}

// Monta os 12 meses (Set a Ago) de uma pessoa a partir dos dados já carregados.
function construirDadosMesesPessoa(pessoa, dadosPorMes, todosMeses) {
  return todosMeses.map((mes) => {
    const d = dadosPorMes[mes];
    if (pessoa.Tipo === "PioneiroRegular") {
      const row = (d.pioneirosRegulares || []).find((p) => p.CadastroId === pessoa.Id);
      const horas = row ? row.Horas : "";
      const credito = row ? row.CreditoHoras : "";
      return {
        participou: row && (Number(horas) > 0 || Number(credito) > 0),
        eb: row ? row.EB : "",
        pioneiroAux: false,
        horas: somaHorasCredito(horas, credito),
        obs: combinarObservacao(credito, row ? row.Observacoes : ""),
      };
    }
    const row = (d.publicadores || []).find((p) => p.CadastroId === pessoa.Id);
    const isAux = row && row.Status === "Pion. Aux.";
    const extra = isAux ? (d.pioneirosAuxiliares || []).find((p) => p.CadastroId === pessoa.Id) : null;
    const horas = extra ? extra.Horas : "";
    const credito = extra ? extra.CreditoHoras : "";
    const obsManual = (extra && extra.Observacoes) || (row && row.Observacoes) || "";
    return {
      participou: row && (row.Status === "Sim" || row.Status === "Pion. Aux."),
      eb: row ? row.EB : "",
      pioneiroAux: !!isAux,
      horas: somaHorasCredito(horas, credito),
      obs: combinarObservacao(credito, obsManual),
    };
  });
}

async function gerarFichasAnuais() {
  const status = document.getElementById("fichasStatus");

  const intervalo = calcularIntervaloFicha();
  if (intervalo.erro) { status.textContent = intervalo.erro; return; }
  const { anoInicio, todosMeses, mesInicio, mesFim } = intervalo;

  const { dadosPorMes, cadastroFinal } = await carregarDadosDoIntervalo(intervalo, status);

  const pessoas = cadastroFinal.filter((c) => c.Nome && c.Nome.trim() !== "" && (c.Tipo === "Publicador" || c.Tipo === "PioneiroRegular"));
  if (pessoas.length === 0) {
    status.textContent = "Nenhum publicador cadastrado ainda.";
    return;
  }

  status.textContent = `Gerando ${pessoas.length} ficha(s)…`;
  const templateBytes = await carregarTemplateFicha();
  const zip = new JSZip();

  for (const pessoa of pessoas) {
    const dadosMeses = construirDadosMesesPessoa(pessoa, dadosPorMes, todosMeses);
    const bytes = await gerarFichaPdf(templateBytes, pessoa, dadosMeses);
    zip.file(`${slugifyNome(pessoa.Nome)}.pdf`, bytes);
  }

  status.textContent = "Compactando arquivos…";
  const blob = await zip.generateAsync({ type: "blob" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  const sufixo = mesInicio === todosMeses[0] && mesFim === todosMeses[11] ? "completo" : `${mesInicio}_a_${mesFim}`;
  a.download = `fichas-${anoInicio}-${anoInicio + 1}-${sufixo}.zip`;
  a.click();
  URL.revokeObjectURL(url);
  status.textContent = `Pronto! ${pessoas.length} ficha(s) geradas (período: ${mesInicio} a ${mesFim}).`;
}

function renderSeletorPessoaFicha() {
  const select = document.getElementById("pessoaFichaSelect");
  if (!select) return;
  const valorAnterior = select.value;
  const pessoas = state.cadastro
    .filter((c) => c.Nome && c.Nome.trim() !== "" && (c.Tipo === "Publicador" || c.Tipo === "PioneiroRegular"))
    .sort((a, b) => a.Nome.localeCompare(b.Nome, "pt-BR"));
  if (pessoas.length === 0) {
    select.innerHTML = `<option value="">Nenhum publicador cadastrado</option>`;
    return;
  }
  select.innerHTML = pessoas.map((c) => `<option value="${c.Id}">${escapeHtml(c.Nome)}${c.Tipo === "PioneiroRegular" ? " (Pioneiro Regular)" : ""}</option>`).join("");
  if (pessoas.some((c) => c.Id === valorAnterior)) select.value = valorAnterior;
}

// ---------------------------------------------------------------
// "Exibir S-21" — mostra a ficha de uma pessoa na tela, sempre
// calculada na hora a partir dos dados já lançados (nada fica
// pré-gerado ou guardado em duplicidade). O botão de PDF logo abaixo
// baixa exatamente o que está sendo exibido.
// ---------------------------------------------------------------
let ultimaFichaExibida = null; // { pessoa, dadosMeses, todosMeses, anoInicio }

async function exibirFichaSelecionada() {
  const status = document.getElementById("exibirFichaStatus");
  const cadastroId = document.getElementById("pessoaFichaSelect").value;
  if (!cadastroId) { status.textContent = "Selecione uma pessoa."; return; }
  const anoInicio = Number(document.getElementById("anoServicoVerSelect").value);
  const todosMeses = mesesDoAnoServico(anoInicio);

  status.textContent = "Carregando dados dos 12 meses…";
  document.getElementById("fichaExibidaContainer").style.display = "none";

  const dadosPorMes = {};
  let cadastroFinal = state.cadastro;
  for (const mes of todosMeses) {
    const d = await fetchMonth(mes);
    dadosPorMes[mes] = d || { publicadores: [], pioneirosRegulares: [], pioneirosAuxiliares: [] };
    if (d && d.cadastro) cadastroFinal = d.cadastro.map(normalizeCadastro);
  }
  const pessoa = cadastroFinal.find((c) => c.Id === cadastroId);
  if (!pessoa) { status.textContent = "Pessoa não encontrada no cadastro."; return; }

  const dadosMeses = construirDadosMesesPessoa(pessoa, dadosPorMes, todosMeses);
  ultimaFichaExibida = { pessoa, dadosMeses, todosMeses, anoInicio };
  renderizarFichaExibida();
  status.textContent = `Exibindo ${pessoa.Nome} — Ano de serviço ${anoInicio}/${anoInicio + 1}.`;
}

function renderizarFichaExibida() {
  if (!ultimaFichaExibida) return;
  const { pessoa, dadosMeses, todosMeses, anoInicio } = ultimaFichaExibida;
  document.getElementById("fichaExibidaTitulo").textContent = `${pessoa.Nome} — Ano de serviço ${anoInicio}/${anoInicio + 1}`;
  const tbody = document.getElementById("tbody-fichaExibida");
  tbody.innerHTML = dadosMeses.map((m, i) => `
    <tr>
      <td>${nomeMesCompleto(todosMeses[i])}</td>
      <td>${m.participou ? "Sim" : ""}</td>
      <td>${m.eb === "" || m.eb == null ? "" : m.eb}</td>
      <td>${m.pioneiroAux ? "Sim" : ""}</td>
      <td>${m.horas === "" || m.horas == null ? "" : m.horas}</td>
      <td>${escapeHtml(m.obs || "")}</td>
    </tr>
  `).join("");
  document.getElementById("fichaExibidaContainer").style.display = "block";
}

async function gerarPdfFichaExibida() {
  const status = document.getElementById("exibirFichaStatus");
  if (!ultimaFichaExibida) { status.textContent = "Exiba uma ficha primeiro."; return; }
  const { pessoa, dadosMeses } = ultimaFichaExibida;
  status.textContent = `Gerando PDF de ${pessoa.Nome}…`;
  const templateBytes = await carregarTemplateFicha();
  const bytes = await gerarFichaPdf(templateBytes, pessoa, dadosMeses);
  const blob = new Blob([bytes], { type: "application/pdf" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${slugifyNome(pessoa.Nome)}.pdf`;
  a.click();
  URL.revokeObjectURL(url);
  status.textContent = `PDF de ${pessoa.Nome} gerado.`;
}

document.getElementById("btnGerarFichas")?.addEventListener("click", () => {
  gerarFichasAnuais().catch((err) => {
    console.error(err);
    document.getElementById("fichasStatus").textContent = "Erro ao gerar fichas: " + err.message;
  });
});
document.getElementById("btnExibirFicha")?.addEventListener("click", () => {
  exibirFichaSelecionada().catch((err) => {
    console.error(err);
    document.getElementById("exibirFichaStatus").textContent = "Erro ao exibir ficha: " + err.message;
  });
});
document.getElementById("btnGerarPdfFichaExibida")?.addEventListener("click", () => {
  gerarPdfFichaExibida().catch((err) => {
    console.error(err);
    document.getElementById("exibirFichaStatus").textContent = "Erro ao gerar PDF: " + err.message;
  });
});
preencherOpcoesAnoServico();
preencherOpcoesAnoServico("anoServicoVerSelect");

// ---------------------------------------------------------------
// Análise de Atividades — progresso dos Pioneiros Regulares em
// relação à meta de 600h/ano (média de 50h/mês), Set a Ago.
// ---------------------------------------------------------------
const META_HORAS_MES_PIONEIRO = 50;
const META_HORAS_ANO_PIONEIRO = 600;
const NOMES_MES_COMPLETO = { "09": "Setembro", "10": "Outubro", "11": "Novembro", "12": "Dezembro", "01": "Janeiro", "02": "Fevereiro", "03": "Março", "04": "Abril", "05": "Maio", "06": "Junho", "07": "Julho", "08": "Agosto" };
function nomeMesCompleto(mesStr) { return NOMES_MES_COMPLETO[mesStr.split("-")[1]]; }

// Quantos meses do ano de serviço já "passaram" (têm expectativa de
// relatório), usando o mês anterior como referência — o mesmo mês que o
// resto do app trata como o mês correntemente sendo fechado.
function mesesTranscorridosNoAno(anoInicio, todosMeses) {
  const referencia = mesAnteriorStr();
  const idx = todosMeses.indexOf(referencia);
  if (idx !== -1) return idx + 1;
  const anoServicoRef = anoServicoDoMes(referencia);
  return anoServicoRef > anoInicio ? 12 : 0;
}

let ultimaAnalise = null; // guarda o resultado calculado, para os botões de PDF reaproveitarem

async function calcularAnalisePioneiros(anoInicio, statusEl) {
  const todosMeses = mesesDoAnoServico(anoInicio);
  if (statusEl) statusEl.textContent = "Carregando dados dos 12 meses…";

  const dadosPorMes = {};
  let cadastroFinal = state.cadastro;
  for (const mes of todosMeses) {
    const d = await fetchMonth(mes);
    dadosPorMes[mes] = d || { pioneirosRegulares: [] };
    if (d && d.cadastro) cadastroFinal = d.cadastro.map(normalizeCadastro);
  }

  const cadastroPioneiros = cadastroFinal
    .filter((c) => c.Tipo === "PioneiroRegular" && c.Nome && c.Nome.trim() !== "")
    .sort((a, b) => a.Nome.localeCompare(b.Nome, "pt-BR"));

  const mesesTranscorridos = mesesTranscorridosNoAno(anoInicio, todosMeses);
  const metaAcumulada = mesesTranscorridos * META_HORAS_MES_PIONEIRO;

  const pioneiros = cadastroPioneiros.map((p) => {
    let totalHoras = 0;
    let totalEB = 0;
    let mesesComDado = 0;
    const meses = todosMeses.map((mes) => {
      const row = (dadosPorMes[mes].pioneirosRegulares || []).find((r) => r.CadastroId === p.Id);
      const temDado = row && (row.Horas !== "" || row.CreditoHoras !== "");
      const horas = temDado ? (Number(row.Horas) || 0) + (Number(row.CreditoHoras) || 0) : null;
      const eb = temDado ? (Number(row.EB) || 0) : null;
      if (horas !== null) {
        totalHoras += horas;
        totalEB += eb || 0;
        mesesComDado++;
      }
      return { mes, nomeCompleto: nomeMesCompleto(mes), horas, eb };
    });

    const diferenca = totalHoras - metaAcumulada;
    let statusLabel = "Regular";
    let statusClasse = "regular";
    if (diferenca > 0) { statusLabel = "Adiantado"; statusClasse = "adiantado"; }
    else if (diferenca < 0) { statusLabel = "Atrasado"; statusClasse = "atrasado"; }

    const mediaEB = mesesComDado > 0 ? totalEB / mesesComDado : 0;
    // Percentual da META ANUAL (600h) — quanto já foi cumprido do ano inteiro,
    // independente de estarmos em fevereiro ou agosto. É diferente do Status
    // (Regular/Adiantado/Atrasado), que compara com o esperado até agora.
    const percentualAnual = Math.round((totalHoras / META_HORAS_ANO_PIONEIRO) * 100);

    return { Id: p.Id, Nome: p.Nome, meses, totalHoras, totalEB, mediaEB, diferenca, statusLabel, statusClasse, percentualAnual };
  });

  return { anoInicio, todosMeses, mesesTranscorridos, metaAcumulada, pioneiros };
}

function iniciais(nome) {
  return (nome || "").trim().charAt(0).toUpperCase() || "?";
}

// Nome curto pro card (Primeiro Nome + Último Sobrenome), pra não estourar
// o card com nomes completos longos. O nome completo continua acessível
// no atributo title (aparece ao passar o mouse).
function abreviarNome(nome) {
  const partes = (nome || "").trim().split(/\s+/).filter(Boolean);
  if (partes.length <= 2) return nome;
  return `${partes[0]} ${partes[partes.length - 1]}`;
}

function renderizarCardsAnalise(analise) {
  const cardsEl = document.getElementById("analiseCards");
  if (analise.pioneiros.length === 0) {
    cardsEl.innerHTML = `<div class="empty-hint">Nenhum pioneiro regular cadastrado ainda.</div>`;
    return;
  }
  cardsEl.innerHTML = analise.pioneiros.map((p) => {
    const mesesComDado = p.meses.filter((m) => m.horas !== null);
    const linhasMeses = mesesComDado.length
      ? mesesComDado.map((m) => `
          <div class="linha-mes"><span class="mes">${m.nomeCompleto}</span><span class="valor">${m.horas}h</span></div>
        `).join("")
      : `<div class="empty-hint" style="padding:4px 0;">Nenhum mês lançado ainda.</div>`;

    const larguraBarra = Math.min(p.percentualAnual, 100);
    const sinal = p.diferenca > 0 ? "+" : "";

    return `
      <div class="pioneiro-card ${p.statusClasse}">
        <div class="cabecalho">
          <div class="pessoa">
            <div class="avatar ${p.statusClasse}">${escapeHtml(iniciais(p.Nome))}</div>
            <div style="min-width:0;">
              <div class="nome" title="${escapeHtml(p.Nome)}">${escapeHtml(abreviarNome(p.Nome))}</div>
              <div class="subtitulo">Ano de serviço ${analise.anoInicio}/${String(analise.anoInicio + 1).slice(-2)}</div>
            </div>
          </div>
        </div>
        <div class="barra-fundo"><div class="barra-preenchida ${p.statusClasse}" style="width:${larguraBarra}%;"></div></div>
        <div class="lista-meses">${linhasMeses}</div>
        <div class="stats">
          <div class="stat-box"><div class="valor">${p.totalHoras}h</div><div class="rotulo">Total horas</div></div>
          <div class="stat-box"><div class="valor">${p.mediaEB.toFixed(1)}</div><div class="rotulo">Estudos (média)</div></div>
        </div>
        <div class="rodape-final">
          <span class="status-badge ${p.statusClasse}">${p.statusLabel} (${sinal}${p.diferenca}h)</span>
          <span class="percentual-inline ${p.statusClasse}">${p.percentualAnual}%</span>
        </div>
      </div>
    `;
  }).join("");
}

function renderSeletorPessoaAnalise() {
  const select = document.getElementById("pessoaAnaliseSelect");
  if (!select || !ultimaAnalise) return;
  select.innerHTML = ultimaAnalise.pioneiros.length
    ? ultimaAnalise.pioneiros.map((p) => `<option value="${p.Id}">${escapeHtml(p.Nome)}</option>`).join("")
    : `<option value="">—</option>`;
}

async function carregarAnalise() {
  const status = document.getElementById("analiseStatus");
  const anoInicio = Number(document.getElementById("anoAnaliseSelect").value);

  document.getElementById("analiseCards").innerHTML = "";
  ultimaAnalise = await calcularAnalisePioneiros(anoInicio, status);

  renderizarCardsAnalise(ultimaAnalise);
  renderSeletorPessoaAnalise();

  status.textContent = ultimaAnalise.pioneiros.length === 0
    ? "Nenhum pioneiro regular cadastrado ainda."
    : `${ultimaAnalise.pioneiros.length} pioneiro(s) · meta acumulada até agora: ${ultimaAnalise.metaAcumulada}h (${ultimaAnalise.mesesTranscorridos} mês(es) considerados)`;
}

// ---------------------------------------------------------------
// PDF da Análise de Atividades — mesmo estilo de tabela do "Gerar PDF
// do mês" (Resumo), um bloco por pioneiro, em lote ou individual.
// ---------------------------------------------------------------
function gerarPdfAnalise(analise, pioneiros, nomeArquivo) {
  if (!window.jspdf) { alert("A biblioteca de geração de PDF ainda não carregou. Verifique sua conexão e tente de novo."); return; }
  const { jsPDF } = window.jspdf;
  const doc = new jsPDF({ unit: "pt", format: "a4" });
  let y = 40;

  doc.setFontSize(16);
  doc.text("Análise de Atividades — Pioneiros Regulares", 40, y);
  y += 18;
  doc.setFontSize(11);
  doc.text(
    `Ano de serviço ${analise.anoInicio}/${analise.anoInicio + 1} · meta acumulada: ${analise.metaAcumulada}h (${analise.mesesTranscorridos} mês(es) considerados)`,
    40, y
  );
  y += 20;

  pioneiros.forEach((p) => {
    doc.setFontSize(13);
    doc.text(p.Nome, 40, y);
    y += 6;

    const body = p.meses.map((m) => [m.nomeCompleto, m.horas === null ? "" : String(m.horas), m.eb === null ? "" : String(m.eb)]);
    body.push(["Total", String(p.totalHoras), String(p.totalEB)]);

    doc.autoTable({
      startY: y,
      head: [["Mês", "Horas", "Estudos"]],
      body,
      margin: { left: 40, right: 40 },
      styles: { fontSize: 9 },
      didParseCell: (data) => {
        if (data.section === "body" && data.row.index === body.length - 1) {
          data.cell.styles.fontStyle = "bold";
        }
      },
    });
    y = doc.lastAutoTable.finalY + 16;

    const sinal = p.diferenca > 0 ? "+" : "";
    doc.setFontSize(10);
    doc.text(`Status: ${p.statusLabel} (${sinal}${p.diferenca}h)`, 40, y);
    y += 26;

    if (y > 680) { doc.addPage(); y = 40; }
  });

  doc.save(nomeArquivo);
}

document.getElementById("btnPdfAnaliseTodos")?.addEventListener("click", () => {
  if (!ultimaAnalise || ultimaAnalise.pioneiros.length === 0) return;
  gerarPdfAnalise(ultimaAnalise, ultimaAnalise.pioneiros, `analise-pioneiros-${ultimaAnalise.anoInicio}-${ultimaAnalise.anoInicio + 1}.pdf`);
});
document.getElementById("btnPdfAnaliseUm")?.addEventListener("click", () => {
  if (!ultimaAnalise) return;
  const id = document.getElementById("pessoaAnaliseSelect").value;
  const p = ultimaAnalise.pioneiros.find((x) => x.Id === id);
  if (!p) return;
  gerarPdfAnalise(ultimaAnalise, [p], `analise-${slugifyNome(p.Nome)}-${ultimaAnalise.anoInicio}-${ultimaAnalise.anoInicio + 1}.pdf`);
});
document.getElementById("anoAnaliseSelect")?.addEventListener("change", () => {
  carregarAnalise().catch((err) => {
    console.error(err);
    document.getElementById("analiseStatus").textContent = "Erro ao carregar análise: " + err.message;
  });
});

preencherOpcoesAnoServico("anoAnaliseSelect");

// ---------------------------------------------------------------
// Estatísticas — visão consolidada por período (não é mais o mês
// atual, e sim qualquer intervalo de meses escolhido pelo usuário).
// ---------------------------------------------------------------
function mesesEntre(inicio, fim) {
  const meses = [];
  let [ano, mes] = inicio.split("-").map(Number);
  const [anoFim, mesFim] = fim.split("-").map(Number);
  let guard = 0;
  while ((ano < anoFim || (ano === anoFim && mes <= mesFim)) && guard < 240) {
    meses.push(`${ano}-${String(mes).padStart(2, "0")}`);
    mes++;
    if (mes > 12) { mes = 1; ano++; }
    guard++;
  }
  return meses;
}

const NOMES_MES_CURTO = { "01": "Jan", "02": "Fev", "03": "Mar", "04": "Abr", "05": "Mai", "06": "Jun", "07": "Jul", "08": "Ago", "09": "Set", "10": "Out", "11": "Nov", "12": "Dez" };
function rotuloMesCurto(mes) {
  const [ano, m] = mes.split("-");
  return `${NOMES_MES_CURTO[m]}/${ano.slice(2)}`;
}

async function buscarDadosPeriodo(meses) {
  const dadosPorMes = {};
  let cadastroFinal = state.cadastro;
  for (const mes of meses) {
    const d = await fetchMonth(mes);
    dadosPorMes[mes] = d || { cadastro: cadastroFinal, publicadores: [], pioneirosRegulares: [], pioneirosAuxiliares: [], assistencia: [] };
    if (d && d.cadastro) cadastroFinal = d.cadastro.map(normalizeCadastro);
  }
  return { dadosPorMes, cadastroFinal };
}

let historicoEventosCache = null;
async function fetchHistoricoEventos() {
  if (historicoEventosCache) return historicoEventosCache;
  try {
    const resp = await fetch(`${APPS_SCRIPT_URL}?action=getHistoricoEventos`);
    const json = await resp.json();
    historicoEventosCache = json.ok ? json.data : [];
  } catch (e) {
    historicoEventosCache = [];
  }
  return historicoEventosCache;
}

function mediaAssistPorTipo(linhasAssist, tipo) {
  const arr = linhasAssist.filter((a) => classificarReuniao(a.Data) === tipo);
  return arr.length ? arr.reduce((s, a) => s + (Number(a.Total) || 0), 0) / arr.length : null;
}

async function calcularEstatisticas(mesInicio, mesFim, statusEl) {
  const meses = mesesEntre(mesInicio, mesFim);
  if (statusEl) statusEl.textContent = `Carregando ${meses.length} mês(es)…`;
  const { dadosPorMes, cadastroFinal } = await buscarDadosPeriodo(meses);
  const eventos = (await fetchHistoricoEventos()).filter((e) => meses.includes(e.Mes));
  const porId = {};
  cadastroFinal.forEach((c) => { porId[c.Id] = c; });

  // Publicadores
  const publicadoresPorMes = meses.map((mes) => {
    const rows = dadosPorMes[mes].publicadores || [];
    return {
      mes,
      ativos: rows.filter((r) => r.Status === "Sim" || r.Status === "Pion. Aux.").length,
      irregulares: rows.filter((r) => r.Status === "Não").length,
    };
  });
  const irregularesDiferentes = new Set();
  let estudosPublicadores = 0;
  const publicadoresComDado = new Set();
  meses.forEach((mes) => {
    (dadosPorMes[mes].publicadores || []).forEach((r) => {
      if (r.Status === "Não") irregularesDiferentes.add(r.CadastroId);
      if (r.Status === "Sim" || r.Status === "Não") {
        estudosPublicadores += Number(r.EB) || 0;
        if (r.Status === "Sim") publicadoresComDado.add(r.CadastroId);
      }
    });
  });
  const ehTipo = (id, tipo) => porId[id] && porId[id].Tipo === tipo;
  const novosPublicadores = eventos.filter((e) => e.Tipo === "Criado" && ehTipo(e.CadastroId, "Publicador")).length;
  const inativados = eventos.filter((e) => e.Tipo === "Inativado" && ehTipo(e.CadastroId, "Publicador")).length;
  const reativados = eventos.filter((e) => e.Tipo === "Reativado" && ehTipo(e.CadastroId, "Publicador")).length;

  // Pioneiros Regulares
  const pioneirosPorMes = meses.map((mes) => {
    const rows = dadosPorMes[mes].pioneirosRegulares || [];
    return { mes, horas: rows.reduce((s, r) => s + (Number(r.Horas) || 0) + (Number(r.CreditoHoras) || 0), 0) };
  });
  const pioneirosDiferentes = new Set();
  let estudosPioneirosRegulares = 0;
  meses.forEach((mes) => {
    (dadosPorMes[mes].pioneirosRegulares || []).forEach((r) => {
      if (r.Horas !== "" || r.CreditoHoras !== "") pioneirosDiferentes.add(r.CadastroId);
      estudosPioneirosRegulares += Number(r.EB) || 0;
    });
  });
  const novosPioneiros = eventos.filter((e) => e.Tipo === "Criado" && ehTipo(e.CadastroId, "PioneiroRegular")).length;

  // Pioneiros Auxiliares
  const auxPorMes = meses.map((mes) => {
    const d = dadosPorMes[mes];
    const autoQtd = (d.publicadores || []).filter((r) => r.Status === "Pion. Aux.").length;
    const avulsos = (d.pioneirosAuxiliares || []).filter((r) => !r.CadastroId);
    const horas = (d.pioneirosAuxiliares || []).reduce((s, r) => s + (Number(r.Horas) || 0) + (Number(r.CreditoHoras) || 0), 0);
    return { mes, qtd: autoQtd + avulsos.length, horas };
  });
  const auxDiferentes = new Set();
  let estudosAux = 0;
  meses.forEach((mes) => {
    const d = dadosPorMes[mes];
    (d.publicadores || []).filter((r) => r.Status === "Pion. Aux.").forEach((r) => {
      auxDiferentes.add(r.CadastroId);
      estudosAux += Number(r.EB) || 0;
    });
    (d.pioneirosAuxiliares || []).filter((r) => !r.CadastroId).forEach((r) => {
      auxDiferentes.add("avulso:" + r.NomeLivre);
      estudosAux += Number(r.EB) || 0;
    });
  });

  // Estudos bíblicos consolidado
  const totalEstudosPioneiros = estudosPioneirosRegulares + estudosAux;
  const totalEstudosGeral = estudosPublicadores + totalEstudosPioneiros;
  const totalPioneirosDistintos = pioneirosDiferentes.size + auxDiferentes.size;
  const mediaPorPioneiro = totalPioneirosDistintos > 0 ? totalEstudosPioneiros / totalPioneirosDistintos : 0;
  const mediaPorPublicador = publicadoresComDado.size > 0 ? estudosPublicadores / publicadoresComDado.size : 0;

  // Assistência
  const assistPorMes = meses.map((mes) => {
    const rows = dadosPorMes[mes].assistencia || [];
    return { mes, meio: mediaAssistPorTipo(rows, "Meio de Semana"), fds: mediaAssistPorTipo(rows, "Fim de Semana") };
  });

  return {
    meses, mesInicio, mesFim,
    publicadoresPorMes, irregularesDiferentes: irregularesDiferentes.size, novosPublicadores, inativados, reativados,
    pioneirosPorMes, pioneirosDiferentes: pioneirosDiferentes.size, novosPioneiros, estudosPioneirosRegulares,
    auxPorMes, auxDiferentes: auxDiferentes.size, horasAux: auxPorMes.reduce((s, m) => s + m.horas, 0), estudosAux,
    totalEstudosGeral, totalEstudosPioneiros, mediaPorPioneiro, mediaPorPublicador,
    assistPorMes,
  };
}

const chartInstances = {};
function criarOuAtualizarChart(canvasId, config) {
  if (chartInstances[canvasId]) chartInstances[canvasId].destroy();
  const el = document.getElementById(canvasId);
  if (!el) return;
  chartInstances[canvasId] = new Chart(el, config);
}

function legendaHtml(itens) {
  return itens.map((i) => `<span><span class="dot" style="background:${i.cor};"></span>${i.texto}</span>`).join("");
}

function renderEstatisticasPublicadores(est) {
  document.getElementById("estPublicadoresCards").innerHTML = [
    cardHtml({ label: "Novos no período", value: est.novosPublicadores }),
    cardHtml({ label: "Inativados", value: est.inativados }),
    cardHtml({ label: "Reativados", value: est.reativados }),
    cardHtml({ label: "Irregulares no período", value: est.irregularesDiferentes }),
  ].join("");
  document.getElementById("estPublicadoresLegenda").innerHTML = legendaHtml([{ cor: "#2a78d6", texto: "Ativos" }, { cor: "#e34948", texto: "Irregulares" }]);
  criarOuAtualizarChart("chartEstPublicadores", {
    type: "line",
    data: {
      labels: est.publicadoresPorMes.map((m) => rotuloMesCurto(m.mes)),
      datasets: [
        { label: "Ativos", data: est.publicadoresPorMes.map((m) => m.ativos), borderColor: "#2a78d6", backgroundColor: "rgba(42,120,214,0.1)", borderWidth: 2, pointRadius: 3, tension: 0.3 },
        { label: "Irregulares", data: est.publicadoresPorMes.map((m) => m.irregulares), borderColor: "#e34948", backgroundColor: "rgba(227,73,72,0.1)", borderWidth: 2, pointRadius: 3, tension: 0.3 },
      ],
    },
    options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } }, scales: { y: { beginAtZero: true } } },
  });
}

function renderEstatisticasPioneiros(est) {
  document.getElementById("estPioneirosCards").innerHTML = [
    cardHtml({ label: "Pioneiros diferentes", value: est.pioneirosDiferentes }),
    cardHtml({ label: "Novos no período", value: est.novosPioneiros }),
    cardHtml({ label: "Estudos dirigidos", value: est.estudosPioneirosRegulares }),
  ].join("");
  criarOuAtualizarChart("chartEstPioneiros", {
    type: "line",
    data: {
      labels: est.pioneirosPorMes.map((m) => rotuloMesCurto(m.mes)),
      datasets: [{ label: "Horas", data: est.pioneirosPorMes.map((m) => m.horas), borderColor: "#1baf7a", backgroundColor: "rgba(27,175,122,0.1)", borderWidth: 2, pointRadius: 3, tension: 0.3, fill: true }],
    },
    options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } }, scales: { y: { beginAtZero: true } } },
  });
}

function renderEstatisticasAuxiliares(est) {
  document.getElementById("estAuxiliaresCards").innerHTML = [
    cardHtml({ label: "Pessoas diferentes", value: est.auxDiferentes }),
    cardHtml({ label: "Horas totais", value: est.horasAux }),
    cardHtml({ label: "Estudos dirigidos", value: est.estudosAux }),
  ].join("");
  criarOuAtualizarChart("chartEstAuxiliares", {
    type: "bar",
    data: {
      labels: est.auxPorMes.map((m) => rotuloMesCurto(m.mes)),
      datasets: [{ label: "Pioneiros auxiliares", data: est.auxPorMes.map((m) => m.qtd), backgroundColor: "#eb6834", borderRadius: 4 }],
    },
    options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } }, scales: { y: { beginAtZero: true, ticks: { stepSize: 1 } } } },
  });
}

function renderEstatisticasEstudos(est) {
  document.getElementById("estEstudosCards").innerHTML = [
    cardHtml({ label: "Total da congregação", value: est.totalEstudosGeral }),
    cardHtml({ label: "Só de pioneiros", value: est.totalEstudosPioneiros }),
    cardHtml({ label: "Média por pioneiro", value: est.mediaPorPioneiro.toFixed(1) }),
    cardHtml({ label: "Média por publicador", value: est.mediaPorPublicador.toFixed(1) }),
  ].join("");
  document.getElementById("estEstudosLegenda").innerHTML = legendaHtml([{ cor: "#2a78d6", texto: "Publicadores" }, { cor: "#eb6834", texto: "Pioneiros" }]);
  criarOuAtualizarChart("chartEstEstudos", {
    type: "line",
    data: {
      labels: est.meses.map((m) => rotuloMesCurto(m)),
      datasets: [
        { label: "Publicadores", data: est._estudosPublicadoresPorMes, borderColor: "#2a78d6", backgroundColor: "rgba(42,120,214,0.1)", borderWidth: 2, pointRadius: 3, tension: 0.3 },
        { label: "Pioneiros", data: est._estudosPioneirosPorMes, borderColor: "#eb6834", backgroundColor: "rgba(235,104,52,0.1)", borderWidth: 2, pointRadius: 3, tension: 0.3 },
      ],
    },
    options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } }, scales: { y: { beginAtZero: true } } },
  });
}

function renderEstatisticasAssistencia(est) {
  document.getElementById("estAssistLegenda").innerHTML = legendaHtml([{ cor: "#2a78d6", texto: "Meio de Semana" }, { cor: "#eb6834", texto: "Fim de Semana" }]);
  criarOuAtualizarChart("chartEstAssistencia", {
    type: "line",
    data: {
      labels: est.assistPorMes.map((m) => rotuloMesCurto(m.mes)),
      datasets: [
        { label: "Meio de Semana", data: est.assistPorMes.map((m) => m.meio), borderColor: "#2a78d6", backgroundColor: "rgba(42,120,214,0.1)", borderWidth: 2, pointRadius: 3, tension: 0.3, spanGaps: true },
        { label: "Fim de Semana", data: est.assistPorMes.map((m) => m.fds), borderColor: "#eb6834", backgroundColor: "rgba(235,104,52,0.1)", borderWidth: 2, pointRadius: 3, tension: 0.3, spanGaps: true },
      ],
    },
    options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } }, scales: { y: { beginAtZero: true } } },
  });
}

let ultimaEstatistica = null;

async function carregarEstatisticas() {
  const status = document.getElementById("estatisticasStatus");
  const mesInicio = document.getElementById("estMesInicio").value;
  const mesFim = document.getElementById("estMesFim").value;
  if (!mesInicio || !mesFim || mesInicio > mesFim) { status.textContent = "Selecione um período válido (De ≤ Até)."; return; }

  const est = await calcularEstatisticas(mesInicio, mesFim, status);

  // Estudos de publicadores/pioneiros mês a mês (pro gráfico da seção "Estudos bíblicos")
  est._estudosPublicadoresPorMes = [];
  est._estudosPioneirosPorMes = [];
  const { dadosPorMes } = await buscarDadosPeriodo(est.meses);
  est.meses.forEach((mes) => {
    const d = dadosPorMes[mes];
    const ebPub = (d.publicadores || []).filter((r) => r.Status === "Sim" || r.Status === "Não").reduce((s, r) => s + (Number(r.EB) || 0), 0);
    const ebPioReg = (d.pioneirosRegulares || []).reduce((s, r) => s + (Number(r.EB) || 0), 0);
    const ebAux = (d.publicadores || []).filter((r) => r.Status === "Pion. Aux.").reduce((s, r) => s + (Number(r.EB) || 0), 0)
      + (d.pioneirosAuxiliares || []).filter((r) => !r.CadastroId).reduce((s, r) => s + (Number(r.EB) || 0), 0);
    est._estudosPublicadoresPorMes.push(ebPub);
    est._estudosPioneirosPorMes.push(ebPioReg + ebAux);
  });

  ultimaEstatistica = est;
  renderEstatisticasPublicadores(est);
  renderEstatisticasPioneiros(est);
  renderEstatisticasAuxiliares(est);
  renderEstatisticasEstudos(est);
  renderEstatisticasAssistencia(est);
  status.textContent = `Período: ${rotuloMesCurto(mesInicio)} a ${rotuloMesCurto(mesFim)} (${est.meses.length} mês(es))`;
}

document.getElementById("estAnoServicoSelect")?.addEventListener("change", () => {
  const anoInicio = Number(document.getElementById("estAnoServicoSelect").value);
  document.getElementById("estMesInicio").value = `${anoInicio}-09`;
  document.getElementById("estMesFim").value = `${anoInicio + 1}-08`;
  carregarEstatisticas().catch((err) => {
    console.error(err);
    document.getElementById("estatisticasStatus").textContent = "Erro ao carregar estatísticas: " + err.message;
  });
});
document.getElementById("btnCarregarEstatisticas")?.addEventListener("click", () => {
  carregarEstatisticas().catch((err) => {
    console.error(err);
    document.getElementById("estatisticasStatus").textContent = "Erro ao carregar estatísticas: " + err.message;
  });
});

// ---- Comparar dois períodos ----
async function compararPeriodos() {
  const status = document.getElementById("compararStatus");
  const aIni = document.getElementById("compA_inicio").value;
  const aFim = document.getElementById("compA_fim").value;
  const bIni = document.getElementById("compB_inicio").value;
  const bFim = document.getElementById("compB_fim").value;
  if (!aIni || !aFim || !bIni || !bFim || aIni > aFim || bIni > bFim) {
    status.textContent = "Preencha os dois períodos corretamente (De ≤ Até em cada um).";
    return;
  }

  status.textContent = "Calculando…";
  document.getElementById("compararResultado").style.display = "none";

  const mesesA = mesesEntre(aIni, aFim);
  const mesesB = mesesEntre(bIni, bFim);
  const { dadosPorMes: dadosA } = await buscarDadosPeriodo(mesesA);
  const { dadosPorMes: dadosB } = await buscarDadosPeriodo(mesesB);

  const mediaGeral = (dadosPorMes, meses, tipo) => {
    let soma = 0, n = 0;
    meses.forEach((mes) => {
      (dadosPorMes[mes].assistencia || []).forEach((a) => {
        if (classificarReuniao(a.Data) === tipo) { soma += Number(a.Total) || 0; n++; }
      });
    });
    return n > 0 ? soma / n : 0;
  };

  const meioA = mediaGeral(dadosA, mesesA, "Meio de Semana");
  const fdsA = mediaGeral(dadosA, mesesA, "Fim de Semana");
  const meioB = mediaGeral(dadosB, mesesB, "Meio de Semana");
  const fdsB = mediaGeral(dadosB, mesesB, "Fim de Semana");
  const variacao = (a, b) => (a > 0 ? Math.round(((b - a) / a) * 100) : null);
  const varMeio = variacao(meioA, meioB);
  const varFds = variacao(fdsA, fdsB);
  const fmtVar = (v) => (v === null ? "" : `${v > 0 ? "+" : ""}${v}%`);

  document.getElementById("compararCards").innerHTML = [
    cardHtml({ label: "Período A — Meio de Semana", value: meioA.toFixed(1) }),
    cardHtml({ label: "Período A — Fim de Semana", value: fdsA.toFixed(1) }),
    cardHtml({ label: "Período B — Meio de Semana", value: meioB.toFixed(1), sub: fmtVar(varMeio) }),
    cardHtml({ label: "Período B — Fim de Semana", value: fdsB.toFixed(1), sub: fmtVar(varFds) }),
  ].join("");

  criarOuAtualizarChart("chartComparacaoBarras", {
    type: "bar",
    data: {
      labels: ["Meio de Semana", "Fim de Semana"],
      datasets: [
        { label: "Período A", data: [meioA, fdsA], backgroundColor: "#2a78d6", borderRadius: 4 },
        { label: "Período B", data: [meioB, fdsB], backgroundColor: "#eb6834", borderRadius: 4 },
      ],
    },
    options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } }, scales: { y: { beginAtZero: true } } },
  });

  const avisoEl = document.getElementById("compararMesAMesAviso");
  const graficosEl = document.getElementById("compararMesAMesGraficos");
  if (mesesA.length !== mesesB.length) {
    graficosEl.style.display = "none";
    avisoEl.textContent = "Detalhe mês a mês disponível só quando os dois períodos têm a mesma quantidade de meses.";
  } else if (mesesA.length <= 1) {
    graficosEl.style.display = "none";
    avisoEl.textContent = "Detalhe mês a mês disponível a partir de períodos com 2 meses ou mais.";
  } else {
    avisoEl.textContent = "";
    graficosEl.style.display = "grid";
    const labelsRel = mesesA.map((_, i) => `Mês ${i + 1}`);
    const serieMes = (dadosPorMes, meses, tipo) => meses.map((mes) => mediaAssistPorTipo(dadosPorMes[mes].assistencia || [], tipo));

    criarOuAtualizarChart("chartCompMeio", {
      type: "line",
      data: { labels: labelsRel, datasets: [
        { label: "Período A", data: serieMes(dadosA, mesesA, "Meio de Semana"), borderColor: "#2a78d6", backgroundColor: "rgba(42,120,214,0.1)", borderWidth: 2, pointRadius: 3, tension: 0.3, spanGaps: true },
        { label: "Período B", data: serieMes(dadosB, mesesB, "Meio de Semana"), borderColor: "#eb6834", backgroundColor: "rgba(235,104,52,0.1)", borderWidth: 2, pointRadius: 3, tension: 0.3, spanGaps: true },
      ]},
      options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } }, scales: { y: { beginAtZero: true } } },
    });
    criarOuAtualizarChart("chartCompFds", {
      type: "line",
      data: { labels: labelsRel, datasets: [
        { label: "Período A", data: serieMes(dadosA, mesesA, "Fim de Semana"), borderColor: "#2a78d6", backgroundColor: "rgba(42,120,214,0.1)", borderWidth: 2, pointRadius: 3, tension: 0.3, spanGaps: true },
        { label: "Período B", data: serieMes(dadosB, mesesB, "Fim de Semana"), borderColor: "#eb6834", backgroundColor: "rgba(235,104,52,0.1)", borderWidth: 2, pointRadius: 3, tension: 0.3, spanGaps: true },
      ]},
      options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } }, scales: { y: { beginAtZero: true } } },
    });
  }

  document.getElementById("compararResultado").style.display = "flex";
  status.textContent = "";
}

document.getElementById("btnCompararPeriodos")?.addEventListener("click", () => {
  compararPeriodos().catch((err) => {
    console.error(err);
    document.getElementById("compararStatus").textContent = "Erro ao comparar: " + err.message;
  });
});

preencherOpcoesAnoServico("estAnoServicoSelect");
{
  const anoAtualEst = Number(document.getElementById("estAnoServicoSelect")?.value);
  if (anoAtualEst) {
    document.getElementById("estMesInicio").value = `${anoAtualEst}-09`;
    document.getElementById("estMesFim").value = `${anoAtualEst + 1}-08`;
  }
}

// ---------------------------------------------------------------
// Inicialização
// ---------------------------------------------------------------
loadMonth(currentMonth);


if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("sw.js").catch(() => {});
  });
}
