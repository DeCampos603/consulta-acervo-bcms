# -*- coding: utf-8 -*-
"""Monta relatórios EMPENHO sintéticos no formato do Tesouro Gerencial, com os brancos das mesclas."""

from __future__ import annotations

_ANTES = ["UG Executora", "", "NE - Dia Emissão", "NE - Sistema Origem"]
_COLUNAS_DE_DEZEMBRO = ["NE - Núm. Processo", "NE - Indicada RP (S/N)", "NE - Modalidade Licitação", ""]
_DEPOIS = [
    "NE", "Favorecido Doc.", "", "NE - Valor", "NE - Natureza Despesa", "", "NE - PI", "",
    "NE Item", "", "", "NE Item - Valor", "NE Item - Valor Operação", "NE Item - Operação",
    "NE - Tipo", "", "NE - Descrição", "NE - Operação Transf.", "Conta Contábil",
    "622110000", "", "622130100", "", "622130200", "", "622920101", "", "Total", "",
]
LAYOUTS = ("antigo", "novo")
N_MESCLAVEIS_NE = 13  # de "NE" até "NE Item - Valor Operação"; dali em diante o TG repete o valor

# Operações reais (posição de 16/12/2026) das NEs da UG 160329 usadas como caso conhecido.
# NE: (valor líquido, [(item, valor do item, [(operação, valor)])])
CASOS_16_12 = {
    34: ("52255,00", [(1, "52255,00", [("REFORCO", "850,00"), ("INCLUSAO", "51405,00")])]),
    160: ("50000,00", [(1, "50000,00", [("INCLUSAO", "10000,00"), ("REFORCO", "20000,00"), ("REFORCO", "20000,00")])]),
    187: ("0,00", [(1, "0,00", [("INCLUSAO", "232,78"), ("ANULACAO", "232,78")])]),
    313: ("210845,81", [(1, "210845,81", [
        ("ANULACAO", "20000,72"), ("ANULACAO", "40000,67"), ("REFORCO", "123647,67"), ("INCLUSAO", "147199,53"),
    ])]),
}


def cabecalho(layout: str) -> list[list[str]]:
    titulos = _ANTES + (_COLUNAS_DE_DEZEMBRO if layout == "novo" else []) + _DEPOIS
    status = [""] * len(titulos)
    conta = titulos.index("Conta Contábil")
    status[conta] = "NE - Status Geral Assin."
    for i in range(conta + 1, len(titulos)):
        status[i] = ("Movim. Credor Acum. - Moeda Origem" if (i - conta) % 2 else "Saldo - Moeda Origem")
    vazia = [""] * len(titulos)
    return [["EMPENHO", *vazia[1:]], vazia, titulos, vazia, status]


def planilha(layout: str, nes: dict[int, tuple], ug: str = "160329", status: str = "PENDENTE",
             descricao: str = "OBJETO DE TESTE") -> list[list[str]]:
    """Linhas do relatório. Valor igual ao de cima, dentro da mesma mescla, sai em branco como no TG."""
    linhas = cabecalho(layout)
    acima: list[str] = []
    for numero, (valor, itens) in nes.items():
        for seq, valor_item, operacoes in itens:
            for operacao, valor_op in operacoes:
                antes = [ug, "BCMS", "06/03/2026", "COMPRASNET CONTRATOS"]
                if layout == "novo":
                    antes += [f"64619.{numero:06d}/2026-11", "NAO", "06", "DISPENSA DE LICITACAO"]
                cheia = antes + [
                    f"{ug}000012026NE{numero:06d}", "12345678000195", f"FORNECEDOR {numero}", valor,
                    "339039", "SERVICOS", "I3DAFUNADOM", "ADM DE OM",
                    str(seq), f"Item {seq}", "2026", valor_item, valor_op, operacao,
                    "3", "ESTIMATIVO", descricao, "NA", status,
                    "10,00 ", "0,00 ", "99,00 ", "0,00 ", "", "", "99,00 ", "0,00 ", "208,00 ", "0,00 ",
                ]
                fim_mescla = len(antes) + N_MESCLAVEIS_NE
                # A mescla para na primeira coluna que mudou: dali para a direita tudo é escrito.
                muda = next((i for i in range(fim_mescla) if not acima or cheia[i] != acima[i]), fim_mescla)
                linhas.append([""] * muda + cheia[muda:])
                acima = cheia
    linhas.append(["Total"] + [""] * (len(linhas[0]) - 1))
    return linhas


def sem_coluna(linhas: list[list[str]], titulo: str) -> list[list[str]]:
    """O mesmo relatório com o título da coluna trocado, como se o TG a tivesse renomeado."""
    return [["Outra Coisa" if c == titulo else c for c in linha] for linha in linhas]
