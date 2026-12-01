/**
 * app.js - Controlador Principal Web Bluetooth (BLE) + CSV + Gráficas + Mapa de Calor
 * Funciona en Laptop (Chrome/Edge) y Celular (Android Chrome / iOS Bluefy)
 * Proyecto: Robot Antropomorfo Unitree G1 - Ingeniería Biomédica
 */

(() => {
  // UUIDs Nordic UART Service (coinciden con esp32_fsr_ble.ino)
  const BLE_SERVICE_UUID = '6e400001-b5a3-f393-e0a9-e50e24dcca9e';
  const BLE_CHAR_RX_UUID = '6e400002-b5a3-f393-e0a9-e50e24dcca9e';
  const BLE_CHAR_TX_UUID = '6e400003-b5a3-f393-e0a9-e50e24dcca9e';

  const DEFAULT_MAX_ADC = 4095;

  // Estado global
  const state = {
    bleDevice: null,
    bleServer: null,
    txChar: null,
    rxChar: null,
    isConnected: false,
    isDemo: false,
    demoInterval: null,
    demoStartTime: 0,
    rxTextBuffer: '',

    // Medición de frecuencia en vivo
    hzCounter: 0,
    hzLastTick: performance.now(),

    // Captura de datos
    isRecording: false,
    recordStartPerf: 0,
    recordTimerInterval: null,
    capturedRows: [], // [{ t, s9, s11, s13 }]

    // Dataset CSV listo para analizar (capturado o cargado desde archivo)
    activeDataset: null, // { filename, maxAdc, rows: [{ t, s9, s11, s13 }] }

    // Visualizaciones
    chartInstance: null,
    heatmap: null,
    heatmapMode: 'peak',
    playbackTimer: null,
    playbackIdx: 0
  };

  // Referencias DOM
  const el = {
    bleWarning: document.getElementById('bleWarning'),
    bleWarningText: document.getElementById('bleWarningText'),
    statusDot: document.getElementById('statusDot'),
    statusText: document.getElementById('statusText'),
    rateChip: document.getElementById('rateChip'),

    btnConnectBLE: document.getElementById('btnConnectBLE'),
    btnDisconnectBLE: document.getElementById('btnDisconnectBLE'),
    btnDemoMode: document.getElementById('btnDemoMode'),

    liveS9: document.getElementById('liveS9'),
    liveS11: document.getElementById('liveS11'),
    liveS13: document.getElementById('liveS13'),
    barLiveS9: document.getElementById('barLiveS9'),
    barLiveS11: document.getElementById('barLiveS11'),
    barLiveS13: document.getElementById('barLiveS13'),

    btnStartCapture: document.getElementById('btnStartCapture'),
    btnStopCapture: document.getElementById('btnStopCapture'),
    recordingBanner: document.getElementById('recordingBanner'),
    recTimer: document.getElementById('recTimer'),
    recSamples: document.getElementById('recSamples'),

    csvBar: document.querySelector('.csv-bar'),
    csvStatusText: document.getElementById('csvStatusText'),
    btnDownloadCsvAgain: document.getElementById('btnDownloadCsvAgain'),
    csvFileInput: document.getElementById('csvFileInput'),

    btnGenChart: document.getElementById('btnGenChart'),
    btnGenHeatmap: document.getElementById('btnGenHeatmap'),

    chartSection: document.getElementById('chartSection'),
    chartSubtitle: document.getElementById('chartSubtitle'),
    chkButterworth: document.getElementById('chkButterworth'),
    btnExportChart: document.getElementById('btnExportChart'),
    statPeakS9: document.getElementById('statPeakS9'),
    statMetaS9: document.getElementById('statMetaS9'),
    statPeakS11: document.getElementById('statPeakS11'),
    statMetaS11: document.getElementById('statMetaS11'),
    statPeakS13: document.getElementById('statPeakS13'),
    statMetaS13: document.getElementById('statMetaS13'),
    statDuration: document.getElementById('statDuration'),
    statMetaTotal: document.getElementById('statMetaTotal'),

    heatmapSection: document.getElementById('heatmapSection'),
    heatmapSubtitle: document.getElementById('heatmapSubtitle'),
    btnExportHeatmap: document.getElementById('btnExportHeatmap'),
    modeTabs: document.querySelectorAll('.mode-tab'),
    playbackBar: document.getElementById('playbackBar'),
    btnPlayPause: document.getElementById('btnPlayPause'),
    timeSlider: document.getElementById('timeSlider'),
    playbackTimeLabel: document.getElementById('playbackTimeLabel'),

    hmValS9: document.getElementById('hmValS9'),
    hmPctS9: document.getElementById('hmPctS9'),
    hmValS11: document.getElementById('hmValS11'),
    hmPctS11: document.getElementById('hmPctS11'),
    hmValS13: document.getElementById('hmValS13'),
    hmPctS13: document.getElementById('hmPctS13'),
    hmCopValue: document.getElementById('hmCopValue'),
    hmCopNote: document.getElementById('hmCopNote'),
    thermalTicks: document.getElementById('thermalTicks'),

    btnHelp: document.getElementById('btnHelp'),
    btnCloseHelp: document.getElementById('btnCloseHelp'),
    helpModal: document.getElementById('helpModal'),
    toast: document.getElementById('toast')
  };

  // ======================================================
  // UTILIDADES
  // ======================================================
  let toastTimeout = null;
  function showToast(msg, durationMs = 3200) {
    el.toast.textContent = msg;
    el.toast.classList.remove('hidden');
    clearTimeout(toastTimeout);
    toastTimeout = setTimeout(() => el.toast.classList.add('hidden'), durationMs);
  }

  function formatTimestampFilename() {
    const d = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    return `Presion_plantar_${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}.csv`;
  }

  function formatElapsed(ms) {
    const totalSec = ms / 1000;
    const min = Math.floor(totalSec / 60);
    const sec = (totalSec % 60).toFixed(1).padStart(4, '0');
    return `${String(min).padStart(2, '0')}:${sec}`;
  }

  function checkWebBluetoothSupport() {
    const isSecure = window.isSecureContext || location.hostname === 'localhost' || location.hostname === '127.0.0.1';
    if (!navigator.bluetooth) {
      el.bleWarning.classList.remove('hidden');
      if (!isSecure) {
        el.bleWarningText.innerHTML =
          'El navegador bloquea Bluetooth en conexiones HTTP no seguras. En <strong>laptop</strong> ábrelo en <code>http://localhost:8000</code>, y en <strong>celular</strong> ábrelo mediante <strong>HTTPS</strong> (GitHub Pages / Netlify o el servidor HTTPS local).';
      }
      return false;
    }
    return true;
  }

  // ======================================================
  // 1. CONEXIÓN WEB BLUETOOTH (BLE) Y MODO DEMO
  // ======================================================
  async function connectBluetooth() {
    if (!checkWebBluetoothSupport()) {
      showToast('Web Bluetooth no disponible en este navegador. Revisa el aviso superior.');
      return;
    }

    if (state.isDemo) stopDemoMode();

    try {
      el.statusText.textContent = 'Buscando ESP32...';
      el.btnConnectBLE.disabled = true;

      const device = await navigator.bluetooth.requestDevice({
        filters: [
          { namePrefix: 'ESP32' },
          { services: [BLE_SERVICE_UUID] }
        ],
        optionalServices: [BLE_SERVICE_UUID]
      });

      state.bleDevice = device;
      device.addEventListener('gattserverdisconnected', onBleDisconnected);

      el.statusText.textContent = 'Conectando...';
      const server = await device.gatt.connect();
      state.bleServer = server;

      const service = await server.getPrimaryService(BLE_SERVICE_UUID);
      const txChar = await service.getCharacteristic(BLE_CHAR_TX_UUID);
      state.txChar = txChar;

      try {
        state.rxChar = await service.getCharacteristic(BLE_CHAR_RX_UUID);
      } catch {
        state.rxChar = null;
      }

      await txChar.startNotifications();
      txChar.addEventListener('characteristicvaluechanged', onBleNotification);

      state.isConnected = true;
      state.isDemo = false;
      state.rxTextBuffer = '';
      updateConnectionUI();
      showToast(`Conectado a ${device.name || 'ESP32_PresionPlantar'}`);
    } catch (err) {
      console.error('Error BLE:', err);
      if (err && err.name !== 'NotFoundError') {
        showToast(`Error Bluetooth: ${err.message || err}`);
      }
      updateConnectionUI();
    } finally {
      el.btnConnectBLE.disabled = false;
    }
  }

  function disconnectBluetooth() {
    if (state.isRecording) {
      stopCapture(false);
    }
    if (state.isDemo) {
      stopDemoMode();
      return;
    }
    if (state.bleDevice && state.bleDevice.gatt && state.bleDevice.gatt.connected) {
      state.bleDevice.gatt.disconnect();
    }
    onBleDisconnected();
  }

  function onBleDisconnected() {
    if (state.isRecording) {
      stopCapture(true);
    }
    state.isConnected = false;
    state.txChar = null;
    state.rxChar = null;
    state.bleServer = null;
    el.rateChip.textContent = '0 Hz';
    updateConnectionUI();
    showToast('ESP32 desconectado');
  }

  const textDecoder = new TextDecoder('utf-8');
  function onBleNotification(event) {
    const raw = textDecoder.decode(event.target.value).trim();
    if (!raw) return;

    // Cada notificación BLE del firmware envía una línea completa "t,s9,s11,s13",
    // pero también soportamos tramas con saltos de línea múltiples por robustez.
    const lines = raw.split(/\r?\n/);
    for (const line of lines) {
      parseIncomingSample(line.trim());
    }
  }

  function parseIncomingSample(line) {
    if (!line || /[a-zA-Z]/.test(line)) return;
    const parts = line.replace(/;/g, ',').split(',');
    if (parts.length < 4) return;

    const t = parseFloat(parts[0]);
    const s9 = parseInt(parts[1], 10);
    const s11 = parseInt(parts[2], 10);
    const s13 = parseInt(parts[3], 10);

    if ([t, s9, s11, s13].some((v) => Number.isNaN(v))) return;
    handleLiveSample(t, s9, s11, s13);
  }

  function handleLiveSample(tEsp32Ms, s9, s11, s13) {
    // Calcular Hz en vivo
    state.hzCounter++;
    const now = performance.now();
    if (now - state.hzLastTick >= 1000) {
      el.rateChip.textContent = `${state.hzCounter} Hz`;
      state.hzCounter = 0;
      state.hzLastTick = now;
    }

    // Actualizar tarjetas ADC en vivo
    el.liveS9.textContent = s9;
    el.liveS11.textContent = s11;
    el.liveS13.textContent = s13;

    el.barLiveS9.style.width = `${Math.min(100, (s9 / DEFAULT_MAX_ADC) * 100).toFixed(1)}%`;
    el.barLiveS11.style.width = `${Math.min(100, (s11 / DEFAULT_MAX_ADC) * 100).toFixed(1)}%`;
    el.barLiveS13.style.width = `${Math.min(100, (s13 / DEFAULT_MAX_ADC) * 100).toFixed(1)}%`;

    // Si la captura está activa, almacenar muestra
    if (state.isRecording) {
      const relMs = Number((now - state.recordStartPerf).toFixed(1));
      state.capturedRows.push({ t: relMs, s9, s11, s13 });
      el.recSamples.textContent = state.capturedRows.length;
    }
  }

  // Modo Demo (simula pisadas realistas del Unitree G1 a 50 Hz)
  function toggleDemoMode() {
    if (state.isDemo) {
      stopDemoMode();
      return;
    }
    if (state.isConnected) disconnectBluetooth();

    state.isDemo = true;
    state.isConnected = true;
    state.demoStartTime = performance.now();
    updateConnectionUI();
    showToast('Modo Demo activo: simulando pisadas del Unitree G1 a 50 Hz');

    state.demoInterval = setInterval(() => {
      const elapsed = performance.now() - state.demoStartTime;
      const period = 1200; // 1.2 s por paso
      const phase = (elapsed % period) / period;
      const noise = (amp) => (Math.random() - 0.5) * 2 * amp;

      let s9 = 0, s11 = 0, s13 = 0;
      if (phase < 0.65) {
        // Talón: contacto inicial (0 - 38%)
        if (phase < 0.38) {
          s13 = 3450 * Math.sin((phase / 0.38) * Math.PI) + noise(90);
        } else {
          s13 = 600 * Math.exp(-(phase - 0.38) * 14) + noise(40);
        }
        // Mediopié: apoyo medio (15% - 52%)
        if (phase > 0.14 && phase < 0.52) {
          s11 = 1950 * Math.sin(((phase - 0.14) / 0.38) * Math.PI) + noise(70);
        }
        // Antepié: apoyo terminal y despegue (22% - 65%)
        if (phase > 0.22 && phase < 0.65) {
          s9 = 3780 * Math.sin(((phase - 0.22) / 0.43) * Math.PI) + noise(95);
        }
      } else {
        s9 = Math.max(0, noise(18));
        s11 = Math.max(0, noise(15));
        s13 = Math.max(0, noise(18));
      }

      handleLiveSample(
        elapsed,
        Math.round(Math.max(0, Math.min(4095, s9))),
        Math.round(Math.max(0, Math.min(4095, s11))),
        Math.round(Math.max(0, Math.min(4095, s13)))
      );
    }, 20);
  }

  function stopDemoMode() {
    if (state.isRecording) stopCapture(true);
    clearInterval(state.demoInterval);
    state.demoInterval = null;
    state.isDemo = false;
    state.isConnected = false;
    el.rateChip.textContent = '0 Hz';
    updateConnectionUI();
  }

  function updateConnectionUI() {
    if (state.isRecording) {
      el.statusDot.className = 'status-dot recording';
      el.statusText.textContent = 'Capturando datos...';
    } else if (state.isDemo) {
      el.statusDot.className = 'status-dot demo';
      el.statusText.textContent = 'Modo Demo (50 Hz)';
    } else if (state.isConnected) {
      el.statusDot.className = 'status-dot connected';
      el.statusText.textContent = `Conectado: ${state.bleDevice?.name || 'ESP32'}`;
    } else {
      el.statusDot.className = 'status-dot';
      el.statusText.textContent = 'Desconectado';
    }

    const active = state.isConnected || state.isDemo;
    el.btnConnectBLE.classList.toggle('hidden', state.isConnected && !state.isDemo);
    el.btnDisconnectBLE.classList.toggle('hidden', !(state.isConnected && !state.isDemo));
    el.btnDemoMode.textContent = state.isDemo ? 'Detener Demo' : 'Probar sin ESP32 (Demo)';

    el.btnStartCapture.disabled = !active || state.isRecording;
    el.btnStopCapture.disabled = !state.isRecording;
  }

  // ======================================================
  // 2. CAPTURA DE DATOS Y GENERACIÓN AUTOMÁTICA DE CSV
  // ======================================================
  async function startCapture() {
    if (!state.isConnected && !state.isDemo) {
      showToast('Primero conecta el ESP32 por Bluetooth.');
      return;
    }

    state.capturedRows = [];
    state.isRecording = true;
    state.recordStartPerf = performance.now();

    // Enviar comando 'R' al ESP32 para sincronizar su contador de tiempo
    if (state.rxChar) {
      try {
        await state.rxChar.writeValueWithoutResponse(new TextEncoder().encode('R'));
      } catch {
        // Opcional, no bloquea la captura
      }
    }

    el.recSamples.textContent = '0';
    el.recTimer.textContent = '00:00.0';
    el.recordingBanner.classList.remove('hidden');

    clearInterval(state.recordTimerInterval);
    state.recordTimerInterval = setInterval(() => {
      el.recTimer.textContent = formatElapsed(performance.now() - state.recordStartPerf);
    }, 100);

    updateConnectionUI();
    showToast('Captura iniciada. Pulsa "Detener y guardar CSV" al finalizar.');
  }

  function stopCapture(autoDownload = true) {
    if (!state.isRecording) return;

    state.isRecording = false;
    clearInterval(state.recordTimerInterval);
    el.recordingBanner.classList.add('hidden');
    updateConnectionUI();

    if (state.capturedRows.length === 0) {
      showToast('No se recibieron muestras durante la captura.');
      return;
    }

    const filename = formatTimestampFilename();
    const dataset = {
      filename,
      maxAdc: DEFAULT_MAX_ADC,
      rows: state.capturedRows.slice()
    };

    setActiveDataset(dataset);

    if (autoDownload) {
      downloadDatasetAsCsv(dataset);
      showToast(`CSV guardado: ${filename} (${dataset.rows.length} muestras)`);
    }
  }

  function buildCsvText(dataset) {
    const lines = ['Tiempo_ms,S9_Antepie,S11_Mediopie,S13_Talon'];
    for (const r of dataset.rows) {
      lines.push(`${r.t},${r.s9},${r.s11},${r.s13}`);
    }
    return lines.join('\r\n') + '\r\n';
  }

  function downloadDatasetAsCsv(dataset) {
    const csvContent = buildCsvText(dataset);
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = dataset.filename || formatTimestampFilename();
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function setActiveDataset(dataset) {
    stopPlayback();
    state.activeDataset = dataset;

    const n = dataset.rows.length;
    const durS = n > 1 ? ((dataset.rows[n - 1].t - dataset.rows[0].t) / 1000).toFixed(2) : '0.00';

    el.csvBar.classList.add('ready');
    el.csvStatusText.innerHTML = `<strong>${dataset.filename}</strong> · ${n} muestras (${durS} s) — Listo para graficar`;
    el.btnDownloadCsvAgain.classList.remove('hidden');

    el.btnGenChart.disabled = false;
    el.btnGenHeatmap.disabled = false;
  }

  // Cargar un archivo CSV existente (compatible con recibir_fsr.py, esp32_fsr_ble y base pisadas.csv)
  function handleCsvFileUpload(event) {
    const file = event.target.files[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = (e) => {
      try {
        const parsed = parseCsvContent(e.target.result, file.name);
        if (!parsed || parsed.rows.length === 0) {
          showToast('El CSV no contiene filas numéricas válidas.');
          return;
        }
        setActiveDataset(parsed);
        showToast(`CSV cargado: ${file.name} (${parsed.rows.length} muestras)`);
      } catch (err) {
        console.error(err);
        showToast(`Error leyendo CSV: ${err.message}`);
      }
    };
    reader.readAsText(file, 'utf-8');
    event.target.value = '';
  }

  function parseCsvContent(text, filename) {
    const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    if (lines.length < 2) return null;

    const sep = lines[0].includes(';') ? ';' : ',';
    const headers = lines[0].split(sep).map((h) => h.trim().toLowerCase());

    let idxT = -1, idxS9 = -1, idxS11 = -1, idxS13 = -1;

    // Buscar columnas por nombre si hay encabezados
    headers.forEach((h, i) => {
      if (idxT === -1 && (h.includes('tiempo') || h.includes('time'))) idxT = i;
      if (idxS9 === -1 && (h === 's9' || h.includes('s9') || h.includes('antepie'))) idxS9 = i;
      if (idxS11 === -1 && (h === 's11' || h === 's10' || h.includes('s11') || h.includes('mediopie'))) idxS11 = i;
      if (idxS13 === -1 && (h === 's13' || h === 's14' || h.includes('s13') || h.includes('talon'))) idxS13 = i;
    });

    const hasHeader = headers.some((h) => /[a-zA-Z]/.test(h));
    const startIdx = hasHeader ? 1 : 0;

    // Fallback posicional estándar: col0=Tiempo, col1=Antepié, col2=Mediopié, col3=Talón
    if (idxS9 === -1 || idxS11 === -1 || idxS13 === -1) {
      const sampleCols = lines[startIdx].split(sep);
      if (sampleCols.length >= 4) {
        idxT = 0; idxS9 = 1; idxS11 = 2; idxS13 = 3;
      } else if (sampleCols.length === 3) {
        idxT = -1; idxS9 = 0; idxS11 = 1; idxS13 = 2;
      } else {
        throw new Error('Se esperaban al menos 3 o 4 columnas.');
      }
    }

    const rows = [];
    let maxVal = 0;
    let firstT = null;

    for (let i = startIdx; i < lines.length; i++) {
      const cols = lines[i].split(sep);
      const s9 = parseFloat(cols[idxS9]);
      const s11 = parseFloat(cols[idxS11]);
      const s13 = parseFloat(cols[idxS13]);
      if ([s9, s11, s13].some((v) => Number.isNaN(v))) continue;

      let t = idxT >= 0 ? parseFloat(cols[idxT]) : rows.length * 20;
      if (Number.isNaN(t)) t = rows.length * 20;
      if (firstT === null) firstT = t;

      const relT = Number((t - firstT).toFixed(2));
      rows.push({ t: relT, s9: Math.round(s9), s11: Math.round(s11), s13: Math.round(s13) });
      maxVal = Math.max(maxVal, s9, s11, s13);
    }

    // Si ningún valor supera 1023 y el nombre viene de dataset 10-bit, escalar a 1023; si no, 4095 (ESP32 12-bit)
    const isLikely10Bit = maxVal <= 1023 && (filename.toLowerCase().includes('base') || headers.includes('clasificacion'));
    return {
      filename,
      maxAdc: isLikely10Bit ? 1023 : 4095,
      rows
    };
  }

  // ======================================================
  // FILTRO BUTTERWORTH PASABAJO 2.º ORDEN (fc = 10 Hz, fase cero)
  // ======================================================
  function butterworthLowPassZeroPhase(signal, fs, fc = 10) {
    if (!signal || signal.length < 8) return signal.slice();
    const safeFs = Math.max(fc * 2.5, fs);
    const ita = 1.0 / Math.tan((Math.PI * fc) / safeFs);
    const q = Math.SQRT2;
    const b0 = 1.0 / (1.0 + q * ita + ita * ita);
    const b1 = 2.0 * b0;
    const b2 = b0;
    const a1 = 2.0 * (ita * ita - 1.0) * b0;
    const a2 = -(1.0 - q * ita + ita * ita) * b0;

    const runFilter = (arr) => {
      const out = new Array(arr.length);
      out[0] = arr[0];
      out[1] = arr[1];
      for (let i = 2; i < arr.length; i++) {
        out[i] = b0 * arr[i] + b1 * arr[i - 1] + b2 * arr[i - 2] + a1 * out[i - 1] + a2 * out[i - 2];
      }
      return out;
    };

    const fwd = runFilter(signal);
    const rev = runFilter(fwd.slice().reverse()).reverse();
    return rev.map((v) => Math.max(0, Math.round(v)));
  }

  function estimateSamplingRate(rows) {
    if (rows.length < 2) return 50;
    const dtMs = (rows[rows.length - 1].t - rows[0].t) / (rows.length - 1);
    if (dtMs <= 0) return 50;
    return Math.min(500, Math.max(5, 1000 / dtMs));
  }

  // ======================================================
  // 3. BOTÓN 1: GENERAR GRÁFICA DE CURVAS PRESIÓN - TIEMPO
  // ======================================================
  function generatePressureChart() {
    if (!state.activeDataset || state.activeDataset.rows.length === 0) {
      showToast('Primero captura o carga un archivo CSV.');
      return;
    }

    el.chartSection.classList.remove('hidden');
    const ds = state.activeDataset;
    const rows = ds.rows;
    const fs = estimateSamplingRate(rows);
    const applyFilter = el.chkButterworth.checked;

    let s9Arr = rows.map((r) => r.s9);
    let s11Arr = rows.map((r) => r.s11);
    let s13Arr = rows.map((r) => r.s13);

    if (applyFilter) {
      s9Arr = butterworthLowPassZeroPhase(s9Arr, fs, 10);
      s11Arr = butterworthLowPassZeroPhase(s11Arr, fs, 10);
      s13Arr = butterworthLowPassZeroPhase(s13Arr, fs, 10);
    }

    // Estadísticas globales
    const calcStats = (arr) => {
      let max = 0, sum = 0;
      for (const v of arr) {
        if (v > max) max = v;
        sum += v;
      }
      return { max: Math.round(max), avg: Math.round(sum / arr.length), sum };
    };

    const st9 = calcStats(s9Arr);
    const st11 = calcStats(s11Arr);
    const st13 = calcStats(s13Arr);
    const totalSum = st9.sum + st11.sum + st13.sum || 1;
    const durS = rows.length > 1 ? ((rows[rows.length - 1].t - rows[0].t) / 1000).toFixed(2) : '0.00';

    el.statPeakS9.textContent = `Pico: ${st9.max}`;
    el.statMetaS9.textContent = `Prom: ${st9.avg} · Carga: ${((st9.sum / totalSum) * 100).toFixed(1)}%`;

    el.statPeakS11.textContent = `Pico: ${st11.max}`;
    el.statMetaS11.textContent = `Prom: ${st11.avg} · Carga: ${((st11.sum / totalSum) * 100).toFixed(1)}%`;

    el.statPeakS13.textContent = `Pico: ${st13.max}`;
    el.statMetaS13.textContent = `Prom: ${st13.avg} · Carga: ${((st13.sum / totalSum) * 100).toFixed(1)}%`;

    el.statDuration.textContent = `${durS} s`;
    el.statMetaTotal.textContent = `${rows.length} muestras (~${Math.round(fs)} Hz)`;

    el.chartSubtitle.textContent = `${ds.filename} · ${applyFilter ? 'Señal filtrada (Butterworth 2.º orden, 10 Hz)' : 'Señal ADC cruda (0 - ' + ds.maxAdc + ')'}`;

    // Submuestreo suave solo si hay demasiados puntos para mantener fluidez en celular
    const stride = Math.max(1, Math.floor(rows.length / 1500));
    const labels = [];
    const d9 = [], d11 = [], d13 = [];
    for (let i = 0; i < rows.length; i += stride) {
      labels.push((rows[i].t / 1000).toFixed(2));
      d9.push(s9Arr[i]);
      d11.push(s11Arr[i]);
      d13.push(s13Arr[i]);
    }

    const ctx = document.getElementById('pressureChart').getContext('2d');
    if (state.chartInstance) {
      state.chartInstance.destroy();
    }

    // Plugin para fondo blanco al exportar PNG
    const whiteBgPlugin = {
      id: 'whiteBg',
      beforeDraw: (chart) => {
        const c = chart.ctx;
        c.save();
        c.fillStyle = '#ffffff';
        c.fillRect(0, 0, chart.width, chart.height);
        c.restore();
      }
    };

    state.chartInstance = new Chart(ctx, {
      type: 'line',
      data: {
        labels,
        datasets: [
          {
            label: 'Antepié (S9 - Pin 33)',
            data: d9,
            borderColor: '#0891b2',
            backgroundColor: 'rgba(8, 145, 178, 0.10)',
            borderWidth: 2.2,
            pointRadius: 0,
            tension: 0.2,
            fill: true
          },
          {
            label: 'Mediopié (S11 - Pin 34)',
            data: d11,
            borderColor: '#d97706',
            backgroundColor: 'rgba(217, 119, 6, 0.10)',
            borderWidth: 2.2,
            pointRadius: 0,
            tension: 0.2,
            fill: true
          },
          {
            label: 'Talón (S13 - Pin 35)',
            data: d13,
            borderColor: '#2563eb',
            backgroundColor: 'rgba(37, 99, 235, 0.10)',
            borderWidth: 2.2,
            pointRadius: 0,
            tension: 0.2,
            fill: true
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: 'index', intersect: false },
        plugins: {
          legend: {
            position: 'top',
            labels: { usePointStyle: true, boxWidth: 10, font: { size: 12, weight: '600' } }
          },
          tooltip: {
            callbacks: {
              title: (items) => `Tiempo: ${items[0].label} s`,
              label: (item) => `${item.dataset.label}: ${item.formattedValue} ADC`
            }
          }
        },
        scales: {
          x: {
            title: { display: true, text: 'Tiempo (s)', font: { weight: '600' } },
            ticks: { maxTicksLimit: 10 }
          },
          y: {
            title: { display: true, text: `Presión (Valor ADC 0 - ${ds.maxAdc})`, font: { weight: '600' } },
            min: 0,
            suggestedMax: ds.maxAdc
          }
        }
      },
      plugins: [whiteBgPlugin]
    });

    el.chartSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function exportChartPNG() {
    if (!state.chartInstance) return;
    const link = document.createElement('a');
    const base = (state.activeDataset?.filename || 'curvas_presion').replace(/\.csv$/i, '');
    link.download = `Curvas_Presion_Tiempo_${base}.png`;
    link.href = state.chartInstance.toBase64Image('image/png', 1.0);
    link.click();
  }

  // ======================================================
  // 4. BOTÓN 2: GENERAR MAPA DE CALOR EN FORMA DE PIE
  // ======================================================
  function generateFootHeatmap() {
    if (!state.activeDataset || state.activeDataset.rows.length === 0) {
      showToast('Primero captura o carga un archivo CSV.');
      return;
    }

    el.heatmapSection.classList.remove('hidden');

    if (!state.heatmap) {
      state.heatmap = new FootHeatmapRenderer('footHeatmapCanvas');
    }

    const maxAdc = state.activeDataset.maxAdc;
    const ticks = [0, Math.round(maxAdc * 0.25), Math.round(maxAdc * 0.5), Math.round(maxAdc * 0.75), maxAdc];
    el.thermalTicks.innerHTML = ticks.map((v) => `<span>${v}</span>`).join('');

    el.timeSlider.max = Math.max(0, state.activeDataset.rows.length - 1);
    el.timeSlider.value = 0;

    setHeatmapMode(state.heatmapMode || 'peak');
    el.heatmapSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function setHeatmapMode(mode) {
    stopPlayback();
    state.heatmapMode = mode;

    el.modeTabs.forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.mode === mode);
    });

    el.playbackBar.classList.toggle('hidden', mode !== 'playback');

    const ds = state.activeDataset;
    if (!ds || ds.rows.length === 0) return;

    const rows = ds.rows;
    let s9 = 0, s11 = 0, s13 = 0;
    let desc = '';

    if (mode === 'peak') {
      for (const r of rows) {
        if (r.s9 > s9) s9 = r.s9;
        if (r.s11 > s11) s11 = r.s11;
        if (r.s13 > s13) s13 = r.s13;
      }
      desc = `${ds.filename} · Valores pico máximos registrados en cada zona`;
    } else if (mode === 'midstance') {
      // Buscar el instante con mayor carga simultánea (preferencia cuando los 3 sensores tienen señal)
      const thr = ds.maxAdc * 0.05;
      let bestFull = null, bestFullSum = -1;
      let bestAny = rows[0], bestAnySum = -1;

      for (const r of rows) {
        const sum = r.s9 + r.s11 + r.s13;
        if (sum > bestAnySum) { bestAnySum = sum; bestAny = r; }
        if (r.s9 >= thr && r.s11 >= thr && r.s13 >= thr && sum > bestFullSum) {
          bestFullSum = sum;
          bestFull = r;
        }
      }
      const chosen = bestFull || bestAny;
      s9 = chosen.s9; s11 = chosen.s11; s13 = chosen.s13;
      desc = bestFull
        ? `${ds.filename} · Apoyo completo (3 sensores activos en t = ${(chosen.t / 1000).toFixed(2)} s)`
        : `${ds.filename} · Instante de mayor carga combinada (t = ${(chosen.t / 1000).toFixed(2)} s)`;
    } else if (mode === 'average') {
      // Promedio sobre instantes con apoyo activo (>3% del rango)
      const thr = ds.maxAdc * 0.03;
      const activeRows = rows.filter((r) => (r.s9 + r.s11 + r.s13) > thr);
      const list = activeRows.length > 0 ? activeRows : rows;
      s9 = Math.round(list.reduce((a, r) => a + r.s9, 0) / list.length);
      s11 = Math.round(list.reduce((a, r) => a + r.s11, 0) / list.length);
      s13 = Math.round(list.reduce((a, r) => a + r.s13, 0) / list.length);
      desc = `${ds.filename} · Promedio de presión durante fase de apoyo (${list.length} muestras activas)`;
    } else if (mode === 'playback') {
      const idx = Math.min(rows.length - 1, Math.max(0, parseInt(el.timeSlider.value, 10) || 0));
      state.playbackIdx = idx;
      const r = rows[idx];
      s9 = r.s9; s11 = r.s11; s13 = r.s13;
      el.playbackTimeLabel.textContent = `${(r.t / 1000).toFixed(2)} s`;
      desc = `${ds.filename} · Reproducción cuadro a cuadro de la pisada`;
    }

    el.heatmapSubtitle.textContent = desc;
    renderHeatmapFrame(s9, s11, s13, ds.maxAdc);
  }

  function renderHeatmapFrame(s9, s11, s13, maxAdc) {
    if (!state.heatmap) return;
    const res = state.heatmap.render(s9, s11, s13, maxAdc);

    el.hmValS9.textContent = `${res.s9} ADC`;
    el.hmValS11.textContent = `${res.s11} ADC`;
    el.hmValS13.textContent = `${res.s13} ADC`;

    el.hmPctS9.textContent = `${((res.s9 / maxAdc) * 100).toFixed(1)}% del máx`;
    el.hmPctS11.textContent = `${((res.s11 / maxAdc) * 100).toFixed(1)}% del máx`;
    el.hmPctS13.textContent = `${((res.s13 / maxAdc) * 100).toFixed(1)}% del máx`;

    if (res.copPct === null) {
      el.hmCopValue.textContent = 'Sin apoyo';
      el.hmCopNote.textContent = 'Presión por debajo del umbral de contacto.';
    } else {
      el.hmCopValue.textContent = `${res.copPct.toFixed(1)}% (Talón → Antepié)`;
      let zona = 'equilibrado en zona media';
      if (res.copPct < 33) zona = 'concentrado en el Talón (contacto inicial)';
      else if (res.copPct > 67) zona = 'desplazado hacia el Antepié (despegue)';
      el.hmCopNote.textContent = `Centro de presión ${zona}.`;
    }
  }

  function togglePlayback() {
    if (state.playbackTimer) {
      stopPlayback();
      return;
    }
    const ds = state.activeDataset;
    if (!ds || ds.rows.length === 0) return;

    if (state.playbackIdx >= ds.rows.length - 1) {
      state.playbackIdx = 0;
    }
    el.btnPlayPause.textContent = 'Pausar';
    const step = Math.max(1, Math.round(ds.rows.length / 220));

    state.playbackTimer = setInterval(() => {
      state.playbackIdx += step;
      if (state.playbackIdx >= ds.rows.length) {
        state.playbackIdx = ds.rows.length - 1;
        stopPlayback();
      }
      el.timeSlider.value = state.playbackIdx;
      const r = ds.rows[state.playbackIdx];
      el.playbackTimeLabel.textContent = `${(r.t / 1000).toFixed(2)} s`;
      renderHeatmapFrame(r.s9, r.s11, r.s13, ds.maxAdc);
    }, 35);
  }

  function stopPlayback() {
    if (state.playbackTimer) {
      clearInterval(state.playbackTimer);
      state.playbackTimer = null;
    }
    if (el.btnPlayPause) el.btnPlayPause.textContent = 'Reproducir';
  }

  // ======================================================
  // EVENTOS E INICIALIZACIÓN
  // ======================================================
  el.btnConnectBLE.addEventListener('click', connectBluetooth);
  el.btnDisconnectBLE.addEventListener('click', disconnectBluetooth);
  el.btnDemoMode.addEventListener('click', toggleDemoMode);

  el.btnStartCapture.addEventListener('click', startCapture);
  el.btnStopCapture.addEventListener('click', () => stopCapture(true));

  el.btnDownloadCsvAgain.addEventListener('click', () => {
    if (state.activeDataset) {
      downloadDatasetAsCsv(state.activeDataset);
      showToast(`Descargando ${state.activeDataset.filename}`);
    }
  });
  el.csvFileInput.addEventListener('change', handleCsvFileUpload);

  el.btnGenChart.addEventListener('click', generatePressureChart);
  el.chkButterworth.addEventListener('change', () => {
    if (!el.chartSection.classList.contains('hidden')) {
      generatePressureChart();
    }
  });
  el.btnExportChart.addEventListener('click', exportChartPNG);

  el.btnGenHeatmap.addEventListener('click', generateFootHeatmap);
  el.modeTabs.forEach((tab) => {
    tab.addEventListener('click', () => setHeatmapMode(tab.dataset.mode));
  });
  el.btnPlayPause.addEventListener('click', togglePlayback);
  el.timeSlider.addEventListener('input', () => {
    stopPlayback();
    const ds = state.activeDataset;
    if (!ds) return;
    const idx = parseInt(el.timeSlider.value, 10) || 0;
    state.playbackIdx = idx;
    const r = ds.rows[idx];
    if (!r) return;
    el.playbackTimeLabel.textContent = `${(r.t / 1000).toFixed(2)} s`;
    renderHeatmapFrame(r.s9, r.s11, r.s13, ds.maxAdc);
  });
  el.btnExportHeatmap.addEventListener('click', () => {
    if (!state.heatmap) return;
    const base = (state.activeDataset?.filename || 'mapa_calor').replace(/\.csv$/i, '');
    state.heatmap.exportPNG(`Mapa_Calor_Pie_${base}.png`, el.heatmapSubtitle.textContent);
  });

  // Modal de guía
  el.btnHelp.addEventListener('click', () => el.helpModal.classList.remove('hidden'));
  el.btnCloseHelp.addEventListener('click', () => el.helpModal.classList.add('hidden'));
  el.helpModal.addEventListener('click', (e) => {
    if (e.target === el.helpModal) el.helpModal.classList.add('hidden');
  });

  // Comprobar soporte BLE al cargar
  checkWebBluetoothSupport();
})();
