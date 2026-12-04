# Propuesta de diseño: caché en el navegador del CRM Fanlink

Estado: **propuesta, sin implementar**. Sin PR, sin push, sin merge, sin tocar `main`.
Base analizada: clon fresco de `fanlinkes-jpg/fanlink`, rama `main`, commit `2e583b9` (3 dic 2026, 22:35 hora de Madrid). No se ha usado la copia antigua.
Todo lo que sigue sale de leer el código. Lo que no he podido comprobar está en el apartado 8.

---

## 0. Resumen ejecutivo

1. **TanStack Query ya es dependencia pero no se usa.** `package.json` declara `@tanstack/react-query ^5.101.0` (bloqueada en 5.104.1 en `package-lock.json`) y no hay ningún `import` de ella en `src/` ni `server/`. No hay `QueryClient`. Se puede adoptar sin añadir otra librería de estado.
2. **Hoy no se guarda nada de datos en el navegador.** Solo hay preferencias en `localStorage`/`sessionStorage`. Cada pantalla pide sus datos al montar y arranca vacía.
3. **El problema de navegar entre pestañas está en la estructura.** Cada ruta envuelve su propio `<AppShell>` (9 rutas), así que al cambiar de pestaña se desmonta un shell y se monta otro. Con él se reinician `SessionSync`, el carril de creadoras y los hooks de cada página, que vuelven a pedir todo desde cero.
4. **Hay muchos sondeos que repiten la misma petición** (detalle en 1.2). El mayor es `loadWorkspace`, que baja el estado compartido entero cada 4 s por pestaña aunque la versión no haya cambiado.
5. **Recomendación:**
   - `QueryClient` único con `PersistQueryClientProvider` y persistencia en **IndexedDB** con `idb-keyval`, una base por usuario.
   - El estado compartido (`useCrm` + permisos) **no** pasa a Query: sigue con su fusión a tres bandas actual y solo se le añade un snapshot en IndexedDB para arrancar al instante.
   - Los chats se muestran desde caché al instante, pero **siempre se revalidan** (`staleTime: 0`) y el servidor manda: lo que llega reemplaza lo guardado.
   - Los binarios no se guardan en IndexedDB. Las miniaturas ya pasan por proxies con `Cache-Control: private`, y eso lo gestiona la caché HTTP del navegador.
6. **Backend:** nada es imprescindible para la fase 1. Para ahorrar de verdad ancho de banda hacen falta contratos nuevos (apartado 5); el más rentable es `loadWorkspace` con versión (`notModified`).

---

## 1. Estado actual (con rutas reales)

### 1.1 Stack y estado en cliente

| Qué | Dónde | Hecho comprobado |
|---|---|---|
| Framework | `package.json` | TanStack Start + Router, Vite 8, React 19, Tailwind 4, Zustand 5. |
| TanStack Query | `package.json` | Declarada, sin uso. No hay `QueryClientProvider` en `src/routes/__root.tsx` ni en `src/router.tsx`. |
| Estado compartido | `src/lib/crm.ts` (`useCrm`, línea 404; `freshData`, ~185) | Store de Zustand. Contiene creadoras, empleados, listas, guiones, campañas, `dashboardConfig`, `teamAccess`, etc. |
| PGLite | `src/lib/db.ts`, `package.json` | Solo servidor: Neon si hay `DATABASE_URL`, si no PGLite local. No corre en el navegador. |
| API | `src/lib/of-sessions.ts` y otros `*-api.ts` | Funciones de servidor con `createServerFn` de TanStack Start, con `authMiddleware`. Algunas GET, muchas POST. |
| Rutas HTTP propias | `src/routes/api/*.ts` | `chat-live` (SSE), `chat-media`, `vault-media`, `vault-query`, `vault-send`, `vault-upload`, `staff-login`, `auth/$`, etc. |
| Service worker | `public/sw.js` | Solo avisos y abrir el chat. Dice explícitamente que no guarda nada en caché. |
| Manifest | `src/routes/__root.tsx` | `/__grok/manifest.webmanifest` y `apple-touch-icon`: se puede instalar como app. |

### 1.2 Cómo se piden hoy los datos

**Estado compartido y permisos (creadoras, equipo, ajustes)**
- `src/lib/workspace.ts`: `loadWorkspace` (línea 52, GET) devuelve `{ state, version, access }`. `saveWorkspace` (línea 73, POST) guarda con `expectedVersion`.
- `access` es el `teamAccess` (rol, `perms`, `creatorIds`, nombre). El servidor filtra el estado por permisos con `scopeWorkspaceFor`.
- `src/components/session-sync.tsx` (montado en `src/components/app-shell.tsx:124`): hace `pull()` al montar y luego cada `workspacePollMs(...)`. Eso son **4 s** en calma (`WORKSPACE_POLL_BASE_MS` en `src/lib/user-error.ts`), con espera creciente solo si hay fallos. No mira la visibilidad de la pestaña y no hay comprobación de versión barata: siempre baja el JSON entero.
- Hasta que `workspaceReady` y `teamAccess` existen, `AppShell` pinta `<Splash />` («Cargando operación…»). Es decir, **al reabrir el panel se espera a la red para ver cualquier cosa**.
- Sincronización multiusuario: `src/lib/workspace-sync.ts` hace una **fusión a tres bandas** (`mergeValue`, `createWorkspaceSaver`) y `conflictNotice(...)` devuelve siempre `null`, o sea, ya no hay avisos de conflicto. `src/lib/workspace-store.ts` aplica la versión optimista en servidor (`commitWorkspace`).
- Migración antigua: `session-sync.tsx` lee `localStorage["fanlink-management-v2"]` una sola vez y lo borra.

**Creadoras y sesiones de OnlyFans (solo estado, nunca cookies)**
- `listCreatorSessions` (`src/lib/of-sessions.ts:48`) vía `src/lib/use-creator-sessions.ts`: hook con `useState`, sondeo de 2 s si hay login en curso y 15 s en calma (`src/lib/session-poll.ts`), parado con la pestaña oculta. **Cada uso del hook abre su propio sondeo**: `src/components/creator-rail.tsx:14` y las páginas (`creators-page.tsx:61`, `connect-creator-flow.tsx:53`, `proxys-page.tsx:7`, etc.).
- `listCreatorReads` (`of-sessions.ts:263`) vía `src/lib/use-of-reads.ts`: `setInterval` de 15 s, **sin mirar visibilidad**.
- `listDashboard` (`of-sessions.ts:373`), `getDashboardInsights` (`:674`) y `listTeamMetrics` (`:622`): dashboard.

**Chats y fans**
- `listCreatorChats` (`of-sessions.ts:292`, GET): devuelve en una sola respuesta hilos, mensajes resumidos, `pending` (cola de salida), notas, perfiles, flags, estado de cuentas y `ofChatUnread`. En servidor lo arma `listCreatorChatViews` en `src/lib/of-sessions-runtime.server.ts:1291`, desde el espejo en base de datos, sin llamar a OnlyFans en esa petición. Con `open` incluye los mensajes recientes completos del hilo abierto; el resto va resumido (`DIGEST_BODY_CHARS = 500`, `server/of-sessions/sync/chat-store.ts`).
- Quién la pide:
  - `src/features/real-chats.tsx:612` (`refresh`), con `setInterval` de **5 s** (línea 645).
  - `src/lib/use-chat-unread-total.ts`, **cada 20 s**, desde `AppShell` (`app-shell.tsx:244`) para el contador del menú. Mismo endpoint, segunda petición en paralelo.
- Tiempo real: `real-chats.tsx:1048` abre `new EventSource("/api/chat-live?creatorId&threadKey")`, solo mientras `RealChatsPage` está montada. El servidor (`src/routes/api/chat-live.ts`) emite `event: chats` con un `cursor` cuando cambia `greatest(max(of_chat_message.synced_at), max(of_chat_thread.synced_at), max(of_fan_note.updated_at))`, comprobado cada `LIVE_PUSH_MS = 2000` (`server/of-sessions/sync/live.ts`). El cliente **ignora el cursor** y solo llama a `refresh()`. Además, abrir la conexión le dice al servidor que hay una bandeja abierta y qué hilo vigilar (`noteInboxOpen`, `noteThreadWatch`, `kickInboxWatch`).
- Historial del hilo: `readThreadHistory` (`of-sessions.ts:460`, hasta 2000 mensajes, `listThreadHistory` en `chat-store.ts:1145`). El cliente lo acumula con `keepThread`/`rememberThreadMessages` (`real-chats.tsx:236`, `src/lib/chat-history.ts:12`), que **solo suma, no borra** lo que ya se vio.
- Más antiguos: `loadOlderMessages` (`of-sessions.ts:452`) y `loadMoreChats` (`:468`) disparan lecturas a OnlyFans.
- **Buscador:** `searchCreatorChats` (`of-sessions.ts:476`, POST) consulta OnlyFans. `real-chats.tsx:1557` lo llama con 500 ms de debounce además del filtro local (`filterChatFans`, `mergeChatSearchHits`).
- Fichas de fan: `listChatFanCards` (`of-sessions.ts:272`, POST, por lotes de hilos visibles) vía `src/lib/use-chat-fan-cards.ts` (cada 15 s). `readFanPurchases` (`:436`), `readVisibleFanSpend` (`:420`).
- Notificaciones: `listCreatorNoticeBadges` (`src/lib/of-notifications.ts:136`) vía `use-creator-notice-badges.ts`, cada 20 s, y se usa en dos sitios a la vez (`creator-rail.tsx`, `real-chats.tsx:481`).
- Permiso de envío: `chatSendAccess` (`of-sessions.ts:413`).
- Cola de salida visible para el equipo: viene en `pending` de `listCreatorChats`. El cliente la sincroniza con `chatSendSession` (`src/lib/chat-send-session.ts`).

**Bóveda**
- `queryVaultMirror` (`of-sessions.ts:549`, POST) → `src/lib/vault-runtime.server.ts` → `queryVaultForActor` (`server/of-sessions/sync/vault-query.ts`). Devuelve `{ lists, items: VaultCard[], query }`. **Efecto lateral:** con `remember !== false` guarda el filtro del usuario en servidor (`saveVaultQuery`). Se usa en `src/features/vault-browser.tsx:150` y `:190` y en `src/features/vault-pro/vault-pro-page.tsx:169`.
- `VaultCard` incluye `history: VaultHistoryView[]` (pesado) y etiquetas ya formateadas. **No lleva URLs de imagen**: las miniaturas salen de `chatMediaSrc`/`vaultMediaSrc` (`src/lib/chat-media.ts`), que apuntan a los proxies `/api/chat-media` y `/api/vault-media`.
- `readChatVault` (`of-sessions.ts:487`): página de bóveda para el chat y el masivo (`real-chats.tsx:1368`, `mass-media-picker.tsx:53`). Devuelve solo `{id,title,kind}`, `hasMore`, `nextOffset`, `cached`. Con `refresh: true` fuerza una lectura a OnlyFans.
- `readVaultProStats` y `readVaultProGate` (`src/lib/vault-pro-api.ts:25` y `:33`).
- Binarios: `src/routes/api/vault-media.ts` y `chat-media.ts`. Cabeceras en `server/of-sessions/http/vault-http.ts`: `private, max-age=300` para respuestas 200 sin rango (líneas 239 y 279) y `private, no-store` para rangos y manifiestos de vídeo. Es decir, **la caché HTTP del navegador ya guarda miniaturas y fotos 5 minutos**.

### 1.3 Qué hay hoy en el navegador (y qué es sensible)

`localStorage` (todo preferencias, ningún dato de negocio):
- `fanlink-management-v2`: migración antigua, se borra tras importarla (`session-sync.tsx`).
- `fanlink.chat.marks`: chats ocultos y silenciados (`real-chats.tsx:223`). **No lleva el id de usuario**: dos personas en el mismo navegador comparten esa lista. Es un hallazgo aparte, no de la caché.
- `fanlink.mensajes.creator` (`src/lib/inbox-scope.ts`), `fanlink.sidebar-expanded` (`app-sidebar.tsx`), `fanlink:dash:basis` y `fanlink:dash:columns` (`dashboard-insights.tsx`), `fanlink:ia:categoria` e `idioma` (`enhance-panel.tsx`), alertas (`live-alerts.tsx`), y las de `src/lib/ui-prefs.ts` (estas sí por usuario vía `bindUiUser`).

`sessionStorage`: `fanlink:mass-preset`, `open-thread` (`src/lib/open-thread.ts`), `fanlink:error-retries`, y **`grok-auth.bearer-token`**: solo en la vista previa embebida (`src/lib/auth/client.ts:46-66`); fuera de ella queda vacío.

IndexedDB / Cache API: **nada**. PGLite: solo servidor.

**Dónde viven las sesiones y cookies (a excluir):**
- Sesión del equipo (better-auth): cookie, con `__Host-grok_gate_session` como marcador (`src/lib/auth/gate-session-marker.ts`). Cierre de sesión en `signOut` (`src/lib/auth/client.ts:222`), en `src/lib/auth/gates.tsx:140-147` y en `DELETE /api/staff-login`. Login de equipo: `src/routes/login.tsx:21` (`POST /api/staff-login`).
- Sesiones de OnlyFans (cookies, `storage state`, perfiles de Chromium, proxys): **solo servidor**: `server/of-sessions/sessions/storage-state.ts`, `session-manager.ts`, `profile-cache.ts`, `server/of-sessions/proxy.ts` (los proxys van en `proxies/<id>.bin`, leídos con una clave de sesión en `of-sessions-runtime.server.ts`).
- El cliente solo ve vistas sin cookies: `CreatorSessionView` (`of-sessions.ts:15`, el comentario dice «No incluye cookies»). Aun así esa vista trae `proxyLabel` (`protocolo://host` del proxy, solo para la dueña), `identityUserId`, `lastError` e `identityReason`. **Eso no debe persistirse** (apartado 3).

---

## 2. Diseño

### 2.1 Principios

1. **La caché es una copia de lectura, nunca la fuente.** El servidor manda; lo que llega reemplaza lo guardado.
2. **Mostrar rápido, verificar siempre en lo que importa.** Chats e hilo abierto: pintar desde caché y revalidar en el acto.
3. **Una sola petición por dato**, compartida entre sitios (carril, página, contador del menú).
4. **El estado compartido no se toca**: su fusión a tres bandas ya resuelve varias sesiones sin avisos. Solo se persiste un snapshot para arrancar.
5. **Nada de lo sensible sale del servidor** y todo se borra al cerrar sesión.

### 2.2 QueryClient

Un único `QueryClient` en el navegador, creado en `useState` dentro de un `QueryProvider` nuevo (`src/lib/query/provider.tsx`). Se monta en `__root.tsx` **dentro** de `AuthProvider` y envolviendo `<Outlet />`. Así el cliente sobrevive al cambio de ruta aunque cada ruta tenga su `AppShell`. En servidor (SSR) no se persiste nada: el shell es `ClientOnly`, así que las consultas solo corren en el navegador.

Valores por defecto (cada dominio los afina):

```ts
defaultOptions: {
  queries: {
    staleTime: 15_000,
    gcTime: 24 * 3600_000,          // >= maxAge del persister, si no se purga antes de guardar
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
    refetchIntervalInBackground: false, // móvil: no gastar batería ni datos con la pestaña oculta
    retry: (n, err) => n < 2 && isTransientError(err),   // reutiliza src/lib/user-error.ts
  },
}
```

`src/lib/user-error.ts` ya clasifica errores transitorios (`isTransientError`) y da mensajes limpios (`friendlyError`): se reutilizan, no se duplican.

### 2.3 Persistencia: IndexedDB con `idb-keyval`

**Recomendación:** `@tanstack/react-query-persist-client` con un persister propio sobre `idb-keyval` (una base IndexedDB por usuario, un registro por cliente).

Dependencias nuevas (versiones vistas en npm hoy): `idb-keyval 6.3.0`, `@tanstack/react-query-persist-client 5.108.4`. Ojo: ese paquete exige `@tanstack/react-query ^5.108.4` como peer y el lock está en 5.104.1, así que hay que subir `react-query` a 5.108.x (el rango `^5.101.0` del `package.json` ya lo permite).

**Por qué IndexedDB y no Cache API:**
- La mayoría de funciones de servidor del CRM son **POST** (`listChatFanCards`, `searchCreatorChats`, `queryVaultMirror`, `readChatVault`, `readVaultProStats`…). La Cache API solo casa peticiones GET, así que no puede guardarlas.
- Lo que queremos guardar es JSON de aplicación con reglas propias (recortar, caducar, expulsar los menos usados, borrar por creadora). IndexedDB guarda objetos y permite borrar la base entera de un golpe al cerrar sesión.
- La Cache API es buena para respuestas HTTP de binarios, y ahí ya trabaja la caché HTTP del navegador con los proxies de medios (`private, max-age`). No hay que duplicarla.
- Un service worker que cachee datos autenticados añade riesgo (`public/sw.js` hoy declara que no cachea) y no aporta aquí.

**Por qué `idb-keyval` y no `localStorage`:** `localStorage` es síncrono (bloquea el hilo en móvil), tiene unos 5 MB y guarda solo strings. `idb-keyval` pesa poco, es asíncrono y guarda objetos con structured clone.

**Estable o experimental:** el persister de cliente entero (`persistQueryClient`) es estable pero serializa **todo el caché** en cada guardado. Con el recorte previo de 2.4 y un throttle de 3-5 s es aceptable. TanStack también trae `experimental_createQueryPersister` (una clave por consulta, restauración perezosa, `buster`, `maxAge`, `filters`; verificado en `@tanstack/query-persist-client-core 5.108.4`), más escalable pero marcado como experimental. **Propuesta:** empezar con el persister de cliente entero (fase 1) y migrar a por-consulta solo si, midiendo, el blob supera unos 2-3 MB o el guardado se nota en móviles lentos.

**Un usuario por navegador a la vez.** La base se llama `fanlink-cache-<hash(userId)>`. Al arrancar con otro usuario, se borran todas las demás bases `fanlink-cache-*` y se crea la nueva. Registro de nombres en una base mínima `fanlink-cache-index`. Esto evita datos de la persona anterior en un móvil o equipo compartido.

**Antes de pintar nada, hay usuario verificado.** La restauración solo ocurre cuando `useCurrentUserState()` ya resolvió (`isPending === false` y hay usuario), igual que ya esperan `SignInGate`/`gates.tsx`. Mientras no hay usuario no se abre ninguna base y no se pinta nada guardado.

**Sobre la agencia:** el código solo tiene un espacio compartido (`workspace_state where id = 1`, `src/lib/workspace.ts`), así que la separación real es por usuario. Si algún día hay varias agencias, el nombre de la base añade el id de agencia.

### 2.4 Política de persistencia (un solo archivo)

`src/lib/query/persist-policy.ts` concentra qué se guarda, cuánto y cómo se recorta. El persister propio la aplica en `persistClient` antes de escribir:

- **Lista blanca por prefijo de clave** (`meta.persist === true` o prefijo permitido). Todo lo que no esté en la lista no se guarda, por defecto.
- **Recorte por dominio** (`slimForPersist(queryKey, data)`): por ejemplo quitar `history` de `VaultCard`, dejar solo el último mensaje por hilo, descartar `pending`.
- **Tope por consulta:** si una consulta serializada supera 1 MB, no se guarda (estimación memoizada por `dataUpdatedAt`).
- **Tope total:** 6 MB en móvil, 20 MB en escritorio. Si se supera, se expulsan las consultas de menor `dataUpdatedAt` hasta bajar al 80 %.
- **Cuota:** al arrancar, `navigator.storage.estimate()`; si el uso del origen pasa del 80 % de la cuota, se reduce a la mitad el tope total. Ante `QuotaExceededError`: borrar la base, desactivar la persistencia en esa sesión y seguir solo en memoria. La app nunca debe fallar por caché.
- **Versión de esquema (`buster`):** `"fanlink-cache-v1:" + <id de build>`. Cambia con cada despliegue; si no hay id de build disponible, un número de esquema manual que se sube al tocar tipos persistidos. Si no coincide, se descarta todo y se rehace.
- **`maxAge`:** 24 h para todo. Pasado ese tiempo, se tira.

Estos números son un punto de partida razonado, **no medidos**. Se ajustan con las mediciones del apartado 7.

### 2.5 Claves de query y tiempos por dominio

La base ya es por usuario, así que el id de usuario no va en las claves. Cada clave lleva el `creatorId` cuando aplica, para poder borrar por creadora.

Fábrica en `src/lib/query/keys.ts`:

| Dominio | Clave | Función actual | staleTime | gcTime | Refresco | ¿Se guarda? |
|---|---|---|---|---|---|---|
| Sesiones de creadoras | `["creators","sessions"]` | `listCreatorSessions` | 10 s | 24 h | `refetchInterval` = `sessionsPollMs(...)` actual (2 s con login en curso, 15 s en calma, nada oculta) | Sí, **sin** `proxyLabel`, `identityUserId`, `lastError`, `identityReason` |
| Lecturas de creadoras | `["creators","reads",scope]` | `listCreatorReads` | 30 s | 24 h | 15 s visible | Sí |
| Buzón (lista de hilos) | `["chats","inbox"]` | `listCreatorChats` sin `open` | **0** | 24 h | 5 s visible en `/mensajes` (20 s fuera) + invalidación por SSE | Sí, recortada (2.6) |
| Contador del menú | mismo `["chats","inbox"]` con `select` | derivado | 0 | — | sin petición propia | Derivado |
| Hilo abierto | `["chats","thread",creatorId,threadKey]` | `readThreadHistory` | **0** | 24 h | invalidación por SSE y tras envío | Sí, 30 últimos mensajes de 20 hilos recientes |
| Ficha de fan | `["fans","card",creatorId,fanKey]` | `listChatFanCards` (por lotes) | 60 s | 24 h | al ver el hilo | Sí, 200 como máximo |
| Compras de un fan | `["fans","purchases",creatorId,threadKey]` | `readFanPurchases` | 5 min | 6 h | al abrir ficha | Sí |
| Buscador | `["chats","search",creatorId,textoNormalizado]` | `searchCreatorChats` | **0** | 60 s | siempre pregunta | **No** |
| Bóveda: carpetas e ítems | `["vault","mirror",creatorId,folderId,fanKey,filtroHash]` | `queryVaultMirror` con `remember:false` | 2 min | 24 h | al abrir; invalidar tras subir o enviar | Sí, **sin `history`** |
| Bóveda en chat/masivo | `["vault","page",creatorId,listId,offset]` | `readChatVault` | 60 s | 6 h | `refresh` solo manual | Sí (ya es mínimo) |
| Estadísticas de bóveda | `["vault","stats",creatorId]` | `readVaultProStats` | 2 min | 24 h | al abrir | Sí |
| Equipo | `["team","employees"]` | `listEmployees` (`src/lib/employees.ts:9`) | 60 s | 24 h | al abrir | Sí |
| Dashboard | `["dash",...]` | `listDashboard`, `getDashboardInsights` | 60 s | 24 h | según pantalla | Opcional (fase 4) |

**Nunca se guarda ni se sirve desde caché:** `readVaultProGate` y `chatSendAccess` (son puertas de «puedo enviar»), la cola `pending`, los resultados del buscador, y cualquier llamada con efecto lateral (`queryVaultMirror` con `remember` distinto de `false`, envíos, acciones de menú de mensaje, `markChatOpened`, `syncCreatorChats`, `loadOlderMessages`, `loadMoreChats`). Las mutaciones van como `useMutation`, no como query, y no se persisten.

### 2.6 Chats: reglas para no ocultar nunca un mensaje nuevo

Es el requisito más importante. Reglas concretas:

1. **`staleTime: 0` en `["chats","inbox"]` y en el hilo abierto.** Al montar o al volver a la pestaña se pinta lo guardado y se lanza la petición en el mismo instante. Lo guardado es un *placeholder*, no un dato válido.
2. **El servidor reemplaza, no se mezcla.** La respuesta de `listCreatorChats` sustituye al caché de ese buzón. Para el hilo, la respuesta de `readThreadHistory` sustituye al hilo guardado. La mezcla aditiva actual de `keepThread` se mantiene solo entre lo ya cargado **en la misma sesión** (paginación hacia atrás); nunca se mezcla con lo restaurado de disco. Si no, un mensaje borrado u ocultado en el servidor volvería a aparecer desde la copia guardada (hoy `rememberThreadMessages` solo suma).
3. **Invalidación por eventos con lo que ya existe:** el `EventSource` actual a `/api/chat-live` se mueve a un hook `useChatLive()` (`src/lib/query/use-chat-live.ts`) usado por `RealChatsPage`, y en cada `event: chats` llama a `invalidateQueries` del buzón y del hilo abierto. **Se queda donde está (solo en `/mensajes`), no se sube al shell:** al abrir la conexión el servidor marca la bandeja como abierta y lanza `kickInboxWatch`, y subirla al shell haría que el servidor sincronizara con OnlyFans como si hubiera una bandeja abierta en todas las pantallas. Se conservan `creatorId` y `threadKey` en la URL porque el servidor vigila ese hilo con ellos.
4. **El sondeo de 5 s actual se mantiene como red de seguridad** mientras `/mensajes` está visible, porque el cursor del SSE no cubre todo (cola de salida, flags, perfiles; ver 8). Pasa a `refetchInterval: 5000` con `refetchIntervalInBackground: false`. Fuera de `/mensajes`, el contador del menú sigue con 20 s sobre la misma clave.
5. **Al volver a primer plano o recuperar red:** `refetchOnWindowFocus: "always"` y `refetchOnReconnect: "always"` en las consultas de chats.
6. **Tras enviar:** se mantiene el efecto de `chatSendSession.subscribe` (`real-chats.tsx`, que llama a `refresh()` cuando un envío pasa a `sent`/`awaiting`), ahora como `invalidateQueries`. La cola `pending` viene siempre fresca porque `inbox` tiene `staleTime: 0` y no se persiste.
7. **Indicador visible:** mientras la revalidación no ha terminado, el hilo muestra «Sincronizando…» con el texto que ya produce `src/lib/chat-sync-label.ts`, para que nadie crea que lo que ve es lo último.
8. **Recorte antes de guardar** (privacidad y tamaño): del buzón se guardan hilos y el último mensaje por hilo, con tope de 50 hilos por creadora; se descarta `pending`; las URL `avatarUrl` se quitan porque son enlaces https del CDN con caducidad (el servidor las limita por TTL en `creator-avatar-cache.ts`) y se repintan al revalidar. De cada hilo guardado se conservan los últimos 30 mensajes y `done: false`, para que «cargar anteriores» siga funcionando.
9. **Buscador:** `["chats","search",...]` nunca se persiste, tiene `staleTime: 0` y `gcTime: 60 s` (solo para volver atrás). Sigue consultando OnlyFans y sigue mezclando con el filtro local instantáneo como hoy.
10. **Datos de chat en el dispositivo.** Guardar el texto de conversaciones en el móvil es una decisión de privacidad del dueño: perder o prestar el teléfono expone esos textos hasta el cierre de sesión. Propuesta: guardado activado, `maxAge` 24 h, borrado al cerrar sesión, y un interruptor «Guardar chats en este dispositivo» en Configuración que lo apaga y borra al instante. **Pendiente de OK del dueño.**

### 2.7 Estado compartido y permisos (`useCrm` + `teamAccess`)

No pasa a Query. Se añade un **snapshot** en la misma base IndexedDB:

- Clave `workspace` con `{ version, state, access, savedAt }`, escrito tras cada `pull()` correcto y cada `apply` en `session-sync.tsx` (con debounce de ~2 s).
- Al arrancar, si hay snapshot válido (mismo usuario, `buster` y `maxAge`), se precarga `useCrm` con `applying = true` y se marca `workspaceReady`, de modo que **desaparece el Splash** y se pinta al instante. El primer `pull()` real corrige después.
- Seguridad de la edición: mientras no haya terminado el primer `pull()`, `ready` sigue en `false` y `useCrm.subscribe` no hace `push`. Para no perder lo escrito en ese hueco, el arranque con snapshot siembra el `saver` con la versión y el estado del snapshot (`saver.reset(version, state)`), así el primer `pull()` calcula `unsaved` y fusiona a tres bandas en lugar de pisar. Es la parte delicada del plan y tiene tests propios (apartado 6).
- **Permisos:** `access` guardado se usa solo para pintar. El servidor sigue decidiendo (todas las funciones pasan por `authMiddleware` y comprueban acceso). En el primer `pull()`, si cambia la firma `rol+perms+creatorIds` respecto al snapshot, se hace `queryClient.removeQueries` de todo lo de creadoras ya no permitidas y se repinta.
- Esto cubre «Permisos y configuración»: `teamAccess`, `employees` con sus `perms`, `dashboardConfig`, `stopWords`, `translate`, etc., que viven en `workspace_state`.
- **Versión barata** (petición de contrato 5.1): con `sinceVersion`, el sondeo de 4 s pasa de bajar el JSON entero a una respuesta mínima. Sin ella, se puede igualmente parar el sondeo con la pestaña oculta.

### 2.8 Varias sesiones y varios usuarios

- **Datos del servidor** (chats, bóveda, creadoras): todos leen del mismo origen y se revalidan; no hay escrituras desde Query, así que no hay conflictos que avisar. Dos pestañas o dos personas ven lo mismo en cuanto llega el siguiente evento o sondeo.
- **Estado compartido:** se queda con la fusión actual (`workspace-sync.ts`, `conflictNotice` devuelve `null`). La caché no participa en el guardado.
- **Varias pestañas del mismo usuario:** cada una restaura de IndexedDB y revalida. Si dos pestañas escriben el snapshot a la vez gana la última, sin consecuencia, porque es solo copia de arranque. Opcional en fase 4: `BroadcastChannel` para que una pestaña invalide a las otras.

### 2.9 Limpieza y cierre de sesión

Función única `clearClientCache()` en `src/lib/query/clear.ts`: `queryClient.clear()`, `indexedDB.deleteDatabase` de la base del usuario y del índice, y borrado de las claves de `localStorage` que contengan datos de usuario (de momento solo `fanlink.chat.marks`, si se decide ligarla al usuario).

Se llama desde:
- `src/lib/auth/client.ts`, dentro de `clearToken` de `signOut` (junto a `chatSendSession.reset()`), para que el flujo probado en `scripts/sign-out-plan.mjs` la incluya.
- `src/lib/auth/gates.tsx:144`, rama `DELETE /api/staff-login`.
- Cualquier `401`/`Unauthorized` de una función de servidor (`sessionErrorText` ya detecta `Unauthorized` en `use-creator-sessions.ts`).
- Cambio de usuario detectado (el `userId` de la sesión difiere del de la base abierta): se borra y se parte de cero.

Otras limpiezas: `persisterGc` de TanStack, expulsión LRU al superar el tope y un «Borrar caché local» manual en Configuración (útil para soporte).

### 2.10 Móvil primero

- Sin sondeos con la pestaña oculta (`refetchIntervalInBackground: false`). Hoy siguen corriendo en segundo plano: el sondeo de `session-sync.tsx`, `use-of-reads.ts`, `use-chat-unread-total.ts`, `use-chat-fan-cards.ts`, `use-creator-notice-badges.ts` y el de `real-chats.tsx`.
- Un solo sondeo por dato en lugar de uno por componente (carril + página + menú).
- Escrituras a IndexedDB agrupadas (throttle 3-5 s) y siempre asíncronas.
- Primera pintura desde disco: se evita el Splash de red en reaperturas.
- Aviso de plataforma, sin verificar en el proyecto: Safari en iOS puede borrar el almacenamiento de una web que no se usa durante varios días si no está instalada como app. Tratar la caché como prescindible siempre (el diseño lo cumple: arrancar sin ella es el camino normal).

---

## 3. Lo que NUNCA se guarda en el navegador

1. Cookies, `storage state`, `localStorage` de OnlyFans, perfiles de Chromium: no llegan al cliente hoy y no deben llegar nunca. Se mantienen solo en `server/of-sessions/sessions/*`.
2. Tokens: cookie de better-auth, `__Host-grok_gate_session`, `grok-auth.bearer-token` (ya vive en `sessionStorage`, sin cambios), cabeceras firmadas de OnlyFans (`signedHeaders`, reglas de firma).
3. Contraseñas y credenciales: de proxys (`setCreatorProxy` las manda, nunca vuelven), de login de equipo, de invitaciones o recuperación (`/api/invitation`, `/api/password-reset`).
4. Datos de proxys: `proxyLabel` (host del proxy), servidor, usuario, puerto.
5. Identificadores internos de OnlyFans que no hacen falta para pintar: `identityUserId`, `identityReason`, `lastError` de `CreatorSessionView`.
6. URLs del CDN de OnlyFans con firma o caducidad (`avatarUrl` de hilos y de sesiones). Las miniaturas de bóveda y chat solo se piden por los proxies `/api/vault-media` y `/api/chat-media`.
7. Binarios (fotos, vídeo, audio, clips) en IndexedDB. Los guarda, si acaso, la caché HTTP del navegador.
8. La cola de salida `pending`, los resultados del buscador y las puertas de envío (`readVaultProGate`, `chatSendAccess`).
9. Cualquier consulta con efecto lateral y cualquier mutación.
10. Importes cuando el rol los oculta: ya llegan vacíos del servidor para un chatter (`moneyHidden`); la caché no los reconstruye.

**Barrera técnica:** un test que recorre `slimForPersist` con datos de ejemplo y falla si encuentra claves o valores que casen con `cookie|token|password|proxy|set-cookie|authorization|storageState|bcTokenSha|Key-Pair-Id|Signature` o URLs `https://*.onlyfans.com` con parámetros de firma. Y la lista blanca por defecto: lo no listado no se guarda.

---

## 4. Puntos de integración, archivo por archivo

Nuevos (todos en `src/lib/query/`):
- `client.ts`: `createQueryClient()` con los valores por defecto de 2.2.
- `provider.tsx`: `QueryProvider` con `PersistQueryClientProvider`, espera usuario resuelto, abre la base por usuario.
- `idb-persister.ts`: `Persister` sobre `idb-keyval` (throttle, `buster`, `maxAge`, política).
- `persist-policy.ts`: lista blanca, recortes, topes, LRU, cuota.
- `keys.ts`: fábrica de claves de 2.5.
- `clear.ts`: `clearClientCache()`.
- `queries/*.ts`: un archivo por dominio (`sessions.ts`, `chats.ts`, `fans.ts`, `vault.ts`, `team.ts`) con `queryOptions(...)` que envuelven las funciones de servidor existentes **sin cambiarlas**.
- `use-chat-live.ts`: el `EventSource` movido del componente a un hook, con `invalidateQueries`. Se usa solo en `/mensajes`.
- `workspace-snapshot.ts`: lectura/escritura del snapshot de 2.7.

Existentes que se tocan:

| Archivo | Cambio |
|---|---|
| `package.json` / `package-lock.json` | Añadir `idb-keyval`, `@tanstack/react-query-persist-client`; subir `@tanstack/react-query` a 5.108.x. |
| `src/routes/__root.tsx` | Envolver `<Outlet />` con `<QueryProvider>` dentro de `<AuthProvider>`. |
| `src/components/app-shell.tsx` | (a) El contador del menú (`useChatUnreadTotal`, línea 244) pasa a leer `["chats","inbox"]` con `select`. (b) Con snapshot restaurado, no mostrar `<Splash />`. |
| Rutas con `<AppShell>` (`src/routes/index.tsx`, `mensajes.tsx`, `conectar.tsx`, `proxys.tsx`, `funciones.tsx`, `notificaciones.tsx`, `configuracion.tsx`, `administrar.tsx`, `proximamente.$seccion.tsx`) | Fase 4, **no necesaria** para la caché: subir `AppShell` a una ruta de layout para que no se desmonte al navegar. Es un cambio de enrutado con riesgo propio; con Query el desmontaje deja de doler porque los datos ya están en memoria. |
| `src/components/session-sync.tsx` | Escribir el snapshot tras `pull()`/`apply`; arrancar desde el snapshot; resto de la lógica (merge, `saver`) intacto. Sondeo solo con pestaña visible. |
| `src/lib/use-creator-sessions.ts` | Reescribir sobre `["creators","sessions"]`. Conservar `sessionsPollMs`, la reconciliación de `handle` y `sessionErrorText`; `check`/`connect` pasan a mutaciones que invalidan la clave. |
| `src/lib/use-of-reads.ts` | Sobre `["creators","reads",scope]`; `sync` e intervalos como mutaciones. |
| `src/lib/use-chat-unread-total.ts` | Eliminar el sondeo propio; derivar de `["chats","inbox"]`. |
| `src/lib/use-chat-fan-cards.ts` | El lote rellena `["fans","card",creatorId,fanKey]` con `setQueryData`; el hook lee esas claves. Mantener `isLatestFanCardRequest` o sustituirlo por la cancelación de Query. |
| `src/lib/use-creator-notice-badges.ts` | Sobre `["notices","badges",ids]` con una sola petición compartida por carril y chats. Sin persistir. |
| `src/features/real-chats.tsx` | `refresh` → `useQuery(["chats","inbox"])`; `readThreadHistory` (líneas ~1078, 1098) → `["chats","thread",...]`; EventSource (línea 1048) → `useChatLive`; `searchCreatorChats` (línea 1557) → `["chats","search",...]` sin persistir. **Conservar** `keepThread`/`rememberThreadMessages` solo para la paginación hacia atrás de la sesión en curso; el estado `pendingOut` y `chatSendSession` no se tocan. |
| `src/features/vault-browser.tsx` | `queryVaultMirror` (líneas 150 y 190) → `["vault","mirror",...]`. La llamada de restaurar filtro (`remember` ≠ false) sigue sin caché. |
| `src/features/vault-pro/vault-pro-page.tsx` | `queryVaultMirror` (:169) y `readVaultProStats` (:198) → claves de 2.5. `readVaultProGate` sin caché. Tras `writeVaultPro` o subida (`add-content-dialog.tsx`): `invalidateQueries(["vault"])`. |
| `src/features/mass-media-picker.tsx` | `readChatVault` (:53) → `["vault","page",...]`. |
| `src/features/employees-page.tsx` | `listEmployees` (:81) → `["team","employees"]`. |
| `src/lib/auth/client.ts` | `clearClientCache()` en `clearToken` de `signOut`. |
| `src/lib/auth/gates.tsx` | `clearClientCache()` antes del `DELETE /api/staff-login` (:144). |
| `src/routes/login.tsx` | Tras login correcto, si el usuario difiere del de la base abierta, `clearClientCache()`. |

No se toca ningún archivo de `server/` ni ninguna función `createServerFn` en la fase 1.

### Esqueleto orientativo (sin compilar, solo para fijar la forma)

```ts
// src/lib/query/idb-persister.ts
import { createStore, get, set, del } from "idb-keyval";
import type { PersistedClient, Persister } from "@tanstack/react-query-persist-client";
import { slimForPersist } from "./persist-policy";

export function createIdbPersister(userId: string, buster: string): Persister {
  const store = createStore(`fanlink-cache-${hash(userId)}`, "kv");
  let timer: ReturnType<typeof setTimeout> | undefined;
  let latest: PersistedClient | undefined;
  return {
    persistClient(client) {
      latest = client;
      if (timer) return;                       // throttle 4 s
      timer = setTimeout(async () => {
        timer = undefined;
        try { await set("client", slimForPersist(latest!, buster), store); }
        catch (e) { /* QuotaExceeded: borrar y seguir en memoria */ }
      }, 4_000);
    },
    restoreClient: () => get<PersistedClient>("client", store),
    removeClient: () => del("client", store),
  };
}
```

```tsx
// src/lib/query/provider.tsx (forma)
<PersistQueryClientProvider
  client={client}
  persistOptions={{
    persister, buster, maxAge: 24 * 3600_000,
    dehydrateOptions: { shouldDehydrateQuery: (q) => q.state.status === "success" && isPersistable(q.queryKey) },
  }}
>
```

---

## 5. Peticiones de contrato a Backend (no implementar desde Frontend)

Ninguna bloquea la fase 1. Ordenadas por rentabilidad.

1. **`loadWorkspace` con versión.** Aceptar `sinceVersion` y devolver `{ notModified: true, version }` si coincide, o `{ state, version, access }` si cambió. Alternativa equivalente: una función `workspaceVersion` solo con el número. Ahorra bajar el estado compartido cada 4 s por pestaña.
2. **Cursor de cambios de chats.** El evento SSE ya trae `cursor`; pedir que `listCreatorChats` acepte `since: cursor` y devuelva solo hilos y mensajes con `synced_at` posterior (más los borrados/ocultos como lápidas con su `messageKey`), manteniendo siempre `pending` completo. Con ello, reabrir el panel solo trae lo nuevo. Hasta entonces se pide el buzón entero.
3. **Alcance del cursor SSE.** Hoy el `cursor` es global y no cubre `pending`, flags ni perfiles (`src/routes/api/chat-live.ts`). Pedir que incluya también la marca de esos cambios, o confirmar qué mutaciones de mensaje (me gusta, anular, ocultar, anclar) actualizan `synced_at`. Mientras no se confirme, se mantiene el sondeo de seguridad de 5 s.
4. **Separar `open` de la lista.** `listCreatorChats` mezcla el buzón y los mensajes completos del hilo abierto según el parámetro `open`, así que cada hilo abierto da una respuesta distinta del buzón. Pedir un endpoint de hilo con `since` y dejar el buzón sin `open`. Mientras tanto, el cliente llama siempre sin `open` y trae el hilo por `readThreadHistory`.
5. **Miniaturas.** En `/api/vault-media` y `/api/chat-media` (cabeceras en `vault-http.ts:239` y `:279`): para `variant=preview` pedir `ETag` y un `max-age` mayor, `private, max-age=86400, stale-while-revalidate=604800`, porque el contenido de una miniatura por `mediaId` no debería cambiar; dejar `no-store` en rangos y manifiestos. Sin esto la caché HTTP solo guarda 5 minutos.
6. **`ETag`/`Last-Modified` o campo `version`** en las funciones de lectura (`listCreatorSessions`, `listCreatorReads`, `listDashboard`) para respuestas baratas cuando no hay cambios. Opcional.
7. **Fichas de fan incrementales:** `listChatFanCards` con `sinceUpdatedAt` por fan. Opcional.
8. **Lápidas en el historial.** Para que la caché pueda borrar mensajes que el servidor ya no devuelve (ocultos o anulados), confirmar que `readThreadHistory` devuelve la lista completa vigente (hoy filtra `hidden`) y no solo incrementos. Si se pasa a incrementos, hace falta marcar los borrados.

9. **Bandeja paginada por creadora (escalabilidad).** `listCreatorChats` con `perCreator` y cursor `before` (por `lastMessageAt`, `threadKey`), para no bajar la bandeja entera de todas las creadoras en cada sondeo. Hoy el cliente recorta a N hilos por creadora solo al guardar en disco; la red sigue trayendo todo.
10. **`sinceVersion` en `loadWorkspace` (escalabilidad, repetido del punto 1 por prioridad).** Con muchas pestañas y equipos, el sondeo de 4 s del estado compartido es la petición más pesada y repetida. Con `notModified` cada sondeo pasa a ser un número.
11. **Cursores en historial:** `readThreadHistory` con `before`/`since` y límite, para que el cliente pida solo la cola nueva del hilo abierto y no el historial vigente completo.
12. **Un único canal en vivo por usuario** (SSE o WebSocket) que lleve también los avisos de notificaciones, sesiones y bóveda, para retirar los sondeos de 15-20 s de esas pantallas. Opcional; hoy el SSE solo se abre en `/mensajes` porque abrirlo dispara la vigilancia de la bandeja en OnlyFans.

---

## 6. Plan por fases

**Fase 0, medir (1-2 días).** Línea base del apartado 7 antes de tocar nada.

**Fase 1, base + chats + creadoras (el mayor efecto).**
- Dependencias, `QueryProvider`, `persist-policy`, `clearClientCache` en `signOut` y `gates.tsx`.
- Un solo `["chats","inbox"]` (fusiona los 5 s de `real-chats` y los 20 s del menú) y `useChatLive` en `/mensajes`.
- Hilo abierto y fichas de fan sobre Query.
- `["creators","sessions"]` y `["creators","reads"]` (deduplican carril y páginas).
- Criterio de salida: sin regresiones en `npm test` (incluye `server/of-sessions/test/chat-*.test.ts`, `src/lib/chat-*.test.ts`) y los tests nuevos de abajo.

**Fase 2, bóveda.** `queryVaultMirror` (solo `remember:false`), `readChatVault`, `readVaultProStats`, invalidaciones tras subir y enviar. Miniaturas: pedir el contrato 5.5.

**Fase 3, arranque instantáneo.** Snapshot del estado compartido y de `teamAccess`, quitar el Splash en reaperturas. Es la fase de más riesgo. Pedir el contrato 5.1 en paralelo.

**Fase 4, opcionales.** Layout de ruta único para no desmontar `AppShell`; `BroadcastChannel`; persister por consulta; dashboard; contratos 5.2-5.4.

**Tests que se añaden** (el repo usa `node --test` con `src/lib/*.test.ts`):
- Política: nada sensible sale en lo persistido (apartado 3), topes de tamaño y LRU, `buster` distinto descarta, `maxAge` caduca.
- Chats: la respuesta del servidor reemplaza lo restaurado (un mensaje que ya no está desaparece); un mensaje nuevo aparece aunque la caché diga lo contrario; `staleTime: 0` dispara petición al montar.
- Aislamiento: cambiar de usuario borra la base anterior; cerrar sesión borra todo.
- Snapshot: arrancar con snapshot y editar antes del primer `pull()` no pierde la edición (extender `workspace-sync.test.ts`).

**Riesgos principales**

| Riesgo | Mitigación |
|---|---|
| Pintar un chat desactualizado y que alguien responda con datos viejos | `staleTime: 0`, indicador «Sincronizando…», reemplazo por servidor, sondeo de 5 s y SSE; el envío siempre pasa por el servidor, que no depende de la caché. |
| Fantasmas: mensajes borrados que siguen en la copia guardada | El hilo restaurado nunca se mezcla con el nuevo; se reemplaza. |
| Permisos cambiados y datos de una creadora ya no asignada visibles | Firma de acceso; al cambiar, `removeQueries` por creadora; el servidor sigue validando cada petición. |
| Snapshot del estado compartido pisa ediciones | Sembrar el `saver` con la versión del snapshot; no guardar hasta el primer `pull()`; tests dedicados. |
| Datos de chat en móvil perdido o compartido | `maxAge` 24 h, borrado al cerrar sesión, una base por usuario, interruptor para apagarla; **pendiente de OK del dueño**. |
| Cuota o borrado del almacenamiento por el navegador | Todo es prescindible; ante error, memoria; topes por tamaño. |
| El persister exige `react-query ^5.108.4` | Subir `react-query` en la misma PR; el rango de `package.json` ya lo permite. |
| Mover el `EventSource` al shell dispararía sincronización de OnlyFans en todas las pantallas | No se mueve: solo `/mensajes`. |
| Regresiones por reescribir los hooks de datos | Una fase por dominio; las funciones de servidor no cambian; tests existentes de `src/lib` y `server/of-sessions/test` como red. |

---

## 7. Cómo medir la mejora

**Antes de implementar, línea base** (una creadora real o una base con datos; móvil gama media con red 4G simulada y escritorio):

1. **Peticiones por minuto** con el panel abierto 5 min en `/mensajes`: en el navegador, pestaña Red filtrando las llamadas de funciones de servidor y contando por función; en servidor, las líneas `[fanlink:serverfn] fn=… ms=…` que ya emite `timedServerFn` (`server/of-sessions/sync/server-fn-log.ts`) para `listCreatorChats`, `listCreatorSessions`, `readChatVault`, `listOnlineFans`, `loadOlderMessages`. `loadWorkspace`, `listChatFanCards`, `readThreadHistory` y `listCreatorReads` no pasan por `timedServerFn`: se cuentan solo en cliente, o se añade `timedServerFn` (cambio de backend).
2. **Bytes transferidos** en 5 min y por función (columna «Transferido» de Red).
3. **Tiempo hasta primera pantalla útil al reabrir** el panel con sesión iniciada: `performance.now()` desde la navegación hasta que desaparece `<Splash />` (marca `performance.mark("shell-ready")` en `app-shell.tsx`) y hasta que se pinta el primer hilo (`mark("inbox-painted")`).
4. **Tiempo de cambio de pestaña** (`/mensajes` → `/conectar` → `/mensajes`) hasta contenido útil.
5. **Latencia de un mensaje nuevo** (garantía de frescura): enviar un mensaje desde otra cuenta o desde OnlyFans y medir hasta que aparece en el hilo abierto. **No debe empeorar** respecto a la línea base; objetivo ≤ `LIVE_PUSH_MS` + una petición.
6. **Memoria y almacenamiento:** `performance.memory` (Chrome), `navigator.storage.estimate()` y tamaño de la base IndexedDB tras 30 min de uso; confirmar que se mantiene bajo el tope de 2.4.

**Después**, repetir en las mismas condiciones. Comparar: peticiones/min, bytes/5 min, tiempo hasta Splash fuera, tiempo de cambio de pestaña, latencia de mensaje nuevo, tamaño de IndexedDB. No fijo objetivos numéricos porque no tengo la línea base.

**Verificaciones funcionales** (manuales o con Playwright, que ya está en `package.json`):
- Cerrar sesión y comprobar en Application → IndexedDB que no queda ninguna base `fanlink-cache-*` y que `localStorage`/`sessionStorage` no tienen tokens ni cookies.
- Abrir el volcado de IndexedDB y buscar `cookie`, `token`, `proxy`, `onlyfans.com` con `Signature`: debe salir vacío.
- Dos navegadores con usuarios distintos sobre el mismo hilo: un mensaje entrante aparece en ambos sin aviso de conflicto.
- Buscar un fan que no está en la bandeja cargada: debe aparecer por la consulta a OnlyFans aunque no esté en local ni en caché.
- Modo avión con el panel abierto: se ve lo guardado con «Sincronizando…» y al volver la red se actualiza solo.

---

## 8. Lo que no he podido comprobar

- **No se ha ejecutado la app ni medido nada.** No hay `node_modules` ni base de datos en esta copia; todos los números (topes, tiempos) son propuestas razonadas, no mediciones. El tamaño real de la respuesta de `listCreatorChats`, de `workspace_state` y de una bóveda grande es desconocido.
- **El desmontaje de `AppShell` al navegar** (apartado 0.3) lo deduzco de leer las 9 rutas y `AppShell`; no lo he visto en ejecución. Si el router reutiliza el árbol, el efecto en cambio de pestaña sería menor, pero el resto del diagnóstico se mantiene.
- **Alcance del cursor SSE:** en el código, el cursor se calcula con `of_chat_message.synced_at`, `of_chat_thread.synced_at` y `of_fan_note.updated_at`. No he comprobado si cada acción de mensaje (me gusta, anular, ocultar, anclar) actualiza `synced_at`, ni si la cola `pending` o los flags de fan lo mueven. Por eso el diseño conserva el sondeo de 5 s.
- **Cabeceras de caché de las funciones de servidor** (`createServerFn`, GET y POST) y del propio HTML/JS: no las he mirado ni sé si TanStack Start añade alguna. Si alguna GET se cachea en el navegador por defecto, interactuaría con `staleTime`.
- **Comportamiento real de cuota y expulsión** en iOS Safari / Chrome Android con esta app: lo expuesto es conocimiento general de plataforma, no probado aquí.
- **Número de hilos que `listChats` devuelve por creadora** en modo `digest`: solo vi el límite de 500 caracteres por cuerpo y los 2 000 mensajes de `listThreadHistory`; no localicé con certeza un tope de hilos en lo que leí.
- **Subir `@tanstack/react-query`** de 5.104.1 (lock) a 5.108.x: no lo he probado.
- **`proxyLabel` en cliente:** `proxys-page.tsx` y `connect-creator-flow.tsx` lo leen para mostrar estado; al no persistirlo, esas pantallas muestran el dato solo tras la primera respuesta del servidor.
- **`fanlink.chat.marks` sin usuario:** lo veo en el código; no he comprobado si es intencionado.
- **Id de build para el `buster`:** no he buscado si el proyecto expone uno; si no, se usa un número de esquema manual.
- **Decisiones del dueño pendientes:** guardar texto de chats en el dispositivo (2.6.10) y el tamaño de los topes en móvil.

---

## 9. Fase 1 implementada (rama local `feat/client-cache`)

Sin push, sin PR, sin merge. Base: `origin/main` en `2e583b9`.

### 9.1 Decisiones que cambian respecto a la propuesta

- **Persistencia propia por consulta en lugar de `PersistQueryClientProvider`.** `@tanstack/query-persist-client-core` 5.108 exige `react-query ^5.108.4`; en vez de subir la librería se escribe una persistencia por consulta (`cache-store.ts`): una entrada por clave y por creadora, escrituras agrupadas cada 3 s en `requestIdleCallback` y al ocultar la pestaña, topes por dominio, LRU total y manejo de cuota. Por eso **no se sube `@tanstack/react-query`** (sigue 5.104.1, ya instalado). El persister oficial reescribe la caché entera en cada cambio, que es justo lo que pide evitar la escalabilidad.
- **El snapshot del espacio compartido (antes fase 3) entra en esta fase**, como pidió el dueño, con una regla más estricta que la propuesta: **hasta la primera lectura buena del servidor nada se guarda**, y esa lectura sustituye la copia entera (sin mezclar). Una edición hecha en ese medio segundo se pierde, igual que ya pasaba hoy cuando la primera lectura falla. Así un snapshot sin proxys o sin fans nunca puede subir al servidor y borrar datos.
- **La bandeja sigue llamando con `open`** (contrato 5.4 sin cambiar): el hilo abierto va en un objeto de módulo que la consulta lee. La bandeja guardada en disco va **sin mensajes**, así que el `open` no entra en lo persistido.
- **`listCreatorReads` no se persiste** (trae la lista completa de fans y transacciones): solo se deduplica en memoria.
- **Bóveda:** solo la vista inicial sin filtros de cada creadora/fan/carpeta. Los filtros que escribe la persona no se guardan.

### 9.2 Varios ordenadores

- El servidor es siempre la verdad. Todo lo restaurado lleva `cacheRestored: true`, se pinta y se revalida en el acto (`staleTime: 0` en chats; `refetchOnWindowFocus/Reconnect: "always"`).
- Ninguna acción lee de la caché para escribir: enviar, marcar, anular, etc. siguen yendo al servidor, y después se pide la bandeja (`refetchLatest`). **No hay cola offline de envíos**: la cola `pending` no se guarda y, con datos restaurados, ni siquiera se toca la cola en memoria ni las puertas de envío (`chatSendSession`).
- Una base IndexedDB por usuario y agencia: `fanlink-cache-v1-<hash(agencia, usuario)>`. Solo se abre cuando la sesión ya está verificada por el servidor. Si entra otra persona en el mismo navegador: se vacía la memoria, se cierra la base anterior y se borran todas las demás bases `fanlink-cache-*`; las otras pestañas lo reciben por `BroadcastChannel` y vacían su memoria.
- La copia del espacio lleva el id del usuario y no se lee si no coincide.
- Cerrar sesión (Better Auth o `DELETE /api/staff-login`) borra memoria, todas las bases y avisa a las pestañas, **antes** de pedir el cierre al servidor.
- «Guardar chats en este dispositivo»: en el menú de cuenta (lo ve cualquier rol; `/configuracion` es solo de agencia). Activado por defecto, se guarda en `localStorage` del navegador (cada ordenador decide). Al apagarlo se borran al momento bandeja, hilos, fichas y la copia del espacio (que lleva fans y mensajes); las otras pestañas lo reciben.
- `fanlink.chat.marks` (ocultos/silenciados) pasa a `fanlink.chat.marks:<usuario>`; la lista antigua migra a la primera persona y se borra. Estas marcas **no** se borran al cerrar sesión: son preferencias de la persona, no datos de chats.

### 9.3 Escalabilidad

- **Topes por dominio** (móvil / escritorio): bandeja 40 / 80 hilos por creadora; 30 / 50 mensajes por hilo; 20 / 60 hilos guardados; 200 / 600 fichas de fan con 20 / 40 eventos; 8 / 24 vistas de bóveda con 200 / 400 medios y 150 / 300 carpetas. Entrada máx. 512 KB / 1 MB; total 4 MB / 16 MB; copia del espacio 1,5 MB / 3 MB (si no cabe, se sueltan historial, mensajes y fans, en ese orden). Con poca cuota libre (`navigator.storage.estimate`), la mitad.
- **LRU** sobre el total (baja al 80 %); la copia del espacio tiene su propio tope y no cuenta.
- **QuotaExceeded:** se borra lo guardado y la persistencia se apaga en esa sesión; la app sigue en memoria.
- **Claves por creadora** (`["chats","thread",creadora,hilo]`, `["fans","card",creadora,fan]`, `["vault","mirror",creadora,…]`): un cambio en una creadora no reescribe las demás; quitar el acceso borra solo lo suyo.
- **Nunca la lista completa de fans** (ni `listCreatorReads` ni la bandeja entera: N por creadora).
- **Menos peticiones:**
  - La bandeja es una sola consulta para Mensajes (5 s), el icono del menú (20 s) y la columna de creadoras (20 s, antes otro sondeo aparte): las peticiones en vuelo se comparten.
  - Sesiones, lecturas y avisos de notificaciones: una consulta compartida por todas las pantallas y componentes.
  - Pestaña oculta: no sondean bandeja, sesiones, lecturas, avisos, fichas, espacio compartido (4 s), campana (15 s), notificaciones del chat (20 s), aviso de mensajes nuevos (60 s), turnos (60 s) ni listas inteligentes (4 s). El SSE sigue abierto (cerrarlo cambiaría la vigilancia de OnlyFans) pero no dispara peticiones con la pestaña oculta; al volver se revalida todo.
  - Entre pestañas: `BroadcastChannel` solo para borrar y para el interruptor. **No** hay elección de líder para que una sola pestaña visible sondee por todas: con las ocultas en pausa, el caso habitual queda cubierto; dos pestañas visibles a la vez siguen pidiendo cada una. Queda como fase posterior.
- Serialización: los datos se recortan antes de guardar (bandeja sin mensajes, hilos a M mensajes), así que el `structuredClone` de IndexedDB trabaja con objetos pequeños y en reposo. No ha hecho falta un worker; si las mediciones lo piden, el sitio es `flush()`.

### 9.4 Archivos

| Archivo | Qué |
|---|---|
| `src/lib/cache-keys.ts` | Claves y dominios guardables. |
| `src/lib/cache-policy.ts` | Qué se guarda y recortado cómo; topes; detector y limpiador de datos sensibles; plan de expulsión. Puro. |
| `src/lib/cache-store.ts` | Motor de persistencia sobre un clave-valor inyectable; nombre de base por usuario; borrado total. Puro. |
| `src/lib/cache-runtime.ts` | IndexedDB (`idb-keyval` con cierre), arranque por usuario, escrituras con throttle, `BroadcastChannel`, interruptor, copia del espacio. |
| `src/lib/cache-queries.ts` | Consultas compartidas y `refetchLatest` (no corta la petición en vuelo; encola una). |
| `src/lib/query-client.ts`, `src/components/query-provider.tsx`, `src/routes/__root.tsx` | Un `QueryClient` único y arranque de la caché al verificar la sesión. |
| `src/lib/chat-marks.ts` | Marcas por usuario. |
| `src/components/device-cache-toggle.tsx`, `src/lib/auth/gates.tsx`, `src/lib/auth/client.ts` | Interruptor y borrado al cerrar sesión. |
| `src/components/session-sync.tsx` | Copia del espacio, pausa en pestaña oculta, limpieza al perder acceso. |
| `src/features/real-chats.tsx` | Bandeja y hilo sobre Query, SSE con `refetchLatest`, marcas por usuario. |
| `src/lib/use-*.ts`, `src/components/creator-rail.tsx`, `src/features/vault-browser.tsx` | Hooks sobre Query; bóveda con pintado previo. |
| `src/features/{notification-bell,message-dashboard,shift-board,smart-lists-panel}.tsx` | Sin sondeo con la pestaña oculta. |
| `src/lib/cache-*.test.ts`, `src/lib/chat-marks.test.ts` | Pruebas de la política, topes, cuota, cambio de usuario, cierre de sesión y marcas. |

### 9.5 Riesgos que quedan

- Hilo restaurado: se pinta hasta que llega el servidor y luego se sustituye (no se mezcla). Si el servidor tarda, durante ese tiempo puede verse un mensaje que ya se anuló en otro equipo.
- Sesiones restauradas sin `lastError`, `proxyLabel` ni avatar hasta la primera respuesta (décimas de segundo).
- Copia del espacio con proxys en blanco y URLs firmadas vaciadas: solo se pinta; no se puede guardar hasta la primera lectura.
- Sin elección de líder entre pestañas visibles.
- `indexedDB.databases()` no existe en Firefox antiguo: se usa un registro en `localStorage` (`fanlink.cache.dbs`) para encontrar las bases a borrar.
- Bloqueo al borrar una base abierta en otra pestaña: se avisa primero por `BroadcastChannel`, y el borrado tiene 3 s de espera; si aún así queda, la próxima entrada la borra.
