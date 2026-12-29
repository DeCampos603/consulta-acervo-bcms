# -*- coding: utf-8 -*-
"""Testes do Montador de Processos, TG, Certidões, Data do OD e Endpoints Locais."""

from __future__ import annotations

import base64
import json
import sys
import threading
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

import openpyxl
import pymupdf
import pytest

PROJETO = Path(__file__).resolve().parent.parent
SCRIPTS = PROJETO / "scripts"
ACERVO_2026 = PROJETO.parent / "Acervo-Empenhos-BCMS-2026"
REQ_PROJETO = PROJETO.parent / "Requisicoes-Empenho-BCMS"

if str(SCRIPTS) not in sys.path:
    sys.path.insert(0, str(SCRIPTS))
if str(REQ_PROJETO) not in sys.path:
    sys.path.insert(0, str(REQ_PROJETO))

import gerar_banco_consulta as gbc  # noqa: E402
import montador_processo as mp  # noqa: E402
import servidor_local as srv  # noqa: E402
from planilha_tg import cabecalho  # noqa: E402


def _pdf_simples(texto: str, paginas: int = 1) -> bytes:
    doc = pymupdf.open()
    for i in range(paginas):
        pg = doc.new_page(width=595, height=842)
        pg.insert_text((72, 100), f"{texto} - pag {i + 1}")
    raw = doc.tobytes()
    doc.close()
    return raw


def test_parsers_diex_e_data_requisicao():
    info = gbc.extrair_requisicao_info(
        "339039 05 CONTRATACAO DE SV DE MNT PREDIAL CONFORME DIEX 115 CIA MNT 23 OUT 26 PREGAO UGP 90002/2026 160301 2026NC417912",
        ug="160329",
    )
    assert info["diex_numero"] == "115"
    assert info["data_requisicao_iso"] == "2026-10-23"
    assert info["data_requisicao_br"] == "23/10/2026"
    assert info["diex_chave"] == "160329|DIEX:115|CIAMNT"
    assert "CONTRATACAO DE SV DE MNT PREDIAL" in info["objeto_sugerido"]

    info2 = gbc.extrair_requisicao_info(
        "339030 - 04 - AQS CONFORME DIEX REQUISITORIO Nº 12 - APROV/CCAP/CMDO DE 23/02/2026 - 2026NC401536",
        ug="160329",
    )
    assert info2["diex_numero"] == "12"
    assert info2["data_requisicao_iso"] == "2026-02-23"


def test_certidoes_avaliacao_data_exata_e_divergente():
    certs = [
        {
            "tipo_codigo": "consultarSituacaoFornecedor",
            "tipo_rotulo": "SICAF - Situação",
            "data_emissao_iso": "2026-12-01",
            "data_emissao": "01/12/2026",
            "situacao": "REGULAR",
            "alertas": [],
        },
        {
            "tipo_codigo": "ConsultaConsolidada",
            "tipo_rotulo": "TCU - Consulta consolidada",
            "data_emissao_iso": "2026-12-01",
            "data_emissao": "01/12/2026",
            "situacao": "REGULAR",
            "alertas": [],
        },
    ]
    res_ok, _ = gbc.avaliar_certidoes_para_ne(certs, "2026-12-01")
    assert res_ok["status"] == "CONFORME_DATA_EXATA"
    assert res_ok["qtd_data_exata"] == 2

    res_div, _ = gbc.avaliar_certidoes_para_ne(certs, "2026-12-03")
    assert res_div["status"] == "DATA_DIVERGENTE"
    assert res_div["menor_delta_dias"] == -2

    certs_irreg = certs + [
        {
            "tipo_codigo": "CertidaoCNJ",
            "tipo_rotulo": "CNJ - Improbidade",
            "data_emissao_iso": "2026-12-01",
            "data_emissao": "01/12/2026",
            "situacao": "IRREGULAR",
            "alertas": ["CNJ Improbidade: CONSTA registro"],
        }
    ]
    res_bad, _ = gbc.avaliar_certidoes_para_ne(certs_irreg, "2026-12-01")
    assert res_bad["status"] == "IRREGULAR"


def test_montador_processo_capa_termos_indice_e_carimbo():
    assert mp.data_por_extenso_abertura("2026-10-01") == "Ao primeiro dia do mês de outubro de 2026"
    assert mp.data_por_extenso_abertura("2026-10-23") == "Aos vinte e três dias do mês de outubro de 2026"
    assert mp.formatar_codigo_capa("160329", [330, 331]) == "NE 330 331 (160329)"

    capa = mp.gerar_capa_pdf("160329", [330, 331], "CONTRATAÇÃO DE MANUTENÇÃO PREDIAL")
    abert = mp.gerar_termo_abertura_pdf("2026-10-23")
    enc = mp.gerar_termo_encerramento_pdf("2026-11-05")
    cert = _pdf_simples("CERTIDAO SICAF", paginas=2)
    ne_pdf = _pdf_simples("NOTA DE EMPENHO 330", paginas=2)

    # Sem carimbo
    res_sem = mp.montar_processo_completo(
        capa_bytes=capa,
        pecas=[
            mp.PecaMontagem("Termo de Abertura", abert),
            mp.PecaMontagem("Certidões", cert),
            mp.PecaMontagem("Notas de Empenho", ne_pdf),
            mp.PecaMontagem("Termo de Encerramento", enc),
        ],
        incluir_indice=True,
        aplicar_carimbo=False,
    )
    # 1 capa + 1 indice + (1 abertura + 2 cert + 2 ne + 1 encerramento) = 8 páginas, 6 folhas numeradas
    assert res_sem["total_paginas"] == 8
    assert res_sem["total_folhas"] == 6
    assert res_sem["indice"] == [
        {"ordem": 1, "documento": "Termo de Abertura", "paginas": "01"},
        {"ordem": 2, "documento": "Certidões", "paginas": "02–03"},
        {"ordem": 3, "documento": "Notas de Empenho", "paginas": "04–05"},
        {"ordem": 4, "documento": "Termo de Encerramento", "paginas": "06"},
    ]

    # Com carimbo
    res_com = mp.montar_processo_completo(
        capa_bytes=capa,
        pecas=[mp.PecaMontagem("Termo de Abertura", abert), mp.PecaMontagem("Notas de Empenho", ne_pdf)],
        incluir_indice=True,
        aplicar_carimbo=True,
    )
    doc = pymupdf.open(stream=res_com["pdf_bytes"], filetype="pdf")
    assert len(doc) == 5  # Capa + Índice + 1 + 2
    assert "CAPA DE PROCESSO" in doc[0].get_text().replace("\xa0", " ")
    assert "ÍNDICE" in doc[1].get_text().replace("\xa0", " ")
    assert len(doc[2].get_images()) >= 1  # Carimbo inserido na Fl. 01
    doc.close()


def test_leitor_ne_real_data_assinatura_od():
    emp_dir = ACERVO_2026 / "Empenhos" / "160329"
    pdfs = sorted(emp_dir.glob("*.pdf"))
    if not pdfs:
        pytest.skip("Sem PDFs reais em Empenhos/160329")
    from app.leitor_ne import ler_ne
    r = ler_ne(pdfs[-1])
    assert r.get("ordenador")
    assert r.get("data_assinatura_od")


def test_tg_xlsx_pendente_sem_pdf(tmp_path: Path):
    # Monta pasta de acervo sintética com EMPENHO.xlsx contendo NE PENDENTE sem PDF
    wb = openpyxl.Workbook()
    ws = wb.active
    for linha in cabecalho("antigo"):
        ws.append(linha)
    ws.append([
        "160329", "BCMS", "23/10/2026", "COMPRASNET", "160329000012026NE000330",
        "21219926000142", "CONSTRUTORA TESTE LTDA", 5000.0, "339039", "SERVICOS",
        "I3DAFUNADOM", "ADM", 1, "Item 1", 2026, 5000.0, 5000.0, "INCLUSAO",
        5, "GLOBAL", "339039 05 SERVICO CONFORME DIEX 115 CIA MNT 23 OUT 26 2026NC417912",
        "NA", "PENDENTE",
    ])
    wb.save(tmp_path / "EMPENHO.xlsx")
    req_d = tmp_path / "req_dados"
    req_d.mkdir()
    banco = gbc.gerar_banco(
        acervo_dir=tmp_path,
        req_dados_dir=req_d,
        dash_json_path=tmp_path / "dash_missing.json",
        saida_path=tmp_path / "banco.json",
        copiar_ncs=False,
        copiar_certidoes=False,
        exercicio=2026,
        usar_tg_online=False,
    )
    assert len(banco["empenhos"]) == 1
    ne = banco["empenhos"][0]
    assert ne["status_assinatura"] == "PENDENTE_ASSINATURA"
    assert ne["diex_numero"] == "115"
    assert ne["data_requisicao_iso"] == "2026-10-23"
    assert ne["valor_atual_c"] == 500000


def test_servidor_local_upload_certidao_e_salvar_processo(tmp_path: Path):
    acervo = tmp_path / "Acervo-Empenhos-BCMS-2026"
    acervo.mkdir()
    (acervo / "banco_consulta_bcms.json").write_text(
        json.dumps({"meta": {"chaves_restritas_lgpd": []}, "empenhos": [], "creditos": []}),
        encoding="utf-8",
    )
    pdf_bytes = _pdf_simples("Situação do Fornecedor: Credenciado CNPJ 12.345.678/0001-95 Emitido em: 01/12/2026")
    b64 = base64.b64encode(pdf_bytes).decode("ascii")

    server = srv.criar_servidor(host="127.0.0.1", port=0, acervo_dir=acervo)
    port = server.server_address[1]
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    t = threading.Thread(target=server.serve_forever, daemon=True)
    t.start()
    try:
        # 1. Upload certidão
        req = urllib.request.Request(
            f"http://127.0.0.1:{port}/api/local/certidoes/upload",
            data=json.dumps({
                "cnpj": "12345678000195",
                "razao_social": "EMPRESA TESTE LTDA",
                "filename": "consultarSituacaoFornecedor_12345678000195_2026-12-01.pdf",
                "data_base64": b64,
            }).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with opener.open(req, timeout=10) as resp:
            res = json.loads(resp.read().decode("utf-8"))
        assert res["ok"] is True
        assert (acervo / res["certidao"]["caminho_relativo"]).is_file()

        # 2. Acesso via /api/local/pdf deve funcionar
        rel_q = urllib.parse.quote(res["certidao"]["caminho_relativo"])
        with opener.open(f"http://127.0.0.1:{port}/api/local/pdf?path={rel_q}", timeout=10) as resp_pdf:
            assert resp_pdf.read().startswith(b"%PDF-")

        # 3. Salvar processo montado (duas vezes -> não sobrescreve)
        for idx_save in (1, 2):
            req_p = urllib.request.Request(
                f"http://127.0.0.1:{port}/api/local/processo/salvar",
                data=json.dumps({
                    "filename": "NE_330 (160) - 2026_COMPLETO.pdf",
                    "data_base64": b64,
                }).encode("utf-8"),
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with opener.open(req_p, timeout=10) as resp_p:
                res_p = json.loads(resp_p.read().decode("utf-8"))
            assert res_p["ok"] is True
            if idx_save == 2:
                assert "_v2.pdf" in res_p["nome_arquivo"]

        # 4. Arquivo sem %PDF- deve dar 400
        req_not_pdf = urllib.request.Request(
            f"http://127.0.0.1:{port}/api/local/processo/salvar",
            data=json.dumps({"filename": "hack.pdf", "data_base64": base64.b64encode(b"NOTPDF").decode("ascii")}).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with pytest.raises(urllib.error.HTTPError) as exc:
            opener.open(req_not_pdf, timeout=10)
        assert exc.value.code == 400
    finally:
        server.shutdown()
        server.server_close()


def test_sincronizar_ncs_filtra_por_exercicio(tmp_path: Path):
    req_d = tmp_path / "req_dados"
    (req_d / "nc" / "160329").mkdir(parents=True)
    (req_d / "nc" / "160329" / "NC_160073_2026NC000001_v000_20260101000000.pdf").write_bytes(b"%PDF-1.4")
    (req_d / "nc" / "160329" / "NC_160073_2027NC000001_v000_20270101000000.pdf").write_bytes(b"%PDF-1.4")
    acervo27 = tmp_path / "Acervo-Empenhos-BCMS-2027"
    acervo27.mkdir()

    cop = gbc.sincronizar_ncs_faltantes(acervo27, req_d, exercicio=2027)
    assert cop == 1
    assert not (acervo27 / "Notas de Crédito" / "160329" / "NC_160073_2026NC000001_v000_20260101000000.pdf").exists()
    assert (acervo27 / "Notas de Crédito" / "160329" / "NC_160073_2027NC000001_v000_20270101000000.pdf").is_file()


def test_capa_muitas_nes_nao_transborda_moldura():
    assert mp.compactar_faixas_ne("160329", [375, 377, 378, 379, 380, 402]) == "NE 375, 377 a 380, 402 (160329)"

    muitas_nes = list(range(370, 405))  # 35 NEs -> força quebra em múltiplas linhas e deslocamento do brasão
    capa = mp.gerar_capa_pdf("160329", muitas_nes, "AQS DE MATERIAL P/ MANUTENCAO DE VEICULOS")
    doc = pymupdf.open(stream=capa, filetype="pdf")
    pg = doc[0]
    palavras = pg.get_text("words")
    imgs = pg.get_image_info(xrefs=True)
    brasao_y0 = imgs[0]["bbox"][1] if imgs else 110.0

    # Palavras do código das NEs ficam acima do cabeçalho MINISTÉRIO DA DEFESA
    y_min_cab = min(w[1] for w in palavras if w[4] == "MINISTÉRIO")
    cod_palavras = [w for w in palavras if w[3] < y_min_cab]
    assert cod_palavras, "Código das NEs não encontrado no topo da Capa"
    for x0, y0, x1, y1, _txt, *_ in cod_palavras:
        assert x0 >= 52.0, f"Texto transbordou à esquerda da moldura: x0={x0}"
        assert x1 <= 543.0, f"Texto transbordou à direita da moldura: x1={x1}"
        if imgs:
            assert y1 < brasao_y0, f"Código das NEs sobrepôs o Brasão: y1={y1} >= brasao_y0={brasao_y0}"

    texto_cod = " ".join(w[4] for w in cod_palavras)
    assert "NE" in texto_cod and "370" in texto_cod and "404" in texto_cod and "(160329)" in texto_cod
    doc.close()


def test_carimbo_padrao_sem_rubrica_reserva_e_pular_requisicao():
    # Nos termos avulsos com brasão padrão (640x640), o carimbo adiciona a imagem 480x480
    ab_auto = mp.gerar_termo_abertura_pdf("2026-04-01", brasao_path=None)
    ab_branco = mp.gerar_termo_abertura_pdf("2026-04-01", brasao_path=None, numerar_carimbo=False)
    ab_sem = mp.gerar_termo_abertura_pdf("2026-04-01", brasao_path=None, aplicar_carimbo=False)
    enc_branco = mp.gerar_termo_encerramento_pdf("2026-04-05", brasao_path=None)

    for pdf_b, espera_carimbo in [(ab_auto, True), (ab_branco, True), (ab_sem, False), (enc_branco, True)]:
        d = pymupdf.open(stream=pdf_b, filetype="pdf")
        tem_carimbo = any((im[2], im[3]) == (480, 480) for im in d[0].get_images())
        assert tem_carimbo is espera_carimbo
        d.close()

    # Caso 1: sem requisição anexada, reservando 2 folhas após Termo de Abertura
    ab_raw = mp.gerar_termo_abertura_pdf("2026-04-01", brasao_path=None, aplicar_carimbo=False)
    nc_raw = mp.gerar_termo_encerramento_pdf("2026-04-05", brasao_path=None, aplicar_carimbo=False)
    res_caso1 = mp.montar_processo_completo(
        capa_bytes=mp.gerar_capa_pdf("160329", [10], "MATERIAL", brasao_path=None),
        pecas=[
            mp.PecaMontagem("Termo de Abertura", ab_raw),
            mp.PecaMontagem("Nota de crédito", nc_raw),
        ],
        incluir_indice=True,
        aplicar_carimbo=True,
        numerar_carimbo=False,
        reservar_folhas_requisicao=2,
        brasao_path=None,
    )
    assert res_caso1["total_folhas"] == 4  # Fl 01 (abertura) + 02-03 (req reservada) + 04 (NC)
    assert res_caso1["total_paginas"] == 4  # Capa + Índice + 2 páginas reais (não insere págs em branco)
    assert res_caso1["indice"] == [
        {"ordem": 1, "documento": "Termo de Abertura", "paginas": "01"},
        {"ordem": 2, "documento": "Requisição", "paginas": "02–03"},
        {"ordem": 3, "documento": "Nota de crédito", "paginas": "04"},
    ]

    # Caso 2: com requisição anexada e pular_carimbo=True
    req_raw = _pdf_simples("Req Scanned p1")
    res_caso2 = mp.montar_processo_completo(
        capa_bytes=None,
        pecas=[
            mp.PecaMontagem("Termo de Abertura", ab_raw),
            mp.PecaMontagem("Requisição", req_raw, pular_carimbo=True),
            mp.PecaMontagem("Nota de crédito", nc_raw),
        ],
        incluir_indice=False,
        aplicar_carimbo=True,
        numerar_carimbo=False,
        reservar_folhas_requisicao=3,  # ignorado pois já existe Requisição
        brasao_path=None,
    )
    assert res_caso2["total_folhas"] == 3
    d2 = pymupdf.open(stream=res_caso2["pdf_bytes"], filetype="pdf")
    assert any((im[2], im[3]) == (480, 480) for im in d2[0].get_images())  # Termo de Abertura carimbado
    assert not any((im[2], im[3]) == (480, 480) for im in d2[1].get_images())  # Requisição já carimbada foi pulada
    assert any((im[2], im[3]) == (480, 480) for im in d2[2].get_images())  # NC carimbada
    d2.close()


def test_servidor_local_upload_requisicao_nao_sobrescreve(tmp_path: Path):
    acervo = tmp_path / "Acervo-Empenhos-BCMS-2026"
    acervo.mkdir(parents=True)
    server = srv.criar_servidor(host="127.0.0.1", port=0, acervo_dir=acervo)
    port = server.server_address[1]
    t = threading.Thread(target=server.serve_forever, daemon=True)
    t.start()
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))

    try:
        with opener.open(f"http://127.0.0.1:{port}/api/local/status", timeout=10) as resp_st:
            st = json.loads(resp_st.read().decode("utf-8"))
        assert st["supports_upload_requisicao"] is True

        pdf_raw = _pdf_simples("Requisicao assinada")
        b64 = base64.b64encode(pdf_raw).decode("ascii")
        salvos = []
        for _ in range(2):
            req = urllib.request.Request(
                f"http://127.0.0.1:{port}/api/local/requisicoes/upload",
                data=json.dumps({
                    "ug": "160329",
                    "ne_chaves": ["160329_2026NE000105"],
                    "filename": "Requisicao_Escaneada.pdf",
                    "data_base64": b64,
                }).encode("utf-8"),
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with opener.open(req, timeout=10) as resp:
                res = json.loads(resp.read().decode("utf-8"))
            assert res["ok"] is True
            assert res["caminho_relativo"].startswith("REQUISICOES_REFORCO_ANULACAO_2026/REQUISICOES_INICIAIS/")
            assert (acervo / res["caminho_relativo"]).is_file()
            salvos.append(res["nome_arquivo"])

        assert salvos[0] == "Requisicao_Inicial_160329_2026NE000105.pdf"
        assert salvos[1] == "Requisicao_Inicial_160329_2026NE000105_v2.pdf"
    finally:
        server.shutdown()
        server.server_close()


def test_salvar_diex_reforco_e_anulacao_subpastas(tmp_path: Path):
    acervo = tmp_path / "Acervo-Empenhos-BCMS-2026"
    acervo.mkdir(parents=True)
    pdf_raw = _pdf_simples("DIEx Reforco / Anulacao")
    r_ref = srv.salvar_requisicao_local(
        acervo, ug="160329", ne_chaves=["160329_2026NE000330"], filename="Reforco.pdf", raw_bytes=pdf_raw, tipo_diex="REFORCO"
    )
    r_anu = srv.salvar_requisicao_local(
        acervo, ug="167329", ne_chaves=["167329_2026NE000010"], filename="Anulacao.pdf", raw_bytes=pdf_raw, tipo_diex="ANULACAO"
    )
    assert r_ref["caminho_relativo"] == "REQUISICOES_REFORCO_ANULACAO_2026/REFORCOS/Reforco_160329_2026NE000330.pdf"
    assert r_anu["caminho_relativo"] == "REQUISICOES_REFORCO_ANULACAO_2026/ANULACOES/Anulacao_167329_2026NE000010.pdf"
    assert (acervo / r_ref["caminho_relativo"]).is_file()
    assert (acervo / r_anu["caminho_relativo"]).is_file()


def test_diex_builder_node_gera_3_tipos_pdfs_validos(tmp_path: Path):
    import os
    import subprocess

    env = os.environ.copy()
    env["DIEX_OUT_DIR"] = str(tmp_path)
    proc = subprocess.run(
        ["node", str(PROJETO / "tests" / "test_diex_builder.mjs")],
        capture_output=True,
        text=True,
        encoding="utf-8",
        env=env,
        timeout=60,
    )
    assert proc.returncode == 0, f"Falha Node test_diex_builder.mjs:\n{proc.stdout}\n{proc.stderr}"

    d_req = pymupdf.open(tmp_path / "diex_req.pdf")
    txt_req = "\n".join(pg.get_text() for pg in d_req)
    assert "IG 12-02" in txt_req
    assert "Lei 14.133/2021" in txt_req
    assert "DESPACHO" in txt_req
    assert "FOWLER" in txt_req and "WANDERCLEIDSON" in txt_req
    assert "2026NC000099" in txt_req
    d_req.close()

    d_ref = pymupdf.open(tmp_path / "diex_ref.pdf")
    assert len(d_ref) >= 2, "Reforço com 14 itens deve paginar automaticamente"
    txt_ref = "\n".join(pg.get_text() for pg in d_ref)
    assert "Decreto 93.872/1986" in txt_ref
    assert "Página 2 de" in d_ref[1].get_text()
    d_ref.close()

    d_anu = pymupdf.open(tmp_path / "diex_anu.pdf")
    txt_anu = "\n".join(pg.get_text() for pg in d_anu)
    assert "Solicitação de anulação de empenho" in txt_anu
    assert "art. 38 da Lei 4.320/1964" in txt_anu
    for txt_doc in (txt_req, txt_ref, txt_anu):
        assert "Assinatura Digital" not in txt_doc
        assert "Assinatura eletrônica" not in txt_doc
        assert "14.063" not in txt_doc
        assert "Gov.br" not in txt_doc
    d_anu.close()


def test_montador_reserva_ne_e_etapa2_fechamento_python():
    capa = mp.gerar_capa_pdf("160329", [330], "MANUTENCAO PREDIAL", brasao_path=None)
    ab_raw = mp.gerar_termo_abertura_pdf("2026-10-23", brasao_path=None, aplicar_carimbo=False)
    req_raw = _pdf_simples("REQUISICAO", paginas=2)
    nc_raw = _pdf_simples("NC", paginas=1)
    cert_raw = _pdf_simples("CERTIDAO", paginas=2)
    ne_raw = _pdf_simples("NE", paginas=2)
    enc_raw = mp.gerar_termo_encerramento_pdf("2026-11-05", brasao_path=None, aplicar_carimbo=False)

    # 1. Processo Completo sem imprimir a NE, reservando 2 folhas dela no Índice
    res_completo_sem_ne = mp.montar_processo_completo(
        capa_bytes=capa,
        pecas=[
            mp.PecaMontagem("Termo de Abertura", ab_raw),
            mp.PecaMontagem("Requisição", req_raw),
            mp.PecaMontagem("Nota de crédito", nc_raw),
            mp.PecaMontagem("Certidões", cert_raw),
            mp.PecaMontagem("Termo de Encerramento", enc_raw),
        ],
        incluir_indice=True,
        aplicar_carimbo=True,
        numerar_carimbo=True,
        reservar_folhas_ne=2,
        brasao_path=None,
    )
    assert res_completo_sem_ne["total_folhas"] == 9
    assert res_completo_sem_ne["total_paginas"] == 9  # Capa + Índice + 7 páginas reais (sem NE impressa)
    assert res_completo_sem_ne["indice"] == [
        {"ordem": 1, "documento": "Termo de Abertura", "paginas": "01"},
        {"ordem": 2, "documento": "Requisição", "paginas": "02–03"},
        {"ordem": 3, "documento": "Nota de crédito", "paginas": "04"},
        {"ordem": 4, "documento": "Certidões", "paginas": "05–06"},
        {"ordem": 5, "documento": "Notas de Empenho", "paginas": "07–08"},
        {"ordem": 6, "documento": "Termo de Encerramento", "paginas": "09"},
    ]

    # 2. Etapa 2 (Fechamento): só imprime Índice + NE (pulando carimbo) + Termo de Encerramento (carimbado),
    # contando Etapa 1 sem reimprimir
    res_etapa2 = mp.montar_processo_completo(
        capa_bytes=None,
        pecas=[
            mp.PecaMontagem("Termo de Abertura", somente_contar=True, qtd_paginas=1),
            mp.PecaMontagem("Nota de crédito", nc_raw, somente_contar=True),
            mp.PecaMontagem("Certidões", cert_raw, somente_contar=True),
            mp.PecaMontagem("Notas de Empenho", ne_raw, pular_carimbo=True),
            mp.PecaMontagem("Termo de Encerramento", enc_raw),
        ],
        incluir_indice=True,
        aplicar_carimbo=True,
        numerar_carimbo=True,
        reservar_folhas_requisicao=2,
        reservar_folhas_ne=4,  # ignorado pois NE em PDF está presente
        brasao_path=None,
    )
    assert res_etapa2["total_folhas"] == 9
    assert res_etapa2["total_paginas"] == 4  # Índice + NE (2) + Termo de Encerramento (1)
    assert res_etapa2["indice"] == res_completo_sem_ne["indice"]
    doc2 = pymupdf.open(stream=res_etapa2["pdf_bytes"], filetype="pdf")
    txt_idx2 = doc2[0].get_text().replace("\xa0", " ")
    assert "ÍNDICE" in txt_idx2
    assert "Notas de Empenho" in txt_idx2
    assert "07–08" in txt_idx2
    assert not any((im[2], im[3]) == (480, 480) for im in doc2[1].get_images())  # NE pulou carimbo
    assert any((im[2], im[3]) == (480, 480) for im in doc2[3].get_images())  # Termo de Encerramento carimbado
    doc2.close()

    # 3. Etapa 2 (Fechamento) sem NE impressa (reservando 3 folhas) -> Índice + Termo de Encerramento (2 páginas)
    res_etapa2_sem_ne = mp.montar_processo_completo(
        capa_bytes=None,
        pecas=[
            mp.PecaMontagem("Termo de Abertura", somente_contar=True, qtd_paginas=1),
            mp.PecaMontagem("Requisição", req_raw, somente_contar=True),
            mp.PecaMontagem("Nota de crédito", nc_raw, somente_contar=True),
            mp.PecaMontagem("Certidões", cert_raw, somente_contar=True),
            mp.PecaMontagem("Termo de Encerramento", enc_raw),
        ],
        incluir_indice=True,
        aplicar_carimbo=True,
        numerar_carimbo=True,
        reservar_folhas_ne=3,
        brasao_path=None,
    )
    assert res_etapa2_sem_ne["total_folhas"] == 10
    assert res_etapa2_sem_ne["total_paginas"] == 2
    assert res_etapa2_sem_ne["indice"][-2] == {"ordem": 5, "documento": "Notas de Empenho", "paginas": "07–09"}
    assert res_etapa2_sem_ne["indice"][-1] == {"ordem": 6, "documento": "Termo de Encerramento", "paginas": "10"}


def test_process_builder_node_etapa2_e_reserva_ne(tmp_path: Path):
    import os
    import subprocess

    env = os.environ.copy()
    env["PROC_OUT_DIR"] = str(tmp_path)
    proc = subprocess.run(
        ["node", str(PROJETO / "tests" / "test_process_builder.mjs")],
        capture_output=True,
        text=True,
        encoding="utf-8",
        env=env,
        timeout=60,
    )
    assert proc.returncode == 0, f"Falha Node test_process_builder.mjs:\n{proc.stdout}\n{proc.stderr}"

    d_sem = pymupdf.open(tmp_path / "etapa2_sem_ne.pdf")
    assert len(d_sem) == 2
    txt_idx = d_sem[0].get_text()
    assert "ÍNDICE" in txt_idx
    assert "Notas de Empenho" in txt_idx
    assert "07–09" in txt_idx
    assert "Termo de Encerramento" in txt_idx
    assert "10" in txt_idx
    assert "TERMO DE ENCERRAMENTO" in d_sem[1].get_text()
    d_sem.close()

    d_com = pymupdf.open(tmp_path / "etapa2_com_ne.pdf")
    assert len(d_com) == 4
    assert "ÍNDICE" in d_com[0].get_text()
    assert "NOTA DE EMPENHO" in d_com[1].get_text()
    assert "TERMO DE ENCERRAMENTO" in d_com[3].get_text()
    d_com.close()


def test_carimbo_com_rubrica_automatica_e_endpoint_local(tmp_path: Path):
    import io
    import numpy as np
    from PIL import Image

    assert mp.RUBRICA_PADRAO.is_file(), "Rubrica padrão site/assets/rubrica.png ausente"
    png_com = mp.gerar_carimbo_png(1, aplicar_rubrica=True)
    png_sem = mp.gerar_carimbo_png(1, aplicar_rubrica=False)
    assert png_com != png_sem

    arr_com = np.asarray(Image.open(io.BytesIO(png_com)).convert("RGBA"))
    arr_sem = np.asarray(Image.open(io.BytesIO(png_sem)).convert("RGBA"))
    # Região inferior central do carimbo (onde a rubrica é desenhada) deve ter mais pixels de tinta
    zona_com = arr_com[245:375, 160:320, 3] > 40
    zona_sem = arr_sem[245:375, 160:320, 3] > 40
    assert int(zona_com.sum()) > int(zona_sem.sum()) + 400

    # Endpoint /api/local/rubrica no servidor local
    acervo = tmp_path / "Acervo-Empenhos-BCMS-2026"
    (acervo / "assets").mkdir(parents=True)
    (acervo / "assets" / "rubrica.png").write_bytes(mp.RUBRICA_PADRAO.read_bytes())
    server = srv.criar_servidor(host="127.0.0.1", port=0, acervo_dir=acervo)
    port = server.server_address[1]
    t = threading.Thread(target=server.serve_forever, daemon=True)
    t.start()
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        with opener.open(f"http://127.0.0.1:{port}/api/local/status", timeout=10) as resp:
            st = json.loads(resp.read().decode("utf-8"))
        assert st["tem_rubrica"] is True

        with opener.open(f"http://127.0.0.1:{port}/api/local/rubrica", timeout=10) as resp:
            raw_rub = resp.read()
        assert raw_rub.startswith(b"\x89PNG\r\n\x1a\n")
    finally:
        server.shutdown()
        server.server_close()


def test_montador_reforco_e_anulacao_com_reservas_requisicao_e_certidoes():
    capa = mp.gerar_capa_pdf("160329", [330], "REFORÇO DE EMPENHO - MANUTENÇÃO", codigo_capa="REFORÇO - NE 330 (160329)")
    ab_raw = mp.gerar_termo_abertura_pdf("2026-11-10", brasao_path=None, aplicar_carimbo=False)
    nc_raw = _pdf_simples("NC REFORCO", paginas=1)
    ne_raw = _pdf_simples("NE COM REFORCO", paginas=2)
    enc_raw = mp.gerar_termo_encerramento_pdf("2026-11-12", brasao_path=None, aplicar_carimbo=False)

    # Reforço: Requisição física (2 fls) + Certidões já impressas (4 fls) reservadas no Índice
    res_ref = mp.montar_processo_completo(
        capa_bytes=capa,
        pecas=[
            mp.PecaMontagem("Termo de Abertura", ab_raw),
            mp.PecaMontagem("Nota de crédito", nc_raw),
            mp.PecaMontagem("Notas de Empenho", ne_raw),
            mp.PecaMontagem("Termo de Encerramento", enc_raw),
        ],
        incluir_indice=True,
        aplicar_carimbo=True,
        numerar_carimbo=True,
        reservar_folhas_requisicao=2,
        reservar_folhas_certidoes=4,
        rotulo_requisicao="Requisição de Reforço",
        brasao_path=None,
    )
    assert res_ref["total_folhas"] == 11
    assert res_ref["total_paginas"] == 7  # Capa + Índice + TA + NC + NE(2) + TE
    assert res_ref["indice"] == [
        {"ordem": 1, "documento": "Termo de Abertura", "paginas": "01"},
        {"ordem": 2, "documento": "Requisição de Reforço", "paginas": "02–03"},
        {"ordem": 3, "documento": "Nota de crédito", "paginas": "04"},
        {"ordem": 4, "documento": "Certidões", "paginas": "05–08"},
        {"ordem": 5, "documento": "Notas de Empenho", "paginas": "09–10"},
        {"ordem": 6, "documento": "Termo de Encerramento", "paginas": "11"},
    ]

    # Anulação: sem Certidões, com Requisição física (1 fl) + NE reservada (2 fls)
    res_anu = mp.montar_processo_completo(
        capa_bytes=None,
        pecas=[
            mp.PecaMontagem("Termo de Abertura", ab_raw),
            mp.PecaMontagem("Termo de Encerramento", enc_raw),
        ],
        incluir_indice=True,
        aplicar_carimbo=True,
        numerar_carimbo=True,
        reservar_folhas_requisicao=1,
        reservar_folhas_certidoes=0,
        reservar_folhas_ne=2,
        rotulo_requisicao="Requisição de Anulação",
        brasao_path=None,
    )
    assert res_anu["total_folhas"] == 5
    assert res_anu["indice"] == [
        {"ordem": 1, "documento": "Termo de Abertura", "paginas": "01"},
        {"ordem": 2, "documento": "Requisição de Anulação", "paginas": "02"},
        {"ordem": 3, "documento": "Notas de Empenho", "paginas": "03–04"},
        {"ordem": 4, "documento": "Termo de Encerramento", "paginas": "05"},
    ]

    # Processo com reserva de Requisição (2 fls) + múltiplas NCs físicas (3 fls) + Certidões físicas (4 fls)
    res_nc_res = mp.montar_processo_completo(
        capa_bytes=capa,
        pecas=[
            mp.PecaMontagem("Termo de Abertura", ab_raw),
            mp.PecaMontagem("Notas de Empenho", ne_raw),
            mp.PecaMontagem("Termo de Encerramento", enc_raw),
        ],
        incluir_indice=True,
        aplicar_carimbo=True,
        numerar_carimbo=True,
        reservar_folhas_requisicao=2,
        reservar_folhas_nc=3,
        reservar_folhas_certidoes=4,
        brasao_path=None,
    )
    assert res_nc_res["total_folhas"] == 13
    assert res_nc_res["total_paginas"] == 6
    assert res_nc_res["indice"] == [
        {"ordem": 1, "documento": "Termo de Abertura", "paginas": "01"},
        {"ordem": 2, "documento": "Requisição", "paginas": "02–03"},
        {"ordem": 3, "documento": "Nota de crédito", "paginas": "04–06"},
        {"ordem": 4, "documento": "Certidões", "paginas": "07–10"},
        {"ordem": 5, "documento": "Notas de Empenho", "paginas": "11–12"},
        {"ordem": 6, "documento": "Termo de Encerramento", "paginas": "13"},
    ]
