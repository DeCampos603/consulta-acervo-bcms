# -*- coding: utf-8 -*-
"""Servidor HTTP local seguro para o sistema de consulta e montagem de processos BCMS.

Serve os arquivos estáticos de `site/` na raiz `/` e disponibiliza API local
restrita a `127.0.0.1` lendo/gravando diretamente na pasta do Acervo (2026 ou 2027)
com proteção estrita contra path traversal e bloqueio LGPD.
"""

from __future__ import annotations

import argparse
import base64
import functools
import json
import mimetypes
import re
import shutil
import sys
import urllib.parse
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

SCRIPTS_DIR = Path(__file__).resolve().parent
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

import gerar_banco_consulta as gbc  # noqa: E402

PROJETO_DIR = SCRIPTS_DIR.parent
SITE_DIR = PROJETO_DIR / "site"
DEFAULT_ACERVO = PROJETO_DIR.parent / "Acervo-Empenhos-BCMS-2026"

MAX_UPLOAD_BYTES = 25 * 1024 * 1024

_RE_NE_CPF_NOME = re.compile(r"^NE_\d{6}_\d{4}NE\d{6}_v\d+_\d{11}_", re.I)
_RE_UG_NE = re.compile(r"(160329|167329)_(\d{4}NE\d{6})", re.I)
_RE_PROC = re.compile(r"^PROCESSOS (?:ESCANEADOS|MONTADOS) (\d{4})/(160|167)[^/]*/.*NE_(\d+)", re.I)
_RE_NC_NOME = re.compile(r"^NC_(\d{6})_(\d{4}NC\d{6})_", re.I)
_CACHE_RESTRITAS: dict[str, tuple[float, set[str]]] = {}


def pastas_permitidas_para_acervo(acervo_dir: Path) -> set[str]:
    ano = gbc.inferir_exercicio(acervo_dir)
    return {
        "Empenhos",
        "Empenhos GVA",
        "Notas de Crédito",
        "Certidoes",
        "Certidões",
        f"REQUISICOES_REFORCO_ANULACAO_{ano}",
        f"PROCESSOS ESCANEADOS {ano}",
        f"PROCESSOS MONTADOS {ano}",
    }


def _carregar_chaves_restritas(acervo_dir: Path) -> set[str]:
    banco = acervo_dir / "banco_consulta_bcms.json"
    if not banco.is_file():
        return set()
    mtime = banco.stat().st_mtime
    key = str(banco.resolve())
    cached = _CACHE_RESTRITAS.get(key)
    if cached and cached[0] == mtime:
        return cached[1]
    try:
        data = json.loads(banco.read_text(encoding="utf-8"))
        chaves = {
            str(c).upper()
            for c in ((data.get("meta") or {}).get("chaves_restritas_lgpd") or [])
        }
    except Exception:
        chaves = set()
    _CACHE_RESTRITAS[key] = (mtime, chaves)
    return chaves


def eh_pdf_restrito_lgpd(acervo_dir: Path, rel_posix: str, nome_arquivo: str) -> bool:
    """Bloqueia PDF apenas se sua chave estiver explicitamente listada em `chaves_restritas_lgpd`."""
    restritas = _carregar_chaves_restritas(acervo_dir)
    if not restritas:
        return False
    m_ne = _RE_UG_NE.search(f"{rel_posix} {nome_arquivo}")
    if m_ne and f"{m_ne.group(1)}:{m_ne.group(2).upper()}" in restritas:
        return True
    m_proc = _RE_PROC.match(rel_posix)
    if m_proc:
        ano = m_proc.group(1)
        ug = f"{m_proc.group(2)}329"
        chave = f"{ano}NE{int(m_proc.group(3)):06d}"
        if f"{ug}:{chave}" in restritas:
            return True
    m_nc = _RE_NC_NOME.match(nome_arquivo)
    if m_nc and f"{m_nc.group(1)}:{m_nc.group(2).upper()}" in restritas:
        return True
    return False


def _fallback_pdf_ne_nc(alvo: Path) -> Path | None:
    """Se o timestamp/versão da NE ou NC mudou no disco, localiza a versão mais recente na mesma pasta."""
    pasta = alvo.parent
    if not pasta.is_dir():
        return None
    m_ne = gbc.RE_NE_PDF.match(alvo.name)
    if m_ne:
        prefixo = f"NE_{m_ne.group(1)}_{m_ne.group(2)}_v"
        candidatos = []
        for f in pasta.glob(f"{prefixo}*.pdf"):
            mf = gbc.RE_NE_PDF.match(f.name)
            if mf:
                candidatos.append(((int(mf.group(3)), mf.group(5)), f))
        if candidatos:
            candidatos.sort(key=lambda item: item[0], reverse=True)
            return candidatos[0][1]
    m_nc = gbc.RE_NC_PDF.match(alvo.name)
    if m_nc:
        prefixo = f"NC_{m_nc.group(1)}_{m_nc.group(2)}_v"
        candidatos = []
        for f in pasta.glob(f"{prefixo}*.pdf"):
            mf = gbc.RE_NC_PDF.match(f.name)
            if mf:
                candidatos.append(((int(mf.group(3)), mf.group(4)), f))
        if candidatos:
            candidatos.sort(key=lambda item: item[0], reverse=True)
            return candidatos[0][1]
    return None


def resolver_pdf_seguro(acervo_dir: Path, rel_path: str) -> Path | None:
    """Resolve um caminho relativo garantindo confinamento estrito às subpastas permitidas."""
    limpo = urllib.parse.unquote(rel_path or "").strip().lstrip("/\\")
    if not limpo or ".." in Path(limpo).parts:
        return None
    partes = Path(limpo).parts
    if not partes or partes[0] not in pastas_permitidas_para_acervo(acervo_dir):
        return None
    raiz = acervo_dir.resolve()
    alvo = (raiz / limpo).resolve()
    if not alvo.is_relative_to(raiz):
        return None
    if not alvo.is_file():
        alternativo = _fallback_pdf_ne_nc(alvo)
        if alternativo is None:
            return None
        alvo = alternativo.resolve()
        if not alvo.is_relative_to(raiz):
            return None
    if not alvo.is_file() or alvo.suffix.lower() != ".pdf":
        return None
    rel_posix = alvo.relative_to(raiz).as_posix()
    if eh_pdf_restrito_lgpd(raiz, rel_posix, alvo.name):
        return None
    return alvo


def _sanitizar_nome_arquivo_pdf(nome: str) -> str | None:
    base = Path(str(nome or "").strip()).name
    if not base or "/" in base or "\\" in base or ".." in base:
        return None
    base = re.sub(r'[<>:"|?*\x00-\x1f]', "_", base).strip(" .")
    if not base.lower().endswith(".pdf"):
        return None
    return base


def _sanitizar_razao_pasta(razao: str) -> str:
    limpa = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "", str(razao or "")).strip(" .")
    return limpa or "FORNECEDOR"


def salvar_certidao_local(
    acervo_dir: Path,
    cnpj: str,
    razao_social: str,
    filename: str,
    raw_bytes: bytes,
    cert_global_dir: Path | None = None,
) -> dict:
    """Salva PDF de certidão em `<Acervo>/Certidoes/<CNPJ> - <RAZAO>/` sem sobrescrever e espelha no acervo global."""
    cnpj_dig = re.sub(r"\D", "", str(cnpj or ""))
    if len(cnpj_dig) != 14:
        raise ValueError("CNPJ inválido (deve conter 14 dígitos).")
    nome_seguro = _sanitizar_nome_arquivo_pdf(filename)
    if not nome_seguro:
        raise ValueError("Nome de arquivo PDF inválido.")
    if not raw_bytes or not raw_bytes.startswith(b"%PDF-"):
        raise ValueError("O arquivo enviado não possui cabeçalho PDF válido.")
    if len(raw_bytes) > MAX_UPLOAD_BYTES:
        raise ValueError("Arquivo excede o limite de 25 MB.")

    raiz = acervo_dir.resolve()
    cert_root = raiz / "Certidoes"
    cert_root.mkdir(parents=True, exist_ok=True)

    existentes = [d for d in cert_root.iterdir() if d.is_dir() and d.name.startswith(f"{cnpj_dig} - ")]
    if existentes:
        dest_dir = existentes[0]
    else:
        dest_dir = cert_root / f"{cnpj_dig} - {_sanitizar_razao_pasta(razao_social)}"
    dest_dir.mkdir(parents=True, exist_ok=True)

    alvo = (dest_dir / nome_seguro).resolve()
    if not alvo.is_relative_to(cert_root.resolve()):
        raise ValueError("Caminho de destino inválido.")

    already_exists = alvo.is_file()
    if not already_exists:
        alvo.write_bytes(raw_bytes)

    # Espelha na base global Acervo-Certidoes-Fornecedores (se existir no mesmo nível)
    global_dir = cert_global_dir if cert_global_dir is not None else (raiz.parent / "Acervo-Certidoes-Fornecedores")
    if global_dir.is_dir():
        g_exist = [d for d in global_dir.iterdir() if d.is_dir() and d.name.startswith(f"{cnpj_dig} - ")]
        g_dest = g_exist[0] if g_exist else (global_dir / dest_dir.name)
        g_dest.mkdir(parents=True, exist_ok=True)
        g_alvo = g_dest / nome_seguro
        if not g_alvo.is_file():
            shutil.copy2(alvo, g_alvo)

    # Analisa metadados sanitizados (sem CPF) para resposta imediata na UI
    m_arq = gbc.RE_CERT_ARQ.match(alvo.name)
    if m_arq and m_arq.group("tipo") in gbc.CERT_TIPOS:
        tipo_cod = m_arq.group("tipo")
        dt = gbc._parse_data_cert_nome(m_arq.group("data"))
        try:
            import pymupdf
            doc = pymupdf.open(alvo)
            txt_pdf = "\n".join(pg.get_text() for pg in doc)
            doc.close()
        except Exception:
            txt_pdf = ""
    else:
        tipo_cod, _cnpj_lido, dt, txt_pdf = gbc._identificar_certidao_por_texto(alvo)

    analise = gbc._analisar_texto_certidao(tipo_cod, txt_pdf) if tipo_cod else {
        "situacao": "VERIFICAR",
        "alertas": [],
        "menor_validade_iso": "",
    }
    rel_posix = alvo.relative_to(raiz).as_posix()
    return {
        "ok": True,
        "already_exists": already_exists,
        "certidao": {
            "cnpj": cnpj_dig,
            "razao_social": dest_dir.name.split(" - ", 1)[1] if " - " in dest_dir.name else razao_social,
            "tipo_codigo": tipo_cod or "certidao_pdf",
            "tipo_rotulo": gbc.CERT_TIPOS.get(tipo_cod, "Certidão Anexada"),
            "data_emissao_iso": dt.isoformat() if dt else "",
            "data_emissao": dt.strftime("%d/%m/%Y") if dt else "",
            "situacao": analise["situacao"],
            "alertas": analise["alertas"],
            "menor_validade_iso": analise["menor_validade_iso"],
            "caminho_relativo": rel_posix,
            "nome_arquivo": alvo.name,
            "tamanho_bytes": alvo.stat().st_size,
        },
    }


_TIPO_DIEX_SUBPASTA = {
    "REQUISICAO": ("REQUISICOES_INICIAIS", "Requisicao_Inicial"),
    "REFORCO": ("REFORCOS", "Reforco"),
    "ANULACAO": ("ANULACOES", "Anulacao"),
}


def salvar_requisicao_local(
    acervo_dir: Path,
    ug: str,
    ne_chaves: list[str],
    filename: str,
    raw_bytes: bytes,
    tipo_diex: str = "REQUISICAO",
) -> dict:
    """Salva DIEx em `REQUISICOES_REFORCO_ANULACAO_<ANO>/<REQUISICOES_INICIAIS|REFORCOS|ANULACOES>/`."""
    nome_seguro = _sanitizar_nome_arquivo_pdf(filename)
    if not nome_seguro:
        raise ValueError("Nome de arquivo PDF inválido.")
    if not raw_bytes or not raw_bytes.startswith(b"%PDF-"):
        raise ValueError("Conteúdo não é um PDF válido.")
    if len(raw_bytes) > MAX_UPLOAD_BYTES:
        raise ValueError("PDF excede o limite de 25 MB.")

    tipo_norm = str(tipo_diex or "REQUISICAO").strip().upper()
    subpasta, prefixo_arq = _TIPO_DIEX_SUBPASTA.get(tipo_norm, _TIPO_DIEX_SUBPASTA["REQUISICAO"])

    raiz = acervo_dir.resolve()
    ano = gbc.inferir_exercicio(raiz)

    ug_norm = str(ug or "").strip()
    if ug_norm not in {"160329", "167329"}:
        m_ug_fn = _RE_UG_NE.search(nome_seguro)
        if m_ug_fn:
            ug_norm = m_ug_fn.group(1)
        else:
            for item in ne_chaves or []:
                m_it = _RE_UG_NE.search(str(item))
                if m_it:
                    ug_norm = m_it.group(1)
                    break
    if ug_norm not in {"160329", "167329"}:
        raise ValueError("UG inválida para requisição (esperado 160329 ou 167329).")

    nes_norm: list[str] = []
    for item in ne_chaves or []:
        m_ne = re.search(r"(\d{4}NE\d{6})", str(item or "").upper())
        if m_ne:
            chave = f"{ug_norm}_{m_ne.group(1)}"
            if chave not in nes_norm:
                nes_norm.append(chave)
    if not nes_norm:
        m_fn = _RE_UG_NE.search(nome_seguro)
        if m_fn:
            nes_norm.append(f"{m_fn.group(1)}_{m_fn.group(2).upper()}")

    dest_dir = raiz / f"REQUISICOES_REFORCO_ANULACAO_{ano}" / subpasta
    dest_dir.mkdir(parents=True, exist_ok=True)

    if _RE_UG_NE.search(nome_seguro):
        base_name = nome_seguro
    elif nes_norm:
        primeira_ne = nes_norm[0].split("_", 1)[1]
        sufixo = f"_+{len(nes_norm) - 1}NEs" if len(nes_norm) > 1 else ""
        base_name = f"{prefixo_arq}_{ug_norm}_{primeira_ne}{sufixo}.pdf"
    else:
        stem_limpo = re.sub(r"[^A-Za-z0-9._-]+", "_", Path(nome_seguro).stem)[:40] or "Doc"
        base_name = f"{prefixo_arq}_{ug_norm}_{stem_limpo}.pdf"

    alvo = (dest_dir / base_name).resolve()
    if not alvo.is_relative_to(dest_dir.resolve()):
        raise ValueError("Caminho de destino inválido.")

    if alvo.exists():
        stem = alvo.stem
        ver = 2
        while (dest_dir / f"{stem}_v{ver}.pdf").exists():
            ver += 1
        alvo = dest_dir / f"{stem}_v{ver}.pdf"

    alvo.write_bytes(raw_bytes)
    return {
        "ok": True,
        "caminho_relativo": alvo.relative_to(raiz).as_posix(),
        "nome_arquivo": alvo.name,
        "tamanho_bytes": alvo.stat().st_size,
        "ug": ug_norm,
        "ne_chaves": nes_norm,
    }


def salvar_processo_local(acervo_dir: Path, filename: str, raw_bytes: bytes) -> dict:
    """Salva processo montado em `<Acervo>/PROCESSOS MONTADOS <ANO>/` sem sobrescrever."""
    nome_seguro = _sanitizar_nome_arquivo_pdf(filename)
    if not nome_seguro:
        raise ValueError("Nome de arquivo PDF inválido.")
    if not raw_bytes or not raw_bytes.startswith(b"%PDF-"):
        raise ValueError("Conteúdo não é um PDF válido.")
    if len(raw_bytes) > MAX_UPLOAD_BYTES:
        raise ValueError("PDF excede o limite de 25 MB.")

    raiz = acervo_dir.resolve()
    ano = gbc.inferir_exercicio(raiz)
    dest_dir = raiz / f"PROCESSOS MONTADOS {ano}"
    dest_dir.mkdir(parents=True, exist_ok=True)

    alvo = (dest_dir / nome_seguro).resolve()
    if not alvo.is_relative_to(dest_dir.resolve()):
        raise ValueError("Caminho de destino inválido.")

    if alvo.exists():
        stem = alvo.stem
        ver = 2
        while (dest_dir / f"{stem}_v{ver}.pdf").exists():
            ver += 1
        alvo = dest_dir / f"{stem}_v{ver}.pdf"

    alvo.write_bytes(raw_bytes)
    return {
        "ok": True,
        "caminho_relativo": alvo.relative_to(raiz).as_posix(),
        "nome_arquivo": alvo.name,
        "tamanho_bytes": alvo.stat().st_size,
    }


class ConsultaRequestHandler(SimpleHTTPRequestHandler):
    """Manipulador HTTP que une arquivos estáticos de site/ com API local segura."""

    def __init__(self, *args, acervo_dir: Path, **kwargs):
        self.acervo_dir = acervo_dir.resolve()
        super().__init__(*args, directory=str(SITE_DIR), **kwargs)

    def end_headers(self) -> None:
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        super().end_headers()

    def _send_json(self, status: int, payload: dict) -> None:
        raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(raw)

    def _read_json_body(self) -> dict:
        length = int(self.headers.get("Content-Length") or "0")
        if length <= 0 or length > int(MAX_UPLOAD_BYTES * 1.45):
            raise ValueError("Tamanho da requisição inválido ou acima do limite.")
        raw = self.rfile.read(length)
        return json.loads(raw.decode("utf-8"))

    def do_GET(self) -> None:
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path == "/api/local/status":
            banco = self.acervo_dir / "banco_consulta_bcms.json"
            rubrica = self.acervo_dir / "assets" / "rubrica.png"
            self._send_json(
                200,
                {
                    "ok": True,
                    "mode": "local_server",
                    "pasta": self.acervo_dir.name,
                    "exercicio": gbc.inferir_exercicio(self.acervo_dir),
                    "tem_banco": banco.is_file(),
                    "banco_bytes": banco.stat().st_size if banco.is_file() else 0,
                    "tem_rubrica": rubrica.is_file(),
                    "supports_upload_certidao": True,
                    "supports_upload_requisicao": True,
                    "supports_save_processo": True,
                    "supports_rebuild": True,
                },
            )
            return

        if parsed.path == "/api/local/rubrica":
            rubrica = self.acervo_dir / "assets" / "rubrica.png"
            if not rubrica.is_file():
                self._send_json(404, {"ok": False, "error": "Rubrica padrão não cadastrada."})
                return
            raw = rubrica.read_bytes()
            self.send_response(200)
            self.send_header("Content-Type", "image/png")
            self.send_header("Content-Length", str(len(raw)))
            self.send_header("Cache-Control", "private, max-age=300")
            self.end_headers()
            self.wfile.write(raw)
            return

        if parsed.path == "/api/local/database":
            banco = self.acervo_dir / "banco_consulta_bcms.json"
            if not banco.is_file():
                self._send_json(
                    404,
                    {
                        "ok": False,
                        "error": "banco_consulta_bcms.json não encontrado. Execute atualizar_banco.bat.",
                    },
                )
                return
            raw = banco.read_bytes()
            self.send_response(200)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(raw)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(raw)
            return

        if parsed.path == "/api/local/pdf":
            qs = urllib.parse.parse_qs(parsed.query)
            rel_path = (qs.get("path") or [""])[0]
            pdf_path = resolver_pdf_seguro(self.acervo_dir, rel_path)
            if pdf_path is None:
                self._send_json(
                    403,
                    {"ok": False, "error": "Caminho inválido, não permitido ou PDF ausente."},
                )
                return
            raw = pdf_path.read_bytes()
            download = (qs.get("download") or ["0"])[0] == "1"
            disp = "attachment" if download else "inline"
            nome_ascii = pdf_path.name.encode("ascii", "ignore").decode("ascii") or "documento.pdf"
            nome_utf8 = urllib.parse.quote(pdf_path.name)
            self.send_response(200)
            self.send_header("Content-Type", "application/pdf")
            self.send_header("Content-Length", str(len(raw)))
            self.send_header(
                "Content-Disposition",
                f'{disp}; filename="{nome_ascii}"; filename*=UTF-8\'\'{nome_utf8}',
            )
            self.send_header("Cache-Control", "private, max-age=300")
            self.end_headers()
            self.wfile.write(raw)
            return

        super().do_GET()

    def do_POST(self) -> None:
        parsed = urllib.parse.urlparse(self.path)
        try:
            if parsed.path == "/api/local/certidoes/upload":
                body = self._read_json_body()
                raw_bytes = base64.b64decode(body.get("data_base64") or "", validate=True)
                res = salvar_certidao_local(
                    self.acervo_dir,
                    cnpj=body.get("cnpj") or "",
                    razao_social=body.get("razao_social") or "",
                    filename=body.get("filename") or "",
                    raw_bytes=raw_bytes,
                )
                self._send_json(200, res)
                return

            if parsed.path == "/api/local/requisicoes/upload":
                body = self._read_json_body()
                raw_bytes = base64.b64decode(body.get("data_base64") or "", validate=True)
                res = salvar_requisicao_local(
                    self.acervo_dir,
                    ug=body.get("ug") or "",
                    ne_chaves=body.get("ne_chaves") if isinstance(body.get("ne_chaves"), list) else [],
                    filename=body.get("filename") or "",
                    raw_bytes=raw_bytes,
                    tipo_diex=body.get("tipo_diex") or "REQUISICAO",
                )
                self._send_json(200, res)
                return

            if parsed.path == "/api/local/processo/salvar":
                body = self._read_json_body()
                raw_bytes = base64.b64decode(body.get("data_base64") or "", validate=True)
                res = salvar_processo_local(
                    self.acervo_dir,
                    filename=body.get("filename") or "",
                    raw_bytes=raw_bytes,
                )
                self._send_json(200, res)
                return

            if parsed.path == "/api/local/atualizar-base":
                banco = gbc.gerar_banco(
                    acervo_dir=self.acervo_dir,
                    saida_path=self.acervo_dir / "banco_consulta_bcms.json",
                )
                self._send_json(200, {"ok": True, "totais": banco["meta"]["totais"]})
                return

            self._send_json(404, {"ok": False, "error": "Endpoint POST não encontrado."})
        except Exception as exc:
            self._send_json(400, {"ok": False, "error": str(exc)})

    def guess_type(self, path: str) -> str:
        if str(path).endswith(".js") or str(path).endswith(".mjs"):
            return "application/javascript; charset=utf-8"
        if str(path).endswith(".css"):
            return "text/css; charset=utf-8"
        return mimetypes.guess_type(path)[0] or "application/octet-stream"

    def log_message(self, format: str, *args) -> None:
        print(f"[Local] {self.address_string()} - {format % args}")


def criar_servidor(host: str = "127.0.0.1", port: int = 8765, acervo_dir: Path = DEFAULT_ACERVO) -> ThreadingHTTPServer:
    handler = functools.partial(ConsultaRequestHandler, acervo_dir=acervo_dir)
    return ThreadingHTTPServer((host, port), handler)


def main() -> int:
    parser = argparse.ArgumentParser(description="Servidor local do Acervo BCMS")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--acervo", type=Path, default=DEFAULT_ACERVO)
    args = parser.parse_args()

    srv = criar_servidor(host=args.host, port=args.port, acervo_dir=args.acervo)
    print(f"Acervo Digital BCMS local ativo em: http://{args.host}:{args.port}/")
    print(f"Pasta do Drive monitorada: {args.acervo.resolve()}")
    print("Pressione Ctrl+C para encerrar.")
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        print("\nEncerrando servidor local...")
    finally:
        srv.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
