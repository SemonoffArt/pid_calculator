"""Мост между статической оболочкой GitHub Pages и оригинальным Flask-приложением.

Код запускается внутри Pyodide (Python в WebAssembly). Flask-приложение не
переписывается: запросы из браузера передаются его штатному test client,
который обслуживает сессии, шаблоны, API и экспорт отчётов в памяти вкладки.
"""
from __future__ import annotations

import base64
import json
import os
import sys
import traceback
import types

_client = None
_base_path = ""


def init_runtime(base_path: str = "") -> str:
    """Инициализирует Flask-приложение в файловой системе Pyodide."""
    global _client, _base_path

    base = str(base_path or "").strip().rstrip("/")
    if base and not base.startswith("/"):
        base = "/" + base
    _base_path = base

    # python-dotenv в браузере не нужен: переменные окружения задаём сами.
    # Заглушка должна появиться до импорта config.py.
    if "dotenv" not in sys.modules:
        dotenv_stub = types.ModuleType("dotenv")
        dotenv_stub.load_dotenv = lambda *args, **kwargs: False
        sys.modules["dotenv"] = dotenv_stub

    # В обычном запуске config.py берёт DEBUG из FLASK_DEBUG (по умолчанию 1).
    # В статической версии нужен «боевой» режим: ошибки должны попадать в
    # обработчики Flask, а не всплывать наружу.
    os.environ["FLASK_DEBUG"] = "0"
    os.environ.setdefault("FLASK_ENV", "production")

    os.chdir("/app")
    if "/app" not in sys.path:
        sys.path.insert(0, "/app")

    from app import app as flask_app

    flask_app.config.update(
        DEBUG=False,
        TESTING=False,
        PROPAGATE_EXCEPTIONS=False,
    )
    _client = flask_app.test_client()
    return json.dumps({
        "ok": True,
        "base_path": base,
        "version": flask_app.config.get("VERSION"),
    })


def _strip_base(path: str) -> str:
    """Превращает путь с префиксом сайта в путь внутри приложения."""
    if _base_path:
        if path == _base_path:
            return "/"
        if path.startswith(_base_path + "/"):
            return path[len(_base_path):]
        if path.startswith(_base_path + "?"):
            return "/" + path[len(_base_path):]
    if not path.startswith("/"):
        return "/" + path
    return path


def handle_request(method: str, url: str, headers_json: str = "{}",
                   body_b64: str = "") -> str:
    """Выполняет HTTP-запрос через test client и возвращает JSON для JS.

    Формат ответа: {status, status_text, headers, body_b64, final_url,
    error}. body_b64 — исходное тело ответа (HTML, JSON, PDF, XLSX).
    Редиректы выполняются внутри Python; final_url — конечный путь.
    """
    if _client is None:
        return json.dumps({
            "status": 500,
            "status_text": "Internal Server Error",
            "headers": {"Content-Type": "text/plain; charset=utf-8"},
            "body_b64": base64.b64encode(
                "Приложение ещё не инициализировано.".encode("utf-8")
            ).decode("ascii"),
            "final_url": "/",
        }, ensure_ascii=False)

    try:
        http_method = str(method or "GET").upper()
        path = str(url or "/")
        # Приводим путь к виду, который ожидает Flask. JS обычно уже передаёт
        # путь без префикса сайта, но префикс может прийти из прямой ссылки.
        app_path = _strip_base(path)

        try:
            headers = json.loads(headers_json or "{}")
        except (TypeError, ValueError):
            headers = {}
        if not isinstance(headers, dict):
            headers = {}
        # Host и Content-Length test client выставляет сам. Content-Type из
        # браузера (включая boundary у multipart/form-data) сохраняем.
        safe_headers = {
            str(k): str(v) for k, v in headers.items()
            if str(k).lower() not in ("host", "content-length")
        }

        body = base64.b64decode(body_b64) if body_b64 else None

        response = _client.open(
            app_path,
            method=http_method,
            headers=safe_headers,
            data=body,
            follow_redirects=True,
            environ_overrides={"SCRIPT_NAME": _base_path},
        )
        raw = response.get_data()

        out_headers = {}
        for key, value in response.headers.items():
            if key.lower() == "set-cookie":
                continue  # куки остаются в cookie-jar test client
            out_headers[key] = value

        final_url = app_path
        if response.request is not None:
            final_url = response.request.path or app_path
            query = response.request.query_string
            if query:
                final_url += "?" + query.decode("utf-8", "replace")

        return json.dumps({
            "status": response.status_code,
            "status_text": response.status,
            "headers": out_headers,
            "body_b64": base64.b64encode(raw).decode("ascii"),
            "final_url": final_url,
        }, ensure_ascii=False, separators=(",", ":"))
    except Exception:
        tb = traceback.format_exc()
        print(tb, file=sys.stderr)
        return json.dumps({
            "status": 500,
            "status_text": "500 Internal Server Error",
            "headers": {"Content-Type": "text/plain; charset=utf-8"},
            "body_b64": base64.b64encode(tb.encode("utf-8")).decode("ascii"),
            "final_url": _strip_base(str(url or "/")),
            "error": tb,
        }, ensure_ascii=False, separators=(",", ":"))
