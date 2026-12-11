let dbPromise

function db() {
  dbPromise ??= new Promise((resolve, reject) => {
    const req = indexedDB.open('flipbook', 1)
    req.onupgradeneeded = () => {
      for (const name of ['media', 'takes', 'frames']) req.result.createObjectStore(name)
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
  return dbPromise
}

async function tx(store, mode, fn) {
  const d = await db()
  return new Promise((resolve, reject) => {
    const t = d.transaction(store, mode)
    const req = fn(t.objectStore(store))
    t.oncomplete = () => resolve(req?.result)
    t.onerror = () => reject(t.error)
  })
}

export const idb = {
  get: (store, key) => tx(store, 'readonly', (s) => s.get(key)),
  put: (store, key, value) => tx(store, 'readwrite', (s) => s.put(value, key)),
  del: (store, key) => tx(store, 'readwrite', (s) => s.delete(key)),
  all: (store) => tx(store, 'readonly', (s) => s.getAll()),
  delPrefix: (store, prefix) =>
    tx(store, 'readwrite', (s) => s.delete(IDBKeyRange.bound(prefix, prefix + '\uffff'))),
}

const KEY = 'flipbook.v1'

export function loadState(defaults) {
  try {
    return { ...defaults, ...JSON.parse(localStorage.getItem(KEY)) }
  } catch {
    return defaults
  }
}

export function saveState(state) {
  localStorage.setItem(KEY, JSON.stringify(state))
}
