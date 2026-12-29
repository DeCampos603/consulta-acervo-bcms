# -*- coding: utf-8 -*-
"""Leitura do relatório EMPENHO do Tesouro Gerencial: layouts, brancos de mescla e avisos de fallback."""

from __future__ import annotations

import csv
import importlib
import io
import sys
from decimal import Decimal
from pathlib import Path

import openpyxl
import pytest

PROJETO = Path(__file__).resolve().parent.parent
RAIZ = PROJETO.parent
AUDITORIA = RAIZ / "Acervo-Empenhos-BCMS-2026" / "AUDITORIA"
DASHBOARD = RAIZ / "Dashboard-Credito-BCMS"
LIQUIDACAO = RAIZ / "dashboard-liquidacao-bcms" / "scripts"
REQUISICOES = RAIZ / "Requisicoes-Empenho-BCMS"
sys.path.insert(0, str(PROJETO / "scripts"))

import gerar_banco_consulta as gbc  # noqa: E402
from leitor_tg import LayoutTGError, ler_linhas, para_decimal  # noqa: E402
from planilha_tg import CASOS_16_12, LAYOUTS, planilha, sem_coluna  # noqa: E402

LIQUIDOS = {34: "52255.00", 160: "50000.00", 187: "0.00", 313: "210845.81"}
LIQUIDOS_C = {ne: int(Decimal(v) * 100) for ne, v in LIQUIDOS.items()}


def _csv(linhas: list[list[str]]) -> str:
    saida = io.StringIO()
    csv.writer(saida).writerows(linhas)
    return saida.getvalue()


def _xlsx(caminho: Path, linhas: list[list[str]]) -> Path:
    """Grava como o TG exporta: branco vira None e dinheiro vira float."""
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "EMPENHO"
    for n, linha in enumerate(linhas):
        ws.append([
            None if c == "" else float(c.replace(",", ".")) if n > 4 and c.strip().replace(",", "").isdigit() and "," in c else c
            for c in linha
        ])
    wb.save(caminho)
    return caminho


def _importar(pasta: Path, modulo: str):
    if not (pasta / f"{modulo}.py").is_file():
        pytest.skip(f"projeto irmão ausente: {pasta.name}")
    if str(pasta) not in sys.path:
        sys.path.append(str(pasta))
    return importlib.import_module(modulo)


# --------------------------------------------------------------------------- leitor
@pytest.mark.parametrize("layout", LAYOUTS)
def test_liquido_pela_ne_e_pela_soma_das_operacoes(layout):
    pela_ne, pelas_operacoes = {}, {}
    for linha in ler_linhas(planilha(layout, CASOS_16_12), {"valor", "op_valor", "op_nome"}):
        ne = int(linha.texto("ne")[-6:])
        if linha.nova_ne:
            pela_ne[ne] = str(linha.decimal("valor"))
        sinal = -1 if linha.texto("op_nome") == "ANULACAO" else 1
        pelas_operacoes[ne] = pelas_operacoes.get(ne, 0) + sinal * linha.centavos("op_valor")
    assert pela_ne == LIQUIDOS
    assert pelas_operacoes == LIQUIDOS_C


@pytest.mark.parametrize("layout", LAYOUTS)
def test_anulacao_total_vem_com_valor_em_branco(layout):
    linhas = planilha(layout, {187: CASOS_16_12[187]})
    anulacao = next(linha for linha in linhas if "ANULACAO" in linha)
    assert anulacao[anulacao.index("ANULACAO") - 1] == "", "a planilha de teste tem que reproduzir a mescla"
    lidas = list(ler_linhas(linhas, {"op_valor"}))
    assert [(x.texto("op_nome"), x.centavos("op_valor")) for x in lidas] == [("INCLUSAO", 23278), ("ANULACAO", 23278)]


@pytest.mark.parametrize("layout", LAYOUTS)
def test_branco_nao_herda_de_outra_ne(layout):
    """Valor ausente na primeira linha da NE é erro: nem zero, nem o valor da NE de cima."""
    linhas = planilha(layout, {34: CASOS_16_12[34], 160: CASOS_16_12[160]})
    alvo = next(linha for linha in linhas if "160329000012026NE000160" in linha)
    alvo[linhas[2].index("NE - Valor")] = ""
    with pytest.raises(LayoutTGError, match="'NE - Valor' vazio na 160329000012026NE000160"):
        [x.decimal("valor") for x in ler_linhas(linhas, {"valor"})]


def test_coluna_obrigatoria_ausente_diz_qual_falta():
    linhas = sem_coluna(planilha("novo", CASOS_16_12), "NE - Valor")
    with pytest.raises(LayoutTGError, match="sem coluna obrigatória: NE - Valor"):
        list(ler_linhas(linhas, {"valor"}))


def test_planilha_sem_cabecalho_e_recusada():
    with pytest.raises(LayoutTGError, match="cabeçalho"):
        list(ler_linhas([["<html>"], ["qualquer coisa"]], {"valor"}))


def test_status_e_contas_pela_sublinha():
    for layout in LAYOUTS:
        linha = next(ler_linhas(planilha(layout, CASOS_16_12, status="ASSINADA"), {"status_assinatura"}))
        assert linha.texto("status_assinatura") == "ASSINADA"
        assert linha.decimal("622130100:movim") == linha.decimal("622920101:movim") == Decimal("99.00")
        assert linha.texto("622130200:movim") == ""


def test_para_decimal():
    assert para_decimal("1.234,56") == Decimal("1234.56")
    assert para_decimal("52.255") == Decimal("52255")
    assert para_decimal("2255.84") == Decimal("2255.84")
    assert para_decimal(210845.81) == Decimal("210845.81")
    assert para_decimal("12.013,06 ") == Decimal("12013.06")
    assert para_decimal(" ") is None
    with pytest.raises(LayoutTGError):
        para_decimal("NAO")


def test_copias_do_leitor_iguais():
    original = (PROJETO / "scripts" / "leitor_tg.py").read_text(encoding="utf-8")
    copias = [DASHBOARD / "leitor_tg.py", LIQUIDACAO / "leitor_tg.py", REQUISICOES / "app" / "leitor_tg.py"]
    for copia in (c for c in copias if c.parent.is_dir()):
        assert copia.read_text(encoding="utf-8") == original, f"{copia} difere: copie de Consulta-Acervo-BCMS/scripts"


# --------------------------------------------------------------------------- Consulta-Acervo
@pytest.fixture
def tg_vivo(monkeypatch):
    """Simula a resposta da URL publicada. Um Exception no lugar do texto simula queda de rede."""
    def _definir(resposta):
        def _abrir(*_a, **_k):
            if isinstance(resposta, Exception):
                raise resposta
            return io.BytesIO(resposta.encode("utf-8"))
        monkeypatch.setattr(gbc.urllib.request, "urlopen", _abrir)
    return _definir


@pytest.mark.parametrize("layout", LAYOUTS)
def test_banco_le_os_dois_layouts(layout, tmp_path, tg_vivo, capsys):
    tg_vivo(_csv(planilha(layout, CASOS_16_12, status="ASSINADA")))
    tg = gbc.carregar_historico_tg(tmp_path, 2026)
    for ne, centavos in LIQUIDOS_C.items():
        rec = tg[f"160329:2026NE{ne:06d}"]
        assert rec["valor_atual_c"] == centavos
        assert sum(i["valor_liquido_c"] for i in rec["itens"]) == centavos
        assert (rec["status_tg_assinatura"], rec["fonte_tg"]) == ("ASSINADA", "TG_CSV_AO_VIVO")
        assert (rec["nd"], rec["pi"], rec["tipo_empenho"]) == ("339039", "I3DAFUNADOM", "Estimativo")
    assert "ATENÇÃO" not in capsys.readouterr().out


def test_banco_avisa_quando_cai_no_arquivo_local(tmp_path, tg_vivo, capsys):
    _xlsx(tmp_path / "EMPENHO.xlsx", planilha("antigo", CASOS_16_12))
    for resposta in (OSError("sem rede"), "<!DOCTYPE html><html>indisponível</html>"):
        tg_vivo(resposta)
        tg = gbc.carregar_historico_tg(tmp_path, 2026)
        assert {r["numero"]: r["valor_atual_c"] for r in tg.values()} == LIQUIDOS_C
        saida = capsys.readouterr().out
        assert "[ATENÇÃO]" in saida and "NÃO aparecem" in saida


def test_banco_para_se_o_layout_ao_vivo_mudar(tmp_path, tg_vivo):
    """Layout desconhecido não pode virar banco com a posição velha do arquivo local."""
    _xlsx(tmp_path / "EMPENHO.xlsx", planilha("antigo", CASOS_16_12))
    tg_vivo(_csv(sem_coluna(planilha("novo", CASOS_16_12), "NE Item - Operação")))
    with pytest.raises(LayoutTGError, match="NE Item - Operação"):
        gbc.carregar_historico_tg(tmp_path, 2026)


# --------------------------------------------------------------------------- Acervo/AUDITORIA
@pytest.fixture
def sincronizador(monkeypatch, tmp_path):
    scc = _importar(AUDITORIA, "sincronizar_controle_conformidade")
    mensagens: list[str] = []
    monkeypatch.setattr(scc, "log", mensagens.append)  # o log de verdade grava em arquivo
    monkeypatch.setattr(scc, "GT_JSON_PATH", tmp_path / "sem_gt.json")
    monkeypatch.setattr(scc, "EMPENHO_XLSX_PATH", tmp_path / "EMPENHO.xlsx")
    return scc, mensagens


@pytest.mark.parametrize("layout", LAYOUTS)
def test_sincronizador_usa_o_tg_ao_vivo(layout, sincronizador, monkeypatch, tmp_path):
    scc, mensagens = sincronizador
    _xlsx(tmp_path / "EMPENHO.xlsx", planilha("antigo", {34: ("1,00", [(1, "1,00", [("INCLUSAO", "1,00")])])}))
    monkeypatch.setattr(scc, "download_tg_csv", lambda: _csv(planilha(layout, CASOS_16_12)))
    registros = scc.load_tg_data()
    assert {k[1]: r["valor_liquido"] for k, r in registros.items()} == {n: float(v) for n, v in LIQUIDOS.items()}
    assert registros[("160329", 187)]["status_siafi"] == "Anulada Total"
    assert registros[("160329", 34)]["favorecido_nome"] == "FORNECEDOR 34"
    assert mensagens == ["Fonte TG utilizada: TG_GOOGLE_SHEETS_AO_VIVO (4 NEs no TG, 0 no GT)."]


def test_sincronizador_avisa_o_fallback_e_para_no_layout_novo(sincronizador, monkeypatch, tmp_path):
    scc, mensagens = sincronizador
    _xlsx(tmp_path / "EMPENHO.xlsx", planilha("antigo", CASOS_16_12))

    def _sem_rede():
        raise OSError("sem rede")

    monkeypatch.setattr(scc, "download_tg_csv", _sem_rede)
    assert len(scc.load_tg_data()) == 4
    assert mensagens[0].startswith("*** ATENÇÃO: falha ao baixar o TG ao vivo (sem rede)")

    mensagens.clear()
    monkeypatch.setattr(scc, "download_tg_csv", lambda: _csv(sem_coluna(planilha("novo", CASOS_16_12), "NE - PI")))
    with pytest.raises(LayoutTGError, match="NE - PI"):
        scc.load_tg_data()
    assert mensagens[0].startswith("*** ERRO") and "nada foi gravado" in mensagens[0]


# --------------------------------------------------------------------------- demais projetos
@pytest.mark.parametrize("layout", LAYOUTS)
def test_rastreabilidade_do_dashboard(layout, tmp_path):
    rastreio = _importar(DASHBOARD, "rastreabilidade_empenhos")
    caminho = _xlsx(tmp_path / "e.xlsx", planilha(layout, CASOS_16_12))
    dados = rastreio.etl_empenhos(str(caminho), {})
    assert {int(n["ne"][-6:]): n["val"] for n in dados["nes"]} == {n: float(v) for n, v in LIQUIDOS.items()}
    # Sem liquidação na célula, a NE não pode aparecer liquidada (antes: movimento da conta 622130100).
    assert {n["ne_liq"] for n in dados["nes"]} == {0.0}


@pytest.mark.parametrize("layout", LAYOUTS)
def test_dashboard_de_liquidacao(layout, tmp_path):
    import datetime
    liq = _importar(LIQUIDACAO, "extrair_liquidacao_bcms")
    nes = {n["ne_num"]: n for n in liq.extrair_empenhos(_xlsx(tmp_path / "e.xlsx", planilha(layout, CASOS_16_12)),
                                                        datetime.date(2026, 12, 16))}
    assert nes["2026NE000187"]["situacao"] == "ANULADA"
    assert [(i["operacao"], i["valor"]) for i in nes["2026NE000187"]["itens"]] == [("INCLUSAO", 232.78), ("ANULACAO", 232.78)]
    assert nes["2026NE000313"]["valor_empenhado"] == 210845.81


@pytest.fixture
def importadores(tmp_path, monkeypatch):
    """Módulo app.importadores lendo um EMPENHO.xlsx de teste, sem consultar o TG publicado."""
    if not (REQUISICOES / "app" / "importadores.py").is_file():
        pytest.skip("projeto irmão ausente: Requisicoes-Empenho-BCMS")
    monkeypatch.syspath_prepend(str(REQUISICOES))
    imp = importlib.import_module("app.importadores")
    monkeypatch.setattr(imp.config, "EMPENHOS_RAIZ", tmp_path)
    monkeypatch.setattr(imp.config, "TG_CSV_URL", "")
    return imp


def _ne_do_pdf(numero: int, valor: str, *operacoes: tuple[str, str]) -> dict:
    ops = [{"data": "06/03/2026", "operacao": nome, "quantidade": "1", "valor_unitario": v, "valor_total": v}
           for nome, v in operacoes]
    return {"ug_pasta": "160329", "chave": f"2026NE{numero:06d}", "versao": "003", "tem_pdf": True, "valor_atual": valor,
            "situacao": "NORMAL", "itens": [{"seq": 1, "valor_liquido": valor, "operacoes": ops}]}


@pytest.mark.parametrize("layout", LAYOUTS)
def test_requisicoes_somam_todas_as_operacoes(layout, tmp_path, importadores):
    _xlsx(tmp_path / "EMPENHO.xlsx", planilha(layout, CASOS_16_12))
    nes: dict = {}
    assert importadores._conciliar_planilha_empenhos(nes, progresso=lambda _m: None) == 4
    ne313, ne187 = nes["160329:2026NE000313"], nes["160329:2026NE000187"]
    assert Decimal(ne313["valor_atual"]) == Decimal("210845.81")
    assert Decimal(ne313["valor_anulado"]) == Decimal("60001.39")
    assert ne313["situacao"] == "MISTO"
    assert ne187["situacao"] == "TOTALMENTE_ANULADO"
    assert Decimal(ne187["valor_anulado"]) == Decimal("232.78")


def test_requisicoes_usam_valor_do_tg_quando_o_pdf_e_anterior(tmp_path, importadores):
    _xlsx(tmp_path / "EMPENHO.xlsx", planilha("novo", CASOS_16_12))
    nes = {"160329:2026NE000313": _ne_do_pdf(313, "147199.53", ("Inclusão", "147199.53")),
           "160329:2026NE000187": _ne_do_pdf(187, "232.78", ("Inclusão", "232.78"))}
    avisos: list[str] = []
    importadores._conciliar_planilha_empenhos(nes, progresso=avisos.append)
    ne313, ne187 = nes["160329:2026NE000313"], nes["160329:2026NE000187"]
    assert (ne313["valor_atual"], ne313["valor_pdf"], ne313["situacao"]) == ("210845.81", "147199.53", "MISTO")
    assert ne313["itens"][0]["valor_liquido"] == "210845.81"
    assert len(ne313["itens"][0]["operacoes"]) == 4
    assert (Decimal(ne187["valor_atual"]), ne187["situacao"]) == (0, "TOTALMENTE_ANULADO")
    assert any("2 NEs com valor do TG" in a for a in avisos)


def test_requisicoes_mantem_o_pdf_mais_novo_que_o_tg(tmp_path, importadores):
    """NE 110 da UG 167329 em 18/12/2026: o PDF já tinha a anulação que a planilha de 16/12 não trazia."""
    _xlsx(tmp_path / "EMPENHO.xlsx", planilha("novo", {110: ("222,04", [(1, "222,04", [("INCLUSAO", "222,04")])])}))
    pdf = _ne_do_pdf(110, "204.96", ("Inclusão", "222.04"), ("Anulação", "17.08"))
    nes = {"160329:2026NE000110": pdf}
    importadores._conciliar_planilha_empenhos(nes, progresso=lambda _m: None)
    assert pdf["valor_atual"] == "204.96"
    assert "valor_fonte" not in pdf


def test_requisicoes_sem_rede_usam_o_arquivo_local_com_aviso(tmp_path, importadores, monkeypatch):
    _xlsx(tmp_path / "EMPENHO.xlsx", planilha("novo", CASOS_16_12))
    monkeypatch.setattr(importadores.config, "TG_CSV_URL", "http://127.0.0.1:9/tg.csv")
    avisos: list[str] = []
    assert importadores._conciliar_planilha_empenhos({}, progresso=avisos.append) == 4
    assert any("*** ATENÇÃO" in a and "NÃO aparecem" in a for a in avisos)


def _itens_banco(*operacoes: tuple[str, str]) -> list[dict]:
    return _ne_do_pdf(1, "0", *operacoes)["itens"]


def test_banco_usa_a_fonte_com_mais_operacoes():
    tg = gbc._parse_tg_rows_into_map(iter(planilha("novo", CASOS_16_12)), 2026, is_xlsx=False)["160329:2026NE000313"]
    antigo = {"valor_atual": "147199.53", "itens": _itens_banco(("Inclusão", "147199.53"))}
    assert gbc._aplicar_valor_tg(antigo, tg)
    assert (antigo["valor_atual_c"], antigo["valor_anulado"], antigo["situacao"]) == (21084581, "60001.39", "MISTO")
    assert antigo["itens"][0]["valor_liquido_c"] == 21084581
    assert not gbc._aplicar_valor_tg(antigo, tg), "aplicar de novo não pode duplicar operações"

    novo = {"valor_atual": "210745.81", "itens": _itens_banco(
        ("Inclusão", "147199.53"), ("Reforço", "123647.67"), ("Anulação", "40000.67"), ("Anulação", "20000.72"),
        ("Anulação", "100.00"))}
    assert not gbc._aplicar_valor_tg(novo, tg)
    assert "valor_atual_c" not in novo
