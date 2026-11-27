/* PAA Cam — versão web (iPhone e qualquer celular com navegador).
 * Mesma moldura, carimbo, nome de arquivo e envio ao Drive do app Android. */
(() => {
  'use strict';

  const CFG = window.PAA_CONFIG || {};
  const FRAME_ACCENT_PX = 6; // linha laranja da moldura, acima da janela da foto

  // Medidas do carimbo em fração da LARGURA da foto (iguais ao config.xml do Android).
  const STAMP = {
    portrait: { src: 'moldura-vertical.png', marginX: 0.03, text: 0.023, box: 0.56, radius: 0.014, accent: 0.009 },
    landscape: { src: 'moldura-horizontal.png', marginX: 0.022, text: 0.015, box: 0.40, radius: 0.01, accent: 0.0065 },
  };
  const LINE_SPACING = 1.3, BOX_LINES = 3, MAX_OUT_W = 3072, JPEG_Q = 0.92;
  const TEXT_COLOR = '#A82C21', BOX_COLOR = 'rgba(255,255,255,0.97)', ACCENT_COLOR = '#E59926';
  const FONT = '-apple-system, system-ui, Roboto, "Segoe UI", sans-serif';

  // iPhones com iOS < 16 não têm roundRect no canvas.
  if (!CanvasRenderingContext2D.prototype.roundRect) {
    CanvasRenderingContext2D.prototype.roundRect = function (x, y, w, h, r) {
      r = Math.min(r, w / 2, h / 2);
      this.moveTo(x + r, y);
      this.arcTo(x + w, y, x + w, y + h, r);
      this.arcTo(x + w, y + h, x, y + h, r);
      this.arcTo(x, y + h, x, y, r);
      this.arcTo(x, y, x + w, y, r);
      this.closePath();
    };
  }

  const $ = (id) => document.getElementById(id);
  const video = $('video'), overlay = $('overlay'), stage = $('stage'), holder = $('holder');
  const shutter = $('shutter'), thumbBtn = $('thumb'), statusEl = $('status'), msgEl = $('msg');

  const frames = {};        // orientação -> { img, win: {l,t,r,b} em frações }
  let mode = 'portrait';
  let facing = 'environment';
  let stream = null;
  let position = null;      // última GeolocationPosition
  let address = '';         // endereço completo (cartão)
  let place = '';           // local curto (nome do arquivo)
  let geocodedAt = null;
  let lastPhoto = null;     // { blob, name, url }
  let busy = false;

  // ------------------------------------------------------------------ utilidades

  function showMsg(text, ms = 3500) {
    msgEl.textContent = text;
    msgEl.style.display = 'block';
    clearTimeout(showMsg.t);
    showMsg.t = setTimeout(() => { msgEl.style.display = 'none'; }, ms);
  }

  const pad = (n) => String(n).padStart(2, '0');
  const fmtStampDate = (d) => `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}  ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  const fmtFileDate = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}h${pad(d.getMinutes())}m${pad(d.getSeconds())}`;

  function loadImage(src) {
    return new Promise((res, rej) => {
      const i = new Image();
      i.onload = () => res(i);
      i.onerror = rej;
      i.src = src;
    });
  }

  /** Acha a janela transparente da moldura (faixa transparente que passa pelo centro). */
  function findWindow(img) {
    const c = document.createElement('canvas');
    c.width = img.naturalWidth; c.height = img.naturalHeight;
    const g = c.getContext('2d', { willReadFrequently: true });
    g.drawImage(img, 0, 0);
    const w = c.width, h = c.height, cx = w >> 1, cy = h >> 1;
    const col = g.getImageData(cx, 0, 1, h).data, row = g.getImageData(0, cy, w, 1).data;
    const clear = (arr, i) => arr[i * 4 + 3] <= 10;
    if (!clear(col, cy)) return { l: 0, t: 0, r: 1, b: 1 };
    let t = cy, b = cy, l = cx, r = cx;
    while (t > 0 && clear(col, t - 1)) t--;
    while (b < h - 1 && clear(col, b + 1)) b++;
    while (l > 0 && clear(row, l - 1)) l--;
    while (r < w - 1 && clear(row, r + 1)) r++;
    return { l: l / w, t: t / h, r: (r + 1) / w, b: (b + 1) / h };
  }

  // ------------------------------------------------------------------ carimbo

  function stampLines(date, preview) {
    const lines = [fmtStampDate(date)];
    if (!position) {
      lines.push(preview ? 'Buscando localização…' : 'Localização indisponível');
      return lines;
    }
    const { latitude, longitude } = position.coords;
    lines.push(`GPS ${latitude.toFixed(6)}, ${longitude.toFixed(6)}`);
    if (address) lines.push(address);
    return lines;
  }

  function ellipsize(g, text, maxW) {
    if (g.measureText(text).width <= maxW) return text;
    let t = text;
    while (t.length > 1 && g.measureText(t + '…').width > maxW) t = t.slice(0, -1);
    return t.trimEnd() + '…';
  }

  /** Desenha moldura + cartão de geo/data/hora. Mesmo desenho no preview e na foto. */
  function drawFrameAndStamp(g, w, h, frame, cfg, lines) {
    g.drawImage(frame.img, 0, 0, w, h);
    const size = w * cfg.text, side = w * cfg.marginX, lh = size * LINE_SPACING;
    const p = size * 0.65, accentW = w * cfg.accent, n = lines.length;
    const slots = Math.max(n, BOX_LINES);
    const boxH = (slots - 1) * lh + size * 0.95 + 2 * p;
    const bw = w * cfg.box;
    const bandBottom = frame.win.t * h - h * (FRAME_ACCENT_PX / frame.img.naturalHeight);
    const top = (bandBottom - boxH) / 2;
    const x0 = w - side - bw, y0 = top, radius = w * cfg.radius;

    const rr = (y) => { g.beginPath(); g.roundRect(x0, y, bw, boxH, radius); };
    g.fillStyle = 'rgba(0,0,0,0.33)'; rr(y0 + size * 0.12); g.fill();
    g.fillStyle = BOX_COLOR; rr(y0); g.fill();
    if (accentW > 0) {
      g.save(); rr(y0); g.clip();
      g.fillStyle = ACCENT_COLOR; g.fillRect(x0, y0, accentW, boxH);
      g.restore();
    }

    const textLeft = x0 + accentW + p, maxW = bw - accentW - 2 * p;
    const first = y0 + p + size * 0.78 + (slots - n) * lh / 2;
    g.fillStyle = TEXT_COLOR;
    g.textBaseline = 'alphabetic';
    lines.forEach((line, i) => {
      let s = size;
      g.font = `bold ${s}px ${FONT}`;
      const tw = g.measureText(line).width;
      if (tw > maxW) {
        s = Math.max(size * 0.7, size * maxW / tw);
        g.font = `bold ${s}px ${FONT}`;
        line = ellipsize(g, line, maxW);
      }
      g.fillText(line, textLeft, first + i * lh);
    });
  }

  // ------------------------------------------------------------------ layout e preview

  function currentMode() {
    return window.innerWidth > window.innerHeight ? 'landscape' : 'portrait';
  }

  function layout() {
    mode = currentMode();
    const frame = frames[mode];
    if (!frame) return;
    const ratio = frame.img.naturalWidth / frame.img.naturalHeight;
    const aw = holder.clientWidth, ah = holder.clientHeight;
    let w = aw, h = w / ratio;
    if (h > ah) { h = ah; w = h * ratio; }
    w = Math.floor(w); h = Math.floor(h);
    stage.style.width = w + 'px';
    stage.style.height = h + 'px';
    const win = frame.win;
    Object.assign(video.style, {
      left: win.l * w + 'px', top: win.t * h + 'px',
      width: (win.r - win.l) * w + 'px', height: (win.b - win.t) * h + 'px',
    });
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    overlay.width = Math.round(w * dpr);
    overlay.height = Math.round(h * dpr);
    drawOverlay();
  }

  function drawOverlay() {
    const frame = frames[mode];
    if (!frame || !overlay.width) return;
    const g = overlay.getContext('2d');
    g.clearRect(0, 0, overlay.width, overlay.height);
    drawFrameAndStamp(g, overlay.width, overlay.height, frame, STAMP[mode], stampLines(new Date(), true));
  }

  // ------------------------------------------------------------------ câmera

  async function startCamera() {
    if (stream) stream.getTracks().forEach((t) => t.stop());
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { facingMode: { ideal: facing }, width: { ideal: 4032 }, height: { ideal: 3024 } },
      });
    } catch (e) {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: facing } });
      } catch (e2) {
        showMsg('Permita o acesso à câmera para usar o PAA Cam (Ajustes > Safari > Câmera).', 8000);
        return;
      }
    }
    video.srcObject = stream;
    video.classList.toggle('mirror', facing === 'user');
    try { await video.play(); } catch (e) { /* iOS toca após interação */ }
  }

  // ------------------------------------------------------------------ localização

  function startLocation() {
    if (!('geolocation' in navigator)) return;
    navigator.geolocation.watchPosition((pos) => {
      if (!position || pos.coords.accuracy <= position.coords.accuracy || pos.timestamp - position.timestamp > 120000) {
        position = pos;
        maybeGeocode();
      }
    }, (err) => {
      if (err.code === err.PERMISSION_DENIED) showMsg('Sem permissão de localização: a foto sai sem GPS.', 6000);
    }, { enableHighAccuracy: true, maximumAge: 10000, timeout: 30000 });
  }

  function distance(a, b) {
    const R = 6371000, rad = Math.PI / 180;
    const dLat = (b.latitude - a.latitude) * rad, dLon = (b.longitude - a.longitude) * rad;
    const x = Math.sin(dLat / 2) ** 2 + Math.cos(a.latitude * rad) * Math.cos(b.latitude * rad) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(x));
  }

  const UF = { 'Acre': 'AC', 'Alagoas': 'AL', 'Amapá': 'AP', 'Amazonas': 'AM', 'Bahia': 'BA', 'Ceará': 'CE',
    'Distrito Federal': 'DF', 'Espírito Santo': 'ES', 'Goiás': 'GO', 'Maranhão': 'MA', 'Mato Grosso do Sul': 'MS',
    'Mato Grosso': 'MT', 'Minas Gerais': 'MG', 'Pará': 'PA', 'Paraíba': 'PB', 'Paraná': 'PR', 'Pernambuco': 'PE',
    'Piauí': 'PI', 'Rio de Janeiro': 'RJ', 'Rio Grande do Norte': 'RN', 'Rio Grande do Sul': 'RS', 'Rondônia': 'RO',
    'Roraima': 'RR', 'Santa Catarina': 'SC', 'São Paulo': 'SP', 'Sergipe': 'SE', 'Tocantins': 'TO' };

  let geocoding = false;
  async function maybeGeocode() {
    if (geocoding || !position) return;
    const c = position.coords;
    if (geocodedAt && address && distance(geocodedAt, c) < 40) return;
    geocoding = true;
    try {
      // Endereço a partir das coordenadas (OpenStreetMap). Sem internet, fica só o GPS.
      const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=18&addressdetails=1&accept-language=pt-BR&lat=${c.latitude}&lon=${c.longitude}`;
      const r = await fetch(url, { headers: { Accept: 'application/json' } });
      const a = (await r.json()).address || {};
      const street = a.road || a.pedestrian || a.footway || '';
      const num = a.house_number || '';
      const bairro = a.suburb || a.neighbourhood || a.quarter || a.village || a.hamlet || '';
      const city = a.city || a.town || a.municipality || a.village || a.county || '';
      const uf = UF[a.state] || (a['ISO3166-2-lvl4'] || '').replace('BR-', '') || a.state || '';
      let full = street ? street + (num ? ', ' + num : '') : '';
      if (bairro && bairro !== city) full += (full ? ' - ' : '') + bairro;
      if (city) full += (full ? ', ' : '') + city;
      if (uf) full += (full ? ' - ' : '') + uf;
      let short = (bairro && bairro !== city) ? bairro : street;
      if (city) short += (short ? ', ' : '') + city;
      if (uf) short += (short ? ' - ' : '') + uf;
      if (full) { address = full; place = short; geocodedAt = { latitude: c.latitude, longitude: c.longitude }; }
    } catch (e) { /* tenta de novo na próxima posição */ }
    finally { geocoding = false; }
  }

  // ------------------------------------------------------------------ foto

  function fileName(date) {
    let where = place;
    if (!where) {
      where = position
        ? `${position.coords.latitude.toFixed(5)}, ${position.coords.longitude.toFixed(5)}`
        : 'sem local';
    }
    where = where.replace(/[\\/:*?"<>|\n\r]/g, '-').trim().slice(0, 80).trim();
    return `${fmtFileDate(date)} - ${where}.jpg`;
  }

  async function takePhoto() {
    if (busy || !video.videoWidth) return;
    busy = true;
    shutter.disabled = true;
    const flash = $('flash');
    flash.style.transition = 'none'; flash.style.opacity = '0.85';
    requestAnimationFrame(() => { flash.style.transition = 'opacity .25s'; flash.style.opacity = '0'; });

    const date = new Date();
    const lines = stampLines(date, false);
    const name = fileName(date);
    const frame = frames[mode], cfg = STAMP[mode], win = frame.win;
    if (!position) showMsg('GPS ainda sem sinal — foto salva sem coordenadas.');

    try {
      const vw = video.videoWidth, vh = video.videoHeight;
      const frameRatio = frame.img.naturalWidth / frame.img.naturalHeight;
      const winRatio = ((win.r - win.l) * frame.img.naturalWidth) / ((win.b - win.t) * frame.img.naturalHeight);
      const cropW = Math.min(vw, vh * winRatio);
      const outW = Math.round(Math.min(MAX_OUT_W, Math.max(1080, cropW / (win.r - win.l))));
      const outH = Math.round(outW / frameRatio);
      const c = document.createElement('canvas');
      c.width = outW; c.height = outH;
      const g = c.getContext('2d');
      g.fillStyle = '#000'; g.fillRect(0, 0, outW, outH);

      // foto encaixada (cover) na janela da moldura
      const wx = win.l * outW, wy = win.t * outH, ww = (win.r - win.l) * outW, wh = (win.b - win.t) * outH;
      const s = Math.max(ww / vw, wh / vh);
      const dw = vw * s, dh = vh * s;
      g.save();
      g.beginPath(); g.rect(wx, wy, ww, wh); g.clip();
      g.imageSmoothingQuality = 'high';
      if (facing === 'user') {
        g.translate(wx + ww / 2, 0); g.scale(-1, 1); g.translate(-(wx + ww / 2), 0);
      }
      g.drawImage(video, wx + (ww - dw) / 2, wy + (wh - dh) / 2, dw, dh);
      g.restore();

      drawFrameAndStamp(g, outW, outH, frame, cfg, lines);
      const blob = await new Promise((res) => c.toBlob(res, 'image/jpeg', JPEG_Q));
      if (!blob) throw new Error('toBlob');

      if (lastPhoto) URL.revokeObjectURL(lastPhoto.url);
      lastPhoto = { blob, name, url: URL.createObjectURL(blob) };
      thumbBtn.style.backgroundImage = `url("${lastPhoto.url}")`;
      if (CFG.UPLOAD_URL) await Uploads.add(blob, name, lines.join(' | '));
      openSheet();
    } catch (e) {
      showMsg('Erro ao gerar a foto. Tente de novo.');
    } finally {
      busy = false;
      shutter.disabled = false;
    }
  }

  // ------------------------------------------------------------------ salvar no aparelho

  function openSheet() {
    if (!lastPhoto) return;
    $('sheetImg').src = lastPhoto.url;
    $('sheetName').textContent = lastPhoto.name + (CFG.UPLOAD_URL ? ' · enviando ao Drive' : '');
    $('sheet').style.display = 'flex';
  }

  async function savePhoto() {
    if (!lastPhoto) return;
    const file = new File([lastPhoto.blob], lastPhoto.name, { type: 'image/jpeg' });
    // iPhone: abre o menu de compartilhar -> "Salvar Imagem" (vai para o app Fotos).
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      try { await navigator.share({ files: [file] }); return; } catch (e) {
        if (e && e.name === 'AbortError') return;
      }
    }
    const a = document.createElement('a');
    a.href = lastPhoto.url; a.download = lastPhoto.name;
    document.body.appendChild(a); a.click(); a.remove();
  }

  // ------------------------------------------------------------------ código de acesso

  const Code = (() => {
    const KEY = 'paa-cam-code';
    let mem = '';
    const get = () => { try { return localStorage.getItem(KEY) || mem; } catch (e) { return mem; } };
    const set = (v) => { mem = v; try { v ? localStorage.setItem(KEY, v) : localStorage.removeItem(KEY); } catch (e) { /* modo privado */ } };
    function ask(invalid) {
      $('codeErr').style.display = invalid ? 'block' : 'none';
      $('codeInput').value = '';
      $('codeDlg').style.display = 'flex';
    }
    $('codeForm').addEventListener('submit', (ev) => {
      ev.preventDefault();
      const v = $('codeInput').value.trim().toUpperCase();
      if (!v) return;
      set(v);
      $('codeDlg').style.display = 'none';
      Uploads.run();
    });
    $('codeLater').addEventListener('click', () => { $('codeDlg').style.display = 'none'; });
    return { get, set, ask };
  })();

  // ------------------------------------------------------------------ envio ao Drive (fila)

  const Uploads = (() => {
    const DB = 'paa-cam', STORE = 'uploads';
    let dbp = null, running = false;
    const db = () => dbp || (dbp = new Promise((res, rej) => {
      const r = indexedDB.open(DB, 1);
      r.onupgradeneeded = () => r.result.createObjectStore(STORE, { keyPath: 'id', autoIncrement: true });
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    }));
    const tx = async (mode, fn) => {
      const d = await db();
      return new Promise((res, rej) => {
        const t = d.transaction(STORE, mode);
        const out = fn(t.objectStore(STORE));
        t.oncomplete = () => res(out && out.result);
        t.onerror = () => rej(t.error);
      });
    };
    const all = () => tx('readonly', (s) => s.getAll());
    const del = (id) => tx('readwrite', (s) => s.delete(id));

    function blobToBase64(blob) {
      return new Promise((res, rej) => {
        const r = new FileReader();
        r.onload = () => res(String(r.result).split(',')[1]);
        r.onerror = () => rej(r.error);
        r.readAsDataURL(blob);
      });
    }

    async function updateStatus() {
      let n = 0;
      try { n = (await all()).length; } catch (e) { /* sem IndexedDB */ }
      statusEl.textContent = n === 1 ? 'Enviando 1 foto ao Drive…' : `Enviando ${n} fotos ao Drive…`;
      statusEl.style.display = n ? 'block' : 'none';
    }

    async function run() {
      if (running || !CFG.UPLOAD_URL || !navigator.onLine) return updateStatus();
      if (!Code.get()) { updateStatus(); return; }
      running = true;
      try {
        const items = await all();
        for (const it of items) {
          const data = await blobToBase64(it.blob);
          // text/plain evita a checagem CORS extra (o Apps Script aceita qualquer texto)
          const r = await fetch(CFG.UPLOAD_URL, {
            method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' },
            body: JSON.stringify({ token: Code.get(), name: it.name, mimeType: 'image/jpeg', description: it.desc, data }),
          });
          const j = await r.json();
          if (j.error === 'token') { Code.set(''); Code.ask(true); break; }   // código errado/trocado
          if (j.ok || j.error === 'formato' || j.error === 'tamanho') await del(it.id);
          if (!j.ok) break;                                                    // 'limite' ou falha: tenta depois
          await updateStatus();
        }
      } catch (e) { /* sem internet ou erro: tenta depois */ }
      finally { running = false; updateStatus(); }
    }

    async function add(blob, name, desc) {
      await tx('readwrite', (s) => s.add({ blob, name, desc, at: Date.now() }));
      updateStatus();
      run();
    }

    if (CFG.UPLOAD_URL) {
      if (!Code.get()) Code.ask(false);
      window.addEventListener('online', run);
      document.addEventListener('visibilitychange', () => { if (!document.hidden) run(); });
      setInterval(run, 30000);
      run();
    }
    return { add, run };
  })();

  // ------------------------------------------------------------------ início

  async function init() {
    if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
    for (const m of Object.keys(STAMP)) {
      const img = await loadImage(STAMP[m].src);
      frames[m] = { img, win: findWindow(img) };
    }
    layout();
    window.addEventListener('resize', layout);
    window.addEventListener('orientationchange', () => setTimeout(layout, 300));
    setInterval(drawOverlay, 1000);

    shutter.addEventListener('click', takePhoto);
    $('switch').addEventListener('click', () => {
      facing = facing === 'environment' ? 'user' : 'environment';
      startCamera();
    });
    thumbBtn.addEventListener('click', openSheet);
    $('sheetClose').addEventListener('click', () => { $('sheet').style.display = 'none'; });
    $('sheetSave').addEventListener('click', savePhoto);
    document.addEventListener('click', () => { if (video.paused && video.srcObject) video.play().catch(() => {}); });

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      showMsg('Este navegador não libera a câmera. No iPhone, abra pelo Safari.', 10000);
      return;
    }
    startCamera();
    startLocation();
  }

  init();
})();
