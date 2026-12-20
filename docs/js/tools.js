import { $, openPdf, toBlob, baseName, friendlyError, offer } from './common.js';

const isPdf = f => f.type === 'application/pdf' || /\.pdf$/i.test(f.name);
const A4 = [595.28, 841.89];

// Convierte cualquier imagen a PNG o JPG respetando la orientación de la cámara.
async function normalizeImage(file) {
  const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const k = Math.min(1, 3500 / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * k);
  c.height = Math.round(bmp.height * k);
  const ctx = c.getContext('2d');
  const png = file.type === 'image/png';
  if (!png) { ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height); }
  ctx.drawImage(bmp, 0, 0, c.width, c.height);
  const blob = await toBlob(c, png ? 'image/png' : 'image/jpeg', 0.92);
  return { png, data: await blob.arrayBuffer(), width: c.width, height: c.height };
}

export async function combine(files, pageSize = 'a4') {
  const { PDFDocument } = window.PDFLib;
  const out = await PDFDocument.create();
  for (const file of files) {
    if (isPdf(file)) {
      const src = await PDFDocument.load(await file.arrayBuffer());
      (await out.copyPages(src, src.getPageIndices())).forEach(p => out.addPage(p));
      continue;
    }
    const img = await normalizeImage(file);
    const embedded = img.png ? await out.embedPng(img.data) : await out.embedJpg(img.data);
    let size = [img.width * 0.75, img.height * 0.75], margin = 0;
    if (pageSize === 'a4') {
      size = img.width > img.height ? [A4[1], A4[0]] : A4;
      margin = 28;
    }
    const scale = Math.min((size[0] - margin * 2) / img.width, (size[1] - margin * 2) / img.height);
    const w = img.width * scale, h = img.height * scale;
    out.addPage(size).drawImage(embedded, { x: (size[0] - w) / 2, y: (size[1] - h) / 2, width: w, height: h });
  }
  return new Blob([await out.save()], { type: 'application/pdf' });
}

export async function toJpg(file, dpi, progress = () => {}) {
  const pdf = await openPdf(new Uint8Array(await file.arrayBuffer()));
  const results = [];
  const digits = String(pdf.numPages).length;
  try {
    for (let i = 1; i <= pdf.numPages; i++) {
      progress(i, pdf.numPages);
      const page = await pdf.getPage(i);
      const base = page.getViewport({ scale: 1 });
      // Límite de píxeles para que los celulares no se queden sin memoria.
      const scale = Math.min(dpi / 72, Math.sqrt(16e6 / (base.width * base.height)));
      const viewport = page.getViewport({ scale });
      const canvas = document.createElement('canvas');
      canvas.width = viewport.width;
      canvas.height = viewport.height;
      await page.render({ canvas, viewport }).promise;
      results.push({ name: `${baseName(file.name)} - pagina ${String(i).padStart(digits, '0')}.jpg`, blob: await toBlob(canvas, 'image/jpeg', 0.92) });
      canvas.width = 0;
    }
  } finally { pdf.loadingTask.destroy(); }
  return results;
}

function fileTool(sectionId, { multiple, accepts, run }) {
  const section = $('#' + sectionId);
  const input = $('input[type=file]', section), list = $('.files', section), go = $('.go', section), status = $('.status', section);
  let files = [];

  const button = (text, label, action, disabled) => {
    const b = Object.assign(document.createElement('button'), { textContent: text, title: label, disabled, onclick: action });
    b.setAttribute('aria-label', label);
    return b;
  };
  const move = (i, d) => { [files[i], files[i + d]] = [files[i + d], files[i]]; render(); };
  function render() {
    list.textContent = '';
    files.forEach((file, i) => {
      const li = document.createElement('li');
      li.append(Object.assign(document.createElement('span'), { textContent: file.name }));
      if (multiple) li.append(button('↑', 'Subir', () => move(i, -1), i === 0), button('↓', 'Bajar', () => move(i, 1), i === files.length - 1));
      li.append(button('✕', 'Quitar', () => { files.splice(i, 1); render(); }));
      list.append(li);
    });
    go.disabled = !files.length;
  }

  input.onchange = () => {
    const chosen = [...input.files].filter(accepts);
    files = multiple ? [...files, ...chosen] : chosen.slice(0, 1);
    input.value = '';
    status.textContent = '';
    render();
  };
  go.onclick = async () => {
    go.disabled = true;
    status.textContent = 'Procesando…';
    try {
      await run(files, text => { status.textContent = text; });
      status.textContent = 'Terminado.';
    } catch (err) { status.textContent = friendlyError(err); }
    go.disabled = !files.length;
  };
}

fileTool('merge', {
  multiple: true,
  accepts: f => isPdf(f) || f.type.startsWith('image/'),
  run: async files => offer(await combine(files), 'unido.pdf')
});

fileTool('img2pdf', {
  multiple: true,
  accepts: f => f.type.startsWith('image/'),
  run: async files => offer(await combine(files, $('#pageSize').value), baseName(files[0].name) + '.pdf')
});

fileTool('pdf2jpg', {
  multiple: false,
  accepts: isPdf,
  run: async ([file], progress) => {
    const pages = await toJpg(file, Number($('#dpi').value), (i, n) => progress(`Página ${i} de ${n}…`));
    if (pages.length === 1) return offer(pages[0].blob, pages[0].name);
    const zip = new window.JSZip();
    pages.forEach(p => zip.file(p.name, p.blob));
    offer(await zip.generateAsync({ type: 'blob', mimeType: 'application/zip' }), baseName(file.name) + ' - jpg.zip');
  }
});
