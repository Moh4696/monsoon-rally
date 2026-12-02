// Tiny event bus on ctx so modules can react to time-of-day, light pod,
// restart and camera changes without importing each other.

export function createEvents() {
  const map = new Map();
  return {
    on(name, fn) {
      let l = map.get(name);
      if (!l) map.set(name, (l = []));
      l.push(fn);
      return () => {
        const i = l.indexOf(fn);
        if (i >= 0) l.splice(i, 1);
      };
    },
    emit(name, data) {
      const l = map.get(name);
      if (l) for (const fn of l.slice()) fn(data);
    },
  };
}
