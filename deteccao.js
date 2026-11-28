(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const el = {
    endpoint: $("endpoint"), key: $("key"), toggleKey: $("toggleKey"),
    projectId: $("projectId"), iteration: $("iteration"), proxy: $("proxy"),
    dropzone: $("dropzone"), file: $("file"), imageUrl: $("imageUrl"), loadUrl: $("loadUrl"),
    analyze: $("analyze"), status: $("status"),
    previewWrap: $("previewWrap"), preview: $("preview"), boxes: $("boxes"),
    output: $("output"), threshold: $("threshold"), thrValue: $("thrValue"),
    summary: $("summary"), list: $("list"), raw: $("raw"),
  };

  const PALETTE = ["#34d399", "#f59e0b", "#60a5fa", "#f472b6", "#a78bfa", "#f87171", "#22d3ee", "#facc15", "#fb923c", "#4ade80"];

  let current = null;      // { type: "file", blob } | { type: "url", url }
  let predictions = [];    // resposta do serviço, ordenada por probabilidade
  const colorMap = {};

  // ---------- Configurações (apenas dados NÃO sensíveis; a chave nunca é salva) ----------
  const SAVED = { endpoint: "dv_endpoint", projectId: "dv_project", iteration: "dv_iteration", proxy: "dv_proxy" };
  try {
    for (const [field, k] of Object.entries(SAVED)) el[field].value = localStorage.getItem(k) || "";
  } catch (_) { /* ignora */ }

  function saveSettings() {
    try {
      for (const [field, k] of Object.entries(SAVED)) localStorage.setItem(k, el[field].value.trim());
    } catch (_) { /* ignora */ }
  }

  // ---------- UI ----------
  function setStatus(type, msg) {
    el.status.className = "status " + type;
    el.status.textContent = msg;
  }

  function updateButton() {
    el.analyze.disabled = !(current && el.endpoint.value.trim() && el.key.value.trim() &&
      el.projectId.value.trim() && el.iteration.value.trim());
  }

  [el.endpoint, el.key, el.projectId, el.iteration, el.proxy].forEach((i) =>
    i.addEventListener("input", () => { updateButton(); saveSettings(); })
  );
  el.toggleKey.addEventListener("click", () => {
    el.key.type = el.key.type === "password" ? "text" : "password";
  });

  document.querySelectorAll(".tab").forEach((t) =>
    t.addEventListener("click", () => {
      document.querySelectorAll(".tab").forEach((x) => x.classList.toggle("active", x === t));
      $("tab-upload").classList.toggle("hidden", t.dataset.tab !== "upload");
      $("tab-url").classList.toggle("hidden", t.dataset.tab !== "url");
    })
  );

  // ---------- Carregar imagem ----------
  el.dropzone.addEventListener("click", () => el.file.click());
  el.dropzone.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); el.file.click(); }
  });
  ["dragenter", "dragover"].forEach((ev) =>
    el.dropzone.addEventListener(ev, (e) => { e.preventDefault(); el.dropzone.classList.add("drag"); })
  );
  ["dragleave", "drop"].forEach((ev) =>
    el.dropzone.addEventListener(ev, (e) => { e.preventDefault(); el.dropzone.classList.remove("drag"); })
  );
  el.dropzone.addEventListener("drop", (e) => {
    const f = e.dataTransfer.files && e.dataTransfer.files[0];
    if (f) handleFile(f);
  });
  el.file.addEventListener("change", () => { if (el.file.files[0]) handleFile(el.file.files[0]); });

  function handleFile(file) {
    if (!file.type.startsWith("image/")) return setStatus("error", "O arquivo selecionado não é uma imagem.");
    if (file.size > 4 * 1024 * 1024) return setStatus("error", "A imagem excede 4 MB (limite do serviço).");
    current = { type: "file", blob: file };
    showPreview(URL.createObjectURL(file));
  }

  el.loadUrl.addEventListener("click", loadFromUrl);
  el.imageUrl.addEventListener("keydown", (e) => { if (e.key === "Enter") loadFromUrl(); });

  function loadFromUrl() {
    const url = el.imageUrl.value.trim();
    if (!/^https?:\/\//i.test(url)) return setStatus("error", "Informe uma URL válida iniciando com http:// ou https://");
    current = { type: "url", url };
    showPreview(url);
  }

  function showPreview(src) {
    resetResults();
    el.preview.onerror = () => setStatus("error", "Não foi possível exibir a imagem (a URL pode estar inacessível). O serviço ainda pode conseguir analisá-la.");
    el.preview.onload = () => setStatus("idle", "Imagem pronta. Clique em “Detectar objetos”.");
    el.preview.src = src;
    el.previewWrap.classList.remove("hidden");
    updateButton();
  }

  function resetResults() {
    el.output.classList.add("hidden");
    el.boxes.innerHTML = "";
    predictions = [];
  }

  // ---------- Chamada ao Custom Vision (Object Detection) ----------
  el.analyze.addEventListener("click", detect);

  async function detect() {
    const endpoint = el.endpoint.value.trim().replace(/\/+$/, "");
    const key = el.key.value.trim();
    const project = el.projectId.value.trim();
    const iteration = el.iteration.value.trim();
    if (!/^https:\/\//i.test(endpoint)) return setStatus("error", "O endpoint deve começar com https://");

    resetResults();
    setStatus("loading", "Enviando imagem ao Custom Vision...");
    el.analyze.disabled = true;

    try {
      const base = `${endpoint}/customvision/v3.0/Prediction/${encodeURIComponent(project)}/detect/iterations/${encodeURIComponent(iteration)}`;
      const headers = { "Prediction-Key": key };
      let url, body;
      if (current.type === "url") {
        url = `${base}/url`;
        headers["Content-Type"] = "application/json";
        body = JSON.stringify({ Url: current.url });
      } else {
        url = `${base}/image`;
        headers["Content-Type"] = "application/octet-stream";
        body = current.blob;
      }

      const data = await request(url, { method: "POST", headers, body });
      el.raw.textContent = JSON.stringify(data, null, 2);
      predictions = (data.predictions || []).slice().sort((a, b) => b.probability - a.probability);
      predictions.forEach((p) => colorFor(p.tagName));

      el.output.classList.remove("hidden");
      render();
      setStatus("ok", predictions.length
        ? "Detecção concluída. Ajuste a confiança mínima para filtrar os resultados."
        : "Detecção concluída, mas nenhum objeto foi encontrado.");
    } catch (err) {
      setStatus("error", friendlyError(err));
    } finally {
      updateButton();
    }
  }

  async function request(url, options) {
    let res;
    try {
      const proxy = el.proxy.value.trim().replace(/\/+$/, "");
      if (proxy) {
        res = await fetch(proxy, { ...options, headers: { ...options.headers, "X-Target-URL": url } });
      } else {
        res = await fetch(url, options);
      }
    } catch (e) {
      throw new Error(
        el.proxy.value.trim()
          ? "Não foi possível falar com o proxy. Confira a URL do proxy e se ele foi publicado."
          : "Falha de rede ou CORS. Verifique o endpoint e a conexão. Se o console (F12) mostrar “blocked by CORS policy”, informe um proxy em “Opções avançadas”."
      );
    }
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch (_) { /* não era JSON */ }
    if (!res.ok) {
      const msg = (json && (json.message || json.error?.message || json.code)) || text || res.statusText;
      const err = new Error(msg);
      err.status = res.status;
      throw err;
    }
    return json;
  }

  function friendlyError(err) {
    if (err.status === 401 || err.status === 403) return "Acesso negado (" + err.status + "): confira se a chave é a Prediction Key e se o endpoint é o do recurso de Prediction.";
    if (err.status === 404) return "Não encontrado (404): confira o endpoint, o Project ID e o nome da iteração publicada. Lembre-se de que o projeto deve ser do tipo Object Detection e a iteração precisa estar publicada.";
    if (err.status === 400) return "Requisição inválida (400): " + err.message + " (verifique se o projeto é de Detecção de Objetos, e não de Classificação).";
    if (err.status === 429) return "Limite de requisições excedido (429). Aguarde um instante e tente novamente.";
    return err.message || "Erro desconhecido.";
  }

  // ---------- Renderização ----------
  el.threshold.addEventListener("input", () => { if (predictions.length) render(); else updateThrLabel(); });

  function updateThrLabel() { el.thrValue.textContent = el.threshold.value + "%"; }

  function colorFor(tag) {
    if (!colorMap[tag]) colorMap[tag] = PALETTE[Object.keys(colorMap).length % PALETTE.length];
    return colorMap[tag];
  }

  const pct = (v) => (v * 100).toFixed(1) + "%";

  function render() {
    updateThrLabel();
    const min = Number(el.threshold.value) / 100;
    const visible = predictions
      .map((p, i) => ({ ...p, idx: i }))
      .filter((p) => p.probability >= min);

    // Caixas
    el.boxes.innerHTML = "";
    visible.forEach((p) => {
      const b = p.boundingBox;
      const d = document.createElement("div");
      d.className = "box";
      d.dataset.idx = p.idx;
      d.style.setProperty("--c", colorFor(p.tagName));
      d.style.left = b.left * 100 + "%";
      d.style.top = b.top * 100 + "%";
      d.style.width = b.width * 100 + "%";
      d.style.height = b.height * 100 + "%";
      if (b.top * el.preview.clientHeight < 24) d.classList.add("inside");
      const s = document.createElement("span");
      s.textContent = `${p.tagName} ${Math.round(p.probability * 100)}%`;
      d.appendChild(s);
      el.boxes.appendChild(d);
    });

    // Resumo por classe
    el.summary.innerHTML = "";
    if (!visible.length) {
      el.summary.innerHTML = '<span class="empty">Nenhum objeto acima da confiança mínima.</span>';
    } else {
      const counts = {};
      visible.forEach((p) => (counts[p.tagName] = (counts[p.tagName] || 0) + 1));
      Object.entries(counts).forEach(([tag, n]) => {
        const c = document.createElement("span");
        c.className = "chip";
        c.style.setProperty("--c", colorFor(tag));
        c.innerHTML = "<i></i><span></span><b></b>";
        c.children[1].textContent = tag;
        c.children[2].textContent = "× " + n;
        el.summary.appendChild(c);
      });
    }

    // Lista com barras
    el.list.innerHTML = "";
    visible.forEach((p) => {
      const li = document.createElement("li");
      li.style.setProperty("--c", colorFor(p.tagName));
      li.innerHTML =
        '<div class="row"><span class="name"><i></i><span></span></span><span class="pct"></span></div>' +
        '<div class="bar"><i style="width:0"></i></div>';
      li.querySelector(".name span").textContent = p.tagName;
      li.querySelector(".pct").textContent = pct(p.probability);
      li.addEventListener("mouseenter", () => highlight(p.idx, true));
      li.addEventListener("mouseleave", () => highlight(p.idx, false));
      el.list.appendChild(li);
      requestAnimationFrame(() => (li.querySelector(".bar i").style.width = Math.max(p.probability * 100, 1) + "%"));
    });
  }

  function highlight(idx, on) {
    const box = el.boxes.querySelector(`.box[data-idx="${idx}"]`);
    if (box) box.classList.toggle("hl", on);
  }

  window.addEventListener("resize", () => { if (predictions.length) render(); });
})();
