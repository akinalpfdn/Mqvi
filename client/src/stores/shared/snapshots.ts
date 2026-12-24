// Hold changes only while a read is pending. Different pages may overlap, but a
// successful newer read of the same page supersedes any older outstanding one.
type Change<T> = (state: T) => T;
type Read<T> = { key: string; page: string; changes: Change<T>[]; touched: Set<string> };

export function snapshots<T>() {
  const pending = new Set<Read<T>>();
  return {
    cancel(key: string) {
      for (const read of pending) if (read.key === key) pending.delete(read);
    },
    cancelAll: () => pending.clear(),
    record(key: string, change: Change<T> | undefined, id?: string, page?: string) {
      for (const read of pending) {
        if (read.key !== key || (page !== undefined && read.page !== page)) continue;
        if (change) read.changes.push(change);
        if (id) read.touched.add(id);
      }
    },
    begin(key: string, page = "") {
      const read: Read<T> = { key, page, changes: [], touched: new Set() };
      pending.add(read);
      return {
        unchanged: (id: string) => pending.has(read) && !read.touched.has(id),
        pending: () => pending.has(read),
        apply(value: T) {
          for (const prior of pending) {
            if (prior === read) break;
            if (prior.key === key && prior.page === page) pending.delete(prior);
          }
          return read.changes.reduce((current, change) => change(current), value);
        },
        close: () => pending.delete(read),
      };
    },
  };
}
