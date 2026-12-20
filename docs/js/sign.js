import { $, pdfjs, openPdf, toBlob, baseName, friendlyError, offer } from './common.js';
import { buildSegments, findMatches, placeSignature, nameTokens } from './match.js';
import { listSignatures, saveSignature, deleteSignature } from './store.js';

const pagesEl = $('#pages'), statusEl = $('#status'), props = $('#props');
let signatures = [];
let doc = null;      // { name, bytes, pdf, pages: [{ el, viewport, width, height, pieces, segments }] }
let items = [];      // { id, group, type: 'sig'|'text'|'cover', page, x, y, w, h, ... }
let selected = null;
let mode = null;     // 'replace' | 'text'
let pendingText = null;
let nextId = 1;

const status = text => { statusEl.textContent = text; };

// Las imágenes de las firmas se reutilizan; así no se rompen si se renombra o recarga la lista.
const urls = new Map();
const urlFor = blob => { if (!urls.has(blob)) urls.set(blob, URL.createObjectURL(blob)); return urls.get(blob); };

/* ---------- Historial (deshacer / rehacer) ---------- */

const undoStack = [], redoStack = [];
const snapshot = () => items.map(({ el, ...rest }) => ({ ...rest }));

function syncHistory() {
  $('#undoBtn').disabled = !undoStack.length;
  $('#redoBtn').disabled = !redoStack.length;
}

// Se llama justo ANTES de cambiar algo, para poder volver a ese estado.
function commit() {
  undoStack.push(snapshot());
  if (undoStack.length > 100) undoStack.shift();
  redoStack.length = 0;
  syncHistory();
}

function clearHistory() {
  undoStack.length = 0;
  redoStack.length = 0;
  syncHistory();
}

function restore(state) {
  items.forEach(i => i.el?.remove());
  items = state.map(s => ({ ...s }));
  select(null);
  items.forEach(draw);
}

function travel(from, to, message) {
  if (!doc || !from.length) return;
  setMode(null);
  to.push(snapshot());
  restore(from.pop());
  syncHistory();
  status(message);
}

const undo = () => travel(undoStack, redoStack, 'Cambio deshecho.');
const redo = () => travel(redoStack, undoStack, 'Cambio rehecho.');
$('#undoBtn').onclick = undo;
$('#redoBtn').onclick = redo;
document.addEventListener('keydown', e => {
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
  // Dentro de una casilla de texto, Ctrl+Z deshace lo que se escribe allí.
  if (e.target.tagName === 'TEXTAREA' || (e.target.tagName === 'INPUT' && /text|number/.test(e.target.type))) return;
  const key = e.key.toLowerCase();
  if (key === 'z' && !e.shiftKey) { e.preventDefault(); undo(); }
  else if (key === 'y' || (key === 'z' && e.shiftKey)) { e.preventDefault(); redo(); }
});

/* ---------- Biblioteca de firmas ---------- */

// Recorta márgenes vacíos y, si se pide, vuelve transparente el fondo blanco.
async function prepareImage(file, removeBg) {
  const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const k = Math.min(1, 1400 / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * k);
  c.height = Math.round(bmp.height * k);
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(bmp, 0, 0, c.width, c.height);
  const img = ctx.getImageData(0, 0, c.width, c.height);
  const d = img.data;
  let x0 = c.width, y0 = c.height, x1 = 0, y1 = 0;
  for (let i = 0; i < d.length; i += 4) {
    if (removeBg) {
      const light = Math.min(d[i], d[i + 1], d[i + 2]);
      if (light > 235) d[i + 3] = 0;
      else if (light > 190) d[i + 3] = Math.min(d[i + 3], Math.round((235 - light) / 45 * 255));
    }
    if (d[i + 3] > 20) {
      const x = (i / 4) % c.width, y = Math.floor(i / 4 / c.width);
      x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
    }
  }
  if (x1 <= x0 || y1 <= y0) throw new Error(`${file.name}: la imagen quedó vacía`);
  ctx.putImageData(img, 0, 0);
  const out = document.createElement('canvas');
  out.width = x1 - x0 + 1;
  out.height = y1 - y0 + 1;
  out.getContext('2d').drawImage(c, x0, y0, out.width, out.height, 0, 0, out.width, out.height);
  return { blob: await toBlob(out, 'image/png'), aspect: out.height / out.width };
}

async function refreshSignatures() {
  signatures =(await listSignatures()).sort((a, b) => a.name.localeCompare(b.name, 'es'));
  const list = $('#sigList');
  list.textContent = '';
  for (const sig of signatures) {
    sig.url = urlFor(sig.blob);
    const li = document.createElement('li');
    const img = Object.assign(new Image(), { src: sig.url, alt: sig.name, title: 'Poner en la página visible' });
    img.onclick = () => addManual(sig);
    const input = Object.assign(document.createElement('input'), { type: 'text', value: sig.name });
    input.setAttribute('aria-label', 'Nombre de la firma');
    input.onchange = async () => {
      await saveSignature({ id: sig.id, name: input.value.trim() || sig.name, blob: sig.blob, aspect: sig.aspect });
      await refreshSignatures();
    };
    const del = Object.assign(document.createElement('button'), { textContent: '✕', title: 'Borrar firma' });
    del.onclick = async () => {
      if (!confirm(`¿Borrar la firma "${sig.name}" de este dispositivo?`)) return;
      await deleteSignature(sig.id);
      await refreshSignatures();
    };
    li.append(img, input, del);
    list.append(li);
  }
}

$('#sigInput').onchange = async e => {
  const files = [...e.target.files];
  e.target.value = '';
  try {
    for (const file of files) {
      const name = baseName(file.name).replace(/[_-]+/g, ' ').trim();
      const old = signatures.find(s => s.name.toLowerCase() === name.toLowerCase());
      await saveSignature({ id: old ? old.id : crypto.randomUUID(), name, ...await prepareImage(file, $('#removeBg').checked) });
    }
    await refreshSignatures();
    status(`${files.length} firma(s) guardada(s) en este dispositivo.`);
  } catch (err) { status(friendlyError(err)); }
};

/* ---------- Documento ---------- */

const hasChanges = () => items.length > 0;

// Quita el PDF abierto y deja la pantalla lista para otro.
function closeDoc() {
  setMode(null);
  select(null);
  observer.disconnect();
  doc?.pdf.loadingTask.destroy();
  doc = null;
  items = [];
  clearHistory();
  pagesEl.textContent = '';
  $('#toolbar').hidden = true;
  $('#result').hidden = true;
  status('PDF cerrado. Abre otro cuando quieras.');
}

$('#closeDocBtn').onclick = () => {
  if (hasChanges() && !confirm('Se perderán las firmas y cambios de este PDF que no hayas guardado. ¿Cerrarlo?')) return;
  closeDoc();
};

async function load(file) {
  if (doc && hasChanges() && !confirm('Ya hay un PDF abierto con firmas o cambios sin guardar. ¿Reemplazarlo por el nuevo?')) return;
  status('Abriendo…');
  const bytes = new Uint8Array(await file.arrayBuffer());
  const pdf = await openPdf(bytes);
  if (doc) closeDoc();
  doc = { name: file.name, bytes, pdf, pages: [] };
  clearHistory();

  for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i);
    const viewport = page.getViewport({ scale: 1 });
    const content = await page.getTextContent();
    const pieces = [];
    for (const it of content.items) {
      if (!it.str || !it.str.trim()) continue;
      const t = pdfjs.Util.transform(viewport.transform, it.transform);
      if (Math.abs(t[1]) > Math.abs(t[0]) * 0.2) continue; // texto girado
      const family = content.styles[it.fontName]?.fontFamily || 'sans-serif';
      pieces.push({ str: it.str, x: t[4], y: t[5], w: it.width, size: Math.hypot(t[2], t[3]), font: /mono/.test(family) ? 'mono' : family === 'serif' ? 'serif' : 'sans' });
    }
    const el = document.createElement('div');
    el.className = 'page';
    el.style.aspectRatio = `${viewport.width} / ${viewport.height}`;
    el.dataset.index = i - 1;
    el.append(document.createElement('canvas'));
    pagesEl.append(el);
    const info = { el, page, viewport, width: viewport.width, height: viewport.height, pieces, segments: buildSegments(pieces) };
    el.addEventListener('pointerdown', e => pagePointer(e, i - 1));
    doc.pages.push(info);
    observer.observe(el);
  }
  $('#toolbar').hidden = false;
  if (!doc.pages.some(p => p.pieces.length)) status('Este PDF no tiene texto seleccionable (parece escaneado). Coloca las firmas tocándolas en la lista.');
  else if (signatures.length) autoSign();
  else status('PDF abierto. Agrega firmas para colocarlas automáticamente.');
}

// Las páginas se dibujan cuando se acercan a la pantalla, para no agotar la memoria del celular.
const observer = new IntersectionObserver(entries => {
  for (const entry of entries) if (entry.isIntersecting) renderPage(Number(entry.target.dataset.index));
}, { rootMargin: '600px' });

function renderPage(index) {
  const p = doc.pages[index];
  return p.rendering ||= (async () => {
    const canvas = $('canvas', p.el);
    const scale = Math.min(Math.max(p.el.clientWidth, 600) * (window.devicePixelRatio || 1) / p.width, 3);
    const viewport = p.page.getViewport({ scale });
    canvas.width = viewport.width;
    canvas.height = viewport.height;
    await p.page.render({ canvas, viewport }).promise;
  })();
}

$('#pdfInput').onchange = e => {
  const file = e.target.files[0];
  e.target.value = '';
  if (file) load(file).catch(err => status(friendlyError(err)));
};

/* ---------- Firmas sobre la página ---------- */

function add(item) {
  item.id = nextId++;
  item.group ??= item.id;
  items.push(item);
  draw(item);
  return item;
}

function remove(filter) {
  items = items.filter(i => {
    if (!filter(i)) return true;
    i.el.remove();
    return false;
  });
  if (selected && !items.includes(selected)) select(null);
}

function autoSign() {
  if (!signatures.length) return status('Primero agrega firmas en "Mis firmas".');
  const matches = findMatches(doc.pages, signatures);
  if (matches.length || items.some(i => i.auto)) commit();
  remove(i => i.auto);
  let review = 0;
  for (const m of matches) {
    const p = doc.pages[m.page];
    if (!m.sure) review++;
    add({ type: 'sig', auto: true, review: !m.sure, page: m.page, sigId: m.sig.id, blob: m.sig.blob, url: m.sig.url, ...placeSignature(m, p.segments, m.sig.aspect, p.width, p.height) });
  }
  const found = new Set(matches.map(m => m.sig));
  const missing = signatures.filter(s => !found.has(s)).map(s => s.name);
  const lines = [matches.length ? `Se colocaron ${matches.length} firma(s) en la(s) página(s) ${[...new Set(matches.map(m => m.page + 1))].sort((a, b) => a - b).join(', ')}.` : 'No se encontró ningún nombre que coincida con tus firmas.'];
  if (review) lines.push(`Revisa las ${review} marcadas en naranja: la coincidencia no es exacta.`);
  if (missing.length) lines.push('Sin coincidencia: ' + missing.join(', '));
  if (signatures.some(s => !nameTokens(s.name).length)) lines.push('Hay firmas sin un nombre utilizable; renómbralas en la lista.');
  status(lines.join('\n'));
  if (matches.length) items.find(i => i.auto).el.scrollIntoView({ block: 'center', behavior: 'smooth' });
}

function visiblePage() {
  const mid = window.innerHeight / 2;
  const distance = p => {
    const r = p.el.getBoundingClientRect();
    return r.top <= mid && r.bottom >= mid ? 0 : Math.min(Math.abs(r.top - mid), Math.abs(r.bottom - mid));
  };
  return doc.pages.reduce((best, p, i) => (distance(p) < distance(doc.pages[best]) ? i : best), 0);
}

// Punto central de la parte visible de una página, en puntos.
function visibleCenter(index) {
  const p = doc.pages[index], r = p.el.getBoundingClientRect();
  const y = (Math.max(r.top, 0) + Math.min(r.bottom, window.innerHeight)) / 2;
  return { x: p.width / 2, y: Math.min(Math.max((y - r.top) / r.height * p.height, 20), p.height - 20) };
}

function addManual(sig) {
  if (!doc) return status('Primero abre un PDF.');
  const page = visiblePage(), c = visibleCenter(page);
  let w = 130, h = w * sig.aspect;
  if (h > 70) { h = 70; w = h / sig.aspect; }
  commit();
  select(add({ type: 'sig', page, sigId: sig.id, blob: sig.blob, url: sig.url, x: c.x - w / 2, y: c.y - h / 2, w, h }));
}

/* ---------- Texto ---------- */

const CSS_FONTS = { sans: 'Arial, Helvetica, sans-serif', serif: '"Times New Roman", Times, serif', mono: '"Courier New", Courier, monospace' };
const textItem = props => ({ type: 'text', size: 11, font: 'sans', bold: false, color: '#000000', ...props });

function setMode(value) {
  mode = value;
  pagesEl.querySelectorAll('.hit').forEach(h => h.remove());
  doc?.pages.forEach(p => p.el.classList.toggle('placing', mode === 'text'));
  $('#replaceBtn').classList.toggle('on', mode === 'replace');
  $('#textBtn').classList.toggle('on', mode === 'text');
  if (mode === 'replace') {
    doc.pages.forEach((p, page) => p.pieces.forEach(piece => {
      const hit = document.createElement('button');
      hit.className = 'hit';
      hit.title = piece.str;
      place(hit, p, { x: piece.x, y: piece.y - piece.size * 0.9, w: piece.w, h: piece.size * 1.15 });
      hit.onclick = () => replacePiece(page, piece);
      p.el.append(hit);
    }));
    status('Toca el texto que quieres cambiar (fecha, nombre…).');
  } else if (mode === 'text') status('Toca el lugar de la página donde quieres escribir.');
}

// Color del papel junto al texto, para que el parche no se note.
function paperColor(page, x, y) {
  const p = doc.pages[page], canvas = $('canvas', p.el);
  const px = Math.round(x / p.width * canvas.width), py = Math.round(y / p.height * canvas.height);
  const d = canvas.getContext('2d').getImageData(Math.max(px, 0), Math.max(py, 0), 1, 1).data;
  return d[3] < 250 ? '#ffffff' : '#' + [d[0], d[1], d[2]].map(v => v.toString(16).padStart(2, '0')).join('');
}

async function replacePiece(page, piece) {
  setMode(null);
  await renderPage(page);
  const box = { x: piece.x - 0.5, y: piece.y - piece.size * 0.95, w: piece.w + 1, h: piece.size * 1.25 };
  commit();
  const cover = add({ type: 'cover', page, ...box, color: paperColor(page, box.x - 2, box.y + box.h / 2) });
  select(add(textItem({ page, group: cover.group, x: piece.x, y: piece.y - piece.size * 0.95, text: piece.str, size: Math.round(piece.size * 2) / 2, font: piece.font })));
  status('Edita el texto en la barra. Lo original queda tapado, no borrado del archivo.');
  $('#pText').focus();
  $('#pText').select();
}

function pagePointer(e, page) {
  if (e.target.closest('.item, .hit')) return;
  if (mode !== 'text') return select(null);
  e.preventDefault();
  const p = doc.pages[page], r = p.el.getBoundingClientRect();
  const x = (e.clientX - r.left) / r.width * p.width, y = (e.clientY - r.top) / r.height * p.height;
  commit();
  const item = add(textItem({ page, x, y: y - 8, text: pendingText || 'Texto' }));
  pendingText = null;
  setMode(null);
  select(item);
  $('#pText').focus();
  $('#pText').select();
}

$('#replaceBtn').onclick = () => setMode(mode === 'replace' ? null : 'replace');
$('#textBtn').onclick = () => { pendingText = null; setMode(mode === 'text' ? null : 'text'); };
$('#dateBtn').onclick = () => {
  setMode('text');
  pendingText = new Date().toLocaleDateString('es', { day: 'numeric', month: 'long', year: 'numeric' });
  status('Toca el lugar de la página donde va la fecha.');
};
$('#autoBtn').onclick = () => { setMode(null); autoSign(); };

/* ---------- Dibujo, selección y arrastre ---------- */

function place(el, p, { x, y, w, h }) {
  el.style.left = x / p.width * 100 + '%';
  el.style.top = y / p.height * 100 + '%';
  if (w != null) el.style.width = w / p.width * 100 + '%';
  if (h != null) el.style.height = h / p.height * 100 + '%';
}

function draw(item) {
  const p = doc.pages[item.page];
  if (!item.el) {
    item.el = document.createElement('div');
    item.el.className = 'item ' + item.type;
    if (item.type === 'sig') item.el.append(Object.assign(new Image(), { src: item.url, alt: 'Firma' }));
    else item.el.append(document.createElement('span'));
    if (item.type !== 'cover') {
      const handle = Object.assign(document.createElement('div'), { className: 'handle' });
      item.el.append(handle);
      item.el.addEventListener('pointerdown', e => startDrag(e, item, e.target === handle));
    }
    p.el.append(item.el);
  }
  item.el.classList.toggle('review', !!item.review);
  item.el.classList.toggle('selected', item === selected);
  if (item.type === 'text') {
    place(item.el, p, { x: item.x, y: item.y });
    $('span', item.el).textContent = item.text;
    Object.assign(item.el.style, { fontSize: item.size / p.width * 100 + 'cqw', fontFamily: CSS_FONTS[item.font], fontWeight: item.bold ? 'bold' : 'normal', color: item.color });
  } else {
    place(item.el, p, item);
    if (item.type === 'cover') item.el.style.background = item.color;
  }
}

function startDrag(e, item, resizing) {
  e.preventDefault();
  e.stopPropagation();
  setMode(null);
  select(item);
  item.review = false;
  draw(item);
  const p = doc.pages[item.page], k = p.width / p.el.getBoundingClientRect().width;
  const from = { px: e.clientX, py: e.clientY, x: item.x, y: item.y, w: item.w, h: item.h, size: item.size, width: item.el.offsetWidth * k };
  const el = item.el;
  el.setPointerCapture(e.pointerId);
  let recorded = false;
  el.onpointermove = ev => {
    if (!recorded) { recorded = true; commit(); } // solo si de verdad se mueve
    const dx = (ev.clientX - from.px) * k, dy = (ev.clientY - from.py) * k;
    if (!resizing) {
      item.x = Math.min(Math.max(from.x + dx, -10), p.width - 10);
      item.y = Math.min(Math.max(from.y + dy, -10), p.height - 10);
    } else {
      const factor = Math.max((from.width + dx) / from.width, 0.2);
      if (item.type === 'sig') { item.w = from.w * factor; item.h = from.h * factor; }
      else { item.size = Math.min(Math.max(from.size * factor, 4), 96); $('#pSize').value = item.size.toFixed(1); }
    }
    item.auto = false;
    draw(item);
  };
  el.onpointerup = el.onpointercancel = () => { el.onpointermove = null; };
}

function select(item) {
  const old = selected;
  selected = item;
  if (old && items.includes(old)) draw(old);
  props.hidden = !item;
  if (!item) return;
  draw(item);
  const isText = item.type === 'text';
  for (const id of ['#pText', '#pSize', '#pFont', '#pColor']) $(id).hidden = !isText;
  $('#pBold').parentElement.hidden = !isText;
  if (isText) {
    $('#pText').value = item.text;
    $('#pSize').value = item.size;
    $('#pFont').value = item.font;
    $('#pBold').checked = item.bold;
    $('#pColor').value = item.color;
  }
}

let editing = null, editedAt = 0;
for (const [id, key, read] of [['#pText', 'text', e => e.value], ['#pSize', 'size', e => Math.min(Math.max(Number(e.value) || 11, 4), 96)], ['#pFont', 'font', e => e.value], ['#pBold', 'bold', e => e.checked], ['#pColor', 'color', e => e.value]]) {
  $(id).addEventListener('input', e => {
    if (!selected) return;
    // Una ráfaga de teclas cuenta como un solo cambio.
    const now = Date.now();
    if (editing !== selected || now - editedAt > 1200) commit();
    editing = selected;
    editedAt = now;
    selected[key] = read(e.target);
    draw(selected);
  });
}

$('#delBtn').onclick = () => { commit(); const g = selected.group, id = selected.id; remove(i => i.id === id || (i.type === 'cover' && i.group === g)); };
$('#allPagesBtn').onclick = () => {
  commit();
  const source = selected, from = doc.pages[source.page];
  doc.pages.forEach((p, page) => {
    if (page === source.page) return;
    const { el, id, group, auto, review, ...copy } = source;
    add({ ...copy, page, x: source.x / from.width * p.width, y: source.y / from.height * p.height });
  });
  status(`Repetido en ${doc.pages.length} página(s).`);
};
document.addEventListener('keydown', e => {
  if (selected && (e.key === 'Delete' || e.key === 'Escape') && !/INPUT|SELECT/.test(e.target.tagName)) {
    if (e.key === 'Delete') $('#delBtn').click();
    else select(null);
  }
});

/* ---------- Guardar ---------- */

const PDF_FONTS = {
  sans: ['Helvetica', 'HelveticaBold'],
  serif: ['TimesRoman', 'TimesRomanBold'],
  mono: ['Courier', 'CourierBold']
};

export async function buildSignedPdf() {
  const { PDFDocument, StandardFonts, rgb, degrees } = window.PDFLib;
  const out = await PDFDocument.load(doc.bytes);
  const pages = out.getPages();
  const images = new Map(), fonts = new Map();
  const color = hex => rgb(...[1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255));
  // Los parches van primero para que no tapen firmas ni texto.
  const ordered = [...items].sort((a, b) => (b.type === 'cover') - (a.type === 'cover'));
  let dropped = false;

  for (const item of ordered) {
    const page = pages[item.page], viewport = doc.pages[item.page].viewport;
    const rotate = degrees(viewport.rotation);
    const at = (x, y) => { const [px, py] = viewport.convertToPdfPoint(x, y); return { x: px, y: py }; };
    if (item.type === 'sig') {
      if (!images.has(item.blob)) images.set(item.blob, await out.embedPng(await item.blob.arrayBuffer()));
      page.drawImage(images.get(item.blob), { ...at(item.x, item.y + item.h), width: item.w, height: item.h, rotate });
    } else if (item.type === 'cover') {
      page.drawRectangle({ ...at(item.x, item.y + item.h), width: item.w, height: item.h, color: color(item.color), rotate });
    } else {
      const name = PDF_FONTS[item.font][item.bold ? 1 : 0];
      if (!fonts.has(name)) fonts.set(name, await out.embedFont(StandardFonts[name]));
      const font = fonts.get(name), supported = new Set(font.getCharacterSet());
      const text = [...item.text].filter(ch => supported.has(ch.codePointAt(0)) || !(dropped = true)).join('');
      page.drawText(text, { ...at(item.x, item.y + item.size * 0.95), size: item.size, font, color: color(item.color), rotate });
    }
  }
  return { bytes: await out.save(), dropped };
}

$('#exportBtn').onclick = async () => {
  setMode(null);
  select(null);
  try {
    const review = items.filter(i => i.review).length;
    if (review && !confirm(`Hay ${review} firma(s) en naranja sin revisar. ¿Guardar de todos modos?`)) return;
    status('Generando PDF…');
    const { bytes, dropped } = await buildSignedPdf();
    offer(new Blob([bytes], { type: 'application/pdf' }), baseName(doc.name) + ' - firmado.pdf');
    status(dropped ? 'PDF generado. Algunos caracteres especiales no se pudieron escribir.' : 'PDF generado.');
  } catch (err) { status(friendlyError(err)); }
};

refreshSignatures().catch(err => status(friendlyError(err)));
