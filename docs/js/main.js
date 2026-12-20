import './sign.js';
import './tools.js';

document.querySelector('#tabs').onclick = e => {
  const tab = e.target.dataset.tab;
  if (!tab) return;
  document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('active', b === e.target));
  document.querySelectorAll('.tab').forEach(s => s.classList.toggle('active', s.id === tab));
  document.querySelector('#result').hidden = true;
};

// Permite usar la app sin internet.
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
// Pide al navegador que no borre las firmas guardadas al liberar espacio.
navigator.storage?.persist?.().catch(() => {});
