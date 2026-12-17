# -*- coding: utf-8 -*-
"""Motor local de geração de peças e montagem de processos de empenho — BCMS.

Gera individualmente ou em processo unificado (Etapa 1 ou Processo Completo):
  - Capa de Processo (padrão oficial BCMS)
  - Termo de Abertura (datado da Requisição / DIEx)
  - Termo de Encerramento (datado da assinatura do Ordenador de Despesa)
  - Índice automático calculado pela contagem real de páginas
  - Carimbo circular "Fls. NN" (opcional, ativável/desativável, com rubrica opcional)

Capa e Índice não recebem número de folha. O Termo de Abertura é a Fl. 01.
"""

from __future__ import annotations

import io
import math
import re
from dataclasses import dataclass
from datetime import date
from pathlib import Path

import numpy as np
import pymupdf
from PIL import Image, ImageDraw, ImageFont

PROJETO_DIR = Path(__file__).resolve().parent.parent
BRASAO_PADRAO = PROJETO_DIR / "site" / "assets" / "brasao_armas.png"
RUBRICA_PADRAO = PROJETO_DIR / "site" / "assets" / "rubrica.png"
FONTES_WIN = Path("C:/Windows/Fonts")
F_TIMES = FONTES_WIN / "times.ttf"
F_TIMES_B = FONTES_WIN / "timesbd.ttf"
F_ARIAL_B = FONTES_WIN / "arialbd.ttf"
F_MANUSCRITO = FONTES_WIN / "Inkfree.ttf"

A4_W = 595.0
A4_H = 842.0

CABECALHO_BCMS = [
    "MINISTÉRIO DA DEFESA",
    "EXÉRCITO BRASILEIRO",
    "COLOG          Ba Ap Log",
    "BATALHÃO CENTRAL DE MANUTENÇÃO E SUPRIMENTO",
    "(Batalhão Marechal Dutra)",
]
TEXTO_CARIMBO = "BATALHÃO CENTRAL DE MANUTENÇÃO E SUPRIMENTO"

MESES_EXTENSO = {
    1: "janeiro",
    2: "fevereiro",
    3: "março",
    4: "abril",
    5: "maio",
    6: "junho",
    7: "julho",
    8: "agosto",
    9: "setembro",
    10: "outubro",
    11: "novembro",
    12: "dezembro",
}

DIAS_EXTENSO = {
    1: "primeiro",
    2: "dois",
    3: "três",
    4: "quatro",
    5: "cinco",
    6: "seis",
    7: "sete",
    8: "oito",
    9: "nove",
    10: "dez",
    11: "onze",
    12: "doze",
    13: "treze",
    14: "quatorze",
    15: "quinze",
    16: "dezesseis",
    17: "dezessete",
    18: "dezoito",
    19: "dezenove",
    20: "vinte",
    21: "vinte e um",
    22: "vinte e dois",
    23: "vinte e três",
    24: "vinte e quatro",
    25: "vinte e cinco",
    26: "vinte e seis",
    27: "vinte e sete",
    28: "vinte e oito",
    29: "vinte e nove",
    30: "trinta",
    31: "trinta e um",
}


def _parse_iso(data_iso: str) -> date:
    s = str(data_iso or "").strip()
    if re.fullmatch(r"\d{2}/\d{2}/\d{4}", s):
        d, m, y = s.split("/")
        return date(int(y), int(m), int(d))
    return date.fromisoformat(s[:10])


def data_por_extenso_abertura(data_iso: str) -> str:
    dt = _parse_iso(data_iso)
    mes = MESES_EXTENSO[dt.month]
    if dt.day == 1:
        return f"Ao primeiro dia do mês de {mes} de {dt.year}"
    return f"Aos {DIAS_EXTENSO[dt.day]} dias do mês de {mes} de {dt.year}"


def data_por_extenso_encerramento(data_iso: str) -> tuple[str, str]:
    dt = _parse_iso(data_iso)
    mes = MESES_EXTENSO[dt.month]
    if dt.day == 1:
        abert = f"Ao primeiro dia do mês de {mes} do ano de {dt.year}"
    else:
        abert = f"Aos {DIAS_EXTENSO[dt.day]} dias do mês de {mes} do ano de {dt.year}"
    fecho = f"{dt.day:02d} de {mes} de {dt.year}"
    return abert, fecho


def formatar_codigo_capa(ug: str, numeros_ne: list[int | str]) -> str:
    unicos = sorted(
        {
            int(s)
            for n in numeros_ne
            for s in [re.sub(r"\D", "", str(n or ""))]
            if s
        }
    )
    nums_fmt = [f"{v:03d}" if v < 1000 else str(v) for v in unicos]
    nums_str = " ".join(nums_fmt) if nums_fmt else "—"
    ug_limpa = re.sub(r"\D", "", str(ug or "")) or "160329"
    return f"NE {nums_str} ({ug_limpa})"


def compactar_faixas_ne(ug: str, numeros_ne: list[int | str]) -> str:
    unicos = sorted(
        {
            int(s)
            for n in numeros_ne
            for s in [re.sub(r"\D", "", str(n or ""))]
            if s
        }
    )
    ug_limpa = re.sub(r"\D", "", str(ug or "")) or "160329"
    if not unicos:
        return f"NE — ({ug_limpa})"

    def _fmt(v: int) -> str:
        return f"{v:03d}" if v < 1000 else str(v)

    partes: list[str] = []
    ini = fim = unicos[0]

    def _flush() -> None:
        if fim - ini >= 2:
            partes.append(f"{_fmt(ini)} a {_fmt(fim)}")
        elif fim == ini + 1:
            partes.append(_fmt(ini))
            partes.append(_fmt(fim))
        else:
            partes.append(_fmt(ini))

    for val in unicos[1:]:
        if val == fim + 1:
            fim = val
        else:
            _flush()
            ini = fim = val
    _flush()
    return f"NE {', '.join(partes)} ({ug_limpa})"


_FONTE_CACHE: dict[Path, pymupdf.Font] = {}


def _largura_texto(texto: str, fonte_path: Path | None, tam: float, fallback_builtin: str = "times") -> float:
    if fonte_path and fonte_path.is_file():
        f = _FONTE_CACHE.get(fonte_path)
        if f is None:
            f = _FONTE_CACHE[fonte_path] = pymupdf.Font(fontfile=str(fonte_path))
        return f.text_length(texto, fontsize=tam)
    return pymupdf.Font(fallback_builtin).text_length(texto, fontsize=tam)


def _registrar_fontes(pg: pymupdf.Page) -> tuple[str, str]:
    if F_TIMES.is_file() and F_TIMES_B.is_file():
        pg.insert_font(fontname="tnr", fontfile=str(F_TIMES))
        pg.insert_font(fontname="tnrb", fontfile=str(F_TIMES_B))
        return "tnr", "tnrb"
    return "tiro", "tibo"


def _desenhar_cabecalho(pg: pymupdf.Page, brasao_path: Path | None, y_brasao: float = 72.0) -> float:
    fn_reg, fn_bold = _registrar_fontes(pg)
    cx = pg.rect.width / 2
    b_path = brasao_path if (brasao_path and Path(brasao_path).is_file()) else BRASAO_PADRAO
    if b_path and Path(b_path).is_file():
        lado = 48.0
        pg.insert_image(pymupdf.Rect(cx - lado / 2, y_brasao, cx + lado / 2, y_brasao + lado), filename=str(b_path))
    y = y_brasao + 62.0
    for linha in CABECALHO_BCMS:
        tam = 9.5 if linha.startswith("(") else 10.0
        w = _largura_texto(linha, F_TIMES_B if fn_bold == "tnrb" else None, tam, "tibo")
        pg.insert_text((cx - w / 2, y), linha, fontname=fn_bold, fontsize=tam)
        y += 12.0
    return y


def _quebrar_linhas(texto: str, largura_max: float, fonte_path: Path | None, tam: float) -> list[str]:
    palavras = re.sub(r"\s+", " ", str(texto or "")).strip().split(" ")
    linhas: list[str] = []
    atual = ""
    for pal in palavras:
        if not pal:
            continue
        cand = f"{atual} {pal}".strip() if atual else pal
        if _largura_texto(cand, fonte_path, tam) <= largura_max:
            atual = cand
        else:
            if atual:
                linhas.append(atual)
            atual = pal
    if atual:
        linhas.append(atual)
    return linhas or [""]


def gerar_capa_pdf(
    ug: str,
    numeros_ne: list[int | str],
    objeto: str,
    fundamento_legal: str = "Fundamentada na Lei 14.133/2021.",
    brasao_path: Path | None = None,
    codigo_capa: str = "",
) -> bytes:
    """Gera o PDF da Capa de Processo seguindo o modelo oficial do BCMS."""
    doc = pymupdf.open()
    pg = doc.new_page(width=A4_W, height=A4_H)
    fn_reg, fn_bold = _registrar_fontes(pg)
    f_reg_path = F_TIMES if fn_reg == "tnr" else None
    f_bld_path = F_TIMES_B if fn_bold == "tnrb" else None
    cx = A4_W / 2

    # Moldura externa institucional discreta (como no modelo oficial)
    pg.draw_rect(pymupdf.Rect(38, 42, A4_W - 38, A4_H - 42), width=1.1)
    pg.draw_rect(pymupdf.Rect(42, 46, A4_W - 42, A4_H - 46), width=0.5)

    # Identificador confinado à moldura (quebra em linhas e reduz fonte se necessário)
    cod_txt = (codigo_capa or "").strip() or formatar_codigo_capa(ug, numeros_ne)
    x_min_cod = 56.0
    x_max_cod = A4_W - 56.0
    max_w_cod = x_max_cod - x_min_cod

    cod_sz = 10.5
    linhas_cod = _quebrar_linhas(cod_txt, max_w_cod, f_bld_path, cod_sz)
    if len(linhas_cod) > 1:
        cod_sz = 9.5
        linhas_cod = _quebrar_linhas(cod_txt, max_w_cod, f_bld_path, cod_sz)
        if len(linhas_cod) > 3:
            cod_sz = 8.5
            linhas_cod = _quebrar_linhas(cod_txt, max_w_cod, f_bld_path, cod_sz)

    y_cod = 74.0
    cod_lh = cod_sz + 3.0
    invade_centro = False
    for l_cod in linhas_cod:
        w_cod = _largura_texto(l_cod, f_bld_path, cod_sz, "tibo")
        x_cod = max(x_min_cod, x_max_cod - w_cod)
        if x_cod < cx + 32.0:
            invade_centro = True
        pg.insert_text((x_cod, y_cod), l_cod, fontname=fn_bold, fontsize=cod_sz)
        y_cod += cod_lh

    y_fim_cod = y_cod - cod_lh
    y_brasao = 84.0 if (not invade_centro and len(linhas_cod) == 1) else max(84.0, y_fim_cod + 14.0)
    compacto = y_brasao > 110.0

    y = _desenhar_cabecalho(pg, brasao_path, y_brasao=y_brasao)
    y += 14.0 if compacto else 22.0

    for txt, fn, fp, sz in (
        ("BATALHÃO CENTRAL DE MANUTENÇÃO E SUPRIMENTO", fn_reg, f_reg_path, 10.5),
        ("CNPJ 09.615.726/0001-03", fn_bold, f_bld_path, 10.5),
    ):
        w = _largura_texto(txt, fp, sz)
        pg.insert_text((cx - w / 2, y), txt, fontname=fn, fontsize=sz)
        y += 14.0

    y += 14.0 if compacto else 22.0
    for txt, sz in (("SETOR DE LICITAÇÕES", 16.0), ("CAPA DE PROCESSO", 16.0)):
        w = _largura_texto(txt, f_bld_path, sz, "tibo")
        pg.insert_text((cx - w / 2, y), txt, fontname=fn_bold, fontsize=sz)
        y += 28.0 if compacto else 34.0

    y += 14.0 if compacto else 24.0
    margem_x = 68.0
    largura_util = A4_W - 2 * margem_x
    obj_txt = (objeto or "").strip() or "AQUISIÇÃO DE MATERIAL / PRESTAÇÃO DE SERVIÇO"
    linhas_obj = _quebrar_linhas(f"Objeto: {obj_txt}", largura_util, f_bld_path, 11.0)
    for idx, l in enumerate(linhas_obj):
        if idx == 0 and l.startswith("Objeto: "):
            prefix = "Objeto: "
            w_pref = _largura_texto(prefix, f_bld_path, 11.0, "tibo")
            pg.insert_text((margem_x, y), prefix, fontname=fn_bold, fontsize=11.0)
            pg.insert_text((margem_x + w_pref, y), l[len(prefix):], fontname=fn_bold, fontsize=11.0)
        else:
            pg.insert_text((margem_x, y), l, fontname=fn_bold, fontsize=11.0)
        y += 16.0

    y += 10.0
    fund_txt = (fundamento_legal or "Fundamentada na Lei 14.133/2021.").strip()
    linhas_fund = _quebrar_linhas(f"Fundamento Legal: {fund_txt}", largura_util, f_reg_path, 11.0)
    for idx, l in enumerate(linhas_fund):
        if idx == 0 and l.startswith("Fundamento Legal: "):
            prefix = "Fundamento Legal: "
            w_pref = _largura_texto(prefix, f_bld_path, 11.0, "tibo")
            pg.insert_text((margem_x, y), prefix, fontname=fn_bold, fontsize=11.0)
            pg.insert_text((margem_x + w_pref, y), l[len(prefix):], fontname=fn_reg, fontsize=11.0)
        else:
            pg.insert_text((margem_x, y), l, fontname=fn_reg, fontsize=11.0)
        y += 16.0

    rodape = "Rio de Janeiro/RJ – Brasil"
    w_rod = _largura_texto(rodape, f_bld_path, 10.5, "tibo")
    pg.insert_text((cx - w_rod / 2, A4_H - 96), rodape, fontname=fn_bold, fontsize=10.5)

    out = doc.tobytes(deflate=True)
    doc.close()
    return out


def gerar_termo_abertura_pdf(
    data_requisicao_iso: str,
    signatario_nome: str = "RAPHAEL MARTINS DE ARAUJO PAES",
    signatario_posto: str = "Cap",
    signatario_cargo: str = "Presidente da Comissão Permanente de Licitações",
    brasao_path: Path | None = None,
    aplicar_carimbo: bool = True,
    numerar_carimbo: bool = True,
    aplicar_rubrica: bool = True,
    rubrica_path: Path | None = None,
) -> bytes:
    """Gera Termo de Abertura datado da Requisição / DIEx."""
    doc = pymupdf.open()
    pg = doc.new_page(width=A4_W, height=A4_H)
    fn_reg, fn_bold = _registrar_fontes(pg)
    f_reg_path = F_TIMES if fn_reg == "tnr" else None
    f_bld_path = F_TIMES_B if fn_bold == "tnrb" else None
    cx = A4_W / 2

    y = _desenhar_cabecalho(pg, brasao_path, y_brasao=78.0)
    y += 42.0
    titulo = "TERMO DE ABERTURA"
    wt = _largura_texto(titulo, f_bld_path, 12.0, "tibo")
    pg.insert_text((cx - wt / 2, y), titulo, fontname=fn_bold, fontsize=12.0)
    pg.draw_line((cx - wt / 2, y + 2), (cx + wt / 2, y + 2), width=0.8)

    y += 48.0
    data_ext = data_por_extenso_abertura(data_requisicao_iso)
    posto_upper = (signatario_posto or "Cap").strip()
    nome_clean = (signatario_nome or "RAPHAEL MARTINS DE ARAUJO PAES").strip()
    corpo = (
        f"{data_ext}, procedi à abertura do volume, do presente processo, "
        f"a qual eu, {posto_upper} {nome_clean} subscrevo e assino."
    )
    margem = 72.0
    linhas = _quebrar_linhas(corpo, A4_W - 2 * margem, f_reg_path, 12.0)
    for i, l in enumerate(linhas):
        x = margem + (28.0 if i == 0 else 0.0)
        pg.insert_text((x, y), l, fontname=fn_reg, fontsize=12.0)
        y += 20.0

    y += 72.0
    assin = f"{nome_clean} – {posto_upper.upper()}"
    w_ass = _largura_texto(assin, f_bld_path, 11.0, "tibo")
    pg.draw_line((cx - 140, y - 16), (cx + 140, y - 16), width=0.7)
    pg.insert_text((cx - w_ass / 2, y), assin, fontname=fn_bold, fontsize=11.0)
    cargo = (signatario_cargo or "Presidente da Comissão Permanente de Licitações").strip()
    w_cargo = _largura_texto(cargo, f_reg_path, 11.0, "tiro")
    pg.insert_text((cx - w_cargo / 2, y + 15), cargo, fontname=fn_reg, fontsize=11.0)

    if aplicar_carimbo:
        _aplicar_carimbo_pagina(
            pg,
            gerar_carimbo_png(
                1 if numerar_carimbo else None,
                rubrica_path=rubrica_path,
                aplicar_rubrica=aplicar_rubrica,
            ),
        )

    out = doc.tobytes(deflate=True)
    doc.close()
    return out


def gerar_termo_encerramento_pdf(
    data_assinatura_od_iso: str,
    signatario_nome: str = "RAPHAEL MARTINS DE ARAUJO PAES",
    signatario_posto: str = "Cap",
    signatario_cargo: str = "Presidente da Comissão Permanente de Licitações",
    brasao_path: Path | None = None,
    aplicar_carimbo: bool = True,
    numero_folha: int | None = None,
    aplicar_rubrica: bool = True,
    rubrica_path: Path | None = None,
) -> bytes:
    """Gera Termo de Encerramento datado da assinatura do empenho pelo Ordenador de Despesa."""
    doc = pymupdf.open()
    pg = doc.new_page(width=A4_W, height=A4_H)
    fn_reg, fn_bold = _registrar_fontes(pg)
    f_reg_path = F_TIMES if fn_reg == "tnr" else None
    f_bld_path = F_TIMES_B if fn_bold == "tnrb" else None
    cx = A4_W / 2

    y = _desenhar_cabecalho(pg, brasao_path, y_brasao=78.0)
    y += 42.0
    titulo = "TERMO DE ENCERRAMENTO"
    wt = _largura_texto(titulo, f_bld_path, 12.0, "tibo")
    pg.insert_text((cx - wt / 2, y), titulo, fontname=fn_bold, fontsize=12.0)
    pg.draw_line((cx - wt / 2, y + 2), (cx + wt / 2, y + 2), width=0.8)

    y += 44.0
    abert_ext, fecho_ext = data_por_extenso_encerramento(data_assinatura_od_iso)
    posto = (signatario_posto or "Cap").strip()
    nome_clean = (signatario_nome or "RAPHAEL MARTINS DE ARAUJO PAES").strip()
    cargo = (signatario_cargo or "Presidente da Comissão Permanente de Licitações").strip()
    corpo = (
        f"{abert_ext}, nesta cidade do Rio de Janeiro, RJ, no Batalhão Central de Manutenção e Suprimento, "
        f"procedo o encerramento do presente processo. Eu, {nome_clean} - {posto}, {cargo} "
        f"designado pelo Ordenador de Despesas, que o escrevi e subscrevo-me na forma regulamentar."
    )
    margem = 72.0
    linhas = _quebrar_linhas(corpo, A4_W - 2 * margem, f_reg_path, 12.0)
    for i, l in enumerate(linhas):
        x = margem + (28.0 if i == 0 else 0.0)
        pg.insert_text((x, y), l, fontname=fn_reg, fontsize=12.0)
        y += 20.0

    y += 28.0
    local_data = f"Rio de Janeiro, RJ, {fecho_ext}."
    pg.insert_text((margem + 28.0, y), local_data, fontname=fn_reg, fontsize=12.0)

    y += 72.0
    assin = f"{nome_clean} - {posto}"
    w_ass = _largura_texto(assin, f_bld_path, 11.0, "tibo")
    pg.draw_line((cx - 140, y - 16), (cx + 140, y - 16), width=0.7)
    pg.insert_text((cx - w_ass / 2, y), assin, fontname=fn_bold, fontsize=11.0)
    w_cargo = _largura_texto(cargo, f_reg_path, 11.0, "tiro")
    pg.insert_text((cx - w_cargo / 2, y + 15), cargo, fontname=fn_reg, fontsize=11.0)

    if aplicar_carimbo:
        _aplicar_carimbo_pagina(
            pg,
            gerar_carimbo_png(
                numero_folha,
                rubrica_path=rubrica_path,
                aplicar_rubrica=aplicar_rubrica,
            ),
        )

    out = doc.tobytes(deflate=True)
    doc.close()
    return out


def gerar_indice_pdf(
    itens: list[tuple[int, str, str]],
    brasao_path: Path | None = None,
) -> bytes:
    """Gera a folha de Índice no padrão oficial (Nº ORDEM | DOCUMENTOS | PÁGINAS + 4 linhas vazias)."""
    doc = pymupdf.open()
    pg = doc.new_page(width=A4_W, height=A4_H)
    fn_reg, fn_bold = _registrar_fontes(pg)
    f_reg_path = F_TIMES if fn_reg == "tnr" else None
    f_bld_path = F_TIMES_B if fn_bold == "tnrb" else None
    cx = A4_W / 2

    y = _desenhar_cabecalho(pg, brasao_path, y_brasao=78.0)
    y += 16.0
    titulo = "ÍNDICE"
    wt = _largura_texto(titulo, f_reg_path, 11.0, "tiro")
    pg.insert_text((cx - wt / 2, y), titulo, fontname=fn_reg, fontsize=11.0)
    pg.draw_line((cx - wt / 2, y + 1.6), (cx + wt / 2, y + 1.6), width=0.6)

    x0, x1, x2, x3 = 50.0, 132.0, 448.0, 545.0
    lh = 17.5
    y = y + 30.0
    linhas = [("Nº ORDEM", "DOCUMENTOS", "PÁGINAS")] + [
        (f"{ordem:02d}", doc_nome, pags) for ordem, doc_nome, pags in itens
    ] + [("", "", "")] * 4

    topo = y
    for k, (a, b, c) in enumerate(linhas):
        alt = lh * (1.6 if k == len(linhas) - 1 else 1.0)
        base = y + lh * 0.7
        for texto, xa, xb in ((a, x0, x1), (b, x1, x2), (c, x2, x3)):
            if texto:
                w = _largura_texto(texto, f_reg_path if k > 0 else f_bld_path, 10.0)
                pg.insert_text(((xa + xb) / 2 - w / 2, base), texto, fontname=fn_reg if k > 0 else fn_bold, fontsize=10.0)
        y += alt
        pg.draw_line((x0, y), (x3, y), width=0.6)
    pg.draw_line((x0, topo), (x3, topo), width=0.6)
    for x in (x0, x1, x2, x3):
        pg.draw_line((x, topo), (x, y), width=0.6)

    out = doc.tobytes(deflate=True)
    doc.close()
    return out


def _pil_fonte(caminho: Path, tam: int):
    try:
        return ImageFont.truetype(str(caminho), tam)
    except OSError:
        return ImageFont.load_default()


_RUBRICA_CACHE: dict[str, tuple[float, Image.Image]] = {}


def _carregar_rubrica_pil(rubrica_path: Path | None) -> Image.Image | None:
    alvo = Path(rubrica_path) if rubrica_path else RUBRICA_PADRAO
    if not alvo.is_file():
        return None
    try:
        resolved = alvo.resolve()
        mtime = resolved.stat().st_mtime
        key = str(resolved)
        cached = _RUBRICA_CACHE.get(key)
        if cached and cached[0] == mtime:
            return cached[1]
        with Image.open(resolved) as im:
            rgba = im.convert("RGBA")
        _RUBRICA_CACHE[key] = (mtime, rgba)
        return rgba
    except OSError:
        return None


def gerar_carimbo_png(
    numero: int | None = None,
    rubrica_path: Path | None = None,
    aplicar_rubrica: bool = True,
    px: int = 480,
) -> bytes:
    """Gera carimbo circular PNG transparente com 'Fls. NN' (ou linha em branco) e rubrica automática opcional."""
    escala = 4
    S = px * escala
    tinta = (28, 38, 92, 255)
    caneta = (25, 55, 170, 255)
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    c = S / 2
    r_ext = S * 0.47
    d.ellipse([c - r_ext, c - r_ext, c + r_ext, c + r_ext], outline=tinta, width=int(S * 0.028))

    r_txt = S * 0.375
    tam = int(S * 0.085)
    while True:
        f_arco = _pil_fonte(F_ARIAL_B, tam)
        larguras = [d.textlength(ch, font=f_arco) * 1.04 for ch in TEXTO_CARIMBO]
        if sum(larguras) / r_txt <= math.radians(300) or tam < 20:
            break
        tam -= 4
    span = sum(larguras) / r_txt
    ang = -math.pi / 2 - span / 2
    for ch, lw in zip(TEXTO_CARIMBO, larguras):
        passo = lw / r_txt
        meio = ang + passo / 2
        x = c + r_txt * math.cos(meio)
        y = c + r_txt * math.sin(meio)
        tile = Image.new("RGBA", (int(S * 0.13), int(S * 0.13)), (0, 0, 0, 0))
        ImageDraw.Draw(tile).text((tile.width / 2, tile.height / 2), ch, font=f_arco, fill=tinta, anchor="mm")
        tile = tile.rotate(-math.degrees(meio) - 90, resample=Image.BICUBIC)
        img.alpha_composite(tile, (int(x - tile.width / 2), int(y - tile.height / 2)))
        ang += passo

    f_fls = _pil_fonte(F_ARIAL_B, int(S * 0.095))
    x_fls = c - S * 0.25
    y1 = c - S * 0.02
    d.text((x_fls, y1), "Fls.", font=f_fls, fill=tinta, anchor="ls")
    lw = int(S * 0.014)
    d.line([x_fls + S * 0.15, y1 + lw, c + S * 0.27, y1 + lw], fill=tinta, width=lw)
    y2 = c + S * 0.2
    d.line([c - S * 0.25, y2, c + S * 0.27, y2], fill=tinta, width=lw)

    if numero is not None:
        f_num = _pil_fonte(F_MANUSCRITO, int(S * 0.17))
        d.text((c + S * 0.06, y1 - S * 0.005), f"{numero:02d}", font=f_num, fill=caneta, anchor="ms")

    if aplicar_rubrica:
        rub_img = _carregar_rubrica_pil(rubrica_path)
        if rub_img is not None and rub_img.width > 0 and rub_img.height > 0:
            max_h = int(S * 0.235)
            max_w = int(S * 0.44)
            ratio = min(max_w / rub_img.width, max_h / rub_img.height)
            rw = max(1, int(round(rub_img.width * ratio)))
            rh = max(1, int(round(rub_img.height * ratio)))
            rub_rs = rub_img.resize((rw, rh), Image.LANCZOS)
            rx = int(round(c + S * 0.01 - rw / 2))
            ry = int(round(y2 + S * 0.055 - rh))
            img.alpha_composite(rub_rs, (rx, ry))

    img = img.rotate(-6, resample=Image.BICUBIC).resize((px, px), Image.LANCZOS)
    a = np.asarray(img).copy()
    a[..., 3] = (a[..., 3].astype(np.float32) * 0.88).astype(np.uint8)
    buf = io.BytesIO()
    Image.fromarray(a).save(buf, "PNG")
    return buf.getvalue()


def _aplicar_carimbo_pagina(page: pymupdf.Page, png_bytes: bytes) -> None:
    vr = page.rect
    diam = 78.0
    m_dir, m_topo = 16.0, 14.0
    alvo = pymupdf.Rect(vr.x1 - m_dir - diam, vr.y0 + m_topo, vr.x1 - m_dir, vr.y0 + m_topo + diam)
    rect = alvo * page.derotation_matrix
    rect.normalize()
    page.insert_image(rect, stream=png_bytes, rotate=page.rotation, overlay=True, keep_proportion=True)


@dataclass
class PecaMontagem:
    rotulo: str
    pdf_bytes: bytes = b""
    pular_carimbo: bool = False
    somente_contar: bool = False
    qtd_paginas: int | None = None


def _peca_tem_conteudo(peca: PecaMontagem) -> bool:
    if peca.pdf_bytes:
        return True
    return bool(peca.somente_contar and peca.qtd_paginas and int(peca.qtd_paginas) > 0)


def montar_processo_completo(
    capa_bytes: bytes | None,
    pecas: list[PecaMontagem],
    incluir_indice: bool = True,
    aplicar_carimbo: bool = True,
    numerar_carimbo: bool = True,
    aplicar_rubrica: bool = True,
    reservar_folhas_requisicao: int = 0,
    reservar_folhas_nc: int = 0,
    reservar_folhas_certidoes: int = 0,
    reservar_folhas_ne: int = 0,
    rotulo_requisicao: str = "Requisição",
    rubrica_path: Path | None = None,
    brasao_path: Path | None = None,
) -> dict:
    """Monta processo digital (Etapa 1, Etapa 2 Fechamento ou Completo), calcula índice e carimba folhas."""
    out = pymupdf.open()
    tem_capa = capa_bytes is not None
    if capa_bytes is not None:
        with pymupdf.open(stream=capa_bytes, filetype="pdf") as c_doc:
            out.insert_pdf(c_doc, from_page=0, to_page=0)

    itens_indice: list[tuple[int, str, str]] = []
    folha_atual = 0
    ordem = 0
    paginas_carimbar: list[tuple[int, int]] = []  # (idx_pagina_out, numero_folha)

    rot_req = (rotulo_requisicao or "Requisição").strip() or "Requisição"
    rotulos_req = {"Requisição", "Requisição de Reforço", "Requisição de Anulação", rot_req}
    rotulos_nc = {"Nota de crédito", "Notas de crédito"}

    reserva_req_qtd = max(0, min(50, int(reservar_folhas_requisicao or 0)))
    reserva_nc_qtd = max(0, min(50, int(reservar_folhas_nc or 0)))
    reserva_cert_qtd = max(0, min(50, int(reservar_folhas_certidoes or 0)))
    reserva_ne_qtd = max(0, min(50, int(reservar_folhas_ne or 0)))
    tem_peca_req = any(p.rotulo in rotulos_req and _peca_tem_conteudo(p) for p in pecas)
    tem_peca_nc = any(p.rotulo in rotulos_nc and _peca_tem_conteudo(p) for p in pecas)
    tem_peca_cert = any(p.rotulo == "Certidões" and _peca_tem_conteudo(p) for p in pecas)
    tem_peca_ne = any(p.rotulo == "Notas de Empenho" and _peca_tem_conteudo(p) for p in pecas)
    tem_termo_abert = any(p.rotulo == "Termo de Abertura" and _peca_tem_conteudo(p) for p in pecas)
    reserva_req_aplicada = False
    reserva_nc_aplicada = False
    reserva_cert_aplicada = False
    reserva_ne_aplicada = False

    def _registrar_no_indice(rotulo: str, qtd: int) -> None:
        nonlocal folha_atual, ordem
        fl_ini = folha_atual + 1
        folha_atual += qtd
        fl_fim = folha_atual
        faixa = f"{fl_ini:02d}" if fl_ini == fl_fim else f"{fl_ini:02d}–{fl_fim:02d}"
        if itens_indice and itens_indice[-1][1] == rotulo:
            old_ord, old_rot, old_faixa = itens_indice[-1]
            old_start = old_faixa.split("–")[0]
            itens_indice[-1] = (old_ord, old_rot, f"{old_start}–{fl_fim:02d}")
        else:
            ordem += 1
            itens_indice.append((ordem, rotulo, faixa))

    def _aplicar_reserva_req() -> None:
        nonlocal reserva_req_aplicada
        if reserva_req_aplicada or tem_peca_req or reserva_req_qtd <= 0:
            return
        reserva_req_aplicada = True
        _registrar_no_indice(rot_req, reserva_req_qtd)

    def _aplicar_reserva_nc() -> None:
        nonlocal reserva_nc_aplicada
        if reserva_nc_aplicada or tem_peca_nc or reserva_nc_qtd <= 0:
            return
        reserva_nc_aplicada = True
        _registrar_no_indice("Nota de crédito", reserva_nc_qtd)

    def _aplicar_reserva_cert() -> None:
        nonlocal reserva_cert_aplicada
        if reserva_cert_aplicada or tem_peca_cert or reserva_cert_qtd <= 0:
            return
        reserva_cert_aplicada = True
        _registrar_no_indice("Certidões", reserva_cert_qtd)

    def _aplicar_reserva_ne() -> None:
        nonlocal reserva_ne_aplicada
        if reserva_ne_aplicada or tem_peca_ne or reserva_ne_qtd <= 0:
            return
        reserva_ne_aplicada = True
        _registrar_no_indice("Notas de Empenho", reserva_ne_qtd)

    if not tem_termo_abert:
        _aplicar_reserva_req()

    for peca in pecas:
        if not _peca_tem_conteudo(peca):
            continue
        if peca.rotulo != "Termo de Abertura" and peca.rotulo not in rotulos_req:
            _aplicar_reserva_nc()
        if peca.rotulo == "Notas de Empenho":
            _aplicar_reserva_cert()
        if peca.rotulo == "Termo de Encerramento":
            _aplicar_reserva_cert()
            _aplicar_reserva_ne()
        if peca.somente_contar:
            qtd = int(peca.qtd_paginas or 0)
            if qtd <= 0 and peca.pdf_bytes:
                with pymupdf.open(stream=peca.pdf_bytes, filetype="pdf") as src:
                    qtd = len(src)
            if qtd <= 0:
                continue
            _registrar_no_indice(peca.rotulo, qtd)
        else:
            with pymupdf.open(stream=peca.pdf_bytes, filetype="pdf") as src:
                qtd = len(src)
                if qtd == 0:
                    continue
                ini_idx = len(out)
                out.insert_pdf(src)
            for k in range(qtd):
                if not peca.pular_carimbo:
                    paginas_carimbar.append((ini_idx + k, folha_atual + 1 + k))
            _registrar_no_indice(peca.rotulo, qtd)
        if peca.rotulo == "Termo de Abertura":
            _aplicar_reserva_req()

    _aplicar_reserva_nc()
    _aplicar_reserva_cert()
    _aplicar_reserva_ne()

    if aplicar_carimbo and paginas_carimbar:
        carimbo_branco = (
            None
            if numerar_carimbo
            else gerar_carimbo_png(None, rubrica_path=rubrica_path, aplicar_rubrica=aplicar_rubrica)
        )
        for pg_idx, fl_num in paginas_carimbar:
            png_bytes = (
                gerar_carimbo_png(fl_num, rubrica_path=rubrica_path, aplicar_rubrica=aplicar_rubrica)
                if numerar_carimbo
                else carimbo_branco
            )
            _aplicar_carimbo_pagina(out[pg_idx], png_bytes)

    if incluir_indice and itens_indice:
        idx_bytes = gerar_indice_pdf(itens_indice, brasao_path=brasao_path)
        pos_indice = 1 if tem_capa else 0
        with pymupdf.open(stream=idx_bytes, filetype="pdf") as idx_doc:
            if pos_indice >= len(out):
                out.insert_pdf(idx_doc, from_page=0, to_page=0)
            else:
                out.insert_pdf(idx_doc, from_page=0, to_page=0, start_at=pos_indice)

    if len(out) == 0:
        out.close()
        raise ValueError("Nenhuma página selecionada para gerar o PDF.")

    pdf_final = out.tobytes(garbage=3, deflate=True)
    total_pags = len(out)
    out.close()

    return {
        "pdf_bytes": pdf_final,
        "total_paginas": total_pags,
        "total_folhas": folha_atual,
        "indice": [{"ordem": o, "documento": d, "paginas": p} for o, d, p in itens_indice],
    }
