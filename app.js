const state = {
  worker: null,
  ready: false,
  running: false,
  paused: false,
  result: null,
  phase: 0,
  raf: null,
  animationSpeed: 0.035,
};

const $ = (id) => document.getElementById(id);

const els = {
  workerDot: $('workerDot'),
  statusTitle: $('statusTitle'),
  statusText: $('statusText'),
  runButton: $('runButton'),
  pauseButton: $('pauseButton'),
  resetViewButton: $('resetViewButton'),
  progressPanel: $('progressPanel'),
  progressLabel: $('progressLabel'),
  progressPercent: $('progressPercent'),
  progressBar: $('progressBar'),
  canvasObject: $('canvasObject'),
  canvasCloak: $('canvasCloak'),
  reportCanvas: $('reportCanvas'),
  downloadReport: $('downloadReport'),
  presetFast: $('presetFast'),
  presetQuality: $('presetQuality'),
  animationSpeed: $('animationSpeed'),
  animationSpeedOut: $('animationSpeedOut'),
};

const inputIds = ['nx', 'ny', 'rHidden', 'rCloak', 'cloakStrength', 'lossBg', 'wavelength', 'beamWidth'];

const outputPairs = [
  ['cloakStrength', 'cloakStrengthOut', 2],
  ['lossBg', 'lossBgOut', 2],
  ['wavelength', 'wavelengthOut', 2],
  ['animationSpeed', 'animationSpeedOut', 2],
];

function syncOutputs() {
  for (const [inputId, outputId, digits] of outputPairs) {
    const input = $(inputId);
    const output = $(outputId);
    if (!input || !output) continue;
    output.value = Number(input.value).toFixed(digits);
  }
  state.animationSpeed = Number(els.animationSpeed?.value ?? state.animationSpeed);
}

function bindOutputs() {
  for (const [inputId] of outputPairs) {
    const input = $(inputId);
    if (input) input.addEventListener('input', syncOutputs);
  }
  syncOutputs();
}

function applyPreset(values) {
  for (const [id, value] of Object.entries(values)) {
    const input = $(id);
    if (input) input.value = value;
  }
  syncOutputs();
}

function setStatus(kind, title, text) {
  els.statusTitle.textContent = title;
  els.statusText.textContent = text;
  els.workerDot.classList.toggle('ready', kind === 'ready');
}

function setProgress(percent, label) {
  els.progressPanel.hidden = false;
  els.progressBar.style.width = `${Math.max(0, Math.min(100, percent))}%`;
  els.progressPercent.textContent = `${Math.round(percent)}%`;
  els.progressLabel.textContent = label;
}

function collectParams() {
  const params = Object.fromEntries(inputIds.map(id => [id, Number($(id).value)]));
  if (params.rCloak <= params.rHidden + 3) {
    params.rCloak = params.rHidden + 4;
    $('rCloak').value = params.rCloak;
  }
  if (params.nx < 2 * params.rCloak + 35) {
    params.nx = 2 * params.rCloak + 35;
    $('nx').value = params.nx;
  }
  if (params.ny < 2 * params.rCloak + 16) {
    params.ny = 2 * params.rCloak + 16;
    $('ny').value = params.ny;
  }
  syncOutputs();
  return params;
}

function initWorker() {
  state.worker = new Worker('simulation-worker.js');

  state.worker.onmessage = (event) => {
    const { type, message, percent, result, error } = event.data;

    if (type === 'ready') {
      state.ready = true;
      state.running = false;
      els.runButton.disabled = false;
      els.runButton.textContent = 'Запустить расчёт';
      setStatus('ready', 'Готово', 'Python, NumPy и SciPy загружены');
      setProgress(100, 'Среда готова к расчёту');
      setTimeout(() => { if (!state.running) els.progressPanel.hidden = true; }, 900);
      return;
    }

    if (type === 'progress') {
      setProgress(percent ?? 0, message ?? 'Расчёт…');
      setStatus('busy', 'Расчёт', message ?? 'Выполняется моделирование');
      return;
    }

    if (type === 'result') {
      state.running = false;
      state.result = result;
      state.phase = 0;
      els.runButton.disabled = false;
      els.runButton.textContent = 'Пересчитать';
      els.pauseButton.disabled = false;
      els.resetViewButton.disabled = false;
      els.downloadReport.disabled = false;
      setStatus('ready', 'Готово', `Расчёт завершён: ${result.nx}×${result.ny}`);
      setProgress(100, 'Готово');
      drawReport(result);
      startAnimationLoop();
      setTimeout(() => { if (!state.running) els.progressPanel.hidden = true; }, 1100);
      return;
    }

    if (type === 'error') {
      state.running = false;
      els.runButton.disabled = false;
      els.runButton.textContent = 'Повторить расчёт';
      setStatus('error', 'Ошибка', error || 'Не удалось выполнить расчёт');
      setProgress(0, 'Ошибка расчёта');
      console.error(error);
    }
  };

  state.worker.onerror = (event) => {
    state.running = false;
    setStatus('error', 'Ошибка Web Worker', event.message);
    els.runButton.disabled = false;
    els.runButton.textContent = 'Повторить';
  };
}

function runSimulation() {
  if (!state.ready || state.running) return;
  state.running = true;
  els.runButton.disabled = true;
  els.runButton.textContent = 'Считаем…';
  els.pauseButton.disabled = true;
  els.downloadReport.disabled = true;
  setProgress(5, 'Передаём параметры в Python');
  state.worker.postMessage({ type: 'run', params: collectParams() });
}

function seismicColor(value, limit) {
  const v = Math.max(-1, Math.min(1, value / (limit || 1)));
  if (v < 0) {
    const t = v + 1;
    const r = Math.round(255 * t);
    const g = Math.round(255 * t);
    const b = 255;
    return [r, g, b, 255];
  }
  const t = 1 - v;
  const r = 255;
  const g = Math.round(255 * t);
  const b = Math.round(255 * t);
  return [r, g, b, 255];
}

function aspectFitRect(x, y, w, h, dataW, dataH) {
  const scale = Math.min(w / dataW, h / dataH);
  const drawW = dataW * scale;
  const drawH = dataH * scale;
  return {
    x: x + (w - drawW) / 2,
    y: y + (h - drawH) / 2,
    w: drawW,
    h: drawH,
    scale,
  };
}

function drawHeatmapImage(ctx, data, nx, ny, limit, rect) {
  const image = ctx.createImageData(nx, ny);
  for (let y = 0; y < ny; y++) {
    for (let x = 0; x < nx; x++) {
      const sourceIndex = x * ny + y;
      const targetIndex = ((ny - 1 - y) * nx + x) * 4;
      const [r, g, b, a] = seismicColor(data[sourceIndex], limit);
      image.data[targetIndex] = r;
      image.data[targetIndex + 1] = g;
      image.data[targetIndex + 2] = b;
      image.data[targetIndex + 3] = a;
    }
  }

  const offscreen = document.createElement('canvas');
  offscreen.width = nx;
  offscreen.height = ny;
  offscreen.getContext('2d').putImageData(image, 0, 0);
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(offscreen, rect.x, rect.y, rect.w, rect.h);
}

function drawHeatmap(canvas, data, nx, ny, options = {}) {
  const ctx = canvas.getContext('2d');
  const limit = options.limit ?? Math.max(1e-9, ...data.map(v => Math.abs(v)));
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  const padding = options.padding ?? 34;
  const available = {
    x: padding,
    y: padding,
    w: canvas.width - 2 * padding,
    h: canvas.height - 2 * padding,
  };
  const rect = aspectFitRect(available.x, available.y, available.w, available.h, nx, ny);
  drawHeatmapImage(ctx, data, nx, ny, limit, rect);

  if (options.geometry) drawGeometry(ctx, rect, options.geometry, nx, ny, options.shellColor || 'rgba(255,255,255,0.88)');
  if (options.title) drawCanvasTitle(ctx, options.title, canvas.width / 2, 20);
  if (options.label) drawSmallLabel(ctx, options.label, rect.x + 10, rect.y + rect.h - 12);
}

function gridToCanvas(rect, nx, ny, gx, gy) {
  // Координаты gx, gy считаются в ячейках расчётной сетки.
  // y инвертируется, потому что Canvas растёт вниз, а origin='lower' — вверх.
  return {
    x: rect.x + (gx + 0.5) * rect.scale,
    y: rect.y + (ny - gy - 0.5) * rect.scale,
  };
}

function drawGeometry(ctx, rect, geometry, nx, ny, shellColor) {
  const center = gridToCanvas(rect, nx, ny, geometry.cx, geometry.cy);
  const rHidden = geometry.rHidden * rect.scale;
  const rCloak = geometry.rCloak * rect.scale;

  ctx.save();
  ctx.lineWidth = 2;
  ctx.strokeStyle = 'rgba(0,0,0,0.9)';
  ctx.beginPath();
  ctx.arc(center.x, center.y, rHidden, 0, Math.PI * 2);
  ctx.stroke();
  ctx.strokeStyle = shellColor;
  ctx.setLineDash([7, 5]);
  ctx.beginPath();
  ctx.arc(center.x, center.y, rCloak, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();
}

function drawCanvasTitle(ctx, text, x, y) {
  ctx.save();
  ctx.fillStyle = '#111827';
  ctx.font = '700 17px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, x, y);
  ctx.restore();
}

function drawSmallLabel(ctx, text, x, y) {
  ctx.save();
  ctx.font = '700 13px system-ui, sans-serif';
  const metrics = ctx.measureText(text);
  ctx.fillStyle = 'rgba(255,255,255,0.86)';
  ctx.fillRect(x - 6, y - 20, metrics.width + 12, 28);
  ctx.fillStyle = '#111827';
  ctx.fillText(text, x, y);
  ctx.restore();
}

function animateField(canvas, re, im, result, title) {
  const data = new Array(re.length);
  const cos = Math.cos(state.phase);
  const sin = Math.sin(state.phase);
  for (let i = 0; i < re.length; i++) {
    data[i] = re[i] * cos + im[i] * sin;
  }
  drawHeatmap(canvas, data, result.nx, result.ny, {
    limit: result.animLimit,
    title,
    geometry: result.geometry,
    label: 'Re(E), seismic',
  });
}

function startAnimationLoop() {
  cancelAnimationFrame(state.raf);
  const tick = () => {
    if (state.result) {
      if (!state.paused) state.phase = (state.phase + state.animationSpeed) % (Math.PI * 2);
      animateField(els.canvasObject, state.result.objectRe, state.result.objectIm, state.result, 'Без оболочки');
      animateField(els.canvasCloak, state.result.cloakRe, state.result.cloakIm, state.result, 'С оболочкой');
    }
    state.raf = requestAnimationFrame(tick);
  };
  tick();
}

function drawReport(result) {
  const canvas = els.reportCanvas;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  const panelW = canvas.width / 2;
  const panelH = canvas.height / 2;

  drawReportHeatmap(ctx, result.nDeviation, result.nx, result.ny, 0, 0, panelW, panelH, '1) Среда: n(x,y) − 1', 0.45, result.geometry);
  drawReportHeatmap(ctx, result.devObject, result.nx, result.ny, panelW, 0, panelW, panelH, '2) Без оболочки: |E| − |E₀|', result.devLimit, result.geometry, 'синий = тень');
  drawReportHeatmap(ctx, result.devCloak, result.nx, result.ny, 0, panelH, panelW, panelH, '3) С оболочкой: |E| − |E₀|', result.devLimit, result.geometry, 'тень слабее');
  drawProfilePlot(ctx, result, panelW, panelH, panelW, panelH);
}

function drawReportHeatmap(ctx, data, nx, ny, x0, y0, w, h, title, limit, geometry, label = '') {
  ctx.save();
  ctx.fillStyle = '#f8fafc';
  ctx.fillRect(x0 + 8, y0 + 8, w - 16, h - 16);
  ctx.strokeStyle = '#d9dee7';
  ctx.strokeRect(x0 + 8, y0 + 8, w - 16, h - 16);
  ctx.fillStyle = '#111827';
  ctx.font = '700 21px system-ui, sans-serif';
  ctx.fillText(title, x0 + 26, y0 + 38);

  const area = {
    x: x0 + 36,
    y: y0 + 58,
    w: w - 72,
    h: h - 92,
  };
  const rect = aspectFitRect(area.x, area.y, area.w, area.h, nx, ny);
  drawHeatmapImage(ctx, data, nx, ny, limit, rect);
  drawGeometry(ctx, rect, geometry, nx, ny, 'rgba(255,255,255,0.92)');

  if (label) {
    ctx.fillStyle = 'rgba(255,255,255,0.86)';
    ctx.fillRect(rect.x + 10, rect.y + rect.h - 34, 150, 25);
    ctx.fillStyle = '#111827';
    ctx.font = '700 14px system-ui, sans-serif';
    ctx.fillText(label, rect.x + 18, rect.y + rect.h - 16);
  }
  ctx.restore();
}


function metricText(result) {
  const objectValue = Number(result.rmsObject);
  const cloakValue = Number(result.rmsCloak);

  if (!Number.isFinite(objectValue) || objectValue <= 1e-12) {
    return 'RMS-искажение: недостаточно данных для сравнения';
  }

  const change = 100 * (cloakValue / objectValue - 1);

  if (change <= 0) {
    return `RMS-искажение: ${objectValue.toFixed(4)} → ${cloakValue.toFixed(4)}, улучшение ≈ ${Math.abs(change).toFixed(0)}%`;
  }

  return `RMS-искажение: ${objectValue.toFixed(4)} → ${cloakValue.toFixed(4)}, ухудшение ≈ ${change.toFixed(0)}%`;
}

function drawProfilePlot(ctx, result, x0, y0, w, h) {
  ctx.save();
  ctx.fillStyle = '#f8fafc';
  ctx.fillRect(x0 + 8, y0 + 8, w - 16, h - 16);
  ctx.strokeStyle = '#d9dee7';
  ctx.strokeRect(x0 + 8, y0 + 8, w - 16, h - 16);
  ctx.fillStyle = '#111827';
  ctx.font = '700 21px system-ui, sans-serif';
  ctx.fillText('4) Профиль амплитуды за объектом', x0 + 26, y0 + 38);
  ctx.font = '15px system-ui, sans-serif';
  ctx.fillStyle = '#5b6472';
  ctx.fillText(metricText(result), x0 + 26, y0 + 64);

  const plotX = x0 + 54;
  const plotY = y0 + 92;
  const plotW = w - 95;
  const plotH = h - 140;

  ctx.strokeStyle = '#cbd5e1';
  ctx.lineWidth = 1;
  ctx.strokeRect(plotX, plotY, plotW, plotH);

  const maxY = Math.max(...result.profileEmpty, ...result.profileObject, ...result.profileCloak) * 1.08;
  const n = result.profileEmpty.length;

  const mapX = (i) => plotX + (i / (n - 1)) * plotW;
  const mapY = (v) => plotY + plotH - (v / maxY) * plotH;

  ctx.fillStyle = 'rgba(148,163,184,0.25)';
  const g = result.geometry;
  const spanX1 = mapX(Math.max(0, g.cy - g.rHidden));
  const spanX2 = mapX(Math.min(n - 1, g.cy + g.rHidden));
  ctx.fillRect(spanX1, plotY, spanX2 - spanX1, plotH);

  drawLine(ctx, result.profileEmpty, mapX, mapY, '#9ca3af', 2);
  drawLine(ctx, result.profileObject, mapX, mapY, '#fb923c', 2);
  drawLine(ctx, result.profileCloak, mapX, mapY, '#22c55e', 2);

  const legend = [
    ['#9ca3af', 'пустая среда'],
    ['#fb923c', 'только объект'],
    ['#22c55e', 'объект + оболочка'],
  ];
  let lx = plotX + 12;
  const ly = plotY + 18;
  ctx.font = '14px system-ui, sans-serif';
  for (const [color, text] of legend) {
    ctx.fillStyle = color;
    ctx.fillRect(lx, ly - 9, 22, 4);
    ctx.fillStyle = '#111827';
    ctx.fillText(text, lx + 30, ly);
    lx += 160;
  }

  ctx.fillStyle = '#5b6472';
  ctx.font = '13px system-ui, sans-serif';
  ctx.fillText('Y', plotX + plotW - 8, plotY + plotH + 28);
  ctx.save();
  ctx.translate(plotX - 34, plotY + 20);
  ctx.rotate(-Math.PI / 2);
  ctx.fillText('|E|', 0, 0);
  ctx.restore();

  ctx.restore();
}

function drawLine(ctx, arr, mapX, mapY, color, width) {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.beginPath();
  arr.forEach((v, i) => {
    const x = mapX(i);
    const y = mapY(v);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.stroke();
  ctx.restore();
}

function downloadReport() {
  const a = document.createElement('a');
  a.href = els.reportCanvas.toDataURL('image/png');
  a.download = 'cloaking_report.png';
  a.click();
}

els.runButton.addEventListener('click', runSimulation);
els.pauseButton.addEventListener('click', () => {
  state.paused = !state.paused;
  els.pauseButton.textContent = state.paused ? 'Продолжить' : 'Пауза';
});
els.resetViewButton.addEventListener('click', () => { state.phase = 0; });
els.downloadReport.addEventListener('click', downloadReport);

els.presetFast.addEventListener('click', () => applyPreset({
  nx: 80, ny: 55, rHidden: 6, rCloak: 15,
  cloakStrength: 0.35, lossBg: 0.08, wavelength: 1.5, beamWidth: 14,
  animationSpeed: 0.03,
}));
els.presetQuality.addEventListener('click', () => applyPreset({
  nx: 130, ny: 90, rHidden: 9, rCloak: 24,
  cloakStrength: 0.40, lossBg: 0.07, wavelength: 1.5, beamWidth: 20,
  animationSpeed: 0.025,
}));

bindOutputs();
initWorker();
