/**
 * Dos llamadas iguales a la vez comparten la misma promesa (la ficha y la lista piden el mismo gasto al mismo tiempo).
 * La entrada se borra al terminar, con éxito o con error: no es una caché, solo evita el trabajo duplicado en vuelo.
 */
export function createSingleFlight<T>() {
  const flights = new Map<string, Promise<T>>();
  return {
    run(key: string, work: () => Promise<T>): Promise<T> {
      const running = flights.get(key);
      if (running) return running;
      const promise = (async () => work())().finally(() => {
        if (flights.get(key) === promise) flights.delete(key);
      });
      flights.set(key, promise);
      return promise;
    },
    size: () => flights.size,
  };
}
