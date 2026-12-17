// Motor Client-Side de Geração de Peças e Montagem de Processos de Empenho (BCMS)
// Usa PDFLib (vendored em js/vendor/pdf-lib.min.js) + HTML5 Canvas para o carimbo circular.

const A4_W = 595.0;
const A4_H = 842.0;

const CABECALHO_BCMS = [
  "MINISTÉRIO DA DEFESA",
  "EXÉRCITO BRASILEIRO",
  "COLOG          Ba Ap Log",
  "BATALHÃO CENTRAL DE MANUTENÇÃO E SUPRIMENTO",
  "(Batalhão Marechal Dutra)",
];

const MESES_EXTENSO = [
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

const DIAS_EXTENSO = [
  "",
  "primeiro",
  "dois",
  "três",
  "quatro",
  "cinco",
  "seis",
  "sete",
  "oito",
  "nove",
  "dez",
  "onze",
  "doze",
  "treze",
  "quatorze",
  "quinze",
  "dezesseis",
  "dezessete",
  "dezoito",
  "dezenove",
  "vinte",
  "vinte e um",
  "vinte e dois",
  "vinte e três",
  "vinte e quatro",
  "vinte e cinco",
  "vinte e seis",
  "vinte e sete",
  "vinte e oito",
  "vinte e nove",
  "trinta",
  "trinta e um",
];

function getPdfLib() {
  const lib = globalThis.PDFLib || (typeof window !== "undefined" ? window.PDFLib : null);
  if (!lib) {
    throw new Error("Biblioteca pdf-lib não carregada. Recarregue a página.");
  }
  return lib;
}

export function toWinAnsiSafe(text) {
  return String(text ?? "")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\u2014/g, "-")
    .replace(/\u2022/g, "*")
    .replace(/\u00a0/g, " ")
    .replace(/[^\x20-\x7e\xa1-\xff\u2013\u2018\u2019\u201c\u201d]/g, "");
}

function parseIsoDateParts(iso) {
  const s = String(iso || "").trim();
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) {
    const br = s.match(/^(\d{2})\/(\d{2})\/(\d{4})/);
    if (br) {
      return { year: Number(br[3]), month: Number(br[2]), day: Number(br[1]) };
    }
    throw new Error(`Data inválida: "${iso}". Informe no formato AAAA-MM-DD.`);
  }
  return { year: Number(m[1]), month: Number(m[2]), day: Number(m[3]) };
}

export function dataPorExtensoAbertura(iso) {
  const { year, month, day } = parseIsoDateParts(iso);
  const mes = MESES_EXTENSO[month - 1];
  if (!mes || day < 1 || day > 31) throw new Error(`Data inválida: "${iso}".`);
  if (day === 1) return `Ao primeiro dia do mês de ${mes} de ${year}`;
  return `Aos ${DIAS_EXTENSO[day]} dias do mês de ${mes} de ${year}`;
}

export function dataPorExtensoEncerramento(iso) {
  const { year, month, day } = parseIsoDateParts(iso);
  const mes = MESES_EXTENSO[month - 1];
  if (!mes || day < 1 || day > 31) throw new Error(`Data inválida: "${iso}".`);
  const abertura =
    day === 1
      ? `Ao primeiro dia do mês de ${mes} do ano de ${year}`
      : `Aos ${DIAS_EXTENSO[day]} dias do mês de ${mes} do ano de ${year}`;
  const fecho = `${String(day).padStart(2, "0")} de ${mes} de ${year}`;
  return { abertura, fecho };
}

export function formatarCodigoCapa(ug, numerosNe) {
  const unicos = Array.from(
    new Set(
      (numerosNe || [])
        .map((n) => String(n || "").replace(/\D/g, ""))
        .filter(Boolean)
        .map((d) => Number(d))
    )
  ).sort((a, b) => a - b);
  const nums = unicos.map((val) => (val < 1000 ? String(val).padStart(3, "0") : String(val)));
  const ugLimpa = String(ug || "").replace(/\D/g, "") || "160329";
  return `NE ${nums.length ? nums.join(" ") : "—"} (${ugLimpa})`;
}

export function compactarFaixasNe(ug, numerosNe) {
  const unicos = Array.from(
    new Set(
      (numerosNe || [])
        .map((n) => String(n || "").replace(/\D/g, ""))
        .filter(Boolean)
        .map((d) => Number(d))
    )
  ).sort((a, b) => a - b);
  const ugLimpa = String(ug || "").replace(/\D/g, "") || "160329";
  if (!unicos.length) return `NE — (${ugLimpa})`;
  const fmt = (v) => (v < 1000 ? String(v).padStart(3, "0") : String(v));
  const partes = [];
  let ini = unicos[0];
  let fim = unicos[0];
  const flush = () => {
    if (fim - ini >= 2) partes.push(`${fmt(ini)} a ${fmt(fim)}`);
    else if (fim === ini + 1) {
      partes.push(fmt(ini));
      partes.push(fmt(fim));
    } else {
      partes.push(fmt(ini));
    }
  };
  for (let i = 1; i < unicos.length; i++) {
    if (unicos[i] === fim + 1) {
      fim = unicos[i];
    } else {
      flush();
      ini = fim = unicos[i];
    }
  }
  flush();
  return `NE ${partes.join(", ")} (${ugLimpa})`;
}

export function validarCronologiaDatas({
  dataRequisicaoIso,
  datasEmissaoIso,
  dataAssinaturaOdIso,
  exigirAbertura = true,
  exigirEncerramento = false,
  ignorarComparacaoEmissao = false,
}) {
  const erros = [];
  const avisos = [];

  if (exigirAbertura && !dataRequisicaoIso) {
    erros.push("Informe a Data da Requisição para gerar o Termo de Abertura.");
  }
  if (exigirEncerramento && !dataAssinaturaOdIso) {
    erros.push("Informe a Data de Assinatura pelo Ordenador de Despesa para o Termo de Encerramento.");
  }

  const emissoesValidas = (datasEmissaoIso || []).filter(Boolean).sort();
  if (!ignorarComparacaoEmissao && dataRequisicaoIso && emissoesValidas.length) {
    if (dataRequisicaoIso > emissoesValidas[0]) {
      avisos.push(
        `Data da Requisição (${dataRequisicaoIso}) é posterior à emissão da NE (${emissoesValidas[0]}). Confira as datas.`
      );
    }
  }
  if (!ignorarComparacaoEmissao && dataAssinaturaOdIso && emissoesValidas.length) {
    const ultimaEmissao = emissoesValidas[emissoesValidas.length - 1];
    if (dataAssinaturaOdIso < ultimaEmissao) {
      avisos.push(
        `Data da Assinatura do OD (${dataAssinaturaOdIso}) é anterior à emissão da NE (${ultimaEmissao}). Confira as datas.`
      );
    }
  }
  if (dataRequisicaoIso && dataAssinaturaOdIso && dataAssinaturaOdIso < dataRequisicaoIso) {
    erros.push("A Data de Assinatura pelo OD não pode ser anterior à Data da Requisição.");
  }
  return { erros, avisos };
}

function wrapLines(text, maxWidth, font, fontSize) {
  const safe = toWinAnsiSafe(text).trim();
  if (!safe) return [""];
  const words = safe.split(/\s+/);
  const lines = [];
  let current = "";
  for (const w of words) {
    const cand = current ? `${current} ${w}` : w;
    if (font.widthOfTextAtSize(cand, fontSize) <= maxWidth) {
      current = cand;
    } else {
      if (current) lines.push(current);
      current = w;
    }
  }
  if (current) lines.push(current);
  return lines;
}

async function embedBrasaoAndFonts(pdfDoc, brasaoBytes) {
  const { StandardFonts } = getPdfLib();
  const fontReg = await pdfDoc.embedFont(StandardFonts.TimesRoman);
  const fontBold = await pdfDoc.embedFont(StandardFonts.TimesRomanBold);
  let brasaoImg = null;
  if (brasaoBytes && brasaoBytes.byteLength > 0) {
    try {
      brasaoImg = await pdfDoc.embedPng(brasaoBytes);
    } catch {}
  }
  return { fontReg, fontBold, brasaoImg };
}

function drawCabecalho(page, { fontBold, brasaoImg }, yTopFromTop = 78) {
  const { rgb } = getPdfLib();
  const cx = A4_W / 2;
  if (brasaoImg) {
    const lado = 48;
    page.drawImage(brasaoImg, {
      x: cx - lado / 2,
      y: A4_H - yTopFromTop - lado,
      width: lado,
      height: lado,
    });
  }
  let yFromTop = yTopFromTop + 62;
  for (const linha of CABECALHO_BCMS) {
    const safe = toWinAnsiSafe(linha);
    const sz = safe.startsWith("(") ? 9.5 : 10;
    const w = fontBold.widthOfTextAtSize(safe, sz);
    page.drawText(safe, {
      x: cx - w / 2,
      y: A4_H - yFromTop,
      size: sz,
      font: fontBold,
      color: rgb(0, 0, 0),
    });
    yFromTop += 12;
  }
  return yFromTop;
}

export async function gerarCapaPdf({ ug, numerosNe, codigoCapa = "", objeto, fundamentoLegal }, brasaoBytes) {
  const { PDFDocument, rgb } = getPdfLib();
  const doc = await PDFDocument.create();
  const page = doc.addPage([A4_W, A4_H]);
  const res = await embedBrasaoAndFonts(doc, brasaoBytes);
  const { fontReg, fontBold } = res;
  const cx = A4_W / 2;

  page.drawRectangle({
    x: 38,
    y: 42,
    width: A4_W - 76,
    height: A4_H - 84,
    borderWidth: 1.1,
    borderColor: rgb(0, 0, 0),
  });
  page.drawRectangle({
    x: 42,
    y: 46,
    width: A4_W - 84,
    height: A4_H - 92,
    borderWidth: 0.5,
    borderColor: rgb(0, 0, 0),
  });

  const codigoRaw = String(codigoCapa || "").trim() || formatarCodigoCapa(ug, numerosNe);
  const codigoSafe = toWinAnsiSafe(codigoRaw);
  const xMinCod = 56;
  const xMaxCod = A4_W - 56;
  const maxWidthCod = xMaxCod - xMinCod; // 483 pt

  let codSz = 10.5;
  let linhasCod = wrapLines(codigoSafe, maxWidthCod, fontBold, codSz);
  if (linhasCod.length > 1) {
    codSz = 9.5;
    linhasCod = wrapLines(codigoSafe, maxWidthCod, fontBold, codSz);
    if (linhasCod.length > 3) {
      codSz = 8.5;
      linhasCod = wrapLines(codigoSafe, maxWidthCod, fontBold, codSz);
    }
  }

  let yCodTop = 74;
  const codLh = codSz + 3;
  let invadeCentro = false;
  for (const linha of linhasCod) {
    const w = fontBold.widthOfTextAtSize(linha, codSz);
    const x = Math.max(xMinCod, xMaxCod - w);
    if (x < cx + 32) invadeCentro = true;
    page.drawText(linha, {
      x,
      y: A4_H - yCodTop,
      size: codSz,
      font: fontBold,
      color: rgb(0, 0, 0),
    });
    yCodTop += codLh;
  }

  const yFimCodigo = yCodTop - codLh;
  const yBrasao = !invadeCentro && linhasCod.length === 1 ? 84 : Math.max(84, yFimCodigo + 14);
  const compacto = yBrasao > 110;

  let yTop = drawCabecalho(page, res, yBrasao);
  yTop += compacto ? 14 : 22;

  for (const [txt, f, sz] of [
    ["BATALHÃO CENTRAL DE MANUTENÇÃO E SUPRIMENTO", fontReg, 10.5],
    ["CNPJ 09.615.726/0001-03", fontBold, 10.5],
  ]) {
    const s = toWinAnsiSafe(txt);
    const w = f.widthOfTextAtSize(s, sz);
    page.drawText(s, { x: cx - w / 2, y: A4_H - yTop, size: sz, font: f, color: rgb(0, 0, 0) });
    yTop += 14;
  }

  yTop += compacto ? 14 : 22;
  for (const txt of ["SETOR DE LICITAÇÕES", "CAPA DE PROCESSO"]) {
    const w = fontBold.widthOfTextAtSize(txt, 16);
    page.drawText(txt, { x: cx - w / 2, y: A4_H - yTop, size: 16, font: fontBold, color: rgb(0, 0, 0) });
    yTop += compacto ? 28 : 34;
  }

  yTop += compacto ? 14 : 24;
  const margemX = 68;
  const largUtil = A4_W - 2 * margemX;
  const objClean = toWinAnsiSafe(objeto || "").trim() || "AQUISIÇÃO DE MATERIAL / PRESTAÇÃO DE SERVIÇO";
  const linhasObj = wrapLines(`Objeto: ${objClean}`, largUtil, fontBold, 11);
  for (const l of linhasObj) {
    page.drawText(l, { x: margemX, y: A4_H - yTop, size: 11, font: fontBold, color: rgb(0, 0, 0) });
    yTop += 16;
  }

  yTop += 10;
  const fundClean = toWinAnsiSafe(fundamentoLegal || "Fundamentada na Lei 14.133/2021.").trim();
  const linhasFund = wrapLines(`Fundamento Legal: ${fundClean}`, largUtil, fontReg, 11);
  linhasFund.forEach((l, idx) => {
    if (idx === 0 && l.startsWith("Fundamento Legal: ")) {
      const pref = "Fundamento Legal: ";
      const wp = fontBold.widthOfTextAtSize(pref, 11);
      page.drawText(pref, { x: margemX, y: A4_H - yTop, size: 11, font: fontBold, color: rgb(0, 0, 0) });
      page.drawText(l.slice(pref.length), { x: margemX + wp, y: A4_H - yTop, size: 11, font: fontReg, color: rgb(0, 0, 0) });
    } else {
      page.drawText(l, { x: margemX, y: A4_H - yTop, size: 11, font: fontReg, color: rgb(0, 0, 0) });
    }
    yTop += 16;
  });

  const rodape = toWinAnsiSafe("Rio de Janeiro/RJ – Brasil");
  const wRod = fontBold.widthOfTextAtSize(rodape, 10.5);
  page.drawText(rodape, { x: cx - wRod / 2, y: 96, size: 10.5, font: fontBold, color: rgb(0, 0, 0) });

  return await doc.save();
}

export async function gerarTermoAberturaPdf(
  { dataRequisicaoIso, signatarioNome, signatarioPosto, signatarioCargo },
  brasaoBytes,
  { aplicarCarimbo = true, numerarCarimbo = true, rubricaImg = null } = {}
) {
  const { PDFDocument, rgb } = getPdfLib();
  const doc = await PDFDocument.create();
  const page = doc.addPage([A4_W, A4_H]);
  const res = await embedBrasaoAndFonts(doc, brasaoBytes);
  const { fontReg, fontBold } = res;
  const cx = A4_W / 2;

  let yTop = drawCabecalho(page, res, 78);
  yTop += 42;
  const titulo = "TERMO DE ABERTURA";
  const wt = fontBold.widthOfTextAtSize(titulo, 12);
  page.drawText(titulo, { x: cx - wt / 2, y: A4_H - yTop, size: 12, font: fontBold, color: rgb(0, 0, 0) });
  page.drawLine({
    start: { x: cx - wt / 2, y: A4_H - yTop - 2 },
    end: { x: cx + wt / 2, y: A4_H - yTop - 2 },
    thickness: 0.8,
    color: rgb(0, 0, 0),
  });

  yTop += 48;
  const dataExt = dataPorExtensoAbertura(dataRequisicaoIso);
  const posto = toWinAnsiSafe(signatarioPosto || "Cap").trim();
  const nome = toWinAnsiSafe(signatarioNome || "RAPHAEL MARTINS DE ARAUJO PAES").trim();
  const cargo = toWinAnsiSafe(signatarioCargo || "Presidente da Comissão Permanente de Licitações").trim();
  const corpo = `${dataExt}, procedi à abertura do volume, do presente processo, a qual eu, ${posto} ${nome} subscrevo e assino.`;

  const margem = 72;
  const linhas = wrapLines(corpo, A4_W - 2 * margem, fontReg, 12);
  linhas.forEach((l, i) => {
    page.drawText(l, {
      x: margem + (i === 0 ? 28 : 0),
      y: A4_H - yTop,
      size: 12,
      font: fontReg,
      color: rgb(0, 0, 0),
    });
    yTop += 20;
  });

  yTop += 72;
  page.drawLine({
    start: { x: cx - 140, y: A4_H - yTop + 16 },
    end: { x: cx + 140, y: A4_H - yTop + 16 },
    thickness: 0.7,
    color: rgb(0, 0, 0),
  });
  const ass = toWinAnsiSafe(`${nome} – ${posto.toUpperCase()}`);
  const wa = fontBold.widthOfTextAtSize(ass, 11);
  page.drawText(ass, { x: cx - wa / 2, y: A4_H - yTop, size: 11, font: fontBold, color: rgb(0, 0, 0) });
  const wc = fontReg.widthOfTextAtSize(cargo, 11);
  page.drawText(cargo, { x: cx - wc / 2, y: A4_H - yTop - 15, size: 11, font: fontReg, color: rgb(0, 0, 0) });

  if (aplicarCarimbo) {
    const carimboPng = await gerarCarimboPngBytes(numerarCarimbo ? 1 : null, rubricaImg);
    const imgEmbed = await doc.embedPng(carimboPng);
    drawCarimboOnRotatedPage(page, imgEmbed);
  }

  return await doc.save();
}

export async function gerarTermoEncerramentoPdf(
  { dataAssinaturaOdIso, signatarioNome, signatarioPosto, signatarioCargo },
  brasaoBytes,
  { aplicarCarimbo = true, numeroFolha = null, rubricaImg = null } = {}
) {
  const { PDFDocument, rgb } = getPdfLib();
  const doc = await PDFDocument.create();
  const page = doc.addPage([A4_W, A4_H]);
  const res = await embedBrasaoAndFonts(doc, brasaoBytes);
  const { fontReg, fontBold } = res;
  const cx = A4_W / 2;

  let yTop = drawCabecalho(page, res, 78);
  yTop += 42;
  const titulo = "TERMO DE ENCERRAMENTO";
  const wt = fontBold.widthOfTextAtSize(titulo, 12);
  page.drawText(titulo, { x: cx - wt / 2, y: A4_H - yTop, size: 12, font: fontBold, color: rgb(0, 0, 0) });
  page.drawLine({
    start: { x: cx - wt / 2, y: A4_H - yTop - 2 },
    end: { x: cx + wt / 2, y: A4_H - yTop - 2 },
    thickness: 0.8,
    color: rgb(0, 0, 0),
  });

  yTop += 44;
  const { abertura, fecho } = dataPorExtensoEncerramento(dataAssinaturaOdIso);
  const posto = toWinAnsiSafe(signatarioPosto || "Cap").trim();
  const nome = toWinAnsiSafe(signatarioNome || "RAPHAEL MARTINS DE ARAUJO PAES").trim();
  const cargo = toWinAnsiSafe(signatarioCargo || "Presidente da Comissão Permanente de Licitações").trim();
  const corpo = `${abertura}, nesta cidade do Rio de Janeiro, RJ, no Batalhão Central de Manutenção e Suprimento, procedo o encerramento do presente processo. Eu, ${nome} - ${posto}, ${cargo} designado pelo Ordenador de Despesas, que o escrevi e subscrevo-me na forma regulamentar.`;

  const margem = 72;
  const linhas = wrapLines(corpo, A4_W - 2 * margem, fontReg, 12);
  linhas.forEach((l, i) => {
    page.drawText(l, {
      x: margem + (i === 0 ? 28 : 0),
      y: A4_H - yTop,
      size: 12,
      font: fontReg,
      color: rgb(0, 0, 0),
    });
    yTop += 20;
  });

  yTop += 28;
  page.drawText(toWinAnsiSafe(`Rio de Janeiro, RJ, ${fecho}.`), {
    x: margem + 28,
    y: A4_H - yTop,
    size: 12,
    font: fontReg,
    color: rgb(0, 0, 0),
  });

  yTop += 72;
  page.drawLine({
    start: { x: cx - 140, y: A4_H - yTop + 16 },
    end: { x: cx + 140, y: A4_H - yTop + 16 },
    thickness: 0.7,
    color: rgb(0, 0, 0),
  });
  const ass = `${nome} - ${posto}`;
  const wa = fontBold.widthOfTextAtSize(ass, 11);
  page.drawText(ass, { x: cx - wa / 2, y: A4_H - yTop, size: 11, font: fontBold, color: rgb(0, 0, 0) });
  const wc = fontReg.widthOfTextAtSize(cargo, 11);
  page.drawText(cargo, { x: cx - wc / 2, y: A4_H - yTop - 15, size: 11, font: fontReg, color: rgb(0, 0, 0) });

  if (aplicarCarimbo) {
    const carimboPng = await gerarCarimboPngBytes(numeroFolha, rubricaImg);
    const imgEmbed = await doc.embedPng(carimboPng);
    drawCarimboOnRotatedPage(page, imgEmbed);
  }

  return await doc.save();
}

export async function gerarIndicePdf(itens, brasaoBytes) {
  const { PDFDocument, rgb } = getPdfLib();
  const doc = await PDFDocument.create();
  const page = doc.addPage([A4_W, A4_H]);
  const res = await embedBrasaoAndFonts(doc, brasaoBytes);
  const { fontReg, fontBold } = res;
  const cx = A4_W / 2;

  let yTop = drawCabecalho(page, res, 78);
  yTop += 16;
  const titulo = toWinAnsiSafe("ÍNDICE");
  const wt = fontReg.widthOfTextAtSize(titulo, 11);
  page.drawText(titulo, { x: cx - wt / 2, y: A4_H - yTop, size: 11, font: fontReg, color: rgb(0, 0, 0) });
  page.drawLine({
    start: { x: cx - wt / 2, y: A4_H - yTop - 1.6 },
    end: { x: cx + wt / 2, y: A4_H - yTop - 1.6 },
    thickness: 0.6,
    color: rgb(0, 0, 0),
  });

  const x0 = 50;
  const x1 = 132;
  const x2 = 448;
  const x3 = 545;
  const lh = 17.5;
  yTop += 30;

  const linhas = [
    ["Nº ORDEM", "DOCUMENTOS", "PÁGINAS"],
    ...(itens || []).map((it) => [String(it.ordem).padStart(2, "0"), it.documento, it.paginas]),
    ["", "", ""],
    ["", "", ""],
    ["", "", ""],
    ["", "", ""],
  ];

  const topoY = A4_H - yTop;
  let curTop = yTop;
  linhas.forEach((cols, k) => {
    const alt = lh * (k === linhas.length - 1 ? 1.6 : 1);
    const baseY = A4_H - (curTop + lh * 0.7);
    const fontUse = k === 0 ? fontBold : fontReg;
    const ranges = [
      [cols[0], x0, x1],
      [cols[1], x1, x2],
      [cols[2], x2, x3],
    ];
    for (const [txt, xa, xb] of ranges) {
      const safe = toWinAnsiSafe(txt);
      if (safe) {
        const w = fontUse.widthOfTextAtSize(safe, 10);
        page.drawText(safe, {
          x: (xa + xb) / 2 - w / 2,
          y: baseY,
          size: 10,
          font: fontUse,
          color: rgb(0, 0, 0),
        });
      }
    }
    curTop += alt;
    page.drawLine({
      start: { x: x0, y: A4_H - curTop },
      end: { x: x3, y: A4_H - curTop },
      thickness: 0.6,
      color: rgb(0, 0, 0),
    });
  });

  const fimY = A4_H - curTop;
  page.drawLine({ start: { x: x0, y: topoY }, end: { x: x3, y: topoY }, thickness: 0.6, color: rgb(0, 0, 0) });
  for (const x of [x0, x1, x2, x3]) {
    page.drawLine({ start: { x, y: topoY }, end: { x, y: fimY }, thickness: 0.6, color: rgb(0, 0, 0) });
  }

  return await doc.save();
}

export async function gerarCarimboPngBytes(numero = null, rubricaImg = null) {
  const S = 480;
  const canvas = document.createElement("canvas");
  canvas.width = S;
  canvas.height = S;
  const ctx = canvas.getContext("2d");
  const tinta = "rgba(28, 38, 92, 0.88)";
  const caneta = "rgba(25, 55, 170, 0.90)";
  const cx = S / 2;
  const cy = S / 2;

  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate((-6 * Math.PI) / 180);
  ctx.translate(-cx, -cy);

  ctx.strokeStyle = tinta;
  ctx.lineWidth = S * 0.028;
  ctx.beginPath();
  ctx.arc(cx, cy, S * 0.455, 0, Math.PI * 2);
  ctx.stroke();

  const texto = "BATALHÃO CENTRAL DE MANUTENÇÃO E SUPRIMENTO";
  const rTxt = S * 0.365;
  ctx.fillStyle = tinta;
  ctx.font = `bold ${Math.round(S * 0.078)}px Arial, sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const chars = Array.from(texto);
  const widths = chars.map((ch) => ctx.measureText(ch).width * 1.04);
  const totalAng = widths.reduce((a, b) => a + b, 0) / rTxt;
  let ang = -Math.PI / 2 - totalAng / 2;
  chars.forEach((ch, i) => {
    const step = widths[i] / rTxt;
    const mid = ang + step / 2;
    ctx.save();
    ctx.translate(cx + rTxt * Math.cos(mid), cy + rTxt * Math.sin(mid));
    ctx.rotate(mid + Math.PI / 2);
    ctx.fillText(ch, 0, 0);
    ctx.restore();
    ang += step;
  });

  // Miolo: Fls. + linha + rubrica
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  ctx.font = `bold ${Math.round(S * 0.095)}px Arial, sans-serif`;
  const xFls = cx - S * 0.25;
  const y1 = cy - S * 0.02;
  ctx.fillText("Fls.", xFls, y1);
  ctx.lineWidth = S * 0.014;
  ctx.beginPath();
  ctx.moveTo(xFls + S * 0.15, y1 + S * 0.015);
  ctx.lineTo(cx + S * 0.27, y1 + S * 0.015);
  ctx.stroke();

  const y2 = cy + S * 0.2;
  ctx.beginPath();
  ctx.moveTo(cx - S * 0.25, y2);
  ctx.lineTo(cx + S * 0.27, y2);
  ctx.stroke();

  if (numero !== null && numero !== undefined) {
    ctx.fillStyle = caneta;
    ctx.textAlign = "center";
    ctx.font = `italic bold ${Math.round(S * 0.15)}px Georgia, serif`;
    ctx.fillText(String(numero).padStart(2, "0"), cx + S * 0.06, y1 - S * 0.005);
  }

  if (rubricaImg) {
    const srcW = rubricaImg.naturalWidth || rubricaImg.width || 0;
    const srcH = rubricaImg.naturalHeight || rubricaImg.height || 0;
    if (srcW > 0 && srcH > 0) {
      const maxH = S * 0.235;
      const maxW = S * 0.44;
      const ratio = Math.min(maxW / srcW, maxH / srcH);
      const rw = Math.max(1, Math.round(srcW * ratio));
      const rh = Math.max(1, Math.round(srcH * ratio));
      const rx = Math.round(cx + S * 0.01 - rw / 2);
      const ry = Math.round(y2 + S * 0.055 - rh);
      ctx.save();
      ctx.globalAlpha = 0.9;
      ctx.drawImage(rubricaImg, rx, ry, rw, rh);
      ctx.restore();
    }
  }

  ctx.restore();

  const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
  return new Uint8Array(await blob.arrayBuffer());
}

export function drawCarimboOnRotatedPage(page, pngImg) {
  const { degrees } = getPdfLib();
  const { width, height } = page.getSize();
  const rot = ((page.getRotation()?.angle || 0) % 360 + 360) % 360;
  const diam = 78;
  const mDir = 16;
  const mTopo = 14;

  if (rot === 90) {
    page.drawImage(pngImg, {
      x: mTopo + diam,
      y: height - mDir - diam,
      width: diam,
      height: diam,
      rotate: degrees(90),
    });
  } else if (rot === 180) {
    page.drawImage(pngImg, {
      x: mDir + diam,
      y: mTopo + diam,
      width: diam,
      height: diam,
      rotate: degrees(180),
    });
  } else if (rot === 270) {
    page.drawImage(pngImg, {
      x: width - mTopo - diam,
      y: mDir + diam,
      width: diam,
      height: diam,
      rotate: degrees(270),
    });
  } else {
    page.drawImage(pngImg, {
      x: width - mDir - diam,
      y: height - mTopo - diam,
      width: diam,
      height: diam,
    });
  }
}

function pecaTemConteudo(p) {
  if (!p) return false;
  if (p.bytes && p.bytes.byteLength > 0) return true;
  return Boolean(p.somenteContar && Number(p.qtdPaginas) > 0);
}

export async function montarProcessoPdf({
  capaBytes = null,
  pecas = [],
  incluirIndice = true,
  aplicarCarimbo = true,
  numerarCarimbo = true,
  rubricaImg = null,
  reservarFolhasRequisicao = 0,
  reservarFolhasNc = 0,
  reservarFolhasCertidoes = 0,
  reservarFolhasNe = 0,
  rotuloRequisicao = "Requisição",
  brasaoBytes = null,
  onProgress = () => {},
}) {
  const { PDFDocument } = getPdfLib();
  const outDoc = await PDFDocument.create();
  let temCapa = false;

  if (capaBytes) {
    onProgress("Inserindo Capa de Processo...");
    const cDoc = await PDFDocument.load(capaBytes, { ignoreEncryption: true });
    const [cPg] = await outDoc.copyPages(cDoc, [0]);
    outDoc.addPage(cPg);
    temCapa = true;
  }

  const itensIndice = [];
  const paginasCarimbar = []; // { pageIndex, folhaNum }
  let folhaAtual = 0;

  const rotReq = String(rotuloRequisicao || "Requisição").trim() || "Requisição";
  const rotulosReq = new Set(["Requisição", "Requisição de Reforço", "Requisição de Anulação", rotReq]);
  const rotulosNc = new Set(["Nota de crédito", "Notas de crédito"]);

  const reservaReqQtd = Math.max(0, Math.min(50, Number(reservarFolhasRequisicao) || 0));
  const reservaNcQtd = Math.max(0, Math.min(50, Number(reservarFolhasNc) || 0));
  const reservaCertQtd = Math.max(0, Math.min(50, Number(reservarFolhasCertidoes) || 0));
  const reservaNeQtd = Math.max(0, Math.min(50, Number(reservarFolhasNe) || 0));
  const temPecaRequisicao = pecas.some((p) => pecaTemConteudo(p) && rotulosReq.has(p.rotulo));
  const temPecaNc = pecas.some((p) => pecaTemConteudo(p) && rotulosNc.has(p.rotulo));
  const temPecaCertidoes = pecas.some((p) => pecaTemConteudo(p) && p.rotulo === "Certidões");
  const temPecaNe = pecas.some((p) => pecaTemConteudo(p) && p.rotulo === "Notas de Empenho");
  const temTermoAbertura = pecas.some((p) => pecaTemConteudo(p) && p.rotulo === "Termo de Abertura");
  let reservaReqAplicada = false;
  let reservaNcAplicada = false;
  let reservaCertAplicada = false;
  let reservaNeAplicada = false;

  const registrarNoIndice = (rotulo, qtd) => {
    const flIni = folhaAtual + 1;
    folhaAtual += qtd;
    const flFim = folhaAtual;
    const faixa =
      flIni === flFim
        ? String(flIni).padStart(2, "0")
        : `${String(flIni).padStart(2, "0")}–${String(flFim).padStart(2, "0")}`;

    if (itensIndice.length && itensIndice[itensIndice.length - 1].documento === rotulo) {
      const prev = itensIndice[itensIndice.length - 1];
      const startPart = prev.paginas.split("–")[0];
      prev.paginas = `${startPart}–${String(flFim).padStart(2, "0")}`;
    } else {
      itensIndice.push({
        ordem: itensIndice.length + 1,
        documento: rotulo,
        paginas: faixa,
      });
    }
  };

  const aplicarReservaRequisicao = () => {
    if (reservaReqAplicada || temPecaRequisicao || reservaReqQtd <= 0) return;
    reservaReqAplicada = true;
    registrarNoIndice(rotReq, reservaReqQtd);
  };

  const aplicarReservaNc = () => {
    if (reservaNcAplicada || temPecaNc || reservaNcQtd <= 0) return;
    reservaNcAplicada = true;
    registrarNoIndice("Nota de crédito", reservaNcQtd);
  };

  const aplicarReservaCertidoes = () => {
    if (reservaCertAplicada || temPecaCertidoes || reservaCertQtd <= 0) return;
    reservaCertAplicada = true;
    registrarNoIndice("Certidões", reservaCertQtd);
  };

  const aplicarReservaNe = () => {
    if (reservaNeAplicada || temPecaNe || reservaNeQtd <= 0) return;
    reservaNeAplicada = true;
    registrarNoIndice("Notas de Empenho", reservaNeQtd);
  };

  if (!temTermoAbertura) {
    aplicarReservaRequisicao();
  }

  for (let i = 0; i < pecas.length; i++) {
    const p = pecas[i];
    if (!pecaTemConteudo(p)) continue;

    if (p.rotulo !== "Termo de Abertura" && !rotulosReq.has(p.rotulo)) {
      aplicarReservaNc();
    }
    if (p.rotulo === "Notas de Empenho") {
      aplicarReservaCertidoes();
    }
    if (p.rotulo === "Termo de Encerramento") {
      aplicarReservaCertidoes();
      aplicarReservaNe();
    }

    if (p.somenteContar) {
      let qtd = Math.max(0, Math.floor(Number(p.qtdPaginas) || 0));
      if (qtd <= 0 && p.bytes && p.bytes.byteLength > 0) {
        onProgress(`Contando páginas (Etapa 1): ${p.rotulo}...`);
        const srcDoc = await PDFDocument.load(p.bytes, { ignoreEncryption: true });
        qtd = srcDoc.getPageCount();
      }
      if (qtd <= 0) continue;
      registrarNoIndice(p.rotulo, qtd);
    } else {
      onProgress(`Juntando peça ${i + 1}/${pecas.length}: ${p.rotulo}...`);
      const srcDoc = await PDFDocument.load(p.bytes, { ignoreEncryption: true });
      const indices = srcDoc.getPageIndices();
      if (!indices.length) continue;

      const copied = await outDoc.copyPages(srcDoc, indices);
      for (let k = 0; k < copied.length; k++) {
        const idxOut = outDoc.getPageCount();
        outDoc.addPage(copied[k]);
        if (!p.pularCarimbo) {
          paginasCarimbar.push({ pageIndex: idxOut, folhaNum: folhaAtual + 1 + k });
        }
      }
      registrarNoIndice(p.rotulo, copied.length);
    }

    if (p.rotulo === "Termo de Abertura") {
      aplicarReservaRequisicao();
    }
  }

  aplicarReservaNc();
  aplicarReservaCertidoes();
  aplicarReservaNe();

  if (aplicarCarimbo && paginasCarimbar.length) {
    const pages = outDoc.getPages();
    let carimboEmBranco = null;
    for (let i = 0; i < paginasCarimbar.length; i++) {
      const { pageIndex, folhaNum } = paginasCarimbar[i];
      if (numerarCarimbo) {
        onProgress(`Aplicando carimbo digital (Fl. ${String(folhaNum).padStart(2, "0")}/${String(folhaAtual).padStart(2, "0")})...`);
        const carimboPng = await gerarCarimboPngBytes(folhaNum, rubricaImg);
        const imgEmbed = await outDoc.embedPng(carimboPng);
        drawCarimboOnRotatedPage(pages[pageIndex], imgEmbed);
      } else {
        onProgress(`Aplicando carimbo digital em branco (${i + 1}/${paginasCarimbar.length})...`);
        if (!carimboEmBranco) {
          const carimboPng = await gerarCarimboPngBytes(null, rubricaImg);
          carimboEmBranco = await outDoc.embedPng(carimboPng);
        }
        drawCarimboOnRotatedPage(pages[pageIndex], carimboEmBranco);
      }
    }
  }

  if (incluirIndice && itensIndice.length) {
    onProgress("Gerando folha de Índice com numeração real...");
    const idxBytes = await gerarIndicePdf(itensIndice, brasaoBytes);
    const idxDoc = await PDFDocument.load(idxBytes);
    const [idxPg] = await outDoc.copyPages(idxDoc, [0]);
    const pos = temCapa ? 1 : 0;
    if (pos >= outDoc.getPageCount()) {
      outDoc.addPage(idxPg);
    } else {
      outDoc.insertPage(pos, idxPg);
    }
  }

  if (outDoc.getPageCount() === 0) {
    throw new Error("Nenhuma página selecionada para gerar o PDF.");
  }

  onProgress("Finalizando PDF do processo...");
  const finalBytes = await outDoc.save();
  return {
    bytes: finalBytes,
    totalPaginas: outDoc.getPageCount(),
    totalFolhas: folhaAtual,
    itensIndice,
  };
}
