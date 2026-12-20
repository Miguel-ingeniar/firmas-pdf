// Biblioteca de firmas guardada solo en este dispositivo (IndexedDB).
let dbPromise;
function db() {
  return dbPromise ||= new Promise((ok, fail) => {
    const r = indexedDB.open('firmas-pdf', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('signatures', { keyPath: 'id' });
    r.onsuccess = () => ok(r.result);
    r.onerror = () => fail(r.error);
  });
}

async function run(mode, action) {
  const tx = (await db()).transaction('signatures', mode);
  const request = action(tx.objectStore('signatures'));
  return new Promise((ok, fail) => {
    tx.oncomplete = () => ok(request.result);
    tx.onerror = () => fail(tx.error);
  });
}

export const listSignatures = () => run('readonly', s => s.getAll());
export const saveSignature = sig => run('readwrite', s => s.put(sig));
export const deleteSignature = id => run('readwrite', s => s.delete(id));
