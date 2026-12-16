// Motor Client-Side de Geração dos 3 Tipos de DIEx (Requisição, Reforço e Anulação) — BCMS
// Espelha textos legais, catálogos, autoridades e diagramação oficial de Requisicoes-Empenho-BCMS.

import { encodeUtf8Base64Url, formatBRL } from "./config.js";
import { drawCarimboOnRotatedPage, gerarCarimboPngBytes, toWinAnsiSafe } from "./process-builder.js";

const A4_W = 595.0;
const A4_H = 842.0;
const MG_ESQ = 56.7; // 2,0 cm
const MG_DIR = 36.0; // 1,27 cm
const MG_TOPO = 36.0; // 1,27 cm
const MG_BASE = 68.0; // 2,4 cm
const LARG_UTIL = A4_W - MG_ESQ - MG_DIR;

const MESES = [
  "janeiro",
  "fevereiro",
  "março",
  "abril",
  "maio",
  "junho",
  "julho",
  "agosto",
  "setembro",
  "outubro",
  "novembro",
  "dezembro",
];

export const CABECALHO_DIEX = [
  "MINISTÉRIO DA DEFESA",
  "EXÉRCITO BRASILEIRO",
  "COLOG          Ba Ap Log",
  "BATALHÃO CENTRAL DE MANUTENÇÃO E SUPRIMENTO",
  "(Batalhão Marechal Dutra)",
];

export const AUTORIDADES_PADRAO = {
  destinatario: "Ao Sr Fiscal Administrativo do BCMS",
  fiscal: {
    posto: "Cap",
    nome: "LUIS HENRIQUE ARAÚJO FOWLER",
    funcao: "Fiscal Administrativo",
  },
  od: {
    posto: "Cel",
    nome: "WANDERCLEIDSON DA SILVA RODRIGUES",
    funcao: "Ordenador de Despesas",
  },
};

export const TIPOS_UNIDADE = [
  { id: "GERENCIADORA", rotulo: "UG Gerenciadora", frase: "UG GERENCIADORA" },
  { id: "PARTICIPANTE", rotulo: "UG Participante", frase: "UG PARTICIPANTE" },
  { id: "NAO_PARTICIPANTE", rotulo: "UG Não Participante (adesão / carona)", frase: "UG NÃO PARTICIPANTE" },
];

export const MODALIDADES = [
  { id: "PREGAO", rotulo: "Pregão (SRP)" },
  { id: "DISPENSA", rotulo: "Dispensa de licitação" },
  { id: "INEXIGIBILIDADE", rotulo: "Inexigibilidade de licitação" },
  { id: "CONTRATO", rotulo: "Contrato vigente" },
];

export const FUNDAMENTOS_DISPENSA = [
  { id: "ART75_I", rotulo: "Art. 75, I — obras/serv. engenharia e mnt viaturas", frase: "art. 75, I, da Lei 14.133/2021" },
  { id: "ART75_II", rotulo: "Art. 75, II — demais compras e serviços", frase: "art. 75, II, da Lei 14.133/2021" },
  { id: "ART75_OUTRO", rotulo: "Outro inciso do art. 75", frase: "art. 75 da Lei 14.133/2021" },
];

export const FUNDAMENTOS_INEXIGIBILIDADE = [
  { id: "ART74_I", rotulo: "Art. 74, I — Fornecedor exclusivo", frase: "art. 74, I, da Lei 14.133/2021" },
  { id: "ART74_II", rotulo: "Art. 74, II — Setor artístico", frase: "art. 74, II, da Lei 14.133/2021" },
  { id: "ART74_III", rotulo: "Art. 74, III — Serv. técnicos especializados", frase: "art. 74, III, da Lei 14.133/2021" },
  { id: "ART74_IV", rotulo: "Art. 74, IV — Credenciamento", frase: "art. 74, IV, da Lei 14.133/2021" },
  { id: "ART74_V", rotulo: "Art. 74, V — Aquisição ou locação de imóvel", frase: "art. 74, V, da Lei 14.133/2021" },
  { id: "ART74_OUTRO", rotulo: "Outro fundamento do art. 74", frase: "art. 74 da Lei 14.133/2021" },
];

export const TIPOS_EMPENHO = [
  { id: "ORDINARIO", rotulo: "Ordinário" },
  { id: "GLOBAL", rotulo: "Global" },
  { id: "ESTIMATIVO", rotulo: "Estimativo" },
];

export const FINALIDADES = [
  { id: "MNT_VTR_NBLD", objeto: "MATERIAL", texto: "manutenção corretiva e preventiva das viaturas não blindadas" },
  { id: "MNT_VTR_BLD", objeto: "MATERIAL", texto: "manutenção da capacidade de emprego das viaturas blindadas" },
  { id: "SV_MNT_VTR", objeto: "SERVICO", texto: "manutenção das viaturas da Organização Militar" },
  { id: "SV_MNT_EQUIP", objeto: "SERVICO", texto: "manutenção de equipamentos e máquinas da Organização Militar" },
  { id: "MNT_PREDIAL", objeto: "MATERIAL", texto: "manutenção predial das instalações da Organização Militar" },
  { id: "SV_MNT_PREDIAL", objeto: "SERVICO", texto: "manutenção e conservação das instalações da Organização Militar" },
  { id: "SUBSISTENCIA", objeto: "MATERIAL", texto: "aquisição de gêneros alimentícios para a subsistência da tropa" },
  { id: "COMBUSTIVEL_LUB", objeto: "MATERIAL", texto: "reposição de combustíveis e lubrificantes" },
  { id: "EXPEDIENTE", objeto: "MATERIAL", texto: "reposição de material de expediente e de consumo da Organização Militar" },
  { id: "INFORMATICA", objeto: "MATERIAL", texto: "aquisição de material de tecnologia da informação e comunicações" },
  { id: "SV_TI", objeto: "SERVICO", texto: "contratação de serviços de tecnologia da informação e impressão" },
  { id: "MOBILIARIO", objeto: "MATERIAL", texto: "aquisição de mobiliário e equipamentos para a Organização Militar" },
  { id: "SAUDE", objeto: "MATERIAL", texto: "aquisição de insumos para atendimento de saúde" },
  { id: "UNIFORMES", objeto: "MATERIAL", texto: "aquisição de fardamento, bandeiras e artigos de representação" },
  { id: "SV_GRAFICO", objeto: "SERVICO", texto: "contratação de serviços gráficos e de comunicação visual" },
  { id: "SV_APROVISIONAMENTO", objeto: "SERVICO", texto: "manutenção de equipamentos de aprovisionamento" },
  { id: "OUTRA", objeto: "", texto: "Outra finalidade (digitar livremente)" },
];

export const MOTIVOS_REFORCO = [
  { id: "DEMANDA_ADICIONAL", texto: "Insuficiência do empenho original diante de demanda adicional do mesmo objeto, dentro do quantitativo da ata e da disponibilidade de crédito" },
  { id: "ESTIMATIVA_INSUFICIENTE", texto: "Insuficiência do empenho original, emitido por estimativa ou de forma global, para cobrir as entregas ou parcelas previstas" },
  { id: "COMPLEMENTACAO_ITEM", texto: "Complementação de quantidade de item já empenhado, para atender necessidade superveniente" },
  { id: "REGULARIZACAO_VALOR", texto: "Regularização de diferença de valor apurada entre o empenho emitido e o preço do item" },
  { id: "OUTRO", texto: "Outro motivo (especificar / personalizado)" },
];

export const MOTIVOS_ANULACAO = [
  { id: "SALDO_NAO_UTILIZADO", texto: "Saldo remanescente não utilizado após a conclusão do fornecimento ou da prestação do serviço" },
  { id: "CANCELAMENTO", texto: "Cancelamento do fornecimento ou do serviço, por interesse da Administração ou por inexecução do contratado" },
  { id: "ERRO_EMISSAO", texto: "Erro na emissão do empenho (valor, classificação orçamentária ou favorecido), com necessidade de reemissão" },
  { id: "REEMPENHO_PI", texto: "Anulação para reempenho, por mudança de Plano Interno, natureza de despesa ou fonte, com retorno do crédito à Nota de Crédito" },
  { id: "SEM_ACEITE", texto: "Fornecedor não confirmou o aceite ou não deu início ao fornecimento no prazo" },
  { id: "INSUBSISTENCIA", texto: "Insubsistência do compromisso que originou o empenho" },
  { id: "OUTRO", texto: "Outro motivo (especificar / personalizado)" },
];

export const REQUISITANTES = [
  { funcao: "Chefe da Seção de Transporte", origem: "Transporte/CCAp/Cmdo" },
  { funcao: "Chefe do Almoxarifado", origem: "ALMOX/S4/BCMS" },
  { funcao: "Chefe da Seção de Manutenção (COSM)", origem: "COSM/CMDO/BCMS" },
  { funcao: "Chefe da Seção de Aprovisionamento", origem: "APROV/CCAp/Cmdo" },
  { funcao: "Chefe da Seção de Tecnologia da Informação", origem: "STI/CCAp/Cmdo" },
];

export const POSTOS = [
  "Gen Ex", "Gen Div", "Gen Bda", "Cel", "Ten Cel", "Maj", "Cap",
  "1º Ten", "2º Ten", "Asp", "S Ten", "1º Sgt", "2º Sgt", "3º Sgt", "Cb", "Sd", "SC",
];

export const UNIDADES_MEDIDA = [
  "Und", "SV", "Cx", "Pct", "Pç", "Par", "Jg", "Kit", "Kg", "L", "m", "m²", "m³", "Rolo", "Fr", "Gl", "Sc", "Mês", "Hora",
];

function getPdfLib() {
  const lib = globalThis.PDFLib || (typeof window !== "undefined" ? window.PDFLib : null);
  if (!lib) {
    throw new Error("Biblioteca pdf-lib não carregada. Recarregue a página.");
  }
  return lib;
}

export function dataPorExtensoSimples(iso) {
  const s = String(iso || "").trim();
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})/) || [];
  if (!m.length) return "____ de ____________ de 2026.";
  const mes = MESES[Number(m[2]) - 1] || "—";
  return `${Number(m[3])} de ${mes} de ${Number(m[1])}.`;
}

export function hojeIsoLocal() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function arredondarCentavos(qtdeNum, valorUnitC) {
  const q = Number(qtdeNum || 0);
  const v = Number(valorUnitC || 0);
  if (!Number.isFinite(q) || !Number.isFinite(v) || q <= 0 || v <= 0) return 0;
  return Math.round(q * v);
}

export function parseValorReaisParaCentavos(str) {
  if (typeof str === "number" && Number.isFinite(str)) {
    return Math.round(str * 100);
  }
  let s = String(str ?? "").trim().replace(/[R$\s]/g, "");
  if (!s) return 0;
  if (s.includes(",") && s.includes(".")) {
    s = s.replace(/\./g, "").replace(",", ".");
  } else if (s.includes(",")) {
    s = s.replace(",", ".");
  }
  const n = Number(s);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) : 0;
}

export function parseQuantidadeNum(str) {
  if (typeof str === "number" && Number.isFinite(str)) return Math.max(0, str);
  let s = String(str ?? "").trim().replace(/\s/g, "");
  if (!s) return 0;
  if (s.includes(",") && s.includes(".")) {
    s = s.replace(/\./g, "").replace(",", ".");
  } else if (s.includes(",")) {
    s = s.replace(",", ".");
  }
  const n = Number(s);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function fmtQtdeBr(val) {
  const n = parseQuantidadeNum(val);
  if (!n) return "0";
  return n.toLocaleString("pt-BR", { maximumFractionDigits: 5 });
}

function limparResumoDesc(txt, max = 200) {
  const s = String(txt || "").replace(/\s+/g, " ").trim();
  if (s.length <= max) return s;
  return `${s.slice(0, max).trimEnd()}...`;
}

function normalizarModalidade(raw) {
  const up = String(raw || "").toUpperCase();
  if (up.includes("DISP")) return "DISPENSA";
  if (up.includes("INEX")) return "INEXIGIBILIDADE";
  if (up.includes("CONTR")) return "CONTRATO";
  return "PREGAO";
}

function normalizarTipoEmpenho(raw) {
  const up = String(raw || "").toUpperCase();
  if (up.includes("GLOB")) return "GLOBAL";
  if (up.includes("ESTIM")) return "ESTIMATIVO";
  if (up.includes("ORD")) return "ORDINARIO";
  return "";
}

function extrairSubelementoDescricao(desc) {
  const m = String(desc || "").match(/\b3390\d{2}\s+(\d{2})\b/);
  return m ? m[1] : "";
}

function extrairLicitacaoDescricao(ne) {
  const desc = String(ne?.descricao || "").toUpperCase();
  let numero = String(ne?.pregao || "").trim();
  if (!numero) {
    const mp = desc.match(/\b(?:UGP|PREGAO|PE|DISP(?:ENSA)?|INEX|CTR|CONTRATO)\s*(?:N[º°]?)?\s*(\d{1,5}\/\d{4})/);
    if (mp) numero = mp[1];
  }
  let ugg = String(ne?.uasg_pregao || "").trim();
  if (!ugg) {
    const mu = desc.match(/\b(?:UASG|UGG|UGP|OM)\s*(?:N[º°]?)?\s*(\d{6})\b/) || desc.match(/\b\d{1,5}\/\d{4}\s+(\d{6})\b/);
    if (mu) ugg = mu[1];
  }
  if (!ugg) ugg = String(ne?.ug || "160329");

  let tipoUnidade = "PARTICIPANTE";
  if (desc.includes("CARONA") || desc.includes("ADESAO") || desc.includes("NAO PARTICIP")) {
    tipoUnidade = "NAO_PARTICIPANTE";
  } else if (desc.includes("UGG") || ugg === "160329" || ugg === "167329") {
    tipoUnidade = desc.includes("UGP") ? "PARTICIPANTE" : "GERENCIADORA";
  }

  let modalidade = normalizarModalidade(ne?.modalidade);
  if (!ne?.modalidade) {
    if (desc.includes("DISP")) modalidade = "DISPENSA";
    else if (desc.includes("INEX")) modalidade = "INEXIGIBILIDADE";
    else if (desc.includes("CONTRATO")) modalidade = "CONTRATO";
  }

  return { numero, ugg, tipoUnidade, modalidade, nomeOm: ugg === "160329" ? "BCMS" : "" };
}

export function sugerirTipoDiex(nes) {
  const valid = (nes || []).filter((n) => n && !n.sigilo_lgpd && n.favorecido_tipo !== "CPF");
  if (!valid.length) return "REQUISICAO";
  const todasAnuladas = valid.every(
    (n) => n.situacao === "TOTALMENTE_ANULADA" || (Number(n.valor_anulado_c || 0) > 0 && Number(n.valor_atual_c || 0) === 0)
  );
  if (todasAnuladas) return "ANULACAO";
  if (valid.length === 1 && Number(valid[0].valor_reforcado_c || 0) > 0) return "REFORCO";
  return "REQUISICAO";
}

export function inferirDadosDiexDasNes(nes, ncByChave = null, prefs = {}) {
  const filtradas = (nes || []).filter(Boolean);
  const bloqueadasLgpd = filtradas.filter((n) => n.sigilo_lgpd || n.favorecido_tipo === "CPF");
  const valid = filtradas.filter((n) => !n.sigilo_lgpd && n.favorecido_tipo !== "CPF");
  if (bloqueadasLgpd.length && !valid.length) {
    throw new Error("Operação bloqueada: empenho protegido por sigilo LGPD (favorecido CPF).");
  }
  const primeira = valid[0] || null;
  const origens = new Set();
  valid.forEach((n) => origens.add(n.tem_pdf ? "NE_OFICIAL" : "TG_ONLY"));

  // Cruzamento automático com NC vinculada (supre campos faltantes no TG)
  let ncObj = null;
  const ncKey = valid.map((n) => n.nc_vinculada).find(Boolean) || "";
  if (ncKey && ncByChave) {
    const matches = typeof ncByChave.get === "function" ? ncByChave.get(ncKey) || [] : ncByChave[ncKey] || [];
    ncObj = matches[0] || null;
  }

  const diexRaw = primeira?.diex_numero
    ? primeira.diex_origem
      ? `${primeira.diex_numero}-${primeira.diex_origem}`
      : String(primeira.diex_numero)
    : "";

  const lic = primeira ? extrairLicitacaoDescricao(primeira) : { numero: "", ugg: "160329", tipoUnidade: "PARTICIPANTE", modalidade: "PREGAO", nomeOm: "" };
  const ndBase = String(primeira?.nd || ncObj?.nd || "").trim();
  const descUp = String(primeira?.descricao || "").toUpperCase();
  const isServ = /^(339039|339036|339040|339035|339037)/.test(ndBase) || /\b(SV|SERVICO|SERVIÇO|CONTRATACAO|CONTRATAÇÃO)\b/.test(descUp);
  const objeto = isServ ? "SERVICO" : "MATERIAL";

  const finPadrao = FINALIDADES.find((f) => f.objeto === objeto) || FINALIDADES[0];
  const subPadrao = extrairSubelementoDescricao(primeira?.descricao);

  const fonte = {
    nc: ncKey || ncObj?.chave || "",
    emitente: String(ncObj?.ug_emitente || "").trim(),
    ug: String(primeira?.ug || ncObj?.ug || "160329").trim(),
    nd: ndBase,
    pi: String(primeira?.pi || ncObj?.pi || "").trim(),
    ptres: String(primeira?.ptres || ncObj?.ptres || "").trim(),
    ugr: String(primeira?.ugr || ncObj?.ugr || "").trim(),
    fonteRec: String(primeira?.fonte || ncObj?.fonte || "").trim(),
    indetalhada: false,
    ndDestino: "",
    ncDetalhamento: "",
  };

  // Fornecedores e itens para REQUISICAO
  const grupos = new Map();
  let semItensTg = false;
  for (const ne of valid) {
    const doc = String(ne.favorecido_doc || ne.favorecido_doc_limpo || "").trim();
    const nome = String(ne.favorecido_nome || "FORNECEDOR").trim();
    const key = `${doc}|${nome}`;
    if (!grupos.has(key)) {
      grupos.set(key, { doc, nome, itens: [] });
    }
    const grp = grupos.get(key);
    const neItens = Array.isArray(ne.itens) ? ne.itens : [];
    if (neItens.length) {
      for (const it of neItens) {
        const opInc = (it.operacoes || []).find((o) => String(o.operacao || "").toLowerCase().includes("incl"));
        const opUlt = opInc || (it.operacoes || [])[0] || {};
        const qtde = parseQuantidadeNum(opUlt.quantidade || 1) || 1;
        const unitReais = parseQuantidadeNum(opUlt.valor_unitario || 0);
        const unitC = unitReais > 0 ? Math.round(unitReais * 100) : Math.round(Number(it.valor_liquido_c || it.valor_item_c || 0) / qtde);
        const totalC = arredondarCentavos(qtde, unitC) || Number(opUlt.valor_total_c || it.valor_liquido_c || 0);
        grp.itens.push({
          item: String(it.item_compra || it.seq || grp.itens.length + 1),
          si: String(it.subelemento || subPadrao || "").padStart(2, "0").replace(/^00$/, ""),
          descricao: limparResumoDesc(it.descricao || ne.descricao || ""),
          und: isServ ? "SV" : "Und",
          qtde,
          valorUnitC: unitC,
          totalC,
        });
      }
    } else {
      semItensTg = true;
      const valC = Number(ne.valor_atual_c || ne.valor_incluido_c || 0);
      grp.itens.push({
        item: "1",
        si: subPadrao || "",
        descricao: limparResumoDesc(ne.objeto_sugerido || ne.descricao || "Despesa empenhada no SIAFI"),
        und: isServ ? "SV" : "Und",
        qtde: 1,
        valorUnitC: valC,
        totalC: valC,
      });
    }
  }

  // Itens para REFORCO
  const itensReforco = [];
  if (primeira) {
    const neItens = Array.isArray(primeira.itens) ? primeira.itens : [];
    for (const it of neItens) {
      const opsRef = (it.operacoes || []).filter((o) => String(o.operacao || "").toLowerCase().includes("refor"));
      const opRef = opsRef[opsRef.length - 1] || null;
      const opBase = opRef || (it.operacoes || [])[0] || {};
      const qtde = opRef ? parseQuantidadeNum(opRef.quantidade) : 0;
      const unitReais = parseQuantidadeNum(opBase.valor_unitario || 0);
      const unitC = Math.round(unitReais * 100);
      itensReforco.push({
        item: String(it.item_compra || it.seq || itensReforco.length + 1),
        si: String(it.subelemento || subPadrao || ""),
        descricao: limparResumoDesc(it.descricao || ""),
        und: isServ ? "SV" : "Und",
        qtde: qtde || (opRef ? 1 : 0),
        valorUnitC: unitC,
        totalC: opRef ? Number(opRef.valor_total_c || arredondarCentavos(qtde, unitC)) : 0,
      });
    }
    if (!itensReforco.length) {
      const refValC = Number(primeira.valor_reforcado_c || 0);
      itensReforco.push({
        item: "1",
        si: subPadrao || "",
        descricao: limparResumoDesc(primeira.objeto_sugerido || primeira.descricao || ""),
        und: isServ ? "SV" : "Und",
        qtde: refValC > 0 ? 1 : 0,
        valorUnitC: refValC,
        totalC: refValC,
      });
    }
  }

  // Empenhos para ANULACAO
  const empenhosAnulacao = valid.map((ne) => {
    const atualC = Number(ne.valor_atual_c || 0);
    const anuladoC = Number(ne.valor_anulado_c || 0);
    const totalOrigC = Number(ne.valor_incluido_c || 0) + Number(ne.valor_reforcado_c || 0);
    const valorSugerido = atualC > 0 ? atualC : anuladoC > 0 ? anuladoC : totalOrigC;
    const isTotal = atualC === 0 || valorSugerido === atualC;
    return {
      ug: String(ne.ug || "160329"),
      chave: String(ne.chave || ""),
      dataEmissao: String(ne.data_emissao || ""),
      favorecidoDoc: String(ne.favorecido_doc || ne.favorecido_doc_limpo || ""),
      favorecidoNome: String(ne.favorecido_nome || ""),
      valorAtualC: atualC > 0 ? atualC : valorSugerido,
      liquidadoC: 0,
      tipo: isTotal ? "TOTAL" : "PARCIAL",
      valorAnularC: valorSugerido,
      itensAnuladosTxt: "",
    };
  });

  const tipoSugerido = sugerirTipoDiex(valid);
  const autPrefs = prefs.autoridades || {};

  return {
    tipo: tipoSugerido,
    neIds: valid.map((n) => n.id),
    neChaves: valid.map((n) => n.chave),
    origemDados: semItensTg && origens.has("TG_ONLY") ? "TG_MISTO" : "NE_OFICIAL",
    semItensTg,
    teveBloqueioLgpd: bloqueadasLgpd.length > 0,
    cabecalho: {
      diex: diexRaw,
      nup: String(primeira?.processo_nup || ""),
      dataIso: String(primeira?.data_requisicao_iso || primeira?.data_iso || hojeIsoLocal()),
      modoAssinatura: prefs.modoAssinatura || "DIGITAL",
      requisitante: {
        posto: prefs.requisitante?.posto || "",
        nome: prefs.requisitante?.nome || "",
        funcao: prefs.requisitante?.funcao || REQUISITANTES[0].funcao,
        respondendo: Boolean(prefs.requisitante?.respondendo),
      },
    },
    autoridades: {
      destinatario: autPrefs.destinatario || AUTORIDADES_PADRAO.destinatario,
      fiscal: { ...AUTORIDADES_PADRAO.fiscal, ...(autPrefs.fiscal || {}) },
      od: { ...AUTORIDADES_PADRAO.od, ...(autPrefs.od || {}) },
    },
    objeto,
    modalidade: lic.modalidade,
    licitacao: {
      tipoUnidade: lic.tipoUnidade,
      numero: lic.numero,
      ugg: lic.ugg,
      nomeOm: lic.nomeOm || "BCMS",
      fundamentoDispensa: "ART75_II",
      fundamentoInexigibilidade: "ART74_I",
      fundamentoDetalhe: "",
      processoOrigem: String(primeira?.processo_licitatorio || ""),
      autorizacaoDataIso: "",
    },
    finalidade: {
      id: finPadrao.id,
      outra: "",
      detalhe: "",
    },
    fonte,
    tipoEmpenho: normalizarTipoEmpenho(primeira?.tipo_empenho) || "ORDINARIO",
    contrato: {
      possui: lic.modalidade === "CONTRATO",
      numero: lic.modalidade === "CONTRATO" ? lic.numero : "",
      hipotese: "ATA_SRP",
    },
    pca: {
      consta: Boolean(prefs.pca?.consta ?? true),
      classe: prefs.pca?.classe || "",
      contratacao: prefs.pca?.contratacao || "",
      justificativa: prefs.pca?.justificativa || "",
      ano: Number(primeira?.ano || 2026),
    },
    fornecedores: Array.from(grupos.values()),
    anexarNc: Boolean(fonte.nc),
    neReforco: primeira
      ? {
          ug: String(primeira.ug || "160329"),
          chave: String(primeira.chave || ""),
          dataEmissao: String(primeira.data_emissao || ""),
          docFavorecido: String(primeira.favorecido_doc || ""),
          nomeFavorecido: String(primeira.favorecido_nome || ""),
          valorAtualC: Number(primeira.valor_atual_c || 0),
          tipoEmpenho: normalizarTipoEmpenho(primeira.tipo_empenho) || "ORDINARIO",
          pregao: lic.numero,
          uasgPregao: lic.ugg,
        }
      : { ug: "160329", chave: "", dataEmissao: "", docFavorecido: "", nomeFavorecido: "", valorAtualC: 0, tipoEmpenho: "", pregao: "", uasgPregao: "" },
    itensReforco,
    motivoReforco: { id: MOTIVOS_REFORCO[0].id, texto: MOTIVOS_REFORCO[0].texto, detalhe: "" },
    empenhosAnulacao,
    motivoAnulacao: { id: MOTIVOS_ANULACAO[0].id, texto: MOTIVOS_ANULACAO[0].texto, detalhe: "" },
    consultouSiafi: false,
    reempenho: false,
  };
}

export function recalcularTotaisDiex(dados) {
  let totalC = 0;
  if (dados.tipo === "REQUISICAO") {
    for (const f of dados.fornecedores || []) {
      let fTot = 0;
      for (const it of f.itens || []) {
        const q = parseQuantidadeNum(it.qtde);
        const u = Number(it.valorUnitC || 0);
        it.totalC = arredondarCentavos(q, u);
        fTot += it.totalC;
      }
      f.totalC = fTot;
      totalC += fTot;
    }
  } else if (dados.tipo === "REFORCO") {
    for (const it of dados.itensReforco || []) {
      const q = parseQuantidadeNum(it.qtde);
      const u = Number(it.valorUnitC || 0);
      it.totalC = arredondarCentavos(q, u);
      totalC += it.totalC;
    }
  } else {
    for (const e of dados.empenhosAnulacao || []) {
      if (e.tipo === "TOTAL") {
        const disp = Math.max(0, Number(e.valorAtualC || 0) - Number(e.liquidadoC || 0));
        e.valorAnularC = disp;
      }
      totalC += Number(e.valorAnularC || 0);
    }
  }
  return totalC;
}

export function validarDadosDiex(dados) {
  const erros = [];
  const avisos = [];
  if (!dados) return { ok: false, erros: ["Dados do DIEx não informados."], avisos: [], totalC: 0 };

  const totalC = recalcularTotaisDiex(dados);
  const cab = dados.cabecalho || {};

  if (!String(cab.diex || "").trim()) erros.push("Informe o número/origem do DIEx (ex.: 115-COSM/CMDO/BCMS).");
  if (!String(cab.dataIso || "").trim()) erros.push("Informe a data do DIEx.");
  if (!String(cab.requisitante?.nome || "").trim()) erros.push("Informe o nome do requisitante.");
  if (!String(cab.requisitante?.funcao || "").trim()) erros.push("Informe a função do requisitante.");
  if (!String(cab.nup || "").trim()) avisos.push("NUP em branco (aparecerá como pendente no documento).");

  if (dados.teveBloqueioLgpd) {
    avisos.push("NE(s) com favorecido CPF foram ignoradas por sigilo LGPD.");
  }

  if (dados.tipo === "REQUISICAO") {
    if (!dados.objeto) erros.push("Selecione o objeto (Aquisição de Material ou Contratação de Serviço).");
    if (!String(dados.licitacao?.numero || "").trim()) erros.push("Informe o nº do pregão/dispensa/contrato.");
    if (!/^\d{6}$/.test(String(dados.licitacao?.ugg || "").trim())) erros.push("Informe a UASG gerenciadora com 6 dígitos.");
    if (!String(dados.fonte?.nc || "").trim()) erros.push("Informe a Nota de Crédito (NC).");
    if (!/^\d{6}$/.test(String(dados.fonte?.nd || "").trim())) erros.push("Informe a Natureza da Despesa (ND) com 6 dígitos.");
    if (!dados.tipoEmpenho) erros.push("Selecione o Tipo de Empenho (Ordinário, Global ou Estimativo).");

    if (dados.finalidade?.id === "OUTRA" && !String(dados.finalidade?.outra || "").trim()) {
      erros.push("Descreva a finalidade personalizada.");
    }
    if (dados.contrato?.possui && !String(dados.contrato?.numero || "").trim()) {
      erros.push("Informe o nº do contrato vigente.");
    }
    if (dados.pca?.consta) {
      if (!String(dados.pca?.classe || "").trim() || !String(dados.pca?.contratacao || "").trim()) {
        erros.push("Informe a Classe/Grupo e o Nº da contratação no PCA, ou marque 'Não prevista no PCA' com justificativa.");
      }
    } else if (!String(dados.pca?.justificativa || "").trim()) {
      erros.push("Informe a justificativa para contratação não prevista no PCA.");
    }

    const qtdItens = (dados.fornecedores || []).reduce((acc, f) => acc + (f.itens || []).filter((it) => it.totalC > 0 && it.descricao?.trim()).length, 0);
    if (!qtdItens || totalC <= 0) {
      erros.push("Inclua ao menos 1 item válido com descrição, quantidade e valor maior que R$ 0,00.");
    }
    if (dados.semItensTg) {
      avisos.push("NE encontrada apenas no Tesouro Gerencial (sem itens detalhados): confira a descrição, unidade e quantidade antes de imprimir.");
    }
    if (!String(dados.fonte?.ptres || "").trim() || !String(dados.fonte?.ugr || "").trim()) {
      avisos.push("PTRES ou UGR não localizado na base; confira os dados da NC vinculada.");
    }
  } else if (dados.tipo === "REFORCO") {
    if (!String(dados.neReforco?.chave || "").trim()) erros.push("Informe o número da Nota de Empenho original a reforçar.");
    if (!String(dados.fonte?.nc || "").trim()) erros.push("Informe a Nota de Crédito para o reforço.");
    if (!/^\d{6}$/.test(String(dados.fonte?.nd || "").trim())) erros.push("Informe a Natureza da Despesa (ND) com 6 dígitos.");
    if (dados.motivoReforco?.id === "OUTRO" && !String(dados.motivoReforco?.detalhe || "").trim()) {
      erros.push("Detalhe o motivo do reforço.");
    }
    const qtd = (dados.itensReforco || []).filter((it) => it.totalC > 0).length;
    if (!qtd || totalC <= 0) erros.push("Informe ao menos 1 item com quantidade e valor de reforço maiores que R$ 0,00.");
  } else if (dados.tipo === "ANULACAO") {
    const emps = dados.empenhosAnulacao || [];
    if (!emps.length) erros.push("Selecione ao menos 1 Nota de Empenho para anular.");
    for (const e of emps) {
      const aLiquidar = Math.max(0, Number(e.valorAtualC || 0) - Number(e.liquidadoC || 0));
      if (!String(e.chave || "").trim()) erros.push("Empenho sem número na lista de anulação.");
      if (Number(e.valorAnularC || 0) <= 0) erros.push(`${e.chave || "NE"}: informe valor a anular maior que R$ 0,00.`);
      if (Number(e.valorAnularC || 0) > aLiquidar) {
        erros.push(`${e.chave || "NE"}: valor a anular (${formatBRL(e.valorAnularC)}) supera o saldo a liquidar (${formatBRL(aLiquidar)}).`);
      }
    }
    if (!dados.consultouSiafi) {
      erros.push("Confirme no SIAFI o saldo a liquidar de cada empenho antes de gerar a anulação.");
    }
    if (dados.motivoAnulacao?.id === "OUTRO" && !String(dados.motivoAnulacao?.detalhe || "").trim()) {
      erros.push("Detalhe o motivo da anulação.");
    }
  }

  return { ok: erros.length === 0, erros, avisos, totalC };
}

function construirTextoFinalidade(fin) {
  if (!fin) return "necessidade da Organização Militar";
  const found = FINALIDADES.find((f) => f.id === fin.id);
  const base = fin.id === "OUTRA" ? (fin.outra || "atendimento da Organização Militar") : found ? found.texto : (fin.outra || "atendimento da Organização Militar");
  return fin.detalhe?.trim() ? `${base} (${fin.detalhe.trim()})` : base;
}

function construirFraseLicitacaoRuns(dados) {
  const lic = dados.licitacao || {};
  const mod = dados.modalidade || "PREGAO";
  const num = lic.numero || "[[PREENCHER]]";
  if (mod === "DISPENSA") {
    const f = FUNDAMENTOS_DISPENSA.find((x) => x.id === lic.fundamentoDispensa);
    const base = lic.fundamentoDetalhe?.trim()
      ? `art. 75, ${lic.fundamentoDetalhe.trim()}, da Lei 14.133/2021`
      : (f?.frase || "art. 75 da Lei 14.133/2021");
    return [
      { text: `Dispensa nº ${num}`, bold: true },
      { text: ` (${base})`, bold: false },
    ];
  }
  if (mod === "INEXIGIBILIDADE") {
    const f = FUNDAMENTOS_INEXIGIBILIDADE.find((x) => x.id === lic.fundamentoInexigibilidade);
    const base = lic.fundamentoDetalhe?.trim()
      ? `art. 74, ${lic.fundamentoDetalhe.trim()}, da Lei 14.133/2021`
      : (f?.frase || "art. 74 da Lei 14.133/2021");
    return [
      { text: `Inexigibilidade nº ${num}`, bold: true },
      { text: ` (${base})`, bold: false },
    ];
  }
  if (mod === "CONTRATO") {
    return [
      { text: `Contrato nº ${num}`, bold: true },
      { text: " (art. 89 da Lei 14.133/2021)", bold: false },
    ];
  }
  return [{ text: `Pregão nº ${num}`, bold: true }];
}

function construirAnexos(dados) {
  if (dados.tipo === "REQUISICAO") {
    const out = [];
    if (dados.licitacao?.tipoUnidade === "NAO_PARTICIPANTE") {
      out.push("Termo de Justificativa de Adesão.", "Pesquisa de preços.", "Aceite do fornecedor.");
    }
    if (dados.anexarNc) out.push("Cópia da Nota de Crédito.");
    return out;
  }
  if (dados.tipo === "REFORCO") {
    const out = [`Cópia da Nota de Empenho nº ${dados.neReforco?.chave || "—"}.`];
    if (dados.fonte?.nc) out.push(`Cópia da Nota de Crédito nº ${dados.fonte.nc}.`);
    return out;
  }
  const n = (dados.empenhosAnulacao || []).length;
  return [n === 1 ? "Cópia da Nota de Empenho." : "Cópias das Notas de Empenho."];
}

function montarEstruturaDiex(dados) {
  const totalC = recalcularTotaisDiex(dados);
  const cab = dados.cabecalho || {};
  const rq = cab.requisitante || {};
  const aut = dados.autoridades || AUTORIDADES_PADRAO;
  const f = dados.fonte || {};

  let funcaoReq = rq.funcao || "Requisitante";
  if (rq.respondendo) {
    if (/^Chefe d(a|o|e) /i.test(funcaoReq)) {
      funcaoReq = funcaoReq.replace(/^Chefe d(a|o|e) /i, "Respondendo pela Chefia d$1 ");
    } else {
      funcaoReq = `Respondendo pela função de ${funcaoReq}`;
    }
  }
  const nomeAss = rq.posto ? `${rq.nome || "Requisitante"} – ${rq.posto}` : (rq.nome || "Requisitante");
  const diexNum = cab.diex || "[[PREENCHER]]";
  const nupTxt = cab.nup || "[[PREENCHER]]";

  const assuntos = {
    REQUISICAO: "Solicitação de empenho.",
    REFORCO: "Solicitação de reforço de empenho.",
    ANULACAO: "Solicitação de anulação de empenho.",
  };

  const tabCredito = f.nc
    ? {
        nc: f.nc,
        emitente: f.emitente || f.ug || "—",
        ug: f.ug || "—",
        nd: f.nd || "—",
        pi: f.pi || "—",
        ptres: f.ptres || "—",
        ugr: f.ugr || "—",
        valor: formatBRL(totalC),
      }
    : null;

  const paragrafosRuns = [];
  let quadro = null;
  let tabelasItens = [];
  let tabelasAnulacao = [];
  let totalGeral = null;
  let textoFiscal = [];
  let textoOd = [];

  if (dados.tipo === "REQUISICAO") {
    const objTxt = dados.objeto === "SERVICO" ? "CONTRATAÇÃO DE SERVIÇO" : "AQUISIÇÃO DE MATERIAL";
    const tipoUn = TIPOS_UNIDADE.find((t) => t.id === dados.licitacao?.tipoUnidade) || TIPOS_UNIDADE[1];
    const ugg = dados.licitacao?.ugg || "160329";
    const om = (dados.licitacao?.nomeOm || (ugg === "160329" ? "BCMS" : "")).toUpperCase();
    const nec = construirTextoFinalidade(dados.finalidade);
    const licRuns = construirFraseLicitacaoRuns(dados);

    if (dados.modalidade === "CONTRATO") {
      paragrafosRuns.push([
        { text: "1. Nos termos do art. 13 e seu parágrafo único das IG 12-02 (Portaria nº 305-Min Ex, de 24 de maio de 1995), solicito autorização para a emissão de Nota de Empenho para " },
        { text: objTxt, bold: true },
        { text: ", em execução do " },
        ...licRuns,
        { text: ", da UASG " },
        { text: ugg, bold: true },
        { text: om ? ` – ${om}` : "", bold: Boolean(om) },
        { text: `, a fim de atender à necessidade de ${nec} do Batalhão Central de Manutenção e Suprimento.` },
      ]);
    } else {
      const prep = dados.modalidade === "DISPENSA" || dados.modalidade === "INEXIGIBILIDADE" ? "da" : "do";
      paragrafosRuns.push([
        { text: "1. Nos termos do art. 13 e seu parágrafo único das IG 12-02 (Portaria nº 305-Min Ex, de 24 de maio de 1995), solicito autorização para " },
        { text: objTxt, bold: true },
        { text: ", como " },
        { text: tipoUn.frase, bold: true },
        { text: `, ${prep} ` },
        ...licRuns,
        { text: ", da UASG " },
        { text: ugg, bold: true },
        { text: om ? ` – ${om}` : "", bold: Boolean(om) },
        { text: `, a fim de atender à necessidade de ${nec} do Batalhão Central de Manutenção e Suprimento.` },
      ]);
    }

    paragrafosRuns.push([
      { text: "1.1 A requisição importa a responsabilidade da autoridade requisitante quanto à quantidade solicitada e à necessidade do objeto (art. 13, caput, das IG 12-02)." },
    ]);

    let sub = 2;
    if (dados.modalidade === "DISPENSA" || dados.modalidade === "INEXIGIBILIDADE") {
      paragrafosRuns.push([{ text: `1.${sub++} A contratação direta será instruída nos termos do art. 72 da Lei 14.133/2021.` }]);
    } else if (dados.modalidade === "CONTRATO" && dados.licitacao?.processoOrigem) {
      paragrafosRuns.push([{ text: `1.${sub++} Processo administrativo de origem: ${dados.licitacao.processoOrigem}.` }]);
    }
    if (dados.licitacao?.tipoUnidade === "NAO_PARTICIPANTE") {
      const dtAut = dados.licitacao.autorizacaoDataIso ? dataPorExtensoSimples(dados.licitacao.autorizacaoDataIso).replace(/\.$/, "") : "data informada no processo";
      paragrafosRuns.push([{
        text: `1.${sub++} Adesão à ata autorizada pelo órgão gerenciador (UASG ${ugg}) em ${dtAut}, após o aceite prévio do fornecedor (art. 86, § 2º, da Lei 14.133/2021 e art. 31 do Decreto 11.462/2023); a contratação será efetivada em até 90 dias da autorização, observada a vigência da ata (art. 31, § 2º).`,
      }]);
    }

    paragrafosRuns.push([{ text: "2. Fonte de Recurso (indicação de crédito orçamentário, art. 150 da Lei 14.133/2021):" }]);

    const teRot = TIPOS_EMPENHO.find((t) => t.id === dados.tipoEmpenho)?.rotulo || "ORDINÁRIO";
    const row1Esq = [{ text: "3. Tipo de Empenho: " }, { text: `${teRot.toUpperCase()}.`, bold: true }];
    const row1Dir = dados.contrato?.possui
      ? [{ text: "4. Contrato: " }, { text: "SIM", bold: true }, { text: " – nº " }, { text: `${dados.contrato.numero}.`, bold: true }]
      : [{ text: "4. Contrato: " }, { text: "NÃO", bold: true }, { text: "." }];
    quadro = [[row1Esq, row1Dir]];
    if (dados.pca?.consta) {
      const anoPca = dados.pca.ano || 2026;
      quadro.push([[{ text: `5. Classe/Grupo PCA ${anoPca}: ` }, { text: `${dados.pca.classe}.`, bold: true }], null]);
      quadro.push([[{ text: `6. Nr da contratação PCA ${anoPca}: ` }, { text: `${dados.pca.contratacao}.`, bold: true }], null]);
    } else {
      quadro.push([[{ text: "5. Plano de Contratações Anual: " }, { text: "contratação não prevista no PCA", bold: true }, { text: ` – justificativa: ${dados.pca?.justificativa || ""}.` }], null]);
    }

    tabelasItens = (dados.fornecedores || [])
      .filter((forn) => (forn.itens || []).some((it) => it.totalC > 0 || it.descricao))
      .map((forn) => ({
        cabecalho: `${forn.doc || "—"} - ${forn.nome || "FORNECEDOR"}`,
        linhas: (forn.itens || []).map((it) => ({
          item: String(it.item || "1"),
          si: String(it.si || "—"),
          descricao: String(it.descricao || "—"),
          und: String(it.und || "Und"),
          qtde: fmtQtdeBr(it.qtde),
          valorUnit: formatBRL(it.valorUnitC || 0),
          total: formatBRL(it.totalC || 0),
        })),
        total: formatBRL(forn.totalC || 0),
      }));
    if (tabelasItens.length > 1) totalGeral = formatBRL(totalC);

    const nItens = (dados.fornecedores || []).reduce((acc, fItem) => acc + (fItem.itens || []).length, 0);
    const objPl = dados.objeto === "SERVICO"
      ? (nItens > 1 ? "dos serviços solicitados" : "do serviço solicitado")
      : (nItens > 1 ? "dos materiais solicitados" : "do material solicitado");
    const verbo = dados.objeto === "SERVICO" ? "contratação" : "aquisição";
    textoFiscal = [`Aprovo a ${verbo} ${objPl}, conforme descrito na requisição.`];
    textoOd = [
      `1. Autorizo a ${verbo} ${objPl}, conforme descrito;`,
      "2. Determino a abertura do processo administrativo (IG 12-02, art. 13, parágrafo único) e que a requisição seja enviada à SALC desta UG, para que adote as providências cabíveis, de acordo com as normas em vigor;",
    ];
  } else if (dados.tipo === "REFORCO") {
    const ne = dados.neReforco || {};
    const cnpjNome = `${ne.docFavorecido || "—"} - ${ne.nomeFavorecido || "FORNECEDOR"}`;
    const mot = MOTIVOS_REFORCO.find((m) => m.id === dados.motivoReforco?.id);
    const motTxt = (dados.motivoReforco?.id === "OUTRO" ? dados.motivoReforco?.detalhe : mot?.texto) || dados.motivoReforco?.texto || "Insuficiência de saldo no empenho original";
    const detMot = dados.motivoReforco?.id !== "OUTRO" && dados.motivoReforco?.detalhe ? ` (${dados.motivoReforco.detalhe})` : "";
    const aposC = Number(ne.valorAtualC || 0) + totalC;

    paragrafosRuns.push([
      { text: "1. Solicito autorização para o reforço do empenho nº " },
      { text: ne.chave || "—", bold: true },
      { text: ` (UG ${ne.ug || "160329"}), emitido em ${ne.dataEmissao || "—"} em favor de ` },
      { text: cnpjNome, bold: true },
      { text: ", no valor de " },
      { text: formatBRL(totalC), bold: true },
      { text: `, conforme a tabela abaixo, pelo seguinte motivo: ${motTxt}${detMot}.` },
    ]);
    paragrafosRuns.push([
      { text: "2. Valor atual do empenho: " },
      { text: formatBRL(ne.valorAtualC || 0), bold: true },
      { text: "; valor do reforço: " },
      { text: formatBRL(totalC), bold: true },
      { text: "; valor após o reforço: " },
      { text: formatBRL(aposC), bold: true },
      { text: "." },
    ]);
    paragrafosRuns.push([{ text: "3. Fonte de Recurso (indicação de crédito orçamentário, art. 150 da Lei 14.133/2021):" }]);
    paragrafosRuns.push([{ text: "O reforço será emitido na mesma célula orçamentária do empenho original e limitado ao crédito disponível (art. 59 da Lei 4.320/1964; art. 26 do Decreto 93.872/1986)." }]);
    if (ne.tipoEmpenho) {
      paragrafosRuns.push([{ text: "4. Tipo de Empenho (original): " }, { text: `${ne.tipoEmpenho.toUpperCase()}.`, bold: true }]);
    }
    if (ne.pregao) {
      const ugP = ne.uasgPregao ? ` da UASG ${ne.uasgPregao}` : "";
      paragrafosRuns.push([
        { text: "5. Vinculação: Pregão nº " },
        { text: ne.pregao, bold: true },
        { text: `${ugP}, conforme a descrição do empenho original.` },
      ]);
    }

    tabelasItens = [
      {
        cabecalho: cnpjNome,
        linhas: (dados.itensReforco || []).filter((it) => it.totalC > 0 || it.descricao).map((it) => ({
          item: String(it.item || "1"),
          si: String(it.si || "—"),
          descricao: String(it.descricao || "—"),
          und: String(it.und || "Und"),
          qtde: fmtQtdeBr(it.qtde),
          valorUnit: formatBRL(it.valorUnitC || 0),
          total: formatBRL(it.totalC || 0),
        })),
        total: formatBRL(totalC),
      },
    ];

    textoFiscal = [`Aprovo o reforço do empenho nº ${ne.chave || "—"}, conforme descrito na requisição.`];
    textoOd = [
      `1. Autorizo o reforço do empenho nº ${ne.chave || "—"}, conforme descrito;`,
      "2. Seja enviada a requisição à SALC desta UG, para que adote as providências cabíveis, de acordo com as normas em vigor;",
    ];
  } else {
    const regs = dados.empenhosAnulacao || [];
    const n = regs.length;
    const todasTot = regs.length > 0 && regs.every((r) => r.tipo === "TOTAL");
    const todasParc = regs.length > 0 && regs.every((r) => r.tipo === "PARCIAL");
    const qual = todasTot ? "total" : todasParc ? "parcial" : "total ou parcial";
    const mot = MOTIVOS_ANULACAO.find((m) => m.id === dados.motivoAnulacao?.id);
    const motTxt = (dados.motivoAnulacao?.id === "OUTRO" ? dados.motivoAnulacao?.detalhe : mot?.texto) || dados.motivoAnulacao?.texto || "Saldo não utilizado";
    const detMot = dados.motivoAnulacao?.id !== "OUTRO" && dados.motivoAnulacao?.detalhe ? ` (${dados.motivoAnulacao.detalhe})` : "";

    paragrafosRuns.push([
      { text: `1. Solicito autorização para a anulação ${qual} ${n === 1 ? "do empenho abaixo relacionado" : "dos empenhos abaixo relacionados"}, no valor total de ` },
      { text: formatBRL(totalC), bold: true },
      { text: `, pelo seguinte motivo: ${motTxt}${detMot}.` },
    ]);
    paragrafosRuns.push([
      { text: "2. A anulação importa a redução ou o cancelamento do compromisso que originou o empenho, revertendo a importância à respectiva dotação e desonerando o limite de saques da UG (art. 28 do Decreto 93.872/1986; art. 38 da Lei 4.320/1964)." },
    ]);
    paragrafosRuns.push([
      { text: "3. O valor a anular não alcança parcela já liquidada: o saldo a liquidar de cada empenho foi conferido no SIAFI, conforme a tabela abaixo." },
    ]);
    if (dados.reempenho) {
      paragrafosRuns.push([
        { text: "4. Será encaminhada nova requisição para o reempenho do crédito devolvido à Nota de Crédito de origem." },
      ]);
    }

    const grupos = new Map();
    for (const r of regs) {
      const k = `${r.favorecidoDoc || ""}|${r.favorecidoNome || ""}`;
      if (!grupos.has(k)) {
        grupos.set(k, { cabecalho: `${r.favorecidoDoc || "—"} - ${r.favorecidoNome || "FORNECEDOR"}`, linhas: [], totalC: 0 });
      }
      const g = grupos.get(k);
      let det = `UG ${r.ug} · ${r.tipo === "TOTAL" ? "Total" : "Parcial"} · saldo atual ${formatBRL(r.valorAtualC || 0)}`;
      if (Number(r.liquidadoC || 0) > 0) det += ` · já liquidado ${formatBRL(r.liquidadoC)}`;
      if (r.itensAnuladosTxt?.trim()) det += ` · Itens a anular: ${r.itensAnuladosTxt.trim()}`;
      g.linhas.push({ ne: r.chave, detalhe: det, valor: formatBRL(r.valorAnularC || 0) });
      g.totalC += Number(r.valorAnularC || 0);
    }
    tabelasAnulacao = Array.from(grupos.values()).map((g) => ({
      cabecalho: g.cabecalho,
      linhas: g.linhas,
      total: formatBRL(g.totalC),
    }));
    if (tabelasAnulacao.length > 1) totalGeral = formatBRL(totalC);

    textoFiscal = [`Aprovo a anulação ${n === 1 ? "do empenho solicitado" : "dos empenhos solicitados"}, conforme descrito na requisição.`];
    textoOd = [
      `1. Autorizo a anulação ${n === 1 ? "do empenho" : "dos empenhos"}, conforme descrito;`,
      "2. Seja enviada a requisição à SALC desta UG, para que adote as providências cabíveis, de acordo com as normas em vigor;",
    ];
  }

  return {
    tipo: dados.tipo,
    identificacao: {
      titulo: `DIEx Requisitório nº ${diexNum}`,
      nup: nupTxt,
      data: dataPorExtensoSimples(cab.dataIso),
      do: funcaoReq,
      ao: (aut.destinatario || AUTORIDADES_PADRAO.destinatario).replace(/^Ao\s+/i, ""),
      assunto: assuntos[dados.tipo] || "Solicitação de empenho.",
    },
    anexos: construirAnexos(dados),
    modoAssinatura: cab.modoAssinatura || "DIGITAL",
    paragrafosRuns,
    tabCredito: dados.tipo === "ANULACAO" ? null : tabCredito,
    quadro,
    tabelasItens,
    tabelasAnulacao,
    totalGeral,
    assinatura: { nome: nomeAss, funcao: funcaoReq },
    despacho: {
      fiscal: {
        titulo: "APROVAÇÃO DO FISCAL ADMINISTRATIVO",
        texto: textoFiscal,
        nome: `${aut.fiscal?.nome || AUTORIDADES_PADRAO.fiscal.nome} – ${aut.fiscal?.posto || AUTORIDADES_PADRAO.fiscal.posto}`,
        funcao: aut.fiscal?.funcao || AUTORIDADES_PADRAO.fiscal.funcao,
      },
      od: {
        titulo: "DESPACHO DO ORDENADOR DE DESPESAS",
        texto: textoOd,
        nome: `${aut.od?.nome || AUTORIDADES_PADRAO.od.nome} – ${aut.od?.posto || AUTORIDADES_PADRAO.od.posto}`,
        funcao: aut.od?.funcao || AUTORIDADES_PADRAO.od.funcao,
      },
    },
    rodape: `DIEx Requisitório nº ${diexNum} – NUP: ${nupTxt}`,
  };
}

// ----------------------------------------------------------------------------- Engine de Quebra & Desenho PDF
function pickFont(fonts, bold, italic) {
  if (bold) return fonts.bold;
  if (italic) return fonts.italic;
  return fonts.reg;
}

function wrapRuns(runs, maxWidth, fonts, size) {
  const tokens = [];
  for (const run of runs) {
    const clean = toWinAnsiSafe(run.text || "");
    const parts = clean.split(/(\s+)/);
    for (const part of parts) {
      if (!part) continue;
      if (/^\s+$/.test(part)) {
        tokens.push({ space: true, text: " ", bold: Boolean(run.bold), italic: Boolean(run.italic) });
      } else {
        const font = pickFont(fonts, run.bold, run.italic);
        const calcWordW = (txt) => {
          const baseW = font.widthOfTextAtSize(txt, size);
          if (run.bold && /[A-ZÀ-Ý]{3,}/.test(txt)) return baseW * 1.055;
          if (/[À-ÖØ-Þ]/.test(txt)) return baseW + size * 0.12;
          return baseW;
        };
        let w = calcWordW(part);
        if (w <= maxWidth) {
          tokens.push({ space: false, text: part, bold: Boolean(run.bold), italic: Boolean(run.italic), w });
        } else {
          // Quebra palavra longa (ex.: NUP ou código concatenado)
          let chunk = "";
          for (const ch of part) {
            const test = chunk + ch;
            if (calcWordW(test) > maxWidth && chunk) {
              tokens.push({ space: false, text: chunk, bold: Boolean(run.bold), italic: Boolean(run.italic), w: calcWordW(chunk) });
              chunk = ch;
            } else {
              chunk = test;
            }
          }
          if (chunk) {
            tokens.push({ space: false, text: chunk, bold: Boolean(run.bold), italic: Boolean(run.italic), w: calcWordW(chunk) });
          }
        }
      }
    }
  }

  const lines = [];
  let cur = [];
  let curW = 0;
  const spaceW = fonts.reg.widthOfTextAtSize(" ", size);

  for (const tok of tokens) {
    if (tok.space) {
      if (cur.length && !cur[cur.length - 1].space) {
        cur.push(tok);
        curW += spaceW;
      }
      continue;
    }
    const needW = tok.w;
    if (cur.length && curW + needW > maxWidth) {
      while (cur.length && cur[cur.length - 1].space) {
        cur.pop();
      }
      lines.push(cur);
      cur = [tok];
      curW = needW;
    } else {
      cur.push(tok);
      curW += needW;
    }
  }
  while (cur.length && cur[cur.length - 1].space) cur.pop();
  if (cur.length) lines.push(cur);
  return lines;
}

function measurePlainLines(text, maxWidth, font, size) {
  return wrapRuns([{ text: String(text ?? "") }], maxWidth, { reg: font, bold: font, italic: font }, size);
}

function drawTokenLine(page, tokens, x, yBaseline, maxWidth, fonts, size, align = "left", colorRgb = null) {
  if (!tokens || !tokens.length) return;
  const { rgb } = getPdfLib();
  const clr = colorRgb || rgb(0, 0, 0);
  const tokenSpaceW = (t) => {
    const f = pickFont(fonts, t.bold, t.italic);
    return Math.max(fonts.reg.widthOfTextAtSize(" ", size), f.widthOfTextAtSize(" ", size));
  };
  const wordsW = tokens.reduce((acc, t) => acc + (t.space ? tokenSpaceW(t) : t.w), 0);
  const nSpaces = tokens.filter((t) => t.space).length;

  const isJustified = align === "justify" && nSpaces > 0 && wordsW >= maxWidth * 0.58;
  if (!isJustified) {
    // Coalesce tokens de mesmo estilo em segmentos únicos para evitar sobreposição entre palavras
    const segs = [];
    for (const t of tokens) {
      const b = Boolean(t.bold);
      const it = Boolean(t.italic);
      const txt = t.space ? " " : t.text;
      const last = segs[segs.length - 1];
      if (last && (last.bold === b && last.italic === it)) {
        last.text += txt;
      } else if (t.space && last) {
        // Espaço entre estilos diferentes acompanha o segmento anterior para manter largura natural
        last.text += " ";
      } else {
        segs.push({ text: txt, bold: b, italic: it });
      }
    }
    const segWidths = segs.map((s, idx) => {
      const f = pickFont(fonts, s.bold, s.italic);
      const w = f.widthOfTextAtSize(s.text, size);
      const cushion = idx < segs.length - 1 && (s.bold || /[À-ÖØ-Þ]/.test(s.text)) ? size * 0.04 : 0;
      return w + cushion;
    });
    const totalW = segWidths.reduce((a, b) => a + b, 0);
    let curX = x;
    if (align === "center") {
      curX = x + Math.max(0, (maxWidth - totalW) / 2);
    } else if (align === "right") {
      curX = x + Math.max(0, maxWidth - totalW);
    }
    segs.forEach((s, idx) => {
      page.drawText(s.text, {
        x: curX,
        y: yBaseline,
        size,
        font: pickFont(fonts, s.bold, s.italic),
        color: clr,
      });
      curX += segWidths[idx];
    });
    return;
  }

  const extraSpace = Math.max(0, (maxWidth - wordsW) / nSpaces);
  let curX = x;
  for (const t of tokens) {
    if (t.space) {
      curX += tokenSpaceW(t) + extraSpace;
    } else {
      page.drawText(t.text, {
        x: curX,
        y: yBaseline,
        size,
        font: pickFont(fonts, t.bold, t.italic),
        color: clr,
      });
      curX += t.w;
    }
  }
}

export async function gerarDiexPdf(
  dados,
  brasaoBytes = null,
  { aplicarCarimbo = true, numerarCarimbo = false } = {}
) {
  const { PDFDocument, StandardFonts, rgb } = getPdfLib();
  const doc = await PDFDocument.create();
  const fonts = {
    reg: await doc.embedFont(StandardFonts.TimesRoman),
    bold: await doc.embedFont(StandardFonts.TimesRomanBold),
    italic: await doc.embedFont(StandardFonts.TimesRomanItalic),
  };

  let brasaoImg = null;
  if (brasaoBytes && brasaoBytes.byteLength > 0) {
    try {
      brasaoImg = await doc.embedPng(brasaoBytes);
    } catch {
      try {
        brasaoImg = await doc.embedJpg(brasaoBytes);
      } catch {
        brasaoImg = null;
      }
    }
  }

  const m = montarEstruturaDiex(dados);
  const pages = [];
  let page = doc.addPage([A4_W, A4_H]);
  pages.push(page);
  let yTop = MG_TOPO;

  const ensureSpace = (neededPt) => {
    if (yTop + neededPt <= A4_H - MG_BASE) return false;
    page = doc.addPage([A4_W, A4_H]);
    pages.push(page);
    yTop = MG_TOPO;
    return true;
  };

  const drawParagraphRuns = (runs, { size = 12, leading = 14.4, align = "justify", spaceAfter = 5, x = MG_ESQ, width = LARG_UTIL, color = null } = {}) => {
    const lines = wrapRuns(runs, width, fonts, size);
    lines.forEach((ln, idx) => {
      ensureSpace(leading);
      const isLast = idx === lines.length - 1;
      const effAlign = align === "justify" && isLast ? "left" : align;
      drawTokenLine(page, ln, x, A4_H - yTop - size * 0.85, width, fonts, size, effAlign, color);
      yTop += leading;
    });
    yTop += spaceAfter;
  };

  // 1. Cabecalho institucional + Brasao
  const cx = MG_ESQ + LARG_UTIL / 2;
  if (brasaoImg) {
    const bh = 50;
    const bw = (bh * brasaoImg.width) / Math.max(1, brasaoImg.height);
    page.drawImage(brasaoImg, { x: cx - bw / 2, y: A4_H - yTop - bh, width: bw, height: bh });
    yTop += bh + 5;
  }
  for (const linha of CABECALHO_DIEX) {
    const clean = toWinAnsiSafe(linha);
    const w = fonts.bold.widthOfTextAtSize(clean, 12);
    page.drawText(clean, { x: cx - w / 2, y: A4_H - yTop - 10, size: 12, font: fonts.bold, color: rgb(0, 0, 0) });
    yTop += 14.4;
  }
  yTop += 10;

  // 2. Identificacao (DIEx + NUP à esquerda | Cidade + Data à direita)
  const id = m.identificacao;
  const dtStr = toWinAnsiSafe(`Rio de Janeiro-RJ, ${id.data}`);
  const dtW = fonts.reg.widthOfTextAtSize(dtStr, 12);
  page.drawText(toWinAnsiSafe(id.titulo), { x: MG_ESQ, y: A4_H - yTop - 10, size: 12, font: fonts.bold, color: rgb(0, 0, 0) });
  yTop += 14.4;
  page.drawText(toWinAnsiSafe(`NUP: ${id.nup}`), { x: MG_ESQ, y: A4_H - yTop - 10, size: 12, font: fonts.bold, color: rgb(0, 0, 0) });
  page.drawText(dtStr, { x: MG_ESQ + LARG_UTIL - dtW, y: A4_H - yTop - 10, size: 12, font: fonts.reg, color: rgb(0, 0, 0) });
  yTop += 24;

  drawParagraphRuns([{ text: "Do ", bold: true }, { text: id.do }], { align: "left", spaceAfter: 1 });
  drawParagraphRuns([{ text: "Ao ", bold: true }, { text: id.ao }], { align: "left", spaceAfter: 1 });
  drawParagraphRuns([{ text: "Assunto: ", bold: true }, { text: id.assunto }], { align: "left", spaceAfter: 4 });

  if (m.anexos.length) {
    drawParagraphRuns([{ text: "Anexos:", bold: true }], { align: "left", spaceAfter: 1 });
    m.anexos.forEach((ax, i) => {
      const pref = m.anexos.length > 1 ? `${i + 1}) ` : "";
      drawParagraphRuns([{ text: `${pref}${ax}` }], { align: "left", x: MG_ESQ + 16, width: LARG_UTIL - 16, spaceAfter: 1 });
    });
  }
  yTop += 7;

  // 3. Parágrafos + Tabela de Crédito (apos item 2 / 3)
  const drawCreditoTable = () => {
    const tc = m.tabCredito;
    if (!tc) return;
    const pesos = [78, 46, 46, 50, 96, 46, 46, 94];
    const sumP = pesos.reduce((a, b) => a + b, 0);
    const colW = pesos.map((p) => (p / sumP) * LARG_UTIL);
    const headers = ["NOTA DE CRÉDITO", "UG EMIT", "UG EXEC", "ND", "PLANO INTERNO (PI)", "PTRES", "UGR", "VALOR SOLICITADO"];
    const vals = [tc.nc, tc.emitente, tc.ug, tc.nd, tc.pi, tc.ptres, tc.ugr, tc.valor];

    const hLines = headers.map((h, i) => measurePlainLines(h, colW[i] - 6, fonts.bold, 8.2));
    const vLines = vals.map((v, i) => measurePlainLines(v, colW[i] - 6, fonts.reg, 9.2));
    const row1H = Math.max(...hLines.map((l) => l.length * 10.2)) + 9;
    const row2H = Math.max(...vLines.map((l) => l.length * 11.2)) + 9;
    ensureSpace(row1H + row2H + 8);

    // Linha header
    let cxCol = MG_ESQ;
    page.drawRectangle({
      x: MG_ESQ,
      y: A4_H - yTop - row1H,
      width: LARG_UTIL,
      height: row1H,
      color: rgb(0.933, 0.949, 0.965),
      borderColor: rgb(0.443, 0.502, 0.588),
      borderWidth: 0.6,
    });
    for (let i = 0; i < colW.length; i++) {
      if (i > 0) {
        page.drawLine({ start: { x: cxCol, y: A4_H - yTop }, end: { x: cxCol, y: A4_H - yTop - row1H }, thickness: 0.5, color: rgb(0.443, 0.502, 0.588) });
      }
      const lns = hLines[i];
      const txtTop = yTop + (row1H - lns.length * 10.2) / 2;
      lns.forEach((ln, k) => {
        drawTokenLine(page, ln, cxCol + 3, A4_H - txtTop - k * 10.2 - 7.8, colW[i] - 6, { reg: fonts.bold, bold: fonts.bold, italic: fonts.bold }, 8.2, "center", rgb(0.10, 0.125, 0.17));
      });
      cxCol += colW[i];
    }
    yTop += row1H;

    // Linha valores
    cxCol = MG_ESQ;
    page.drawRectangle({
      x: MG_ESQ,
      y: A4_H - yTop - row2H,
      width: LARG_UTIL,
      height: row2H,
      borderColor: rgb(0.443, 0.502, 0.588),
      borderWidth: 0.6,
    });
    for (let i = 0; i < colW.length; i++) {
      if (i > 0) {
        page.drawLine({ start: { x: cxCol, y: A4_H - yTop }, end: { x: cxCol, y: A4_H - yTop - row2H }, thickness: 0.5, color: rgb(0.443, 0.502, 0.588) });
      }
      const lns = vLines[i];
      const useBold = i === 0 || i === 3 || i === 7;
      const al = i === 7 ? "right" : "center";
      const fSet = { reg: useBold ? fonts.bold : fonts.reg, bold: fonts.bold, italic: fonts.italic };
      const txtTop = yTop + (row2H - lns.length * 11.2) / 2;
      lns.forEach((ln, k) => {
        drawTokenLine(page, ln, cxCol + 3, A4_H - txtTop - k * 11.2 - 8.6, colW[i] - 6, fSet, 9.2, al, rgb(0.10, 0.14, 0.20));
      });
      cxCol += colW[i];
    }
    yTop += row2H + 8;
  };

  let inseriuCredito = false;
  for (const pr of m.paragrafosRuns) {
    const firstTxt = pr[0]?.text || "";
    if (!inseriuCredito && ((m.tipo === "REQUISICAO" && firstTxt.startsWith("2. Fonte")) || (m.tipo === "REFORCO" && firstTxt.startsWith("O reforço será")))) {
      if (m.tipo === "REQUISICAO") {
        drawParagraphRuns(pr, { spaceAfter: 4 });
        drawCreditoTable();
        inseriuCredito = true;
        continue;
      } else {
        drawCreditoTable();
        inseriuCredito = true;
      }
    }
    drawParagraphRuns(pr, { spaceAfter: 5 });
    if (m.tipo === "REFORCO" && firstTxt.startsWith("3. Fonte") && !inseriuCredito) {
      drawCreditoTable();
      inseriuCredito = true;
    }
  }
  if (!inseriuCredito && m.tabCredito) {
    drawCreditoTable();
  }

  // 4. Quadro Tipo / Contrato / PCA (REQUISICAO)
  if (m.quadro && m.quadro.length) {
    const wEsq = LARG_UTIL * 0.46;
    const wDir = LARG_UTIL * 0.54;
    const rowsCalc = m.quadro.map(([esq, dir]) => {
      if (!dir) {
        const lE = wrapRuns(esq, LARG_UTIL - 16, fonts, 11.2);
        return { full: true, lE, lD: [], h: lE.length * 13.8 + 10 };
      }
      const lE = wrapRuns(esq, wEsq - 14, fonts, 11.2);
      const lD = wrapRuns(dir, wDir - 14, fonts, 11.2);
      return { full: false, lE, lD, h: Math.max(lE.length, lD.length) * 13.8 + 10 };
    });
    const totQ = rowsCalc.reduce((a, b) => a + b.h, 0);
    ensureSpace(totQ + 10);

    for (const rc of rowsCalc) {
      page.drawRectangle({
        x: MG_ESQ,
        y: A4_H - yTop - rc.h,
        width: LARG_UTIL,
        height: rc.h,
        color: rgb(0.973, 0.980, 0.988),
        borderColor: rgb(0.580, 0.639, 0.722),
        borderWidth: 0.55,
      });
      if (!rc.full) {
        page.drawLine({ start: { x: MG_ESQ + wEsq, y: A4_H - yTop }, end: { x: MG_ESQ + wEsq, y: A4_H - yTop - rc.h }, thickness: 0.55, color: rgb(0.580, 0.639, 0.722) });
        rc.lE.forEach((ln, k) => drawTokenLine(page, ln, MG_ESQ + 7, A4_H - (yTop + 6) - k * 13.8 - 9.5, wEsq - 14, fonts, 11.2, "left"));
        rc.lD.forEach((ln, k) => drawTokenLine(page, ln, MG_ESQ + wEsq + 7, A4_H - (yTop + 6) - k * 13.8 - 9.5, wDir - 14, fonts, 11.2, "left"));
      } else {
        rc.lE.forEach((ln, k) => drawTokenLine(page, ln, MG_ESQ + 7, A4_H - (yTop + 6) - k * 13.8 - 9.5, LARG_UTIL - 14, fonts, 11.2, "left"));
      }
      yTop += rc.h;
    }
    yTop += 10;
  }

  // 5. Tabelas de Itens (REQUISICAO / REFORCO)
  const pesosIt = [780, 560, 3300, 720, 1250, 1500, 1650];
  const sumIt = pesosIt.reduce((a, b) => a + b, 0);
  const colWIt = pesosIt.map((p) => (p / sumIt) * LARG_UTIL);
  const colsItLabels = ["ITEM", "SI", "DESCRIÇÃO", "UND", "QTDE", "VALOR UNIT", "VALOR TOTAL"];

  const drawItensHeader = (cabTitulo) => {
    const cabLines = measurePlainLines(cabTitulo, LARG_UTIL - 10, fonts.bold, 10.5);
    const hCab = cabLines.length * 12.2 + 9;
    const hCols = 20;
    ensureSpace(hCab + hCols + 24);

    page.drawRectangle({ x: MG_ESQ, y: A4_H - yTop - hCab, width: LARG_UTIL, height: hCab, borderColor: rgb(0.2, 0.2, 0.2), borderWidth: 0.75 });
    cabLines.forEach((ln, k) => drawTokenLine(page, ln, MG_ESQ + 5, A4_H - (yTop + 5) - k * 12.2 - 9, LARG_UTIL - 10, { reg: fonts.bold, bold: fonts.bold, italic: fonts.bold }, 10.5, "center"));
    yTop += hCab;

    page.drawRectangle({ x: MG_ESQ, y: A4_H - yTop - hCols, width: LARG_UTIL, height: hCols, borderColor: rgb(0.2, 0.2, 0.2), borderWidth: 0.75 });
    let cxC = MG_ESQ;
    for (let i = 0; i < colWIt.length; i++) {
      if (i > 0) page.drawLine({ start: { x: cxC, y: A4_H - yTop }, end: { x: cxC, y: A4_H - yTop - hCols }, thickness: 0.75, color: rgb(0.2, 0.2, 0.2) });
      const lns = measurePlainLines(colsItLabels[i], colWIt[i] - 6, fonts.bold, 9.2);
      drawTokenLine(page, lns[0] || [], cxC + 3, A4_H - yTop - 13.5, colWIt[i] - 6, { reg: fonts.bold, bold: fonts.bold, italic: fonts.bold }, 9.2, "center");
      cxC += colWIt[i];
    }
    yTop += hCols;
  };

  for (const tab of m.tabelasItens) {
    drawItensHeader(tab.cabecalho);
    for (const ln of tab.linhas) {
      const cells = [ln.item, ln.si, ln.descricao, ln.und, ln.qtde, ln.valorUnit, ln.total];
      const cellLines = cells.map((val, i) => measurePlainLines(val, colWIt[i] - 8, fonts.reg, 9.8));
      const rowH = Math.max(...cellLines.map((l) => l.length * 11.8)) + 10;
      if (ensureSpace(rowH)) {
        drawItensHeader(`${tab.cabecalho} (continuação)`);
      }
      page.drawRectangle({ x: MG_ESQ, y: A4_H - yTop - rowH, width: LARG_UTIL, height: rowH, borderColor: rgb(0.2, 0.2, 0.2), borderWidth: 0.75 });
      let cxC = MG_ESQ;
      for (let i = 0; i < colWIt.length; i++) {
        if (i > 0) page.drawLine({ start: { x: cxC, y: A4_H - yTop }, end: { x: cxC, y: A4_H - yTop - rowH }, thickness: 0.75, color: rgb(0.2, 0.2, 0.2) });
        const al = i === 2 ? "left" : i >= 4 ? "right" : "center";
        const lns = cellLines[i];
        const tTop = yTop + (rowH - lns.length * 11.8) / 2;
        lns.forEach((toks, k) => drawTokenLine(page, toks, cxC + 4, A4_H - tTop - k * 11.8 - 9, colWIt[i] - 8, fonts, 9.8, al));
        cxC += colWIt[i];
      }
      yTop += rowH;
    }

    // Linha TOTAL DO FORNECEDOR
    const hTot = 22;
    ensureSpace(hTot + 8);
    const wTotEsq = colWIt.slice(0, 6).reduce((a, b) => a + b, 0);
    const wTotDir = colWIt[6];
    page.drawRectangle({ x: MG_ESQ, y: A4_H - yTop - hTot, width: LARG_UTIL, height: hTot, borderColor: rgb(0.2, 0.2, 0.2), borderWidth: 0.75 });
    page.drawLine({ start: { x: MG_ESQ + wTotEsq, y: A4_H - yTop }, end: { x: MG_ESQ + wTotEsq, y: A4_H - yTop - hTot }, thickness: 0.75, color: rgb(0.2, 0.2, 0.2) });
    drawTokenLine(page, measurePlainLines("TOTAL DO FORNECEDOR", wTotEsq - 8, fonts.bold, 10)[0], MG_ESQ + 4, A4_H - yTop - 14.5, wTotEsq - 8, { reg: fonts.bold, bold: fonts.bold, italic: fonts.bold }, 10, "center");
    drawTokenLine(page, measurePlainLines(tab.total, wTotDir - 8, fonts.bold, 10)[0], MG_ESQ + wTotEsq + 4, A4_H - yTop - 14.5, wTotDir - 8, { reg: fonts.bold, bold: fonts.bold, italic: fonts.bold }, 10, "right");
    yTop += hTot + 8;
  }

  // 6. Tabelas de Anulacao (ANULACAO)
  for (const tab of m.tabelasAnulacao) {
    const wA = LARG_UTIL * 0.64;
    const wB = LARG_UTIL * 0.36;
    const drawAnuHead = () => {
      ensureSpace(46);
      page.drawRectangle({ x: MG_ESQ, y: A4_H - yTop - 20, width: LARG_UTIL, height: 20, borderColor: rgb(0.2, 0.2, 0.2), borderWidth: 0.75 });
      drawTokenLine(page, measurePlainLines(tab.cabecalho, LARG_UTIL - 10, fonts.bold, 10.2)[0] || [], MG_ESQ + 5, A4_H - yTop - 14, LARG_UTIL - 10, { reg: fonts.bold, bold: fonts.bold, italic: fonts.bold }, 10.2, "center");
      yTop += 20;
      page.drawRectangle({ x: MG_ESQ, y: A4_H - yTop - 20, width: LARG_UTIL, height: 20, borderColor: rgb(0.2, 0.2, 0.2), borderWidth: 0.75 });
      page.drawLine({ start: { x: MG_ESQ + wA, y: A4_H - yTop }, end: { x: MG_ESQ + wA, y: A4_H - yTop - 20 }, thickness: 0.75, color: rgb(0.2, 0.2, 0.2) });
      drawTokenLine(page, measurePlainLines("NOTA DE EMPENHO", wA - 8, fonts.bold, 9.8)[0], MG_ESQ + 4, A4_H - yTop - 14, wA - 8, { reg: fonts.bold, bold: fonts.bold, italic: fonts.bold }, 9.8, "center");
      drawTokenLine(page, measurePlainLines("VALOR A ANULAR", wB - 8, fonts.bold, 9.8)[0], MG_ESQ + wA + 4, A4_H - yTop - 14, wB - 8, { reg: fonts.bold, bold: fonts.bold, italic: fonts.bold }, 9.8, "center");
      yTop += 20;
    };
    drawAnuHead();
    for (const l of tab.linhas) {
      const detLines = measurePlainLines(l.detalhe, wA - 12, fonts.reg, 8.8);
      const rH = 14 + detLines.length * 10.5 + 10;
      if (ensureSpace(rH)) drawAnuHead();
      page.drawRectangle({ x: MG_ESQ, y: A4_H - yTop - rH, width: LARG_UTIL, height: rH, borderColor: rgb(0.2, 0.2, 0.2), borderWidth: 0.75 });
      page.drawLine({ start: { x: MG_ESQ + wA, y: A4_H - yTop }, end: { x: MG_ESQ + wA, y: A4_H - yTop - rH }, thickness: 0.75, color: rgb(0.2, 0.2, 0.2) });
      drawTokenLine(page, measurePlainLines(l.ne, wA - 12, fonts.bold, 10.5)[0], MG_ESQ + 6, A4_H - yTop - 14, wA - 12, { reg: fonts.bold, bold: fonts.bold, italic: fonts.bold }, 10.5, "center");
      detLines.forEach((dl, k) => drawTokenLine(page, dl, MG_ESQ + 6, A4_H - (yTop + 17) - k * 10.5 - 8, wA - 12, fonts, 8.8, "center", rgb(0.2, 0.2, 0.2)));
      drawTokenLine(page, measurePlainLines(l.valor, wB - 10, fonts.reg, 10.5)[0], MG_ESQ + wA + 5, A4_H - yTop - rH / 2 - 4, wB - 10, fonts, 10.5, "center");
      yTop += rH;
    }
    ensureSpace(24);
    page.drawRectangle({ x: MG_ESQ, y: A4_H - yTop - 22, width: LARG_UTIL, height: 22, borderColor: rgb(0.2, 0.2, 0.2), borderWidth: 0.75 });
    page.drawLine({ start: { x: MG_ESQ + wA, y: A4_H - yTop }, end: { x: MG_ESQ + wA, y: A4_H - yTop - 22 }, thickness: 0.75, color: rgb(0.2, 0.2, 0.2) });
    drawTokenLine(page, measurePlainLines("TOTAL DO FORNECEDOR", wA - 8, fonts.bold, 10)[0], MG_ESQ + 4, A4_H - yTop - 14.5, wA - 8, { reg: fonts.bold, bold: fonts.bold, italic: fonts.bold }, 10, "center");
    drawTokenLine(page, measurePlainLines(tab.total, wB - 8, fonts.bold, 10)[0], MG_ESQ + wA + 4, A4_H - yTop - 14.5, wB - 8, { reg: fonts.bold, bold: fonts.bold, italic: fonts.bold }, 10, "center");
    yTop += 30;
  }

  // Total geral se >1 fornecedor
  if (m.totalGeral) {
    ensureSpace(28);
    const wBox = LARG_UTIL * 0.44;
    const xBox = MG_ESQ + LARG_UTIL - wBox;
    page.drawRectangle({ x: xBox, y: A4_H - yTop - 22, width: wBox, height: 22, color: rgb(0.929, 0.929, 0.929), borderColor: rgb(0.2, 0.2, 0.2), borderWidth: 1.0 });
    page.drawLine({ start: { x: xBox + wBox / 2, y: A4_H - yTop }, end: { x: xBox + wBox / 2, y: A4_H - yTop - 22 }, thickness: 1.0, color: rgb(0.2, 0.2, 0.2) });
    drawTokenLine(page, measurePlainLines("TOTAL GERAL", wBox / 2 - 6, fonts.bold, 10)[0], xBox + 3, A4_H - yTop - 14.5, wBox / 2 - 6, { reg: fonts.bold, bold: fonts.bold, italic: fonts.bold }, 10, "center");
    drawTokenLine(page, measurePlainLines(m.totalGeral, wBox / 2 - 6, fonts.bold, 10)[0], xBox + wBox / 2 + 3, A4_H - yTop - 14.5, wBox / 2 - 6, { reg: fonts.bold, bold: fonts.bold, italic: fonts.bold }, 10, "right");
    yTop += 30;
  }

  // 7. Assinatura do Requisitante
  ensureSpace(70);
  yTop += 26;
  if (m.modoAssinatura === "DIGITAL") {
    const digTxt = toWinAnsiSafe("[ Espaço para Assinatura Digital do Requisitante ]");
    const dw = fonts.italic.widthOfTextAtSize(digTxt, 8.5);
    page.drawText(digTxt, { x: cx - dw / 2, y: A4_H - yTop - 7, size: 8.5, font: fonts.italic, color: rgb(0.33, 0.33, 0.33) });
    yTop += 14;
  }
  drawParagraphRuns([{ text: m.assinatura.nome, bold: true }], { align: "center", spaceAfter: 0, leading: 14 });
  if (m.assinatura.funcao && m.assinatura.funcao.toUpperCase() !== m.assinatura.nome.toUpperCase()) {
    drawParagraphRuns([{ text: m.assinatura.funcao }], { align: "center", spaceAfter: 6, leading: 14 });
  }

  // 8. Bloco indivisivel DESPACHO (2 colunas alinhadas na mesma linha)
  const meia = LARG_UTIL / 2;
  const colInW = meia - 20;
  const digital = m.modoAssinatura === "DIGITAL";
  const colsDesp = [m.despacho.fiscal, m.despacho.od].map((col) => {
    const bodyLines = [];
    for (const pTxt of col.texto) {
      bodyLines.push(...measurePlainLines(pTxt, colInW, fonts.reg, 10.2));
    }
    const hTopo = 20 + bodyLines.length * 12.4;
    const hPe = (digital ? 72 : 52);
    return { ...col, bodyLines, hTopo, hPe };
  });
  const hTopoMax = Math.max(...colsDesp.map((c) => c.hTopo));
  const hPeMax = Math.max(...colsDesp.map((c) => c.hPe));
  const caixaH = Math.max(142, hTopoMax + 24 + hPeMax + 20);

  ensureSpace(caixaH + 34);
  yTop += 12;
  const titDesp = "DESPACHO";
  const tdw = fonts.bold.widthOfTextAtSize(titDesp, 11.5);
  page.drawText(titDesp, { x: cx - tdw / 2, y: A4_H - yTop - 10, size: 11.5, font: fonts.bold, color: rgb(0, 0, 0) });
  page.drawLine({ start: { x: cx - tdw / 2, y: A4_H - yTop - 12 }, end: { x: cx + tdw / 2, y: A4_H - yTop - 12 }, thickness: 0.7, color: rgb(0, 0, 0) });
  yTop += 20;

  page.drawRectangle({ x: MG_ESQ, y: A4_H - yTop - caixaH, width: LARG_UTIL, height: caixaH, borderColor: rgb(0, 0, 0), borderWidth: 0.6 });
  page.drawLine({ start: { x: MG_ESQ + meia, y: A4_H - yTop }, end: { x: MG_ESQ + meia, y: A4_H - yTop - caixaH }, thickness: 0.6, color: rgb(0, 0, 0) });

  colsDesp.forEach((col, cIdx) => {
    const xCol = MG_ESQ + cIdx * meia + 10;
    let yCol = yTop + 12;
    const hTxt = toWinAnsiSafe(col.titulo);
    const hw = fonts.bold.widthOfTextAtSize(hTxt, 9.8);
    page.drawText(hTxt, { x: xCol + (colInW - hw) / 2, y: A4_H - yCol - 8, size: 9.8, font: fonts.bold, color: rgb(0, 0, 0) });
    page.drawLine({ start: { x: xCol + (colInW - hw) / 2, y: A4_H - yCol - 9.5 }, end: { x: xCol + (colInW + hw) / 2, y: A4_H - yCol - 9.5 }, thickness: 0.55, color: rgb(0, 0, 0) });
    yCol += 22;

    col.bodyLines.forEach((ln) => {
      drawTokenLine(page, ln, xCol, A4_H - yCol - 8, colInW, fonts, 10.2, "justify");
      yCol += 12.4;
    });

    // Pe alinhado na mesma altura nas duas colunas
    let yPe = yTop + caixaH - col.hPe - 6;
    drawTokenLine(page, measurePlainLines("Rio de Janeiro-RJ, ___ / ___ / ___.", colInW, fonts.reg, 10.2)[0], xCol, A4_H - yPe - 8, colInW, fonts, 10.2, "center");
    yPe += 15;
    if (digital) {
      drawTokenLine(page, measurePlainLines("[ Espaço para Assinatura Digital Gov.br / SPED ]", colInW, fonts.italic, 7.5)[0], xCol, A4_H - yPe - 7, colInW, { reg: fonts.italic, bold: fonts.bold, italic: fonts.italic }, 7.5, "center", rgb(0.33, 0.33, 0.33));
      yPe += 24;
    } else {
      yPe += 22;
    }
    const nomeL = measurePlainLines(col.nome, colInW, fonts.bold, 9.8);
    nomeL.forEach((nl, k) => drawTokenLine(page, nl, xCol, A4_H - yPe - k * 11 - 8, colInW, { reg: fonts.bold, bold: fonts.bold, italic: fonts.bold }, 9.8, "center"));
    yPe += nomeL.length * 11 + 2;
    drawTokenLine(page, measurePlainLines(col.funcao, colInW, fonts.reg, 9.8)[0], xCol, A4_H - yPe - 8, colInW, fonts, 9.8, "center");
    if (digital) {
      yPe += 12;
      drawTokenLine(page, measurePlainLines("Assinatura eletrônica avançada (Lei nº 14.063/2020)", colInW, fonts.reg, 6.8)[0], xCol, A4_H - yPe - 6, colInW, fonts, 6.8, "center", rgb(0.4, 0.4, 0.4));
    }
  });

  // 9. Rodape a partir da 2ª folha (regra do pdf_docs.py) + Carimbo circular opcional
  const totalPags = pages.length;
  for (let i = 0; i < totalPags; i++) {
    const pg = pages[i];
    if (i >= 1) {
      const esqRod = toWinAnsiSafe(m.rodape);
      const dirRod = toWinAnsiSafe(`Página ${i + 1} de ${totalPags}`);
      const wd = fonts.reg.widthOfTextAtSize(dirRod, 9);
      pg.drawText(esqRod, { x: MG_ESQ, y: 34, size: 9, font: fonts.reg, color: rgb(0.33, 0.33, 0.33) });
      pg.drawText(dirRod, { x: MG_ESQ + LARG_UTIL - wd, y: 34, size: 9, font: fonts.reg, color: rgb(0.33, 0.33, 0.33) });
    }
    if (aplicarCarimbo && typeof document !== "undefined") {
      const carimboPng = await gerarCarimboPngBytes(numerarCarimbo ? i + 1 : null);
      const imgEmbed = await doc.embedPng(carimboPng);
      drawCarimboOnRotatedPage(pg, imgEmbed);
    }
  }

  return await doc.save();
}

export function montarPayloadSiteRequisicoes(dados) {
  const cab = dados.cabecalho || {};
  const fonteObj = {
    nc: dados.fonte?.nc || "",
    emitente: dados.fonte?.emitente || "",
    ug: dados.fonte?.ug || "",
    celula: [dados.fonte?.ptres || "", dados.fonte?.fonteRec || "", dados.fonte?.nd || "", dados.fonte?.ugr || "", dados.fonte?.pi || ""].filter(Boolean).join("|"),
    nd_destino: dados.fonte?.ndDestino || "",
    nc_detalhamento: dados.fonte?.ncDetalhamento || "",
  };

  const cabPayload = {
    diex: cab.diex || "",
    nup: cab.nup || "",
    data: cab.dataIso || hojeIsoLocal(),
    modo_assinatura: cab.modoAssinatura || "DIGITAL",
    requisitante: {
      posto: cab.requisitante?.posto || "",
      nome: cab.requisitante?.nome || "",
      funcao: cab.requisitante?.funcao || "",
      respondendo: Boolean(cab.requisitante?.respondendo),
    },
  };

  if (dados.tipo === "REFORCO") {
    return {
      tipo: "reforco",
      estado: {
        cabecalho: cabPayload,
        empenho: { ug: dados.neReforco?.ug || "160329", ne: dados.neReforco?.chave || "" },
        itens: (dados.itensReforco || []).map((it) => ({
          item: String(it.item || "1"),
          si: String(it.si || ""),
          descricao: String(it.descricao || ""),
          und: String(it.und || "Und"),
          qtde: String(it.qtde ?? 0).replace(".", ","),
          valor_unit: (Number(it.valorUnitC || 0) / 100).toFixed(2).replace(".", ","),
        })),
        fonte: fonteObj,
        motivo: {
          id: dados.motivoReforco?.id || "",
          texto: dados.motivoReforco?.texto || "",
          detalhe: dados.motivoReforco?.detalhe || "",
        },
        alertas_ciente: [],
      },
    };
  }

  if (dados.tipo === "ANULACAO") {
    return {
      tipo: "anulacao",
      estado: {
        cabecalho: cabPayload,
        empenhos: (dados.empenhosAnulacao || []).map((e) => ({
          ug: e.ug || "160329",
          ne: e.chave || "",
          tipo: e.tipo || "TOTAL",
          valor: (Number(e.valorAnularC || 0) / 100).toFixed(2).replace(".", ","),
          liquidado: (Number(e.liquidadoC || 0) / 100).toFixed(2).replace(".", ","),
          itens: [],
        })),
        consultou_siafi: Boolean(dados.consultouSiafi),
        motivo: {
          id: dados.motivoAnulacao?.id || "",
          texto: dados.motivoAnulacao?.texto || "",
          detalhe: dados.motivoAnulacao?.detalhe || "",
        },
        reempenho: Boolean(dados.reempenho),
        alertas_ciente: [],
      },
    };
  }

  return {
    tipo: "requisicao",
    estado: {
      objeto: dados.objeto || "MATERIAL",
      modalidade: dados.modalidade || "PREGAO",
      cabecalho: cabPayload,
      licitacao: {
        pregao_id: null,
        tipo_unidade: dados.licitacao?.tipoUnidade || "PARTICIPANTE",
        numero: dados.licitacao?.numero || "",
        fundamento_dispensa: dados.licitacao?.fundamentoDispensa || "",
        fundamento_inexigibilidade: dados.licitacao?.fundamentoInexigibilidade || "",
        fundamento_detalhe: dados.licitacao?.fundamentoDetalhe || "",
        manual: dados.licitacao?.ugg
          ? {
              numero: dados.licitacao?.numero || "",
              ugg: dados.licitacao?.ugg || "",
              nome_om: dados.licitacao?.nomeOm || "",
            }
          : null,
      },
      finalidade: {
        id: dados.finalidade?.id || "",
        outra: dados.finalidade?.outra || "",
        detalhe: dados.finalidade?.detalhe || "",
      },
      fonte: fonteObj,
      fontes: [fonteObj],
      tipo_empenho: dados.tipoEmpenho || "ORDINARIO",
      contrato: {
        possui: Boolean(dados.contrato?.possui),
        numero: dados.contrato?.numero || "",
        hipotese: dados.contrato?.hipotese || "ATA_SRP",
      },
      pca: {
        consta: Boolean(dados.pca?.consta),
        classe: dados.pca?.classe || "",
        contratacao: dados.pca?.contratacao || "",
        justificativa: dados.pca?.justificativa || "",
      },
      fornecedores: (dados.fornecedores || []).map((forn) => ({
        cnpj: forn.doc || "",
        nome: forn.nome || "",
        itens: (forn.itens || []).map((it) => ({
          item: String(it.item || "1"),
          si: String(it.si || ""),
          descricao: String(it.descricao || ""),
          und: String(it.und || "Und"),
          qtde: String(it.qtde ?? 1).replace(".", ","),
          valor_unit: (Number(it.valorUnitC || 0) / 100).toFixed(2).replace(".", ","),
        })),
      })),
      anexar_nc: Boolean(dados.anexarNc),
      alertas_ciente: [],
    },
  };
}

export function montarUrlSiteRequisicoes(baseUrl, dados) {
  const base = String(baseUrl || "https://requisicoes-bcms-4erwnv4hgq-rj.a.run.app").trim().replace(/\/+$/, "");
  const payload = montarPayloadSiteRequisicoes(dados);
  const encoded = encodeUtf8Base64Url(payload);
  return `${base}/#prefill=${encoded}`;
}
