#!/usr/bin/env python3
"""Сборка статической версии ПИД-калькулятора для GitHub Pages.

Оригинальное Flask-приложение не переписывается: собирается статическая
оболочка, которая запускает те же Python-модули в браузере через Pyodide.
Скрипт раскладывает в выходной каталог:

  • static/            — локальные CSS, JS, шрифты, картинки и vendor-библиотеки;
  • index.html и др.   — оболочка загрузчика;
  • config.js          — версия Pyodide и список локальных Python-колёс;
  • wheels/            — чистые Python-колёса Flask/ReportLab/OpenPyXL;
  • app-bundle.json    — исходники Flask-приложения, шаблоны и логотип для PDF;
  • .nojekyll          — чтобы GitHub Pages отдавал файлы без обработки Jekyll.

Пример:
    python scripts/build_pages.py --out site --base-path /pid_calculator/
"""
from __future__ import annotations

import argparse
import base64
import json
import re
import shutil
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PAGES_DIR = ROOT / "pages"
STATIC_DIR = ROOT / "static"
OUT_DEFAULT = ROOT / "site"

PYODIDE_VERSION = "0.29.0"
PYODIDE_INDEX_URL = f"https://cdn.jsdelivr.net/pyodide/v{PYODIDE_VERSION}/full/"

# Чистые Python-колёса (py3-none-any), совместимые с Python 3.13 из Pyodide.
# Зависимости, уже входящие в дистрибутив Pyodide (NumPy, SciPy, Pandas,
# Jinja2, MarkupSafe, click, Pillow, charset-normalizer), отдельно не кладём.
INITIAL_WHEEL_PREFIXES = ("blinker-", "itsdangerous-", "werkzeug-", "flask-")
REPORT_WHEEL_PREFIXES = ("et_xmlfile-", "openpyxl-", "reportlab-")

PYTHON_ROOT_FILES = ("app.py", "config.py", "routes.py", "models.py")
PYTHON_PACKAGES = ("core", "reports")


def read_version() -> str:
    text = (ROOT / "config.py").read_text(encoding="utf-8")
    match = re.search(r'^\s*VERSION\s*=\s*["\']([^"\']+)["\']', text, re.M)
    if not match:
        raise SystemExit("Не удалось определить VERSION из config.py")
    return match.group(1)


def collect_app_bundle() -> dict:
    """Собирает файлы, которые runtime развернёт в /app внутри Pyodide."""
    files: dict[str, str] = {}
    binary: dict[str, str] = {}

    # Исходники Flask-приложения и вычислительного ядра.
    for name in PYTHON_ROOT_FILES:
        path = ROOT / name
        if not path.is_file():
            raise SystemExit(f"Не найден обязательный файл: {path}")
        files[name] = path.read_text(encoding="utf-8")

    for package in PYTHON_PACKAGES:
        pkg_dir = ROOT / package
        if not pkg_dir.is_dir():
            raise SystemExit(f"Не найден пакет: {pkg_dir}")
        for path in sorted(pkg_dir.rglob("*.py")):
            if "__pycache__" in path.parts:
                continue
            rel = path.relative_to(ROOT).as_posix()
            files[rel] = path.read_text(encoding="utf-8")

    # Адаптер Flask test client ↔ браузер.
    adapter = PAGES_DIR / "py_adapter.py"
    if not adapter.is_file():
        raise SystemExit(f"Не найден адаптер: {adapter}")
    files["_pages_adapter.py"] = adapter.read_text(encoding="utf-8")

    # Jinja2-шаблоны (включая подключаемые _reference*.html).
    templates_dir = ROOT / "templates"
    template_files = sorted(templates_dir.rglob("*.html"))
    if not template_files:
        raise SystemExit(f"В каталоге {templates_dir} не найдено шаблонов.")
    for path in template_files:
        rel = path.relative_to(ROOT).as_posix()
        files[rel] = path.read_text(encoding="utf-8")

    # Логотип нужен ReportLab для титульной страницы PDF-отчёта.
    logo = STATIC_DIR / "images" / "manky.png"
    if not logo.is_file():
        raise SystemExit(f"Не найден логотип: {logo}")
    binary["static/images/manky.png"] = base64.b64encode(
        logo.read_bytes()
    ).decode("ascii")

    return {"files": files, "binary": binary}


def collect_wheels() -> tuple[list[str], list[str]]:
    wheels_dir = PAGES_DIR / "wheels"
    if not wheels_dir.is_dir():
        raise SystemExit(f"Не найден каталог колёс: {wheels_dir}")

    initial: list[str] = []
    report: list[str] = []
    for path in sorted(wheels_dir.glob("*.whl")):
        name = path.name
        if name.startswith(INITIAL_WHEEL_PREFIXES):
            initial.append(name)
        elif name.startswith(REPORT_WHEEL_PREFIXES):
            report.append(name)
        else:
            raise SystemExit(f"Неизвестное колесо в pages/wheels: {name}")

    expected_initial = {"blinker", "itsdangerous", "werkzeug", "flask"}
    expected_report = {"et_xmlfile", "openpyxl", "reportlab"}
    got_initial = {name.split("-", 1)[0] for name in initial}
    got_report = {name.split("-", 1)[0] for name in report}
    if got_initial != expected_initial:
        raise SystemExit(
            f"Неполный набор колёс Flask: есть {sorted(got_initial)}, "
            f"нужны {sorted(expected_initial)}"
        )
    if got_report != expected_report:
        raise SystemExit(
            f"Неполный набор колёс отчётов: есть {sorted(got_report)}, "
            f"нужны {sorted(expected_report)}"
        )
    return initial, report


def make_404(base_path: str) -> str:
    """Страница для прямых ссылок вида /pid_calculator/results."""
    base = base_path if base_path.endswith("/") else base_path + "/"
    base_js = json.dumps(base, ensure_ascii=False)
    return (
        "<!DOCTYPE html>\n"
        '<html lang="ru"><head><meta charset="utf-8">\n'
        '<meta name="viewport" content="width=device-width, initial-scale=1.0">\n'
        "<title>Переход к ПИД-калькулятору…</title>\n"
        '<meta http-equiv="refresh" content="0; url=./">\n'
        "</head><body>\n"
        "<p>Переходим к приложению…</p>\n"
        "<script>\n"
        "(function () {\n"
        f"  var base = {base_js};\n"
        "  var p = location.pathname;\n"
        "  var rel = '';\n"
        "  if (p.indexOf(base) === 0) rel = p.slice(base.length);\n"
        "  rel = rel.replace(/^\\/+|\\/+$/g, '');\n"
        "  var allowed = ['results', 'assessment', 'manual'];\n"
        "  var hash = allowed.indexOf(rel) >= 0 ? '#/' + rel : '#/';\n"
        "  location.replace(base + hash + (location.search || ''));\n"
        "})();\n"
        "</script>\n"
        "</body></html>\n"
    )


def build(out_dir: Path, base_path: str) -> dict:
    out_dir = out_dir.resolve()
    root_resolved = ROOT.resolve()
    # Защита от случайного удаления важных каталогов при --out.
    forbidden = {root_resolved, Path(out_dir.anchor), Path.home().resolve()}
    if out_dir in forbidden or out_dir == root_resolved.parent:
        raise SystemExit(f"Небезопасный путь для сборки: {out_dir}")

    if out_dir.exists():
        shutil.rmtree(out_dir)
    out_dir.mkdir(parents=True)

    # 1. Статика оригинального приложения (CSS, JS, vendor, изображения).
    shutil.copytree(STATIC_DIR, out_dir / "static")

    # 2. Оболочка и статические ресурсы страницы.
    for name in ("index.html", "pages.css", "runtime.js"):
        src = PAGES_DIR / name
        if not src.is_file():
            raise SystemExit(f"Не найден файл оболочки: {src}")
        shutil.copy2(src, out_dir / name)

    # 3. Колёса и конфигурация.
    initial, report = collect_wheels()
    wheels_out = out_dir / "wheels"
    wheels_out.mkdir()
    for name in initial + report:
        shutil.copy2(PAGES_DIR / "wheels" / name, wheels_out / name)

    version = read_version()
    config = {
        "version": version,
        "pyodideIndexURL": PYODIDE_INDEX_URL,
        "wheels": {
            "initial": [f"wheels/{name}" for name in initial],
            "report": [f"wheels/{name}" for name in report],
        },
    }
    (out_dir / "config.js").write_text(
        "window.PID_PAGES_CONFIG = " + json.dumps(config, ensure_ascii=False, indent=2) + ";\n",
        encoding="utf-8",
    )

    # 4. Исходники Flask-приложения для Pyodide.
    bundle = collect_app_bundle()
    bundle["version"] = version
    bundle_path = out_dir / "app-bundle.json"
    bundle_path.write_text(
        json.dumps(bundle, ensure_ascii=False, separators=(",", ":")),
        encoding="utf-8",
    )

    # 5. GitHub Pages: без Jekyll и с переходом по прямым путям.
    (out_dir / ".nojekyll").write_text("", encoding="utf-8")
    base = base_path if base_path.endswith("/") else base_path + "/"
    if not base.startswith("/"):
        base = "/" + base
    (out_dir / "404.html").write_text(make_404(base), encoding="utf-8")

    return {
        "out": str(out_dir),
        "version": version,
        "python_files": len(bundle["files"]),
        "bundle_bytes": bundle_path.stat().st_size,
        "wheels": len(initial) + len(report),
        "base_path": base,
    }


def main(argv: list[str] | None = None) -> int:
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass

    parser = argparse.ArgumentParser(description="Сборка статического сайта для GitHub Pages")
    parser.add_argument("--out", default=str(OUT_DEFAULT), help="Каталог сборки (по умолчанию site/)")
    parser.add_argument(
        "--base-path",
        default="/pid_calculator/",
        help="Базовый путь сайта на GitHub Pages (по умолчанию /pid_calculator/)",
    )
    args = parser.parse_args(argv)

    info = build(Path(args.out), args.base_path)
    print("Статическая сборка готова:")
    for key, value in info.items():
        print(f"  {key}: {value}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
