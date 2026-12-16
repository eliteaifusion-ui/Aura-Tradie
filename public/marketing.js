// Renders a crisp 1200x675 side-by-side Before/After Local Marketing PNG Graphic
// with business branding, suburb-only privacy badge, and bold BEFORE/AFTER ribbons.

function loadImg(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
}

function drawCover(ctx, img, x, y, w, h) {
  const ir = img.width / img.height;
  const r = w / h;
  let sx = 0, sy = 0, sw = img.width, sh = img.height;
  if (ir > r) {
    sw = img.height * r;
    sx = (img.width - sw) / 2;
  } else {
    sh = img.width / r;
    sy = (img.height - sh) / 2;
  }
  ctx.drawImage(img, sx, sy, sw, sh, x, y, w, h);
}

export async function renderMarketingGraphic({ canvasEl, beforeSrc, afterSrc, headline, suburb, profile }) {
  const W = 1200;
  const H = 675;
  canvasEl.width = W;
  canvasEl.height = H;
  const ctx = canvasEl.getContext('2d');

  const accent = profile?.accentColor || '#f59e0b';
  const biz = profile?.businessName || 'Your Trade Services';
  const phone = profile?.phone || '';
  const trade = profile?.tradeType || 'Local Trade Specialist';

  // Background
  ctx.fillStyle = '#0f172a';
  ctx.fillRect(0, 0, W, H);

  // Top Header Strip
  ctx.fillStyle = '#111827';
  ctx.fillRect(0, 0, W, 92);
  ctx.fillStyle = accent;
  ctx.fillRect(0, 88, W, 4);

  ctx.fillStyle = '#ffffff';
  ctx.font = '800 32px -apple-system, BlinkMacSystemFont, "Segoe UI", Arial, sans-serif';
  ctx.fillText((headline || 'Before & After Job Transformation').slice(0, 48), 32, 56);

  // Suburb privacy pill (NO street number!)
  const locText = `📍 ${suburb || 'Local Area'}`;
  ctx.font = '700 18px -apple-system, BlinkMacSystemFont, "Segoe UI", Arial, sans-serif';
  const lw = ctx.measureText(locText).width + 28;
  ctx.fillStyle = 'rgba(245, 158, 11, 0.2)';
  ctx.beginPath();
  ctx.roundRect(W - lw - 28, 26, lw, 40, 20);
  ctx.fill();
  ctx.fillStyle = '#fbbf24';
  ctx.fillText(locText, W - lw - 14, 52);

  // Side-by-side photo frames
  const pad = 22;
  const topY = 110;
  const photoH = 468;
  const halfW = (W - pad * 3) / 2;

  const drawFrame = async (src, x, label, color) => {
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(x, topY, halfW, photoH, 14);
    ctx.clip();
    if (src) {
      const img = await loadImg(src);
      drawCover(ctx, img, x, topY, halfW, photoH);
    } else {
      ctx.fillStyle = '#1e293b';
      ctx.fillRect(x, topY, halfW, photoH);
      ctx.fillStyle = '#94a3b8';
      ctx.font = '700 22px Arial, sans-serif';
      ctx.fillText(`Add ${label} Photo`, x + halfW / 2 - 80, topY + photoH / 2);
    }
    ctx.restore();

    // Ribbon badge
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.roundRect(x + 16, topY + 16, 132, 42, 8);
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.font = '900 20px Arial, sans-serif';
    ctx.fillText(label, x + 36, topY + 44);
  };

  await drawFrame(beforeSrc, pad, 'BEFORE', '#dc2626');
  await drawFrame(afterSrc || beforeSrc, pad * 2 + halfW, 'AFTER', '#059669');

  // Footer Brand Banner
  ctx.fillStyle = '#111827';
  ctx.fillRect(0, H - 78, W, 78);
  ctx.fillStyle = '#ffffff';
  ctx.font = '800 24px -apple-system, BlinkMacSystemFont, "Segoe UI", Arial, sans-serif';
  ctx.fillText(biz, 32, H - 40);

  ctx.fillStyle = '#94a3b8';
  ctx.font = '600 16px -apple-system, BlinkMacSystemFont, "Segoe UI", Arial, sans-serif';
  ctx.fillText(trade, 32, H - 16);

  if (phone) {
    const cta = `📞 Call / Text: ${phone}`;
    ctx.font = '800 22px -apple-system, BlinkMacSystemFont, "Segoe UI", Arial, sans-serif';
    const cw = ctx.measureText(cta).width + 36;
    ctx.fillStyle = accent;
    ctx.beginPath();
    ctx.roundRect(W - cw - 28, H - 60, cw, 44, 10);
    ctx.fill();
    ctx.fillStyle = '#111827';
    ctx.fillText(cta, W - cw - 10, H - 31);
  }

  return canvasEl.toDataURL('image/png');
}
