// Interactive Desktop Photo Markup & Privacy Blur Studio
// Tools: Red Arrow, Red Circle, Text Callout, Pixelated Privacy Blur, and 1-Click AI Auto-Callout.

export function createPhotoAnnotator({ modalEl, canvasEl, onSave }) {
  const ctx = canvasEl.getContext('2d');
  let baseImg = null;
  let originalDataUrl = '';
  let autoCallout = null;
  let tool = 'arrow'; // 'arrow' | 'circle' | 'blur' | 'label'
  let shapes = [];
  let dragging = false;
  let startPt = null;
  let currentPt = null;

  function loadImage(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = reject;
      img.src = src;
    });
  }

  function getCanvasPt(e) {
    const rect = canvasEl.getBoundingClientRect();
    const scaleX = canvasEl.width / rect.width;
    const scaleY = canvasEl.height / rect.height;
    return {
      x: (e.clientX - rect.left) * scaleX,
      y: (e.clientY - rect.top) * scaleY,
    };
  }

  function drawArrow(x1, y1, x2, y2, label = '') {
    const headLen = Math.max(18, canvasEl.width * 0.028);
    const angle = Math.atan2(y2 - y1, x2 - x1);
    ctx.save();
    // Dark outline for contrast in bright outdoor photos
    ctx.strokeStyle = 'rgba(0,0,0,0.75)';
    ctx.lineWidth = Math.max(8, canvasEl.width * 0.011);
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();

    ctx.strokeStyle = '#ef4444';
    ctx.lineWidth = Math.max(5, canvasEl.width * 0.007);
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();

    // Arrowhead
    ctx.fillStyle = '#ef4444';
    ctx.beginPath();
    ctx.moveTo(x2, y2);
    ctx.lineTo(x2 - headLen * Math.cos(angle - Math.PI / 6), y2 - headLen * Math.sin(angle - Math.PI / 6));
    ctx.lineTo(x2 - headLen * Math.cos(angle + Math.PI / 6), y2 - headLen * Math.sin(angle + Math.PI / 6));
    ctx.closePath();
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#ffffff';
    ctx.stroke();

    if (label) drawCalloutPill(x1, y1, label);
    ctx.restore();
  }

  function drawCircle(x1, y1, x2, y2) {
    const cx = (x1 + x2) / 2;
    const cy = (y1 + y2) / 2;
    const rx = Math.max(14, Math.abs(x2 - x1) / 2);
    const ry = Math.max(14, Math.abs(y2 - y1) / 2);
    ctx.save();
    ctx.strokeStyle = 'rgba(0,0,0,0.7)';
    ctx.lineWidth = Math.max(8, canvasEl.width * 0.011);
    ctx.beginPath();
    ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
    ctx.stroke();

    ctx.strokeStyle = '#ef4444';
    ctx.lineWidth = Math.max(5, canvasEl.width * 0.0065);
    ctx.beginPath();
    ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  function drawPixelBlur(x1, y1, x2, y2) {
    const x = Math.max(0, Math.round(Math.min(x1, x2)));
    const y = Math.max(0, Math.round(Math.min(y1, y2)));
    const w = Math.min(canvasEl.width - x, Math.round(Math.abs(x2 - x1)));
    const h = Math.min(canvasEl.height - y, Math.round(Math.abs(y2 - y1)));
    if (w < 8 || h < 8) return;

    // True pixelation blur for house numbers / license plates / faces
    const pixelSize = Math.max(12, Math.round(canvasEl.width * 0.02));
    const smallW = Math.max(1, Math.ceil(w / pixelSize));
    const smallH = Math.max(1, Math.ceil(h / pixelSize));
    const tmp = document.createElement('canvas');
    tmp.width = smallW;
    tmp.height = smallH;
    const tctx = tmp.getContext('2d');
    tctx.drawImage(canvasEl, x, y, w, h, 0, 0, smallW, smallH);

    ctx.save();
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(tmp, 0, 0, smallW, smallH, x, y, w, h);
    ctx.strokeStyle = 'rgba(255,255,255,0.6)';
    ctx.lineWidth = 2;
    ctx.strokeRect(x, y, w, h);
    ctx.restore();
  }

  function drawCalloutPill(x, y, text) {
    ctx.save();
    const fontSize = Math.max(15, Math.round(canvasEl.width * 0.021));
    ctx.font = `800 ${fontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", Arial, sans-serif`;
    const padX = 12;
    const padY = 7;
    const tw = ctx.measureText(text).width;
    const bx = Math.min(Math.max(10, x - tw / 2 - padX), canvasEl.width - tw - padX * 2 - 10);
    const by = Math.min(Math.max(10, y - fontSize - padY * 2), canvasEl.height - fontSize - padY * 2 - 10);
    const bw = tw + padX * 2;
    const bh = fontSize + padY * 2;

    ctx.fillStyle = '#dc2626';
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.roundRect(bx, by, bw, bh, 7);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#ffffff';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, bx + padX, by + bh / 2 + 1);
    ctx.restore();
  }

  function render(previewShape = null) {
    if (!baseImg) return;
    ctx.clearRect(0, 0, canvasEl.width, canvasEl.height);
    ctx.drawImage(baseImg, 0, 0, canvasEl.width, canvasEl.height);

    const all = previewShape ? [...shapes, previewShape] : shapes;
    for (const s of all) {
      if (s.type === 'blur') drawPixelBlur(s.x1, s.y1, s.x2, s.y2);
    }
    for (const s of all) {
      if (s.type === 'circle') drawCircle(s.x1, s.y1, s.x2, s.y2);
      if (s.type === 'arrow') drawArrow(s.x1, s.y1, s.x2, s.y2, s.label || '');
      if (s.type === 'label') drawCalloutPill(s.x1, s.y1, s.label || 'FAULT');
    }
  }

  function applyAutoAiCallout() {
    if (!baseImg) return;
    const c = autoCallout || { x: 0.48, y: 0.48, label: 'INSPECTED AREA' };
    const tx = Math.max(60, Math.min(canvasEl.width - 60, c.x * canvasEl.width));
    const ty = Math.max(60, Math.min(canvasEl.height - 60, c.y * canvasEl.height));
    const sx = tx > canvasEl.width * 0.5 ? tx - canvasEl.width * 0.18 : tx + canvasEl.width * 0.18;
    const sy = ty > canvasEl.height * 0.45 ? ty - canvasEl.height * 0.18 : ty + canvasEl.height * 0.18;
    const r = Math.min(canvasEl.width, canvasEl.height) * 0.085;
    shapes.push({ type: 'circle', x1: tx - r, y1: ty - r, x2: tx + r, y2: ty + r });
    shapes.push({ type: 'arrow', x1: sx, y1: sy, x2: tx, y2: ty, label: c.label || 'ISSUE FOUND' });
    render();
  }

  canvasEl.addEventListener('pointerdown', (e) => {
    if (!baseImg) return;
    const pt = getCanvasPt(e);
    if (tool === 'label') {
      const text = prompt('Enter callout label (e.g. BURST PIPE, NEW VALVE):', 'FAULT HERE');
      if (text && text.trim()) {
        shapes.push({ type: 'label', x1: pt.x, y1: pt.y, label: text.trim().toUpperCase() });
        render();
      }
      return;
    }
    dragging = true;
    startPt = pt;
    currentPt = pt;
  });

  canvasEl.addEventListener('pointermove', (e) => {
    if (!dragging || !startPt) return;
    currentPt = getCanvasPt(e);
    render({ type: tool, x1: startPt.x, y1: startPt.y, x2: currentPt.x, y2: currentPt.y });
  });

  window.addEventListener('pointerup', () => {
    if (!dragging || !startPt || !currentPt) return;
    dragging = false;
    const dist = Math.hypot(currentPt.x - startPt.x, currentPt.y - startPt.y);
    if (dist > 10) {
      shapes.push({ type: tool, x1: startPt.x, y1: startPt.y, x2: currentPt.x, y2: currentPt.y });
    }
    startPt = null;
    currentPt = null;
    render();
  });

  return {
    async open({ dataUrl, callout = null }) {
      originalDataUrl = dataUrl;
      autoCallout = callout;
      shapes = [];
      baseImg = await loadImage(dataUrl);
      const maxW = 920;
      const scale = baseImg.width > maxW ? maxW / baseImg.width : 1;
      canvasEl.width = Math.round(baseImg.width * scale);
      canvasEl.height = Math.round(baseImg.height * scale);
      render();
      modalEl.classList.add('open');
    },
    close() {
      modalEl.classList.remove('open');
    },
    setTool(nextTool) {
      tool = nextTool;
    },
    undo() {
      shapes.pop();
      render();
    },
    reset() {
      shapes = [];
      render();
    },
    applyAiCallout() {
      applyAutoAiCallout();
    },
    save() {
      if (!baseImg) return;
      const out = canvasEl.toDataURL('image/jpeg', 0.9);
      onSave(out);
      modalEl.classList.remove('open');
    },
    getOriginal() {
      return originalDataUrl;
    },
  };
}
