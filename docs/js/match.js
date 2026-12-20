// Coincidencia entre nombres de firmas y el texto del PDF, y cálculo de la posición.
// Las coordenadas son las de la página vista, en puntos, con origen arriba a la izquierda.

const IGNORE_IN_FILE = new Set(['firma', 'firmas', 'signature', 'de', 'del', 'la', 'las', 'los', 'y', 'copia', 'sin', 'fondo', 'png', 'jpg', 'final']);
const IGNORE_IN_DOC = new Set(['ing', 'dr', 'dra', 'lic', 'sr', 'sra', 'srta', 'mg', 'mgtr', 'msc', 'mba', 'abog', 'arq', 'cpc', 'econ', 'bach', 'tec', 'prof', 'don', 'dona', 'nombre', 'nombres', 'apellidos', 'firma', 'por', 'de', 'del', 'la', 'las', 'los', 'y']);

export const normalize = s => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

export const nameTokens = name => [...new Set(normalize(name).split(' ').filter(t => t.length > 1 && !/^\d+$/.test(t) && !IGNORE_IN_FILE.has(t)))];

// Une los fragmentos de texto en segmentos de línea. Las columnas separadas quedan en segmentos distintos.
export function buildSegments(pieces) {
  const parts = [];
  for (const p of pieces) {
    // Un fragmento puede traer varias columnas separadas por muchos espacios.
    for (const m of p.str.matchAll(/\S+(?:\s{1,2}\S+)*/g)) {
      const cw = p.w / p.str.length;
      parts.push({ str: m[0], x: p.x + m.index * cw, w: m[0].length * cw, y: p.y, size: p.size });
    }
  }
  parts.sort((a, b) => a.y - b.y || a.x - b.x);
  const lines = [];
  for (const p of parts) {
    const line = lines.find(l => Math.abs(l.y - p.y) < Math.min(l.size, p.size) * 0.5);
    if (line) line.parts.push(p);
    else lines.push({ y: p.y, size: p.size, parts: [p] });
  }
  const segments = [];
  for (const line of lines) {
    let seg = null;
    for (const p of line.parts.sort((a, b) => a.x - b.x)) {
      if (!seg || p.x - seg.x1 > p.size * 1.6) {
        seg = { y: line.y, size: p.size, x0: p.x, x1: p.x + p.w, str: p.str, parts: [p] };
        segments.push(seg);
      } else {
        seg.str += (p.x - seg.x1 > p.size * 0.15 ? ' ' : '') + p.str;
        seg.x1 = Math.max(seg.x1, p.x + p.w);
        seg.size = Math.max(seg.size, p.size);
        seg.parts.push(p);
      }
    }
  }
  return segments;
}

function words(seg) {
  const cw = (seg.x1 - seg.x0) / Math.max(seg.str.length, 1);
  const out = [];
  for (const m of seg.str.matchAll(/\S+/g)) {
    for (const t of normalize(m[0]).split(' ')) {
      if (t) out.push({ t, x0: seg.x0 + m.index * cw, x1: seg.x0 + (m.index + m[0].length) * cw });
    }
  }
  return out;
}

function evaluate(tokens, list) {
  const hit = list.filter(w => tokens.includes(w.t));
  const matched = new Set(hit.map(w => w.t)).size;
  if (!matched) return null;
  const relevant = list.filter(w => w.t.length > 1 && !/^\d+$/.test(w.t) && (tokens.includes(w.t) || !IGNORE_IN_DOC.has(w.t)));
  const coverage = hit.length / Math.max(relevant.length, 1);
  const full = matched === tokens.length;
  // El documento suele traer más nombres que el archivo ("Juan Carlos Pérez Gómez" para "Juan Perez").
  const dominant = coverage >= 0.6 || (full && matched >= 2 && coverage >= 0.5 && relevant.length <= 6);
  // Con un solo nombre en el archivo, solo vale si la línea es prácticamente ese nombre.
  if (full && tokens.length === 1 && !dominant) return null;
  if (!full && !(dominant && matched >= 2 && matched / tokens.length >= 0.5)) return null;
  return { full, dominant, matched, score: (full ? 2 : 0) + coverage + matched * 0.2, x0: Math.min(...hit.map(w => w.x0)), x1: Math.max(...hit.map(w => w.x1)) };
}

// pages: [{ segments }]. signatures: [{ id, name }]. Devuelve [{ sig, page, seg, x0, x1, sure }].
export function findMatches(pages, signatures) {
  const candidates = [];
  pages.forEach((page, pageIndex) => {
    const segs = page.segments.map(seg => ({ seg, words: words(seg) }));
    for (const sig of signatures) {
      const tokens = nameTokens(sig.name);
      if (!tokens.length) continue;
      for (const s of segs) {
        let r = evaluate(tokens, s.words);
        let used = [s.seg];
        if (!r || !r.full) {
          // Nombre partido en dos líneas: nombres arriba, apellidos abajo.
          const next = segs.find(n => n.seg.y > s.seg.y && n.seg.y - s.seg.y < s.seg.size * 2 && n.seg.x0 < s.seg.x1 && n.seg.x1 > s.seg.x0);
          if (next && s.words.some(w => tokens.includes(w.t)) && next.words.some(w => tokens.includes(w.t))) {
            const joined = evaluate(tokens, [...s.words, ...next.words]);
            if (joined && joined.full && joined.dominant) { r = joined; used = [s.seg, next.seg]; }
          }
        }
        if (r) candidates.push({ ...r, sig, page: pageIndex, seg: used[0], used });
      }
    }
  });
  // Cada línea se asigna solo a la firma que mejor coincide.
  candidates.sort((a, b) => b.score - a.score);
  const taken = new Set();
  const unique = candidates.filter(c => {
    if (c.used.some(s => taken.has(s))) return false;
    c.used.forEach(s => taken.add(s));
    return true;
  });
  const result = [];
  for (const sig of signatures) {
    const own = unique.filter(c => c.sig === sig);
    const blocks = own.filter(c => c.dominant);
    if (blocks.length) result.push(...blocks.map(c => ({ ...c, sure: c.full || c.matched >= 3 })));
    else if (own.length) {
      // Solo aparece dentro de un párrafo: se propone la última mención para que se revise.
      const last = own.reduce((a, b) => (b.page > a.page || (b.page === a.page && b.seg.y > a.seg.y) ? b : a));
      result.push({ ...last, sure: false });
    }
  }
  return result;
}

// Coloca la firma centrada sobre el nombre, apoyada en la línea de firma si existe.
export function placeSignature(match, segments, aspect, pageW, pageH) {
  const { seg, x0, x1 } = match;
  let w = Math.min(Math.max((x1 - x0) * 1.1, 90), 170);
  let h = w * aspect;
  if (h > 70) { h = 70; w = h / aspect; }
  const nameTop = seg.y - seg.size * 0.9;
  const rule = segments
    .filter(s => /_{4,}|\.{6,}|-{6,}/.test(s.str) && s.y < seg.y && seg.y - s.y < seg.size * 3.5 && s.x0 < x1 && s.x1 > x0)
    .sort((a, b) => b.y - a.y)[0];
  const bottom = rule ? rule.y + h * 0.15 : nameTop + h * 0.1;
  const center = rule ? (rule.x0 + rule.x1) / 2 : (x0 + x1) / 2;
  return {
    x: Math.min(Math.max(center - w / 2, 0), pageW - w),
    y: Math.min(Math.max(bottom - h, 0), pageH - h),
    w, h
  };
}
