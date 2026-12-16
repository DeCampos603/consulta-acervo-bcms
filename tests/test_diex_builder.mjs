import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const require = createRequire(import.meta.url);
globalThis.PDFLib = require(path.join(ROOT, "site", "js", "vendor", "pdf-lib.min.js"));

const diexMod = await import("../site/js/diex-builder.js");
const brasaoPath = path.join(ROOT, "site", "assets", "brasao_armas.png");
const brasaoBytes = fs.existsSync(brasaoPath) ? new Uint8Array(fs.readFileSync(brasaoPath)) : null;

const ncByChave = new Map([
  [
    "2026NC000099",
    [
      {
        chave: "2026NC000099",
        ug_emitente: "160504",
        ug: "160329",
        pi: "FCA157XDECO",
        nd: "339039",
        ptres: "232144",
        ugr: "160301",
        fonte: "1000000000",
      },
    ],
  ],
]);

// 1. Guarda LGPD: NE de CPF deve ser bloqueada
assert.throws(
  () =>
    diexMod.inferirDadosDiexDasNes(
      [{ id: "160329:2026NE000999", chave: "2026NE000999", sigilo_lgpd: true, favorecido_tipo: "CPF" }],
      ncByChave
    ),
  /LGPD/
);

// 2. Inferência TG-only + enriquecimento via NC vinculada + cálculo em centavos exatos
const neTg = {
  id: "160329:2026NE000330",
  chave: "2026NE000330",
  ug: "160329",
  ano: 2026,
  data_emissao: "23/10/2026",
  data_iso: "2026-10-23",
  data_requisicao_iso: "2026-10-23",
  favorecido_tipo: "CNPJ",
  favorecido_doc: "21.219.926/0001-42",
  favorecido_nome: "TRIANGULO CONSTRUTORA E SERVICOS LTDA",
  valor_atual_c: 49999922,
  valor_incluido_c: 49999922,
  valor_reforcado_c: 0,
  valor_anulado_c: 0,
  pi: "FCA157XDECO",
  nd: "339039",
  ptres: "",
  ugr: "",
  fonte: "",
  nc_vinculada: "2026NC000099",
  tipo_empenho: "Global",
  descricao: "339039 05 CONTRATACAO DE SV DE MNT DE BENS IMOVEIS CONFORME DIEX 115 CIA MNT UGP 90002/2026 160301 2026NC000099",
  diex_numero: "115",
  diex_origem: "CIA MNT",
  tem_pdf: false,
  itens: [],
};

const reqDados = diexMod.inferirDadosDiexDasNes([neTg], ncByChave, {
  modoAssinatura: "DIGITAL", // legado deve ser ignorado — Acervo é 100% assinatura física
  requisitante: { posto: "Cap", nome: "SILVA", funcao: "Chefe da Seção de Manutenção (COSM)" },
  pca: { consta: true, classe: "5419 - Serviços de Manutenção", contratacao: "160329-15/2026" },
});
assert.equal(reqDados.cabecalho.modoAssinatura, "FISICA");
assert.equal(reqDados.tipo, "REQUISICAO");
assert.equal(reqDados.objeto, "SERVICO");
assert.equal(reqDados.fonte.emitente, "160504");
assert.equal(reqDados.fonte.ptres, "232144");
assert.equal(reqDados.fonte.ugr, "160301");
assert.equal(reqDados.semItensTg, true);
assert.equal(reqDados.licitacao.numero, "90002/2026");

const valReq = diexMod.validarDadosDiex(reqDados);
assert.equal(valReq.ok, true, `Erros inesperados na requisição: ${valReq.erros.join("; ")}`);
assert.equal(valReq.totalC, 49999922);

// 3. Prefill Hash URL para o Site de Requisições
const prefillUrl = diexMod.montarUrlSiteRequisicoes("https://requisicoes-bcms-4erwnv4hgq-rj.a.run.app/", reqDados);
assert.ok(prefillUrl.startsWith("https://requisicoes-bcms-4erwnv4hgq-rj.a.run.app/#prefill="));
const decodedPrefill = JSON.parse(
  Buffer.from(prefillUrl.split("#prefill=")[1].replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8")
);
assert.equal(decodedPrefill.tipo, "requisicao");
assert.equal(decodedPrefill.estado.fonte.nc, "2026NC000099");

// 4. Reforço com itens longos (força paginação e verifica cálculo)
const refDados = diexMod.inferirDadosDiexDasNes(
  [{ ...neTg, valor_reforcado_c: 500000 }],
  ncByChave,
  { requisitante: { posto: "Cap", nome: "SILVA", funcao: "Chefe da Seção de Manutenção (COSM)" } }
);
assert.equal(refDados.tipo, "REFORCO");
refDados.cabecalho.nup = "64619.004672/2026-56";
refDados.itensReforco = Array.from({ length: 14 }, (_, idx) => ({
  item: String(idx + 1),
  si: "05",
  descricao: `Serviço técnico de manutenção predial corretiva e preventiva item ${idx + 1} com detalhamento técnico extenso para validar quebra automática de página e cabeçalho repetido no PDF oficial do BCMS.`,
  und: "SV",
  qtde: 2,
  valorUnitC: 15000,
  totalC: 30000,
}));
const valRef = diexMod.validarDadosDiex(refDados);
assert.equal(valRef.ok, true, `Erros no reforço: ${valRef.erros.join("; ")}`);
assert.equal(valRef.totalC, 420000);

// 5. Anulação com trava anti-anulação de saldo liquidado
const anuDados = diexMod.inferirDadosDiexDasNes(
  [{ ...neTg, valor_atual_c: 100000, valor_anulado_c: 100000, situacao: "TOTALMENTE_ANULADA" }],
  ncByChave,
  { requisitante: { posto: "Cap", nome: "SILVA", funcao: "Chefe da Seção de Manutenção (COSM)" } }
);
assert.equal(anuDados.tipo, "ANULACAO");
anuDados.empenhosAnulacao[0].tipo = "PARCIAL";
anuDados.empenhosAnulacao[0].liquidadoC = 60000;
anuDados.empenhosAnulacao[0].valorAnularC = 50000; // 500 > (1000 - 600)
anuDados.consultouSiafi = false;
const valAnuErro = diexMod.validarDadosDiex(anuDados);
assert.equal(valAnuErro.ok, false);
assert.ok(valAnuErro.erros.some((e) => e.includes("supera o saldo a liquidar")));
assert.ok(valAnuErro.erros.some((e) => e.includes("SIAFI")));

anuDados.empenhosAnulacao[0].valorAnularC = 40000;
anuDados.consultouSiafi = true;
const valAnuOk = diexMod.validarDadosDiex(anuDados);
assert.equal(valAnuOk.ok, true, `Erros na anulação: ${valAnuOk.erros.join("; ")}`);
assert.equal(valAnuOk.totalC, 40000);

// 6. Geração dos 3 PDFs reais em disco (se DIEX_OUT_DIR estiver definido)
const outDir = process.env.DIEX_OUT_DIR;
const pdfReq = await diexMod.gerarDiexPdf(reqDados, brasaoBytes, { aplicarCarimbo: false });
const pdfRef = await diexMod.gerarDiexPdf(refDados, brasaoBytes, { aplicarCarimbo: false });
const pdfAnu = await diexMod.gerarDiexPdf(anuDados, brasaoBytes, { aplicarCarimbo: false });

for (const [nome, bytes] of [
  ["diex_req.pdf", pdfReq],
  ["diex_ref.pdf", pdfRef],
  ["diex_anu.pdf", pdfAnu],
]) {
  assert.ok(bytes.byteLength > 2000, `${nome} muito pequeno`);
  assert.equal(Buffer.from(bytes.subarray(0, 5)).toString("ascii"), "%PDF-");
  if (outDir) {
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, nome), bytes);
  }
}
console.log("NODE DIEX AUDIT OK:", {
  reqBytes: pdfReq.byteLength,
  refBytes: pdfRef.byteLength,
  anuBytes: pdfAnu.byteLength,
});
