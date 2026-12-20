

<h1 align="center">PID Calculator</h1>

<p align="center">
  Веб-приложение для автоматического расчёта PID-регулятора по данным процесса
</p>

<p align="center">
  <img src="https://img.shields.io/badge/version-1.3.0-blue" alt="Version">
  <img src="https://img.shields.io/badge/python-3.10+-green" alt="Python">
  <img src="https://img.shields.io/badge/license-MIT-brightgreen" alt="License">
  <img src="https://img.shields.io/badge/flask-3.0-red" alt="Flask">
</p>

<p align="center">
  <a href="https://semonoffart.github.io/pid_calculator/">
    <img src="https://img.shields.io/badge/▶_Открыть_онлайн-версию-GitHub_Pages-18bc9c?style=for-the-badge" alt="Открыть онлайн-версию на GitHub Pages">
  </a>
</p>

<p align="center">
  <a href="https://semonoffart.github.io/pid_calculator/">
    <img src="static/images/screen_app_02.png" alt="PID Calculator — открыть демонстрацию" width="100%">
  </a>
</p>

---

## Описание

**PID Calculator** — это веб-приложение для автоматической идентификации процесса и подбора коэффициентов PID-регулятора (Kp, Ti, Td) по загруженным данным из CSV-файлов.

Приложение определяет **FOPDT-модель** (First Order Plus Dead Time) или **IPDT-модель** (Integrating Process with Dead Time — интегрирующее звено с запаздыванием) процесса и рассчитывает оптимальные параметры регулятора **11 методами** настройки, симулирует замкнутую систему и позволяет сравнить результаты всех методов в одном месте.

> **🔗 Демонстрация:** [https://semonoffart.github.io/pid_calculator/](https://semonoffart.github.io/pid_calculator/)
>
> Полнофункциональная версия работает прямо в браузере — установка не требуется.

## Демонстрация на GitHub Pages

**Открыть демо: [semonoffart.github.io/pid_calculator](https://semonoffart.github.io/pid_calculator/)**

Проект опубликован на GitHub Pages как полнофункциональная клиентская версия:
оригинальное Flask-приложение целиком выполняется в браузере с помощью
[Pyodide](https://pyodide.org/) (Python в WebAssembly). Исходники, шаблоны, API
и отчёты не переписывались — статическая оболочка передаёт HTTP-запросы
штатному Flask test client внутри вкладки.

В демо можно загрузить свой CSV или один из файлов из `sample_data/`, выбрать
модель и метод настройки, посмотреть графики и таблицы, оценить регулирование
и экспортировать PDF-отчёт.

- **Данные не покидают устройство.** CSV обрабатывается локально: файлы не
  загружаются ни на GitHub, ни на сторонний сервер.
- **Первый запуск занимает 15–30 секунд.** Браузер загружает среду Python и
  научные библиотеки (NumPy, SciPy, Pandas) с CDN jsDelivr; для первой загрузки
  нужен доступ в интернет. Колёса Flask, ReportLab и OpenPyXL отдаются с самого
  сайта GitHub Pages.
- **Экспорт PDF** работает: Matplotlib и ReportLab подгружаются по требованию
  при первом нажатии «Экспорт PDF». Кнопка «Экспорт Excel», как и в локальной
  версии, остаётся неактивной.
- **Локальный запуск** остаётся полностью офлайн-вариантом: см. раздел
  «Установка и запуск» ниже.

Сборка статической версии:

```bash
python scripts/build_pages.py --out site --base-path /pid_calculator/
```

Скрипт собирает `site/` из `pages/` (оболочка, runtime, Python-адаптер и
чистые колёса), `static/`, `templates/`, `core/`, `reports/` и исходников
Flask. Автоматическая публикация выполняется workflow
`.github/workflows/pages.yml` при каждом пуше в `main` (GitHub Pages → Source:
GitHub Actions).

## Возможности

- **Загрузка CSV-данных** — поддержка форматов SCADA и простых таблиц с автоопределением разделителя, кодировки и маппинга колонок
- **Предобработка данных** — интерполяция на равномерную сетку, медианный фильтр шумов, детекция ступенчатых изменений
- **Идентификация FOPDT-модели** — метод ступенчатого отклика, аппроксимация методом наименьших квадратов, метод реле
- **Идентификация IPDT-модели** — интегрирующее звено с запаздыванием по переходной характеристике (наклон разгона + запаздывание)
- **11 методов настройки PID:**
  - Ziegler-Nichols (открытый и закрытый контур)
  - Cohen-Coon
  - Chien-Hrones-Reswick (4 варианта)
  - IMC (Internal Model Control)
  - SIMC (Skogestad IMC)
  - AMIGO
  - ITAE-оптимизация
  - *Для IPDT* — Зиглер-Николс (замкнутый), IMC, SIMC, ITAE (PI-настройка)
- **Симуляция замкнутой системы** — точная ZOH-дискретизация, anti-windup, ограничение насыщения
- **Оценка управляемости** — классификация процесса (лёгкий / умеренный / сложный)
- **Экспорт отчётов** — PDF (с графиками и таблицами) и Excel
- **Встроенная справка** — описание теории PID, формулы всех методов (MathJax), рекомендации по выбору метода

## Технологии

### Backend
- **Python 3.10+** / Flask
- NumPy, SciPy, Pandas — вычисления и обработка данных
- Matplotlib, ReportLab — генерация PDF-отчётов
- OpenPyXL — генерация Excel-отчётов

### Frontend
- Bootstrap 5.3
- Plotly.js — интерактивные графики
- jQuery — AJAX-запросы
- MathJax — отображение формул

Все фронтенд-библиотеки подключены локально из `static/vendor/` — локальная
версия полностью работает без доступа к интернету (офлайн).

### Деплой
- **GitHub Actions + GitHub Pages** — автоматическая сборка и публикация
  статической версии с Pyodide (workflow `.github/workflows/pages.yml`)

## Установка и запуск

### Требования

- Python 3.10+
- [uv](https://github.com/astral-sh/uv) (рекомендуется) или pip

### Вариант A — uv (рекомендуется)

```bash
git clone https://github.com/SemonoffArt/pid_calculator.git
cd pid_calculator
uv sync
uv run app.py
```

### Вариант B — pip

```bash
git clone https://github.com/SemonoffArt/pid_calculator.git
cd pid_calculator
python -m venv .venv
.\.venv\Scripts\Activate    # Windows
# source .venv/bin/activate  # Linux/Mac
pip install -r requirements.txt
python app.py
```

### Вариант C — Windows

Дважды кликните `run.bat` — скрипт автоматически установит зависимости и запустит сервер.

### Генерация тестовых данных

```bash
python scripts/generate_sample.py
```

Создаст 3 CSV-файла в папке `sample_data/` с синтетическими данными FOPDT-процесса.

Приложение будет доступно по адресу: **http://127.0.0.1:5943**

## Переменные окружения

| Переменная | По умолчанию | Описание |
|---|---|---|
| `PID_DEBUG` | `0` | Режим отладки Flask |
| `PID_HOST` | `0.0.0.0` | Адрес привязки |
| `PID_PORT` | `5943` | Порт сервера |
| `SECRET_KEY` | автогенерация | Секрет сессии Flask |

## Структура проекта

```
pid_calculator/
├── app.py                  # Точка входа Flask
├── config.py               # Конфигурация приложения
├── routes.py               # Маршруты и API
├── models.py               # Управление сессиями
├── core/                   # Вычислительный движок
│   ├── data_loader.py      # Загрузка и предобработка CSV
│   ├── identification.py   # Идентификация FOPDT-модели
│   ├── pid_tuning.py       # 11 методов настройки PID
│   └── simulator.py        # Симуляция замкнутой системы
├── reports/                # Генерация отчётов
│   ├── pdf_report.py       # PDF-отчёты
│   └── excel_report.py     # Excel-отчёты
├── templates/              # Jinja2 шаблоны HTML
├── static/                 # CSS, JS, изображения
├── pages/                  # Оболочка и runtime версии для GitHub Pages
│   ├── index.html          # Заставка загрузки Pyodide
│   ├── runtime.js          # Загрузка Python, мост Flask ↔ браузер, роутинг
│   ├── py_adapter.py       # Flask test client внутри Pyodide
│   ├── pages.css           # Оформление загрузочного экрана
│   └── wheels/             # Чистые Python-колёса Flask/ReportLab/OpenPyXL
├── scripts/                # Утилиты и тесты
│   ├── build_pages.py      # Сборка статического сайта для GitHub Pages
├── sample_data/            # Тестовые CSV-файлы
├── .github/workflows/      # CI/CD
│   └── pages.yml           # Сборка и деплой на GitHub Pages
├── pyproject.toml          # Метаданные проекта (PEP 621)
└── requirements.txt        # Зависимости pip
```

## Как использовать

**Быстрый старт без установки:** откройте [онлайн-демо](https://semonoffart.github.io/pid_calculator/), загрузите CSV из `sample_data/` и нажмите «Загрузить и рассчитать» (первый запуск занимает 15–30 секунд).

1. **Загрузите CSV-файл** с данными процесса (PV, SP, CV)
2. Настройте параметры предобработки (интерполяция, фильтрация)
3. Выберите метод идентификации FOPDT-модели
4. На странице результатов просмотрите:
   - Графики исходных данных
   - Сравнение FOPDT-модели с реальными данными
   - Таблицу сравнения всех 11 методов настройки
   - Графики симуляции замкнутой системы
5. При необходимости отредактируйте параметры модели или коэффициенты PID вручную
6. **Экспортируйте отчёт** в PDF или Excel

## Лицензия

MIT License — см. [LICENSE](LICENSE)

## Автор

**Артемий "7Art" Семёнов** — [GitHub](https://github.com/SemonoffArt)
