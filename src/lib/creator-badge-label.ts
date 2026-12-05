/** Texto accesible de la burbuja de una creadora en la columna plegada: chats sin leer y avisos, y el total que se pinta. */
export function creatorBadgeLabel(messages: number, notices: number): string {
  const unread = Math.max(0, Math.trunc(messages));
  const alerts = Math.max(0, Math.trunc(notices));
  const total = unread + alerts;
  if (total === 0) return "";
  const chats = `${unread} ${unread === 1 ? "chat sin leer" : "chats sin leer"}`;
  const avisos = `${alerts} ${alerts === 1 ? "aviso" : "avisos"}`;
  if (unread > 0 && alerts > 0) return `${total} en total: ${chats} y ${avisos}`;
  return unread > 0 ? chats : avisos;
}
