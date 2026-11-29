// Service worker de Fanlink: solo muestra avisos del sistema y abre el chat al pulsarlos.
// No guarda nada en caché ni toca las peticiones: la app funciona igual sin él.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const data = event.notification.data || {};
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const target = windows[0];
    if (target) {
      await target.focus();
      target.postMessage({ type: "fanlink:open-chat", creatorId: data.creatorId || null, threadKey: data.threadKey || null, fanKey: data.fanKey || null });
      return;
    }
    await self.clients.openWindow("/mensajes");
  })());
});
