/**
 * Una sola ejecución a la vez. Si piden otra mientras corre, se junta en UNA repetición al terminar, y todos los que
 * pidieron mientras tanto esperan a esa repetición (así «guardé la nota y recargo» ve el dato nuevo).
 * Antes cada aviso en vivo, cada intervalo de 5 s y cada guardado lanzaban su propia lectura de la lista de chats,
 * aunque la anterior siguiera en curso: en el iPhone, con red lenta, se apilaban.
 */
export function createRefreshCoalescer(run: () => Promise<void>): () => Promise<void> {
  let running: Promise<void> | null = null;
  let followUp: Promise<void> | null = null;
  const start = (): Promise<void> => {
    const current = run().catch(() => undefined).finally(() => {
      running = null;
    });
    running = current;
    return current;
  };
  return () => {
    if (!running) return start();
    if (!followUp) {
      const waiting = running;
      const next = waiting.then(() => {
        followUp = null;
        return start();
      });
      followUp = next;
    }
    return followUp;
  };
}

/** Igual JSON = nada que repintar. La lista llega como JSON de la función de servidor, así que la comparación es exacta. */
export function sameJson(previous: string | null, value: unknown): { same: boolean; text: string } {
  const text = JSON.stringify(value);
  return { same: previous !== null && previous === text, text };
}

/** Si el JSON es idéntico al anterior, no se llama a setData (la lista no repinta). */
export function shouldPaintChatList(previousJson: string | null, list: unknown): { paint: boolean; text: string } {
  const { same, text } = sameJson(previousJson, list);
  return { paint: !same, text };
}
