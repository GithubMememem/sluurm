export function createStore({ db } = {}) {
  if (!db) {
    const records = new Map();
    return {
      async get(host, window) { return records.get(`anubis:v1:${host}:${window}`) || null; },
      async update(host, window, fn) {
        const key = `anubis:v1:${host}:${window}`;
        const current = records.get(key) || { uaIdx: null, state: "ok", banned: [], ts: Date.now() };
        const next = fn(structuredClone(current));
        records.set(key, next); return next;
      },
      async drop(host, window) { records.delete(`anubis:v1:${host}:${window}`); },
      async records(prefix = "anubis:v1:") { return [...records].filter(([key]) => key.startsWith(prefix)).map(([key,value]) => ({ key, ...value })); }
    };
  }
  db.exec("CREATE TABLE IF NOT EXISTS anubis_skip_state (k TEXT PRIMARY KEY, value_json TEXT NOT NULL)");
  const read = db.prepare("SELECT value_json FROM anubis_skip_state WHERE k=?");
  const write = db.prepare("INSERT INTO anubis_skip_state(k,value_json) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET value_json=excluded.value_json");
  const remove = db.prepare("DELETE FROM anubis_skip_state WHERE k=?");
  const list = db.prepare("SELECT k,value_json FROM anubis_skip_state WHERE k LIKE ?");
  const keyOf = (host, window) => `anubis:v1:${host}:${window}`;
  return {
    async get(host, window) { const row = read.get(keyOf(host, window)); return row ? JSON.parse(row.value_json) : null; },
    async update(host, window, fn) {
      const tx = db.transaction(() => {
        const key = keyOf(host, window), row = read.get(key);
        const current = row ? JSON.parse(row.value_json) : { uaIdx: null, state: "ok", banned: [], ts: Date.now() };
        const next = fn(current);
        write.run(key, JSON.stringify(next)); return next;
      });
      return tx.immediate();
    },
    async drop(host, window) { remove.run(keyOf(host, window)); },
    async records(prefix = "anubis:v1:") { return list.all(prefix.replace(/[\\%_]/g, "\\$&") + "%").map(row => ({ key: row.k, ...JSON.parse(row.value_json) })); }
  };
}
