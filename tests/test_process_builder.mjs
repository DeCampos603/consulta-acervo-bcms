import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const require = createRequire(import.meta.url);
globalThis.PDFLib = require(path.join(ROOT, "site", "js", "vendor", "pdf-lib.min.js"));

const pb = await import("../site/js/process-builder.js");
const brasaoPath = path.join(ROOT, "site", "assets", "brasao_armas.png");
const brasaoBytes = fs.existsSync(brasaoPath) ? new Uint8Array(fs.readFileSync(brasaoPath)) : null;

async function criarPdfSimples(rotulo, qtdPaginas = 1) {
  const { PDFDocument, StandardFonts } = globalThis.PDFLib;
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < qtdPaginas; i++) {
    const pg = doc.addPage([595, 842]);
    pg.drawText(`${rotulo} - pag ${i + 1}`, { x: 72, y: 740, size: 12, font });
  }
  return await doc.save();
}

const capaBytes = await pb.gerarCapaPdf(
  { ug: "160329", numerosNe: [330], objeto: "CONTRATACAO DE SERVICOS" },
  brasaoBytes
);
const taBytes = await pb.gerarTermoAberturaPdf(
  { dataRequisicaoIso: "2026-10-23" },
  brasaoBytes,
  { aplicarCarimbo: false }
);
const reqBytes = await criarPdfSimples("REQUISICAO", 2);
const ncBytes = await criarPdfSimples("NOTA DE CREDITO", 1);
const certBytes = await criarPdfSimples("CERTIDOES", 2);
const neBytes = await criarPdfSimples("NOTA DE EMPENHO", 2);
const teBytes = await pb.gerarTermoEncerramentoPdf(
  { dataAssinaturaOdIso: "2026-11-05" },
  brasaoBytes,
  { aplicarCarimbo: false }
);

// 1. Processo Completo SEM imprimir a NE (reservando 2 folhas no Índice)
const resCompletoSemNe = await pb.montarProcessoPdf({
  capaBytes,
  pecas: [
    { rotulo: "Termo de Abertura", bytes: taBytes },
    { rotulo: "Requisição", bytes: reqBytes },
    { rotulo: "Nota de crédito", bytes: ncBytes },
    { rotulo: "Certidões", bytes: certBytes },
    { rotulo: "Termo de Encerramento", bytes: teBytes },
  ],
  incluirIndice: true,
  aplicarCarimbo: false,
  reservarFolhasNe: 2,
  brasaoBytes,
});

assert.equal(resCompletoSemNe.totalFolhas, 9);
// Capa (1) + Índice (1) + TA (1) + Req (2) + NC (1) + Cert (2) + TE (1) = 9 págs (sem págs em branco da NE)
assert.equal(resCompletoSemNe.totalPaginas, 9);
assert.deepEqual(resCompletoSemNe.itensIndice, [
  { ordem: 1, documento: "Termo de Abertura", paginas: "01" },
  { ordem: 2, documento: "Requisição", paginas: "02–03" },
  { ordem: 3, documento: "Nota de crédito", paginas: "04" },
  { ordem: 4, documento: "Certidões", paginas: "05–06" },
  { ordem: 5, documento: "Notas de Empenho", paginas: "07–08" },
  { ordem: 6, documento: "Termo de Encerramento", paginas: "09" },
]);

// 2. Etapa 2 (Fechamento): imprime APENAS Índice + NE (2 págs) + Termo de Encerramento,
// contando as peças da Etapa 1 (TA, Req reservada 2 fls, NC, Certidões) sem reimprimir!
const resEtapa2ComNe = await pb.montarProcessoPdf({
  capaBytes: null,
  pecas: [
    { rotulo: "Termo de Abertura", somenteContar: true, qtdPaginas: 1 },
    { rotulo: "Nota de crédito", bytes: ncBytes, somenteContar: true },
    { rotulo: "Certidões", bytes: certBytes, somenteContar: true },
    { rotulo: "Notas de Empenho", bytes: neBytes },
    { rotulo: "Termo de Encerramento", bytes: teBytes },
  ],
  incluirIndice: true,
  aplicarCarimbo: false,
  reservarFolhasRequisicao: 2,
  reservarFolhasNe: 3, // ignorado pois NE em PDF foi incluída
  brasaoBytes,
});

assert.equal(resEtapa2ComNe.totalFolhas, 9);
// Índice (1) + NE (2) + TE (1) = 4 páginas para imprimir!
assert.equal(resEtapa2ComNe.totalPaginas, 4);
assert.deepEqual(resEtapa2ComNe.itensIndice, [
  { ordem: 1, documento: "Termo de Abertura", paginas: "01" },
  { ordem: 2, documento: "Requisição", paginas: "02–03" },
  { ordem: 3, documento: "Nota de crédito", paginas: "04" },
  { ordem: 4, documento: "Certidões", paginas: "05–06" },
  { ordem: 5, documento: "Notas de Empenho", paginas: "07–08" },
  { ordem: 6, documento: "Termo de Encerramento", paginas: "09" },
]);

// 3. Etapa 2 (Fechamento) SEM imprimir a NE (NE já impressa em papel com 3 folhas):
// imprime APENAS Índice (1) + Termo de Encerramento (1) = 2 páginas!
const resEtapa2SemNe = await pb.montarProcessoPdf({
  capaBytes: null,
  pecas: [
    { rotulo: "Termo de Abertura", somenteContar: true, qtdPaginas: 1 },
    { rotulo: "Requisição", bytes: reqBytes, somenteContar: true },
    { rotulo: "Nota de crédito", bytes: ncBytes, somenteContar: true },
    { rotulo: "Certidões", bytes: certBytes, somenteContar: true },
    { rotulo: "Termo de Encerramento", bytes: teBytes },
  ],
  incluirIndice: true,
  aplicarCarimbo: false,
  reservarFolhasNe: 3,
  brasaoBytes,
});

assert.equal(resEtapa2SemNe.totalFolhas, 10);
assert.equal(resEtapa2SemNe.totalPaginas, 2); // Índice + Termo de Encerramento
assert.deepEqual(resEtapa2SemNe.itensIndice, [
  { ordem: 1, documento: "Termo de Abertura", paginas: "01" },
  { ordem: 2, documento: "Requisição", paginas: "02–03" },
  { ordem: 3, documento: "Nota de crédito", paginas: "04" },
  { ordem: 4, documento: "Certidões", paginas: "05–06" },
  { ordem: 5, documento: "Notas de Empenho", paginas: "07–09" },
  { ordem: 6, documento: "Termo de Encerramento", paginas: "10" },
]);

// 4. Índice avulso (todas as peças somenteContar=true + reserva da NE) -> 1 página
const resSoIndice = await pb.montarProcessoPdf({
  capaBytes: null,
  pecas: [
    { rotulo: "Termo de Abertura", somenteContar: true, qtdPaginas: 1 },
    { rotulo: "Nota de crédito", bytes: ncBytes, somenteContar: true },
    { rotulo: "Termo de Encerramento", somenteContar: true, qtdPaginas: 1 },
  ],
  incluirIndice: true,
  aplicarCarimbo: false,
  reservarFolhasRequisicao: 1,
  reservarFolhasNe: 2,
  brasaoBytes,
});

assert.equal(resSoIndice.totalFolhas, 6);
assert.equal(resSoIndice.totalPaginas, 1);
assert.deepEqual(resSoIndice.itensIndice, [
  { ordem: 1, documento: "Termo de Abertura", paginas: "01" },
  { ordem: 2, documento: "Requisição", paginas: "02" },
  { ordem: 3, documento: "Nota de crédito", paginas: "03" },
  { ordem: 4, documento: "Notas de Empenho", paginas: "04–05" },
  { ordem: 5, documento: "Termo de Encerramento", paginas: "06" },
]);

// 5. Processo de Reforço com Requisição física (2 fls) + Certidões já impressas (4 fls) reservadas no Índice
const resReforcoReservas = await pb.montarProcessoPdf({
  capaBytes,
  pecas: [
    { rotulo: "Termo de Abertura", bytes: taBytes },
    { rotulo: "Nota de crédito", bytes: ncBytes },
    { rotulo: "Notas de Empenho", bytes: neBytes },
    { rotulo: "Termo de Encerramento", bytes: teBytes },
  ],
  incluirIndice: true,
  aplicarCarimbo: false,
  reservarFolhasRequisicao: 2,
  reservarFolhasCertidoes: 4,
  rotuloRequisicao: "Requisição de Reforço",
  brasaoBytes,
});

assert.equal(resReforcoReservas.totalFolhas, 11);
// Capa (1) + Índice (1) + TA (1) + NC (1) + NE (2) + TE (1) = 7 págs reais (sem páginas em branco)
assert.equal(resReforcoReservas.totalPaginas, 7);
assert.deepEqual(resReforcoReservas.itensIndice, [
  { ordem: 1, documento: "Termo de Abertura", paginas: "01" },
  { ordem: 2, documento: "Requisição de Reforço", paginas: "02–03" },
  { ordem: 3, documento: "Nota de crédito", paginas: "04" },
  { ordem: 4, documento: "Certidões", paginas: "05–08" },
  { ordem: 5, documento: "Notas de Empenho", paginas: "09–10" },
  { ordem: 6, documento: "Termo de Encerramento", paginas: "11" },
]);

// 6. Processo de Anulação (sem Certidões) com Requisição física (1 fl) + NE com anulação (2 págs)
const resAnulacao = await pb.montarProcessoPdf({
  capaBytes,
  pecas: [
    { rotulo: "Termo de Abertura", bytes: taBytes },
    { rotulo: "Notas de Empenho", bytes: neBytes },
    { rotulo: "Termo de Encerramento", bytes: teBytes },
  ],
  incluirIndice: true,
  aplicarCarimbo: false,
  reservarFolhasRequisicao: 1,
  reservarFolhasCertidoes: 0,
  rotuloRequisicao: "Requisição de Anulação",
  brasaoBytes,
});

assert.equal(resAnulacao.totalFolhas, 5);
assert.equal(resAnulacao.totalPaginas, 6); // Capa + Índice + TA + NE (2) + TE
assert.deepEqual(resAnulacao.itensIndice, [
  { ordem: 1, documento: "Termo de Abertura", paginas: "01" },
  { ordem: 2, documento: "Requisição de Anulação", paginas: "02" },
  { ordem: 3, documento: "Notas de Empenho", paginas: "03–04" },
  { ordem: 4, documento: "Termo de Encerramento", paginas: "05" },
]);

// 7. Cronologia em Reforço/Anulação não avisa sobre emissão inicial da NE, mas bloqueia OD < Req
const cronRef = pb.validarCronologiaDatas({
  dataRequisicaoIso: "2026-11-20",
  datasEmissaoIso: ["2026-10-23"],
  dataAssinaturaOdIso: "2026-11-25",
  ignorarComparacaoEmissao: true,
});
assert.equal(cronRef.erros.length, 0);
assert.equal(cronRef.avisos.length, 0);

const cronRefErr = pb.validarCronologiaDatas({
  dataRequisicaoIso: "2026-11-20",
  datasEmissaoIso: ["2026-10-23"],
  dataAssinaturaOdIso: "2026-11-18",
  ignorarComparacaoEmissao: true,
});
assert.equal(cronRefErr.erros.length, 1);

// 8. Múltiplas NCs em PDF (2 NCs = 3 págs agrupadas em uma linha no Índice) + Certidões reservadas
const ncBytes2 = await criarPdfSimples("NOTA DE CREDITO 2", 2);
const resMultiNc = await pb.montarProcessoPdf({
  capaBytes,
  pecas: [
    { rotulo: "Termo de Abertura", bytes: taBytes },
    { rotulo: "Nota de crédito", bytes: ncBytes },
    { rotulo: "Nota de crédito", bytes: ncBytes2 },
    { rotulo: "Notas de Empenho", bytes: neBytes },
    { rotulo: "Termo de Encerramento", bytes: teBytes },
  ],
  incluirIndice: true,
  aplicarCarimbo: false,
  reservarFolhasRequisicao: 2,
  reservarFolhasNc: 9, // ignorado pois há PDFs de NC incluídos
  reservarFolhasCertidoes: 3,
  brasaoBytes,
});
assert.equal(resMultiNc.totalFolhas, 12);
assert.equal(resMultiNc.totalPaginas, 9); // Capa + Índice + TA(1) + NC1(1) + NC2(2) + NE(2) + TE(1)
assert.deepEqual(resMultiNc.itensIndice, [
  { ordem: 1, documento: "Termo de Abertura", paginas: "01" },
  { ordem: 2, documento: "Requisição", paginas: "02–03" },
  { ordem: 3, documento: "Nota de crédito", paginas: "04–06" },
  { ordem: 4, documento: "Certidões", paginas: "07–09" },
  { ordem: 5, documento: "Notas de Empenho", paginas: "10–11" },
  { ordem: 6, documento: "Termo de Encerramento", paginas: "12" },
]);

// 9. Processo com Requisição (2 fls) + 2 NCs físicas (3 fls) + Certidões físicas (4 fls) reservadas
const resReservaNc = await pb.montarProcessoPdf({
  capaBytes,
  pecas: [
    { rotulo: "Termo de Abertura", bytes: taBytes },
    { rotulo: "Notas de Empenho", bytes: neBytes },
    { rotulo: "Termo de Encerramento", bytes: teBytes },
  ],
  incluirIndice: true,
  aplicarCarimbo: false,
  reservarFolhasRequisicao: 2,
  reservarFolhasNc: 3,
  reservarFolhasCertidoes: 4,
  brasaoBytes,
});
assert.equal(resReservaNc.totalFolhas, 13);
assert.equal(resReservaNc.totalPaginas, 6); // Capa + Índice + TA(1) + NE(2) + TE(1)
assert.deepEqual(resReservaNc.itensIndice, [
  { ordem: 1, documento: "Termo de Abertura", paginas: "01" },
  { ordem: 2, documento: "Requisição", paginas: "02–03" },
  { ordem: 3, documento: "Nota de crédito", paginas: "04–06" },
  { ordem: 4, documento: "Certidões", paginas: "07–10" },
  { ordem: 5, documento: "Notas de Empenho", paginas: "11–12" },
  { ordem: 6, documento: "Termo de Encerramento", paginas: "13" },
]);

const outDir = process.env.PROC_OUT_DIR;
if (outDir) {
  fs.writeFileSync(path.join(outDir, "etapa2_sem_ne.pdf"), resEtapa2SemNe.bytes);
  fs.writeFileSync(path.join(outDir, "etapa2_com_ne.pdf"), resEtapa2ComNe.bytes);
  fs.writeFileSync(path.join(outDir, "reforco_reservas.pdf"), resReforcoReservas.bytes);
  fs.writeFileSync(path.join(outDir, "anulacao_sem_certs.pdf"), resAnulacao.bytes);
}

console.log("OK test_process_builder.mjs (9 cenários validados)");
