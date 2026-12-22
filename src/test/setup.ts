import '@testing-library/jest-dom';

// The same storage on every Node version: newer ones bring a `localStorage` that does not work without a file, older
// ones leave jsdom's in place, whose methods cannot be stubbed on the object.
const mem = new Map<string, string>();
const storage: Storage = {
  get length() { return mem.size; },
  clear: () => mem.clear(),
  getItem: (k) => (mem.has(k) ? mem.get(k)! : null),
  key: (i) => Array.from(mem.keys())[i] ?? null,
  removeItem: (k) => { mem.delete(k); },
  setItem: (k, v) => { mem.set(k, String(v)); },
};
Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true, writable: true });
