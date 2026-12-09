// Controllable fixture input. It does not report OS or internet connectivity.
export function createFixtureConnectivity(initiallyOnline = true) {
  let online = initiallyOnline;
  const listeners = new Set<() => void>();
  return {
    isOnline: () => online,
    setOnline(next: boolean) {
      if (online === next) return;
      online = next;
      for (const listener of listeners) listener();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}
