/*
 * runtime.js — статическая версия ПИД-калькулятора для GitHub Pages.
 *
 * Оригинальное Flask-приложение выполняется целиком в браузере через Pyodide
 * (Python в WebAssembly). Этот файл:
 *   • загружает Python, научные библиотеки и колёса Flask;
 *   • разворачивает исходники приложения в виртуальной файловой системе;
 *   • передаёт HTTP-запросы штатному Flask test client;
 *   • подменяет страницы без перезагрузки и поддерживает hash-навигацию.
 *
 * Данные пользователя не отправляются на сервер: CSV обрабатывается локально.
 */
(() => {
  "use strict";

  const CONFIG = Object.assign({
    version: "",
    pyodideIndexURL: "https://cdn.jsdelivr.net/pyodide/v0.29.0/full/",
    wheels: { initial: [], report: [] },
  }, window.PID_PAGES_CONFIG || {});

  const nativeFetch = window.fetch.bind(window);

  const appRoot = document.getElementById("app-root");
  const bootScreen = document.getElementById("boot-screen");
  const bootStatus = document.getElementById("boot-status");
  const bootLog = document.getElementById("boot-log");
  const bootDetails = document.getElementById("boot-details");
  const bootProgress = document.getElementById("boot-progress");
  const bootBar = document.getElementById("boot-bar");
  const bootRetry = document.getElementById("boot-retry");

  const state = {
    pyodide: null,
    micropip: null,
    handleRequest: null,
    ready: false,
    reportDepsLoaded: false,
    reportDepsPromise: null,
    currentRoute: null,
    pendingRoute: null,
    navToken: 0,
    mathToken: 0,
    bootFailed: false,
    stage: "Запуск",
  };

  const logLines = [];
  const MAX_LOG_LINES = 120;

  function pushLog(line) {
    const text = String(line);
    logLines.push(text);
    if (logLines.length > MAX_LOG_LINES) logLines.shift();
    if (bootLog) bootLog.textContent = logLines.join("\n");
  }

  function describeError(err) {
    if (!err) return "Неизвестная ошибка";
    if (err.stack) return String(err.stack);
    if (err.message) return String(err.message);
    return String(err);
  }

  // ------------------------------------------------------------------ UI

  function setProgress(percent, text) {
    if (bootScreen) bootScreen.dataset.mode = "boot";
    bootScreen.hidden = false;
    bootScreen.classList.remove("is-hidden");
    if (bootProgress) {
      bootProgress.classList.remove("is-hidden");
      bootProgress.classList.add("is-determinate");
      bootProgress.classList.remove("is-indeterminate");
      bootProgress.setAttribute("aria-valuenow", String(percent));
    }
    if (bootBar) bootBar.style.width = Math.max(0, Math.min(100, percent)) + "%";
    if (bootStatus) bootStatus.textContent = text;
    if (bootDetails) bootDetails.hidden = true;
    if (bootRetry) bootRetry.hidden = true;
    appRoot.hidden = true;
  }

  function showBusy(text) {
    bootScreen.dataset.mode = "busy";
    bootScreen.hidden = false;
    bootScreen.classList.remove("is-hidden");
    if (bootProgress) {
      bootProgress.classList.remove("is-hidden");
      bootProgress.classList.remove("is-determinate");
      bootProgress.classList.add("is-indeterminate");
      bootProgress.removeAttribute("aria-valuenow");
    }
    if (bootBar) bootBar.style.width = "";
    if (bootStatus) bootStatus.textContent = text || "Пожалуйста, подождите…";
    if (bootDetails) bootDetails.hidden = true;
    if (bootRetry) bootRetry.hidden = true;
    bootScreen.setAttribute("aria-busy", "true");
  }

  function hideOverlay() {
    if (state.bootFailed) return;
    bootScreen.hidden = true;
    bootScreen.classList.add("is-hidden");
    bootScreen.setAttribute("aria-busy", "false");
    appRoot.hidden = false;
  }

  function showFatal(err, title) {
    state.bootFailed = true;
    console.error("[PID Calculator] " + (title || "Ошибка"), err);
    pushLog(describeError(err));
    bootScreen.dataset.mode = "error";
    bootScreen.hidden = false;
    bootScreen.classList.remove("is-hidden");
    bootScreen.setAttribute("aria-busy", "false");
    if (bootProgress) bootProgress.classList.add("is-hidden");
    if (bootStatus) {
      bootStatus.textContent = title || "Не удалось запустить приложение";
    }
    if (bootLog) bootLog.textContent = logLines.join("\n");
    if (bootDetails) bootDetails.hidden = false;
    if (bootDetails) bootDetails.open = true;
    if (bootRetry) bootRetry.hidden = false;
  }

  function nextPaint() {
    return new Promise((resolve) => {
      requestAnimationFrame(() => setTimeout(resolve, 0));
    });
  }

  // -------------------------------------------------------- URL и маршруты

  function computeBasePath() {
    // document.baseURI — URL оболочки (например, https://host/pid_calculator/).
    // Путь до каталога сайта одновременно является SCRIPT_NAME для Flask.
    let path = new URL("./", document.baseURI).pathname;
    try { path = decodeURIComponent(path); } catch (e) { /* оставляем как есть */ }
    path = path.replace(/\/index\.html?$/i, "/");
    return path.replace(/\/+$/, "");
  }

  const basePath = computeBasePath();

  function assetUrl(rel) {
    return new URL(rel.replace(/^\.?\//, ""), document.baseURI).href;
  }

  function normalizeRoute(route) {
    let r = String(route == null || route === "" ? "/" : route);
    if (!r.startsWith("/")) r = "/" + r;
    // Убираем возможный /index.html в корне.
    r = r.replace(/^\/index\.html?(\?|$)/i, "/$1");
    return r || "/";
  }

  function stripBase(pathname) {
    if (!basePath) return pathname;
    if (pathname === basePath || pathname === basePath + "/") return "/";
    if (pathname === basePath + "/index.html") return "/";
    if (pathname.startsWith(basePath + "/")) return pathname.slice(basePath.length);
    return pathname;
  }

  function appPathFromUrl(rawUrl, baseHref) {
    let u;
    try { u = new URL(rawUrl, baseHref || document.baseURI); }
    catch (e) { return null; }
    if (u.origin !== location.origin) return null;
    return stripBase(u.pathname) + u.search;
  }

  function routeFromLocation() {
    const h = location.hash || "";
    if (h.startsWith("#/")) return normalizeRoute(h.slice(1));
    return normalizeRoute(stripBase(location.pathname) + location.search);
  }

  function applyHistory(finalRoute, opts) {
    const hash = "#" + finalRoute;
    const mode = opts && opts.history ? opts.history : "push";
    const current = location.hash || "";
    try {
      if (mode === "none") {
        if (current !== hash) {
          history.replaceState({ pidRoute: finalRoute }, "", hash);
        }
      } else if (mode === "replace") {
        if (current !== hash) {
          history.replaceState({ pidRoute: finalRoute }, "", hash);
        }
      } else if (current !== hash) {
        history.pushState({ pidRoute: finalRoute }, "", hash);
      }
    } catch (e) {
      // Some embedded browsers restrict history; the app still works with hash.
      try { if (current !== hash) location.hash = hash; } catch (e2) { /* ignore */ }
    }
  }

  // --------------------------------------------------------- HTTP-мост

  function bytesToBase64(bytes) {
    let binary = "";
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
  }

  function base64ToBytes(b64) {
    const binary = atob(b64 || "");
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
    return out;
  }

  function headerValue(headers, name) {
    if (!headers) return "";
    const wanted = name.toLowerCase();
    for (const key of Object.keys(headers)) {
      if (key.toLowerCase() === wanted) return String(headers[key]);
    }
    return "";
  }

  async function appRequest(method, appPath, headers, bodyBytes) {
    if (!state.handleRequest) throw new Error("Python-приложение ещё не готово.");
    const body = bodyBytes && bodyBytes.length ? bytesToBase64(bodyBytes) : "";
    const raw = state.handleRequest(
      String(method || "GET").toUpperCase(),
      appPath,
      JSON.stringify(headers || {}),
      body
    );
    const wrapper = JSON.parse(raw);
    const bytes = base64ToBytes(wrapper.body_b64 || "");
    wrapper.bytes = bytes;
    wrapper.text = new TextDecoder("utf-8").decode(bytes);
    return wrapper;
  }

  // -------------------------------------------------- Загрузка Pyodide

  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const existing = Array.from(document.scripts).find((s) => s.src === src);
      if (existing && window.loadPyodide) return resolve();
      const script = document.createElement("script");
      script.src = src;
      script.onload = () => resolve();
      script.onerror = () => reject(new Error("Не удалось загрузить скрипт: " + src));
      document.head.appendChild(script);
    });
  }

  function wheelUrls(list) {
    return (list || []).map((rel) => assetUrl(rel));
  }

  async function ensureReportDependencies() {
    if (state.reportDepsLoaded) return;
    if (state.reportDepsPromise) return state.reportDepsPromise;

    state.reportDepsPromise = (async () => {
      state.stage = "Загрузка модулей экспорта";
      showBusy("Загружаем генератор отчётов (Matplotlib, ReportLab)…");
      await nextPaint();
      await state.pyodide.loadPackage(["pillow", "matplotlib", "charset-normalizer"]);
      await state.micropip.install(wheelUrls(CONFIG.wheels.report), { deps: false });
      state.reportDepsLoaded = true;
    })();

    try {
      await state.reportDepsPromise;
    } catch (err) {
      state.reportDepsPromise = null;
      state.reportDepsLoaded = false;
      throw err;
    }
  }

  function writeAppBundle(pyodide, bundle) {
    const FS = pyodide.FS;
    const encoder = new TextEncoder();

    function writeFile(target, data) {
      const slash = target.lastIndexOf("/");
      if (slash > 0) FS.mkdirTree(target.slice(0, slash));
      FS.writeFile(target, data);
    }

    FS.mkdirTree("/app");
    FS.mkdirTree("/app/uploads");
    FS.mkdirTree("/app/exports");

    const files = bundle.files || {};
    for (const rel of Object.keys(files)) {
      writeFile("/app/" + rel.replace(/^\/+/, ""), encoder.encode(files[rel]));
    }
    const binaries = bundle.binary || {};
    for (const rel of Object.keys(binaries)) {
      writeFile("/app/" + rel.replace(/^\/+/, ""), base64ToBytes(binaries[rel]));
    }
  }

  async function boot() {
    // 1. Pyodide core
    state.stage = "Загрузка Pyodide";
    setProgress(6, "Загружаем среду выполнения Python…");
    await nextPaint();
    const pyodideUrl = CONFIG.pyodideIndexURL.replace(/\/?$/, "/") + "pyodide.js";
    await loadScript(pyodideUrl);
    if (typeof window.loadPyodide !== "function") {
      throw new Error("Pyodide загрузился, но loadPyodide недоступна.");
    }
    const pyodide = await window.loadPyodide({
      indexURL: CONFIG.pyodideIndexURL.replace(/\/?$/, "/"),
      stdout: (line) => pushLog(line),
      stderr: (line) => pushLog(line),
    });
    state.pyodide = pyodide;

    // 2. Scientific stack from Pyodide distribution (CDN)
    state.stage = "Загрузка научных библиотек";
    setProgress(24, "Загружаем научные библиотеки (NumPy, SciPy, Pandas)…");
    await nextPaint();
    await pyodide.loadPackage([
      "micropip", "jinja2", "markupsafe", "click",
      "numpy", "scipy", "pandas",
    ]);

    // 3. Flask and friends: lightweight pure-Python wheels are served from the
    //    same GitHub Pages site, which is much faster and more reliable than
    //    downloading them from PyPI on every visit.
    state.stage = "Установка Flask";
    setProgress(56, "Подключаем веб-фреймворк Flask…");
    await nextPaint();
    const micropip = pyodide.pyimport("micropip");
    state.micropip = micropip;
    await micropip.install(wheelUrls(CONFIG.wheels.initial), { deps: false });

    // 4. Application sources, templates and static images for reports
    state.stage = "Загрузка исходников";
    setProgress(68, "Загружаем исходный код приложения…");
    await nextPaint();
    const bundleResponse = await nativeFetch(assetUrl("app-bundle.json"), { cache: "no-cache" });
    if (!bundleResponse.ok) {
      throw new Error("Не удалось загрузить app-bundle.json (" + bundleResponse.status + ").");
    }
    const bundle = await bundleResponse.json();

    state.stage = "Подготовка файловой системы";
    setProgress(77, "Разворачиваем приложение в браузере…");
    await nextPaint();
    writeAppBundle(pyodide, bundle);

    // 5. Import the original Flask app and create its test client
    state.stage = "Запуск Flask";
    setProgress(85, "Запускаем Flask внутри браузера…");
    await nextPaint();
    pyodide.runPython(
      "import sys; sys.path.insert(0, '/app'); "
      + "from _pages_adapter import init_runtime, handle_request"
    );
    const initRuntime = pyodide.globals.get("init_runtime");
    const initInfo = JSON.parse(initRuntime(basePath || ""));
    if (!initInfo.ok) throw new Error("Не удалось инициализировать Flask-приложение.");
    state.handleRequest = pyodide.globals.get("handle_request");

    // 6. Bridges for the existing frontend code
    installFrontendBridges();

    state.ready = true;
    state.stage = "Первый экран";
    setProgress(93, "Загружаем первый экран…");
    await nextPaint();
    await navigate(routeFromLocation(), { history: "replace", initial: true });
  }

  // ------------------------------------------- Интеграция с main.js

  function disposePageEnhancements() {
    if (window.bootstrap && window.bootstrap.Tooltip) {
      try {
        const bodyTip = window.bootstrap.Tooltip.getInstance(document.body);
        if (bodyTip) bodyTip.dispose();
      } catch (e) { /* ignore */ }
      document.querySelectorAll('[data-bs-toggle="tooltip"]').forEach((el) => {
        try {
          const tip = window.bootstrap.Tooltip.getInstance(el);
          if (tip) tip.dispose();
        } catch (e) { /* ignore */ }
      });
    }
  }

  function typesetMathJax() {
    const token = ++state.mathToken;
    let attempts = 0;
    const run = () => {
      if (token !== state.mathToken) return;
      if (window.MathJax && typeof window.MathJax.typesetPromise === "function") {
        window.MathJax.typesetPromise().catch((err) => {
          console.warn("[PID Calculator] MathJax:", err);
        });
      } else if (attempts++ < 60) {
        setTimeout(run, 250);
      }
    };
    setTimeout(run, 0);
  }

  function isHtmlResponse(resp) {
    return headerValue(resp.headers, "content-type").toLowerCase().includes("text/html");
  }

  function renderHtmlResponse(resp, requestedRoute, opts) {
    const doc = new DOMParser().parseFromString(resp.text, "text/html");
    const pageScripts = [];

    doc.querySelectorAll("body script").forEach((script) => {
      if (script.getAttribute("src")) {
        script.remove();
        return;
      }
      const text = script.textContent || "";
      // Базовые скрипты оболочки уже подключены и настроены. Повторно
      // выполняем только скрипты конкретной страницы (блок scripts шаблона).
      const isShellScript = text.includes("window.MathJax")
        || text.includes("shown.bs.collapse");
      if (!isShellScript && text.trim()) pageScripts.push(text);
      script.remove();
    });

    const titleEl = doc.querySelector("title");
    const title = titleEl ? titleEl.textContent : "ПИД-калькулятор";
    const finalRoute = normalizeRoute(resp.final_url || requestedRoute);

    disposePageEnhancements();

    // Сбрасываем глобальные флаги предыдущей страницы; скрипты новой страницы
    // выставят их заново до вызова initPage().
    window.PAGE = undefined;
    window.MANUAL_MODE = undefined;

    document.title = title;
    appRoot.innerHTML = doc.body.innerHTML;
    appRoot.hidden = false;

    // В онлайн-версии инструкция содержит и локальные адреса АСУТП. Добавляем
    // пояснение, что для работы демо они не нужны.
    if (finalRoute.split("?")[0] === "/manual") {
      const main = appRoot.querySelector("main");
      if (main) {
        const note = document.createElement("div");
        note.className = "alert alert-info small";
        note.setAttribute("role", "note");
        note.innerHTML = "<b>Онлайн-версия на GitHub Pages.</b> Адреса, служба "
          + "Windows и пути к файлам ниже относятся к локальному развёртыванию "
          + "в АСУТП; для работы демо они не нужны — все расчёты выполняются "
          + "в вашем браузере.";
        main.insertBefore(note, main.firstElementChild);
      }
    }

    // Inline-скрипты страницы: регистрируют $(function(){...}) и выставляют
    // window.PAGE / window.MANUAL_MODE. Выполняем их до ручной инициализации,
    // чтобы обработчики main.js видели актуальные флаги.
    for (const code of pageScripts) {
      const script = document.createElement("script");
      script.textContent = code;
      appRoot.appendChild(script);
    }

    if (typeof PIDApp === "undefined" || typeof PIDApp.initPage !== "function") {
      throw new Error("main.js не загружен: PIDApp.initPage недоступен.");
    }
    PIDApp.initPage();

    applyHistory(finalRoute, opts || { history: "push" });
    state.currentRoute = finalRoute;
    state.pendingRoute = null;
    state.navToken = (opts && opts.token) || state.navToken;

    hideOverlay();
    window.scrollTo(0, 0);
    typesetMathJax();
  }

  async function navigate(route, opts) {
    opts = opts || {};
    if (!state.ready) return;
    let requested = normalizeRoute(route);
    // Приложение состоит из четырёх HTML-страниц. Неизвестный hash-маршрут
    // (например, из старой ссылки) открывает главную вместо страницы 404.
    const requestedPath = requested.split("?")[0];
    if (!["/", "/results", "/assessment", "/manual"].includes(requestedPath)) {
      requested = "/";
    }
    const token = ++state.navToken;
    state.pendingRoute = requested;

    if (state.bootFailed) return;

    const initial = Boolean(opts.initial);
    if (!initial) {
      showBusy(requested.startsWith("/manual")
        ? "Открываем инструкцию…"
        : "Загружаем страницу…");
      await nextPaint();
    }

    let resp;
    try {
      resp = await appRequest("GET", requested);
    } catch (err) {
      if (token !== state.navToken) return;
      showFatal(err, "Не удалось открыть страницу");
      return;
    }
    if (token !== state.navToken) return;

    if (isHtmlResponse(resp)) {
      try {
        renderHtmlResponse(resp, requested, Object.assign({}, opts, { token }));
      } catch (err) {
        showFatal(err, "Ошибка отрисовки страницы");
      }
      return;
    }

    // Непредвиденный ответ (например, traceback при ошибке 500).
    showFatal(new Error("HTTP " + resp.status + "\n" + resp.text.slice(0, 4000)),
      "Ошибка сервера приложения");
  }

  async function submitForm(form, event) {
    if (!state.ready) return;
    const method = String(form.getAttribute("method") || "GET").toUpperCase();
    const rawAction = (event && event.submitter
      && event.submitter.getAttribute("formaction"))
      || form.getAttribute("action")
      || location.href;
    const appPath = appPathFromUrl(rawAction);
    if (!appPath) return;

    showBusy(method === "POST" && appPath.startsWith("/upload")
      ? "Загружаем данные, идентифицируем модель и считаем настройки…"
      : "Обновляем данные…");
    await nextPaint();

    let route = appPath;
    let headers = {};
    let body = new Uint8Array(0);
    try {
      if (method === "GET") {
        const params = new URLSearchParams();
        new FormData(form).forEach((value, key) => {
          if (typeof value === "string") params.append(key, value);
        });
        const qs = params.toString();
        route = appPath.split("?")[0] + (qs ? "?" + qs : "");
      } else {
        const formData = new FormData(form);
        const encoded = new Response(formData);
        body = new Uint8Array(await encoded.arrayBuffer());
        const contentType = encoded.headers.get("content-type");
        if (contentType) headers["Content-Type"] = contentType;
      }
    } catch (err) {
      showFatal(err, "Не удалось подготовить данные формы");
      return;
    }

    const token = ++state.navToken;
    state.pendingRoute = route;
    let resp;
    try {
      resp = await appRequest(method, route, headers, body);
    } catch (err) {
      if (token !== state.navToken) return;
      showFatal(err, "Не удалось отправить форму");
      return;
    }
    if (token !== state.navToken) return;

    if (isHtmlResponse(resp)) {
      try {
        renderHtmlResponse(resp, route, { history: "push", token });
      } catch (err) {
        showFatal(err, "Ошибка отрисовки страницы");
      }
      return;
    }
    showFatal(new Error("HTTP " + resp.status + "\n" + resp.text.slice(0, 4000)),
      "Ошибка сервера приложения");
  }

  function parseDownloadName(contentDisposition) {
    if (!contentDisposition) return null;
    let m = /filename\*\s*=\s*(?:UTF-8|utf-8)''([^;]+)/i.exec(contentDisposition);
    if (m) {
      try { return decodeURIComponent(m[1].trim().replace(/^"|"$/g, "")); }
      catch (e) { /* fall through */ }
    }
    m = /filename\s*=\s*"([^"]+)"/i.exec(contentDisposition);
    if (m) return m[1];
    m = /filename\s*=\s*([^;]+)/i.exec(contentDisposition);
    return m ? m[1].trim() : null;
  }

  async function downloadExport(appPath) {
    const isPdf = appPath.includes("/pdf");
    showBusy(isPdf
      ? "Формируем PDF-отчёт с графиками… Это может занять несколько секунд."
      : "Формируем Excel-отчёт…");
    await nextPaint();

    try {
      await ensureReportDependencies();
      if (state.bootFailed) return;

      showBusy(isPdf
        ? "Формируем PDF-отчёт с графиками… Это может занять несколько секунд."
        : "Формируем Excel-отчёт…");
      await nextPaint();

      const resp = await appRequest("GET", appPath);
      const contentType = headerValue(resp.headers, "content-type");
      const disposition = headerValue(resp.headers, "content-disposition");

      if (resp.status === 200 && disposition && contentType && !contentType.includes("text/html")) {
        const fallbackName = isPdf ? "pid_report.pdf" : "pid_report.xlsx";
        const filename = parseDownloadName(disposition) || fallbackName;
        const blob = new Blob([resp.bytes], { type: contentType.split(";")[0] });
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = filename;
        link.style.display = "none";
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 30000);
        state.reportDepsLoaded = true;
        hideOverlay();
        return;
      }

      if (isHtmlResponse(resp)) {
        // Например, сессия пуста — Flask перенаправил на страницу результатов
        // с предупреждением. Показываем её как обычную страницу.
        renderHtmlResponse(resp, appPath, { history: "replace" });
        return;
      }

      throw new Error("Экспорт не удался: HTTP " + resp.status + "\n" + resp.text.slice(0, 2000));
    } catch (err) {
      showFatal(err, "Не удалось сформировать отчёт");
    }
  }

  function installFrontendBridges() {
    const $ = window.jQuery;
    if (!$) throw new Error("jQuery не загружен.");

    // --- $.ajax: перенаправляем API-вызовы в Python-приложение.
    // main.js использует $.ajax для /api/assessment, /api/simulate_all и
    // /api/reidentify. Возвращаем Deferred, совместимый с .done/.fail/.always.
    $.ajax = function (options) {
      const opts = typeof options === "string" ? { url: options } : (options || {});
      const rawUrl = opts.url || location.href;
      const appPath = appPathFromUrl(rawUrl);
      if (!appPath || !appPath.startsWith("/api/")) {
        throw new Error("Внешний AJAX-запрос в статической версии не поддерживается: " + rawUrl);
      }

      const deferred = $.Deferred();
      // setTimeout даёт браузеру отрисовать спиннер до синхронного расчёта.
      setTimeout(async () => {
        try {
          const method = String(opts.method || opts.type || "GET").toUpperCase();
          let headers = {};
          let body = new Uint8Array(0);
          if (opts.data != null) {
            if (typeof opts.data === "string") {
              body = new TextEncoder().encode(opts.data);
              if (opts.contentType) headers["Content-Type"] = opts.contentType;
            } else if (opts.data instanceof FormData) {
              const encoded = new Response(opts.data);
              body = new Uint8Array(await encoded.arrayBuffer());
              headers["Content-Type"] = encoded.headers.get("content-type") || "";
            } else {
              body = new TextEncoder().encode(JSON.stringify(opts.data));
              headers["Content-Type"] = "application/json";
            }
          }
          const resp = await appRequest(method, appPath, headers, body);
          const contentType = headerValue(resp.headers, "content-type").toLowerCase();
          let data = resp.text;
          if (contentType.includes("json") || opts.dataType === "json") {
            try { data = JSON.parse(resp.text); }
            catch (err) {
              const xhr = { status: resp.status, responseText: resp.text, responseJSON: null };
              deferred.reject(xhr, "parsererror", err);
              return;
            }
          }
          if (resp.status >= 200 && resp.status < 300) {
            deferred.resolve(data, "success", { status: resp.status, statusText: resp.status_text });
          } else {
            const xhr = {
              status: resp.status,
              statusText: resp.status_text,
              responseText: resp.text,
              responseJSON: (data && typeof data === "object") ? data : null,
            };
            deferred.reject(xhr, "error", resp.status_text || "error");
          }
        } catch (err) {
          console.error("[PID Calculator] AJAX:", err);
          deferred.reject({
            status: 0,
            statusText: "error",
            responseText: String(err && err.message || err),
            responseJSON: { error: String(err && err.message || err) },
          }, "error", err);
        }
      }, 0);

      return deferred.promise();
    };

    // --- Внутренние ссылки: без перезагрузки страницы.
    document.addEventListener("click", (event) => {
      if (event.defaultPrevented || event.button !== 0) return;
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;

      const target = event.target instanceof Element
        ? event.target.closest("a[href]") : null;
      if (!target) return;
      if (target.target === "_blank" || target.hasAttribute("download")) return;

      const raw = target.getAttribute("href") || "";
      if (!raw || raw.startsWith("#") || raw.startsWith("javascript:")) return;

      const appPath = appPathFromUrl(raw);
      if (!appPath) return; // внешняя ссылка
      // Ссылки на статику (картинки, CSS, вендоры) обрабатывает сам браузер.
      const pathOnly = appPath.split("?")[0];
      if (pathOnly.startsWith("/static/") || pathOnly.startsWith("/vendor/")) return;

      if (pathOnly.startsWith("/export/")) {
        event.preventDefault();
        downloadExport(appPath);
        return;
      }

      const known = ["/", "/results", "/assessment", "/manual", "/upload", "/clear"];
      if (!known.includes(pathOnly)) return;

      event.preventDefault();
      navigate(appPath, { history: "push" });
    });

    // --- Формы: /upload и /clear отправляем через Flask test client.
    document.addEventListener("submit", (event) => {
      if (event.defaultPrevented) return;
      const form = event.target;
      if (!(form instanceof HTMLFormElement)) return;
      const rawAction = (event.submitter && event.submitter.getAttribute("formaction"))
        || form.getAttribute("action") || location.href;
      const appPath = appPathFromUrl(rawAction);
      if (!appPath) return;
      const pathOnly = appPath.split("?")[0];
      const known = ["/upload", "/clear", "/results", "/assessment"];
      if (!known.includes(pathOnly)) return;

      event.preventDefault();
      submitForm(form, event);
    });

    window.addEventListener("popstate", () => {
      if (!state.ready) return;
      const route = routeFromLocation();
      if (route === state.currentRoute && !state.pendingRoute) return;
      if (route === state.pendingRoute) return;
      navigate(route, { history: "none" });
    });

    window.addEventListener("hashchange", () => {
      if (!state.ready) return;
      const route = routeFromLocation();
      if (route === state.currentRoute || route === state.pendingRoute) return;
      navigate(route, { history: "none" });
    });
  }

  // --------------------------------------------------------------- Старт

  if (bootRetry) {
    bootRetry.addEventListener("click", () => location.reload());
  }

  // Стартуем после того, как браузер хотя бы раз отрисует заставку.
  function startRuntime() {
    boot().catch((err) => {
      const prefix = state.stage ? "Этап: " + state.stage + "\n" : "";
      showFatal(new Error(prefix + describeError(err)), "Не удалось запустить приложение");
    });
  }

  if (document.readyState === "loading") {
    window.addEventListener("DOMContentLoaded", startRuntime, { once: true });
  } else {
    startRuntime();
  }

  // Экспортируем небольшой отладочный API (удобно для smoke-тестов).
  window.PIDPages = {
    get ready() { return state.ready; },
    get basePath() { return basePath; },
    get currentRoute() { return state.currentRoute; },
    navigate: (route, opts) => navigate(route, opts || { history: "push" }),
    request: appRequest,
  };
})();
