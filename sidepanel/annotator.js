function loadImageFromDataUrl(dataUrl) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('スクリーンショット画像の読み込みに失敗しました。'));
    img.src = dataUrl;
  });
}

function canvasToBlob(canvas, type = 'image/jpeg', quality = 0.85) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('Canvas から Blob の生成に失敗しました。'));
    }, type, quality);
  });
}

/**
 * Draw Set-of-Mark bounding boxes and numeric badges onto the captured tab screenshot.
 */
export async function annotateScreenshot(dataUrl, snapshot, maxWidth = 1024) {
  const img = await loadImageFromDataUrl(dataUrl);
  const scale = img.naturalWidth > maxWidth ? maxWidth / img.naturalWidth : 1;
  const width = Math.max(1, Math.round(img.naturalWidth * scale));
  const height = Math.max(1, Math.round(img.naturalHeight * scale));

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;

  const ctx = canvas.getContext('2d');
  ctx.drawImage(img, 0, 0, width, height);

  const vw = snapshot?.viewport?.width || img.naturalWidth;
  const vh = snapshot?.viewport?.height || img.naturalHeight;
  const sx = width / vw;
  const sy = height / vh;

  const elements = Array.isArray(snapshot?.elements) ? snapshot.elements : [];

  // Badge size follows the image size so IDs stay legible after the model downsizes the image
  // (fixed 11px badges became unreadable blurs at VLM input resolution).
  const fontPx = Math.max(11, Math.min(15, Math.round(width / 80)));
  const pad = Math.max(2, Math.round(fontPx * 0.2));
  ctx.font = `bold ${fontPx}px system-ui, -apple-system, sans-serif`;
  ctx.textBaseline = 'middle';

  for (const el of elements) {
    if (!el.rect) continue;
    const x = Math.round(el.rect.x * sx);
    const y = Math.round(el.rect.y * sy);
    const w = Math.max(8, Math.round(el.rect.width * sx));
    const h = Math.max(8, Math.round(el.rect.height * sy));

    // Bounding box (white halo keeps it visible on dark and red backgrounds)
    ctx.lineWidth = 3;
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)';
    ctx.strokeRect(x, y, w, h);
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = el.focused ? 'rgba(37, 99, 235, 0.95)' : 'rgba(220, 38, 38, 0.95)';
    ctx.strokeRect(x, y, w, h);

    // Numeric badge
    const label = String(el.id);
    const textWidth = ctx.measureText(label).width;
    const badgeH = fontPx + pad * 2;
    const badgeW = Math.max(badgeH, Math.round(textWidth + pad * 2));
    // Placement keeps the element's own label visible: above-left, else left of it, else inside.
    let badgeX;
    let badgeY;
    if (y >= badgeH + 1) {
      badgeX = Math.max(0, Math.min(width - badgeW, x));
      badgeY = y - badgeH - 1;
    } else if (x >= badgeW + 2) {
      badgeX = x - badgeW - 2;
      badgeY = Math.max(0, Math.min(height - badgeH, y + Math.round((h - badgeH) / 2)));
    } else {
      badgeX = Math.max(0, Math.min(width - badgeW, x));
      badgeY = Math.min(height - badgeH, y + 2);
    }

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(badgeX - 1, badgeY - 1, badgeW + 2, badgeH + 2);
    ctx.fillStyle = '#dc2626';
    ctx.fillRect(badgeX, badgeY, badgeW, badgeH);

    ctx.fillStyle = '#ffffff';
    ctx.fillText(label, badgeX + (badgeW - textWidth) / 2, badgeY + badgeH / 2 + 0.5);
  }

  const blob = await canvasToBlob(canvas, 'image/jpeg', 0.85);
  const previewDataUrl = canvas.toDataURL('image/jpeg', 0.8);

  return {
    canvas,
    blob,
    previewDataUrl,
    width,
    height
  };
}
