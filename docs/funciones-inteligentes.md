# Funciones inteligentes

Todo sale de lo que el CRM ya lee de OnlyFans. Un dato que falta se muestra como «Sin datos»: no se inventa un cero.
`FANLINK_ENABLE_MASS_SEND` sigue en `false`: los masivos son borrador o programado y no se envía nada.

## Listas inteligentes (Mensajes inteligentes → Listas inteligentes)

Por creadora, nunca mezcladas. Cada fan tiene «Abrir chat» y cada lista tiene «Usar en un masivo».

| Lista | Regla | Dato |
| --- | --- | --- |
| A recuperar | Whale o Top spender (más de 100 $) con N días (14 por defecto) sin comprar ni escribir | `of_fan_read.spent_cents`, último mensaje del fan (`of_chat_message`) y última compra (`of_transaction`: mensaje, propina, post, stream) |
| Inactivos | 60 días o más sin mensajes, compras ni renovaciones | Lo anterior más renovaciones (`of_transaction`: subscription, renewal) |
| Renovación en riesgo | Activo y con renovación automática desactivada, o que caduca en 7 días | `of_fan_read.renew_auto` y `expires_at`; sin el dato: «Sin datos» |

Un fan sin ningún contacto registrado no entra: se cuenta como «Sin datos» (el historial sincronizado puede no llegar tan atrás).
Segmentos de gasto: Freeloader 0 $, Low 1–50, Spender 51–100, Top 101–200, Whale 201 o más (solo lo pagado).

## Apodo y {nombre}

Al sincronizar, el fan sin apodo (y que nadie ha editado) recibe su nombre de OnlyFans como apodo (`of_fan_profile.nickname`). Se edita en la ficha del fan.
El apodo es solo del CRM: no se escribe nunca en OnlyFans. `{nombre}` es la primera palabra del apodo (o del nombre si no hay apodo).
Si no hay ninguno, el texto conserva `{nombre}` y la vista previa dice «Sin datos».

## Masivos (Mensajes inteligentes → Mensajes masivos)

Una pantalla: creadora, modo (general u online), grupos de fans, copy por servicio, medio, PPV por segmento, vista previa y guardado.

- **Masivo general:** audiencia por grupos (suma sin repetir fans) o todos los fans. Se puede guardar o programar.
- **Masivo online:** solo los fans conectados ahora (la misma lectura «En línea» del chat). Solo borrador: los destinatarios se vuelven a leer al enviar.
- **PPV por segmento:** una fila por tramo de gasto con el sugerido (mediana, al dólar, entre 3 y 200 $, de los PPV que sus fans pagaron de verdad) y un precio editable. Sin compras: «Sin datos». Precio vacío: sin PPV.
- **Plantillas de copy** por servicio (Sexting, Videollamada, Personalizado, Bundles) en `mass_copy_template`. Las edita la dueña o quien tenga el permiso `estadisticas`.
- Los chatters ven y usan las listas y los precios sugeridos solo de las creadoras que tienen asignadas.

## PPV sugerido por fan (chat)

En la ficha del fan («PPV sugerido») y en el diálogo del precio del mensaje, con «Usar». Orden: compras del fan, si no las de su segmento de gasto y si no las de la creadora (se indica el origen). Sin ninguna compra: «Sin compras todavía».

## Avisos en la campana

Campana en la cabecera. Avisa de: fan escribe, compra, suscripción nueva y propina; cada tipo se activa o apaga, con sonido y notificación del navegador opcionales (preferencias en el navegador).

- Fuente: filas nuevas de `of_notification` (compra, suscripción, propina: se leen de OnlyFans cada 45 s) y `of_fan_message_event` (mensajes de fans: cada 15 s). No es instantáneo.
- La primera lectura al abrir la app es la línea base: no avisa de lo viejo. Se pregunta cada 20 s (60 s con la pestaña oculta).
- Cada persona recibe solo los avisos de sus creadoras y necesita el permiso `mensajes`.

### Whale en línea

Aviso «Whale en línea: Nombre ($X gastados)» cuando un fan con 201 $ o más aparece en la lista «En línea» de una creadora.

- Fuente: cada lectura buena de «En línea» (los cortes, el intervalo opcional `FANLINK_ONLINE_SNAPSHOT_MIN` entre cortes y el panel de fans en línea del chat). No se añade ninguna petición nueva a OnlyFans.
- Por defecto solo se lee en los cortes (00:00, 08:00 y 16:00) y cuando alguien abre «En línea»: el aviso llega con ese retraso. Para avisar más a menudo hay que poner `FANLINK_ONLINE_SNAPSHOT_MIN` (por ejemplo 10), que añade una lectura por cuenta cada ese número de minutos.
- Avisa si el fan no estaba en la lectura anterior y no se le avisó en las últimas 4 horas. La primera lectura de cada creadora es línea base y no avisa.
- El gasto es el que da la lectura «En línea»; si falta, el último guardado en la ficha. Sin gasto no se avisa.
- Tablas: `of_online_read`, `of_online_seen`, `of_whale_alert` (migración 0075). Cada persona recibe solo sus creadoras y necesita el permiso `mensajes`.

### {nombre} en guiones

Al elegir un guion en el chat (panel Guiones o `/palabra`) se rellenan `{nombre}`, `{nombrecompleto}` y `{usuario}` con los datos de ese fan. Si falta el dato, la etiqueta se queda en el texto y el chat avisa; no se puede enviar con una etiqueta sin rellenar.

### Notificaciones del sistema (service worker)

Con «Notificación del navegador» activada, los avisos salen por el service worker (`public/sw.js`): se ven aunque la pestaña esté en segundo plano y al pulsarlos se abre el chat. Hace falta tener la app abierta en algún navegador; no es un push con la app cerrada.

### Pendiente para avisos

- Push con la app cerrada (Web Push con claves VAPID y suscripciones guardadas en servidor).
- Canal WhatsApp o Telegram (el envío de WhatsApp ya existe en `server/of-sessions/notify`).
