import {t as uiT,uiTextDyn} from './i18n.js';
import './i18n-media.js';
import {uploadLimits} from './upload-limits.js';
export function cropRect(width, height, zoom, centerX, centerY) {
  const side = Math.min(width, height) / Math.max(1, Math.min(4, zoom));
  const x = Math.max(0, Math.min(width - side, centerX - side / 2));
  const y = Math.max(0, Math.min(height - side, centerY - side / 2));
  return { x, y, side, centerX: x + side / 2, centerY: y + side / 2 };
}

// Display backing pixels and saved pixels are independent of the CSS-sized crop box.
export function avatarDisplaySize(cssWidth, pixelRatio = 1) {
  return Math.max(1, Math.ceil(cssWidth * Math.min(4, Math.max(1, pixelRatio))));
}
export function avatarExportSize(sourceSide) { return Math.max(1, Math.min(512, Math.floor(sourceSide))); }
function paintCrop(target, image, rect, size) {
  if (target.width !== size || target.height !== size) { target.width = size; target.height = size; }
  const context = target.getContext('2d');
  context.imageSmoothingEnabled = true; context.imageSmoothingQuality = 'high';
  context.fillStyle = '#eeeeee'; context.fillRect(0, 0, size, size);
  context.drawImage(image, rect.x, rect.y, rect.side, rect.side, 0, 0, size, size);
}

export function exportAvatar(image, rect, createCanvas = () => document.createElement('canvas')) {
  const output = createCanvas();
  let size = avatarExportSize(rect.side);
  while (true) {
    // Always resample the original image, never the on-screen preview or a prior JPEG.
    paintCrop(output, image, rect, size);
    for (const quality of [.94, .9, .85, .8]) {
      const data = output.toDataURL('image/jpeg', quality);
      if (data.length <= uploadLimits.avatarChars) return data;
    }
    if (size <= 64) throw new Error('头像导出失败，请换一张图片重试。');
    size = Math.max(64, Math.floor(size * .75));
  }
}

export function cropAvatar(image) {
  const dialog = document.querySelector('#crop-dialog');
  const canvas = document.querySelector('#crop-canvas');
  const preview = document.querySelector('#crop-preview');
  const slider = document.querySelector('#crop-zoom');
  let centerX = image.naturalWidth / 2, centerY = image.naturalHeight / 2, zoom = 1;
  let dragging = null, result = null;
  const listeners = new AbortController();
  const on = (target, type, handler) => target.addEventListener(type, handler, { signal: listeners.signal });
  function draw() {
    const rect = cropRect(image.naturalWidth, image.naturalHeight, zoom, centerX, centerY);
    centerX = rect.centerX; centerY = rect.centerY;
    const ratio = window.devicePixelRatio || 1;
    paintCrop(canvas, image, rect, avatarDisplaySize(canvas.getBoundingClientRect().width || 300, ratio));
    paintCrop(preview, image, rect, avatarDisplaySize(preview.getBoundingClientRect().width || 54, ratio));
    document.querySelector('#crop-zoom-label').textContent = `${zoom.toFixed(1)}×`;
    return rect;
  }
  function move(dx, dy) {
    const side = Math.min(image.naturalWidth, image.naturalHeight) / zoom;
    centerX -= dx * side / canvas.getBoundingClientRect().width;
    centerY -= dy * side / canvas.getBoundingClientRect().height;
    draw();
  }
  on(canvas, 'pointerdown', event => {
    if (dragging) return;
    dragging = { id: event.pointerId, x: event.clientX, y: event.clientY };
    canvas.setPointerCapture(event.pointerId); canvas.classList.add('dragging');
  });
  on(canvas, 'pointermove', event => {
    if (!dragging || dragging.id !== event.pointerId) return;
    move(event.clientX - dragging.x, event.clientY - dragging.y);
    dragging.x = event.clientX; dragging.y = event.clientY;
  });
  const endDrag = () => { dragging = null; canvas.classList.remove('dragging'); };
  on(canvas, 'pointerup', endDrag); on(canvas, 'pointercancel', endDrag); on(canvas, 'lostpointercapture', endDrag);
  on(canvas, 'keydown', event => {
    const delta = { ArrowLeft: [-5, 0], ArrowRight: [5, 0], ArrowUp: [0, -5], ArrowDown: [0, 5] }[event.key];
    if (delta) { event.preventDefault(); move(...delta); }
  });
  on(slider, 'input', () => { zoom = Number(slider.value); draw(); });
  on(document.querySelector('#crop-reset'), 'click', () => {
    zoom = 1; slider.value = '1'; centerX = image.naturalWidth / 2; centerY = image.naturalHeight / 2; draw();
  });
  on(document.querySelector('#crop-cancel'), 'click', () => dialog.close());
  on(document.querySelector('#crop-confirm'), 'click', () => {
    try { result = exportAvatar(image, draw()); dialog.close(); }
    catch (error) { uiTextDyn(document.querySelector('#crop-zoom-label'),()=>uiT(error.message)); }
  });
  const resize = new ResizeObserver(() => { if (dialog.open) draw(); });
  on(window, 'resize', () => { if (dialog.open) draw(); });
  const closed = new Promise(resolve => on(dialog, 'close', () => { listeners.abort(); resize.disconnect(); endDrag(); resolve(result); }));
  slider.value = '1'; dialog.showModal(); draw(); resize.observe(canvas); resize.observe(preview);
  return closed;
}
