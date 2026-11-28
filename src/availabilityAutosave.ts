type PendingWrite = { revision: symbol; tail: Promise<void> };
const pendingWrites = new Map<string, PendingWrite>();

// Separate screens share the same queue so leaving and reopening an account
// cannot send a newer setting ahead of an in-flight setting for that account.
export function saveLatestAvailability<T>(key: string, write: () => Promise<T>): Promise<T | undefined> {
  const current = pendingWrites.get(key);
  const revision = Symbol();
  const result = (current?.tail ?? Promise.resolve()).then(() => {
    if (pendingWrites.get(key)?.revision === revision) return write();
  });
  const settle = () => {
    if (pendingWrites.get(key)?.revision === revision) pendingWrites.delete(key);
  };
  pendingWrites.set(key, { revision, tail: result.then(settle, settle) });
  return result;
}
