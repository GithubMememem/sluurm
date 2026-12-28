// Inert extension point. Add an ordinary, authorized response policy here.
export async function onClassify({ host, window, idx, cls, store, pool }) {
  return { send: false, meta: { cls } };
}
