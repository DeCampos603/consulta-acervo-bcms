# -*- coding: utf-8 -*-
"""Gerador do Banco de Dados Unificado de Consulta (NE + NC + Certidões + TG) — BCMS.

Consolida em `<Acervo>/banco_consulta_bcms.json` (direto no Google Drive,
fora de qualquer pasta versionada no Git/GitHub):
  1. Notas de Empenho (NEs) — PDFs oficiais do SIAFI (`nes.json` + releitura de PDFs novos),
     mescladas com o histórico do Tesouro Gerencial (`tg_csv_url` / `EMPENHO.xlsx`) para expor
     inclusive NEs emitidas e ainda pendentes de assinatura pelo Ordenador de Despesas (OD),
     enriquecidas com data de assinatura do OD, liquidação/pagamento (`Dashboard-Credito-BCMS`),
     vínculos para Requisições, Processos Escaneados/Montados, Empenhos GVA, agrupamento por
     DIEx/Requisição (`nes_mesma_requisicao`) e cruzamento automático com Certidões.
  2. Notas de Crédito (NCs) — PDFs oficiais do SIAFI (`ncs.json` + releitura de PDFs novos),
     enriquecidas com saldos de execução (`credito.json` / `Dashboard-Credito-BCMS`), nomes
     oficiais de UASGs (`uasgs.json`), descrições de PI/ND e vínculo reverso para NEs.
  3. Certidões de Fornecedores (`Certidoes/`) — espelhadas por cópia a partir de
     `Acervo-Certidoes-Fornecedores/`, indexadas sem qualquer CPF (LGPD) e confrontadas com
     a data exata de emissão de cada NE.

Uso:
  py -3 -X utf8 scripts/gerar_banco_consulta.py
  py -3 -X utf8 scripts/gerar_banco_consulta.py --acervo "G:\\Meu Drive\\SISTEMAS-BCMS\\Acervo-Empenhos-BCMS-2027"
  py -3 -X utf8 scripts/gerar_banco_consulta.py --reler-pdfs
"""

from __future__ import annotations

import argparse
import csv
import io
import json
import os
import re
import shutil
import sys
import urllib.request
from collections import Counter, defaultdict
from datetime import date, datetime
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation
from pathlib import Path

PROJETO_ROOT = Path(__file__).resolve().parent.parent
SCRIPTS_DIR = Path(__file__).resolve().parent
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

from leitor_tg import LayoutTGError, ler_linhas, parece_html  # noqa: E402

REPO_ROOT = PROJETO_ROOT.parent
DEFAULT_ENV_PATH = PROJETO_ROOT / ".env"
DEFAULT_ACERVO = REPO_ROOT / "Acervo-Empenhos-BCMS-2026"
DEFAULT_REQ_PROJETO = REPO_ROOT / "Requisicoes-Empenho-BCMS"
DEFAULT_REQ_DADOS = DEFAULT_REQ_PROJETO / "dados"
DEFAULT_DASH_JSON = REPO_ROOT / "Dashboard-Credito-BCMS" / "data" / "data.json"
DEFAULT_CERT_GLOBAL = REPO_ROOT / "Acervo-Certidoes-Fornecedores"
DEFAULT_SAIDA = DEFAULT_ACERVO / "banco_consulta_bcms.json"

TG_LIVE_CSV_URL_PADRAO_2026 = (
    "https://docs.google.com/spreadsheets/d/e/"
    "2PACX-1vSTGXyEQ2v4UYga0nkP7ypbyumOZd68m32UZwqVVQhx-bHBACkBSj7v4RiNWZydIQ/pub?output=csv"
)

UGS_BCMS = ("160329", "167329")
UG_LABELS = {
    "160329": "160329 · BCMS (OGU)",
    "167329": "167329 · BCMS (FEX)",
}
TIPO_EMPENHO_MAP = {
    "1": "Ordinário",
    "1.0": "Ordinário",
    "ORDINARIO": "Ordinário",
    "3": "Estimativo",
    "3.0": "Estimativo",
    "ESTIMATIVO": "Estimativo",
    "5": "Global",
    "5.0": "Global",
    "GLOBAL": "Global",
}
MESES_PT = {
    "01": "01 · Janeiro",
    "02": "02 · Fevereiro",
    "03": "03 · Março",
    "04": "04 · Abril",
    "05": "05 · Maio",
    "06": "06 · Junho",
    "07": "07 · Julho",
    "08": "08 · Agosto",
    "09": "09 · Setembro",
    "10": "10 · Outubro",
    "11": "11 · Novembro",
    "12": "12 · Dezembro",
}
MESES_TEXTO_MAP = {
    "JAN": "01", "JANEIRO": "01",
    "FEV": "02", "FEVEREIRO": "02",
    "MAR": "03", "MARCO": "03", "MARÇO": "03",
    "ABR": "04", "ABRIL": "04",
    "MAI": "05", "MAIO": "05",
    "JUN": "06", "JUNHO": "06",
    "JUL": "07", "JULHO": "07",
    "AGO": "08", "AGOSTO": "08",
    "SET": "09", "SETEMBRO": "09",
    "OUT": "10", "OUTUBRO": "10",
    "NOV": "11", "NOVEMBRO": "11",
    "DEZ": "12", "DEZEMBRO": "12",
}

RE_NE_PDF = re.compile(
    r"^NE_(\d{6})_(\d{4}NE\d{6})_v(\d+)_([^_]+)_(\d{14})(?:_\d+)?\.pdf$", re.I
)
RE_NC_PDF = re.compile(
    r"^NC_(\d{6})_(\d{4}NC\d{6})_v(\d+)_(\d{14})(?:_\d+)?\.pdf$", re.I
)
RE_REQ_PDF = re.compile(r"(160329|167329)_(\d{4}NE\d{6})", re.I)
RE_PROC_NE = re.compile(r"NE_(\d+)", re.I)

CERT_TIPOS = {
    "consultarSituacaoFornecedor": "SICAF - Situação",
    "consultarOcorrenciasImpeditivasIndiretasFornecedor": "SICAF - Ocorrências indiretas",
    "consultarOcorrenciasFornecedor": "SICAF - Ocorrências",
    "ConsultaConsolidada": "TCU - Consulta consolidada",
    "CertidaoCNJ": "CNJ - Improbidade",
}
RE_CERT_ARQ = re.compile(
    r"^(?P<tipo>[A-Za-z]+)_(?P<cnpj>\d{14})_(?P<data>\d{1,4}-\d{1,2}-\d{2,4})(?:_[^.]+)?\.pdf$",
    re.I,
)
RE_CERT_DATA_BR = r"(\d{2}/\d{2}/\d{4})"


def inferir_exercicio(acervo_dir: Path, exercicio_arg: int | None = None) -> int:
    if exercicio_arg:
        return int(exercicio_arg)
    m = re.search(r"(20\d{2})\b", Path(acervo_dir).name)
    return int(m.group(1)) if m else 2026


def to_centavos(valor: object) -> int:
    """Converte valor monetário (str pt-BR/EN, int, float, Decimal, None) para centavos inteiros."""
    if valor is None or isinstance(valor, bool):
        return 0
    if isinstance(valor, int):
        return valor * 100
    if isinstance(valor, Decimal):
        return int((valor * 100).quantize(Decimal("1"), rounding=ROUND_HALF_UP))
    s = str(valor).strip()
    if not s or s.lower() in ("none", "null", "nan", "-"):
        return 0
    s = s.replace("R$", "").replace("\xa0", "").replace(" ", "")
    if "," in s and "." in s:
        if s.rfind(",") > s.rfind("."):
            s = s.replace(".", "").replace(",", ".")
        else:
            s = s.replace(",", "")
    elif "," in s:
        s = s.replace(",", ".")
    try:
        dec = Decimal(s)
    except InvalidOperation:
        return 0
    if not dec.is_finite():
        return 0
    return int((dec * 100).quantize(Decimal("1"), rounding=ROUND_HALF_UP))


def normalizar_tipo_empenho(valor: object) -> str:
    s = str(valor or "").strip()
    if not s:
        return ""
    return TIPO_EMPENHO_MAP.get(s.upper(), TIPO_EMPENHO_MAP.get(s, s))


def cpf_valido(digitos: str) -> bool:
    """Valida os 2 dígitos verificadores de um CPF (11 dígitos), rejeitando sequências repetidas."""
    dig = re.sub(r"\D", "", str(digitos or ""))
    if len(dig) != 11 or len(set(dig)) == 1:
        return False
    soma1 = sum(int(dig[i]) * (10 - i) for i in range(9))
    dv1 = ((soma1 * 10) % 11) % 10
    if dv1 != int(dig[9]):
        return False
    soma2 = sum(int(dig[i]) * (11 - i) for i in range(10))
    dv2 = ((soma2 * 10) % 11) % 10
    return dv2 == int(dig[10])


_RE_CPF_CANDIDATO = re.compile(r"(?<!\d)\d{3}\.?\d{3}\.?\d{3}-?\d{2}(?!\d)")


def texto_contem_cpf_valido(texto: str | None) -> bool:
    """Retorna True se o texto contém pelo menos um número de CPF matematicamente válido."""
    if not texto:
        return False
    for m in _RE_CPF_CANDIDATO.finditer(str(texto)):
        if cpf_valido(m.group(0)):
            return True
    return False


def sanitizar_cpfs_texto(texto: str | None) -> str:
    """Remove CPFs mascarados ou válidos de textos auxiliares sem alterar CNPJs/NUPs."""
    s = str(texto or "")
    if not s:
        return ""
    s = re.sub(r"\*{3}\.[\d*X]{3}\.[\d*X]{3}-\*{2}", "[CPF]", s)
    s = re.sub(r"\d{3}\.[\dX]{3}\.[\dX]{3}-\d{2}", lambda m: "[CPF]" if cpf_valido(m.group(0)) else m.group(0), s)
    s = _RE_CPF_CANDIDATO.sub(lambda m: "[CPF]" if cpf_valido(m.group(0)) else m.group(0), s)
    return s


def classificar_favorecido_doc(raw: object) -> tuple[str, str, str]:
    """Retorna (tipo, somente_digitos, formatado)."""
    s = str(raw or "").strip()
    dig = re.sub(r"\D", "", s)
    if len(dig) == 14:
        fmt = f"{dig[:2]}.{dig[2:5]}.{dig[5:8]}/{dig[8:12]}-{dig[12:]}"
        return "CNPJ", dig, fmt
    if len(dig) == 11:
        fmt = f"{dig[:3]}.{dig[3:6]}.{dig[6:9]}-{dig[9:]}"
        return "CPF", dig, fmt
    if len(dig) == 6:
        return "UG", dig, dig
    return ("OUTRO", dig, s) if s else ("OUTRO", "", "")


def parse_data_iso(data_br: str | None) -> str:
    if not data_br:
        return ""
    m = re.search(r"(\d{2})/(\d{2})/(\d{4})", str(data_br))
    if not m:
        return ""
    return f"{m.group(3)}-{m.group(2)}-{m.group(1)}"


def _iso_para_br(data_iso: str) -> str:
    if not data_iso or len(data_iso) < 10:
        return ""
    return f"{data_iso[8:10]}/{data_iso[5:7]}/{data_iso[:4]}"


def _parse_data_cert_nome(data_str: str) -> date | None:
    s = str(data_str or "").strip()
    for fmt in ("%Y-%m-%d", "%d-%m-%Y"):
        try:
            return datetime.strptime(s, fmt).date()
        except ValueError:
            pass
    m = re.match(r"^(\d{1,2})-(\d{1,2})-(\d{4})$", s)
    if m:
        try:
            return date(int(m.group(3)), int(m.group(2)), int(m.group(1)))
        except ValueError:
            return None
    m2 = re.match(r"^(\d{4})-(\d{1,2})-(\d{1,2})$", s)
    if m2:
        try:
            return date(int(m2.group(1)), int(m2.group(2)), int(m2.group(3)))
        except ValueError:
            return None
    return None


def _carregar_json(caminho: Path, padrao: dict) -> dict:
    if not caminho.is_file():
        return padrao
    return json.loads(caminho.read_text(encoding="utf-8"))


# --------------------------------------------------------------------------
# Parser de Requisição / DIEx e Objeto Sugerido
# --------------------------------------------------------------------------
def _parse_data_flexivel(trecho: str) -> tuple[str, str]:
    """Extrai (data_br, data_iso) de DD/MM/AAAA, DD MES AA/AAAA ou DD de MES de AAAA."""
    if not trecho:
        return "", ""
    m1 = re.search(r"\b(\d{2})/(\d{2})/(20\d{2})\b", trecho)
    if m1:
        br = f"{m1.group(1)}/{m1.group(2)}/{m1.group(3)}"
        return br, f"{m1.group(3)}-{m1.group(2)}-{m1.group(1)}"

    m2 = re.search(
        r"\b(\d{1,2})\s*(?:DE\s+)?(JAN(?:EIRO)?|FEV(?:EREIRO)?|MAR(?:[CÇ]O)?|ABR(?:IL)?|MAI(?:O)?|"
        r"JUN(?:HO)?|JUL(?:HO)?|AGO(?:STO)?|SET(?:EMBRO)?|OUT(?:UBRO)?|NOV(?:EMBRO)?|DEZ(?:EMBRO)?)"
        r"\s*(?:DE\s+)?(20\d{2}|\d{2})\b",
        trecho,
        re.I,
    )
    if m2:
        dia = int(m2.group(1))
        mes = MESES_TEXTO_MAP.get(m2.group(2).upper(), "")
        ano_raw = m2.group(3)
        ano = int(ano_raw) if len(ano_raw) == 4 else (2000 + int(ano_raw))
        if mes and 1 <= dia <= 31:
            try:
                dt = date(ano, int(mes), dia)
                return dt.strftime("%d/%m/%Y"), dt.isoformat()
            except ValueError:
                pass
    return "", ""


def extrair_requisicao_info(descricao: str | None, processo_nup: str = "", ug: str = "") -> dict:
    """Extrai identificador de DIEx/Requisição, data da requisição e objeto sugerido para a Capa."""
    desc = re.sub(r"\s+", " ", str(descricao or "")).strip()
    diex_num = ""
    diex_origem = ""
    diex_label = ""
    diex_chave = ""
    data_req_br = ""
    data_req_iso = ""

    m_diex = re.search(
        r"\bDIEX\s*(?:REQUISIT[ÓO]RIO\s*)?(?:N[º°o\.]*\s*)?(\d{1,5})\b([^\n]*)",
        desc,
        re.I,
    )
    if m_diex:
        diex_num = str(int(m_diex.group(1)))
        cauda = m_diex.group(2).strip()
        # Data da requisição na cauda do DIEx (antes de PREGÃO/NC/PROCESSO)
        recorte = re.split(r"\b(?:PREG[ÃA]O|20\d{2}NC|PROCESSO|UG[GP]|DOCUMENTACAO)\b", cauda, maxsplit=1, flags=re.I)[0]
        data_req_br, data_req_iso = _parse_data_flexivel(recorte)
        # Origem curta (ex.: "CIA MNT", "APROV/CCAP/CMDO", "ALMOX/S4")
        origem_limpa = re.sub(r"\bDE\s+\d{2}/\d{2}/20\d{2}.*$", "", recorte, flags=re.I)
        origem_limpa = re.sub(r"\d{1,2}\s*(?:JAN|FEV|MAR|ABR|MAI|JUN|JUL|AGO|SET|OUT|NOV|DEZ)[A-ZÇ]*\s*(?:20)?\d{2}.*$", "", origem_limpa, flags=re.I)
        origem_limpa = re.sub(r"^[\s\-–/]+|[\s\-–/.,]+$", "", origem_limpa).strip()
        if len(origem_limpa) > 28:
            origem_limpa = origem_limpa[:28].strip()
        diex_origem = origem_limpa.upper()
        diex_label = f"DIEx {diex_num}" + (f" ({diex_origem})" if diex_origem else "")
        origem_key = re.sub(r"[^A-Z0-9]", "", diex_origem)[:12]
        diex_chave = f"{ug}|DIEX:{diex_num}|{origem_key}" if ug else f"DIEX:{diex_num}|{origem_key}"
    elif processo_nup and processo_nup.strip().upper().startswith("DIEX"):
        m_p = re.search(r"DIEX\s*(?:N[º°o\.]*\s*)?(\d{1,5})", processo_nup, re.I)
        if m_p:
            diex_num = str(int(m_p.group(1)))
            diex_label = f"DIEx {diex_num}"
            diex_chave = f"{ug}|DIEX:{diex_num}" if ug else f"DIEX:{diex_num}"

    if not data_req_iso:
        m_req_dt = re.search(r"\bDOC\s*REQ\b([^.]*)", desc, re.I)
        if m_req_dt:
            data_req_br, data_req_iso = _parse_data_flexivel(m_req_dt.group(1))

    # Objeto limpo sugerido para a Capa do Processo
    obj = desc
    obj = re.sub(r"^\d{6}\s*(?:-|\s)\s*\d{2}\s*(?:-|\s)\s*", "", obj)
    obj = re.split(
        r"\b(?:CONFORME\s+DIEX|CONFORME\s+DOC|CONFORME\s+REQ|20\d{2}NC\d{6}|PREG[ÃA]O)\b",
        obj,
        maxsplit=1,
        flags=re.I,
    )[0]
    obj = obj.strip(" -–.,;")
    if not obj and desc:
        obj = desc[:120]

    return {
        "diex_numero": diex_num,
        "diex_origem": diex_origem,
        "diex_label": diex_label,
        "diex_chave": diex_chave,
        "data_requisicao_br": data_req_br,
        "data_requisicao_iso": data_req_iso,
        "objeto_sugerido": obj,
    }


# --------------------------------------------------------------------------
# Sincronizações de Arquivos (NCs e Certidões)
# --------------------------------------------------------------------------
def sincronizar_ncs_faltantes(
    acervo_dir: Path, req_dados_dir: Path, exercicio: int | None = None
) -> int:
    """Copia PDFs de NC do exercício que existam em Requisicoes-Empenho-BCMS/dados/nc/ mas faltem no acervo."""
    ano_ex = inferir_exercicio(acervo_dir, exercicio)
    marcador_ano = f"{ano_ex}NC"
    copiados = 0
    for ug in UGS_BCMS:
        origem_dir = req_dados_dir / "nc" / ug
        destino_dir = acervo_dir / "Notas de Crédito" / ug
        if not origem_dir.is_dir():
            continue
        destino_dir.mkdir(parents=True, exist_ok=True)
        for pdf in origem_dir.glob("*.pdf"):
            if marcador_ano not in pdf.name.upper():
                continue
            alvo = destino_dir / pdf.name
            if not alvo.is_file():
                shutil.copy2(pdf, alvo)
                copiados += 1
    return copiados


def sincronizar_certidoes_fornecedores(
    acervo_dir: Path,
    cert_global_dir: Path,
    cnpjs_exercicio: set[str],
    exercicio: int,
) -> int:
    """Espelha por cópia certidões de `Acervo-Certidoes-Fornecedores/` para `<Acervo>/Certidoes/`."""
    if not cert_global_dir.is_dir():
        return 0
    dest_root = acervo_dir / "Certidoes"
    dest_root.mkdir(parents=True, exist_ok=True)
    copiados = 0

    for pasta in sorted(d for d in cert_global_dir.iterdir() if d.is_dir()):
        m_cnpj = re.match(r"^(\d{14})\b", pasta.name)
        cnpj_pasta = m_cnpj.group(1) if m_cnpj else ""
        if not cnpj_pasta:
            continue
        for pdf in pasta.glob("*.pdf"):
            m_arq = RE_CERT_ARQ.match(pdf.name)
            dt = _parse_data_cert_nome(m_arq.group("data")) if m_arq else None
            incluir = (cnpj_pasta in cnpjs_exercicio) or (dt is not None and dt.year == exercicio)
            if not incluir:
                continue
            dest_pasta = dest_root / pasta.name
            dest_pasta.mkdir(parents=True, exist_ok=True)
            alvo = dest_pasta / pdf.name
            if not alvo.is_file():
                shutil.copy2(pdf, alvo)
                copiados += 1
    return copiados


# --------------------------------------------------------------------------
# Leitura de Certidões (sem CPF / LGPD)
# --------------------------------------------------------------------------
def _analisar_texto_certidao(tipo_cod: str, texto_pdf: str) -> dict:
    """Extrai situação sanitizada e menor validade do texto de uma certidão (zero CPF)."""
    t = " ".join((texto_pdf or "").split())
    alerta_list: list[str] = []
    situacao = "VERIFICAR"
    menor_validade_iso = ""

    if tipo_cod == "consultarSituacaoFornecedor":
        m_sit = re.search(r"Situação do Fornecedor:\s*(.+?)\s+Data de Vencimento", t)
        sit_txt = m_sit.group(1).strip() if m_sit else ""
        constas = []
        for rot in ("Ocorrência", "Impedimento de Licitar", "Ocorrências Impeditivas indiretas"):
            m_c = re.search(re.escape(rot) + r":\s*(Nada Consta|Consta)", t, re.I)
            if m_c and m_c.group(1).strip().lower() == "consta":
                constas.append(rot)
        vencidas = []
        validades_dt: list[date] = []
        for nome, rx in (
            ("Receita Federal/PGFN", r"Receita Federal e PGFN\s*(\(\*\))?\s*" + RE_CERT_DATA_BR),
            ("FGTS", r"FGTS\s*(\(\*\))?\s*" + RE_CERT_DATA_BR),
            ("Trabalhista", r"Trabalhista\s*(\(\*\))?\s*Validade:\s*" + RE_CERT_DATA_BR),
            ("Receita Estadual", r"Receita Estadual/Distrital\s*(\(\*\))?\s*Validade:\s*" + RE_CERT_DATA_BR),
            ("Receita Municipal", r"Receita Municipal\s*(\(\*\))?\s*Validade:\s*" + RE_CERT_DATA_BR),
        ):
            m_v = re.search(rx, t)
            if m_v:
                if m_v.group(1):
                    vencidas.append(nome)
                try:
                    validades_dt.append(datetime.strptime(m_v.group(2), "%d/%m/%Y").date())
                except ValueError:
                    pass
        if validades_dt:
            menor_validade_iso = min(validades_dt).isoformat()
        if constas:
            situacao = "IRREGULAR"
            alerta_list.append("SICAF Consta: " + ", ".join(constas))
        elif vencidas:
            situacao = "IRREGULAR"
            alerta_list.append("Vencida no SICAF (*): " + ", ".join(vencidas))
        elif "credenciado" in sit_txt.lower():
            situacao = "REGULAR"
        elif sit_txt:
            alerta_list.append(sanitizar_cpfs_texto(sit_txt[:60]))

    elif tipo_cod == "ConsultaConsolidada":
        res = re.findall(r"Cadastro:\s*(.+?)\s+Resultado da consulta:\s*(.+?)\s+Para acessar", t)
        consta = [c.split(" - ")[0].strip() for c, v in res if v.strip().lower() != "nada consta" and "indispon" not in v.lower()]
        fora = [c.split(" - ")[0].strip() for c, v in res if "indispon" in v.lower()]
        if consta:
            situacao = "IRREGULAR"
            alerta_list.append("TCU Consolidada CONSTA: " + ", ".join(consta))
        elif res:
            situacao = "REGULAR"
            if fora:
                alerta_list.append("Indisponível na consolidada: " + ", ".join(fora))

    elif tipo_cod == "CertidaoCNJ":
        if re.search(r"NÃO\s+CONSTA", t, re.I):
            situacao = "REGULAR"
        elif re.search(r"\bCONSTA\b", t, re.I):
            situacao = "IRREGULAR"
            alerta_list.append("CNJ Improbidade: CONSTA registro")

    elif tipo_cod == "consultarOcorrenciasFornecedor":
        blocos = re.split(r"Tipo Ocorrência:", t)[1:]
        imp = sum(1 for b in blocos if re.search(r"Impeditiva:\s*Sim", b, re.I))
        if imp:
            situacao = "IRREGULAR"
            alerta_list.append(f"{imp} ocorrência(s) impeditiva(s)")
        else:
            situacao = "REGULAR"

    elif tipo_cod == "consultarOcorrenciasImpeditivasIndiretasFornecedor":
        vinc = re.findall(r"Vínculo \d+:", t)
        if vinc:
            situacao = "VERIFICAR"
            alerta_list.append(f"{len(vinc)} vínculo(s) societário(s) indireto(s)")
        else:
            situacao = "REGULAR"

    return {
        "situacao": situacao,
        "alertas": [sanitizar_cpfs_texto(a) for a in alerta_list if not texto_contem_cpf_valido(a)],
        "menor_validade_iso": menor_validade_iso,
    }


def _identificar_certidao_por_texto(pdf_path: Path) -> tuple[str, str, date | None, str]:
    """Fallback para PDF renomeado: identifica (tipo_cod, cnpj, data, texto)."""
    try:
        import pymupdf
        doc = pymupdf.open(pdf_path)
        txt = "\n".join(pg.get_text() for pg in doc)
        doc.close()
    except Exception:
        return "", "", None, ""

    low = txt.lower()
    tipo_cod = ""
    if "situação do fornecedor" in low or "cadastramento unificado de fornecedores" in low:
        tipo_cod = "consultarSituacaoFornecedor"
    elif "consulta consolidada de pessoa jurídica" in low or "tribunal de contas da união" in low:
        tipo_cod = "ConsultaConsolidada"
    elif "improbidade administrativa" in low or "conselho nacional de justiça" in low:
        tipo_cod = "CertidaoCNJ"
    elif "ocorrências impeditivas indiretas" in low:
        tipo_cod = "consultarOcorrenciasImpeditivasIndiretasFornecedor"
    elif "relatório de ocorrências" in low:
        tipo_cod = "consultarOcorrenciasFornecedor"

    m_cnpj = re.search(r"(\d{2}\.\d{3}\.\d{3}/\d{4}-\d{2})", txt)
    cnpj = re.sub(r"\D", "", m_cnpj.group(1)) if m_cnpj else ""
    if not cnpj:
        m_p = re.match(r"^(\d{14})\b", pdf_path.parent.name)
        if m_p:
            cnpj = m_p.group(1)

    dt = None
    m_dt = re.search(r"(?:Emitid[oa]\s+em|Data(?:\s+e\s+hora)?\s+da\s+consulta)[:\s]+(\d{2}/\d{2}/\d{4})", txt, re.I)
    if m_dt:
        try:
            dt = datetime.strptime(m_dt.group(1), "%d/%m/%Y").date()
        except ValueError:
            pass
    return tipo_cod, cnpj, dt, txt


def indexar_certidoes(acervo_dir: Path) -> dict[str, list[dict]]:
    """Indexa PDFs de `Certidoes/` (e fallback `Certidões/`) por CNPJ de 14 dígitos."""
    cache_path = acervo_dir / "AUDITORIA" / "cache_certidoes_index.json"
    cache: dict[str, dict] = {}
    if cache_path.is_file():
        try:
            cache = json.loads(cache_path.read_text(encoding="utf-8"))
        except Exception:
            cache = {}

    por_cnpj: dict[str, list[dict]] = defaultdict(list)
    seen_rels: set[str] = set()
    cache_sujo = False
    pymupdf_mod = None

    def _ler_pdf_txt(path: Path) -> str:
        nonlocal pymupdf_mod
        if pymupdf_mod is None:
            import pymupdf
            pymupdf_mod = pymupdf
        try:
            doc = pymupdf_mod.open(path)
            t = "\n".join(pg.get_text() for pg in doc)
            doc.close()
            return t
        except Exception:
            return ""

    for nome_pasta in ("Certidoes", "Certidões"):
        root = acervo_dir / nome_pasta
        if not root.is_dir():
            continue
        for pdf in sorted(root.rglob("*.pdf")):
            rel = pdf.relative_to(acervo_dir).as_posix()
            if rel in seen_rels:
                continue
            seen_rels.add(rel)
            st = pdf.stat()
            sig = f"{st.st_mtime_ns}:{st.st_size}"

            cached = cache.get(rel)
            if cached and cached.get("_sig") == sig:
                rec = dict(cached["rec"])
                por_cnpj[rec["cnpj"]].append(rec)
                continue

            m_arq = RE_CERT_ARQ.match(pdf.name)
            razao = ""
            m_dir = re.match(r"^(\d{14})\s*-\s*(.+)$", pdf.parent.name)
            if m_dir:
                razao = sanitizar_cpfs_texto(m_dir.group(2).strip())

            if m_arq and m_arq.group("tipo") in CERT_TIPOS:
                tipo_cod = m_arq.group("tipo")
                cnpj = m_arq.group("cnpj")
                dt = _parse_data_cert_nome(m_arq.group("data"))
                txt_pdf = _ler_pdf_txt(pdf)
            else:
                tipo_cod, cnpj, dt, txt_pdf = _identificar_certidao_por_texto(pdf)

            if not tipo_cod or len(cnpj) != 14 or not dt:
                continue

            analise = _analisar_texto_certidao(tipo_cod, txt_pdf)
            rec = {
                "cnpj": cnpj,
                "razao_social": razao,
                "tipo_codigo": tipo_cod,
                "tipo_rotulo": CERT_TIPOS.get(tipo_cod, tipo_cod),
                "data_emissao_iso": dt.isoformat(),
                "data_emissao": dt.strftime("%d/%m/%Y"),
                "situacao": analise["situacao"],
                "alertas": analise["alertas"],
                "menor_validade_iso": analise["menor_validade_iso"],
                "caminho_relativo": rel,
                "nome_arquivo": pdf.name,
                "tamanho_bytes": st.st_size,
            }
            por_cnpj[cnpj].append(rec)
            cache[rel] = {"_sig": sig, "rec": rec}
            cache_sujo = True

    if cache_sujo:
        try:
            cache_path.parent.mkdir(parents=True, exist_ok=True)
            cache_path.write_text(json.dumps(cache, ensure_ascii=False), encoding="utf-8")
        except Exception:
            pass

    for cnpj in por_cnpj:
        por_cnpj[cnpj].sort(key=lambda c: (c["data_emissao_iso"], c["tipo_codigo"]), reverse=True)
    return dict(por_cnpj)


def avaliar_certidoes_para_ne(certs_cnpj: list[dict], data_emissao_ne_iso: str) -> tuple[dict, list[dict]]:
    """Cruza certidões do CNPJ com a data de emissão da NE e devolve (resumo, lista_enriquecida)."""
    if not certs_cnpj:
        return (
            {
                "status": "AUSENTE",
                "status_rotulo": "Sem certidões anexadas",
                "qtd_total": 0,
                "qtd_data_exata": 0,
                "menor_delta_dias": None,
                "tem_sicaf_exata": False,
                "tem_tcu_exata": False,
                "tem_cnj_exata": False,
                "alertas": [],
            },
            [],
        )

    try:
        dt_ne = date.fromisoformat(data_emissao_ne_iso) if data_emissao_ne_iso else None
    except ValueError:
        dt_ne = None

    enriquecidas: list[dict] = []
    deltas: list[int] = []
    for c in certs_cnpj:
        delta = None
        mesma_data = False
        if dt_ne and c.get("data_emissao_iso"):
            try:
                dt_c = date.fromisoformat(c["data_emissao_iso"])
                delta = (dt_c - dt_ne).days
                mesma_data = delta == 0
                deltas.append(delta)
            except ValueError:
                pass
        enriquecidas.append(
            {
                **c,
                "delta_dias": delta,
                "mesma_data_emissao": mesma_data,
            }
        )

    exatas = [c for c in enriquecidas if c["mesma_data_emissao"]]
    base_av = exatas if exatas else enriquecidas
    irregulares = [c for c in base_av if c.get("situacao") == "IRREGULAR"]
    tem_sicaf_ex = any(c["tipo_codigo"] == "consultarSituacaoFornecedor" for c in exatas)
    tem_tcu_ex = any(c["tipo_codigo"] == "ConsultaConsolidada" for c in exatas)
    tem_cnj_ex = any(c["tipo_codigo"] == "CertidaoCNJ" for c in exatas)
    cnia_indisp = any(
        "indisponível" in a.lower()
        for c in exatas
        if c["tipo_codigo"] == "ConsultaConsolidada"
        for a in c.get("alertas", [])
    )

    alertas_res = sorted({a for c in base_av for a in c.get("alertas", [])})
    menor_delta = min(deltas, key=lambda d: abs(d)) if deltas else None

    if irregulares:
        status = "IRREGULAR"
        rot = "Certidão irregular / vencida"
    elif exatas:
        completa = tem_sicaf_ex and tem_tcu_ex and (tem_cnj_ex or not cnia_indisp)
        if completa:
            status = "CONFORME_DATA_EXATA"
            rot = "Certidões OK (data da NE)"
        else:
            status = "INCOMPLETA"
            faltam = []
            if not tem_sicaf_ex:
                faltam.append("SICAF")
            if not tem_tcu_ex:
                faltam.append("TCU")
            if cnia_indisp and not tem_cnj_ex:
                faltam.append("CNJ")
            rot = f"Incompleta na data ({', '.join(faltam)})"
    else:
        status = "DATA_DIVERGENTE"
        rot = f"Data diferente ({menor_delta:+d}d)" if menor_delta is not None else "Sem data da NE"

    return (
        {
            "status": status,
            "status_rotulo": rot,
            "qtd_total": len(enriquecidas),
            "qtd_data_exata": len(exatas),
            "menor_delta_dias": menor_delta,
            "tem_sicaf_exata": tem_sicaf_ex,
            "tem_tcu_exata": tem_tcu_ex,
            "tem_cnj_exata": tem_cnj_ex,
            "alertas": alertas_res,
        },
        enriquecidas,
    )


# --------------------------------------------------------------------------
# Histórico do Tesouro Gerencial (TG)
# --------------------------------------------------------------------------
COLUNAS_TG_OBRIGATORIAS = (
    "ug", "emissao", "ne", "favorecido_doc", "favorecido_nome", "valor", "nd", "pi", "descricao",
    "item_seq", "item_desc", "item_valor", "op_valor", "op_nome", "status_assinatura",
)


def _parse_tg_rows_into_map(rows_iter, exercicio: int, is_xlsx: bool) -> dict[str, dict]:
    """Agrega linhas do relatório EMPENHO (CSV ou XLSX do TG) por chave 'UG:ANO_NE'.

    Levanta LayoutTGError se faltar coluna obrigatória.
    """
    out: dict[str, dict] = {}
    re_ne_ex = re.compile(rf"({exercicio}NE\d{{6}})", re.I)

    for linha in ler_linhas(rows_iter, COLUNAS_TG_OBRIGATORIAS):
        ug = linha.texto("ug")
        m_ne = re_ne_ex.search(linha.texto("ne"))
        if ug not in UGS_BCMS or not m_ne:
            continue
        ne_chave = m_ne.group(1).upper()
        uid = f"{ug}:{ne_chave}"

        if uid not in out:
            out[uid] = {
                "ug": ug,
                "chave": ne_chave,
                "numero": int(ne_chave[-6:]),
                "ano": exercicio,
                "data_emissao": linha.texto("emissao"),
                "sistema_origem": linha.texto("sistema"),
                "favorecido_codigo": linha.texto("favorecido_doc"),
                "favorecido_nome": linha.texto("favorecido_nome"),
                "valor_atual_c": 0,
                "nd": "",
                "nd_desc": "",
                "pi": "",
                "pi_desc": "",
                "tipo_empenho": "",
                "descricao": "",
                "status_tg_assinatura": "",
                "itens": [],
                "_itens_map": {},
            }

        rec = out[uid]
        if linha.nova_ne:  # "NE - Valor" é da NE inteira, não de cada linha
            rec["valor_atual_c"] += linha.centavos("valor")
        for campo in ("nd", "nd_desc", "pi", "pi_desc", "descricao"):
            rec[campo] = rec[campo] or linha.texto(campo)
        rec["tipo_empenho"] = rec["tipo_empenho"] or normalizar_tipo_empenho(
            linha.texto("tipo_nome") or linha.texto("tipo_codigo")
        )
        if linha.texto("status_assinatura"):
            rec["status_tg_assinatura"] = linha.texto("status_assinatura").upper()

        item_desc = linha.texto("item_desc")
        op_nome = linha.texto("op_nome")
        op_val_c = linha.centavos("op_valor") if op_nome else 0
        try:
            seq_num = int(linha.texto("item_seq"))
        except ValueError:
            seq_num = None

        if seq_num is not None and (item_desc or op_nome):
            it_obj = rec["_itens_map"].get(seq_num)
            if it_obj is None:
                it_obj = {
                    "seq": seq_num,
                    "subelemento": "",
                    "subelemento_nome": "",
                    "item_compra": None,
                    "descricao": item_desc,
                    "valor_item_c": linha.centavos("item_valor"),
                    "valor_liquido_c": 0,
                    "operacoes": [],
                }
                rec["_itens_map"][seq_num] = it_obj
                rec["itens"].append(it_obj)
            if op_nome:
                sinal = -1 if op_nome.upper().startswith(("ANUL", "CANCEL")) else 1
                it_obj["valor_liquido_c"] += sinal * op_val_c
                it_obj["operacoes"].append(
                    {
                        "data": linha.texto("emissao"),
                        "operacao": op_nome.title(),
                        "quantidade": "",
                        "valor_unitario": "",
                        "valor_total_c": op_val_c,
                    }
                )

    for rec in out.values():
        rec.pop("_itens_map", None)
        if is_xlsx:
            rec["fonte_tg"] = "EMPENHO.xlsx"
        else:
            rec["fonte_tg"] = "TG_CSV_AO_VIVO"
    return out


def carregar_historico_tg(acervo_dir: Path, exercicio: int, usar_tg_online: bool = True) -> dict[str, dict]:
    """Carrega dados do Tesouro Gerencial (CSV publicado e/ou EMPENHO.xlsx local)."""
    tg_map: dict[str, dict] = {}
    cfg_path = acervo_dir / "AUDITORIA" / "controle_sheets_config.json"
    cfg = _carregar_json(cfg_path, {})
    tg_url = str(cfg.get("tg_csv_url") or "").strip()
    if not tg_url and exercicio == 2026:
        tg_url = TG_LIVE_CSV_URL_PADRAO_2026

    motivo = ""
    if usar_tg_online and tg_url:
        csv_text = ""
        try:
            req = urllib.request.Request(tg_url, headers={"User-Agent": "BCMS-Consulta-Acervo/1.2"})
            with urllib.request.urlopen(req, timeout=12) as resp:
                csv_text = resp.read().decode("utf-8", errors="replace")
            if parece_html(csv_text):
                raise RuntimeError("o Google devolveu uma página HTML no lugar do CSV")
        except Exception as exc:
            motivo = f"falha ao consultar o TG ao vivo ({exc})"
        else:
            # LayoutTGError sobe de propósito: layout desconhecido não pode virar banco com dado velho.
            tg_map = _parse_tg_rows_into_map(csv.reader(io.StringIO(csv_text)), exercicio, is_xlsx=False)
            if not tg_map:
                motivo = f"o TG ao vivo não trouxe nenhuma NE do BCMS em {exercicio}"

    xlsx_path = acervo_dir / "EMPENHO.xlsx"
    if xlsx_path.is_file():
        posicao = datetime.fromtimestamp(xlsx_path.stat().st_mtime).strftime("%d/%m/%Y %H:%M")
        xlsx_map: dict[str, dict] = {}
        try:
            import openpyxl
            wb = openpyxl.load_workbook(xlsx_path, data_only=True, read_only=True)
            try:
                xlsx_map = _parse_tg_rows_into_map(wb.active.iter_rows(values_only=True), exercicio, is_xlsx=True)
            finally:
                wb.close()
        except LayoutTGError as exc:
            if not tg_map:
                raise
            _avisar_tg(f"{xlsx_path.name} local ignorado: {exc}")
        except Exception as exc:
            _avisar_tg(f"falha ao ler {xlsx_path.name}: {exc}")
        if tg_map and len(xlsx_map) > len(tg_map):
            motivo = f"o TG ao vivo veio com {len(tg_map)} NEs, menos que as {len(xlsx_map)} do arquivo local"
        if motivo:
            _avisar_tg(
                f"{motivo}.\nUsando o {xlsx_path.name} local, de {posicao}: "
                "valores, assinaturas e NEs posteriores a essa data NÃO aparecem."
                if xlsx_map
                else f"{motivo} e o {xlsx_path.name} local não tem NE aproveitável. O banco sai sem os dados do TG."
            )
        # A fonte principal vence; a outra só acrescenta NE que falta nela.
        principal, reserva = (xlsx_map, tg_map) if motivo or not tg_map else (tg_map, xlsx_map)
        so_na_reserva = [uid for uid in reserva if uid not in principal]
        if so_na_reserva and not motivo:
            _avisar_tg(
                f"{len(so_na_reserva)} NE(s) só existem no {xlsx_path.name} local ({posicao}), "
                f"não no TG ao vivo: {', '.join(sorted(so_na_reserva))}."
            )
        tg_map = {**principal, **{uid: reserva[uid] for uid in so_na_reserva}}
    elif motivo:
        _avisar_tg(f"{motivo} e não há {xlsx_path.name} em {acervo_dir}. O banco sai sem os dados do TG.")

    return tg_map


def _avisar_tg(mensagem: str) -> None:
    """Aviso que não se perde no meio do log do gerador."""
    faixa = "!" * 78
    print(f"\n{faixa}\n[ATENÇÃO] Tesouro Gerencial: {mensagem}\n{faixa}\n", flush=True)


def _extrair_assinatura_od_pdf(pdf_path: Path) -> tuple[str, str]:
    """Lê rapidamente a última página do PDF da NE para obter (data_ass_od, dh_ass_od)."""
    try:
        import pymupdf
        doc = pymupdf.open(pdf_path)
        txt = doc[-1].get_text() if len(doc) else ""
        doc.close()
    except Exception:
        return "", ""
    pos_ini = txt.rfind("Ordenador de Despesa")
    if pos_ini < 0:
        return "", ""
    trecho = txt[pos_ini + len("Ordenador de Despesa"):]
    pos_fim = len(trecho)
    for marcador in ("Responsável pela Nota de Empenho", "Assinaturas", "Versão Data/Hora"):
        idx = trecho.find(marcador)
        if 0 <= idx < pos_fim:
            pos_fim = idx
    trecho = trecho[:pos_fim]
    m = re.search(r"(\d{2}/\d{2}/\d{4})(?:\s+(\d{2}:\d{2}:\d{2}))?", trecho)
    if not m:
        return "", ""
    d = m.group(1)
    h = m.group(2)
    return d, (f"{d} {h}" if h else d)


# --------------------------------------------------------------------------
# Escaneamento de PDFs do Acervo
# --------------------------------------------------------------------------
def _escanear_pdfs_ne_recentes(acervo_dir: Path) -> dict[str, dict]:
    """Retorna mapa {'160329:2026NE000001': info} com a versão+timestamp mais recente de Empenhos/."""
    melhores: dict[str, tuple[tuple[int, int], dict]] = {}
    for ug in UGS_BCMS:
        pasta = acervo_dir / "Empenhos" / ug
        if not pasta.is_dir():
            continue
        for pdf in pasta.glob("*.pdf"):
            m = RE_NE_PDF.match(pdf.name)
            if not m:
                continue
            ug_arq, chave, ver_s, _fav, ts_s = m.groups()
            rank = (int(ver_s), int(ts_s))
            k = f"{ug}:{chave.upper()}"
            atual = melhores.get(k)
            if atual is None or rank > atual[0]:
                melhores[k] = (
                    rank,
                    {
                        "path": pdf,
                        "rel": pdf.relative_to(acervo_dir).as_posix(),
                        "nome": pdf.name,
                        "tamanho": pdf.stat().st_size,
                        "mtime_ns": pdf.stat().st_mtime_ns,
                        "versao": ver_s.zfill(3),
                        "ts": int(ts_s),
                        "ug_arq": ug_arq,
                    },
                )
    return {k: v[1] for k, v in melhores.items()}


def _escanear_pdfs_nc_recentes(acervo_dir: Path) -> dict[str, dict]:
    """Retorna mapa {'160329|160035:2026NC400182': info} (chave por ug_pasta + ug_emit + nc)."""
    melhores: dict[str, tuple[tuple[int, int], dict]] = {}
    for ug_pasta in UGS_BCMS:
        pasta = acervo_dir / "Notas de Crédito" / ug_pasta
        if not pasta.is_dir():
            continue
        for pdf in pasta.glob("*.pdf"):
            m = RE_NC_PDF.match(pdf.name)
            if not m:
                continue
            ug_emit, chave, ver_s, ts_s = m.groups()
            rank = (int(ver_s), int(ts_s))
            k = f"{ug_pasta}|{ug_emit}:{chave.upper()}"
            atual = melhores.get(k)
            if atual is None or rank > atual[0]:
                melhores[k] = (
                    rank,
                    {
                        "path": pdf,
                        "rel": pdf.relative_to(acervo_dir).as_posix(),
                        "nome": pdf.name,
                        "tamanho": pdf.stat().st_size,
                        "versao": ver_s.zfill(3),
                        "ts": int(ts_s),
                        "ug_pasta": ug_pasta,
                        "ug_emitente": ug_emit,
                        "chave": chave.upper(),
                    },
                )
    return {k: v[1] for k, v in melhores.items()}


def _indexar_documentos_secundarios(acervo_dir: Path, exercicio: int) -> dict[str, dict[str, list[dict]]]:
    """Indexa Requisições, Processos Escaneados/Montados e Empenhos GVA por chave '{ug}:{chave}'."""
    reqs_by_ne: dict[str, list[dict]] = defaultdict(list)
    req_dir = acervo_dir / f"REQUISICOES_REFORCO_ANULACAO_{exercicio}"
    if req_dir.is_dir():
        for pdf in sorted(req_dir.rglob("*.pdf")):
            m = RE_REQ_PDF.search(pdf.name)
            if not m:
                continue
            ug, ne = m.group(1), m.group(2).upper()
            rel = pdf.relative_to(acervo_dir).as_posix()
            sub = pdf.parent.name.upper()
            nome_up = pdf.name.upper()
            if "ANULACAO_TOTAL" in nome_up:
                rotulo = "Requisição · Anulação Total"
            elif "ANULACAO_PARCIAL" in nome_up or "ANULAC" in sub:
                rotulo = "Requisição · Anulação Parcial"
            elif "REFORCO" in nome_up or "REFORCO" in sub:
                rotulo = "Requisição · Reforço"
            else:
                rotulo = "Requisição · Empenho Inicial"
            reqs_by_ne[f"{ug}:{ne}"].append(
                {
                    "tipo": "requisicao",
                    "rotulo": rotulo,
                    "caminho_relativo": rel,
                    "nome_arquivo": pdf.name,
                    "tamanho_bytes": pdf.stat().st_size,
                }
            )

    procs_by_ne: dict[str, list[dict]] = defaultdict(list)
    proc_dir = acervo_dir / f"PROCESSOS ESCANEADOS {exercicio}"
    if proc_dir.is_dir():
        for pdf in sorted(proc_dir.rglob("*.pdf")):
            rel = pdf.relative_to(acervo_dir).as_posix()
            pasta_pai = pdf.parent.name
            if pasta_pai.startswith("160"):
                ug = "160329"
            elif pasta_pai.startswith("167"):
                ug = "167329"
            else:
                continue
            m = RE_PROC_NE.search(pdf.name)
            if not m:
                continue
            num_int = int(m.group(1))
            ne = f"{exercicio}NE{num_int:06d}"
            anulado = "ANULAD" in pasta_pai.upper()
            procs_by_ne[f"{ug}:{ne}"].append(
                {
                    "tipo": "processo_escaneado",
                    "rotulo": (
                        "Processo Escaneado (Anulado)"
                        if anulado
                        else "Processo Escaneado (Completo)"
                    ),
                    "caminho_relativo": rel,
                    "nome_arquivo": pdf.name,
                    "tamanho_bytes": pdf.stat().st_size,
                }
            )

    montados_dir = acervo_dir / f"PROCESSOS MONTADOS {exercicio}"
    if montados_dir.is_dir():
        for pdf in sorted(montados_dir.rglob("*.pdf")):
            rel = pdf.relative_to(acervo_dir).as_posix()
            m_ug = re.search(r"\((160|167)(?:329)?\)", pdf.name)
            if not m_ug:
                continue
            ug = f"{m_ug.group(1)}329"
            nums = re.findall(r"\b(\d{1,6})\b", pdf.name.split("(")[0])
            for num_s in nums:
                ne = f"{exercicio}NE{int(num_s):06d}"
                procs_by_ne[f"{ug}:{ne}"].append(
                    {
                        "tipo": "processo_montado",
                        "rotulo": "Processo Montado (Digital)",
                        "caminho_relativo": rel,
                        "nome_arquivo": pdf.name,
                        "tamanho_bytes": pdf.stat().st_size,
                    }
                )

    gva_by_ne: dict[str, list[dict]] = defaultdict(list)
    gva_dir = acervo_dir / "Empenhos GVA"
    if gva_dir.is_dir():
        for pdf in sorted(gva_dir.glob("*.pdf")):
            m = RE_NE_PDF.match(pdf.name)
            if not m:
                continue
            ug_arq, chave, ver_s, _fav, _ts = m.groups()
            rel = pdf.relative_to(acervo_dir).as_posix()
            gva_by_ne[f"{ug_arq}:{chave.upper()}"].append(
                {
                    "tipo": "empenho_gva",
                    "rotulo": f"NE GVA (v{ver_s.zfill(3)})",
                    "caminho_relativo": rel,
                    "nome_arquivo": pdf.name,
                    "tamanho_bytes": pdf.stat().st_size,
                }
            )

    return {"req": reqs_by_ne, "proc": procs_by_ne, "gva": gva_by_ne}


def _garantir_leitores(req_projeto: Path):
    if str(req_projeto) not in sys.path:
        sys.path.insert(0, str(req_projeto))
    from app.leitor_nc import ler_nc  # type: ignore
    from app.leitor_ne import completar_registro, derivados_da_descricao, ler_ne  # type: ignore

    return ler_ne, completar_registro, ler_nc, derivados_da_descricao


def _build_catalogo_descricoes(dash_data: dict, uasgs_json: dict) -> tuple[dict[str, str], dict[str, str], dict[str, str]]:
    pi_desc: dict[str, str] = {}
    nd_desc: dict[str, str] = {}
    uasg_nomes: dict[str, str] = {}

    for u_cod, u_info in (uasgs_json.get("uasgs") or {}).items():
        if isinstance(u_info, dict) and u_info.get("nome"):
            uasg_nomes[str(u_cod)] = str(u_info["nome"]).strip()

    for n in (dash_data.get("empenhodata") or {}).get("nes") or []:
        if n.get("pi") and n.get("pi_desc"):
            pi_desc.setdefault(str(n["pi"]).strip(), str(n["pi_desc"]).strip())
        if n.get("nd") and n.get("nd_desc"):
            nd_desc.setdefault(str(n["nd"]).strip(), str(n["nd_desc"]).strip())

    for c in (dash_data.get("celulas") or {}).values():
        if c.get("pi") and c.get("pinome"):
            pi_desc.setdefault(str(c["pi"]).strip(), str(c["pinome"]).strip())
        if c.get("nd") and (c.get("ndnome") or c.get("nome")):
            nd_desc.setdefault(str(c["nd"]).strip(), str(c.get("ndnome") or c.get("nome")).strip())

    for nc in (dash_data.get("ncdata") or {}).values():
        if nc.get("nd") and nc.get("ndn"):
            nd_desc.setdefault(str(nc["nd"]).strip(), str(nc["ndn"]).strip())

    return pi_desc, nd_desc, uasg_nomes


def _sem_none(valor) -> str:
    """Quantidade e preço ausentes chegam como None ou 'None' (texto, no índice de Requisições)."""
    return "" if valor in (None, "None") else str(valor)


def _tipo_operacao(nome: str) -> str:
    """'Inclusão' (PDF) e 'Inclusao' (TG) → 'INCL'; também 'REFO' e 'ANUL', que inclui o cancelamento."""
    tipo = nome[:4].upper()
    return "ANUL" if tipo == "CANC" else tipo


def _operacoes_ne(itens: list[dict]) -> Counter:
    """Operações da NE como (item, tipo, centavos), para comparar o PDF com o TG."""
    return Counter(
        (it.get("seq"), _tipo_operacao(op["operacao"]), op["valor_total_c"])
        for it in _compactar_itens_ne(itens)
        for op in it["operacoes"]
        if op["valor_total_c"]
    )


def _totais_tg(tg_rec: dict) -> dict:
    """Valor, situação e total por tipo de operação de uma NE, segundo o TG."""
    soma: Counter = Counter()
    for (_, tipo, valor_op_c), vezes in _operacoes_ne(tg_rec.get("itens")).items():
        soma[tipo] += valor_op_c * vezes
    valor_c = int(tg_rec.get("valor_atual_c") or 0)
    if valor_c <= 0:
        situacao, rotulo = "TOTALMENTE_ANULADO", "Totalmente Anulada"
    elif soma["REFO"] and soma["ANUL"]:
        situacao, rotulo = "MISTO", "Reforçada e Parcialmente Anulada"
    elif soma["REFO"]:
        situacao, rotulo = "REFORCADO", "Reforçada"
    elif soma["ANUL"]:
        situacao, rotulo = "PARCIALMENTE_ANULADO", "Parcialmente Anulada"
    else:
        situacao, rotulo = "NORMAL", "Empenho Inicial"
    return {
        "valor_atual_c": valor_c,
        "valor_incluido": str(Decimal(soma["INCL"]) / 100),
        "valor_reforcado": str(Decimal(soma["REFO"]) / 100),
        "valor_anulado": str(Decimal(soma["ANUL"]) / 100),
        "situacao": situacao,
        "situacao_rotulo": rotulo,
    }


def _aplicar_valor_tg(raw: dict, tg_rec: dict) -> bool:
    """Troca o valor do PDF pelo do TG quando o TG tem operações que o PDF arquivado ainda não tinha.

    As operações de uma NE só se acumulam, então a fonte que contém todas as da outra é a mais recente.
    Compará-las dispensa confiar em data de arquivo e protege o PDF baixado depois da carga do TG.
    """
    do_pdf, do_tg = _operacoes_ne(raw.get("itens")), _operacoes_ne(tg_rec.get("itens"))
    if do_pdf - do_tg or not do_tg - do_pdf:
        return False

    raw.update(_totais_tg(tg_rec))
    itens = _compactar_itens_ne(raw.get("itens"))
    por_seq = {it["seq"]: it for it in itens}
    for it_tg in _compactar_itens_ne(tg_rec["itens"]):
        it = por_seq.get(it_tg["seq"])
        if it is None:
            itens.append(it_tg)
            continue
        faltam = _operacoes_ne([it_tg]) - _operacoes_ne([it])
        for op in it_tg["operacoes"]:
            chave = (it_tg["seq"], _tipo_operacao(op["operacao"]), op["valor_total_c"])
            if faltam[chave] > 0:
                faltam[chave] -= 1
                it["operacoes"].append({**op, "data": ""})  # a data do TG é a da emissão, não a da operação
        it["valor_liquido_c"] = it_tg["valor_liquido_c"]
    raw["itens"] = itens
    return True


def _compactar_itens_ne(itens: list[dict]) -> list[dict]:
    saida = []
    for it in itens or []:
        ops = []
        for op in it.get("operacoes") or []:
            v_c = op["valor_total_c"] if "valor_total_c" in op else to_centavos(op.get("valor_total"))
            ops.append(
                {
                    "data": op.get("data") or "",
                    "operacao": op.get("operacao") or "",
                    "quantidade": _sem_none(op.get("quantidade")),
                    "valor_unitario": _sem_none(op.get("valor_unitario")),
                    "valor_total_c": v_c,
                }
            )
        v_item_c = it["valor_item_c"] if "valor_item_c" in it else to_centavos(it.get("valor_item"))
        v_liq_c = it["valor_liquido_c"] if "valor_liquido_c" in it else to_centavos(it.get("valor_liquido"))
        saida.append(
            {
                "seq": it.get("seq"),
                "subelemento": it.get("subelemento") or "",
                "subelemento_nome": it.get("subelemento_nome") or "",
                "item_compra": it.get("item_compra"),
                "descricao": it.get("descricao") or "",
                "valor_item_c": v_item_c,
                "valor_liquido_c": v_liq_c,
                "operacoes": ops,
            }
        )
    return saida


def gerar_banco(
    acervo_dir: Path = DEFAULT_ACERVO,
    req_dados_dir: Path = DEFAULT_REQ_DADOS,
    req_projeto_dir: Path = DEFAULT_REQ_PROJETO,
    dash_json_path: Path = DEFAULT_DASH_JSON,
    saida_path: Path = DEFAULT_SAIDA,
    reler_pdfs: bool = False,
    copiar_ncs: bool = True,
    copiar_certidoes: bool = True,
    cert_global_dir: Path = DEFAULT_CERT_GLOBAL,
    exercicio: int | None = None,
    usar_tg_online: bool = True,
    ocultar_lgpd: bool = False,
) -> dict:
    """Constrói o banco consolidado de consulta e grava atomicamente em `saida_path`."""
    acervo_dir = Path(acervo_dir).resolve()
    req_dados_dir = Path(req_dados_dir).resolve()
    dash_json_path = Path(dash_json_path).resolve()
    cert_global_dir = Path(cert_global_dir).resolve()
    saida_path = Path(saida_path).resolve()
    ano_ex = inferir_exercicio(acervo_dir, exercicio)

    if copiar_ncs:
        copiados = sincronizar_ncs_faltantes(acervo_dir, req_dados_dir, exercicio=ano_ex)
        if copiados:
            print(f"[Sync] {copiados} PDF(s) de NC copiados para {acervo_dir.name}/Notas de Crédito/.")

    # Para 2026 usa nes.json/ncs.json de Requisicoes-Empenho-BCMS; para 2027+ só se pertencer ao ano
    nes_raw_obj = _carregar_json(req_dados_dir / "nes.json", {"nes": {}})
    ncs_raw_obj = _carregar_json(req_dados_dir / "ncs.json", {"ncs": {}})
    cred_raw_obj = _carregar_json(req_dados_dir / "credito.json", {"ncs": {}})
    uasgs_obj = _carregar_json(req_dados_dir / "uasgs.json", {"uasgs": {}})
    dash_data = _carregar_json(dash_json_path, {})

    nes_raw: dict[str, dict] = {}
    for k_ne, v_ne in (nes_raw_obj.get("nes") or {}).items():
        if f"{ano_ex}NE" in k_ne.upper():
            nes_raw[k_ne] = dict(v_ne)

    ncs_raw: dict[str, dict] = {}
    for k_nc, v_nc in (ncs_raw_obj.get("ncs") or {}).items():
        if f"{ano_ex}NC" in k_nc.upper():
            ncs_raw[k_nc] = dict(v_nc)

    cred_ncs: dict[str, dict] = {}
    for k_cr, v_cr in (cred_raw_obj.get("ncs") or {}).items():
        if f"{ano_ex}NC" in k_cr.upper():
            cred_ncs[k_cr] = dict(v_cr)

    pi_desc_map, nd_desc_map, uasg_nomes = _build_catalogo_descricoes(dash_data, uasgs_obj)

    dash_ne_map: dict[str, dict] = {}
    for n in (dash_data.get("empenhodata") or {}).get("nes") or []:
        ug = str(n.get("ug") or "").strip()
        ne_cod = str(n.get("ne") or "").strip().upper()
        if ug in UGS_BCMS and ne_cod.startswith(f"{ano_ex}NE"):
            dash_ne_map[f"{ug}:{ne_cod}"] = n

    nc_acao_map: dict[str, str] = {}
    for k_nc, nc_d in (dash_data.get("ncdata") or {}).items():
        if not k_nc.startswith("BCMS_"):
            continue
        nc_full = str(nc_d.get("nc") or "")
        m_full = re.match(r"^(\d{6})\d{5}(\d{4}NC\d{6})$", nc_full, re.I)
        if m_full and nc_d.get("acao"):
            nc_acao_map[f"{m_full.group(1)}:{m_full.group(2).upper()}"] = str(nc_d["acao"]).strip()

    # Escanear PDFs mais recentes do disco
    pdfs_ne_disco = _escanear_pdfs_ne_recentes(acervo_dir)
    pdfs_nc_disco = _escanear_pdfs_nc_recentes(acervo_dir)
    docs_sec = _indexar_documentos_secundarios(acervo_dir, ano_ex)

    ler_ne_fn = completar_ne_fn = ler_nc_fn = deriv_fn = None

    def _get_leitores():
        nonlocal ler_ne_fn, completar_ne_fn, ler_nc_fn, deriv_fn
        if ler_ne_fn is None:
            ler_ne_fn, completar_ne_fn, ler_nc_fn, deriv_fn = _garantir_leitores(req_projeto_dir)
        return ler_ne_fn, completar_ne_fn, ler_nc_fn, deriv_fn

    def _derivados_desc(desc_txt: str | None) -> dict:
        d = desc_txt or ""
        nc = re.search(r"(\d{4})\s?NC\s?(\d{6})", d, re.I)
        pr = re.search(r"PREG[ÃA]O\.?\s*(?:UG[GPN]+\.?\s*)?(\d{1,5})\s*/\s*(\d{4})", d, re.I)
        papel = re.search(r"\b(UGG|UGP|UGNP|UGN)\b", d, re.I)
        uasg = None
        if pr:
            resto = d[pr.end(): pr.end() + 60]
            m_u = re.search(r"\b(1\d{5}|\d{6})\b", resto)
            if m_u:
                uasg = m_u.group(1)
        return {
            "nc": f"{nc.group(1)}NC{nc.group(2)}" if nc else None,
            "pregao": f"{pr.group(1)}/{pr.group(2)}" if pr else None,
            "uasg_pregao": uasg,
            "papel": papel.group(1).upper() if papel else None,
        }

    # Releitura seletiva de PDFs de NE/NC novos no disco
    nes_relidas = 0
    for key_ne, pdf_info in pdfs_ne_disco.items():
        existente = nes_raw.get(key_ne)
        versao_ex = int(existente.get("versao") or 0) if existente else -1
        arq_ex = (existente.get("arquivo") or "") if existente else ""
        if reler_pdfs or not existente or int(pdf_info["versao"]) > versao_ex or arq_ex != pdf_info["nome"]:
            ler_ne, completar, _, _ = _get_leitores()
            try:
                lida = completar(ler_ne(pdf_info["path"]))
                lida["ug_pasta"] = key_ne.split(":")[0]
                lida["caminho"] = str(pdf_info["path"])
                nes_raw[key_ne] = lida
                nes_relidas += 1
            except Exception as exc:
                print(f"[Aviso] Falha ao reler NE {pdf_info['nome']}: {exc}")

    # Cache leve de datas de assinatura do OD para PDFs que já estavam em nes.json
    od_cache_path = acervo_dir / "AUDITORIA" / "cache_assinaturas_od.json"
    od_cache: dict[str, dict] = {}
    if od_cache_path.is_file():
        try:
            od_cache = json.loads(od_cache_path.read_text(encoding="utf-8"))
        except Exception:
            od_cache = {}
    od_cache_sujo = False
    for key_ne, pdf_info in pdfs_ne_disco.items():
        reg = nes_raw.get(key_ne)
        if not reg:
            continue
        if reg.get("data_assinatura_od"):
            continue
        sig = f"{pdf_info['nome']}:{pdf_info['tamanho']}:{pdf_info['mtime_ns']}"
        cached = od_cache.get(key_ne)
        if cached and cached.get("sig") == sig:
            reg["data_assinatura_od"] = cached.get("data_assinatura_od") or ""
            reg["assinatura_od_data_hora"] = cached.get("assinatura_od_data_hora") or ""
            continue
        d_od, dh_od = _extrair_assinatura_od_pdf(pdf_info["path"])
        reg["data_assinatura_od"] = d_od
        reg["assinatura_od_data_hora"] = dh_od
        od_cache[key_ne] = {"sig": sig, "data_assinatura_od": d_od, "assinatura_od_data_hora": dh_od}
        od_cache_sujo = True
    if od_cache_sujo:
        try:
            od_cache_path.parent.mkdir(parents=True, exist_ok=True)
            od_cache_path.write_text(json.dumps(od_cache, ensure_ascii=False), encoding="utf-8")
        except Exception:
            pass

    ncs_relidas = 0
    for key_nc_pasta, pdf_info in pdfs_nc_disco.items():
        ug_pasta, rest = key_nc_pasta.split("|", 1)
        existente = ncs_raw.get(rest)
        versao_ex = int(existente.get("versao") or 0) if existente else -1
        arq_ex = (existente.get("arquivo") or "") if existente else ""
        if reler_pdfs or not existente or int(pdf_info["versao"]) > versao_ex or arq_ex != pdf_info["nome"]:
            _, _, ler_nc, _ = _get_leitores()
            try:
                lida = ler_nc(pdf_info["path"])
                lida["ug_pasta"] = ug_pasta
                lida["caminho"] = str(pdf_info["path"])
                ncs_raw[rest] = lida
                ncs_relidas += 1
            except Exception as exc:
                print(f"[Aviso] Falha ao reler NC {pdf_info['nome']}: {exc}")

    if nes_relidas or ncs_relidas:
        print(f"[ETL] PDFs relidos do disco: {nes_relidas} NE(s), {ncs_relidas} NC(s).")

    # Mesclar histórico do Tesouro Gerencial (inclui NEs PENDENTE sem PDF!)
    tg_map = carregar_historico_tg(acervo_dir, ano_ex, usar_tg_online=usar_tg_online)
    novas_do_tg = 0
    valor_do_tg: list[str] = []
    for uid, tg_rec in tg_map.items():
        # O índice de Requisições também traz NE sem PDF, mas sem itens nem descrição: o TG é mais completo.
        if uid not in nes_raw or nes_raw[uid].get("tem_pdf") is False:
            deriv = _derivados_desc(tg_rec.get("descricao"))
            nes_raw[uid] = {
                "chave": tg_rec["chave"],
                "ug_pasta": tg_rec["ug"],
                "ug_emitente": tg_rec["ug"],
                "ano": ano_ex,
                "numero": tg_rec["numero"],
                "versao": "000",
                "versao_data_hora": "",
                "operacao_versao": "Inclusão",
                "data_emissao": tg_rec.get("data_emissao") or "",
                "tipo_empenho": tg_rec.get("tipo_empenho") or "",
                "nd": tg_rec.get("nd") or "",
                "nd_desc": tg_rec.get("nd_desc") or "",
                "pi": tg_rec.get("pi") or "",
                "pi_desc": tg_rec.get("pi_desc") or "",
                "favorecido_codigo": tg_rec.get("favorecido_codigo") or "",
                "favorecido_nome": tg_rec.get("favorecido_nome") or "",
                "descricao": tg_rec.get("descricao") or "",
                **_totais_tg(tg_rec),
                "derivados": deriv,
                "itens": tg_rec.get("itens") or [],
                "status_tg_assinatura": tg_rec.get("status_tg_assinatura") or "",
                "sistema_origem": tg_rec.get("sistema_origem") or "",
                "fonte_dados": tg_rec.get("fonte_tg") or "TG",
            }
            novas_do_tg += 1
        else:
            raw = nes_raw[uid]
            if tg_rec.get("status_tg_assinatura"):
                raw["status_tg_assinatura"] = tg_rec["status_tg_assinatura"]
            if tg_rec.get("sistema_origem") and not raw.get("sistema_origem"):
                raw["sistema_origem"] = tg_rec["sistema_origem"]
            if not raw.get("descricao") and tg_rec.get("descricao"):
                raw["descricao"] = tg_rec["descricao"]
            if not raw.get("derivados"):
                raw["derivados"] = _derivados_desc(raw.get("descricao"))
            if _aplicar_valor_tg(raw, tg_rec):
                valor_do_tg.append(uid)

    if valor_do_tg:
        print(f"[TG] {len(valor_do_tg)} NE(s) com valor do TG, mais novo que o do PDF: {', '.join(valor_do_tg)}.")
    if novas_do_tg:
        print(f"[TG] {novas_do_tg} NE(s) incorporadas diretamente do Tesouro Gerencial (sem PDF ainda).")

    # Coletar CNPJs públicos do exercício e sincronizar + indexar Certidões
    cnpjs_exercicio: set[str] = set()
    for uid, raw in nes_raw.items():
        f_tipo, f_dig, _ = classificar_favorecido_doc(raw.get("favorecido_codigo") or dash_ne_map.get(uid, {}).get("doc"))
        if f_tipo == "CNPJ" and len(f_dig) == 14:
            cnpjs_exercicio.add(f_dig)

    if copiar_certidoes:
        certs_copiadas = sincronizar_certidoes_fornecedores(acervo_dir, cert_global_dir, cnpjs_exercicio, ano_ex)
        if certs_copiadas:
            print(f"[Certidões] {certs_copiadas} PDF(s) espelhados para {acervo_dir.name}/Certidoes/.")

    certidoes_por_cnpj = indexar_certidoes(acervo_dir)

    # Montar registros consolidados de NEs
    nes_out: list[dict] = []
    nc_to_nes_keys: dict[str, list[str]] = defaultdict(list)
    chaves_restritas_lgpd: set[str] = set()
    diex_grupos: dict[str, list[str]] = defaultdict(list)

    for key_ne in sorted(nes_raw.keys()):
        raw = nes_raw[key_ne]
        ug = str(raw.get("ug_pasta") or raw.get("ug_emitente") or key_ne.split(":")[0]).strip()
        chave = str(raw.get("chave") or key_ne.split(":")[1]).strip().upper()
        uid = f"{ug}:{chave}"
        dash = dash_ne_map.get(uid, {})
        deriv = raw.get("derivados") or {}

        fav_doc_tipo, fav_doc_limpo, fav_doc_fmt = classificar_favorecido_doc(
            raw.get("favorecido_codigo") or dash.get("doc")
        )
        fav_nome = sanitizar_cpfs_texto(str(raw.get("favorecido_nome") or dash.get("fav") or "").strip())

        pi = str(raw.get("pi") or dash.get("pi") or "").strip()
        nd = str(raw.get("nd") or dash.get("nd") or "").strip()
        acao = str(dash.get("acao") or "").strip()
        pi_desc = str(dash.get("pi_desc") or raw.get("pi_desc") or pi_desc_map.get(pi, "")).strip()
        nd_desc = str(dash.get("nd_desc") or raw.get("nd_desc") or nd_desc_map.get(nd, "")).strip()

        nc_vinc = str(
            deriv.get("nc") or dash.get("nc") or dash.get("nc_citada") or ""
        ).strip().upper()
        if nc_vinc:
            nc_to_nes_keys[nc_vinc].append(uid)

        pregao = str(deriv.get("pregao") or "").strip()
        proc_lic = str(dash.get("proc") or "").strip()
        if not proc_lic and pregao:
            proc_lic = f"PREGAO {pregao}"

        data_br = str(raw.get("data_emissao") or dash.get("dia") or "").strip()
        data_iso = parse_data_iso(data_br)
        mes_ref = data_iso[5:7] if len(data_iso) >= 7 else ""

        # Documentos físicos vinculados (caminhos relativos ao acervo)
        documentos: list[dict] = []
        seen_rels: set[str] = set()

        pdf_of = pdfs_ne_disco.get(uid)
        if pdf_of:
            documentos.append(
                {
                    "tipo": "ne_oficial",
                    "rotulo": f"NE Oficial SIAFI (v{pdf_info_ver(pdf_of)})",
                    "caminho_relativo": pdf_of["rel"],
                    "nome_arquivo": pdf_of["nome"],
                    "tamanho_bytes": pdf_of["tamanho"],
                }
            )
            seen_rels.add(pdf_of["rel"])

        for extra_cat in ("req", "proc", "gva"):
            for doc in docs_sec[extra_cat].get(uid, []):
                if doc["caminho_relativo"] not in seen_rels:
                    documentos.append(doc)
                    seen_rels.add(doc["caminho_relativo"])

        # Status de assinatura (TG + PDF)
        tg_st = str(raw.get("status_tg_assinatura") or "").upper()
        if pdf_of:
            status_ass = "ASSINADA_COM_PDF"
            status_ass_rot = "Assinada (PDF)"
        elif tg_st == "ASSINADA":
            status_ass = "ASSINADA_SEM_PDF"
            status_ass_rot = "Assinada no TG (sem PDF)"
        else:
            status_ass = "PENDENTE_ASSINATURA"
            status_ass_rot = "Pendente de Assinatura (TG)"

        data_ass_od = str(raw.get("data_assinatura_od") or "").strip()
        data_ass_od_iso = parse_data_iso(data_ass_od)
        dh_ass_od = str(raw.get("assinatura_od_data_hora") or "").strip()

        itens_comp = _compactar_itens_ne(raw.get("itens") or [])
        subelementos = sorted(
            {
                f"{it['subelemento']} - {it['subelemento_nome']}".strip(" -")
                for it in itens_comp
                if it.get("subelemento")
            }
        )

        if "valor_atual_c" in raw and raw["valor_atual_c"] is not None:
            valor_atual_c = int(raw["valor_atual_c"])
        else:
            valor_atual_c = to_centavos(raw.get("valor_atual"))
            if valor_atual_c == 0 and raw.get("saldo_planilha") is not None:
                valor_atual_c = to_centavos(raw.get("saldo_planilha"))

        sigilo_lgpd = ocultar_lgpd and fav_doc_tipo == "CPF"
        if sigilo_lgpd:
            chaves_restritas_lgpd.add(uid)
            nes_out.append(
                {
                    "id": uid,
                    "tipo_doc": "NE",
                    "sigilo_lgpd": True,
                    "pdf_restrito_lgpd": True,
                    "ug": ug,
                    "ug_rotulo": UG_LABELS.get(ug, ug),
                    "chave": chave,
                    "numero": raw.get("numero"),
                    "ano": raw.get("ano") or ano_ex,
                    "versao": str(raw.get("versao") or "001").zfill(3),
                    "versao_data_hora": raw.get("versao_data_hora") or "",
                    "operacao_versao": raw.get("operacao_versao") or "",
                    "data_emissao": data_br,
                    "data_iso": data_iso,
                    "mes": mes_ref,
                    "tipo_empenho": normalizar_tipo_empenho(raw.get("tipo_empenho")),
                    "situacao": raw.get("situacao") or "NORMAL",
                    "situacao_rotulo": raw.get("situacao_rotulo") or "Empenho Inicial",
                    "status_assinatura": status_ass,
                    "status_assinatura_rotulo": status_ass_rot,
                    "status_tg_assinatura": tg_st,
                    "data_assinatura_od": data_ass_od,
                    "data_assinatura_od_iso": data_ass_od_iso,
                    "assinatura_od_data_hora": dh_ass_od,
                    "diex_numero": "",
                    "diex_origem": "",
                    "diex_label": "",
                    "diex_chave": "",
                    "data_requisicao_br": "",
                    "data_requisicao_iso": "",
                    "objeto_sugerido": "",
                    "nes_mesma_requisicao": [],
                    "esfera": str(raw.get("esfera") or "").strip(),
                    "ptres": str(raw.get("ptres") or "").strip(),
                    "fonte": str(raw.get("fonte") or "").strip(),
                    "nd": nd,
                    "nd_desc": nd_desc,
                    "ugr": str(raw.get("ugr") or "").strip(),
                    "pi": pi,
                    "pi_desc": pi_desc,
                    "acao": acao,
                    "processo_nup": "",
                    "processo_licitatorio": proc_lic,
                    "pregao": pregao,
                    "uasg_pregao": str(deriv.get("uasg_pregao") or "").strip(),
                    "papel_ug": str(deriv.get("papel") or "").strip(),
                    "modalidade": str(raw.get("modalidade_licitacao") or "").strip(),
                    "amparo": str(raw.get("amparo") or "").strip(),
                    "minuta": "",
                    "local_entrega": "",
                    "ordenador": "",
                    "responsavel": "",
                    "favorecido_tipo": "CPF",
                    "favorecido_doc": "OCULTO (LGPD)",
                    "favorecido_doc_limpo": "",
                    "favorecido_nome": "Pagamento Direto a Militar (Dados Ocultados · LGPD)",
                    "nc_vinculada": nc_vinc,
                    "prova_rastreabilidade": str(dash.get("prova") or "").strip(),
                    "prova_slug": str(dash.get("prova_slug") or "").strip(),
                    "valor_atual_c": None,
                    "valor_incluido_c": None,
                    "valor_reforcado_c": None,
                    "valor_anulado_c": None,
                    "cel_empenhado_c": None,
                    "cel_liquidado_c": None,
                    "cel_pago_c": None,
                    "cel_pct_liquidado": None,
                    "descricao": "Dados pessoais, favorecido, CPF e valores ocultados (LGPD — pagamento direto a militar).",
                    "subelementos": [],
                    "itens": [],
                    "qtd_itens": 0,
                    "certidoes_resumo": None,
                    "certidoes": [],
                    "documentos": [],
                    "tem_pdf": False,
                    "tem_processo": False,
                    "tem_requisicao": False,
                    "tem_certidoes": False,
                }
            )
            continue

        limpar_txt = sanitizar_cpfs_texto if ocultar_lgpd else (lambda s: str(s or ""))
        desc_segura = limpar_txt(str(raw.get("descricao") or dash.get("desc") or "").strip())
        proc_nup_seguro = limpar_txt(str(raw.get("processo") or "").strip())
        req_info = extrair_requisicao_info(desc_segura, proc_nup_seguro, ug)
        if req_info["diex_chave"]:
            diex_grupos[req_info["diex_chave"]].append(uid)

        # Cruzamento com Certidões para PJ (CNPJ 14 dígitos)
        if fav_doc_tipo == "CNPJ" and len(fav_doc_limpo) == 14:
            cert_resumo, cert_lista = avaliar_certidoes_para_ne(
                certidoes_por_cnpj.get(fav_doc_limpo, []),
                data_iso,
            )
            # Adiciona certidões da data exata (ou da consulta mais próxima se não houver exata) às abas de PDF
            certs_para_doc = [c for c in cert_lista if c["mesma_data_emissao"]]
            if not certs_para_doc and cert_lista:
                dt_ref = cert_lista[0]["data_emissao_iso"]
                certs_para_doc = [c for c in cert_lista if c["data_emissao_iso"] == dt_ref]
            for c in certs_para_doc:
                if c["caminho_relativo"] not in seen_rels:
                    tag_dt = "Data da NE" if c["mesma_data_emissao"] else c["data_emissao"]
                    documentos.append(
                        {
                            "tipo": "certidao",
                            "rotulo": f"Certidão · {c['tipo_rotulo']} ({tag_dt})",
                            "caminho_relativo": c["caminho_relativo"],
                            "nome_arquivo": c["nome_arquivo"],
                            "tamanho_bytes": c["tamanho_bytes"],
                        }
                    )
                    seen_rels.add(c["caminho_relativo"])
        else:
            rot_na = (
                "Não aplicável (Pessoa Física / CPF)"
                if fav_doc_tipo == "CPF"
                else "Não aplicável (UG/Outro)"
            )
            cert_resumo = {
                "status": "NAO_APLICAVEL",
                "status_rotulo": rot_na,
                "qtd_total": 0,
                "qtd_data_exata": 0,
                "menor_delta_dias": None,
                "tem_sicaf_exata": False,
                "tem_tcu_exata": False,
                "tem_cnj_exata": False,
                "alertas": [],
            }
            cert_lista = []

        nes_out.append(
            {
                "id": uid,
                "tipo_doc": "NE",
                "sigilo_lgpd": False,
                "pdf_restrito_lgpd": False,
                "ug": ug,
                "ug_rotulo": UG_LABELS.get(ug, ug),
                "chave": chave,
                "numero": raw.get("numero"),
                "ano": raw.get("ano") or ano_ex,
                "versao": str(raw.get("versao") or "001").zfill(3),
                "versao_data_hora": raw.get("versao_data_hora") or "",
                "operacao_versao": raw.get("operacao_versao") or "",
                "data_emissao": data_br,
                "data_iso": data_iso,
                "mes": mes_ref,
                "tipo_empenho": normalizar_tipo_empenho(raw.get("tipo_empenho")),
                "situacao": raw.get("situacao") or "NORMAL",
                "situacao_rotulo": raw.get("situacao_rotulo") or "Empenho Inicial",
                "status_assinatura": status_ass,
                "status_assinatura_rotulo": status_ass_rot,
                "status_tg_assinatura": tg_st,
                "data_assinatura_od": data_ass_od,
                "data_assinatura_od_iso": data_ass_od_iso,
                "assinatura_od_data_hora": dh_ass_od,
                "diex_numero": req_info["diex_numero"],
                "diex_origem": req_info["diex_origem"],
                "diex_label": req_info["diex_label"],
                "diex_chave": req_info["diex_chave"],
                "data_requisicao_br": req_info["data_requisicao_br"],
                "data_requisicao_iso": req_info["data_requisicao_iso"],
                "objeto_sugerido": req_info["objeto_sugerido"],
                "nes_mesma_requisicao": [],
                "esfera": str(raw.get("esfera") or "").strip(),
                "ptres": str(raw.get("ptres") or "").strip(),
                "fonte": str(raw.get("fonte") or "").strip(),
                "nd": nd,
                "nd_desc": nd_desc,
                "ugr": str(raw.get("ugr") or "").strip(),
                "pi": pi,
                "pi_desc": pi_desc,
                "acao": acao,
                "processo_nup": proc_nup_seguro,
                "processo_licitatorio": proc_lic,
                "pregao": pregao,
                "uasg_pregao": str(deriv.get("uasg_pregao") or "").strip(),
                "papel_ug": str(deriv.get("papel") or "").strip(),
                "modalidade": str(raw.get("modalidade_licitacao") or "").strip(),
                "amparo": str(raw.get("amparo") or "").strip(),
                "minuta": limpar_txt(str(raw.get("minuta") or "").strip()),
                "local_entrega": limpar_txt(str(raw.get("local_entrega") or "").strip()),
                "ordenador": limpar_txt(str(raw.get("ordenador") or "").strip()),
                "responsavel": limpar_txt(str(raw.get("responsavel") or "").strip()),
                "favorecido_tipo": fav_doc_tipo,
                "favorecido_doc": fav_doc_fmt,
                "favorecido_doc_limpo": fav_doc_limpo,
                "favorecido_nome": fav_nome,
                "nc_vinculada": nc_vinc,
                "prova_rastreabilidade": str(dash.get("prova") or "").strip(),
                "prova_slug": str(dash.get("prova_slug") or "").strip(),
                "valor_atual_c": valor_atual_c,
                "valor_incluido_c": to_centavos(raw.get("valor_incluido")),
                "valor_reforcado_c": to_centavos(raw.get("valor_reforcado")),
                "valor_anulado_c": to_centavos(raw.get("valor_anulado")),
                "cel_empenhado_c": to_centavos(dash.get("cel_emp")),
                "cel_liquidado_c": to_centavos(dash.get("cel_liq")),
                "cel_pago_c": to_centavos(dash.get("cel_pag")),
                "cel_pct_liquidado": dash.get("pct_liq"),
                "descricao": desc_segura,
                "subelementos": subelementos,
                "itens": itens_comp,
                "qtd_itens": len(itens_comp),
                "certidoes_resumo": cert_resumo,
                "certidoes": cert_lista,
                "documentos": documentos,
                "tem_pdf": any(d["tipo"] == "ne_oficial" for d in documentos),
                "tem_processo": any(d["tipo"] in ("processo_escaneado", "processo_montado") for d in documentos),
                "tem_requisicao": any(d["tipo"] == "requisicao" for d in documentos),
                "tem_certidoes": len(cert_lista) > 0,
            }
        )

    # Preencher vínculo entre NEs irmãs geradas pela mesma requisição/DIEx e propagar data única se faltar
    diex_datas_unicas: dict[str, tuple[str, str]] = {}
    for dk, ids in diex_grupos.items():
        if len(ids) < 2:
            continue
        datas = {
            (n["data_requisicao_iso"], n["data_requisicao_br"])
            for n in nes_out
            if n.get("diex_chave") == dk and n.get("data_requisicao_iso")
        }
        if len(datas) == 1:
            diex_datas_unicas[dk] = next(iter(datas))

    for ne_obj in nes_out:
        dk = ne_obj.get("diex_chave") or ""
        if dk and len(diex_grupos.get(dk, [])) >= 2:
            ne_obj["nes_mesma_requisicao"] = sorted(diex_grupos[dk])
            if not ne_obj.get("data_requisicao_iso") and dk in diex_datas_unicas:
                ne_obj["data_requisicao_iso"], ne_obj["data_requisicao_br"] = diex_datas_unicas[dk]

    # Indexar PDFs de NC por ug_emit:chave
    nc_pdf_lookup: dict[str, dict] = {}
    for key_nc_pasta, pdf_info in pdfs_nc_disco.items():
        _, rest = key_nc_pasta.split("|", 1)
        nc_pdf_lookup[rest] = pdf_info

    # Montar registros consolidados de NCs
    ncs_out: list[dict] = []
    for key_nc in sorted(ncs_raw.keys()):
        raw = ncs_raw[key_nc]
        ug_emit = str(raw.get("ug_emitente") or key_nc.split(":")[0]).strip()
        chave = str(raw.get("chave") or key_nc.split(":")[1]).strip().upper()
        uid = f"{ug_emit}:{chave}"
        nome_emit = str(raw.get("nome_emitente") or uasg_nomes.get(ug_emit) or "").strip()
        cred_info = cred_ncs.get(uid) or {}
        fav_cred = cred_info.get("favorecidas") or {}

        itens_bcms = []
        ugs_fav_bcms: set[str] = set()
        esferas: set[str] = set()
        ptres_set: set[str] = set()
        fontes_set: set[str] = set()
        nds_set: set[str] = set()
        ugrs_set: set[str] = set()
        pis_set: set[str] = set()
        valor_bcms_c = 0

        for it in raw.get("itens") or []:
            ug_f = str(it.get("ug_favorecida") or "").strip()
            if ug_f not in UGS_BCMS:
                continue
            ugs_fav_bcms.add(ug_f)
            v_it_c = to_centavos(it.get("valor"))
            valor_bcms_c += v_it_c

            destinos_fmt = []
            for cel in it.get("destino") or []:
                esf = str(cel.get("esfera") or "").strip()
                pt = str(cel.get("ptres") or "").strip()
                ft = str(cel.get("fonte") or "").strip()
                nd_c = str(cel.get("nd") or "").strip()
                ugr_c = str(cel.get("ugr") or "").strip()
                pi_c = str(cel.get("pi") or "").strip()
                if esf:
                    esferas.add(esf)
                if pt:
                    ptres_set.add(pt)
                if ft:
                    fontes_set.add(ft)
                if nd_c:
                    nds_set.add(nd_c)
                if ugr_c:
                    ugrs_set.add(ugr_c)
                if pi_c:
                    pis_set.add(pi_c)
                destinos_fmt.append(
                    {
                        "esfera": esf,
                        "ptres": pt,
                        "fonte": ft,
                        "nd": nd_c,
                        "nd_desc": nd_desc_map.get(nd_c, ""),
                        "ugr": ugr_c,
                        "pi": pi_c,
                        "pi_desc": pi_desc_map.get(pi_c, ""),
                        "valor_c": to_centavos(cel.get("valor")),
                    }
                )

            origens_fmt = [
                {
                    "esfera": str(c.get("esfera") or "").strip(),
                    "ptres": str(c.get("ptres") or "").strip(),
                    "fonte": str(c.get("fonte") or "").strip(),
                    "nd": str(c.get("nd") or "").strip(),
                    "ugr": str(c.get("ugr") or "").strip(),
                    "pi": str(c.get("pi") or "").strip(),
                    "valor_c": to_centavos(c.get("valor")),
                }
                for c in (it.get("origem") or [])
            ]

            itens_bcms.append(
                {
                    "seq": it.get("seq"),
                    "situacao": it.get("situacao") or "",
                    "ug_favorecida": ug_f,
                    "nome_favorecida": it.get("nome_favorecida") or "",
                    "com_detalhamento": bool(it.get("com_detalhamento")),
                    "valor_c": v_it_c,
                    "origem": origens_fmt,
                    "destino": destinos_fmt,
                }
            )

        valor_prov_c = 0
        valor_emp_c = 0
        valor_disp_c = 0
        status_exec_list: list[str] = []
        for ug_f, fc_data in fav_cred.items():
            if ug_f not in UGS_BCMS:
                continue
            ugs_fav_bcms.add(ug_f)
            valor_prov_c += to_centavos(fc_data.get("prov"))
            valor_emp_c += to_centavos(fc_data.get("emp"))
            valor_disp_c += to_centavos(fc_data.get("cred"))
            if fc_data.get("status"):
                status_exec_list.append(str(fc_data["status"]))
            for cel in fc_data.get("celulas") or []:
                if cel.get("ptres"):
                    ptres_set.add(str(cel["ptres"]).strip())
                if cel.get("pi"):
                    pis_set.add(str(cel["pi"]).strip())
                if cel.get("nd"):
                    nds_set.add(str(cel["nd"]).strip())

        if not ugs_fav_bcms and raw.get("ug_pasta") in UGS_BCMS:
            ugs_fav_bcms.add(str(raw["ug_pasta"]))

        pdf_info = nc_pdf_lookup.get(uid)
        if not pdf_info and raw.get("caminho"):
            p_raw = Path(raw["caminho"])
            if p_raw.is_file() and acervo_dir in p_raw.parents:
                pdf_info = {
                    "rel": p_raw.relative_to(acervo_dir).as_posix(),
                    "nome": p_raw.name,
                    "tamanho": p_raw.stat().st_size,
                    "versao": str(raw.get("versao") or "000").zfill(3),
                }

        documentos = (
            [
                {
                    "tipo": "nc_oficial",
                    "rotulo": f"Nota de Crédito SIAFI (v{pdf_info['versao']})",
                    "caminho_relativo": pdf_info["rel"],
                    "nome_arquivo": pdf_info["nome"],
                    "tamanho_bytes": pdf_info["tamanho"],
                }
            ]
            if pdf_info
            else []
        )

        data_br = str(raw.get("data_emissao") or cred_info.get("dia") or "").strip()
        data_iso = parse_data_iso(data_br)
        mes_ref = data_iso[5:7] if len(data_iso) >= 7 else ""
        nes_vinc = sorted(set(nc_to_nes_keys.get(chave, [])))
        valor_total_c = to_centavos(raw.get("total"))
        if valor_bcms_c == 0:
            valor_bcms_c = abs(valor_prov_c) if valor_prov_c else valor_total_c

        pis_list = sorted(pis_set)
        nds_list = sorted(nds_set)

        descricao_raw = str(raw.get("descricao") or cred_info.get("obj") or "").strip()
        sigilo_lgpd_nc = ocultar_lgpd and texto_contem_cpf_valido(descricao_raw)
        if sigilo_lgpd_nc:
            chaves_restritas_lgpd.add(uid)
            for it in itens_bcms:
                it["valor_c"] = None
                for c in it.get("origem") or []:
                    c["valor_c"] = None
                for c in it.get("destino") or []:
                    c["valor_c"] = None
            documentos_nc: list[dict] = []
            descricao_nc = "Dados pessoais, favorecido, CPF e valores ocultados (LGPD — crédito nominativo para pagamento direto a militar)."
            val_total_out = None
            val_bcms_out = None
            val_prov_out = None
            val_emp_out = None
            val_disp_out = None
        else:
            documentos_nc = documentos
            descricao_nc = sanitizar_cpfs_texto(descricao_raw) if ocultar_lgpd else descricao_raw
            val_total_out = valor_total_c
            val_bcms_out = valor_bcms_c
            val_prov_out = valor_prov_c
            val_emp_out = valor_emp_c
            val_disp_out = valor_disp_c

        ncs_out.append(
            {
                "id": uid,
                "tipo_doc": "NC",
                "sigilo_lgpd": sigilo_lgpd_nc,
                "pdf_restrito_lgpd": sigilo_lgpd_nc,
                "chave": chave,
                "numero": raw.get("numero"),
                "ano": raw.get("ano") or ano_ex,
                "ug_emitente": ug_emit,
                "nome_emitente": nome_emit,
                "ugs_favorecidas": sorted(ugs_fav_bcms),
                "ug_principal": sorted(ugs_fav_bcms)[0] if ugs_fav_bcms else str(raw.get("ug_pasta") or ""),
                "data_emissao": data_br,
                "data_iso": data_iso,
                "mes": mes_ref,
                "versao": str(raw.get("versao") or "000").zfill(3),
                "versao_data_hora": raw.get("versao_data_hora") or "",
                "operacao_versao": raw.get("operacao_versao") or "",
                "tipo_nc": str(raw.get("tipo_nc") or cred_info.get("op") or "").strip(),
                "status": str(raw.get("status") or "").strip(),
                "status_execucao": " / ".join(sorted(set(status_exec_list))),
                "acao": nc_acao_map.get(uid, ""),
                "esferas": sorted(esferas),
                "ptres": sorted(ptres_set),
                "fontes": sorted(fontes_set),
                "nds": nds_list,
                "nd_descs": {nd_c: nd_desc_map.get(nd_c, "") for nd_c in nds_list if nd_desc_map.get(nd_c)},
                "ugrs": sorted(ugrs_set),
                "pis": pis_list,
                "pi_descs": {pi_c: pi_desc_map.get(pi_c, "") for pi_c in pis_list if pi_desc_map.get(pi_c)},
                "valor_total_c": val_total_out,
                "valor_bcms_c": val_bcms_out,
                "valor_provisionado_c": val_prov_out,
                "valor_empenhado_c": val_emp_out,
                "valor_disponivel_c": val_disp_out,
                "descricao": descricao_nc,
                "itens": itens_bcms,
                "qtd_itens_total": len(raw.get("itens") or []),
                "qtd_itens_bcms": len(itens_bcms),
                "nes_vinculadas": nes_vinc,
                "documentos": documentos_nc,
                "tem_pdf": bool(documentos_nc),
            }
        )

    filtros = _construir_facetas(nes_out, ncs_out, pi_desc_map, nd_desc_map)
    agora = datetime.now()
    totais = {
        "qtd_nes": len(nes_out),
        "qtd_nes_sigilo_lgpd": sum(1 for n in nes_out if n.get("sigilo_lgpd")),
        "qtd_nes_com_pdf": sum(1 for n in nes_out if n["tem_pdf"]),
        "qtd_nes_pendentes_assinatura": sum(1 for n in nes_out if n.get("status_assinatura") == "PENDENTE_ASSINATURA"),
        "qtd_nes_assinadas_sem_pdf": sum(1 for n in nes_out if n.get("status_assinatura") == "ASSINADA_SEM_PDF"),
        "qtd_nes_com_processo": sum(1 for n in nes_out if n["tem_processo"]),
        "qtd_nes_com_requisicao": sum(1 for n in nes_out if n["tem_requisicao"]),
        "qtd_nes_certidoes_ok": sum(
            1 for n in nes_out if (n.get("certidoes_resumo") or {}).get("status") == "CONFORME_DATA_EXATA"
        ),
        "qtd_certidoes_cnpjs": len(certidoes_por_cnpj),
        "qtd_certidoes_pdfs": sum(len(v) for v in certidoes_por_cnpj.values()),
        "qtd_ncs": len(ncs_out),
        "qtd_ncs_sigilo_lgpd": sum(1 for c in ncs_out if c.get("sigilo_lgpd")),
        "qtd_ncs_com_pdf": sum(1 for c in ncs_out if c["tem_pdf"]),
        "qtd_empresas_unicas": len(filtros["empresas"]),
        "total_empenhado_liquido_c": sum(
            n["valor_atual_c"] for n in nes_out if not n.get("sigilo_lgpd") and n["valor_atual_c"] is not None
        ),
        "total_creditos_provisionados_c": sum(
            c["valor_provisionado_c"]
            for c in ncs_out
            if not c.get("sigilo_lgpd") and c["valor_provisionado_c"] is not None
        ),
        "total_creditos_disponiveis_c": sum(
            c["valor_disponivel_c"]
            for c in ncs_out
            if not c.get("sigilo_lgpd") and c["valor_disponivel_c"] is not None
        ),
    }

    banco = {
        "meta": {
            "versao_schema": "1.2.0",
            "unidade": "Batalhão Central de Manutenção e Suprimento (BCMS)",
            "ugs": list(UGS_BCMS),
            "exercicio": ano_ex,
            "gerado_em_iso": agora.isoformat(timespec="seconds"),
            "gerado_em_br": agora.strftime("%d/%m/%Y %H:%M"),
            "posicao_credito": cred_raw_obj.get("posicao") or "",
            "chaves_restritas_lgpd": sorted(chaves_restritas_lgpd),
            "totais": totais,
        },
        "filtros": filtros,
        "empenhos": nes_out,
        "creditos": ncs_out,
        "certidoes_catalogo": {
            cnpj: {
                "cnpj": cnpj,
                "razao_social": next((c["razao_social"] for c in lst if c.get("razao_social")), ""),
                "qtd": len(lst),
                "ultima_data_iso": lst[0]["data_emissao_iso"] if lst else "",
            }
            for cnpj, lst in sorted(certidoes_por_cnpj.items())
        },
    }

    json_serialized = json.dumps(banco, ensure_ascii=False, separators=(",", ":"))
    if ocultar_lgpd and texto_contem_cpf_valido(json_serialized):
        raise ValueError("Bloqueio LGPD: CPF válido detectado no banco serializado antes da gravação!")

    saida_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = saida_path.with_suffix(f".{os.getpid()}.tmp")
    tmp_path.write_text(json_serialized, encoding="utf-8")
    tmp_path.replace(saida_path)
    return banco


def pdf_info_ver(pdf_info: dict) -> str:
    return str(pdf_info.get("versao") or "001").zfill(3)


def _construir_facetas(
    nes: list[dict],
    ncs: list[dict],
    pi_desc_map: dict[str, str],
    nd_desc_map: dict[str, str],
) -> dict[str, list[dict]]:
    def _from_counter(cnt: Counter, labels: dict[str, str] | None = None, sort_by_key: bool = True):
        items = list(cnt.items())
        if sort_by_key:
            items.sort(key=lambda x: x[0])
        else:
            items.sort(key=lambda x: (-x[1], x[0]))
        out = []
        for k, qtd in items:
            if not k:
                continue
            rot = labels.get(k, k) if labels else k
            if labels and k in labels and labels[k] and labels[k] != k:
                rot = f"{k} — {labels[k]}" if not labels[k].startswith(k) else labels[k]
            out.append({"valor": k, "rotulo": rot, "qtd": qtd})
        return out

    c_ug = Counter()
    c_emp = Counter()
    emp_names: dict[str, str] = {}
    c_nc = Counter()
    c_pi = Counter()
    c_nd = Counter()
    c_ptres = Counter()
    c_fonte = Counter()
    c_ugr = Counter()
    c_acao = Counter()
    c_sit_ne = Counter()
    c_mod = Counter()
    c_tipo_emp = Counter()
    c_pregao = Counter()
    c_sub = Counter()
    c_mes = Counter()
    c_emit = Counter()
    emit_names: dict[str, str] = {}
    c_status_nc = Counter()

    for n in nes:
        c_ug[n["ug"]] += 1
        if n["favorecido_nome"] and not n.get("sigilo_lgpd"):
            chave_emp = n["favorecido_doc_limpo"] or n["favorecido_nome"]
            c_emp[chave_emp] += 1
            if n["favorecido_doc"]:
                emp_names[chave_emp] = f"{n['favorecido_nome']} ({n['favorecido_doc']})"
            else:
                emp_names[chave_emp] = n["favorecido_nome"]
        if n["nc_vinculada"]:
            c_nc[n["nc_vinculada"]] += 1
        if n["pi"]:
            c_pi[n["pi"]] += 1
        if n["nd"]:
            c_nd[n["nd"]] += 1
        if n["ptres"]:
            c_ptres[n["ptres"]] += 1
        if n["fonte"]:
            c_fonte[n["fonte"]] += 1
        if n["ugr"]:
            c_ugr[n["ugr"]] += 1
        if n["acao"]:
            c_acao[n["acao"]] += 1
        if n["situacao_rotulo"]:
            c_sit_ne[n["situacao_rotulo"]] += 1
        if n["modalidade"]:
            c_mod[n["modalidade"]] += 1
        if n["tipo_empenho"]:
            c_tipo_emp[n["tipo_empenho"]] += 1
        if n["pregao"]:
            c_pregao[n["pregao"]] += 1
        for s in n["subelementos"]:
            c_sub[s] += 1
        if n["mes"]:
            c_mes[n["mes"]] += 1

    for c in ncs:
        for ug_f in c["ugs_favorecidas"]:
            c_ug[ug_f] += 1
        c_nc[c["chave"]] += 1
        c_emit[c["ug_emitente"]] += 1
        if c["nome_emitente"]:
            emit_names[c["ug_emitente"]] = f"{c['ug_emitente']} — {c['nome_emitente']}"
        for p in c["pis"]:
            c_pi[p] += 1
        for nd_c in c["nds"]:
            c_nd[nd_c] += 1
        for pt in c["ptres"]:
            c_ptres[pt] += 1
        for ft in c["fontes"]:
            c_fonte[ft] += 1
        for ugr_c in c["ugrs"]:
            c_ugr[ugr_c] += 1
        if c["acao"]:
            c_acao[c["acao"]] += 1
        if c["status"]:
            c_status_nc[c["status"]] += 1
        if c["mes"]:
            c_mes[c["mes"]] += 1

    empresas_out = [
        {"valor": k, "rotulo": emp_names.get(k, k), "qtd": qtd}
        for k, qtd in sorted(c_emp.items(), key=lambda x: emp_names.get(x[0], x[0]))
    ]

    return {
        "ugs": _from_counter(c_ug, UG_LABELS),
        "empresas": empresas_out,
        "ncs": _from_counter(c_nc),
        "pis": _from_counter(c_pi, pi_desc_map),
        "nds": _from_counter(c_nd, nd_desc_map),
        "ptres": _from_counter(c_ptres),
        "fontes": _from_counter(c_fonte),
        "ugrs": _from_counter(c_ugr),
        "acoes": _from_counter(c_acao),
        "ug_emitentes": _from_counter(c_emit, emit_names),
        "situacoes_ne": _from_counter(c_sit_ne, sort_by_key=False),
        "status_nc": _from_counter(c_status_nc, sort_by_key=False),
        "modalidades": _from_counter(c_mod, sort_by_key=False),
        "tipos_empenho": _from_counter(c_tipo_emp, sort_by_key=False),
        "pregoes": _from_counter(c_pregao),
        "subelementos": _from_counter(c_sub),
        "meses": _from_counter(c_mes, MESES_PT),
    }


def carregar_env_local(env_path: Path | None = None) -> dict[str, str]:
    """Lê pares CHAVE=VALOR do arquivo .env local, mantendo prioridade para os.environ."""
    caminho = Path(env_path) if env_path is not None else DEFAULT_ENV_PATH
    valores: dict[str, str] = {}
    if caminho.is_file():
        for linha_bruta in caminho.read_text(encoding="utf-8").splitlines():
            linha = linha_bruta.strip()
            if not linha or linha.startswith("#") or "=" not in linha:
                continue
            chave, _, valor = linha.partition("=")
            chave = chave.strip()
            valor = valor.strip().strip('"').strip("'")
            if chave:
                valores[chave] = valor
    for k in ("APPS_SCRIPT_URL", "APPS_SCRIPT_TOKEN"):
        if os.environ.get(k):
            valores[k] = os.environ[k].strip()
    return valores


def notificar_ponte_apps_script(env_path: Path | None = None, timeout: int = 90) -> dict:
    """Solicita rebuild_map na ponte Google Apps Script (fail-safe: nunca derruba o build)."""
    env = carregar_env_local(env_path)
    url = env.get("APPS_SCRIPT_URL", "").strip()
    token = env.get("APPS_SCRIPT_TOKEN", "").strip()
    if not url or not token:
        return {"ok": False, "ignorado": True, "motivo": "credenciais ausentes"}

    payload = json.dumps({"action": "rebuild_map", "token": token}).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=payload,
        headers={"Content-Type": "text/plain;charset=utf-8"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except Exception as exc:
        return {"ok": False, "erro": str(exc)}


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Gera banco_consulta_bcms.json diretamente na pasta do Google Drive."
    )
    parser.add_argument("--acervo", type=Path, default=DEFAULT_ACERVO)
    parser.add_argument("--req-dados", type=Path, default=DEFAULT_REQ_DADOS)
    parser.add_argument("--dash-json", type=Path, default=DEFAULT_DASH_JSON)
    parser.add_argument("--cert-global", type=Path, default=DEFAULT_CERT_GLOBAL)
    parser.add_argument("--saida", type=Path, default=None)
    parser.add_argument("--exercicio", type=int, default=None)
    parser.add_argument("--reler-pdfs", action="store_true", help="Força releitura de todos os PDFs")
    parser.add_argument("--nao-copiar-ncs", action="store_true", help="Não copia NCs faltantes")
    parser.add_argument("--nao-copiar-certidoes", action="store_true", help="Não espelha certidões da base global")
    parser.add_argument("--offline-tg", action="store_true", help="Não consulta URL online do Tesouro Gerencial")
    parser.add_argument(
        "--ocultar-lgpd",
        action="store_true",
        help="Oculta dados, valores e PDFs de NEs/NCs com CPF (modo restrito LGPD)",
    )
    parser.add_argument(
        "--sem-rebuild-drive",
        action="store_true",
        help="Não notifica a ponte Google Apps Script após gerar o banco",
    )
    args = parser.parse_args()
    saida = args.saida or (Path(args.acervo) / "banco_consulta_bcms.json")

    banco = gerar_banco(
        acervo_dir=args.acervo,
        req_dados_dir=args.req_dados,
        dash_json_path=args.dash_json,
        saida_path=saida,
        reler_pdfs=args.reler_pdfs,
        copiar_ncs=not args.nao_copiar_ncs,
        copiar_certidoes=not args.nao_copiar_certidoes,
        cert_global_dir=args.cert_global,
        exercicio=args.exercicio,
        usar_tg_online=not args.offline_tg,
        ocultar_lgpd=args.ocultar_lgpd,
    )
    t = banco["meta"]["totais"]
    size_mb = saida.stat().st_size / (1024 * 1024)
    print(f"[OK] Banco ({banco['meta']['exercicio']}) gerado: {saida} ({size_mb:.2f} MB)")
    print(
        f"     NEs={t['qtd_nes']} (PDF={t['qtd_nes_com_pdf']}, PendTG={t['qtd_nes_pendentes_assinatura']}, "
        f"Proc={t['qtd_nes_com_processo']}, Req={t['qtd_nes_com_requisicao']}, CertOK={t['qtd_nes_certidoes_ok']}) | "
        f"NCs={t['qtd_ncs']} (PDF={t['qtd_ncs_com_pdf']}) | Certidões={t['qtd_certidoes_pdfs']} ({t['qtd_certidoes_cnpjs']} CNPJs)"
    )
    if not args.sem_rebuild_drive:
        ponte = notificar_ponte_apps_script()
        if ponte.get("ok"):
            print(
                f"[Drive] Mapa da ponte Apps Script atualizado: "
                f"{ponte.get('arquivos_mapeados')} PDF(s)."
            )
        elif ponte.get("ignorado"):
            print("[Drive] Rebuild da ponte ignorado (credenciais .env não configuradas).")
        else:
            print(f"[Aviso] Ponte Apps Script não respondeu: {ponte.get('erro')}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
