import * as pdfjs from '../vendor/pdfjs/pdf.min.mjs';

pdfjs.GlobalWorkerOptions.workerSrc = new URL('../vendor/pdfjs/pdf.worker.min.mjs', import.meta.url).href;
const asset = dir => new URL(`../vendor/pdfjs/${dir}/`, import.meta.url).href;

export { pdfjs };
export const $ = (sel, root = document) => root.querySelector(sel);

// pdf.js se queda con el búfer que recibe, por eso se le entrega una copia.
export function openPdf(bytes) {
  return pdfjs.getDocument({
    data: bytes.slice(),
    cMapUrl: asset('cmaps'), cMapPacked: true,
    standardFontDataUrl: asset('standard_fonts'),
    wasmUrl: asset('wasm'), iccUrl: asset('iccs')
  }).promise;
}

export const toBlob = (canvas, type, quality) =>
  new Promise((ok, fail) => canvas.toBlob(b => (b ? ok(b) : fail(new Error('No se pudo generar la imagen'))), type, quality));

export const baseName = name => name.replace(/\.[^.]+$/, '');

export function friendlyError(e) {
  const msg = String(e && e.message || e);
  if (/encrypt|password/i.test(msg)) return 'El PDF está protegido con contraseña o tiene restricciones. Quítale la protección y vuelve a intentar.';
  return 'No se pudo procesar el archivo: ' + msg;
}

let current = null;
const panel = $('#result');

export function offer(blob, name) {
  current = new File([blob], name, { type: blob.type });
  $('span', panel).textContent = 'Listo: ' + name;
  $('#shareBtn').hidden = !(navigator.canShare && navigator.canShare({ files: [current] }));
  panel.hidden = false;
}

$('#dlBtn').onclick = () => {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(current);
  a.download = current.name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
};
$('#shareBtn').onclick = () => navigator.share({ files: [current] }).catch(() => {});
$('#closeBtn').onclick = () => { panel.hidden = true; };
