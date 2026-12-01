/**
 * heatmap.js - Mapa de Calor Baropodométrico 2D con Silueta Anatómica del Pie
 * Interpolación Gaussiana continua a nivel de píxel + Centro de Presión (CoPy)
 * Proyecto: Robot Antropomorfo Unitree G1 - Ingeniería Biomédica
 */

class FootHeatmapRenderer {
  constructor(canvasId) {
    this.canvas = document.getElementById(canvasId);
    if (!this.canvas) return;
    this.ctx = this.canvas.getContext('2d');
    this.maxAdc = 4095;

    // Coordenadas normalizadas sobre canvas 380 x 560 (vista plantar pie derecho)
    // Antepié (S9), Mediopié (S11), Talón (S13)
    this.sensors = {
      s9:  { x: 186, y: 178, sx: 68, sy: 54, label: 'Antepié (S9)', color: '#0891b2' },
      s11: { x: 162, y: 312, sx: 58, sy: 62, label: 'Mediopié (S11)', color: '#d97706' },
      s13: { x: 196, y: 452, sx: 58, sy: 56, label: 'Talón (S13)', color: '#2563eb' }
    };

    // Canvas auxiliar de baja resolución para cálculo Gaussiano veloz y suave en celular
    this.gridW = 95;
    this.gridH = 140;
    this.offCanvas = document.createElement('canvas');
    this.offCanvas.width = this.gridW;
    this.offCanvas.height = this.gridH;
    this.offCtx = this.offCanvas.getContext('2d');

    this.lut = this._buildColorLUT();
    this.lastValues = { s9: 0, s11: 0, s13: 0, copPct: null };
    this.render(0, 0, 0, 4095);
  }

  _buildColorLUT() {
    // Paleta baropodométrica clínica (256 niveles: RGBA)
    const stops = [
      { p: 0.00, r: 226, g: 232, b: 240, a: 0   },
      { p: 0.06, r: 30,  g: 58,  b: 138, a: 145 }, // Azul profundo
      { p: 0.22, r: 2,   g: 132, b: 199, a: 210 }, // Azul cielo / cian
      { p: 0.44, r: 16,  g: 185, b: 129, a: 230 }, // Verde esmeralda
      { p: 0.66, r: 250, g: 204, b: 21,  a: 242 }, // Amarillo
      { p: 0.85, r: 239, g: 68,  b: 68,  a: 250 }, // Rojo intenso
      { p: 1.00, r: 192, g: 38,  b: 211, a: 255 }  // Magenta pico máximo
    ];

    const lut = new Uint8ClampedArray(256 * 4);
    for (let i = 0; i < 256; i++) {
      const t = i / 255;
      let left = stops[0];
      let right = stops[stops.length - 1];
      for (let s = 0; s < stops.length - 1; s++) {
        if (t >= stops[s].p && t <= stops[s + 1].p) {
          left = stops[s];
          right = stops[s + 1];
          break;
        }
      }
      const span = right.p - left.p || 1;
      const f = (t - left.p) / span;
      lut[i * 4 + 0] = Math.round(left.r + f * (right.r - left.r));
      lut[i * 4 + 1] = Math.round(left.g + f * (right.g - left.g));
      lut[i * 4 + 2] = Math.round(left.b + f * (right.b - left.b));
      lut[i * 4 + 3] = Math.round(left.a + f * (right.a - left.a));
    }
    return lut;
  }

  /**
   * Traza la silueta plantar anatómica (planta principal + 5 dedos)
   * Escala diseñada para canvas 380 x 560.
   */
  _traceSolePath(ctx) {
    ctx.beginPath();
    // Base inferior del talón (centro-abajo)
    ctx.moveTo(196, 526);
    // Talón medial -> arco interno (izquierda)
    ctx.bezierCurveTo(148, 526, 134, 488, 136, 444);
    ctx.bezierCurveTo(138, 404, 154, 366, 152, 326);
    // Curvatura del arco longitudinal medial (istmo)
    ctx.bezierCurveTo(150, 286, 128, 250, 114, 212);
    // Borde medial del antepié (1er metatarsiano)
    ctx.bezierCurveTo(100, 174, 102, 138, 126, 124);
    // Borde superior bajo los dedos (de medial a lateral)
    ctx.bezierCurveTo(152, 110, 200, 114, 240, 134);
    ctx.bezierCurveTo(268, 148, 282, 174, 280, 212);
    // Borde lateral externo del mediopié
    ctx.bezierCurveTo(278, 260, 264, 314, 258, 368);
    // Talón lateral hacia base del talón
    ctx.bezierCurveTo(254, 418, 258, 476, 236, 508);
    ctx.bezierCurveTo(226, 522, 212, 526, 196, 526);
    ctx.closePath();
  }

  _getToes() {
    // 5 dedos anatómicos (de dedo gordo / hallux a 5to dedo)
    return [
      { cx: 128, cy: 76,  rx: 25, ry: 34, rot: -0.14 }, // Hallux (dedo gordo)
      { cx: 174, cy: 70,  rx: 15, ry: 25, rot: -0.04 }, // 2do dedo
      { cx: 210, cy: 82,  rx: 14, ry: 23, rot: 0.08  }, // 3er dedo
      { cx: 242, cy: 100, rx: 13, ry: 21, rot: 0.18  }, // 4to dedo
      { cx: 270, cy: 124, rx: 12, ry: 18, rot: 0.28  }  // 5to dedo
    ];
  }

  _traceAllFootRegions(ctx) {
    // Útil para construir la máscara de clipping combinada (planta + dedos)
    ctx.beginPath();
    // Planta principal
    ctx.moveTo(196, 526);
    ctx.bezierCurveTo(148, 526, 134, 488, 136, 444);
    ctx.bezierCurveTo(138, 404, 154, 366, 152, 326);
    ctx.bezierCurveTo(150, 286, 128, 250, 114, 212);
    ctx.bezierCurveTo(100, 174, 102, 138, 126, 124);
    ctx.bezierCurveTo(152, 110, 200, 114, 240, 134);
    ctx.bezierCurveTo(268, 148, 282, 174, 280, 212);
    ctx.bezierCurveTo(278, 260, 264, 314, 258, 368);
    ctx.bezierCurveTo(254, 418, 258, 476, 236, 508);
    ctx.bezierCurveTo(226, 522, 212, 526, 196, 526);
    ctx.closePath();

    // Dedos
    for (const t of this._getToes()) {
      ctx.moveTo(t.cx + t.rx, t.cy);
      ctx.ellipse(t.cx, t.cy, t.rx, t.ry, t.rot, 0, Math.PI * 2);
    }
  }

  render(s9Val, s11Val, s13Val, maxAdc = 4095) {
    if (!this.canvas || !this.ctx) return;
    this.maxAdc = maxAdc || 4095;

    const s9 = Math.max(0, Math.min(this.maxAdc, Number(s9Val) || 0));
    const s11 = Math.max(0, Math.min(this.maxAdc, Number(s11Val) || 0));
    const s13 = Math.max(0, Math.min(this.maxAdc, Number(s13Val) || 0));

    const ctx = this.ctx;
    const W = this.canvas.width;
    const H = this.canvas.height;

    ctx.clearRect(0, 0, W, H);

    // 1. Base de la silueta del pie (color suave neutro)
    ctx.save();
    this._traceSolePath(ctx);
    ctx.fillStyle = '#e8eef7';
    ctx.fill();
    for (const t of this._getToes()) {
      ctx.beginPath();
      ctx.ellipse(t.cx, t.cy, t.rx, t.ry, t.rot, 0, Math.PI * 2);
      ctx.fillStyle = '#e8eef7';
      ctx.fill();
    }
    ctx.restore();

    // 2. Calcular campo térmico Gaussiano 2D en canvas auxiliar
    const n9 = s9 / this.maxAdc;
    const n11 = s11 / this.maxAdc;
    const n13 = s13 / this.maxAdc;

    // Pequeña proyección biomecánica del antepié hacia el hallux y dedos
    const emitters = [
      { x: this.sensors.s9.x,  y: this.sensors.s9.y,  sx: this.sensors.s9.sx,  sy: this.sensors.s9.sy,  amp: n9 },
      { x: 138, y: 158, sx: 44, sy: 38, amp: n9 * 0.55 },
      { x: 232, y: 180, sx: 42, sy: 36, amp: n9 * 0.45 },
      { x: 132, y: 82,  sx: 30, sy: 30, amp: n9 * 0.35 },
      { x: this.sensors.s11.x, y: this.sensors.s11.y, sx: this.sensors.s11.sx, sy: this.sensors.s11.sy, amp: n11 },
      { x: 222, y: 318, sx: 46, sy: 54, amp: n11 * 0.55 },
      { x: this.sensors.s13.x, y: this.sensors.s13.y, sx: this.sensors.s13.sx, sy: this.sensors.s13.sy, amp: n13 }
    ];

    const img = this.offCtx.createImageData(this.gridW, this.gridH);
    const data = img.data;
    const scaleX = W / this.gridW;
    const scaleY = H / this.gridH;

    for (let gy = 0; gy < this.gridH; gy++) {
      const py = (gy + 0.5) * scaleY;
      for (let gx = 0; gx < this.gridW; gx++) {
        const px = (gx + 0.5) * scaleX;

        let pressure = 0;
        for (let k = 0; k < emitters.length; k++) {
          const e = emitters[k];
          if (e.amp <= 0.01) continue;
          const dx = (px - e.x) / e.sx;
          const dy = (py - e.y) / e.sy;
          const g = Math.exp(-0.5 * (dx * dx + dy * dy));
          pressure = Math.max(pressure, e.amp * g);
          // Suma suavizada en zonas de transición
          pressure = Math.min(1, pressure + e.amp * g * 0.14);
        }

        const idx = Math.min(255, Math.max(0, Math.round(pressure * 255)));
        const pOff = (gy * this.gridW + gx) * 4;
        data[pOff + 0] = this.lut[idx * 4 + 0];
        data[pOff + 1] = this.lut[idx * 4 + 1];
        data[pOff + 2] = this.lut[idx * 4 + 2];
        data[pOff + 3] = this.lut[idx * 4 + 3];
      }
    }
    this.offCtx.putImageData(img, 0, 0);

    // 3. Dibujar el campo térmico recortado exactamente dentro del contorno del pie
    ctx.save();
    this._traceAllFootRegions(ctx);
    ctx.clip();
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(this.offCanvas, 0, 0, W, H);
    ctx.restore();

    // 4. Contorno limpio del pie y los dedos
    ctx.save();
    ctx.strokeStyle = '#64748b';
    ctx.lineWidth = 2;
    this._traceSolePath(ctx);
    ctx.stroke();
    for (const t of this._getToes()) {
      ctx.beginPath();
      ctx.ellipse(t.cx, t.cy, t.rx, t.ry, t.rot, 0, Math.PI * 2);
      ctx.stroke();
    }

    // Líneas guía anatómicas (Antepié / Mediopié / Talón)
    ctx.setLineDash([5, 5]);
    ctx.strokeStyle = 'rgba(71, 85, 105, 0.35)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(42, 245);
    ctx.lineTo(338, 245);
    ctx.moveTo(42, 385);
    ctx.lineTo(338, 385);
    ctx.stroke();
    ctx.setLineDash([]);

    // Etiquetas laterales de las 3 zonas
    ctx.font = '600 11px Inter, sans-serif';
    ctx.fillStyle = '#475569';
    ctx.textAlign = 'left';
    ctx.fillText('ANTEPIÉ', 16, 174);
    ctx.fillText('MEDIOPIÉ', 16, 308);
    ctx.fillText('TALÓN', 16, 448);
    ctx.restore();

    // 5. Marcadores físicos de los 3 sensores FSR-402 con su valor ADC
    this._drawSensorMarker(ctx, this.sensors.s9, Math.round(s9), 'S9');
    this._drawSensorMarker(ctx, this.sensors.s11, Math.round(s11), 'S11');
    this._drawSensorMarker(ctx, this.sensors.s13, Math.round(s13), 'S13');

    // 6. Centro de Presión longitudinal (CoPy)
    const total = s9 + s11 + s13;
    let copPct = null;
    if (total > this.maxAdc * 0.03) {
      const copY = (s13 * this.sensors.s13.y + s11 * this.sensors.s11.y + s9 * this.sensors.s9.y) / total;
      const copX = (s13 * this.sensors.s13.x + s11 * this.sensors.s11.x + s9 * this.sensors.s9.x) / total;
      // 0% = Talón, 100% = Antepié
      copPct = ((this.sensors.s13.y - copY) / (this.sensors.s13.y - this.sensors.s9.y)) * 100;
      copPct = Math.max(0, Math.min(100, copPct));

      this._drawCopMarker(ctx, copX, copY);
    }

    this.lastValues = { s9: Math.round(s9), s11: Math.round(s11), s13: Math.round(s13), copPct };
    return this.lastValues;
  }

  _drawSensorMarker(ctx, sensor, value, code) {
    const { x, y, color } = sensor;
    ctx.save();

    // Sombra suave
    ctx.shadowColor = 'rgba(15, 23, 42, 0.25)';
    ctx.shadowBlur = 6;
    ctx.shadowOffsetY = 2;

    // Disco sensor FSR
    ctx.beginPath();
    ctx.arc(x, y, 25, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(15, 23, 42, 0.82)';
    ctx.fill();

    ctx.shadowBlur = 0;
    ctx.shadowOffsetY = 0;
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = color;
    ctx.stroke();

    // Código del sensor
    ctx.fillStyle = '#cbd5e1';
    ctx.font = '600 9.5px Inter, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(code, x, y - 8);

    // Valor ADC
    ctx.fillStyle = '#ffffff';
    ctx.font = '700 12.5px monospace';
    ctx.fillText(`${value}`, x, y + 6);

    ctx.restore();
  }

  _drawCopMarker(ctx, x, y) {
    ctx.save();
    ctx.strokeStyle = '#0f172a';
    ctx.fillStyle = '#ffffff';
    ctx.lineWidth = 2.2;

    ctx.beginPath();
    ctx.arc(x, y, 8, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(x - 13, y);
    ctx.lineTo(x + 13, y);
    ctx.moveTo(x, y - 13);
    ctx.lineTo(x, y + 13);
    ctx.stroke();

    // Etiqueta CoP
    ctx.fillStyle = '#0f172a';
    ctx.font = '700 10px Inter, sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText('CoP', x + 12, y - 8);
    ctx.restore();
  }

  /**
   * Exporta una imagen PNG lista para informe (fondo blanco + título + mapa + barra de colores)
   */
  exportPNG(filename, subtitleText) {
    const out = document.createElement('canvas');
    out.width = 520;
    out.height = 680;
    const octx = out.getContext('2d');

    octx.fillStyle = '#ffffff';
    octx.fillRect(0, 0, out.width, out.height);

    // Título
    octx.fillStyle = '#0f2744';
    octx.font = '700 18px Inter, sans-serif';
    octx.textAlign = 'center';
    octx.fillText('Mapa de Calor Plantar (FSR-402)', out.width / 2, 32);

    octx.fillStyle = '#475569';
    octx.font = '500 12px Inter, sans-serif';
    octx.fillText(subtitleText || 'Robot Antropomorfo Unitree G1', out.width / 2, 52);

    // Copiar mapa del pie centrado
    octx.drawImage(this.canvas, (out.width - this.canvas.width) / 2, 62);

    // Barra de escala térmica inferior
    const barX = 70;
    const barY = 632;
    const barW = out.width - 140;
    const barH = 14;
    const grad = octx.createLinearGradient(barX, 0, barX + barW, 0);
    grad.addColorStop(0.00, '#1e3a8a');
    grad.addColorStop(0.22, '#0284c7');
    grad.addColorStop(0.45, '#10b981');
    grad.addColorStop(0.68, '#facc15');
    grad.addColorStop(0.88, '#ef4444');
    grad.addColorStop(1.00, '#c026d3');
    octx.fillStyle = grad;
    octx.fillRect(barX, barY, barW, barH);
    octx.strokeStyle = '#cbd5e1';
    octx.strokeRect(barX, barY, barW, barH);

    octx.fillStyle = '#334155';
    octx.font = '600 11px monospace';
    octx.textAlign = 'left';
    octx.fillText('0 ADC', barX, barY + 28);
    octx.textAlign = 'center';
    octx.fillText(`${Math.round(this.maxAdc / 2)} ADC`, out.width / 2, barY + 28);
    octx.textAlign = 'right';
    octx.fillText(`${this.maxAdc} ADC`, barX + barW, barY + 28);

    const link = document.createElement('a');
    link.download = filename || 'mapa_calor_plantar.png';
    link.href = out.toDataURL('image/png');
    link.click();
  }
}

window.FootHeatmapRenderer = FootHeatmapRenderer;
