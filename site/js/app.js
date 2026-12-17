import {
  APP_PUBLIC_CONFIG,
  decodeAccessPayload,
  encodeAccessPayload,
  escapeHtml,
  formatBRL,
  formatBytes,
  formatDocumento,
  formatNumberBR,
  sanitizeCsvCell,
  triggerBlobDownload,
} from "./config.js";
import { AppsScriptProvider, LocalApiProvider } from "./drive-providers.js";
import { applyFilters, buildSearchIndex, createDefaultFilters } from "./search-engine.js";
import { buildZipBlob } from "./zip-writer.js";
import {
  compactarFaixasNe,
  dataPorExtensoAbertura,
  formatarCodigoCapa,
  gerarCapaPdf,
  gerarIndicePdf,
  gerarTermoAberturaPdf,
  gerarTermoEncerramentoPdf,
  montarProcessoPdf,
  validarCronologiaDatas,
} from "./process-builder.js";
import {
  AUTORIDADES_PADRAO,
  FINALIDADES,
  FUNDAMENTOS_DISPENSA,
  FUNDAMENTOS_INEXIGIBILIDADE,
  MODALIDADES,
  MOTIVOS_ANULACAO,
  MOTIVOS_REFORCO,
  POSTOS,
  REQUISITANTES,
  TIPOS_EMPENHO,
  TIPOS_UNIDADE,
  UNIDADES_MEDIDA,
  gerarDiexPdf,
  inferirDadosDiexDasNes,
  montarUrlSiteRequisicoes,
  parseQuantidadeNum,
  parseValorReaisParaCentavos,
  recalcularTotaisDiex,
  validarDadosDiex,
} from "./diex-builder.js";

const STORAGE_KEYS = {
  appsUrl: "bcms_apps_url",
  appsUrlSession: "bcms_apps_url_session",
  appsTokenSession: "bcms_apps_token_session",
  chaveAparelho: "bcms_acervo_chave",
  oauthClient: "bcms_oauth_client",
  oauthFolder: "bcms_oauth_folder",
  procSignatario: "bcms_proc_signatario",
  procCarimbo: "bcms_proc_carimbo_ativo",
  procCarimboNum: "bcms_proc_carimbo_num",
  procCarimboRubrica: "bcms_proc_carimbo_rubrica",
  procDraftSession: "bcms_proc_draft_v1",
  diexPrefs: "bcms_diex_prefs_v1",
  diexDraftSession: "bcms_diex_draft_v1",
};

const state = {
  provider: null,
  database: null,
  index: null,
  filters: createDefaultFilters(),
  filtered: { items: [], matchedNes: [], matchedNcs: [], kpis: {} },
  page: 1,
  pageSize: 50,
  selectedIds: new Set(),
  maskCpf: false,
  currentItem: null,
  currentDocs: [],
  currentDocIdx: 0,
  currentPdfResult: null,
  currentObjectUrl: "",
  toastTimer: null,
  lastTriggerEl: null,
  brasaoBytes: null,
  rubricaImg: null,
  proc: {
    tipoProcesso: "principal", // principal | reforco | anulacao
    stage: "etapa1", // etapa1 | etapa2 | completo
    carimboAtivo: true,
    carimboNumerar: true,
    carimboRubrica: true,
    reqModo: "sem_req", // sem_req | com_req
    reservarFolhasReq: 0,
    pularCarimboReq: false,
    ncModo: "com_nc", // com_nc | sem_nc
    reservarFolhasNc: 0,
    pularCarimboNc: false,
    extraNcChaves: [],
    certModo: "com_cert", // com_cert | sem_cert
    reservarFolhasCert: 0,
    neModo: "com_ne", // com_ne | sem_ne
    reservarFolhasNe: 0,
    pularCarimboNe: false,
    neIds: [],
    capaCodigo: "",
    capaCodigoEditadoManual: false,
    dataRequisicaoIso: "",
    dataAssinaturaOdIso: "",
    objeto: "",
    fundamento: "Fundamentada na Lei 14.133/2021.",
    sigNome: "RAPHAEL MARTINS DE ARAUJO PAES",
    sigPosto: "Cap",
    sigCargo: "Presidente da Comissão Permanente de Licitações",
    pecas: [], // { uid, key, rotulo, origem: "gerado"|"acervo"|"local", doc?, bytes?, nomeArquivo?, include, meta? }
    outputBytes: null,
    outputFilename: "",
    outputUrl: "",
  },
  diex: {
    data: null,
    siteUrl: APP_PUBLIC_CONFIG.defaultRequisicoesSiteUrl,
    outputBytes: null,
    outputFilename: "",
    outputUrl: "",
    openedFromProcessModal: false,
    triggerEl: null,
  },
};

const $ = (id) => document.getElementById(id);

function showToast(msg, durationMs = 3800) {
  const el = $("toast");
  el.textContent = msg;
  el.classList.remove("hidden");
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => el.classList.add("hidden"), durationMs);
}

// ---------- Abertura: sem tela de login, o acervo carrega pelo link com a chave ----------

const ERRO_SEM_CHAVE = {
  titulo: "Primeiro acesso ao Acervo",
  texto:
    "Para primeiro acesso neste navegador, contate o desenvolvedor (3º Sgt De Campos, Aux SALC) para receber a chave ou o link de acesso. Depois de salvar uma vez, o Acervo abrirá automaticamente.",
  tentar: false,
};

const ERRO_SESSAO_ENCERRADA = {
  titulo: "Sessão encerrada",
  texto:
    "Para voltar ao Acervo, cole a chave de acesso abaixo ou abra novamente pelo link autorizado. Em caso de dúvida, contate o desenvolvedor.",
  tentar: false,
};

/** Traduz a falha de carga numa mensagem para quem está usando. */
function classificarErro(err) {
  const msg = String(err?.message || err || "");
  if (/token de acesso inválido/i.test(msg)) {
    return {
      titulo: "Chave de acesso inválida",
      texto:
        "A chave informada não vale mais. Contate o desenvolvedor para receber a chave atualizada do Acervo.",
      tentar: false,
    };
  }
  // Mensagens de falha de rede do Chrome, do Firefox e do Safari, nessa ordem.
  if (/failed to fetch|networkerror|load failed/i.test(msg)) {
    return {
      titulo: "Sem conexão com o acervo",
      texto: "O servidor do acervo não respondeu. Confira a internet e tente de novo.",
      tentar: true,
    };
  }
  return {
    titulo: "Não foi possível carregar o acervo",
    texto: msg || "Erro desconhecido.",
    tentar: true,
  };
}

function mostrarCarregando(passo = "Conectando ao acervo…") {
  $("connect-section").classList.remove("hidden");
  $("gate-carregando").classList.remove("hidden");
  $("gate-erro").classList.add("hidden");
  $("gate-passo").textContent = passo;
  $("conn-status-text").textContent = "Carregando…";
}

function mostrarErroAbertura({ titulo, texto, tentar }) {
  $("connect-section").classList.remove("hidden");
  $("gate-carregando").classList.add("hidden");
  $("gate-erro").classList.remove("hidden");
  $("gate-erro-titulo").textContent = titulo;
  $("gate-erro-texto").textContent = texto;
  $("gate-tentar").classList.toggle("hidden", !tentar);
  $("gate-chave-form")?.classList.toggle("hidden", Boolean(tentar));
  $("conn-status-text").textContent = "Desconectado";
}

/** Chave da sessão atual: { u, t } ou null. Procura na aba e depois no aparelho. */
function lerChave() {
  for (const ler of [
    () => ({
      u: sessionStorage.getItem(STORAGE_KEYS.appsUrlSession),
      t: sessionStorage.getItem(STORAGE_KEYS.appsTokenSession),
    }),
    () => JSON.parse(localStorage.getItem(STORAGE_KEYS.chaveAparelho) || "null") || {},
  ]) {
    try {
      const { u, t } = ler();
      if (typeof u === "string" && u && typeof t === "string" && t) return { u, t };
    } catch {}
  }
  return null;
}

/**
 * Guarda a chave que chegou pelo link (#acesso=...), para um recarregar da página
 * não pedir o link de novo.
 */
function guardarChave({ u, t }) {
  // Persiste na aba e no aparelho (localStorage) para que futuros acessos
  // (inclusive pelo Portal BCMS) abram direto sem precisar do link do grupo novamente.
  try {
    sessionStorage.setItem(STORAGE_KEYS.appsUrlSession, u);
    sessionStorage.setItem(STORAGE_KEYS.appsTokenSession, t);
  } catch {}
  try {
    localStorage.setItem(STORAGE_KEYS.chaveAparelho, JSON.stringify({ u, t }));
  } catch {}
}

function esquecerChave() {
  try {
    sessionStorage.removeItem(STORAGE_KEYS.appsUrlSession);
    sessionStorage.removeItem(STORAGE_KEYS.appsTokenSession);
    localStorage.removeItem(STORAGE_KEYS.chaveAparelho);
  } catch {}
}

let provedorDaAbertura = null; // para o botão "Tentar de novo"

async function abrirCom(provider) {
  provedorDaAbertura = provider;
  return connectWithProvider(provider);
}

function setConnectedUI(connected, statusLabel = "") {
  $("connect-section").classList.toggle("hidden", connected);
  $("workspace-section").classList.toggle("hidden", !connected);
  $("btn-share-link").classList.toggle(
    "hidden",
    !(connected && state.provider?.id === "apps_script")
  );
  $("btn-rebuild-local").classList.toggle(
    "hidden",
    !(connected && state.provider?.supportsRebuild)
  );
  $("btn-refresh").classList.toggle("hidden", !connected);
  $("btn-disconnect").classList.toggle("hidden", !connected);
  const pill = $("conn-status-pill");
  pill.classList.toggle("is-online", connected);
  $("conn-status-text").textContent = connected
    ? statusLabel || "Conectado ao Acervo"
    : "Desconectado do Drive";
}

async function connectWithProvider(provider) {
  mostrarCarregando();
  try {
    const res = await provider.loadDatabase((passo) => mostrarCarregando(passo));
    if (!res || !res.database || !Array.isArray(res.database.empenhos)) {
      throw new Error("Formato inválido de banco_consulta_bcms.json.");
    }
    state.provider = provider;
    applyLoadedDatabase(res.database, res.label || provider.label);
    return true;
  } catch (err) {
    mostrarErroAbertura(classificarErro(err));
    return false;
  }
}

function applyLoadedDatabase(database, statusLabel) {
  state.database = database;
  state.index = buildSearchIndex(database);
  state.selectedIds.clear();
  state.filters = createDefaultFilters();
  state.page = 1;

  const ex = database?.meta?.exercicio || 2026;
  const brandTitle = $("brand-title");
  if (brandTitle) brandTitle.textContent = `Acervo Digital SIAFI · BCMS ${ex}`;
  document.title = `Acervo Digital SIAFI — Consulta de Empenhos e Créditos · BCMS ${ex}`;

  populateFacetControls(database.filtros || {});
  syncControlsFromFilters();
  setConnectedUI(true, statusLabel);
  recomputeAndRender();
  showToast(
    `Base ${ex} carregada: ${database.empenhos.length} NEs e ${database.creditos.length} NCs prontas para consulta.`
  );
}

function populateFacetControls(f) {
  const fillSelect = (id, list, defaultLabel) => {
    const sel = $(id);
    sel.innerHTML = `<option value="">${escapeHtml(defaultLabel)}</option>`;
    for (const item of list || []) {
      const opt = document.createElement("option");
      opt.value = item.valor;
      opt.textContent = `${item.rotulo} (${item.qtd})`;
      sel.appendChild(opt);
    }
  };

  const fillDatalist = (id, list, useLabelAsValue = false) => {
    const dl = $(id);
    dl.innerHTML = "";
    for (const item of list || []) {
      const opt = document.createElement("option");
      opt.value = useLabelAsValue ? item.rotulo : item.valor;
      if (!useLabelAsValue && item.rotulo && item.rotulo !== item.valor) {
        opt.label = `${item.rotulo} (${item.qtd})`;
      } else {
        opt.label = `${item.qtd} registro(s)`;
      }
      dl.appendChild(opt);
    }
  };

  fillSelect("flt-ug", f.ugs, "Todas (160329 e 167329)");
  fillSelect("flt-modalidade", f.modalidades, "Todas as modalidades");
  fillSelect("flt-tipo-emp", f.tipos_empenho, "Todos os tipos");
  fillSelect("flt-mes", f.meses, "Todos os meses");

  // Situação combina situações de NE + status de NC
  const sitList = [
    ...(f.situacoes_ne || []),
    ...(f.status_nc || []),
  ];
  fillSelect("flt-situacao", sitList, "Todas as situações");

  // Seletores compactos diretamente no cabeçalho da tabela
  const colUg = $("col-flt-ug");
  colUg.innerHTML = '<option value="">UG</option>';
  for (const item of f.ugs || []) {
    const opt = document.createElement("option");
    opt.value = item.valor;
    opt.textContent = item.valor;
    colUg.appendChild(opt);
  }
  const colSit = $("col-flt-situacao");
  colSit.innerHTML = '<option value="">Situação</option>';
  for (const item of sitList) {
    const opt = document.createElement("option");
    opt.value = item.valor;
    opt.textContent = item.rotulo;
    colSit.appendChild(opt);
  }

  fillDatalist("dl-empresa", f.empresas, true);
  fillDatalist("dl-nc", f.ncs, false);
  fillDatalist("dl-pi", f.pis, true);
  fillDatalist("dl-nd", f.nds, true);
  fillDatalist("dl-ptres", f.ptres, false);
  fillDatalist("dl-fonte", f.fontes, false);
  fillDatalist("dl-ugr", f.ugrs, false);
  fillDatalist("dl-acao", f.acoes, false);
  fillDatalist("dl-emitente", f.ug_emitentes, true);
  fillDatalist("dl-pregao", f.pregoes, false);
  fillDatalist("dl-subelemento", f.subelementos, false);
}

const SORT_COL_DEFAULTS = {
  key: ["key_asc", "key_desc"],
  date: ["date_desc", "date_asc"],
  entity: ["entity_asc", "entity_desc"],
  class: ["pi_asc", "pi_desc"],
  status: ["status_asc", "status_desc"],
  val: ["val_desc", "val_asc"],
};

const SORT_COL_AXIS = {
  key: ["key_asc", "key_desc"],
  date: ["date_asc", "date_desc"],
  entity: ["entity_asc", "entity_desc"],
  class: ["pi_asc", "pi_desc"],
  status: ["status_asc", "status_desc"],
  val: ["val_asc", "val_desc"],
};

function updateSortIndicators() {
  const sort = state.filters.sort || "date_desc";
  document.querySelectorAll("thead th[data-sort-col]").forEach((th) => {
    const col = th.dataset.sortCol;
    const axis = SORT_COL_AXIS[col];
    const ind = th.querySelector(".sort-ind");
    if (axis && sort === axis[0]) {
      th.setAttribute("aria-sort", "ascending");
      if (ind) ind.textContent = "▲";
    } else if (axis && sort === axis[1]) {
      th.setAttribute("aria-sort", "descending");
      if (ind) ind.textContent = "▼";
    } else {
      th.setAttribute("aria-sort", "none");
      if (ind) ind.textContent = "⇅";
    }
  });
  const btnDir = $("btn-sort-dir");
  if (btnDir) {
    const isAsc = sort.endsWith("_asc");
    btnDir.textContent = isAsc ? "↑" : "↓";
    btnDir.title = isAsc
      ? "Ordem crescente — clique para alternar para decrescente"
      : "Ordem decrescente — clique para alternar para crescente";
  }
}

function syncColumnMirrorsFromFilters() {
  const f = state.filters;
  $("col-flt-doc").value = f.documento;
  $("col-flt-ug").value = f.ug;
  $("col-flt-entity").value = f.empresa;
  $("col-flt-class").value = f.classificacao;
  $("col-flt-situacao").value = f.situacao;
  $("col-flt-valmin").value = f.valMinReais;
}

function syncControlsFromFilters() {
  const f = state.filters;
  $("input-omnibox").value = f.query;
  $("btn-clear-search").classList.toggle("hidden", !f.query);
  $("flt-ug").value = f.ug;
  $("flt-empresa").value = f.empresa;
  $("flt-nc").value = f.nc;
  $("flt-pi").value = f.pi;
  $("flt-nd").value = f.nd;
  $("flt-situacao").value = f.situacao;
  $("flt-ptres").value = f.ptres;
  $("flt-fonte").value = f.fonte;
  $("flt-ugr").value = f.ugr;
  $("flt-acao").value = f.acao;
  $("flt-emitente").value = f.ugEmitente;
  $("flt-modalidade").value = f.modalidade;
  $("flt-tipo-emp").value = f.tipoEmpenho;
  $("flt-pregao").value = f.pregao;
  $("flt-subelemento").value = f.subelemento;
  $("flt-mes").value = f.mes;
  $("flt-data-de").value = f.dataDe;
  $("flt-data-ate").value = f.dataAte;
  $("flt-val-min").value = f.valMinReais;
  $("flt-val-max").value = f.valMaxReais;
  $("flt-anexo").value = f.anexoFiltro;
  $("sort-select").value = f.sort;
  syncColumnMirrorsFromFilters();
  updateSortIndicators();

  document.querySelectorAll(".view-btn").forEach((b) => {
    b.classList.toggle("is-active", b.dataset.view === f.view);
  });
}

function readFiltersFromControls() {
  const f = state.filters;
  f.query = $("input-omnibox").value;
  $("btn-clear-search").classList.toggle("hidden", !f.query);
  f.ug = $("flt-ug").value;
  f.empresa = $("flt-empresa").value;
  f.nc = $("flt-nc").value;
  f.pi = $("flt-pi").value;
  f.nd = $("flt-nd").value;
  f.situacao = $("flt-situacao").value;
  f.ptres = $("flt-ptres").value;
  f.fonte = $("flt-fonte").value;
  f.ugr = $("flt-ugr").value;
  f.acao = $("flt-acao").value;
  f.ugEmitente = $("flt-emitente").value;
  f.modalidade = $("flt-modalidade").value;
  f.tipoEmpenho = $("flt-tipo-emp").value;
  f.pregao = $("flt-pregao").value;
  f.subelemento = $("flt-subelemento").value;
  f.mes = $("flt-mes").value;
  f.dataDe = $("flt-data-de").value;
  f.dataAte = $("flt-data-ate").value;
  f.valMinReais = $("flt-val-min").value;
  f.valMaxReais = $("flt-val-max").value;
  f.anexoFiltro = $("flt-anexo").value;
  f.sort = $("sort-select").value;
  syncColumnMirrorsFromFilters();
  updateSortIndicators();
}

function recomputeAndRender() {
  if (!state.index) return;
  state.filtered = applyFilters(state.index, state.filters);
  const totalPages = Math.max(1, Math.ceil(state.filtered.items.length / state.pageSize));
  if (state.page > totalPages) state.page = totalPages;
  renderKPIs();
  renderActiveChips();
  renderResults();
}

function formatValorLgpd(centavos, sigiloLgpd) {
  if (sigiloLgpd || centavos === null || centavos === undefined) {
    return "Oculto (LGPD)";
  }
  return formatBRL(centavos);
}

function renderKPIs() {
  const { kpis } = state.filtered;
  const meta = state.database?.meta || {};
  $("badge-count-all").textContent = String(kpis.qtdNes + kpis.qtdNcs);
  $("badge-count-ne").textContent = String(kpis.qtdNes);
  $("badge-count-nc").textContent = String(kpis.qtdNcs);

  $("kpi-qtd-total").textContent = String(kpis.qtdTotal);
  $("kpi-qtd-sub").textContent = `${kpis.qtdNes} NE(s) · ${kpis.qtdNcs} NC(s)` +
    (kpis.qtdSigiloLgpd > 0 ? ` · ${kpis.qtdSigiloLgpd} em sigilo LGPD` : "");
  $("kpi-val-empenhado").textContent = formatBRL(kpis.totalEmpenhadoC);
  $("kpi-empresas-sub").textContent =
    `${kpis.empresasUnicas} empresa(s) pública(s)` +
    (kpis.qtdNesSigiloLgpd > 0 ? ` · ${kpis.qtdNesSigiloLgpd} NE(s) CPF ocultas` : "");
  $("kpi-val-credito").textContent = formatBRL(kpis.totalProvisionadoC);
  $("kpi-disp-sub").textContent =
    `Saldo disponível: ${formatBRL(kpis.totalDisponivelNcC)}` +
    (kpis.qtdNcsSigiloLgpd > 0 ? ` · ${kpis.qtdNcsSigiloLgpd} NC(s) CPF ocultas` : "");
  $("kpi-pdfs").textContent = `${kpis.qtdComPdf} / ${kpis.qtdTotal}`;
  $("kpi-base-meta").textContent = `Gerado em ${meta.gerado_em_br || "—"}`;
}

function updatePanelToggleLabel(activeCount) {
  const panelBtn = $("btn-toggle-panel-filters");
  const panelBody = $("filters-collapsible");
  if (!panelBtn || !panelBody) return;
  const collapsed = panelBody.classList.contains("is-collapsed");
  panelBtn.setAttribute("aria-expanded", collapsed ? "false" : "true");
  panelBtn.textContent = collapsed
    ? `Mostrar Filtros${activeCount > 0 ? ` (${activeCount})` : ""}`
    : "Ocultar Filtros";
}

function renderActiveChips() {
  const labels = [
    ["query", "Busca"],
    ["documento", "Documento"],
    ["ug", "UG"],
    ["empresa", "Favorecido/Emitente"],
    ["nc", "NC"],
    ["pi", "PI"],
    ["nd", "ND"],
    ["classificacao", "Classificação"],
    ["situacao", "Situação"],
    ["ptres", "PTRES"],
    ["fonte", "Fonte"],
    ["ugr", "UGR"],
    ["acao", "Ação"],
    ["ugEmitente", "Emitente"],
    ["modalidade", "Modalidade"],
    ["tipoEmpenho", "Tipo NE"],
    ["pregao", "Pregão"],
    ["subelemento", "Subelemento"],
    ["mes", "Mês"],
    ["dataDe", "De"],
    ["dataAte", "Até"],
    ["valMinReais", "Valor Mín"],
    ["valMaxReais", "Valor Máx"],
    ["anexoFiltro", "Documento"],
  ];

  const container = $("active-chips");
  container.innerHTML = "";
  let count = 0;

  for (const [key, title] of labels) {
    const val = state.filters[key];
    if (!val) continue;
    count++;
    const chip = document.createElement("span");
    chip.className = "filter-chip";
    chip.innerHTML = `<span>${escapeHtml(title)}: <strong>${escapeHtml(val)}</strong></span>`;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.setAttribute("aria-label", `Remover filtro ${title}`);
    btn.textContent = "×";
    btn.addEventListener("click", () => {
      state.filters[key] = "";
      state.page = 1;
      syncControlsFromFilters();
      recomputeAndRender();
    });
    chip.appendChild(btn);
    container.appendChild(chip);
  }

  $("btn-reset-filters").classList.toggle("hidden", count === 0);
  const colClear = $("btn-col-clear");
  if (colClear) colClear.disabled = count === 0;
  updatePanelToggleLabel(count);
}

function statusBadgeClass(item) {
  if (item._kind === "NC") {
    if (item.valor_disponivel_c > 0) return "badge-ok";
    if (String(item.status_execucao).toLowerCase().includes("anulad")) return "badge-danger";
    return "badge-neutral";
  }
  switch (item.situacao) {
    case "TOTALMENTE_ANULADO":
      return "badge-danger";
    case "PARCIALMENTE_ANULADO":
    case "MISTO":
      return "badge-warn";
    case "REFORCADO":
      return "badge-ok";
    default:
      return "badge-neutral";
  }
}

function getVisiblePageItems() {
  const total = state.filtered.items.length;
  const totalPages = Math.max(1, Math.ceil(total / state.pageSize));
  const start = (state.page - 1) * state.pageSize;
  const end = Math.min(total, start + state.pageSize);
  return {
    slice: state.filtered.items.slice(start, end),
    start,
    end,
    total,
    totalPages,
  };
}

function updateSelectedUI() {
  const selectedItems = Array.from(state.selectedIds)
    .map((id) => findItemById(id))
    .filter(Boolean);
  const withDocsCount = selectedItems.filter((it) => !it.sigilo_lgpd && it.documentos?.length).length;
  const selectedNesCount = selectedItems.filter((it) => it._kind === "NE" && !it.sigilo_lgpd).length;

  $("selected-count-badge").textContent = `(${withDocsCount})`;
  $("btn-download-zip").disabled = withDocsCount === 0;
  $("selected-ne-badge").textContent = `(${selectedNesCount})`;
  $("btn-montar-processo").disabled = selectedNesCount === 0;
}

function certBadgeForNe(ne) {
  if (!ne || ne.sigilo_lgpd || ne.favorecido_tipo !== "CNPJ") return "";
  const st = ne.certidoes_resumo?.status;
  if (st === "CONFORME_DATA_EXATA") {
    return '<span class="badge badge-ok" title="Certidões completas na mesma data de emissão da NE">Cert. OK</span>';
  }
  if (st === "IRREGULAR") {
    return '<span class="badge badge-danger" title="Certidão irregular ou vencida no SICAF">Cert. Irregular</span>';
  }
  if (st === "INCOMPLETA") {
    return `<span class="badge badge-warn" title="${escapeHtml(ne.certidoes_resumo?.status_rotulo || "")}">Cert. Incompleta</span>`;
  }
  if (st === "DATA_DIVERGENTE") {
    return `<span class="badge badge-warn" title="${escapeHtml(ne.certidoes_resumo?.status_rotulo || "")}">Cert. Data ≠</span>`;
  }
  return '<span class="badge badge-neutral" title="Sem certidões anexadas para este CNPJ">Sem Cert.</span>';
}

function assinaturaBadgeForNe(ne) {
  if (!ne || ne.sigilo_lgpd) return "";
  if (ne.status_assinatura === "PENDENTE_ASSINATURA") {
    return '<span class="badge badge-warn" title="Emitida no Tesouro Gerencial e ainda pendente de assinatura pelo OD">Aguardando OD</span>';
  }
  if (ne.status_assinatura === "ASSINADA_SEM_PDF") {
    return '<span class="badge badge-warn" title="Consta assinada no TG, mas o PDF ainda não foi baixado para Empenhos/">Assinada (s/ PDF)</span>';
  }
  return "";
}

function renderResults() {
  const { slice, start, end, total, totalPages } = getVisiblePageItems();
  $("results-count-label").textContent = total
    ? `Exibindo ${start + 1}–${end} de ${total} documento(s)`
    : "0 documento encontrado";
  $("page-indicator").textContent = `Página ${state.page} de ${totalPages}`;
  $("btn-prev-page").disabled = state.page <= 1;
  $("btn-next-page").disabled = state.page >= totalPages;

  const tbody = $("results-tbody");
  const mobileWrap = $("mobile-cards");
  tbody.innerHTML = "";
  mobileWrap.innerHTML = "";
  $("empty-state").classList.toggle("hidden", total > 0);

  const visibleSelectable = slice.filter((it) => !it.sigilo_lgpd);
  const allVisibleSelected =
    visibleSelectable.length > 0 && visibleSelectable.every((it) => state.selectedIds.has(it.id));
  $("chk-select-all").checked = allVisibleSelected;

  for (const item of slice) {
    const isNE = item._kind === "NE";
    const isLgpd = Boolean(item.sigilo_lgpd);
    const mainDoc = !isLgpd ? (item.documentos || [])[0] || null : null;
    const hasDocs = Boolean(mainDoc);
    const badgeCls = statusBadgeClass(item);

    // Tabela Desktop
    const tr = document.createElement("tr");
    const entityName = isNE
      ? item.favorecido_nome || "—"
      : `${item.ug_emitente} · ${item.nome_emitente || "UG Emitente"}`;
    const entitySub = isNE
      ? isLgpd
        ? "CPF Oculto (LGPD)"
        : formatDocumento(item.favorecido_doc, item.favorecido_tipo, state.maskCpf)
      : `Favorece: ${(item.ugs_favorecidas || []).join(", ") || "BCMS"}`;

    const classMain = isNE
      ? `${item.pi || "—"} · ND ${item.nd || "—"}`
      : `${(item.pis || []).slice(0, 2).join(", ") || "—"} · ND ${(item.nds || []).slice(0, 2).join(", ") || "—"}`;
    const classSub = isNE
      ? `PTRES ${item.ptres || "—"} · ${item.pregao ? "PE " + item.pregao : item.tipo_empenho || ""}`
      : `PTRES ${(item.ptres || []).slice(0, 2).join(", ") || "—"} · Ação ${item.acao || "—"}`;

    const linkText = isNE
      ? item.nc_vinculada
        ? `NC: ${item.nc_vinculada}${item.diex_label ? " · " + item.diex_label : ""}`
        : item.diex_label || "Sem NC citada"
      : `${(item.nes_vinculadas || []).length} NE(s) vinculada(s)`;
    const statusText = isNE
      ? item.situacao_rotulo
      : item.status_execucao || item.status || "Contabilizada";
    const valorFmt = isNE
      ? formatValorLgpd(item.valor_atual_c, isLgpd)
      : formatValorLgpd(item.valor_bcms_c, isLgpd);
    const valorSub = isLgpd
      ? "PDF restrito (LGPD)"
      : isNE
      ? item.tem_processo
        ? "c/ Processo"
        : item.tem_requisicao
        ? "c/ Requisição"
        : item.status_assinatura === "PENDENTE_ASSINATURA"
        ? "Etapa 1 (TG)"
        : ""
      : `Disp.: ${formatBRL(item.valor_disponivel_c)}`;
    const lgpdBadgeHtml = isLgpd ? ` <span class="badge badge-warn">Sigilo LGPD</span>` : "";
    const extraBadgesHtml = isNE && !isLgpd ? `${assinaturaBadgeForNe(item)}${certBadgeForNe(item)}` : "";

    tr.innerHTML = `
      <td>
        <input class="row-check" type="checkbox" data-check-id="${escapeHtml(item.id)}" ${
          state.selectedIds.has(item.id) ? "checked" : ""
        } ${isLgpd ? "disabled" : ""} aria-label="Selecionar ${escapeHtml(item.chave)}">
      </td>
      <td>
        <span class="badge ${isNE ? "badge-ne" : "badge-nc"}">${isNE ? "NE" : "NC"}</span>
        <button type="button" class="doc-key-btn" data-open-id="${escapeHtml(item.id)}">${escapeHtml(item.chave)}</button>
        <span class="cell-sub mono">v${escapeHtml(item.versao || "000")} · ${isLgpd ? "oculto (LGPD)" : `${escapeHtml(item.documentos?.length || 0)} arq.`}</span>
      </td>
      <td>
        <span>${escapeHtml(item.data_emissao || "—")}</span>
        <span class="cell-sub mono">UG ${escapeHtml(isNE ? item.ug : item.ug_principal || "160329")}</span>
      </td>
      <td>
        <div class="cell-clamp" title="${escapeHtml(entityName)}"><strong>${escapeHtml(entityName)}</strong></div>
        <span class="cell-sub mono">${escapeHtml(entitySub)}</span>
      </td>
      <td>
        <div class="cell-clamp" title="${escapeHtml(classMain)}">${escapeHtml(classMain)}</div>
        <span class="cell-sub">${escapeHtml(classSub)}</span>
      </td>
      <td>
        <div class="badges-inline">
          <span class="badge ${badgeCls}">${escapeHtml(statusText)}</span>${lgpdBadgeHtml}${extraBadgesHtml}
        </div>
        <span class="cell-sub mono">${escapeHtml(linkText)}</span>
      </td>
      <td class="cell-val">
        <strong class="mono">${escapeHtml(valorFmt)}</strong>
        ${valorSub ? `<span class="cell-sub mono">${escapeHtml(valorSub)}</span>` : ""}
      </td>
      <td>
        <div class="row-actions">
          <button type="button" class="icon-btn" data-open-id="${escapeHtml(item.id)}" title="Abrir ficha detalhada e visualizar PDF">
            Abrir
          </button>
          <button type="button" class="icon-btn" data-dl-id="${escapeHtml(item.id)}" ${
            hasDocs ? "" : "disabled"
          } title="${isLgpd ? "PDF ocultado pela LGPD (pagamento direto a militar)" : hasDocs ? "Baixar PDF oficial" : "PDF não disponível no acervo"}">
            PDF
          </button>
        </div>
      </td>
    `;
    tbody.appendChild(tr);

    // Card Mobile
    const card = document.createElement("article");
    card.className = "m-card";
    card.innerHTML = `
      <div class="m-card-head">
        <div>
          <span class="badge ${isNE ? "badge-ne" : "badge-nc"}">${isNE ? "NE" : "NC"}</span>
          <button type="button" class="doc-key-btn" data-open-id="${escapeHtml(item.id)}">${escapeHtml(item.chave)}</button>
          <span class="cell-sub mono">${escapeHtml(item.data_emissao || "—")} · UG ${escapeHtml(isNE ? item.ug : item.ug_principal || "160329")}</span>
        </div>
        <strong class="mono">${escapeHtml(valorFmt)}</strong>
      </div>
      <div><strong>${escapeHtml(entityName)}</strong></div>
      <div class="m-card-meta">
        <span>${escapeHtml(classMain)}</span>
        <span class="badge ${badgeCls}">${escapeHtml(statusText)}</span>${lgpdBadgeHtml}${extraBadgesHtml}
      </div>
      <div class="m-card-actions">
        <button type="button" class="btn btn-sm btn-primary" data-open-id="${escapeHtml(item.id)}">Detalhes &amp; PDF</button>
        ${isNE && !isLgpd ? `<button type="button" class="btn btn-sm" data-proc-id="${escapeHtml(item.id)}">Montar Processo</button>` : ""}
        <button type="button" class="btn btn-sm btn-emerald" data-dl-id="${escapeHtml(item.id)}" ${hasDocs ? "" : "disabled"}>Baixar PDF</button>
      </div>
    `;
    mobileWrap.appendChild(card);
  }

  updateSelectedUI();
}

function findItemById(id) {
  if (!state.index) return null;
  return state.index.neMap.get(id) || state.index.ncById.get(id) || null;
}

async function downloadPrimaryPdfForItem(item, triggerBtn = null) {
  const doc = (item.documentos || [])[0];
  if (!doc) {
    showToast("Este registro ainda não possui arquivo PDF vinculado no acervo.");
    return;
  }
  const orig = triggerBtn ? triggerBtn.textContent : "";
  if (triggerBtn) {
    triggerBtn.disabled = true;
    triggerBtn.textContent = "...";
  }
  try {
    const res = await state.provider.fetchPdf(doc);
    if (res.mode === "drive_link") {
      window.open(res.downloadUrl || res.previewUrl, "_blank", "noopener,noreferrer");
      showToast("Arquivo grande (>15 MB): download iniciado direto pelo Google Drive.");
    } else {
      triggerBlobDownload(res.blob, res.name || doc.nome_arquivo);
      showToast(`Download iniciado: ${doc.nome_arquivo}`);
    }
  } catch (err) {
    showToast(`Erro ao baixar PDF: ${err?.message || err}`, 5000);
  } finally {
    if (triggerBtn) {
      triggerBtn.disabled = false;
      triggerBtn.textContent = orig;
    }
  }
}

async function downloadSelectedAsZip() {
  const ids = Array.from(state.selectedIds);
  if (!ids.length || !state.provider) return;

  const progressBox = $("batch-progress");
  const progressText = $("batch-progress-text");
  const btnZip = $("btn-download-zip");
  btnZip.disabled = true;
  progressBox.classList.remove("hidden");

  const entries = [];
  const skipped = [];
  const usedNames = new Set();

  try {
    for (let i = 0; i < ids.length; i++) {
      const item = findItemById(ids[i]);
      if (!item || !item.documentos || !item.documentos.length) continue;
      const doc = item.documentos[0];
      progressText.textContent = `Baixando documento ${i + 1} de ${ids.length}: ${doc.nome_arquivo}...`;

      try {
        const res = await state.provider.fetchPdf(doc);
        if (res.mode === "drive_link") {
          skipped.push(`${doc.nome_arquivo} (>15 MB)`);
          continue;
        }
        const buf = new Uint8Array(await res.blob.arrayBuffer());
        let entryName = doc.nome_arquivo;
        if (usedNames.has(entryName)) {
          entryName = `${i + 1}_${entryName}`;
        }
        usedNames.add(entryName);
        entries.push({ name: entryName, data: buf });
      } catch (err) {
        skipped.push(`${doc.nome_arquivo} (${err?.message || "erro"})`);
      }
    }

    if (!entries.length) {
      showToast("Nenhum PDF pôde ser empacotado no ZIP.", 4500);
      return;
    }

    progressText.textContent = `Empacotando ${entries.length} PDF(s) em arquivo .ZIP...`;
    const zipBlob = buildZipBlob(entries);
    const stamp = new Date().toISOString().slice(0, 10);
    triggerBlobDownload(zipBlob, `Acervo_BCMS_${stamp}_${entries.length}docs.zip`);

    if (skipped.length) {
      showToast(
        `ZIP gerado com ${entries.length} arquivo(s). Ignorados: ${skipped.slice(0, 3).join(", ")}`,
        6000
      );
    } else {
      showToast(`ZIP gerado com ${entries.length} documento(s)!`);
    }
  } finally {
    progressBox.classList.add("hidden");
    updateSelectedUI();
  }
}

function exportFilteredCsv() {
  const items = state.filtered.items;
  if (!items.length) {
    showToast("Não há registros na consulta atual para exportar.");
    return;
  }

  const headers = [
    "Tipo",
    "UG",
    "Documento",
    "Versao",
    "Emissao",
    "Favorecido_ou_Emitente",
    "CNPJ_CPF_UG",
    "PI",
    "ND",
    "PTRES",
    "Fonte",
    "UGR",
    "Acao",
    "NC_ou_NEs_Vinculadas",
    "Modalidade",
    "Pregao",
    "Situacao",
    "Valor_BRL",
    "Qtd_Arquivos_PDF",
    "Descricao",
  ];

  const rows = [headers.map(sanitizeCsvCell).join(";")];
  for (const it of items) {
    const isNE = it._kind === "NE";
    const row = [
      it._kind,
      isNE ? it.ug : it.ug_principal,
      it.chave,
      it.versao,
      it.data_emissao,
      isNE ? it.favorecido_nome : it.nome_emitente,
      isNE
        ? it.sigilo_lgpd
          ? "OCULTO (LGPD)"
          : formatDocumento(it.favorecido_doc, it.favorecido_tipo, state.maskCpf)
        : it.ug_emitente,
      isNE ? it.pi : (it.pis || []).join(" | "),
      isNE ? it.nd : (it.nds || []).join(" | "),
      isNE ? it.ptres : (it.ptres || []).join(" | "),
      isNE ? it.fonte : (it.fontes || []).join(" | "),
      isNE ? it.ugr : (it.ugrs || []).join(" | "),
      it.acao,
      isNE ? it.nc_vinculada : (it.nes_vinculadas || []).join(" | "),
      isNE ? it.modalidade : it.tipo_nc,
      isNE ? it.pregao : "",
      isNE ? it.situacao_rotulo : it.status_execucao || it.status,
      formatValorLgpd(isNE ? it.valor_atual_c : it.valor_bcms_c, it.sigilo_lgpd),
      it.sigilo_lgpd ? "Oculto (LGPD)" : String((it.documentos || []).length),
      it.descricao,
    ];
    rows.push(row.map(sanitizeCsvCell).join(";"));
  }

  const csvContent = "\uFEFF" + rows.join("\r\n");
  const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8" });
  const stamp = new Date().toISOString().slice(0, 10);
  triggerBlobDownload(blob, `Consulta_BCMS_SIAFI_${stamp}.csv`);
  showToast(`Planilha CSV exportada (${items.length} linhas).`);
}

function revokePdfUrl() {
  if (state.currentObjectUrl) {
    URL.revokeObjectURL(state.currentObjectUrl);
    state.currentObjectUrl = "";
  }
}

async function openDocumentModal(item, triggerEl = null) {
  if (!item) return;
  if (triggerEl) state.lastTriggerEl = triggerEl;
  state.currentItem = item;
  state.currentDocs = item.sigilo_lgpd ? [] : item.documentos || [];
  state.currentDocIdx = 0;

  const isNE = item._kind === "NE";
  const badgeKind = $("modal-badge-kind");
  badgeKind.textContent = isNE ? `NE · UG ${item.ug}` : `NC · Emitente ${item.ug_emitente}`;
  badgeKind.className = `badge ${isNE ? "badge-ne" : "badge-nc"}`;

  $("modal-title").textContent = item.chave;
  const badgeStatus = $("modal-badge-status");
  badgeStatus.textContent = item.sigilo_lgpd
    ? "Sigilo LGPD"
    : isNE
    ? item.situacao_rotulo
    : item.status_execucao || item.status || "Contabilizada";
  badgeStatus.className = `badge ${item.sigilo_lgpd ? "badge-warn" : statusBadgeClass(item)}`;

  renderModalDetails(item);
  renderPdfDocTabs();

  $("doc-modal").classList.remove("hidden");
  document.body.style.overflow = "hidden";
  $("btn-modal-close").focus();

  if (state.currentDocs.length > 0) {
    await loadModalPdfAt(0);
  } else {
    revokePdfUrl();
    state.currentPdfResult = null;
    $("btn-pdf-download").disabled = true;
    $("btn-pdf-open-tab").disabled = true;
    $("pdf-viewer-stage").innerHTML = item.sigilo_lgpd
      ? `
      <div class="pdf-placeholder">
        <strong>🔒 Documento Protegido (LGPD)</strong>
        <span>Empenhos e créditos nominativos de pagamento direto a militares têm CPF, dados pessoais, valores e PDF ocultados.</span>
      </div>`
      : `
      <div class="pdf-placeholder">
        <strong>PDF Oficial ainda não disponível no acervo</strong>
        <span>Este registro existe na conciliação SIAFI/Tesouro Gerencial, mas o PDF correspondente ainda não foi extraído para a pasta de documentos.</span>
      </div>`;
  }
}

function closeDocumentModal() {
  $("doc-modal").classList.add("hidden");
  document.body.style.overflow = "";
  revokePdfUrl();
  $("pdf-viewer-stage").innerHTML = "";
  if (state.lastTriggerEl && typeof state.lastTriggerEl.focus === "function") {
    state.lastTriggerEl.focus();
  }
  state.lastTriggerEl = null;
}

function renderModalDetails(item) {
  const pane = $("modal-details-pane");
  if (item._kind === "NE") {
    const isLgpd = Boolean(item.sigilo_lgpd);
    const ncMatches = item.nc_vinculada
      ? state.index.ncByChave.get(item.nc_vinculada) || []
      : [];
    const docFav = isLgpd
      ? "OCULTO (LGPD)"
      : formatDocumento(item.favorecido_doc, item.favorecido_tipo, state.maskCpf);

    const itensHtml = (item.itens || []).length
      ? `
      <div class="detail-section">
        <h3>Itens Empenhados e Operações (${item.itens.length})</h3>
        <div style="overflow-x:auto;">
          <table class="mini-table">
            <thead>
              <tr>
                <th>Seq</th>
                <th>Descrição / Subelemento</th>
                <th>Operações</th>
                <th style="text-align:right;">Líquido</th>
              </tr>
            </thead>
            <tbody>
              ${item.itens
                .map(
                  (it) => `
                <tr>
                  <td class="mono">${escapeHtml(String(it.seq ?? "").padStart(3, "0"))}</td>
                  <td>
                    <strong>${escapeHtml(it.descricao || "—")}</strong>
                    <div style="color:var(--text-muted);margin-top:2px;">Sub ${escapeHtml(it.subelemento || "—")} · ${escapeHtml(it.subelemento_nome || "")}</div>
                  </td>
                  <td class="mono">
                    ${(it.operacoes || [])
                      .map(
                        (op) =>
                          `<div>${escapeHtml(op.data)} · ${escapeHtml(op.operacao)}: ${escapeHtml(formatNumberBR(op.quantidade))} × ${escapeHtml(formatNumberBR(op.valor_unitario))} = <strong>${escapeHtml(formatBRL(op.valor_total_c))}</strong></div>`
                      )
                      .join("")}
                  </td>
                  <td class="mono" style="text-align:right;white-space:nowrap;"><strong>${escapeHtml(formatBRL(it.valor_liquido_c))}</strong></td>
                </tr>`
                )
                .join("")}
            </tbody>
          </table>
        </div>
      </div>`
      : "";

    const siblings = (item.nes_mesma_requisicao || []).filter((id) => id !== item.id);
    const certRes = item.certidoes_resumo || {};
    const certsList = item.certidoes || [];
    const certSectionHtml = !isLgpd && item.favorecido_tipo === "CNPJ"
      ? `
      <div class="detail-section">
        <div class="section-head-inline">
          <h3>Certidões do Fornecedor (Data da NE: ${escapeHtml(item.data_emissao || "—")})</h3>
          ${certBadgeForNe(item)}
        </div>
        <div style="font-size:var(--fs-xs);color:var(--text-secondary);">
          ${escapeHtml(certRes.status_rotulo || "Sem certidões")} · ${certsList.length} arquivo(s) localizado(s) para o CNPJ.
          ${(certRes.alertas || []).length ? `<div style="color:var(--accent-rose-text);margin-top:4px;">Alertas: ${escapeHtml(certRes.alertas.join(" | "))}</div>` : ""}
        </div>
        ${
          certsList.length
            ? `<div style="display:flex;flex-direction:column;gap:4px;">
                ${certsList
                  .slice(0, 8)
                  .map(
                    (c) => `
                  <div class="proc-cert-row">
                    <span><strong>${escapeHtml(c.tipo_rotulo)}</strong> · ${escapeHtml(c.data_emissao || "—")} ${
                      c.mesma_data_emissao
                        ? '<span class="badge badge-ok">Data exata</span>'
                        : c.delta_dias !== null && c.delta_dias !== undefined
                        ? `<span class="badge badge-warn">${c.delta_dias > 0 ? "+" : ""}${c.delta_dias}d</span>`
                        : ""
                    }</span>
                    <span class="mono" style="color:var(--text-muted);">${escapeHtml(c.situacao || "VERIFICAR")}</span>
                  </div>`
                  )
                  .join("")}
              </div>`
            : ""
        }
        <div class="proc-upload-bar">
          <label class="btn btn-sm" for="input-modal-upload-cert" style="cursor:pointer;">
            + Anexar Certidões deste Fornecedor (PDF)
          </label>
          <input id="input-modal-upload-cert" type="file" accept="application/pdf" multiple class="sr-only">
          <span class="hint">${state.provider?.supportsUploadCertidao ? "Salva direto na pasta Certidoes/ do Acervo." : "Disponível para montagem imediata ou via Servidor Local / Apps Script."}</span>
        </div>
      </div>`
      : "";

    const diexBoxHtml = !isLgpd
      ? `
      <div class="diex-suggestion-box">
        <div>
          <strong style="font-size:var(--fs-sm);">Montagem de Processo (Etapa 1 / Completo)</strong>
          <div style="font-size:var(--fs-xs);color:var(--text-secondary);">
            ${escapeHtml(item.status_assinatura_rotulo || "")}
            ${item.data_requisicao_br ? ` · Req.: ${escapeHtml(item.data_requisicao_br)}` : ""}
            ${item.data_assinatura_od ? ` · Assin. OD: ${escapeHtml(item.data_assinatura_od)}` : ""}
          </div>
        </div>
        <div style="display:flex;gap:6px;flex-wrap:wrap;">
          <button type="button" class="btn btn-sm btn-primary" data-proc-id="${escapeHtml(item.id)}">Montar Processo desta NE</button>
          <button type="button" class="btn btn-sm" data-diex-ne="${escapeHtml(item.id)}">Gerar DIEx (Req./Ref./Anul.)</button>
          ${
            siblings.length
              ? `<button type="button" class="btn btn-sm btn-emerald" data-proc-group="${escapeHtml(item.id)}">Montar Processo do DIEx (${siblings.length + 1} NEs)</button>`
              : ""
          }
        </div>
      </div>`
      : "";

    pane.innerHTML = `
      ${diexBoxHtml}
      <div class="detail-section">
        <h3>Identificação e Favorecido</h3>
        <div class="kv-grid">
          <div class="kv-item"><span>Unidade Emitente</span><strong class="mono">${escapeHtml(item.ug_rotulo)}</strong></div>
          <div class="kv-item"><span>Emissão / Versão</span><strong class="mono">${escapeHtml(item.data_emissao || "—")} · v${escapeHtml(item.versao)}</strong></div>
          <div class="kv-item"><span>Assinatura pelo OD</span><strong class="mono">${escapeHtml(isLgpd ? "Oculto (LGPD)" : item.assinatura_od_data_hora || item.data_assinatura_od || item.status_assinatura_rotulo || "—")}</strong></div>
          <div class="kv-item"><span>Tipo de Empenho</span><strong>${escapeHtml(item.tipo_empenho || "—")}</strong></div>
          <div class="kv-item"><span>Favorecido</span><strong>${escapeHtml(item.favorecido_nome || "—")}</strong></div>
          <div class="kv-item"><span>${escapeHtml(item.favorecido_tipo || "Documento")}</span><strong class="mono">${escapeHtml(docFav)}</strong></div>
          <div class="kv-item"><span>Modalidade / Pregão</span><strong>${escapeHtml(item.modalidade || "—")} ${item.pregao ? `· ${escapeHtml(item.pregao)}` : ""}</strong></div>
          <div class="kv-item"><span>Requisição / DIEx</span><strong>${escapeHtml(isLgpd ? "Oculto (LGPD)" : item.diex_label || "—")} ${item.data_requisicao_br ? `(${escapeHtml(item.data_requisicao_br)})` : ""}</strong></div>
        </div>
      </div>

      ${certSectionHtml}

      <div class="detail-section">
        <h3>Valores da Nota de Empenho</h3>
        <div class="kv-grid">
          <div class="kv-item"><span>Valor Líquido Atual</span><strong class="mono" style="color:var(--accent-blue-text);font-size:var(--fs-md);">${escapeHtml(formatValorLgpd(item.valor_atual_c, isLgpd))}</strong></div>
          <div class="kv-item"><span>Incluído</span><strong class="mono">${escapeHtml(formatValorLgpd(item.valor_incluido_c, isLgpd))}</strong></div>
          <div class="kv-item"><span>Reforçado</span><strong class="mono">${escapeHtml(formatValorLgpd(item.valor_reforcado_c, isLgpd))}</strong></div>
          <div class="kv-item"><span>Anulado</span><strong class="mono">${escapeHtml(formatValorLgpd(item.valor_anulado_c, isLgpd))}</strong></div>
        </div>
        ${
          !isLgpd && item.cel_empenhado_c > 0
            ? `<div style="font-size:var(--fs-xs);color:var(--text-muted);border-top:1px solid var(--border-subtle);padding-top:8px;">
                Execução consolidada da célula (${escapeHtml(item.pi)} · ${escapeHtml(item.nd)}):
                Empenhado ${escapeHtml(formatBRL(item.cel_empenhado_c))} ·
                Liquidado ${escapeHtml(formatBRL(item.cel_liquidado_c))} (${escapeHtml(String(item.cel_pct_liquidado ?? 0))}%) ·
                Pago ${escapeHtml(formatBRL(item.cel_pago_c))}
              </div>`
            : ""
        }
      </div>

      <div class="detail-section">
        <h3>Classificação Orçamentária e Rastreabilidade</h3>
        <div class="kv-grid">
          <div class="kv-item"><span>Esfera / PTRES</span><strong class="mono">${escapeHtml(item.esfera || "—")} · ${escapeHtml(item.ptres || "—")}</strong></div>
          <div class="kv-item"><span>Fonte / UGR</span><strong class="mono">${escapeHtml(item.fonte || "—")} · ${escapeHtml(item.ugr || "—")}</strong></div>
          <div class="kv-item"><span>Plano Interno (PI)</span><strong class="mono">${escapeHtml(item.pi || "—")}</strong><span style="font-size:11px;color:var(--text-muted);">${escapeHtml(item.pi_desc || "")}</span></div>
          <div class="kv-item"><span>Natureza (ND)</span><strong class="mono">${escapeHtml(item.nd || "—")}</strong><span style="font-size:11px;color:var(--text-muted);">${escapeHtml(item.nd_desc || "")}</span></div>
          <div class="kv-item"><span>Ação / Processo (NUP)</span><strong class="mono">${escapeHtml(item.acao || "—")} · ${escapeHtml(isLgpd ? "Oculto (LGPD)" : item.processo_nup || "—")}</strong></div>
          <div class="kv-item"><span>Nota de Crédito (NC)</span>
            ${
              ncMatches.length
                ? `<div class="link-pills">${ncMatches
                    .map(
                      (nc) =>
                        `<button type="button" class="link-pill-btn" data-jump-id="${escapeHtml(nc.id)}">${escapeHtml(nc.chave)} (UG ${escapeHtml(nc.ug_emitente)})</button>`
                    )
                    .join("")}</div>`
                : `<strong class="mono">${escapeHtml(item.nc_vinculada || "Não citada")}</strong>`
            }
          </div>
        </div>
        ${item.prova_rastreabilidade ? `<div style="font-size:var(--fs-xs);color:var(--text-secondary);">Auditoria: <strong>${escapeHtml(item.prova_rastreabilidade)}</strong></div>` : ""}
      </div>

      <div class="detail-section">
        <h3>Descrição, Entrega e Responsáveis</h3>
        <p style="margin:0;font-size:var(--fs-sm);line-height:1.55;">${escapeHtml(item.descricao || "—")}</p>
        <div class="kv-grid">
          <div class="kv-item"><span>Local de Entrega</span><strong>${escapeHtml(isLgpd ? "Oculto (LGPD)" : item.local_entrega || "—")}</strong></div>
          <div class="kv-item"><span>Minuta / Amparo</span><strong>${escapeHtml(isLgpd ? "Oculto (LGPD)" : item.minuta || "—")} · ${escapeHtml(item.amparo || "")}</strong></div>
          <div class="kv-item"><span>Ordenador de Despesa</span><strong>${escapeHtml(isLgpd ? "Oculto (LGPD)" : item.ordenador || "—")}</strong></div>
          <div class="kv-item"><span>Responsável pela NE</span><strong>${escapeHtml(isLgpd ? "Oculto (LGPD)" : item.responsavel || "—")}</strong></div>
        </div>
      </div>

      ${itensHtml}
    `;
  } else {
    // NC Details
    const isLgpdNc = Boolean(item.sigilo_lgpd);
    const linkedNes = (item.nes_vinculadas || [])
      .map((neId) => state.index.neMap.get(neId))
      .filter(Boolean);

    const itensHtml = (item.itens || []).length
      ? `
      <div class="detail-section">
        <h3>Células de Destino para o BCMS (${item.itens.length})</h3>
        <div style="overflow-x:auto;">
          <table class="mini-table">
            <thead>
              <tr>
                <th>Seq / UG Fav.</th>
                <th>PTRES · Fonte · PI · ND · UGR</th>
                <th style="text-align:right;">Valor</th>
              </tr>
            </thead>
            <tbody>
              ${item.itens
                .map((it) =>
                  (it.destino || []).length
                    ? it.destino
                        .map(
                          (c) => `
                      <tr>
                        <td class="mono">${escapeHtml(String(it.seq))} · ${escapeHtml(it.ug_favorecida)}</td>
                        <td>
                          <span class="mono">PTRES ${escapeHtml(c.ptres)} · Fonte ${escapeHtml(c.fonte)} · UGR ${escapeHtml(c.ugr)}</span>
                          <div><strong>PI ${escapeHtml(c.pi || "—")}</strong> ${escapeHtml(c.pi_desc || "")} · <strong>ND ${escapeHtml(c.nd)}</strong> ${escapeHtml(c.nd_desc || "")}</div>
                        </td>
                        <td class="mono" style="text-align:right;white-space:nowrap;"><strong>${escapeHtml(formatValorLgpd(c.valor_c, isLgpdNc))}</strong></td>
                      </tr>`
                        )
                        .join("")
                    : `<tr>
                        <td class="mono">${escapeHtml(String(it.seq))} · ${escapeHtml(it.ug_favorecida)}</td>
                        <td>${escapeHtml(it.nome_favorecida)} (${escapeHtml(it.situacao)})</td>
                        <td class="mono" style="text-align:right;"><strong>${escapeHtml(formatValorLgpd(it.valor_c, isLgpdNc))}</strong></td>
                      </tr>`
                )
                .join("")}
            </tbody>
          </table>
        </div>
      </div>`
      : "";

    pane.innerHTML = `
      <div class="detail-section">
        <h3>Identificação da Nota de Crédito</h3>
        <div class="kv-grid">
          <div class="kv-item"><span>UG Emitente</span><strong class="mono">${escapeHtml(item.ug_emitente)} · ${escapeHtml(item.nome_emitente || "—")}</strong></div>
          <div class="kv-item"><span>UG(s) Favorecida(s) BCMS</span><strong class="mono">${escapeHtml((item.ugs_favorecidas || []).join(", ") || "—")}</strong></div>
          <div class="kv-item"><span>Data de Emissão</span><strong class="mono">${escapeHtml(item.data_emissao || "—")}</strong></div>
          <div class="kv-item"><span>Tipo / Operação</span><strong>${escapeHtml(item.tipo_nc || "—")}</strong></div>
          <div class="kv-item"><span>Status SIAFI</span><strong>${escapeHtml(item.status || "—")}</strong></div>
          <div class="kv-item"><span>Ação Orçamentária</span><strong class="mono">${escapeHtml(item.acao || "—")}</strong></div>
        </div>
      </div>

      <div class="detail-section">
        <h3>Execução Financeira do Crédito (BCMS)</h3>
        <div class="kv-grid">
          <div class="kv-item"><span>Valor no Documento</span><strong class="mono">${escapeHtml(formatValorLgpd(item.valor_bcms_c, isLgpdNc))}</strong></div>
          <div class="kv-item"><span>Provisionado Líquido</span><strong class="mono" style="color:var(--accent-blue-text);">${escapeHtml(formatValorLgpd(item.valor_provisionado_c, isLgpdNc))}</strong></div>
          <div class="kv-item"><span>Empenhado</span><strong class="mono">${escapeHtml(formatValorLgpd(item.valor_empenhado_c, isLgpdNc))}</strong></div>
          <div class="kv-item"><span>Saldo Disponível</span><strong class="mono" style="color:var(--accent-emerald-text);">${escapeHtml(formatValorLgpd(item.valor_disponivel_c, isLgpdNc))}</strong></div>
        </div>
      </div>

      <div class="detail-section">
        <h3>Classificação e Notas de Empenho Vinculadas (${linkedNes.length})</h3>
        <div class="kv-grid">
          <div class="kv-item"><span>PI(s)</span><strong class="mono">${escapeHtml((item.pis || []).join(", ") || "—")}</strong></div>
          <div class="kv-item"><span>ND(s)</span><strong class="mono">${escapeHtml((item.nds || []).join(", ") || "—")}</strong></div>
          <div class="kv-item"><span>PTRES</span><strong class="mono">${escapeHtml((item.ptres || []).join(", ") || "—")}</strong></div>
          <div class="kv-item"><span>Fontes</span><strong class="mono">${escapeHtml((item.fontes || []).join(", ") || "—")}</strong></div>
        </div>
        ${
          linkedNes.length
            ? `<div class="link-pills">${linkedNes
                .map(
                  (ne) =>
                    `<button type="button" class="link-pill-btn" data-jump-id="${escapeHtml(ne.id)}">${escapeHtml(ne.chave)} · ${escapeHtml(formatValorLgpd(ne.valor_atual_c, ne.sigilo_lgpd))}</button>`
                )
                .join("")}</div>`
            : `<span style="font-size:var(--fs-xs);color:var(--text-muted);">Nenhuma NE do BCMS referencia diretamente esta NC no momento.</span>`
        }
      </div>

      <div class="detail-section">
        <h3>Observação / Finalidade da NC</h3>
        <p style="margin:0;font-size:var(--fs-sm);line-height:1.55;">${escapeHtml(item.descricao || "—")}</p>
      </div>

      ${itensHtml}
    `;
  }
}

function renderPdfDocTabs() {
  const tabs = $("pdf-doc-tabs");
  tabs.innerHTML = "";
  if (!state.currentDocs.length) {
    tabs.innerHTML = `<span style="font-size:var(--fs-xs);color:var(--text-muted);">Sem arquivos anexos</span>`;
    return;
  }
  state.currentDocs.forEach((doc, idx) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `pdf-tab-btn ${idx === state.currentDocIdx ? "is-active" : ""}`;
    btn.textContent = `${doc.rotulo} (${formatBytes(doc.tamanho_bytes)})`;
    btn.addEventListener("click", () => loadModalPdfAt(idx));
    tabs.appendChild(btn);
  });
}

async function loadModalPdfAt(idx) {
  state.currentDocIdx = idx;
  renderPdfDocTabs();
  const doc = state.currentDocs[idx];
  const stage = $("pdf-viewer-stage");
  $("btn-pdf-download").disabled = true;
  $("btn-pdf-open-tab").disabled = true;
  revokePdfUrl();
  state.currentPdfResult = null;

  stage.innerHTML = `<div class="pdf-placeholder">Carregando <strong>${escapeHtml(doc.nome_arquivo)}</strong>...</div>`;

  try {
    const res = await state.provider.fetchPdf(doc);
    if (!state.currentItem || state.currentDocIdx !== idx) return;
    state.currentPdfResult = res;

    if (res.mode === "drive_link") {
      $("btn-pdf-download").disabled = false;
      $("btn-pdf-open-tab").disabled = false;
      stage.innerHTML = `
        <div class="pdf-placeholder">
          <strong>Documento extenso (${escapeHtml(formatBytes(res.size))})</strong>
          <span>Por exceder 15 MB na ponte Apps Script, abra ou baixe diretamente via Google Drive autenticado:</span>
          <div style="display:flex;gap:8px;flex-wrap:wrap;justify-content:center;">
            <a class="btn btn-primary" href="${escapeHtml(res.previewUrl)}" target="_blank" rel="noopener noreferrer">Visualizar no Drive</a>
            <a class="btn btn-emerald" href="${escapeHtml(res.downloadUrl)}" target="_blank" rel="noopener noreferrer">Baixar PDF</a>
          </div>
        </div>`;
      return;
    }

    const objUrl = URL.createObjectURL(res.blob);
    state.currentObjectUrl = objUrl;
    $("btn-pdf-download").disabled = false;
    $("btn-pdf-open-tab").disabled = false;

    const iframe = document.createElement("iframe");
    iframe.className = "pdf-iframe";
    iframe.title = doc.nome_arquivo;
    iframe.src = objUrl;
    stage.innerHTML = "";
    stage.appendChild(iframe);
  } catch (err) {
    stage.innerHTML = `
      <div class="pdf-placeholder">
        <strong>Falha ao carregar o PDF</strong>
        <span>${escapeHtml(err?.message || String(err))}</span>
      </div>`;
  }
}

function wireEvents() {
  $("gate-tentar").addEventListener("click", () => {
    if (provedorDaAbertura) abrirCom(provedorDaAbertura);
  });

  $("btn-rebuild-local").addEventListener("click", async () => {
    if (!state.provider?.supportsRebuild) return;
    const btn = $("btn-rebuild-local");
    const orig = btn.textContent;
    btn.disabled = true;
    btn.textContent = "Reindexando...";
    try {
      await state.provider.rebuildDatabase();
      const res = await state.provider.refresh();
      applyLoadedDatabase(res.database, res.label || state.provider.label);
      showToast("Acervo, TG e Certidões reindexados com sucesso!");
    } catch (err) {
      showToast(`Falha ao reindexar: ${err?.message || err}`, 5500);
    } finally {
      btn.disabled = false;
      btn.textContent = orig;
    }
  });

  $("btn-refresh").addEventListener("click", async () => {
    if (!state.provider) return;
    const btn = $("btn-refresh");
    btn.disabled = true;
    btn.textContent = "Atualizando...";
    try {
      const res = await state.provider.refresh();
      applyLoadedDatabase(res.database, res.label || state.provider.label);
    } catch (err) {
      showToast(`Falha ao atualizar: ${err?.message || err}`, 5000);
    } finally {
      btn.disabled = false;
      btn.textContent = "Atualizar Base";
    }
  });

  $("btn-share-link").addEventListener("click", async () => {
    if (!state.provider || state.provider.id !== "apps_script") return;
    const encoded = encodeAccessPayload(state.provider.url, state.provider.token);
    const shareUrl = `${window.location.origin}${window.location.pathname}#acesso=${encoded}`;
    try {
      await navigator.clipboard.writeText(shareUrl);
      showToast(
        "Link direto de 1 clique copiado! Cole no grupo do batalhão. Quem não tiver este link não consegue acessar.",
        5500
      );
    } catch {
      window.prompt("Copie o link direto para o grupo do batalhão:", shareUrl);
    }
  });

  $("btn-disconnect").addEventListener("click", () => {
    state.provider = null;
    state.database = null;
    state.index = null;
    provedorDaAbertura = null;
    esquecerChave();
    setConnectedUI(false);
    closeDocumentModal();
    mostrarErroAbertura(ERRO_SESSAO_ENCERRADA);
  });

  // Busca e filtros
  let searchTimer = null;
  const triggerFilterUpdate = (debounce = false) => {
    clearTimeout(searchTimer);
    const run = () => {
      readFiltersFromControls();
      state.page = 1;
      recomputeAndRender();
    };
    if (debounce) {
      searchTimer = setTimeout(run, 140);
    } else {
      run();
    }
  };

  $("input-omnibox").addEventListener("input", () => triggerFilterUpdate(true));
  $("btn-clear-search").addEventListener("click", () => {
    $("input-omnibox").value = "";
    triggerFilterUpdate(false);
    $("input-omnibox").focus();
  });

  [
    "flt-ug",
    "flt-situacao",
    "flt-modalidade",
    "flt-tipo-emp",
    "flt-mes",
    "flt-data-de",
    "flt-data-ate",
    "flt-anexo",
    "sort-select",
  ].forEach((id) => $(id).addEventListener("change", () => triggerFilterUpdate(false)));

  [
    "flt-empresa",
    "flt-nc",
    "flt-pi",
    "flt-nd",
    "flt-ptres",
    "flt-fonte",
    "flt-ugr",
    "flt-acao",
    "flt-emitente",
    "flt-pregao",
    "flt-subelemento",
    "flt-val-min",
    "flt-val-max",
  ].forEach((id) => $(id).addEventListener("input", () => triggerFilterUpdate(true)));

  document.querySelectorAll(".view-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.filters.view = btn.dataset.view;
      state.page = 1;
      syncControlsFromFilters();
      recomputeAndRender();
    });
  });

  document.querySelectorAll(".preset-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.filters = createDefaultFilters();
      const p = btn.dataset.preset;
      if (p === "ug160") state.filters.ug = "160329";
      if (p === "ug167") state.filters.ug = "167329";
      if (p === "pendente_assinatura") {
        state.filters.view = "ne";
        state.filters.anexoFiltro = "pendente_assinatura";
      }
      if (p === "certidoes_ok") {
        state.filters.view = "ne";
        state.filters.anexoFiltro = "certidoes_ok";
      }
      if (p === "certidoes_pendentes") {
        state.filters.view = "ne";
        state.filters.anexoFiltro = "certidoes_pendentes";
      }
      if (p === "com_processo") {
        state.filters.view = "ne";
        state.filters.anexoFiltro = "com_processo";
      }
      if (p === "com_requisicao") {
        state.filters.view = "ne";
        state.filters.anexoFiltro = "com_requisicao";
      }
      if (p === "com_saldo_nc") {
        state.filters.view = "nc";
        state.filters.anexoFiltro = "com_saldo_nc";
      }
      if (p === "anuladas") {
        state.filters.view = "ne";
        state.filters.situacao = "Totalmente Anulada";
      }
      state.page = 1;
      syncControlsFromFilters();
      recomputeAndRender();
    });
  });

  const resetAll = () => {
    state.filters = createDefaultFilters();
    state.page = 1;
    syncControlsFromFilters();
    recomputeAndRender();
  };
  $("btn-reset-filters").addEventListener("click", resetAll);
  $("btn-empty-reset").addEventListener("click", resetAll);
  $("btn-col-clear").addEventListener("click", resetAll);

  // Ordenação clicável nas colunas da tabela e inversor de direção
  document.querySelectorAll(".th-sort-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const pair = SORT_COL_DEFAULTS[btn.dataset.sortCol];
      if (!pair) return;
      state.filters.sort = state.filters.sort === pair[0] ? pair[1] : pair[0];
      state.page = 1;
      syncControlsFromFilters();
      recomputeAndRender();
    });
  });

  $("btn-sort-dir").addEventListener("click", () => {
    const cur = state.filters.sort || "date_desc";
    if (cur.endsWith("_desc")) {
      state.filters.sort = cur.replace(/_desc$/, "_asc");
    } else if (cur.endsWith("_asc")) {
      state.filters.sort = cur.replace(/_asc$/, "_desc");
    }
    state.page = 1;
    syncControlsFromFilters();
    recomputeAndRender();
  });

  // Filtros inline nas colunas da tabela (espelhados em tempo real com os filtros superiores)
  let colTimer = null;
  const bindColInput = (colId, filterKey, mirrorTopId = null, immediate = false) => {
    const el = $(colId);
    if (!el) return;
    const applyCol = () => {
      state.filters[filterKey] = el.value;
      if (mirrorTopId && $(mirrorTopId)) {
        $(mirrorTopId).value = el.value;
      }
      state.page = 1;
      recomputeAndRender();
    };
    el.addEventListener(immediate ? "change" : "input", () => {
      clearTimeout(colTimer);
      if (immediate) applyCol();
      else colTimer = setTimeout(applyCol, 140);
    });
  };

  bindColInput("col-flt-doc", "documento");
  bindColInput("col-flt-ug", "ug", "flt-ug", true);
  bindColInput("col-flt-entity", "empresa", "flt-empresa");
  bindColInput("col-flt-class", "classificacao");
  bindColInput("col-flt-situacao", "situacao", "flt-situacao", true);
  bindColInput("col-flt-valmin", "valMinReais", "flt-val-min");

  $("btn-toggle-col-filters").addEventListener("click", () => {
    const row = $("table-filter-row");
    const btn = $("btn-toggle-col-filters");
    const hidden = row.classList.toggle("hidden");
    btn.setAttribute("aria-pressed", hidden ? "false" : "true");
    btn.textContent = hidden ? "Mostrar Filtros Tabela" : "Filtros na Tabela";
  });

  $("btn-toggle-panel-filters").addEventListener("click", () => {
    $("filters-collapsible").classList.toggle("is-collapsed");
    const activeCount = $("active-chips").children.length;
    updatePanelToggleLabel(activeCount);
  });

  // Paginação
  $("page-size-select").addEventListener("change", () => {
    state.pageSize = Number($("page-size-select").value) || 50;
    state.page = 1;
    renderResults();
  });
  $("btn-prev-page").addEventListener("click", () => {
    if (state.page > 1) {
      state.page--;
      renderResults();
    }
  });
  $("btn-next-page").addEventListener("click", () => {
    const totalPages = Math.max(1, Math.ceil(state.filtered.items.length / state.pageSize));
    if (state.page < totalPages) {
      state.page++;
      renderResults();
    }
  });

  // Seleção em lote e ações na tabela/cards
  $("chk-select-all").addEventListener("change", (e) => {
    const checked = e.target.checked;
    const { slice } = getVisiblePageItems();
    for (const it of slice) {
      if (it.sigilo_lgpd) continue;
      if (checked) state.selectedIds.add(it.id);
      else state.selectedIds.delete(it.id);
    }
    renderResults();
  });

  const handleRowInteraction = (e) => {
    const chk = e.target.closest("[data-check-id]");
    if (chk) {
      const id = chk.dataset.checkId;
      if (chk.checked) state.selectedIds.add(id);
      else state.selectedIds.delete(id);
      updateSelectedUI();
      return;
    }
    const openBtn = e.target.closest("[data-open-id]");
    if (openBtn) {
      const it = findItemById(openBtn.dataset.openId);
      if (it) openDocumentModal(it, openBtn);
      return;
    }
    const procBtn = e.target.closest("[data-proc-id]");
    if (procBtn) {
      openProcessModal([procBtn.dataset.procId], procBtn);
      return;
    }
    const dlBtn = e.target.closest("[data-dl-id]");
    if (dlBtn) {
      const it = findItemById(dlBtn.dataset.dlId);
      if (it) downloadPrimaryPdfForItem(it, dlBtn);
    }
  };
  $("results-tbody").addEventListener("click", handleRowInteraction);
  $("mobile-cards").addEventListener("click", handleRowInteraction);

  $("btn-montar-processo").addEventListener("click", () => {
    const neIds = Array.from(state.selectedIds).filter((id) => {
      const it = findItemById(id);
      return it && it._kind === "NE" && !it.sigilo_lgpd;
    });
    if (!neIds.length) {
      showToast("Selecione ao menos uma Nota de Empenho (não-LGPD) para montar o processo.");
      return;
    }
    openProcessModal(neIds, $("btn-montar-processo"));
  });
  $("btn-download-zip").addEventListener("click", downloadSelectedAsZip);
  $("btn-export-csv").addEventListener("click", exportFilteredCsv);

  // Modal eventos
  $("btn-modal-close").addEventListener("click", closeDocumentModal);
  $("doc-modal").addEventListener("click", (e) => {
    if (e.target === $("doc-modal")) closeDocumentModal();
  });
  $("modal-details-pane").addEventListener("click", (e) => {
    const jump = e.target.closest("[data-jump-id]");
    if (jump) {
      const target = findItemById(jump.dataset.jumpId);
      if (target) openDocumentModal(target);
      else showToast("Documento referenciado não está indexado na base atual.");
      return;
    }
    const procOne = e.target.closest("[data-proc-id]");
    if (procOne) {
      closeDocumentModal();
      openProcessModal([procOne.dataset.procId], procOne);
      return;
    }
    const procGrp = e.target.closest("[data-proc-group]");
    if (procGrp) {
      const ne = findItemById(procGrp.dataset.procGroup);
      const ids = ne?.nes_mesma_requisicao?.length ? ne.nes_mesma_requisicao : [procGrp.dataset.procGroup];
      closeDocumentModal();
      openProcessModal(ids, procGrp);
      return;
    }
    const diexBtn = e.target.closest("[data-diex-ne]");
    if (diexBtn) {
      const id = diexBtn.dataset.diexNe;
      closeDocumentModal();
      openDiexModal([id], { triggerEl: diexBtn, fromProcessModal: false });
    }
  });
  $("modal-details-pane").addEventListener("change", async (e) => {
    if (e.target?.id === "input-modal-upload-cert" && state.currentItem?._kind === "NE") {
      const files = Array.from(e.target.files || []);
      e.target.value = "";
      if (!files.length) return;
      const ne = state.currentItem;
      await handleCertidoesUpload(files, ne.favorecido_doc_limpo, ne.favorecido_nome, [ne.id]);
      renderModalDetails(ne);
      state.currentDocs = ne.sigilo_lgpd ? [] : ne.documentos || [];
      renderPdfDocTabs();
    }
  });

  $("btn-pdf-download").addEventListener("click", () => {
    const res = state.currentPdfResult;
    const doc = state.currentDocs[state.currentDocIdx];
    if (!res || !doc) return;
    if (res.mode === "drive_link") {
      window.open(res.downloadUrl || res.previewUrl, "_blank", "noopener,noreferrer");
    } else {
      triggerBlobDownload(res.blob, res.name || doc.nome_arquivo);
    }
  });

  $("btn-pdf-open-tab").addEventListener("click", () => {
    const res = state.currentPdfResult;
    if (!res) return;
    if (res.mode === "drive_link") {
      window.open(res.previewUrl, "_blank", "noopener,noreferrer");
    } else if (state.currentObjectUrl) {
      window.open(state.currentObjectUrl, "_blank", "noopener,noreferrer");
    }
  });

  $("btn-modal-copy").addEventListener("click", async () => {
    const it = state.currentItem;
    if (!it) return;
    const isNE = it._kind === "NE";
    const summary = isNE
      ? `${it.chave} | UG ${it.ug} | ${it.favorecido_nome} (${it.sigilo_lgpd ? "OCULTO (LGPD)" : formatDocumento(it.favorecido_doc, it.favorecido_tipo, state.maskCpf)}) | PI ${it.pi} | ND ${it.nd} | NC ${it.nc_vinculada || "-"} | ${formatValorLgpd(it.valor_atual_c, it.sigilo_lgpd)}`
      : `${it.chave} | Emitente ${it.ug_emitente} (${it.nome_emitente}) | PI ${(it.pis || []).join(",")} | ND ${(it.nds || []).join(",")} | Valor ${formatValorLgpd(it.valor_bcms_c, it.sigilo_lgpd)} | Disponível ${formatValorLgpd(it.valor_disponivel_c, it.sigilo_lgpd)}`;
    try {
      await navigator.clipboard.writeText(summary);
      showToast("Resumo copiado para a área de transferência.");
    } catch {
      showToast("Não foi possível copiar automaticamente.");
    }
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !$("diex-modal").classList.contains("hidden")) {
      closeDiexModal();
      return;
    }
    if (e.key === "Escape" && !$("process-modal").classList.contains("hidden")) {
      closeProcessModal();
      return;
    }
    if (e.key === "Escape" && !$("doc-modal").classList.contains("hidden")) {
      closeDocumentModal();
      return;
    }
    if (
      (e.key === "/" || ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k")) &&
      !$("workspace-section").classList.contains("hidden") &&
      $("doc-modal").classList.contains("hidden") &&
      $("process-modal").classList.contains("hidden") &&
      $("diex-modal").classList.contains("hidden")
    ) {
      const tag = document.activeElement?.tagName;
      if (e.key === "/" && (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT")) return;
      e.preventDefault();
      $("input-omnibox").focus();
    }
  });

  wireProcessModalEvents();
  wireDiexModalEvents();
}

// ==========================================================================
// MONTADOR DE PROCESSOS EM 2 ETAPAS + UPLOAD DE CERTIDÕES
// ==========================================================================
async function ensureBrasaoBytes() {
  if (state.brasaoBytes) return state.brasaoBytes;
  try {
    const res = await fetch("assets/brasao_armas.png");
    if (res.ok) {
      state.brasaoBytes = new Uint8Array(await res.arrayBuffer());
      return state.brasaoBytes;
    }
  } catch {}
  return null;
}

async function decodeBlobToImage(blob) {
  if (!blob) return null;
  const url = URL.createObjectURL(blob);
  try {
    return await new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error("Falha ao decodificar imagem da rubrica."));
      img.src = url;
    });
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function ensureRubricaImage() {
  if (state.rubricaImg) return state.rubricaImg;
  let blob = null;
  if (typeof state.provider?.fetchRubricaPng === "function") {
    try {
      blob = await state.provider.fetchRubricaPng();
    } catch {}
  }
  if (!blob) {
    try {
      const res = await fetch("assets/rubrica.png");
      if (res.ok) blob = await res.blob();
    } catch {}
  }
  if (!blob) return null;
  try {
    state.rubricaImg = await decodeBlobToImage(blob);
    return state.rubricaImg;
  } catch {
    return null;
  }
}

async function getRubricaForStamp() {
  if (!state.proc.carimboAtivo || !state.proc.carimboRubrica) return null;
  return await ensureRubricaImage();
}

function loadSavedSignatario() {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.procSignatario);
    if (raw) {
      const obj = JSON.parse(raw);
      if (obj.sigNome) state.proc.sigNome = obj.sigNome;
      if (obj.sigPosto) state.proc.sigPosto = obj.sigPosto;
      if (obj.sigCargo) state.proc.sigCargo = obj.sigCargo;
    }
    const car = localStorage.getItem(STORAGE_KEYS.procCarimbo);
    state.proc.carimboAtivo = car === null ? true : car === "1";
    const carNum = localStorage.getItem(STORAGE_KEYS.procCarimboNum);
    state.proc.carimboNumerar = carNum === null ? true : carNum === "1";
    const carRub = localStorage.getItem(STORAGE_KEYS.procCarimboRubrica);
    state.proc.carimboRubrica = carRub === null ? true : carRub === "1";
  } catch {}
}

function saveSignatario() {
  try {
    localStorage.setItem(
      STORAGE_KEYS.procSignatario,
      JSON.stringify({
        sigNome: state.proc.sigNome,
        sigPosto: state.proc.sigPosto,
        sigCargo: state.proc.sigCargo,
      })
    );
  } catch {}
}

function saveProcessDraftSession() {
  if (!state.proc.neIds.length) return;
  try {
    sessionStorage.setItem(
      STORAGE_KEYS.procDraftSession,
      JSON.stringify({
        neIds: state.proc.neIds,
        tipoProcesso: state.proc.tipoProcesso,
        stage: state.proc.stage,
        capaCodigo: state.proc.capaCodigo,
        capaCodigoEditadoManual: state.proc.capaCodigoEditadoManual,
        dataRequisicaoIso: state.proc.dataRequisicaoIso,
        dataAssinaturaOdIso: state.proc.dataAssinaturaOdIso,
        objeto: state.proc.objeto,
        fundamento: state.proc.fundamento,
        reqModo: state.proc.reqModo,
        reservarFolhasReq: state.proc.reservarFolhasReq,
        pularCarimboReq: state.proc.pularCarimboReq,
        ncModo: state.proc.ncModo,
        reservarFolhasNc: state.proc.reservarFolhasNc,
        pularCarimboNc: state.proc.pularCarimboNc,
        extraNcChaves: state.proc.extraNcChaves,
        certModo: state.proc.certModo,
        reservarFolhasCert: state.proc.reservarFolhasCert,
        neModo: state.proc.neModo,
        reservarFolhasNe: state.proc.reservarFolhasNe,
        pularCarimboNe: state.proc.pularCarimboNe,
      })
    );
  } catch {}
}

function setCarimboAtivo(ativo) {
  state.proc.carimboAtivo = Boolean(ativo);
  const btn = $("btn-toggle-carimbo");
  if (btn) {
    btn.setAttribute("aria-pressed", state.proc.carimboAtivo ? "true" : "false");
    btn.textContent = state.proc.carimboAtivo
      ? "Carimbo Fls.: ATIVADO"
      : "Carimbo Fls.: DESATIVADO";
  }
  const btnNum = $("btn-toggle-carimbo-num");
  if (btnNum) {
    btnNum.disabled = !state.proc.carimboAtivo;
  }
  const btnRub = $("btn-toggle-carimbo-rubrica");
  if (btnRub) {
    btnRub.disabled = !state.proc.carimboAtivo;
  }
  try {
    localStorage.setItem(STORAGE_KEYS.procCarimbo, state.proc.carimboAtivo ? "1" : "0");
  } catch {}
}

function setCarimboNumerar(numerar) {
  state.proc.carimboNumerar = Boolean(numerar);
  const btnNum = $("btn-toggle-carimbo-num");
  if (btnNum) {
    btnNum.setAttribute("aria-pressed", state.proc.carimboNumerar ? "true" : "false");
    btnNum.textContent = state.proc.carimboNumerar
      ? "Nº no Carimbo: Automático"
      : "Nº no Carimbo: Em branco";
    btnNum.disabled = !state.proc.carimboAtivo;
  }
  try {
    localStorage.setItem(STORAGE_KEYS.procCarimboNum, state.proc.carimboNumerar ? "1" : "0");
  } catch {}
}

function setCarimboRubrica(ativa) {
  state.proc.carimboRubrica = Boolean(ativa);
  const btnRub = $("btn-toggle-carimbo-rubrica");
  if (btnRub) {
    btnRub.setAttribute("aria-pressed", state.proc.carimboRubrica ? "true" : "false");
    btnRub.textContent = state.proc.carimboRubrica
      ? "Rubrica: Automática"
      : "Rubrica: Em branco";
    btnRub.disabled = !state.proc.carimboAtivo;
  }
  try {
    localStorage.setItem(STORAGE_KEYS.procCarimboRubrica, state.proc.carimboRubrica ? "1" : "0");
  } catch {}
}

function normalizarTipoProcesso(tipo) {
  return tipo === "reforco" || tipo === "anulacao" ? tipo : "principal";
}

function rotuloRequisicaoPorTipo(tipo) {
  if (tipo === "reforco") return "Requisição de Reforço";
  if (tipo === "anulacao") return "Requisição de Anulação";
  return "Requisição";
}

function tipoDiexPorTipoProcesso(tipo) {
  if (tipo === "reforco") return "REFORCO";
  if (tipo === "anulacao") return "ANULACAO";
  return "REQUISICAO";
}

function docRequisicaoCorrespondeTipo(doc, tipo) {
  const txt = `${doc?.caminho_relativo || ""} ${doc?.nome_arquivo || ""} ${doc?.rotulo || ""}`.toUpperCase();
  const isRef = txt.includes("/REFORCOS/") || /\bREFOR[CÇ]O\b/.test(txt);
  const isAnu = txt.includes("/ANULACOES/") || /\bANULA[CÇ][AÃ]O\b/.test(txt);
  if (tipo === "reforco") return isRef;
  if (tipo === "anulacao") return isAnu;
  return !isRef && !isAnu;
}

function formatarCodigoCapaComTipo(ug, numeros, tipo, compactar = false) {
  const base = compactar ? compactarFaixasNe(ug, numeros) : formatarCodigoCapa(ug, numeros);
  if (tipo === "reforco") return `REFORÇO - ${base}`;
  if (tipo === "anulacao") return `ANULAÇÃO - ${base}`;
  return base;
}

function formatarObjetoComTipo(objTexto, tipo) {
  const limpo = String(objTexto || "")
    .replace(/^(REFOR[CÇ]O|ANULA[CÇ][AÃ]O)\s+DE\s+EMPENHO\s*[-–:]\s*/i, "")
    .trim();
  if (!limpo) return "";
  if (tipo === "reforco") return `REFORÇO DE EMPENHO - ${limpo}`;
  if (tipo === "anulacao") return `ANULAÇÃO DE EMPENHO - ${limpo}`;
  return limpo;
}

function renderProcessTypeUI() {
  const tipo = normalizarTipoProcesso(state.proc.tipoProcesso);
  const mapBtn = [
    ["btn-proc-type-principal", "principal"],
    ["btn-proc-type-reforco", "reforco"],
    ["btn-proc-type-anulacao", "anulacao"],
  ];
  for (const [id, key] of mapBtn) {
    const btn = $(id);
    if (!btn) continue;
    const active = tipo === key;
    btn.classList.toggle("is-active", active);
    btn.setAttribute("aria-pressed", active ? "true" : "false");
  }
  const hint = $("proc-type-hint");
  if (hint) {
    if (tipo === "reforco") {
      hint.textContent =
        "Processo de Reforço: Capa, Índice, Termo de Abertura, Requisição de Reforço, NC, Certidões, NE (com reforço no histórico) e Termo de Encerramento. Confira as datas da requisição de reforço e da assinatura do OD.";
    } else if (tipo === "anulacao") {
      hint.textContent =
        "Processo de Anulação: dispensadas as Certidões — Capa, Índice, Termo de Abertura, Requisição de Anulação, NE (com anulação no histórico) e Termo de Encerramento. Confira as datas da requisição de anulação e da assinatura do OD.";
    } else {
      hint.textContent =
        "Processo principal de empenho: Capa, Índice, Termo de Abertura, Requisição, NC, Certidões, NE e Termo de Encerramento.";
    }
  }
  const btnCertAvulso = $("btn-gen-certidoes");
  if (btnCertAvulso) {
    btnCertAvulso.classList.toggle("hidden", tipo === "anulacao");
  }
  const btnDiex = $("btn-open-diex-modal");
  if (btnDiex) {
    btnDiex.textContent =
      tipo === "reforco"
        ? "Gerar DIEx de Reforço"
        : tipo === "anulacao"
        ? "Gerar DIEx de Anulação"
        : "Gerar DIEx (Requisição Inicial)";
  }
}

function setTipoProcesso(tipo, { fromInit = false } = {}) {
  const norm = normalizarTipoProcesso(tipo);
  const mudou = state.proc.tipoProcesso !== norm;
  state.proc.tipoProcesso = norm;
  renderProcessTypeUI();

  if (!fromInit && mudou) {
    state.proc.capaCodigoEditadoManual = false;
    state.proc.objeto = formatarObjetoComTipo(state.proc.objeto, norm);

    const nes = state.proc.neIds.map((id) => state.index?.neMap.get(id)).filter(Boolean);
    const temReqCompat =
      nes.some((n) =>
        (n.documentos || []).some((d) => d.tipo === "requisicao" && docRequisicaoCorrespondeTipo(d, norm))
      ) || state.proc.pecas.some((p) => p.origem === "local" && p.key === "requisicao");
    state.proc.reqModo = temReqCompat ? "com_req" : "sem_req";

    if (norm === "anulacao") {
      state.proc.ncModo = "sem_nc";
      state.proc.reservarFolhasNc = 0;
      state.proc.certModo = "sem_cert";
      state.proc.reservarFolhasCert = 0;
    } else {
      const temNcs =
        nes.some((n) => n.nc_vinculada && (state.index?.ncByChave.get(n.nc_vinculada) || []).some((nc) => (nc.documentos || []).some((d) => d.tipo === "nc_oficial"))) ||
        (state.proc.extraNcChaves || []).length > 0 ||
        state.proc.pecas.some((p) => p.origem === "local" && p.key === "nc");
      state.proc.ncModo = temNcs ? "com_nc" : "sem_nc";
      const temCerts = nes.some((n) => (n.certidoes || []).length > 0);
      state.proc.certModo = temCerts ? "com_cert" : "sem_cert";
    }

    rebuildProcessPiecesPreservingLocal();
    renderStageSummary();
    renderProcessNesAndInputs();
    renderProcessPieces();
    renderProcessRequisitionUI();
    renderProcessNcUI();
    renderProcessCertidoesUI();
    renderProcessNeUI();
    renderProcessAlerts();
    saveProcessDraftSession();
  }
}

function renderProcessRequisitionUI() {
  const reqPecas = (state.proc.pecas || []).filter(
    (p) => p.key === "requisicao" && (p.include || p.countOnly)
  );
  const isComReq = state.proc.reqModo === "com_req";
  const b1 = $("btn-req-case-1");
  const b2 = $("btn-req-case-2");
  if (b1) {
    b1.classList.toggle("is-active", !isComReq);
    b1.setAttribute("aria-pressed", !isComReq ? "true" : "false");
  }
  if (b2) {
    b2.classList.toggle("is-active", isComReq);
    b2.setAttribute("aria-pressed", isComReq ? "true" : "false");
  }
  $("proc-req-case-1-box")?.classList.toggle("hidden", isComReq);
  $("proc-req-case-2-box")?.classList.toggle("hidden", !isComReq);

  const inpRes = $("proc-req-reservar-folhas");
  if (inpRes) inpRes.value = String(state.proc.reservarFolhasReq || 0);
  const chkSkip = $("chk-proc-skip-stamp-req");
  if (chkSkip) chkSkip.checked = Boolean(state.proc.pularCarimboReq);

  const stEl = $("proc-req-upload-status");
  if (stEl) {
    if (reqPecas.length) {
      const nomes = reqPecas.map((p) => p.doc?.nome_arquivo || p.nomeArquivo || "Requisição").join(", ");
      stEl.textContent = `Anexada (${reqPecas.length}): ${nomes}`;
    } else {
      stEl.textContent = "Nenhuma requisição em PDF anexada ainda.";
    }
  }
}

function setReqModo(modo) {
  state.proc.reqModo = modo === "com_req" ? "com_req" : "sem_req";
  for (const p of state.proc.pecas) {
    if (p.key === "requisicao") {
      if (state.proc.reqModo === "sem_req") {
        p.include = false;
        p.countOnly = false;
      } else if (state.proc.stage === "etapa2") {
        p.include = false;
        p.countOnly = true;
      } else {
        p.include = true;
        p.countOnly = false;
      }
    }
  }
  renderProcessPieces();
  renderProcessRequisitionUI();
  renderProcessAlerts();
  saveProcessDraftSession();
}

function renderProcessNcUI() {
  const box = $("proc-nc-mode-box");
  const isAnulacao = state.proc.tipoProcesso === "anulacao";
  if (box) {
    box.classList.toggle("hidden", isAnulacao);
  }
  if (isAnulacao) return;

  const ncDisponiveis = (state.proc.pecas || []).filter((p) => p.key === "nc");
  const ncAtivas = ncDisponiveis.filter((p) => p.include || p.countOnly);
  const isComNc = state.proc.ncModo === "com_nc";
  const b1 = $("btn-nc-case-1");
  const b2 = $("btn-nc-case-2");
  if (b1) {
    b1.classList.toggle("is-active", !isComNc);
    b1.setAttribute("aria-pressed", !isComNc ? "true" : "false");
  }
  if (b2) {
    b2.classList.toggle("is-active", isComNc);
    b2.setAttribute("aria-pressed", isComNc ? "true" : "false");
  }
  $("proc-nc-case-1-box")?.classList.toggle("hidden", isComNc);
  $("proc-nc-case-2-box")?.classList.toggle("hidden", !isComNc);

  const inpRes = $("proc-nc-reservar-folhas");
  if (inpRes) inpRes.value = String(state.proc.reservarFolhasNc || 0);
  const chkSkip = $("chk-proc-skip-stamp-nc");
  if (chkSkip) chkSkip.checked = Boolean(state.proc.pularCarimboNc);

  const btnCount = $("btn-nc-count-acervo");
  if (btnCount) {
    btnCount.classList.toggle("hidden", ncDisponiveis.length === 0);
  }

  const stEl = $("proc-nc-upload-status");
  if (stEl) {
    if (ncAtivas.length) {
      const nomes = ncAtivas
        .map((p) => p.ncChave || p.doc?.nome_arquivo || p.nomeArquivo || "NC")
        .join(", ");
      stEl.textContent = `Incluída(s) (${ncAtivas.length}): ${nomes}`;
    } else if (ncDisponiveis.length) {
      stEl.textContent = `${ncDisponiveis.length} PDF(s) de NC disponível(is) na lista — desmarcado(s).`;
    } else {
      stEl.textContent = "Nenhuma NC em PDF incluída ainda. Adicione do acervo acima, anexe o PDF ou reserve folhas.";
    }
  }

  const dlNcs = $("dl-proc-ncs");
  if (dlNcs && state.index?.creditos) {
    const jaIncluidas = new Set(ncDisponiveis.map((p) => p.ncChave).filter(Boolean));
    const seen = new Set();
    const opts = [];
    for (const nc of state.index.creditos) {
      if (nc.sigilo_lgpd || !nc.chave || jaIncluidas.has(nc.chave) || seen.has(nc.chave)) continue;
      if (!(nc.documentos || []).some((d) => d.tipo === "nc_oficial")) continue;
      seen.add(nc.chave);
      const piStr = (nc.pis || []).slice(0, 2).join("/");
      opts.push(
        `<option value="${escapeHtml(nc.chave)}">${escapeHtml(nc.chave)} · Emit. ${escapeHtml(nc.ug_emitente || "—")}${piStr ? ` · ${escapeHtml(piStr)}` : ""} (${escapeHtml(nc.data_emissao || "")})</option>`
      );
      if (opts.length >= 400) break;
    }
    dlNcs.innerHTML = opts.join("");
  }
}

async function contarPaginasNcDisponiveis({ silent = false } = {}) {
  const ncPecas = (state.proc.pecas || []).filter((p) => p.key === "nc");
  if (!ncPecas.length) {
    if (!silent) showToast("Nenhum PDF de Nota de Crédito disponível para contar.");
    return 0;
  }
  try {
    const { PDFDocument } = window.PDFLib;
    let total = 0;
    for (const p of ncPecas) {
      const b = await fetchPecaBytes(p);
      if (!b) continue;
      const d = await PDFDocument.load(b, { ignoreEncryption: true });
      total += d.getPageCount();
    }
    if (total > 0) {
      state.proc.reservarFolhasNc = Math.min(50, total);
      renderProcessNcUI();
      renderProcessAlerts();
      saveProcessDraftSession();
      const hint = $("proc-nc-reserva-hint");
      if (hint) {
        hint.textContent = `Contagem detectada pelos PDFs de NC no acervo: ${state.proc.reservarFolhasNc} página(s). Ajuste manualmente caso haja mais NCs físicas.`;
      }
      if (!silent) {
        showToast(`Contagem da NC atualizada: ${state.proc.reservarFolhasNc} folha(s) reservada(s) no Índice.`);
      }
    }
    return total;
  } catch (err) {
    if (!silent) showToast(`Não foi possível contar os PDFs de NC: ${err?.message || err}`, 5000);
    return 0;
  }
}

function setNcModo(modo, { autoCount = true } = {}) {
  state.proc.ncModo = modo === "sem_nc" ? "sem_nc" : "com_nc";
  for (const p of state.proc.pecas) {
    if (p.key === "nc") {
      if (state.proc.ncModo === "sem_nc") {
        p.include = false;
        p.countOnly = false;
      } else if (state.proc.stage === "etapa2") {
        p.include = false;
        p.countOnly = true;
      } else {
        p.include = true;
        p.countOnly = false;
      }
    }
  }
  renderProcessPieces();
  renderProcessNcUI();
  renderProcessAlerts();
  saveProcessDraftSession();

  if (
    autoCount &&
    state.proc.ncModo === "sem_nc" &&
    (state.proc.reservarFolhasNc || 0) === 0 &&
    state.proc.pecas.some((p) => p.key === "nc")
  ) {
    contarPaginasNcDisponiveis({ silent: true });
  }
}

function renderProcessCertidoesUI() {
  const box = $("proc-cert-mode-box");
  const isAnulacao = state.proc.tipoProcesso === "anulacao";
  if (box) {
    box.classList.toggle("hidden", isAnulacao);
  }
  if (isAnulacao) return;

  const certDisponiveis = (state.proc.pecas || []).filter((p) => p.key === "certidoes");
  const isComCert = state.proc.certModo === "com_cert";
  const b1 = $("btn-cert-case-1");
  const b2 = $("btn-cert-case-2");
  if (b1) {
    b1.classList.toggle("is-active", !isComCert);
    b1.setAttribute("aria-pressed", !isComCert ? "true" : "false");
  }
  if (b2) {
    b2.classList.toggle("is-active", isComCert);
    b2.setAttribute("aria-pressed", isComCert ? "true" : "false");
  }
  $("proc-cert-case-1-box")?.classList.toggle("hidden", isComCert);
  $("proc-cert-case-2-box")?.classList.toggle("hidden", !isComCert);

  const inpRes = $("proc-cert-reservar-folhas");
  if (inpRes) inpRes.value = String(state.proc.reservarFolhasCert || 0);

  const btnCount = $("btn-cert-count-acervo");
  if (btnCount) {
    btnCount.classList.toggle("hidden", certDisponiveis.length === 0);
  }
}

async function contarPaginasCertidoesDisponiveis({ silent = false } = {}) {
  const certPecas = (state.proc.pecas || []).filter((p) => p.key === "certidoes");
  if (!certPecas.length) {
    if (!silent) showToast("Nenhum PDF de certidão disponível no acervo para contar.");
    return 0;
  }
  try {
    const { PDFDocument } = window.PDFLib;
    let total = 0;
    for (const p of certPecas) {
      const b = await fetchPecaBytes(p);
      if (!b) continue;
      const d = await PDFDocument.load(b, { ignoreEncryption: true });
      total += d.getPageCount();
    }
    if (total > 0) {
      state.proc.reservarFolhasCert = Math.min(50, total);
      renderProcessCertidoesUI();
      renderProcessAlerts();
      saveProcessDraftSession();
      const hint = $("proc-cert-reserva-hint");
      if (hint) {
        hint.textContent = `Contagem detectada pelos PDFs de certidões no acervo: ${state.proc.reservarFolhasCert} página(s). Ajuste manualmente se as certidões impressas tiverem outra quantidade.`;
      }
      if (!silent) {
        showToast(`Contagem de certidões atualizada: ${state.proc.reservarFolhasCert} folha(s) reservada(s) no Índice.`);
      }
    }
    return total;
  } catch (err) {
    if (!silent) showToast(`Não foi possível contar os PDFs das certidões: ${err?.message || err}`, 5000);
    return 0;
  }
}

function setCertModo(modo, { autoCount = true } = {}) {
  state.proc.certModo = modo === "sem_cert" ? "sem_cert" : "com_cert";
  for (const p of state.proc.pecas) {
    if (p.key === "certidoes") {
      if (state.proc.certModo === "sem_cert") {
        p.include = false;
        p.countOnly = false;
      } else if (state.proc.stage === "etapa2") {
        p.include = false;
        p.countOnly = true;
      } else {
        p.include = true;
        p.countOnly = false;
      }
    }
  }
  renderProcessPieces();
  renderProcessCertidoesUI();
  renderProcessAlerts();
  saveProcessDraftSession();

  if (
    autoCount &&
    state.proc.certModo === "sem_cert" &&
    (state.proc.reservarFolhasCert || 0) === 0 &&
    state.proc.pecas.some((p) => p.key === "certidoes")
  ) {
    contarPaginasCertidoesDisponiveis({ silent: true });
  }
}

function renderProcessNeUI() {
  const box = $("proc-ne-mode-box");
  if (box) {
    box.classList.toggle("hidden", state.proc.stage === "etapa1");
  }
  const neTypeHint = $("proc-ne-type-hint");
  if (neTypeHint) {
    if (state.proc.tipoProcesso === "reforco") {
      neTypeHint.textContent =
        "No reforço não existe NE nova: utilize o PDF atualizado desta mesma NE contendo o reforço no histórico (ou reserve as folhas dela no Índice).";
      neTypeHint.classList.remove("hidden");
    } else if (state.proc.tipoProcesso === "anulacao") {
      neTypeHint.textContent =
        "Na anulação não existe NE nova: utilize o PDF atualizado desta mesma NE contendo a anulação no histórico (ou reserve as folhas dela no Índice).";
      neTypeHint.classList.remove("hidden");
    } else {
      neTypeHint.textContent = "";
      neTypeHint.classList.add("hidden");
    }
  }
  const neDisponiveis = (state.proc.pecas || []).filter((p) => p.key === "ne_oficial");
  const neAtivas = neDisponiveis.filter((p) => p.include);
  const isComNe = state.proc.neModo === "com_ne";
  const b1 = $("btn-ne-case-1");
  const b2 = $("btn-ne-case-2");
  if (b1) {
    b1.classList.toggle("is-active", !isComNe);
    b1.setAttribute("aria-pressed", !isComNe ? "true" : "false");
  }
  if (b2) {
    b2.classList.toggle("is-active", isComNe);
    b2.setAttribute("aria-pressed", isComNe ? "true" : "false");
  }
  $("proc-ne-case-1-box")?.classList.toggle("hidden", isComNe);
  $("proc-ne-case-2-box")?.classList.toggle("hidden", !isComNe);

  const inpRes = $("proc-ne-reservar-folhas");
  if (inpRes) inpRes.value = String(state.proc.reservarFolhasNe || 0);
  const chkSkip = $("chk-proc-skip-stamp-ne");
  if (chkSkip) chkSkip.checked = Boolean(state.proc.pularCarimboNe);

  const btnCount = $("btn-ne-count-acervo");
  if (btnCount) {
    btnCount.classList.toggle("hidden", neDisponiveis.length === 0);
  }

  const stEl = $("proc-ne-upload-status");
  if (stEl) {
    if (neAtivas.length) {
      const nomes = neAtivas.map((p) => p.doc?.nome_arquivo || p.nomeArquivo || "NE").join(", ");
      stEl.textContent = `Incluída(s) (${neAtivas.length}): ${nomes}`;
    } else if (neDisponiveis.length) {
      stEl.textContent = `${neDisponiveis.length} PDF(s) de NE disponível(is) na lista — desmarcado(s) para impressão.`;
    } else {
      stEl.textContent = "Nenhum PDF de NE no acervo ainda. Anexe acima se quiser imprimir a NE.";
    }
  }
}

async function contarPaginasNeDisponiveis({ silent = false } = {}) {
  const nePecas = (state.proc.pecas || []).filter((p) => p.key === "ne_oficial");
  if (!nePecas.length) {
    if (!silent) showToast("Nenhum PDF de Nota de Empenho disponível para contar.");
    return 0;
  }
  try {
    const { PDFDocument } = window.PDFLib;
    let total = 0;
    for (const p of nePecas) {
      const b = await fetchPecaBytes(p);
      if (!b) continue;
      const d = await PDFDocument.load(b, { ignoreEncryption: true });
      total += d.getPageCount();
    }
    if (total > 0) {
      state.proc.reservarFolhasNe = Math.min(50, total);
      renderProcessNeUI();
      renderProcessAlerts();
      saveProcessDraftSession();
      const hint = $("proc-ne-reserva-hint");
      if (hint) {
        hint.textContent = `Detectado automaticamente pelo PDF da NE no acervo: ${state.proc.reservarFolhasNe} página(s). Você pode ajustar manualmente se necessário.`;
      }
      if (!silent) {
        showToast(`Contagem da NE atualizada: ${state.proc.reservarFolhasNe} folha(s) reservada(s) no Índice.`);
      }
    }
    return total;
  } catch (err) {
    if (!silent) showToast(`Não foi possível contar o PDF da NE: ${err?.message || err}`, 5000);
    return 0;
  }
}

function setNeModo(modo, { autoCount = true } = {}) {
  state.proc.neModo = modo === "sem_ne" ? "sem_ne" : "com_ne";
  if (state.proc.stage !== "etapa1") {
    for (const p of state.proc.pecas) {
      if (p.key === "ne_oficial") {
        p.include = state.proc.neModo === "com_ne";
        p.countOnly = false;
      }
    }
  }
  renderProcessPieces();
  renderProcessNeUI();
  renderProcessAlerts();
  saveProcessDraftSession();

  if (
    autoCount &&
    state.proc.neModo === "sem_ne" &&
    (state.proc.reservarFolhasNe || 0) === 0 &&
    state.proc.pecas.some((p) => p.key === "ne_oficial")
  ) {
    contarPaginasNeDisponiveis({ silent: true });
  }
}

function aplicarRegrasPecasPorEtapa() {
  const stage = state.proc.stage;
  const tipo = normalizarTipoProcesso(state.proc.tipoProcesso);
  const incluirNe = state.proc.neModo === "com_ne";
  const incluirReq = state.proc.reqModo === "com_req";
  const incluirNc = tipo !== "anulacao" && state.proc.ncModo === "com_nc";
  const incluirCert = tipo !== "anulacao" && state.proc.certModo === "com_cert";

  for (const p of state.proc.pecas) {
    if (p.key === "requisicao" && !incluirReq) {
      p.include = false;
      p.countOnly = false;
      continue;
    }
    if (p.key === "nc" && !incluirNc) {
      p.include = false;
      p.countOnly = false;
      continue;
    }
    if (p.key === "certidoes" && !incluirCert) {
      p.include = false;
      p.countOnly = false;
      continue;
    }
    if (stage === "etapa1") {
      if (p.key === "indice" || p.key === "ne_oficial" || p.key === "encerramento") {
        p.include = false;
        p.countOnly = false;
      } else {
        p.include = true;
        p.countOnly = false;
      }
    } else if (stage === "etapa2") {
      if (p.key === "capa") {
        p.include = false;
        p.countOnly = false;
      } else if (p.key === "indice" || p.key === "encerramento") {
        p.include = true;
        p.countOnly = false;
      } else if (p.key === "ne_oficial") {
        p.include = incluirNe;
        p.countOnly = false;
      } else {
        p.include = false;
        p.countOnly = true;
      }
    } else {
      // completo
      if (p.key === "ne_oficial") {
        p.include = incluirNe;
        p.countOnly = false;
      } else {
        p.include = true;
        p.countOnly = false;
      }
    }
  }
}

function renderStageSummary() {
  const el = $("proc-stage-summary");
  if (!el) return;
  const tipo = normalizarTipoProcesso(state.proc.tipoProcesso);
  const prefixo =
    tipo === "reforco" ? "[Reforço] " : tipo === "anulacao" ? "[Anulação] " : "";
  if (state.proc.stage === "etapa1") {
    el.innerHTML =
      tipo === "anulacao"
        ? `<strong>${prefixo}Etapa 1 · Assinatura:</strong> imprime <strong>Capa, Termo de Abertura e Requisição de Anulação</strong> (sem Certidões, Índice, NE nem Termo de Encerramento).`
        : `<strong>${prefixo}Etapa 1 · Assinatura:</strong> imprime <strong>Capa, Termo de Abertura, ${escapeHtml(rotuloRequisicaoPorTipo(tipo))}, NC e Certidões</strong> para enviar à assinatura (sem Índice, Nota de Empenho nem Termo de Encerramento).`;
  } else if (state.proc.stage === "etapa2") {
    el.innerHTML =
      `<strong>${prefixo}Etapa 2 · Fechamento:</strong> imprime apenas <strong>Índice, Nota de Empenho (opcional) e Termo de Encerramento</strong> para juntar ao processo já assinado. As peças da Etapa 1 (e eventuais folhas reservadas) continuam sendo contadas no Índice sem reimprimir.`;
  } else {
    el.innerHTML =
      tipo === "anulacao"
        ? `<strong>${prefixo}Processo Completo:</strong> imprime em um único PDF <strong>Capa, Índice, T.A, Requisição de Anulação, Nota de Empenho [opcional] e Termo de Encerramento</strong> (sem Certidões).`
        : `<strong>${prefixo}Processo Completo:</strong> imprime todas as peças em um único PDF (<strong>Capa, Índice, T.A, ${escapeHtml(rotuloRequisicaoPorTipo(tipo))}, NC, Certidões, Nota de Empenho [opcional] e Termo de Encerramento</strong>).`;
  }
}

function setProcessStage(stage) {
  const norm = stage === "etapa2" || stage === "completo" ? stage : "etapa1";
  state.proc.stage = norm;

  const mapBtn = [
    ["btn-stage-1", "etapa1"],
    ["btn-stage-2", "etapa2"],
    ["btn-stage-full", "completo"],
  ];
  for (const [id, key] of mapBtn) {
    const btn = $(id);
    if (!btn) continue;
    const active = norm === key;
    btn.classList.toggle("is-stage-active", active);
    btn.setAttribute("aria-pressed", active ? "true" : "false");
  }

  $("btn-gen-processo").textContent =
    norm === "etapa1"
      ? "Montar Etapa 1 p/ Impressão"
      : norm === "etapa2"
      ? "Montar Etapa 2 (Fechamento) p/ Impressão"
      : "Gerar Processo Completo p/ Impressão";

  aplicarRegrasPecasPorEtapa();
  renderStageSummary();
  renderProcessPieces();
  renderProcessRequisitionUI();
  renderProcessNcUI();
  renderProcessCertidoesUI();
  renderProcessNeUI();
  renderProcessAlerts();
  saveProcessDraftSession();
}

function revokeProcessOutputUrl() {
  if (state.proc.outputUrl) {
    URL.revokeObjectURL(state.proc.outputUrl);
    state.proc.outputUrl = "";
  }
}

function inferirDadosDasNes(neList) {
  if (!neList.length) return;
  const primeira = neList[0];
  const reqIso = neList.map((n) => n.data_requisicao_iso).find(Boolean) || "";
  const odDates = neList.map((n) => n.data_assinatura_od_iso).filter(Boolean).sort();
  const odIso = odDates.length ? odDates[odDates.length - 1] : "";
  const objSug = neList.map((n) => n.objeto_sugerido).find(Boolean) || primeira.descricao || "";

  state.proc.tipoProcesso = "principal";
  state.proc.dataRequisicaoIso = reqIso;
  state.proc.dataAssinaturaOdIso = odIso;
  state.proc.objeto = objSug;
  state.proc.capaCodigo = "";
  state.proc.capaCodigoEditadoManual = false;
  const temReqAcervo = neList.some((n) =>
    (n.documentos || []).some((d) => d.tipo === "requisicao" && docRequisicaoCorrespondeTipo(d, "principal"))
  );
  state.proc.reqModo = temReqAcervo ? "com_req" : "sem_req";
  state.proc.reservarFolhasReq = 0;
  state.proc.pularCarimboReq = false;
  const temNcAcervo = neList.some(
    (n) =>
      n.nc_vinculada &&
      (state.index?.ncByChave.get(n.nc_vinculada) || []).some((nc) =>
        (nc.documentos || []).some((d) => d.tipo === "nc_oficial")
      )
  );
  state.proc.ncModo = temNcAcervo ? "com_nc" : "sem_nc";
  state.proc.reservarFolhasNc = 0;
  state.proc.pularCarimboNc = false;
  state.proc.extraNcChaves = [];
  const temCertAcervo = neList.some((n) => (n.certidoes || []).length > 0);
  state.proc.certModo = temCertAcervo ? "com_cert" : "sem_cert";
  state.proc.reservarFolhasCert = 0;
  const temNeAcervo = neList.some((n) => n.tem_pdf);
  state.proc.neModo = temNeAcervo ? "com_ne" : "sem_ne";
  state.proc.reservarFolhasNe = 0;
  state.proc.pularCarimboNe = false;

  // Tentar restaurar rascunho da mesma combinação de NEs se houver
  try {
    const draftRaw = sessionStorage.getItem(STORAGE_KEYS.procDraftSession);
    if (draftRaw) {
      const draft = JSON.parse(draftRaw);
      if (
        Array.isArray(draft.neIds) &&
        draft.neIds.join("|") === state.proc.neIds.join("|")
      ) {
        if (["principal", "reforco", "anulacao"].includes(draft.tipoProcesso)) {
          state.proc.tipoProcesso = draft.tipoProcesso;
        }
        if (draft.dataRequisicaoIso) state.proc.dataRequisicaoIso = draft.dataRequisicaoIso;
        if (draft.dataAssinaturaOdIso) state.proc.dataAssinaturaOdIso = draft.dataAssinaturaOdIso;
        if (draft.objeto) state.proc.objeto = draft.objeto;
        if (draft.fundamento) state.proc.fundamento = draft.fundamento;
        if (["etapa1", "etapa2", "completo"].includes(draft.stage)) state.proc.stage = draft.stage;
        if (draft.capaCodigo) state.proc.capaCodigo = draft.capaCodigo;
        if (typeof draft.capaCodigoEditadoManual === "boolean") {
          state.proc.capaCodigoEditadoManual = draft.capaCodigoEditadoManual;
        }
        if (draft.reqModo) state.proc.reqModo = draft.reqModo;
        if (Number.isFinite(Number(draft.reservarFolhasReq))) {
          state.proc.reservarFolhasReq = Math.max(0, Math.min(50, Number(draft.reservarFolhasReq)));
        }
        if (typeof draft.pularCarimboReq === "boolean") {
          state.proc.pularCarimboReq = draft.pularCarimboReq;
        }
        if (draft.ncModo === "com_nc" || draft.ncModo === "sem_nc") {
          state.proc.ncModo = draft.ncModo;
        }
        if (Number.isFinite(Number(draft.reservarFolhasNc))) {
          state.proc.reservarFolhasNc = Math.max(0, Math.min(50, Number(draft.reservarFolhasNc)));
        }
        if (typeof draft.pularCarimboNc === "boolean") {
          state.proc.pularCarimboNc = draft.pularCarimboNc;
        }
        if (Array.isArray(draft.extraNcChaves)) {
          state.proc.extraNcChaves = draft.extraNcChaves.filter((c) => typeof c === "string" && c.trim());
        }
        if (draft.certModo === "com_cert" || draft.certModo === "sem_cert") {
          state.proc.certModo = draft.certModo;
        }
        if (Number.isFinite(Number(draft.reservarFolhasCert))) {
          state.proc.reservarFolhasCert = Math.max(0, Math.min(50, Number(draft.reservarFolhasCert)));
        }
        if (draft.neModo === "com_ne" || draft.neModo === "sem_ne") {
          state.proc.neModo = draft.neModo;
        }
        if (Number.isFinite(Number(draft.reservarFolhasNe))) {
          state.proc.reservarFolhasNe = Math.max(0, Math.min(50, Number(draft.reservarFolhasNe)));
        }
        if (typeof draft.pularCarimboNe === "boolean") {
          state.proc.pularCarimboNe = draft.pularCarimboNe;
        }
      }
    }
  } catch {}
}

function rebuildProcessPiecesPreservingLocal() {
  const tipo = normalizarTipoProcesso(state.proc.tipoProcesso);
  const rotReq = rotuloRequisicaoPorTipo(tipo);
  const nes = state.proc.neIds.map((id) => state.index?.neMap.get(id)).filter(Boolean);
  const localExtras = state.proc.pecas.filter((p) => p.origem === "local");
  const localReqs = localExtras.filter((p) => p.key === "requisicao");
  const localNcs = localExtras.filter((p) => p.key === "nc");
  const localNes = localExtras.filter((p) => p.key === "ne_oficial");
  const localOthers = localExtras.filter(
    (p) => p.key !== "requisicao" && p.key !== "nc" && p.key !== "ne_oficial"
  );

  const pecas = [
    { uid: "gen_capa", key: "capa", rotulo: "Capa", origem: "gerado", include: true, countOnly: false, sub: "Capa oficial (sem nº de folha)" },
    { uid: "gen_indice", key: "indice", rotulo: "Índice", origem: "gerado", include: false, countOnly: false, sub: "Calculado automaticamente (sem nº de folha)" },
    { uid: "gen_abertura", key: "abertura", rotulo: "Termo de Abertura", origem: "gerado", include: true, countOnly: false, sub: "Folha 01 · data da Requisição" },
  ];

  // Requisições do acervo filtradas pelo tipo de processo (Principal / Reforço / Anulação)
  const seenPaths = new Set();
  for (const ne of nes) {
    for (const d of ne.documentos || []) {
      if (
        d.tipo === "requisicao" &&
        docRequisicaoCorrespondeTipo(d, tipo) &&
        !seenPaths.has(d.caminho_relativo)
      ) {
        seenPaths.add(d.caminho_relativo);
        pecas.push({
          uid: `acervo_${d.caminho_relativo}`,
          key: "requisicao",
          rotulo: rotReq,
          origem: "acervo",
          doc: d,
          include: true,
          countOnly: false,
          sub: `${ne.chave} · ${d.nome_arquivo}`,
        });
      }
    }
  }
  for (const lr of localReqs) {
    lr.rotulo = rotReq;
    pecas.push(lr);
  }

  // Notas de Crédito vinculadas às NEs + NCs adicionais escolhidas do acervo + NCs anexadas localmente
  const ncsAdicionadas = new Set();
  const adicionarNcDoAcervo = (chaveNc, isExtra = false) => {
    if (!chaveNc || ncsAdicionadas.has(chaveNc)) return;
    const ncMatches = state.index?.ncByChave.get(chaveNc) || [];
    for (const nc of ncMatches) {
      const ncDoc = (nc.documentos || []).find((d) => d.tipo === "nc_oficial");
      if (ncDoc && !seenPaths.has(ncDoc.caminho_relativo)) {
        seenPaths.add(ncDoc.caminho_relativo);
        ncsAdicionadas.add(chaveNc);
        pecas.push({
          uid: `acervo_${ncDoc.caminho_relativo}`,
          key: "nc",
          rotulo: "Nota de crédito",
          origem: "acervo",
          ncChave: nc.chave,
          extraNcChave: isExtra ? nc.chave : "",
          doc: ncDoc,
          include: tipo !== "anulacao",
          countOnly: false,
          sub: `${nc.chave} · ${ncDoc.nome_arquivo}${isExtra ? " (NC adicional)" : ""}${tipo === "anulacao" ? " (opcional na anulação)" : ""}`,
        });
      }
    }
  };
  for (const ne of nes) {
    adicionarNcDoAcervo(ne.nc_vinculada, false);
  }
  for (const extraChave of state.proc.extraNcChaves || []) {
    adicionarNcDoAcervo(extraChave, true);
  }
  for (const lnc of localNcs) {
    pecas.push(lnc);
  }

  // Demais extras locais arrastados/anexados pelo operador (Despacho/BAR/BI)
  for (const ex of localOthers) {
    if (tipo === "anulacao" && ex.key === "certidoes") continue;
    pecas.push(ex);
  }

  // Certidões dos fornecedores (omitidas na Anulação)
  if (tipo !== "anulacao") {
    for (const ne of nes) {
      if (ne.favorecido_tipo !== "CNPJ") continue;
      const certs = ne.certidoes || [];
      let selecionadas = certs.filter((c) => c.mesma_data_emissao);
      if (!selecionadas.length && certs.length) {
        const refIso = certs[0].data_emissao_iso;
        selecionadas = certs.filter((c) => c.data_emissao_iso === refIso);
      }
      for (const c of selecionadas) {
        if (seenPaths.has(c.caminho_relativo)) continue;
        seenPaths.add(c.caminho_relativo);
        pecas.push({
          uid: `cert_${c.caminho_relativo}`,
          key: "certidoes",
          rotulo: "Certidões",
          origem: "acervo",
          doc: {
            tipo: "certidao",
            rotulo: c.tipo_rotulo,
            caminho_relativo: c.caminho_relativo,
            nome_arquivo: c.nome_arquivo,
            tamanho_bytes: c.tamanho_bytes,
          },
          include: true,
          countOnly: false,
          sub: `${ne.favorecido_nome} · ${c.tipo_rotulo} (${c.data_emissao}${c.mesma_data_emissao ? " · data exata" : ""})`,
        });
      }
    }
  }

  // Notas de Empenho assinadas (acervo + anexos locais)
  const sufixoNe =
    tipo === "reforco"
      ? " (NE com reforço no histórico)"
      : tipo === "anulacao"
      ? " (NE com anulação no histórico)"
      : "";
  for (const ne of nes) {
    const neDoc = (ne.documentos || []).find((d) => d.tipo === "ne_oficial");
    if (neDoc && !seenPaths.has(neDoc.caminho_relativo)) {
      seenPaths.add(neDoc.caminho_relativo);
      pecas.push({
        uid: `ne_${neDoc.caminho_relativo}`,
        key: "ne_oficial",
        rotulo: "Notas de Empenho",
        origem: "acervo",
        doc: neDoc,
        include: false,
        countOnly: false,
        sub: `${ne.chave} · ${neDoc.nome_arquivo}${sufixoNe}`,
      });
    }
  }
  for (const ln of localNes) {
    pecas.push(ln);
  }

  pecas.push({
    uid: "gen_encerramento",
    key: "encerramento",
    rotulo: "Termo de Encerramento",
    origem: "gerado",
    include: false,
    countOnly: false,
    sub: "Última folha · data da assinatura pelo OD",
  });

  state.proc.pecas = pecas;
  aplicarRegrasPecasPorEtapa();
}

function renderProcessAlerts() {
  const nes = state.proc.neIds.map((id) => state.index?.neMap.get(id)).filter(Boolean);
  const box = $("proc-alerts-box");
  const erros = [];
  const avisos = [];

  const ugs = new Set(nes.map((n) => n.ug));
  if (ugs.size > 1) {
    erros.push("Atenção: você misturou NEs de UGs diferentes (160329 e 167329) no mesmo processo.");
  }
  const hasPend = nes.some((n) => n.status_assinatura !== "ASSINADA_COM_PDF");
  const isFaseFechamento = state.proc.stage === "etapa2" || state.proc.stage === "completo";
  const temNeIncluida = (state.proc.pecas || []).some((p) => p.key === "ne_oficial" && p.include);
  const neReservadaQtd = state.proc.neModo === "sem_ne" ? Number(state.proc.reservarFolhasNe) || 0 : 0;

  if (isFaseFechamento && state.proc.neModo === "com_ne") {
    if (!temNeIncluida) {
      avisos.push(
        "Nenhum PDF de Nota de Empenho disponível/marcado para impressão. Anexe o PDF da NE ou selecione 'Não imprimir NE (reservar folhas no Índice)' na Seção 3."
      );
    } else if (hasPend) {
      avisos.push(
        "Uma ou mais NEs ainda não possuem PDF assinado em Empenhos/ (aguardando assinatura do OD ou extração)."
      );
    }
  } else if (isFaseFechamento && state.proc.neModo === "sem_ne" && neReservadaQtd <= 0) {
    avisos.push(
      "Nota de Empenho configurada para não imprimir com 0 folhas reservadas: informe a quantidade de folhas da NE na Seção 3 para que ela conste no Índice e o Termo de Encerramento saia na folha correta."
    );
  }
  const temReqIncluida = (state.proc.pecas || []).some(
    (p) => p.key === "requisicao" && (p.include || p.countOnly)
  );
  if (state.proc.reqModo === "com_req" && !temReqIncluida) {
    avisos.push("Caso 2 selecionado: anexe o PDF da Requisição na Seção 3 ou alterne para reservar folhas da requisição física.");
  }

  const tipo = normalizarTipoProcesso(state.proc.tipoProcesso);
  if (tipo !== "anulacao") {
    const ncReservadaQtd = state.proc.ncModo === "sem_nc" ? Number(state.proc.reservarFolhasNc) || 0 : 0;
    const temNcIncluida = (state.proc.pecas || []).some(
      (p) => p.key === "nc" && (p.include || p.countOnly)
    );
    if (state.proc.ncModo === "sem_nc" && ncReservadaQtd <= 0) {
      avisos.push(
        "Nota de Crédito configurada para reservar folhas com 0 páginas: informe quantas folhas de NC física entram no Índice (ou alterne para usar os PDFs do Acervo)."
      );
    } else if (state.proc.ncModo === "com_nc" && !temNcIncluida) {
      avisos.push(
        "Nenhuma Nota de Crédito em PDF incluída: adicione uma NC do acervo, anexe o PDF ou alterne para reservar folhas físicas na Seção 3."
      );
    }

    const certReservadaQtd = state.proc.certModo === "sem_cert" ? Number(state.proc.reservarFolhasCert) || 0 : 0;
    if (state.proc.certModo === "sem_cert") {
      if (certReservadaQtd <= 0 && nes.some((n) => n.favorecido_tipo === "CNPJ")) {
        avisos.push(
          "Certidões físicas selecionadas com 0 folhas reservadas: informe quantas páginas de certidões impressas entram no Índice (ou alterne para usar os PDFs do Drive)."
        );
      }
    } else {
      for (const ne of nes) {
        if (ne.favorecido_tipo === "CNPJ") {
          const st = ne.certidoes_resumo?.status;
          if (st === "AUSENTE") avisos.push(`${ne.chave} (${ne.favorecido_nome}): sem certidões no Drive — anexe os PDFs ou reserve as folhas físicas.`);
          else if (st === "DATA_DIVERGENTE") avisos.push(`${ne.chave}: certidões no Drive têm data diferente da emissão (${ne.data_emissao}).`);
          else if (st === "INCOMPLETA") avisos.push(`${ne.chave}: ${ne.certidoes_resumo?.status_rotulo}.`);
          else if (st === "IRREGULAR") erros.push(`${ne.chave}: certidão IRREGULAR ou vencida no SICAF.`);
        }
      }
    }
  }

  const cron = validarCronologiaDatas({
    dataRequisicaoIso: state.proc.dataRequisicaoIso,
    datasEmissaoIso: nes.map((n) => n.data_iso),
    dataAssinaturaOdIso: state.proc.dataAssinaturaOdIso,
    exigirAbertura: false,
    exigirEncerramento: false,
    ignorarComparacaoEmissao: tipo !== "principal",
  });
  erros.push(...cron.erros);
  avisos.push(...cron.avisos);

  if (!erros.length && !avisos.length) {
    box.classList.add("hidden");
    box.innerHTML = "";
    return;
  }
  box.classList.remove("hidden");
  box.classList.toggle("has-error", erros.length > 0);
  box.innerHTML = [
    ...erros.map((e) => `<div><strong>Bloqueio:</strong> ${escapeHtml(e)}</div>`),
    ...avisos.map((a) => `<div><strong>Aviso:</strong> ${escapeHtml(a)}</div>`),
  ].join("");
}

function renderProcessNesAndInputs() {
  const tipo = normalizarTipoProcesso(state.proc.tipoProcesso);
  const nes = state.proc.neIds.map((id) => state.index?.neMap.get(id)).filter(Boolean);
  const ug = nes[0]?.ug || "160329";
  const numeros = nes.map((n) => n.numero || n.chave.slice(-6));
  const codCompleto = formatarCodigoCapaComTipo(ug, numeros, tipo, false);
  const codCompacto = formatarCodigoCapaComTipo(ug, numeros, tipo, true);
  if (!state.proc.capaCodigoEditadoManual || !state.proc.capaCodigo) {
    state.proc.capaCodigo = numeros.length >= 6 && codCompacto.length < codCompleto.length ? codCompacto : codCompleto;
  }

  $("proc-modal-title").textContent = state.proc.capaCodigo;
  $("proc-capa-codigo").value = state.proc.capaCodigo;
  const btnComp = $("btn-proc-compact-capa");
  if (btnComp) {
    const temDiferenca = codCompacto !== codCompleto;
    btnComp.disabled = !temDiferenca;
    btnComp.textContent = state.proc.capaCodigo === codCompacto ? "Lista Completa" : "Compactar";
  }
  $("proc-data-req").value = state.proc.dataRequisicaoIso || "";
  $("proc-data-od").value = state.proc.dataAssinaturaOdIso || "";
  $("proc-objeto").value = state.proc.objeto || "";
  $("proc-fundamento").value = state.proc.fundamento || "Fundamentada na Lei 14.133/2021.";
  $("proc-sig-nome").value = state.proc.sigNome;
  $("proc-sig-posto").value = state.proc.sigPosto;
  $("proc-sig-cargo").value = state.proc.sigCargo;

  const odHint = nes
    .map((n) => `${n.chave}: ${n.data_assinatura_od || n.status_assinatura_rotulo || "pendente"}`)
    .join(" | ");
  $("proc-data-od-hint").textContent = odHint || "Extraída automaticamente da NE assinada quando disponível.";

  // Chips das NEs
  const chipsEl = $("proc-nes-chips");
  chipsEl.innerHTML = nes
    .map(
      (n) => `
      <span class="proc-ne-chip mono">
        <strong>${escapeHtml(n.chave)}</strong> · ${escapeHtml(n.favorecido_nome)} (${escapeHtml(n.data_emissao || "—")})
        ${
          nes.length > 1
            ? `<button type="button" data-remove-ne="${escapeHtml(n.id)}" title="Remover NE do processo">×</button>`
            : ""
        }
      </span>`
    )
    .join("");

  // Botão de NEs irmãs do mesmo DIEx
  const irmas = new Set();
  for (const n of nes) {
    for (const sId of n.nes_mesma_requisicao || []) {
      if (!state.proc.neIds.includes(sId)) irmas.add(sId);
    }
  }
  const btnSib = $("btn-proc-add-siblings");
  btnSib.classList.toggle("hidden", irmas.size === 0);
  if (irmas.size) {
    btnSib.textContent = `+ Incluir ${irmas.size} NE(s) do mesmo DIEx`;
    btnSib.dataset.sibIds = Array.from(irmas).join(",");
  }

  // Datalist para adicionar outras NEs públicas da base
  const dlProc = $("dl-proc-nes");
  dlProc.innerHTML = (state.index?.empenhos || [])
    .filter((n) => !n.sigilo_lgpd && !state.proc.neIds.includes(n.id))
    .slice(0, 400)
    .map(
      (n) =>
        `<option value="${escapeHtml(n.id)}">${escapeHtml(n.chave)} · ${escapeHtml(n.favorecido_nome)} (${escapeHtml(n.data_emissao || "")})</option>`
    )
    .join("");

  // Resumo de certidões por fornecedor + seletor de destino de upload
  const certsSummary = $("proc-certs-summary");
  const selCnpj = $("sel-proc-upload-cnpj");
  selCnpj.innerHTML = "";
  const seenCnpj = new Set();
  const rowsCert = [];

  for (const n of nes) {
    if (n.favorecido_tipo !== "CNPJ" || !n.favorecido_doc_limpo) continue;
    const keyC = `${n.favorecido_doc_limpo}:${n.data_iso}`;
    if (!seenCnpj.has(n.favorecido_doc_limpo)) {
      const opt = document.createElement("option");
      opt.value = n.favorecido_doc_limpo;
      opt.dataset.razao = n.favorecido_nome;
      opt.textContent = `${n.favorecido_nome} (${n.favorecido_doc})`;
      selCnpj.appendChild(opt);
      seenCnpj.add(n.favorecido_doc_limpo);
    }
    rowsCert.push(`
      <div class="proc-cert-row" data-key="${escapeHtml(keyC)}">
        <span><strong>${escapeHtml(n.chave)}</strong> · ${escapeHtml(n.favorecido_nome)} (Emissão: <span class="mono">${escapeHtml(n.data_emissao || "—")}</span>)</span>
        ${certBadgeForNe(n)}
      </div>
    `);
  }
  certsSummary.innerHTML =
    rowsCert.join("") || '<span class="hint">Nenhum favorecido PJ (CNPJ) nas NEs selecionadas.</span>';
}

function renderProcessPieces() {
  const list = $("proc-pieces-list");
  const pecas = state.proc.pecas;
  const ativas = pecas.filter((p) => p.include).length;
  const soIndice = pecas.filter((p) => !p.include && p.countOnly).length;
  $("proc-ready-badge").textContent =
    soIndice > 0
      ? `${ativas} p/ imprimir · ${soIndice} só no Índice`
      : `${ativas}/${pecas.length} peças ativas`;

  const podeContarSemImprimir = (p) =>
    p.key !== "capa" && p.key !== "indice" && p.key !== "ne_oficial";

  list.innerHTML = pecas
    .map((p, idx) => {
      const isCountOnly = !p.include && Boolean(p.countOnly);
      const cls = p.include ? "" : isCountOnly ? "is-count-only" : "is-disabled";
      const showCountBtn = !p.include && state.proc.stage !== "etapa1" && podeContarSemImprimir(p);
      return `
      <div class="proc-piece-item ${cls}" data-piece-idx="${idx}">
        <label class="proc-piece-left">
          <input type="checkbox" data-piece-toggle="${idx}" ${p.include ? "checked" : ""}>
          <span class="proc-piece-meta">
            <span class="proc-piece-title-row">
              <strong>${escapeHtml(p.rotulo)}</strong>
              ${isCountOnly ? '<span class="badge badge-neutral proc-piece-tag">Só conta no Índice</span>' : ""}
            </span>
            <span>${escapeHtml(p.sub || "")}</span>
          </span>
        </label>
        <div class="proc-piece-controls">
          ${
            showCountBtn
              ? `<button type="button" data-piece-count="${idx}" title="${
                  isCountOnly
                    ? "Deixar de contar esta peça no Índice"
                    : "Contar as páginas desta peça no Índice sem imprimi-la"
                }">${isCountOnly ? "Ignorar" : "+ Índice"}</button>`
              : ""
          }
          <button type="button" data-piece-up="${idx}" ${idx === 0 ? "disabled" : ""} title="Mover para cima">↑</button>
          <button type="button" data-piece-down="${idx}" ${idx === pecas.length - 1 ? "disabled" : ""} title="Mover para baixo">↓</button>
          ${p.origem === "local" || p.extraNcChave ? `<button type="button" data-piece-del="${idx}" title="Remover da lista">×</button>` : ""}
        </div>
      </div>`;
    })
    .join("");
}

function showProcessPdfPreview(pdfBytes, filename, indiceItens = null, totalFolhas = 0) {
  revokeProcessOutputUrl();
  const blob = new Blob([pdfBytes], { type: "application/pdf" });
  const url = URL.createObjectURL(blob);
  state.proc.outputBytes = pdfBytes;
  state.proc.outputFilename = filename;
  state.proc.outputUrl = url;

  $("btn-proc-print").disabled = false;
  $("btn-proc-download").disabled = false;
  const canSave = Boolean(state.provider?.supportsSaveProcesso);
  $("btn-proc-save-acervo").classList.toggle("hidden", !canSave);
  $("btn-proc-save-acervo").disabled = !canSave;

  const indEl = $("proc-indice-preview");
  if (indiceItens && indiceItens.length) {
    indEl.classList.remove("hidden");
    indEl.innerHTML =
      `<strong>Folhas (${totalFolhas}):</strong> ` +
      indiceItens
        .map((it) => `<span class="code-chip">${String(it.ordem).padStart(2, "0")}. ${escapeHtml(it.documento)}: fl. ${escapeHtml(it.paginas)}</span>`)
        .join(" ");
  } else {
    indEl.classList.add("hidden");
    indEl.innerHTML = "";
  }

  const stage = $("proc-pdf-stage");
  const iframe = document.createElement("iframe");
  iframe.className = "pdf-iframe";
  iframe.title = filename;
  iframe.src = url;
  stage.innerHTML = "";
  stage.appendChild(iframe);
}

async function openProcessModal(neIds, triggerEl = null) {
  const validIds = (neIds || []).filter((id) => {
    const it = state.index?.neMap.get(id);
    return it && it._kind === "NE" && !it.sigilo_lgpd;
  });
  if (!validIds.length) {
    showToast("Selecione ao menos uma NE pública para montar o processo.");
    return;
  }
  if (triggerEl) state.lastTriggerEl = triggerEl;
  loadSavedSignatario();
  state.proc.neIds = Array.from(new Set(validIds));
  const nes = state.proc.neIds.map((id) => state.index.neMap.get(id)).filter(Boolean);
  const todasAssinadasComPdf = nes.every((n) => n.tem_pdf);
  state.proc.stage = todasAssinadasComPdf ? "etapa2" : "etapa1";

  inferirDadosDasNes(nes);
  setTipoProcesso(state.proc.tipoProcesso, { fromInit: true });
  rebuildProcessPiecesPreservingLocal();
  setCarimboAtivo(state.proc.carimboAtivo);
  setCarimboNumerar(state.proc.carimboNumerar);
  setCarimboRubrica(state.proc.carimboRubrica);
  setProcessStage(state.proc.stage);
  renderProcessNesAndInputs();
  renderProcessPieces();
  renderProcessRequisitionUI();
  renderProcessNcUI();
  renderProcessCertidoesUI();
  renderProcessNeUI();
  renderProcessAlerts();

  revokeProcessOutputUrl();
  state.proc.outputBytes = null;
  $("btn-proc-print").disabled = true;
  $("btn-proc-download").disabled = true;
  $("btn-proc-save-acervo").classList.toggle("hidden", !state.provider?.supportsSaveProcesso);
  $("btn-proc-save-acervo").disabled = true;
  $("proc-indice-preview").classList.add("hidden");
  const stageLabel =
    state.proc.stage === "etapa1"
      ? "Etapa 1 · Assinatura"
      : state.proc.stage === "etapa2"
      ? "Etapa 2 · Fechamento"
      : "Processo Completo";
  $("proc-pdf-stage").innerHTML = `
    <div class="pdf-placeholder">
      <strong>Pronto para montar o processo (${stageLabel})</strong>
      <span>Confira as datas, certidões e peças à esquerda e clique no botão de montagem acima ou em qualquer peça individual.</span>
    </div>`;

  $("process-modal").classList.remove("hidden");
  document.body.style.overflow = "hidden";
}

function closeProcessModal() {
  saveProcessDraftSession();
  $("process-modal").classList.add("hidden");
  document.body.style.overflow = "";
  revokeProcessOutputUrl();
  $("proc-pdf-stage").innerHTML = "";
  if (state.lastTriggerEl && typeof state.lastTriggerEl.focus === "function") {
    state.lastTriggerEl.focus();
  }
  state.lastTriggerEl = null;
}

function registrarCertidaoEmMemoria(cert, targetNeIds) {
  if (!cert || !state.index) return;
  const cnpj = cert.cnpj;
  for (const ne of state.index.empenhos) {
    if (ne.favorecido_doc_limpo !== cnpj && !(targetNeIds || []).includes(ne.id)) continue;
    ne.certidoes = ne.certidoes || [];
    const dtNe = ne.data_iso || "";
    let delta = null;
    let mesma = false;
    if (dtNe && cert.data_emissao_iso) {
      const ms = Date.parse(cert.data_emissao_iso) - Date.parse(dtNe);
      if (Number.isFinite(ms)) {
        delta = Math.round(ms / 86400000);
        mesma = delta === 0;
      }
    }
    const enriquecida = { ...cert, delta_dias: delta, mesma_data_emissao: mesma };
    if (!ne.certidoes.some((x) => x.caminho_relativo === cert.caminho_relativo)) {
      ne.certidoes.unshift(enriquecida);
    }
    ne.documentos = ne.documentos || [];
    if (!ne.documentos.some((d) => d.caminho_relativo === cert.caminho_relativo)) {
      ne.documentos.push({
        tipo: "certidao",
        rotulo: `Certidão · ${cert.tipo_rotulo || cert.nome_arquivo}`,
        caminho_relativo: cert.caminho_relativo,
        nome_arquivo: cert.nome_arquivo,
        tamanho_bytes: cert.tamanho_bytes || 0,
      });
    }
    ne.tem_certidoes = true;
    // Recalcular resumo simples
    const exatas = ne.certidoes.filter((x) => x.mesma_data_emissao);
    const temIrreg = (exatas.length ? exatas : ne.certidoes).some((x) => x.situacao === "IRREGULAR");
    if (temIrreg) {
      ne.certidoes_resumo = { ...(ne.certidoes_resumo || {}), status: "IRREGULAR", status_rotulo: "Certidão irregular / vencida" };
    } else if (exatas.length) {
      const temSicaf = exatas.some((x) => x.tipo_codigo === "consultarSituacaoFornecedor");
      const temTcu = exatas.some((x) => x.tipo_codigo === "ConsultaConsolidada");
      ne.certidoes_resumo = {
        ...(ne.certidoes_resumo || {}),
        status: temSicaf && temTcu ? "CONFORME_DATA_EXATA" : "INCOMPLETA",
        status_rotulo: temSicaf && temTcu ? "Certidões OK (data da NE)" : "Parcial na data da NE",
        qtd_total: ne.certidoes.length,
        qtd_data_exata: exatas.length,
      };
    } else {
      ne.certidoes_resumo = {
        ...(ne.certidoes_resumo || {}),
        status: "DATA_DIVERGENTE",
        status_rotulo: `Anexadas (${ne.certidoes.length})`,
        qtd_total: ne.certidoes.length,
      };
    }
  }
}

async function handleCertidoesUpload(files, cnpj, razaoSocial, targetNeIds = []) {
  const cnpjDig = String(cnpj || "").replace(/\D/g, "");
  if (cnpjDig.length !== 14) {
    showToast("Selecione um fornecedor com CNPJ válido para vincular as certidões.");
    return;
  }
  const canRemote = Boolean(state.provider?.supportsUploadCertidao);
  let enviados = 0;

  for (const file of files) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (canRemote) {
      try {
        const res = await state.provider.uploadCertidao({
          cnpj: cnpjDig,
          razaoSocial: razaoSocial || "FORNECEDOR",
          fileName: file.name,
          bytes,
        });
        if (res.certidao) {
          registrarCertidaoEmMemoria(res.certidao, targetNeIds);
        }
        enviados++;
      } catch (err) {
        showToast(`Erro ao enviar ${file.name}: ${err?.message || err}`, 6000);
      }
    } else {
      state.proc.pecas.push({
        uid: `local_cert_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        key: "certidoes",
        rotulo: "Certidões",
        origem: "local",
        bytes,
        nomeArquivo: file.name,
        include: true,
        sub: `${file.name} (anexo local na sessão)`,
      });
      enviados++;
    }
  }

  if (enviados > 0) {
    showToast(
      canRemote
        ? `${enviados} certidão(ões) salva(s) na pasta Certidoes/ do Acervo!`
        : `${enviados} certidão(ões) adicionada(s) ao processo atual.`
    );
    recomputeAndRender();
  }
}

function registrarRequisicaoEmMemoria(res, targetNeIds = []) {
  if (!res?.caminho_relativo || !state.index) return;
  const rel = String(res.caminho_relativo || "");
  const rotulo = rel.includes("/REFORCOS/")
    ? "DIEx Reforço"
    : rel.includes("/ANULACOES/")
    ? "DIEx Anulação"
    : "Requisição / DIEx Inicial";
  for (const id of targetNeIds) {
    const ne = state.index.neMap.get(id);
    if (!ne) continue;
    ne.documentos = ne.documentos || [];
    if (!ne.documentos.some((d) => d.caminho_relativo === res.caminho_relativo)) {
      ne.documentos.push({
        tipo: "requisicao",
        rotulo,
        caminho_relativo: res.caminho_relativo,
        nome_arquivo: res.nome_arquivo,
        tamanho_bytes: res.tamanho_bytes || 0,
      });
    }
    ne.tem_requisicao = true;
  }
}

async function handleRequisicaoUpload(file, targetNeIds = []) {
  if (!file) return;
  const bytes = new Uint8Array(await file.arrayBuffer());
  const nes = targetNeIds.map((id) => state.index?.neMap.get(id)).filter(Boolean);
  const ug = nes[0]?.ug || "160329";
  const neChaves = nes.map((n) => n.chave).filter(Boolean);
  const canRemote = Boolean(state.provider?.supportsUploadRequisicao);

  if (canRemote) {
    try {
      const res = await state.provider.uploadRequisicao({
        ug,
        neChaves,
        tipoDiex: tipoDiexPorTipoProcesso(state.proc.tipoProcesso),
        fileName: file.name,
        bytes,
      });
      registrarRequisicaoEmMemoria(res, targetNeIds);
      state.proc.reqModo = "com_req";
      rebuildProcessPiecesPreservingLocal();
      renderProcessPieces();
      renderProcessRequisitionUI();
      renderProcessAlerts();
      saveProcessDraftSession();
      showToast(`Requisição salva no Acervo: ${res.nome_arquivo}`);
      recomputeAndRender();
      return;
    } catch (err) {
      showToast(`Erro ao enviar requisição ao Acervo (${err?.message || err}). Mantida na sessão local.`, 6000);
    }
  }

  const nova = {
    uid: `local_req_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    key: "requisicao",
    rotulo: rotuloRequisicaoPorTipo(state.proc.tipoProcesso),
    origem: "local",
    bytes,
    nomeArquivo: file.name,
    include: true,
    sub: `${file.name} (anexo local na sessão)`,
  };
  state.proc.pecas.push(nova);
  state.proc.reqModo = "com_req";
  rebuildProcessPiecesPreservingLocal();
  renderProcessPieces();
  renderProcessRequisitionUI();
  renderProcessAlerts();
  saveProcessDraftSession();
  showToast(`Requisição anexada ao processo atual: ${file.name}`);
}

async function handleNcUpload(files) {
  const list = Array.from(files || []);
  if (!list.length) return;
  for (const file of list) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    state.proc.pecas.push({
      uid: `local_nc_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      key: "nc",
      rotulo: "Nota de crédito",
      origem: "local",
      bytes,
      nomeArquivo: file.name,
      include: state.proc.stage !== "etapa2",
      countOnly: state.proc.stage === "etapa2",
      sub: `${file.name} (NC anexada na sessão)`,
    });
  }
  state.proc.ncModo = "com_nc";
  rebuildProcessPiecesPreservingLocal();
  renderProcessPieces();
  renderProcessNcUI();
  renderProcessAlerts();
  saveProcessDraftSession();
  showToast(`${list.length} PDF(s) de Nota de Crédito anexado(s) ao processo.`);
}

async function handleNeUpload(files) {
  const list = Array.from(files || []);
  if (!list.length) return;
  for (const file of list) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    state.proc.pecas.push({
      uid: `local_ne_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      key: "ne_oficial",
      rotulo: "Notas de Empenho",
      origem: "local",
      bytes,
      nomeArquivo: file.name,
      include: state.proc.stage !== "etapa1",
      countOnly: false,
      sub: `${file.name} (NE anexada na sessão)`,
    });
  }
  state.proc.neModo = "com_ne";
  rebuildProcessPiecesPreservingLocal();
  renderProcessPieces();
  renderProcessNeUI();
  renderProcessAlerts();
  saveProcessDraftSession();
  showToast(`${list.length} PDF(s) de Nota de Empenho anexado(s) ao processo.`);
}

function syncProcInputsToState() {
  const capaVal = $("proc-capa-codigo").value.trim();
  if (capaVal !== state.proc.capaCodigo) {
    state.proc.capaCodigo = capaVal;
    state.proc.capaCodigoEditadoManual = true;
    $("proc-modal-title").textContent = capaVal || "NE —";
  }
  state.proc.dataRequisicaoIso = $("proc-data-req").value;
  state.proc.dataAssinaturaOdIso = $("proc-data-od").value;
  state.proc.objeto = $("proc-objeto").value;
  state.proc.fundamento = $("proc-fundamento").value;
  state.proc.sigNome = $("proc-sig-nome").value;
  state.proc.sigPosto = $("proc-sig-posto").value;
  state.proc.sigCargo = $("proc-sig-cargo").value;
  saveSignatario();
  saveProcessDraftSession();
  renderProcessAlerts();
}

async function fetchPecaBytes(peca) {
  if (peca.origem === "local") return peca.bytes;
  if (peca.origem === "acervo") {
    const res = await state.provider.fetchPdf(peca.doc);
    if (res.mode === "drive_link") {
      throw new Error(`O arquivo ${peca.doc.nome_arquivo} excede 15 MB e precisa ser baixado direto do Drive.`);
    }
    return new Uint8Array(await res.blob.arrayBuffer());
  }
  return null;
}

function nomeArquivoProcessoGerado(sufixo = "") {
  const nes = state.proc.neIds.map((id) => state.index?.neMap.get(id)).filter(Boolean);
  const ug = (nes[0]?.ug || "160329").slice(0, 3);
  const ano = nes[0]?.ano || state.database?.meta?.exercicio || 2026;
  const nums = nes
    .map((n) => String(n.numero || n.chave.slice(-6)).replace(/\D/g, ""))
    .map((d) => String(Number(d)).padStart(3, "0"))
    .join("_");
  const tipo = normalizarTipoProcesso(state.proc.tipoProcesso);
  const tipoTag = tipo === "reforco" ? "REFORCO_" : tipo === "anulacao" ? "ANULACAO_" : "";
  const tag =
    sufixo ||
    (state.proc.stage === "etapa1"
      ? "ETAPA1"
      : state.proc.stage === "etapa2"
      ? "ETAPA2"
      : "COMPLETO");
  return `NE_${nums} (${ug}) - ${ano}_${tipoTag}${tag}.pdf`;
}

function wireProcessModalEvents() {
  $("btn-proc-close").addEventListener("click", closeProcessModal);
  $("process-modal").addEventListener("click", (e) => {
    if (e.target === $("process-modal")) closeProcessModal();
  });

  $("btn-proc-type-principal")?.addEventListener("click", () => setTipoProcesso("principal"));
  $("btn-proc-type-reforco")?.addEventListener("click", () => setTipoProcesso("reforco"));
  $("btn-proc-type-anulacao")?.addEventListener("click", () => setTipoProcesso("anulacao"));

  $("btn-stage-1").addEventListener("click", () => setProcessStage("etapa1"));
  $("btn-stage-2").addEventListener("click", () => setProcessStage("etapa2"));
  $("btn-stage-full")?.addEventListener("click", () => setProcessStage("completo"));

  $("btn-toggle-carimbo").addEventListener("click", () => {
    setCarimboAtivo(!state.proc.carimboAtivo);
  });

  $("btn-toggle-carimbo-num").addEventListener("click", () => {
    setCarimboNumerar(!state.proc.carimboNumerar);
  });

  $("btn-toggle-carimbo-rubrica")?.addEventListener("click", () => {
    setCarimboRubrica(!state.proc.carimboRubrica);
  });

  $("btn-req-case-1").addEventListener("click", () => setReqModo("sem_req"));
  $("btn-req-case-2").addEventListener("click", () => setReqModo("com_req"));

  $("proc-req-reservar-folhas").addEventListener("input", () => {
    const val = Math.max(0, Math.min(50, Number($("proc-req-reservar-folhas").value) || 0));
    state.proc.reservarFolhasReq = val;
    saveProcessDraftSession();
  });

  $("chk-proc-skip-stamp-req").addEventListener("change", (e) => {
    state.proc.pularCarimboReq = Boolean(e.target.checked);
    saveProcessDraftSession();
  });

  $("input-proc-upload-req").addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    await handleRequisicaoUpload(file, state.proc.neIds);
  });

  $("btn-nc-case-1")?.addEventListener("click", () => setNcModo("sem_nc"));
  $("btn-nc-case-2")?.addEventListener("click", () => setNcModo("com_nc"));

  $("proc-nc-reservar-folhas")?.addEventListener("input", () => {
    const val = Math.max(0, Math.min(50, Number($("proc-nc-reservar-folhas").value) || 0));
    state.proc.reservarFolhasNc = val;
    renderProcessAlerts();
    saveProcessDraftSession();
  });

  $("btn-nc-count-acervo")?.addEventListener("click", async () => {
    await contarPaginasNcDisponiveis({ silent: false });
  });

  $("chk-proc-skip-stamp-nc")?.addEventListener("change", (e) => {
    state.proc.pularCarimboNc = Boolean(e.target.checked);
    saveProcessDraftSession();
  });

  $("btn-proc-add-nc")?.addEventListener("click", () => {
    const raw = ($("input-proc-add-nc")?.value || "").trim().toUpperCase();
    if (!raw) return;
    let matches = state.index?.ncByChave.get(raw) || [];
    if (!matches.length) {
      const found = (state.index?.creditos || []).find(
        (nc) => !nc.sigilo_lgpd && (nc.chave?.toUpperCase() === raw || nc.id?.toUpperCase() === raw || String(nc.numero || "").toUpperCase() === raw)
      );
      if (found) matches = [found];
    }
    const valida = matches.find((nc) => !nc.sigilo_lgpd && (nc.documentos || []).some((d) => d.tipo === "nc_oficial"));
    if (!valida) {
      showToast("NC não encontrada no acervo ou sem PDF disponível.");
      return;
    }
    if (!state.proc.extraNcChaves.includes(valida.chave)) {
      state.proc.extraNcChaves.push(valida.chave);
    }
    state.proc.ncModo = "com_nc";
    rebuildProcessPiecesPreservingLocal();
    renderProcessPieces();
    renderProcessNcUI();
    renderProcessAlerts();
    saveProcessDraftSession();
    $("input-proc-add-nc").value = "";
    showToast(`Nota de Crédito ${valida.chave} adicionada ao processo!`);
  });

  $("input-proc-upload-nc")?.addEventListener("change", async (e) => {
    const files = Array.from(e.target.files || []);
    e.target.value = "";
    if (!files.length) return;
    await handleNcUpload(files);
  });

  $("btn-cert-case-1")?.addEventListener("click", () => setCertModo("sem_cert"));
  $("btn-cert-case-2")?.addEventListener("click", () => setCertModo("com_cert"));

  $("proc-cert-reservar-folhas")?.addEventListener("input", () => {
    const val = Math.max(0, Math.min(50, Number($("proc-cert-reservar-folhas").value) || 0));
    state.proc.reservarFolhasCert = val;
    renderProcessAlerts();
    saveProcessDraftSession();
  });

  $("btn-cert-count-acervo")?.addEventListener("click", async () => {
    await contarPaginasCertidoesDisponiveis({ silent: false });
  });

  $("btn-ne-case-1")?.addEventListener("click", () => setNeModo("sem_ne"));
  $("btn-ne-case-2")?.addEventListener("click", () => setNeModo("com_ne"));

  $("proc-ne-reservar-folhas")?.addEventListener("input", () => {
    const val = Math.max(0, Math.min(50, Number($("proc-ne-reservar-folhas").value) || 0));
    state.proc.reservarFolhasNe = val;
    renderProcessAlerts();
    saveProcessDraftSession();
  });

  $("btn-ne-count-acervo")?.addEventListener("click", async () => {
    await contarPaginasNeDisponiveis({ silent: false });
  });

  $("chk-proc-skip-stamp-ne")?.addEventListener("change", (e) => {
    state.proc.pularCarimboNe = Boolean(e.target.checked);
    saveProcessDraftSession();
  });

  $("input-proc-upload-ne")?.addEventListener("change", async (e) => {
    const files = Array.from(e.target.files || []);
    e.target.value = "";
    if (!files.length) return;
    await handleNeUpload(files);
  });

  [
    "proc-capa-codigo",
    "proc-data-req",
    "proc-data-od",
    "proc-objeto",
    "proc-fundamento",
    "proc-sig-nome",
    "proc-sig-posto",
    "proc-sig-cargo",
  ].forEach((id) => {
    $(id).addEventListener("input", syncProcInputsToState);
    $(id).addEventListener("change", syncProcInputsToState);
  });

  $("btn-proc-compact-capa").addEventListener("click", () => {
    const tipo = normalizarTipoProcesso(state.proc.tipoProcesso);
    const nes = state.proc.neIds.map((id) => state.index?.neMap.get(id)).filter(Boolean);
    const ug = nes[0]?.ug || "160329";
    const numeros = nes.map((n) => n.numero || n.chave.slice(-6));
    const codCompleto = formatarCodigoCapaComTipo(ug, numeros, tipo, false);
    const codCompacto = formatarCodigoCapaComTipo(ug, numeros, tipo, true);
    state.proc.capaCodigo = state.proc.capaCodigo === codCompacto ? codCompleto : codCompacto;
    state.proc.capaCodigoEditadoManual = true;
    $("proc-capa-codigo").value = state.proc.capaCodigo;
    $("proc-modal-title").textContent = state.proc.capaCodigo;
    $("btn-proc-compact-capa").textContent =
      state.proc.capaCodigo === codCompacto ? "Lista Completa" : "Compactar";
    saveProcessDraftSession();
  });

  $("proc-nes-chips").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-remove-ne]");
    if (!btn) return;
    state.proc.neIds = state.proc.neIds.filter((id) => id !== btn.dataset.removeNe);
    rebuildProcessPiecesPreservingLocal();
    renderProcessNesAndInputs();
    renderProcessPieces();
    renderProcessNcUI();
    renderProcessCertidoesUI();
    renderProcessNeUI();
    renderProcessAlerts();
    saveProcessDraftSession();
  });

  $("btn-proc-add-siblings").addEventListener("click", () => {
    const extra = ($("btn-proc-add-siblings").dataset.sibIds || "").split(",").filter(Boolean);
    state.proc.neIds = Array.from(new Set([...state.proc.neIds, ...extra]));
    const nes = state.proc.neIds.map((id) => state.index.neMap.get(id)).filter(Boolean);
    const odDates = nes.map((n) => n.data_assinatura_od_iso).filter(Boolean).sort();
    if (odDates.length) state.proc.dataAssinaturaOdIso = odDates[odDates.length - 1];
    rebuildProcessPiecesPreservingLocal();
    renderProcessNesAndInputs();
    renderProcessPieces();
    renderProcessNcUI();
    renderProcessCertidoesUI();
    renderProcessNeUI();
    renderProcessAlerts();
    saveProcessDraftSession();
  });

  $("btn-proc-add-ne").addEventListener("click", () => {
    const raw = $("input-proc-add-ne").value.trim().toUpperCase();
    if (!raw) return;
    let found = state.index?.neMap.get(raw);
    if (!found) {
      found = (state.index?.empenhos || []).find((n) => !n.sigilo_lgpd && (n.chave === raw || n.id === raw));
    }
    if (!found || found.sigilo_lgpd) {
      showToast("NE não encontrada ou protegida por sigilo LGPD.");
      return;
    }
    if (!state.proc.neIds.includes(found.id)) {
      state.proc.neIds.push(found.id);
      const nes = state.proc.neIds.map((id) => state.index.neMap.get(id)).filter(Boolean);
      const odDates = nes.map((n) => n.data_assinatura_od_iso).filter(Boolean).sort();
      if (odDates.length) state.proc.dataAssinaturaOdIso = odDates[odDates.length - 1];
      rebuildProcessPiecesPreservingLocal();
      renderProcessNesAndInputs();
      renderProcessPieces();
      renderProcessNcUI();
      renderProcessCertidoesUI();
      renderProcessNeUI();
      renderProcessAlerts();
      saveProcessDraftSession();
    }
    $("input-proc-add-ne").value = "";
  });

  $("input-proc-upload-certs").addEventListener("change", async (e) => {
    const files = Array.from(e.target.files || []);
    e.target.value = "";
    if (!files.length) return;
    const sel = $("sel-proc-upload-cnpj");
    const opt = sel.options[sel.selectedIndex];
    const cnpj = sel.value || "";
    const razao = opt?.dataset?.razao || "FORNECEDOR";
    await handleCertidoesUpload(files, cnpj, razao, state.proc.neIds);
    state.proc.certModo = "com_cert";
    rebuildProcessPiecesPreservingLocal();
    renderProcessNesAndInputs();
    renderProcessPieces();
    renderProcessCertidoesUI();
    renderProcessAlerts();
    saveProcessDraftSession();
  });

  $("input-proc-extra-pdf").addEventListener("change", async (e) => {
    const files = Array.from(e.target.files || []);
    e.target.value = "";
    if (!files.length) return;
    for (const file of files) {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const up = file.name.toUpperCase();
      let rot = "Requisição";
      if (up.includes("DESPACHO")) rot = "Despacho";
      else if (up.includes("BAR")) rot = "BAR";
      else if (up.includes("BI")) rot = "BI";
      else if (up.includes("ANULAC")) rot = "Termo de Anulação";
      else if (up.includes("REFORC")) rot = "Termo de Reforço";
      // Inserir antes das certidões
      const certIdx = state.proc.pecas.findIndex((p) => p.key === "certidoes" || p.key === "ne_oficial");
      const nova = {
        uid: `local_ex_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        key: "extra",
        rotulo: rot,
        origem: "local",
        bytes,
        nomeArquivo: file.name,
        include: true,
        sub: `${file.name} (anexo local)`,
      };
      if (certIdx >= 0) state.proc.pecas.splice(certIdx, 0, nova);
      else state.proc.pecas.push(nova);
    }
    renderProcessPieces();
  });

  $("proc-pieces-list").addEventListener("click", (e) => {
    const toggle = e.target.closest("[data-piece-toggle]");
    if (toggle) {
      const idx = Number(toggle.dataset.pieceToggle);
      const p = state.proc.pecas[idx];
      p.include = toggle.checked;
      if (p.include) p.countOnly = false;
      if (p.key === "ne_oficial" && state.proc.stage !== "etapa1") {
        const anyNeAtiva = state.proc.pecas.some((x) => x.key === "ne_oficial" && x.include);
        state.proc.neModo = anyNeAtiva ? "com_ne" : "sem_ne";
        renderProcessNeUI();
        if (!anyNeAtiva && (state.proc.reservarFolhasNe || 0) === 0) {
          contarPaginasNeDisponiveis({ silent: true });
        }
      }
      if (p.key === "requisicao") {
        const anyReqAtiva = state.proc.pecas.some((x) => x.key === "requisicao" && (x.include || x.countOnly));
        state.proc.reqModo = anyReqAtiva ? "com_req" : "sem_req";
        renderProcessRequisitionUI();
      }
      if (p.key === "nc" && state.proc.tipoProcesso !== "anulacao") {
        const anyNcAtiva = state.proc.pecas.some((x) => x.key === "nc" && (x.include || x.countOnly));
        state.proc.ncModo = anyNcAtiva ? "com_nc" : "sem_nc";
        renderProcessNcUI();
      }
      if (p.key === "certidoes" && state.proc.tipoProcesso !== "anulacao") {
        const anyCertAtiva = state.proc.pecas.some((x) => x.key === "certidoes" && (x.include || x.countOnly));
        state.proc.certModo = anyCertAtiva ? "com_cert" : "sem_cert";
        renderProcessCertidoesUI();
      }
      renderProcessPieces();
      renderProcessAlerts();
      saveProcessDraftSession();
      return;
    }
    const countBtn = e.target.closest("[data-piece-count]");
    if (countBtn) {
      const idx = Number(countBtn.dataset.pieceCount);
      const p = state.proc.pecas[idx];
      if (!p.include) {
        p.countOnly = !p.countOnly;
        renderProcessPieces();
        renderProcessRequisitionUI();
        renderProcessAlerts();
      }
      return;
    }
    const up = e.target.closest("[data-piece-up]");
    if (up) {
      const idx = Number(up.dataset.pieceUp);
      if (idx > 0) {
        const tmp = state.proc.pecas[idx - 1];
        state.proc.pecas[idx - 1] = state.proc.pecas[idx];
        state.proc.pecas[idx] = tmp;
        renderProcessPieces();
      }
      return;
    }
    const dn = e.target.closest("[data-piece-down]");
    if (dn) {
      const idx = Number(dn.dataset.pieceDown);
      if (idx < state.proc.pecas.length - 1) {
        const tmp = state.proc.pecas[idx + 1];
        state.proc.pecas[idx + 1] = state.proc.pecas[idx];
        state.proc.pecas[idx] = tmp;
        renderProcessPieces();
      }
      return;
    }
    const del = e.target.closest("[data-piece-del]");
    if (del) {
      const idx = Number(del.dataset.pieceDel);
      const rem = state.proc.pecas[idx];
      if (rem?.extraNcChave) {
        state.proc.extraNcChaves = (state.proc.extraNcChaves || []).filter((c) => c !== rem.extraNcChave);
      }
      state.proc.pecas.splice(idx, 1);
      renderProcessPieces();
      renderProcessRequisitionUI();
      renderProcessNcUI();
      renderProcessCertidoesUI();
      renderProcessNeUI();
      renderProcessAlerts();
      saveProcessDraftSession();
    }
  });

  // Geração de peças individuais e Processo Completo
  const setProgress = (msg = "") => {
    const box = $("proc-progress-bar");
    if (!msg) {
      box.classList.add("hidden");
    } else {
      $("proc-progress-text").textContent = msg;
      box.classList.remove("hidden");
    }
  };

  $("btn-gen-capa").addEventListener("click", async () => {
    syncProcInputsToState();
    try {
      setProgress("Gerando Capa de Processo...");
      const nes = state.proc.neIds.map((id) => state.index.neMap.get(id)).filter(Boolean);
      const bytes = await gerarCapaPdf(
        {
          ug: nes[0]?.ug || "160329",
          numerosNe: nes.map((n) => n.numero || n.chave.slice(-6)),
          codigoCapa: state.proc.capaCodigo,
          objeto: state.proc.objeto,
          fundamentoLegal: state.proc.fundamento,
        },
        await ensureBrasaoBytes()
      );
      showProcessPdfPreview(bytes, nomeArquivoProcessoGerado("CAPA"));
    } catch (err) {
      showToast(err?.message || String(err), 5000);
    } finally {
      setProgress("");
    }
  });

  $("btn-open-diex-modal")?.addEventListener("click", () => {
    openDiexModal(state.proc.neIds, {
      triggerEl: $("btn-open-diex-modal"),
      fromProcessModal: true,
      forcedTipo: tipoDiexPorTipoProcesso(state.proc.tipoProcesso),
    });
  });

  $("btn-gen-diex-shortcut")?.addEventListener("click", () => {
    openDiexModal(state.proc.neIds, {
      triggerEl: $("btn-gen-diex-shortcut"),
      fromProcessModal: true,
      forcedTipo: tipoDiexPorTipoProcesso(state.proc.tipoProcesso),
    });
  });

  $("btn-open-site-req")?.addEventListener("click", () => {
    try {
      const nes = state.proc.neIds.map((id) => state.index?.neMap.get(id)).filter(Boolean);
      const prefs = loadDiexPrefs();
      const dados = inferirDadosDiexDasNes(nes, state.index?.ncByChave, prefs);
      dados.tipo = tipoDiexPorTipoProcesso(state.proc.tipoProcesso);
      if (state.proc.dataRequisicaoIso) dados.cabecalho.dataIso = state.proc.dataRequisicaoIso;
      const url = montarUrlSiteRequisicoes(prefs.siteUrl || state.diex.siteUrl, dados);
      window.open(url, "_blank", "noopener,noreferrer");
    } catch (err) {
      showToast(err?.message || String(err), 5000);
    }
  });

  $("btn-gen-abertura").addEventListener("click", async () => {
    syncProcInputsToState();
    if (!state.proc.dataRequisicaoIso) {
      showToast("Informe a Data da Requisição para gerar o Termo de Abertura.", 4500);
      $("proc-data-req").focus();
      return;
    }
    try {
      setProgress("Gerando Termo de Abertura...");
      const bytes = await gerarTermoAberturaPdf(
        {
          dataRequisicaoIso: state.proc.dataRequisicaoIso,
          signatarioNome: state.proc.sigNome,
          signatarioPosto: state.proc.sigPosto,
          signatarioCargo: state.proc.sigCargo,
        },
        await ensureBrasaoBytes(),
        {
          aplicarCarimbo: state.proc.carimboAtivo,
          numerarCarimbo: state.proc.carimboNumerar,
          rubricaImg: await getRubricaForStamp(),
        }
      );
      showProcessPdfPreview(bytes, nomeArquivoProcessoGerado("TERMO_ABERTURA"));
    } catch (err) {
      showToast(err?.message || String(err), 5000);
    } finally {
      setProgress("");
    }
  });

  $("btn-gen-encerramento").addEventListener("click", async () => {
    syncProcInputsToState();
    if (!state.proc.dataAssinaturaOdIso) {
      showToast("Informe a Data de Assinatura pelo OD para gerar o Termo de Encerramento.", 4500);
      $("proc-data-od").focus();
      return;
    }
    try {
      setProgress("Gerando Termo de Encerramento...");
      const bytes = await gerarTermoEncerramentoPdf(
        {
          dataAssinaturaOdIso: state.proc.dataAssinaturaOdIso,
          signatarioNome: state.proc.sigNome,
          signatarioPosto: state.proc.sigPosto,
          signatarioCargo: state.proc.sigCargo,
        },
        await ensureBrasaoBytes(),
        {
          aplicarCarimbo: state.proc.carimboAtivo,
          numeroFolha: null,
          rubricaImg: await getRubricaForStamp(),
        }
      );
      showProcessPdfPreview(bytes, nomeArquivoProcessoGerado("TERMO_ENCERRAMENTO"));
    } catch (err) {
      showToast(err?.message || String(err), 5000);
    } finally {
      setProgress("");
    }
  });

  $("btn-gen-certidoes").addEventListener("click", async () => {
    const certPecas = state.proc.pecas.filter((p) => p.include && p.key === "certidoes");
    if (!certPecas.length) {
      showToast("Nenhuma certidão marcada na lista de peças.");
      return;
    }
    try {
      setProgress("Unificando certidões do processo...");
      const resolved = [];
      for (const p of certPecas) {
        resolved.push({ rotulo: p.rotulo, bytes: await fetchPecaBytes(p) });
      }
      const res = await montarProcessoPdf({
        capaBytes: null,
        pecas: resolved,
        incluirIndice: false,
        aplicarCarimbo: state.proc.carimboAtivo,
        numerarCarimbo: false,
        rubricaImg: await getRubricaForStamp(),
        onProgress: setProgress,
      });
      showProcessPdfPreview(res.bytes, nomeArquivoProcessoGerado("CERTIDOES"));
    } catch (err) {
      showToast(err?.message || String(err), 5000);
    } finally {
      setProgress("");
    }
  });

  $("btn-gen-indice").addEventListener("click", async () => {
    try {
      setProgress("Contando páginas reais das peças para gerar Índice...");
      const brasao = await ensureBrasaoBytes();
      const pecasContagem = [];
      for (const p of state.proc.pecas) {
        if ((!p.include && !p.countOnly) || p.key === "capa" || p.key === "indice") continue;
        if (p.origem === "gerado") {
          pecasContagem.push({ rotulo: p.rotulo, somenteContar: true, qtdPaginas: 1 });
        } else {
          const b = await fetchPecaBytes(p);
          if (b) {
            pecasContagem.push({ rotulo: p.rotulo, bytes: b, somenteContar: true });
          }
        }
      }
      const res = await montarProcessoPdf({
        capaBytes: null,
        pecas: pecasContagem,
        incluirIndice: true,
        aplicarCarimbo: false,
        reservarFolhasRequisicao: state.proc.reqModo === "sem_req" ? state.proc.reservarFolhasReq : 0,
        reservarFolhasNc:
          state.proc.tipoProcesso !== "anulacao" && state.proc.ncModo === "sem_nc"
            ? state.proc.reservarFolhasNc
            : 0,
        reservarFolhasCertidoes:
          state.proc.tipoProcesso !== "anulacao" && state.proc.certModo === "sem_cert"
            ? state.proc.reservarFolhasCert
            : 0,
        reservarFolhasNe:
          state.proc.stage !== "etapa1" && state.proc.neModo === "sem_ne" ? state.proc.reservarFolhasNe : 0,
        rotuloRequisicao: rotuloRequisicaoPorTipo(state.proc.tipoProcesso),
        brasaoBytes: brasao,
        onProgress: setProgress,
      });
      showProcessPdfPreview(res.bytes, nomeArquivoProcessoGerado("INDICE"), res.itensIndice, res.totalFolhas);
    } catch (err) {
      showToast(err?.message || String(err), 5000);
    } finally {
      setProgress("");
    }
  });

  $("btn-gen-processo").addEventListener("click", async () => {
    syncProcInputsToState();
    const nes = state.proc.neIds.map((id) => state.index.neMap.get(id)).filter(Boolean);
    const incCapa = state.proc.pecas.some((p) => p.key === "capa" && p.include);
    const incIndice = state.proc.pecas.some((p) => p.key === "indice" && p.include);
    const incAbertImprimir = state.proc.pecas.some((p) => p.key === "abertura" && p.include);
    const incEncerrImprimir = state.proc.pecas.some((p) => p.key === "encerramento" && p.include);

    const cron = validarCronologiaDatas({
      dataRequisicaoIso: state.proc.dataRequisicaoIso,
      datasEmissaoIso: nes.map((n) => n.data_iso),
      dataAssinaturaOdIso: state.proc.dataAssinaturaOdIso,
      exigirAbertura: incAbertImprimir,
      exigirEncerramento: incEncerrImprimir,
      ignorarComparacaoEmissao: state.proc.tipoProcesso !== "principal",
    });
    if (cron.erros.length) {
      showToast(cron.erros[0], 5500);
      return;
    }

    try {
      const brasao = await ensureBrasaoBytes();
      let capaBytes = null;
      if (incCapa) {
        setProgress("Gerando Capa de Processo...");
        capaBytes = await gerarCapaPdf(
          {
            ug: nes[0]?.ug || "160329",
            numerosNe: nes.map((n) => n.numero || n.chave.slice(-6)),
            codigoCapa: state.proc.capaCodigo,
            objeto: state.proc.objeto,
            fundamentoLegal: state.proc.fundamento,
          },
          brasao
        );
      }

      const pecasResolvidas = [];
      for (const p of state.proc.pecas) {
        if ((!p.include && !p.countOnly) || p.key === "capa" || p.key === "indice") continue;
        const apenasContar = !p.include && Boolean(p.countOnly);

        if (apenasContar) {
          if (p.origem === "gerado") {
            pecasResolvidas.push({ rotulo: p.rotulo, somenteContar: true, qtdPaginas: 1 });
          } else {
            setProgress(`Contando páginas (Etapa 1): ${p.rotulo}...`);
            const b = await fetchPecaBytes(p);
            if (b) {
              pecasResolvidas.push({ rotulo: p.rotulo, bytes: b, somenteContar: true });
            }
          }
          continue;
        }

        if (p.key === "abertura") {
          setProgress("Gerando Termo de Abertura...");
          const abBytes = await gerarTermoAberturaPdf(
            {
              dataRequisicaoIso: state.proc.dataRequisicaoIso,
              signatarioNome: state.proc.sigNome,
              signatarioPosto: state.proc.sigPosto,
              signatarioCargo: state.proc.sigCargo,
            },
            brasao,
            { aplicarCarimbo: false }
          );
          pecasResolvidas.push({ rotulo: p.rotulo, bytes: abBytes, pularCarimbo: false });
        } else if (p.key === "encerramento") {
          setProgress("Gerando Termo de Encerramento...");
          const encBytes = await gerarTermoEncerramentoPdf(
            {
              dataAssinaturaOdIso: state.proc.dataAssinaturaOdIso,
              signatarioNome: state.proc.sigNome,
              signatarioPosto: state.proc.sigPosto,
              signatarioCargo: state.proc.sigCargo,
            },
            brasao,
            { aplicarCarimbo: false }
          );
          pecasResolvidas.push({ rotulo: p.rotulo, bytes: encBytes, pularCarimbo: false });
        } else {
          setProgress(`Carregando ${p.rotulo}...`);
          const b = await fetchPecaBytes(p);
          if (b) {
            const pularCarimbo =
              (p.key === "requisicao" && Boolean(state.proc.pularCarimboReq)) ||
              (p.key === "nc" && Boolean(state.proc.pularCarimboNc)) ||
              (p.key === "ne_oficial" && Boolean(state.proc.pularCarimboNe));
            pecasResolvidas.push({
              rotulo: p.rotulo,
              bytes: b,
              pularCarimbo,
            });
          }
        }
      }

      const res = await montarProcessoPdf({
        capaBytes,
        pecas: pecasResolvidas,
        incluirIndice: incIndice,
        aplicarCarimbo: state.proc.carimboAtivo,
        numerarCarimbo: state.proc.carimboNumerar,
        rubricaImg: await getRubricaForStamp(),
        reservarFolhasRequisicao: state.proc.reqModo === "sem_req" ? state.proc.reservarFolhasReq : 0,
        reservarFolhasNc:
          state.proc.tipoProcesso !== "anulacao" && state.proc.ncModo === "sem_nc"
            ? state.proc.reservarFolhasNc
            : 0,
        reservarFolhasCertidoes:
          state.proc.tipoProcesso !== "anulacao" && state.proc.certModo === "sem_cert"
            ? state.proc.reservarFolhasCert
            : 0,
        reservarFolhasNe:
          state.proc.stage !== "etapa1" && state.proc.neModo === "sem_ne" ? state.proc.reservarFolhasNe : 0,
        rotuloRequisicao: rotuloRequisicaoPorTipo(state.proc.tipoProcesso),
        brasaoBytes: brasao,
        onProgress: setProgress,
      });
      showProcessPdfPreview(res.bytes, nomeArquivoProcessoGerado(), res.itensIndice, res.totalFolhas);
      showToast(`Processo montado (${res.totalPaginas} pág. p/ imprimir, ${res.totalFolhas} folha(s) no Índice)!`);
    } catch (err) {
      showToast(`Erro ao montar processo: ${err?.message || err}`, 6000);
    } finally {
      setProgress("");
    }
  });

  $("btn-proc-print").addEventListener("click", () => {
    if (!state.proc.outputUrl) return;
    const win = window.open(state.proc.outputUrl, "_blank", "noopener,noreferrer");
    if (win) {
      win.addEventListener("load", () => {
        try {
          win.focus();
          win.print();
        } catch {}
      });
    } else {
      const iframe = $("proc-pdf-stage").querySelector("iframe");
      try {
        iframe?.contentWindow?.focus();
        iframe?.contentWindow?.print();
      } catch {
        showToast("Use o botão Baixar PDF ou Ctrl+P na aba aberta.");
      }
    }
  });

  $("btn-proc-download").addEventListener("click", () => {
    if (!state.proc.outputBytes) return;
    const blob = new Blob([state.proc.outputBytes], { type: "application/pdf" });
    triggerBlobDownload(blob, state.proc.outputFilename || "Processo_BCMS.pdf");
  });

  $("btn-proc-save-acervo").addEventListener("click", async () => {
    if (!state.proc.outputBytes || !state.provider?.supportsSaveProcesso) return;
    const btn = $("btn-proc-save-acervo");
    btn.disabled = true;
    btn.textContent = "Salvando...";
    try {
      const res = await state.provider.saveProcesso({
        fileName: state.proc.outputFilename || nomeArquivoProcessoGerado(),
        bytes: state.proc.outputBytes,
      });
      showToast(`Processo salvo no Acervo: ${res.caminho_relativo}`, 5500);
    } catch (err) {
      showToast(`Erro ao salvar no Acervo: ${err?.message || err}`, 5500);
    } finally {
      btn.disabled = false;
      btn.textContent = "Salvar no Acervo";
    }
  });

  window.addEventListener("beforeunload", saveProcessDraftSession);
  window.addEventListener("pagehide", saveProcessDraftSession);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") saveProcessDraftSession();
  });
}

// ==========================================================================
// GERADOR DE DIEx (REQUISIÇÃO INICIAL, REFORÇO E ANULAÇÃO) + PONTE CLOUD RUN
// ==========================================================================
function loadDiexPrefs() {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.diexPrefs);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function saveDiexPrefs() {
  if (!state.diex.data) return;
  const d = state.diex.data;
  try {
    localStorage.setItem(
      STORAGE_KEYS.diexPrefs,
      JSON.stringify({
        requisitante: d.cabecalho?.requisitante,
        autoridades: d.autoridades,
        pca: d.pca,
        siteUrl: state.diex.siteUrl,
      })
    );
  } catch {}
}

function saveDiexDraftSession() {
  if (!state.diex.data) return;
  try {
    sessionStorage.setItem(STORAGE_KEYS.diexDraftSession, JSON.stringify(state.diex.data));
  } catch {}
}

function revokeDiexOutputUrl() {
  if (state.diex.outputUrl) {
    URL.revokeObjectURL(state.diex.outputUrl);
    state.diex.outputUrl = "";
  }
}

function populateDiexCatalogSelects() {
  const fill = (id, arr, labelFn = (x) => x.rotulo || x.texto || x) => {
    const el = $(id);
    if (!el || el.options.length) return;
    el.innerHTML = arr.map((item) => {
      const val = typeof item === "string" ? item : item.id ?? item.funcao ?? "";
      return `<option value="${escapeHtml(val)}">${escapeHtml(labelFn(item))}</option>`;
    }).join("");
  };

  const elPreset = $("diex-req-preset");
  if (elPreset && !elPreset.options.length) {
    elPreset.innerHTML =
      `<option value="">— Selecionar seção padrão —</option>` +
      REQUISITANTES.map((r, i) => `<option value="${i}">${escapeHtml(r.funcao)} (${escapeHtml(r.origem)})</option>`).join("");
  }

  fill("diex-req-posto", ["", ...POSTOS], (x) => (x ? x : "— Sem posto —"));
  fill("diex-modalidade", MODALIDADES);
  fill("diex-tipo-un", TIPOS_UNIDADE);
  fill("diex-fund-disp", FUNDAMENTOS_DISPENSA);
  fill("diex-fund-inex", FUNDAMENTOS_INEXIGIBILIDADE);
  fill("diex-tipo-emp", TIPOS_EMPENHO);
  fill("diex-fin-id", FINALIDADES, (x) => (x.objeto ? `[${x.objeto === "SERVICO" ? "Serv." : "Mat."}] ${x.texto}` : x.texto));
  fill("diex-ref-motivo", MOTIVOS_REFORCO, (x) => x.texto);
  fill("diex-anu-motivo", MOTIVOS_ANULACAO, (x) => x.texto);
}

function setDiexTipoTab(tipo) {
  if (!state.diex.data) return;
  state.diex.data.tipo = tipo;
  ["REQUISICAO", "REFORCO", "ANULACAO"].forEach((t) => {
    const btn = document.querySelector(`[data-diex-tipo="${t}"]`);
    if (btn) {
      btn.classList.toggle("is-stage-active", t === tipo);
      btn.setAttribute("aria-selected", t === tipo ? "true" : "false");
    }
  });
  $("diex-panel-req").classList.toggle("hidden", tipo !== "REQUISICAO");
  $("diex-panel-ref").classList.toggle("hidden", tipo !== "REFORCO");
  $("diex-panel-anu").classList.toggle("hidden", tipo !== "ANULACAO");
  $("diex-credito-section").classList.toggle("hidden", tipo === "ANULACAO");
  $("diex-itens-section").classList.toggle("hidden", tipo === "ANULACAO");
  renderDiexItemsEditor();
  renderDiexAnulacaoEditor();
  updateDiexValidationAndBadge();
  saveDiexDraftSession();
}

function renderDiexItemsEditor() {
  const d = state.diex.data;
  const host = $("diex-itens-editor");
  if (!d || !host || d.tipo === "ANULACAO") return;

  const unitOpts = (cur) =>
    UNIDADES_MEDIDA.map((u) => `<option value="${escapeHtml(u)}" ${u === cur ? "selected" : ""}>${escapeHtml(u)}</option>`).join("");

  const renderItemRow = (fIdx, iIdx, it) => `
    <div class="diex-item-row" data-diex-f="${fIdx}" data-diex-i="${iIdx}">
      <div class="field">
        <label>Descrição do Item / Serviço</label>
        <input type="text" data-item-field="descricao" value="${escapeHtml(it.descricao || "")}">
      </div>
      <div class="diex-item-grid">
        <div class="field">
          <label>Item</label>
          <input type="text" class="mono" data-item-field="item" value="${escapeHtml(it.item || "")}">
        </div>
        <div class="field">
          <label>SI</label>
          <input type="text" class="mono" data-item-field="si" value="${escapeHtml(it.si || "")}">
        </div>
        <div class="field">
          <label>UND</label>
          <select data-item-field="und">${unitOpts(it.und || "Und")}</select>
        </div>
        <div class="field">
          <label>Qtde</label>
          <input type="text" class="mono" data-item-field="qtde" value="${escapeHtml(String(it.qtde ?? 1).replace(".", ","))}">
        </div>
        <div class="field">
          <label>Valor Unit (R$)</label>
          <input type="text" class="mono" data-item-field="valorUnit" value="${escapeHtml((Number(it.valorUnitC || 0) / 100).toFixed(2).replace(".", ","))}">
        </div>
        <div style="display:flex;align-items:center;gap:6px;justify-content:flex-end;">
          <span class="mono" style="font-size:var(--fs-xs);font-weight:700;">${escapeHtml(formatBRL(it.totalC || 0))}</span>
          <button type="button" class="btn btn-sm" data-del-item="${fIdx}:${iIdx}" title="Remover item">×</button>
        </div>
      </div>
    </div>`;

  if (d.tipo === "REQUISICAO") {
    host.innerHTML = (d.fornecedores || []).map((f, fIdx) => `
      <div class="diex-forn-card">
        <div class="section-head-inline">
          <strong>${escapeHtml(f.nome || "FORNECEDOR")} (${escapeHtml(f.doc || "—")})</strong>
          <span class="mono" style="font-size:var(--fs-xs);font-weight:700;">Subtotal: ${escapeHtml(formatBRL(f.totalC || 0))}</span>
        </div>
        ${(f.itens || []).map((it, iIdx) => renderItemRow(fIdx, iIdx, it)).join("")}
      </div>
    `).join("") || `<span class="hint">Nenhum fornecedor carregado.</span>`;
  } else {
    const ne = d.neReforco || {};
    host.innerHTML = `
      <div class="diex-forn-card">
        <div class="section-head-inline">
          <strong>${escapeHtml(ne.nomeFavorecido || "FORNECEDOR")} (${escapeHtml(ne.docFavorecido || "—")})</strong>
          <span class="mono" style="font-size:var(--fs-xs);">NE atual: ${escapeHtml(formatBRL(ne.valorAtualC || 0))}</span>
        </div>
        ${(d.itensReforco || []).map((it, iIdx) => renderItemRow(0, iIdx, it)).join("")}
      </div>`;
  }
}

function renderDiexAnulacaoEditor() {
  const d = state.diex.data;
  const host = $("diex-anu-list");
  if (!d || !host || d.tipo !== "ANULACAO") return;

  host.innerHTML = (d.empenhosAnulacao || []).map((e, idx) => `
    <div class="diex-anu-card" data-anu-idx="${idx}">
      <div class="section-head-inline">
        <strong>${escapeHtml(e.chave)} · ${escapeHtml(e.favorecidoNome)}</strong>
        <span class="mono" style="font-size:var(--fs-xs);">Saldo atual: ${escapeHtml(formatBRL(e.valorAtualC || 0))}</span>
      </div>
      <div class="kv-grid">
        <div class="field">
          <label>Tipo de Anulação</label>
          <select data-anu-field="tipo">
            <option value="TOTAL" ${e.tipo === "TOTAL" ? "selected" : ""}>Anulação Total</option>
            <option value="PARCIAL" ${e.tipo === "PARCIAL" ? "selected" : ""}>Anulação Parcial</option>
          </select>
        </div>
        <div class="field">
          <label>Já Liquidado no SIAFI (R$)</label>
          <input type="text" class="mono" data-anu-field="liquidado" value="${escapeHtml((Number(e.liquidadoC || 0) / 100).toFixed(2).replace(".", ","))}">
        </div>
        <div class="field">
          <label>Valor a Anular (R$)</label>
          <input type="text" class="mono" data-anu-field="valorAnular" ${e.tipo === "TOTAL" ? "disabled" : ""} value="${escapeHtml((Number(e.valorAnularC || 0) / 100).toFixed(2).replace(".", ","))}">
        </div>
        <div class="field">
          <label>Itens a anular (opcional)</label>
          <input type="text" data-anu-field="itensAnuladosTxt" placeholder="Ex: Item 1: R$ 500,00" value="${escapeHtml(e.itensAnuladosTxt || "")}">
        </div>
      </div>
    </div>
  `).join("");
}

function syncDiexInputsToState() {
  const d = state.diex.data;
  if (!d) return;

  d.cabecalho.diex = $("diex-num").value.trim();
  d.cabecalho.nup = $("diex-nup").value.trim();
  d.cabecalho.dataIso = $("diex-data").value;
  d.cabecalho.modoAssinatura = "FISICA";
  d.cabecalho.requisitante.posto = $("diex-req-posto").value;
  d.cabecalho.requisitante.nome = $("diex-req-nome").value.trim();
  d.cabecalho.requisitante.funcao = $("diex-req-funcao").value.trim();
  d.cabecalho.requisitante.respondendo = Boolean($("diex-req-resp").checked);

  d.autoridades.fiscal.posto = $("diex-fisc-posto").value.trim() || AUTORIDADES_PADRAO.fiscal.posto;
  d.autoridades.fiscal.nome = $("diex-fisc-nome").value.trim() || AUTORIDADES_PADRAO.fiscal.nome;
  d.autoridades.od.posto = $("diex-od-posto").value.trim() || AUTORIDADES_PADRAO.od.posto;
  d.autoridades.od.nome = $("diex-od-nome").value.trim() || AUTORIDADES_PADRAO.od.nome;
  state.diex.siteUrl = $("diex-site-url").value.trim() || APP_PUBLIC_CONFIG.defaultRequisicoesSiteUrl;

  d.objeto = $("diex-objeto").value;
  d.modalidade = $("diex-modalidade").value;
  d.licitacao.tipoUnidade = $("diex-tipo-un").value;
  d.licitacao.numero = $("diex-lic-num").value.trim();
  d.licitacao.ugg = $("diex-lic-ugg").value.trim();
  d.licitacao.nomeOm = $("diex-lic-om").value.trim();
  d.licitacao.fundamentoDispensa = $("diex-fund-disp").value;
  d.licitacao.fundamentoInexigibilidade = $("diex-fund-inex").value;
  d.tipoEmpenho = $("diex-tipo-emp").value;
  d.finalidade.id = $("diex-fin-id").value;
  d.finalidade.outra = $("diex-fin-outra").value.trim();
  d.contrato.possui = Boolean($("diex-ctr-possui").checked);
  d.contrato.numero = $("diex-ctr-num").value.trim();
  d.pca.consta = Boolean($("diex-pca-consta").checked);
  d.pca.classe = $("diex-pca-classe").value.trim();
  d.pca.contratacao = $("diex-pca-nr").value.trim();
  d.pca.justificativa = $("diex-pca-just").value.trim();

  d.neReforco.ug = $("diex-ref-ug").value.trim();
  d.neReforco.chave = $("diex-ref-ne").value.trim().toUpperCase();
  d.motivoReforco.id = $("diex-ref-motivo").value;
  d.motivoReforco.detalhe = $("diex-ref-detalhe").value.trim();

  d.motivoAnulacao.id = $("diex-anu-motivo").value;
  d.motivoAnulacao.detalhe = $("diex-anu-detalhe").value.trim();
  d.consultouSiafi = Boolean($("diex-anu-siafi").checked);
  d.reempenho = Boolean($("diex-anu-reemp").checked);

  d.fonte.nc = $("diex-nc").value.trim().toUpperCase();
  d.fonte.emitente = $("diex-nc-emit").value.trim();
  d.fonte.ug = $("diex-nc-ug").value.trim();
  d.fonte.nd = $("diex-nc-nd").value.trim();
  d.fonte.pi = $("diex-nc-pi").value.trim().toUpperCase();
  d.fonte.ptres = $("diex-nc-ptres").value.trim();
  d.fonte.ugr = $("diex-nc-ugr").value.trim();
  d.anexarNc = Boolean($("diex-anexar-nc").checked);

  $("diex-fund-disp-wrap").classList.toggle("hidden", d.modalidade !== "DISPENSA");
  $("diex-fund-inex-wrap").classList.toggle("hidden", d.modalidade !== "INEXIGIBILIDADE");
  $("diex-fin-outra-wrap").classList.toggle("hidden", d.finalidade.id !== "OUTRA");
  $("diex-ctr-num").classList.toggle("hidden", !d.contrato.possui);
  $("diex-pca-sim-wrap").classList.toggle("hidden", !d.pca.consta);
  $("diex-pca-nao-wrap").classList.toggle("hidden", d.pca.consta);

  updateDiexValidationAndBadge();
  saveDiexPrefs();
  saveDiexDraftSession();
}

function updateDiexValidationAndBadge() {
  const d = state.diex.data;
  if (!d) return;
  const val = validarDadosDiex(d);
  $("diex-total-badge").textContent = formatBRL(val.totalC);

  const box = $("diex-alerts-box");
  if (!val.erros.length && !val.avisos.length) {
    box.classList.add("hidden");
    box.innerHTML = "";
  } else {
    box.classList.remove("hidden");
    box.classList.toggle("has-error", val.erros.length > 0);
    box.innerHTML = [
      ...val.erros.map((e) => `<div><strong>Falta:</strong> ${escapeHtml(e)}</div>`),
      ...val.avisos.map((a) => `<div><strong>Aviso:</strong> ${escapeHtml(a)}</div>`),
    ].join("");
  }
}

function renderDiexForm() {
  const d = state.diex.data;
  if (!d) return;
  populateDiexCatalogSelects();

  $("diex-modal-title").textContent = d.neChaves?.length ? `DIEx · ${d.neChaves.join(", ")}` : "Gerador de DIEx Oficial";
  $("diex-origin-banner").innerHTML = d.semItensTg
    ? `<span><strong>Origem TG (pendente de assinatura):</strong> crédito enriquecido pela NC vinculada; confira descrição, unidade e itens antes de gerar o DIEx.</span>`
    : `<span><strong>Origem NE Emitida + NC:</strong> campos preenchidos automaticamente com base na Nota de Empenho e na Nota de Crédito vinculada.</span>`;

  $("diex-num").value = d.cabecalho.diex || "";
  $("diex-nup").value = d.cabecalho.nup || "";
  $("diex-data").value = d.cabecalho.dataIso || "";
  $("diex-req-posto").value = d.cabecalho.requisitante.posto || "";
  $("diex-req-nome").value = d.cabecalho.requisitante.nome || "";
  $("diex-req-funcao").value = d.cabecalho.requisitante.funcao || "";
  $("diex-req-resp").checked = Boolean(d.cabecalho.requisitante.respondendo);

  $("diex-fisc-posto").value = d.autoridades.fiscal.posto;
  $("diex-fisc-nome").value = d.autoridades.fiscal.nome;
  $("diex-od-posto").value = d.autoridades.od.posto;
  $("diex-od-nome").value = d.autoridades.od.nome;
  $("diex-site-url").value = state.diex.siteUrl;

  $("diex-objeto").value = d.objeto || "MATERIAL";
  $("diex-modalidade").value = d.modalidade || "PREGAO";
  $("diex-tipo-un").value = d.licitacao.tipoUnidade || "PARTICIPANTE";
  $("diex-lic-num").value = d.licitacao.numero || "";
  $("diex-lic-ugg").value = d.licitacao.ugg || "";
  $("diex-lic-om").value = d.licitacao.nomeOm || "";
  $("diex-fund-disp").value = d.licitacao.fundamentoDispensa || "ART75_II";
  $("diex-fund-inex").value = d.licitacao.fundamentoInexigibilidade || "ART74_I";
  $("diex-tipo-emp").value = d.tipoEmpenho || "ORDINARIO";
  $("diex-fin-id").value = d.finalidade.id || FINALIDADES[0].id;
  $("diex-fin-outra").value = d.finalidade.outra || "";
  $("diex-ctr-possui").checked = Boolean(d.contrato.possui);
  $("diex-ctr-num").value = d.contrato.numero || "";
  $("diex-pca-consta").checked = Boolean(d.pca.consta);
  $("diex-pca-classe").value = d.pca.classe || "";
  $("diex-pca-nr").value = d.pca.contratacao || "";
  $("diex-pca-just").value = d.pca.justificativa || "";

  $("diex-ref-ug").value = d.neReforco.ug || "";
  $("diex-ref-ne").value = d.neReforco.chave || "";
  $("diex-ref-motivo").value = d.motivoReforco.id || MOTIVOS_REFORCO[0].id;
  $("diex-ref-detalhe").value = d.motivoReforco.detalhe || "";

  $("diex-anu-motivo").value = d.motivoAnulacao.id || MOTIVOS_ANULACAO[0].id;
  $("diex-anu-detalhe").value = d.motivoAnulacao.detalhe || "";
  $("diex-anu-siafi").checked = Boolean(d.consultouSiafi);
  $("diex-anu-reemp").checked = Boolean(d.reempenho);

  $("diex-nc").value = d.fonte.nc || "";
  $("diex-nc-emit").value = d.fonte.emitente || "";
  $("diex-nc-ug").value = d.fonte.ug || "";
  $("diex-nc-nd").value = d.fonte.nd || "";
  $("diex-nc-pi").value = d.fonte.pi || "";
  $("diex-nc-ptres").value = d.fonte.ptres || "";
  $("diex-nc-ugr").value = d.fonte.ugr || "";
  $("diex-anexar-nc").checked = Boolean(d.anexarNc);

  $("diex-fund-disp-wrap").classList.toggle("hidden", d.modalidade !== "DISPENSA");
  $("diex-fund-inex-wrap").classList.toggle("hidden", d.modalidade !== "INEXIGIBILIDADE");
  $("diex-fin-outra-wrap").classList.toggle("hidden", d.finalidade.id !== "OUTRA");
  $("diex-ctr-num").classList.toggle("hidden", !d.contrato.possui);
  $("diex-pca-sim-wrap").classList.toggle("hidden", !d.pca.consta);
  $("diex-pca-nao-wrap").classList.toggle("hidden", d.pca.consta);

  setDiexTipoTab(d.tipo || "REQUISICAO");
}

function nomeArquivoDiexGerado() {
  const d = state.diex.data;
  const pref = { REQUISICAO: "Requisicao_Inicial", REFORCO: "Reforco", ANULACAO: "Anulacao" }[d?.tipo || "REQUISICAO"];
  const ug = d?.fonte?.ug || "160329";
  const ne = (d?.neChaves?.[0] || "DIEx").replace(/[^A-Za-z0-9_-]+/g, "_");
  return `${pref}_${ug}_${ne}.pdf`;
}

function openDiexModal(neIds, { triggerEl = null, fromProcessModal = false, forcedTipo = null } = {}) {
  const nes = (neIds || []).map((id) => state.index?.neMap.get(id)).filter(Boolean);
  if (!nes.length) {
    showToast("Selecione ao menos uma Nota de Empenho pública.");
    return;
  }
  try {
    const prefs = loadDiexPrefs();
    if (prefs.siteUrl) state.diex.siteUrl = prefs.siteUrl;
    let dados = inferirDadosDiexDasNes(nes, state.index?.ncByChave, prefs);

    // Restaurar rascunho da sessao se for para a mesma combinacao de NEs
    try {
      const dr = sessionStorage.getItem(STORAGE_KEYS.diexDraftSession);
      if (dr) {
        const parsed = JSON.parse(dr);
        if (Array.isArray(parsed.neIds) && parsed.neIds.join("|") === dados.neIds.join("|")) {
          dados = { ...dados, ...parsed };
        }
      }
    } catch {}

    if (forcedTipo && ["REQUISICAO", "REFORCO", "ANULACAO"].includes(forcedTipo)) {
      dados.tipo = forcedTipo;
    }

    state.diex.data = dados;
    state.diex.openedFromProcessModal = Boolean(fromProcessModal);
    state.diex.triggerEl = triggerEl || null;
    revokeDiexOutputUrl();
    state.diex.outputBytes = null;
    $("btn-diex-incluir-proc").disabled = true;
    $("btn-diex-baixar").disabled = true;
    $("btn-diex-salvar-acervo").classList.toggle("hidden", !state.provider?.supportsUploadRequisicao);
    $("btn-diex-salvar-acervo").disabled = true;
    $("diex-pdf-stage").innerHTML = `
      <div class="pdf-placeholder">
        <strong>Pronto para gerar o DIEx Oficial</strong>
        <span>Confira os campos pré-preenchidos à esquerda e clique em <strong>Gerar PDF / Prévia</strong>, ou abra pré-preenchido no Site de Requisições.</span>
      </div>`;

    renderDiexForm();
    $("diex-modal").classList.remove("hidden");
    document.body.style.overflow = "hidden";
  } catch (err) {
    showToast(err?.message || String(err), 5000);
  }
}

function closeDiexModal() {
  saveDiexDraftSession();
  $("diex-modal").classList.add("hidden");
  if ($("process-modal").classList.contains("hidden") && $("doc-modal").classList.contains("hidden")) {
    document.body.style.overflow = "";
  }
  revokeDiexOutputUrl();
  $("diex-pdf-stage").innerHTML = "";
  if (state.diex.triggerEl && typeof state.diex.triggerEl.focus === "function") {
    state.diex.triggerEl.focus();
  }
  state.diex.triggerEl = null;
}

function wireDiexModalEvents() {
  $("btn-diex-close").addEventListener("click", closeDiexModal);
  $("diex-modal").addEventListener("click", (e) => {
    if (e.target === $("diex-modal")) closeDiexModal();
  });

  document.querySelectorAll("[data-diex-tipo]").forEach((btn) => {
    btn.addEventListener("click", () => setDiexTipoTab(btn.dataset.diexTipo));
  });

  $("diex-req-preset").addEventListener("change", (e) => {
    const idx = e.target.value;
    if (idx === "" || !state.diex.data) return;
    const preset = REQUISITANTES[Number(idx)];
    if (preset) {
      $("diex-req-funcao").value = preset.funcao;
      if (!$("diex-num").value.trim() || /^\d+$/.test($("diex-num").value.trim())) {
        const num = ($("diex-num").value.match(/^\d+/) || ["1"])[0];
        $("diex-num").value = `${num}-${preset.origem}`;
      }
      syncDiexInputsToState();
    }
  });

  [
    "diex-num", "diex-nup", "diex-data", "diex-req-posto", "diex-req-nome", "diex-req-funcao", "diex-req-resp",
    "diex-objeto", "diex-modalidade", "diex-tipo-un", "diex-lic-num", "diex-lic-ugg", "diex-lic-om",
    "diex-fund-disp", "diex-fund-inex", "diex-tipo-emp", "diex-fin-id", "diex-fin-outra",
    "diex-ctr-possui", "diex-ctr-num", "diex-pca-consta", "diex-pca-classe", "diex-pca-nr", "diex-pca-just",
    "diex-ref-ug", "diex-ref-ne", "diex-ref-motivo", "diex-ref-detalhe",
    "diex-anu-motivo", "diex-anu-detalhe", "diex-anu-siafi", "diex-anu-reemp",
    "diex-nc", "diex-nc-emit", "diex-nc-ug", "diex-nc-nd", "diex-nc-pi", "diex-nc-ptres", "diex-nc-ugr", "diex-anexar-nc",
    "diex-fisc-posto", "diex-fisc-nome", "diex-od-posto", "diex-od-nome", "diex-site-url",
  ].forEach((id) => {
    const el = $(id);
    if (!el) return;
    el.addEventListener("input", syncDiexInputsToState);
    el.addEventListener("change", syncDiexInputsToState);
  });

  $("diex-itens-editor").addEventListener("input", (e) => {
    const row = e.target.closest(".diex-item-row");
    const fld = e.target.dataset?.itemField;
    const d = state.diex.data;
    if (!row || !fld || !d) return;
    const fIdx = Number(row.dataset.diexF);
    const iIdx = Number(row.dataset.diexI);
    const lista = d.tipo === "REQUISICAO" ? d.fornecedores[fIdx]?.itens : d.itensReforco;
    const it = lista?.[iIdx];
    if (!it) return;
    if (fld === "qtde") it.qtde = parseQuantidadeNum(e.target.value);
    else if (fld === "valorUnit") it.valorUnitC = parseValorReaisParaCentavos(e.target.value);
    else it[fld] = e.target.value;

    recalcularTotaisDiex(d);
    const spanTot = row.querySelector(".diex-item-grid span.mono");
    if (spanTot) spanTot.textContent = formatBRL(it.totalC || 0);
    if (d.tipo === "REQUISICAO" && d.fornecedores[fIdx]) {
      const subSpan = row.closest(".diex-forn-card")?.querySelector(".section-head-inline span.mono");
      if (subSpan) subSpan.textContent = `Subtotal: ${formatBRL(d.fornecedores[fIdx].totalC || 0)}`;
    }
    updateDiexValidationAndBadge();
    saveDiexDraftSession();
  });

  $("diex-itens-editor").addEventListener("change", (e) => {
    if (e.target.dataset?.itemField === "und") {
      const row = e.target.closest(".diex-item-row");
      const d = state.diex.data;
      if (!row || !d) return;
      const lista = d.tipo === "REQUISICAO" ? d.fornecedores[Number(row.dataset.diexF)]?.itens : d.itensReforco;
      const it = lista?.[Number(row.dataset.diexI)];
      if (it) {
        it.und = e.target.value;
        saveDiexDraftSession();
      }
    }
  });

  $("diex-itens-editor").addEventListener("click", (e) => {
    const del = e.target.closest("[data-del-item]");
    if (!del || !state.diex.data) return;
    const [fIdx, iIdx] = del.dataset.delItem.split(":").map(Number);
    const lista = state.diex.data.tipo === "REQUISICAO" ? state.diex.data.fornecedores[fIdx]?.itens : state.diex.data.itensReforco;
    if (lista && lista.length > 1) {
      lista.splice(iIdx, 1);
      renderDiexItemsEditor();
      updateDiexValidationAndBadge();
      saveDiexDraftSession();
    } else {
      showToast("O DIEx precisa manter ao menos 1 linha de item.");
    }
  });

  $("btn-diex-add-item").addEventListener("click", () => {
    const d = state.diex.data;
    if (!d) return;
    const novo = {
      item: "",
      si: "",
      descricao: "",
      und: d.objeto === "SERVICO" ? "SV" : "Und",
      qtde: 1,
      valorUnitC: 0,
      totalC: 0,
    };
    if (d.tipo === "REQUISICAO") {
      if (!d.fornecedores.length) d.fornecedores.push({ doc: "", nome: "FORNECEDOR", itens: [], totalC: 0 });
      novo.item = String(d.fornecedores[0].itens.length + 1);
      d.fornecedores[0].itens.push(novo);
    } else if (d.tipo === "REFORCO") {
      novo.item = String(d.itensReforco.length + 1);
      d.itensReforco.push(novo);
    }
    renderDiexItemsEditor();
    updateDiexValidationAndBadge();
    saveDiexDraftSession();
  });

  $("diex-anu-list").addEventListener("input", (e) => {
    const card = e.target.closest(".diex-anu-card");
    const fld = e.target.dataset?.anuField;
    const d = state.diex.data;
    if (!card || !fld || !d) return;
    const reg = d.empenhosAnulacao[Number(card.dataset.anuIdx)];
    if (!reg) return;
    if (fld === "liquidado") reg.liquidadoC = parseValorReaisParaCentavos(e.target.value);
    else if (fld === "valorAnular") reg.valorAnularC = parseValorReaisParaCentavos(e.target.value);
    else reg[fld] = e.target.value;
    updateDiexValidationAndBadge();
    saveDiexDraftSession();
  });

  $("diex-anu-list").addEventListener("change", (e) => {
    if (e.target.dataset?.anuField !== "tipo") return;
    const card = e.target.closest(".diex-anu-card");
    const reg = state.diex.data?.empenhosAnulacao?.[Number(card?.dataset?.anuIdx)];
    if (!reg) return;
    reg.tipo = e.target.value;
    renderDiexAnulacaoEditor();
    updateDiexValidationAndBadge();
    saveDiexDraftSession();
  });

  $("btn-diex-gerar").addEventListener("click", async () => {
    syncDiexInputsToState();
    const d = state.diex.data;
    const val = validarDadosDiex(d);
    if (!val.ok) {
      showToast(val.erros[0], 5500);
      return;
    }
    try {
      const brasao = await ensureBrasaoBytes();
      const bytes = await gerarDiexPdf(d, brasao, {
        aplicarCarimbo: state.proc.carimboAtivo,
        numerarCarimbo: false,
        rubricaImg: await getRubricaForStamp(),
      });
      revokeDiexOutputUrl();
      const blob = new Blob([bytes], { type: "application/pdf" });
      const url = URL.createObjectURL(blob);
      state.diex.outputBytes = bytes;
      state.diex.outputFilename = nomeArquivoDiexGerado();
      state.diex.outputUrl = url;

      $("btn-diex-incluir-proc").disabled = false;
      $("btn-diex-baixar").disabled = false;
      const canSave = Boolean(state.provider?.supportsUploadRequisicao);
      $("btn-diex-salvar-acervo").classList.toggle("hidden", !canSave);
      $("btn-diex-salvar-acervo").disabled = !canSave;

      const stage = $("diex-pdf-stage");
      const iframe = document.createElement("iframe");
      iframe.className = "pdf-iframe";
      iframe.title = state.diex.outputFilename;
      iframe.src = url;
      stage.innerHTML = "";
      stage.appendChild(iframe);
      showToast("DIEx gerado com sucesso!");
    } catch (err) {
      showToast(`Erro ao gerar DIEx: ${err?.message || err}`, 6000);
    }
  });

  $("btn-diex-baixar").addEventListener("click", () => {
    if (!state.diex.outputBytes) return;
    triggerBlobDownload(new Blob([state.diex.outputBytes], { type: "application/pdf" }), state.diex.outputFilename || "DIEx_BCMS.pdf");
  });

  $("btn-diex-salvar-acervo").addEventListener("click", async () => {
    if (!state.diex.outputBytes || !state.provider?.supportsUploadRequisicao) return;
    const btn = $("btn-diex-salvar-acervo");
    btn.disabled = true;
    btn.textContent = "Salvando...";
    try {
      const d = state.diex.data;
      const res = await state.provider.uploadRequisicao({
        ug: d.fonte?.ug || "160329",
        neChaves: d.neChaves || [],
        tipoDiex: d.tipo,
        fileName: state.diex.outputFilename || nomeArquivoDiexGerado(),
        bytes: state.diex.outputBytes,
      });
      registrarRequisicaoEmMemoria(res, d.neIds || []);
      recomputeAndRender();
      showToast(`DIEx salvo no Acervo: ${res.caminho_relativo}`, 5500);
    } catch (err) {
      showToast(`Erro ao salvar DIEx: ${err?.message || err}`, 5500);
    } finally {
      btn.disabled = false;
      btn.textContent = "Salvar no Acervo";
    }
  });

  $("btn-diex-incluir-proc").addEventListener("click", async () => {
    if (!state.diex.outputBytes || !state.diex.data) return;
    const d = state.diex.data;
    const fname = state.diex.outputFilename || nomeArquivoDiexGerado();
    const tipoProcAlvo =
      d.tipo === "REFORCO" ? "reforco" : d.tipo === "ANULACAO" ? "anulacao" : "principal";
    const rotulo = rotuloRequisicaoPorTipo(tipoProcAlvo);

    // Gera versão limpa sem carimbo duplicado para que o montador numere Fls. NN corretamente
    let bytesParaProcesso = new Uint8Array(state.diex.outputBytes);
    try {
      const brasao = await ensureBrasaoBytes();
      bytesParaProcesso = await gerarDiexPdf(d, brasao, { aplicarCarimbo: false });
    } catch {}

    if (!state.diex.openedFromProcessModal || $("process-modal").classList.contains("hidden")) {
      await openProcessModal(d.neIds || []);
    }
    if (state.proc.tipoProcesso !== tipoProcAlvo) {
      setTipoProcesso(tipoProcAlvo);
    }
    if (d.cabecalho?.dataIso) {
      state.proc.dataRequisicaoIso = d.cabecalho.dataIso;
    }
    state.proc.pecas.push({
      uid: `local_diex_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      key: "requisicao",
      rotulo,
      origem: "local",
      bytes: bytesParaProcesso,
      nomeArquivo: fname,
      include: true,
      sub: `${fname} (DIEx gerado agora)`,
    });
    state.proc.reqModo = "com_req";
    rebuildProcessPiecesPreservingLocal();
    renderProcessNesAndInputs();
    renderProcessPieces();
    renderProcessRequisitionUI();
    renderProcessCertidoesUI();
    renderProcessAlerts();
    saveProcessDraftSession();
    closeDiexModal();
    showToast(`${rotulo} incluída no processo para montagem e impressão!`);
  });

  $("btn-diex-abrir-site").addEventListener("click", () => {
    syncDiexInputsToState();
    const url = montarUrlSiteRequisicoes(state.diex.siteUrl, state.diex.data);
    window.open(url, "_blank", "noopener,noreferrer");
  });

  // Alternar exibição/máscara de CPF na tela (útil para compartilhamento de tela)
  const lgpdPill = $("lgpd-pill");
  if (lgpdPill) {
    const atualizarPillCpf = () => {
      lgpdPill.textContent = state.maskCpf
        ? "🔒 Acesso Restrito · CPF Mascarado"
        : "🔑 Acesso Restrito · CPF Visível";
      lgpdPill.setAttribute("aria-pressed", String(state.maskCpf));
    };
    atualizarPillCpf();
    lgpdPill.addEventListener("click", () => {
      state.maskCpf = !state.maskCpf;
      atualizarPillCpf();
      if (state.index) renderResults();
      if (state.currentItem) renderModalDetails(state.currentItem);
    });
  }

  // Colar link ou código da chave uma única vez direto na tela de abertura
  const formChave = $("gate-chave-form");
  if (formChave) {
    formChave.addEventListener("submit", async (e) => {
      e.preventDefault();
      const input = $("gate-chave-input");
      const bruto = String(input?.value || "").trim();
      const hashCandidato = bruto.includes("#")
        ? bruto.slice(bruto.indexOf("#"))
        : bruto.startsWith("acesso=")
          ? `#${bruto}`
          : `#acesso=${bruto}`;
      const decodificada = decodeAccessPayload(hashCandidato);
      if (!decodificada) {
        showToast("Link ou chave inválida. Cole o link completo com #acesso=…");
        input?.focus();
        return;
      }
      if (input) input.value = "";
      guardarChave(decodificada);
      await abrirCom(new AppsScriptProvider(decodificada.u, decodificada.t));
    });
  }

  window.addEventListener("pagehide", saveDiexDraftSession);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") saveDiexDraftSession();
  });
}

async function bootstrap() {
  wireEvents();
  mostrarCarregando();

  // 1. Link com a chave (#acesso=...): guarda e tira do endereço, para não ficar
  //    visível na barra nem ir parar num favorito ou print.
  const doLink = decodeAccessPayload(window.location.hash);
  if (doLink) {
    try {
      window.history.replaceState(null, "", window.location.pathname + window.location.search);
    } catch {}
    guardarChave(doLink);
  }

  // 2. Chave do link ou de antes (recarregar a página não pede o link de novo).
  const chave = doLink || lerChave();
  if (chave) {
    await abrirCom(new AppsScriptProvider(chave.u, chave.t));
    return;
  }

  // 3. No PC do BCMS: servidor local na porta 8765 (ou ?local=1) abre direto.
  const isLocalHost = ["127.0.0.1", "localhost"].includes(window.location.hostname);
  if (isLocalHost && (window.location.port === "8765" || window.location.search.includes("local=1"))) {
    mostrarCarregando("Procurando o servidor local…");
    const localApi = new LocalApiProvider();
    const status = await localApi.detect();
    if (status && status.tem_banco) {
      await abrirCom(localApi);
      return;
    }
  }

  mostrarErroAbertura(ERRO_SEM_CHAVE);
}

bootstrap();
