# Masivos y mensajes automáticos

Diseño cerrado con el dueño (copiado de Infloww, con nuestros nombres). Funciones → Mensajes masivos tiene dos pestañas: **Mensajes masivos** y **Mensajes automáticos**.

Todo lo que viene de Infloww está **sin probar contra OnlyFans**. Ningún número de esta pantalla se presenta como comprobado en OnlyFans.

## Barrera de envío real (solo cuentas de prueba)

El envío real de un masivo solo es posible si se cumplen las tres cosas (`src/lib/mass/gates.ts`):

- `FANLINK_ENABLE_SEND=true` (mismo criterio que el 1:1),
- `FANLINK_ENABLE_MASS_SEND=true` (exactamente `true`),
- la cuenta está en `FANLINK_MASS_TEST_ACCOUNTS`.

`FANLINK_MASS_TEST_ACCOUNTS` es una lista propia de masivos, separada de `FANLINK_SEND_ALLOW_ACCOUNTS`. Solo acepta ids de cuenta completos con forma de UUID. `*`, `all`, `true`, handles o trozos de id se ignoran. Por defecto está vacía, y `FANLINK_ENABLE_MASS_SEND` está en `false`. La única cuenta prevista para las pruebas es la de Jose (`c312c7d3-b3ad-4bef-a0ce-1e0cc3696ccf`), y solo cuando el dueño dé el OK.

Aunque la barrera se abriera, el transporte del masivo es `unverifiedTransport`, que se niega: **sin probar contra OnlyFans**. «Lanzar» siempre devuelve «bloqueado» y no abre red.

El envío masivo desde la bóveda (`/api/vault-send`, modo `mass`) ya no devuelve `sent: true` sin transporte: solo es `true` si el transporte confirma la entrega.

## Modelo de datos (uno solo)

`of_campaign_draft` + `of_mass_recipient` (migración `0082`). El asistente guarda aquí y la pantalla lee de aquí.

Se ha quitado el modelo duplicado que no usaba ninguna pantalla: el dominio de `of_mass_message` (`src/lib/mass/{access,composer,dry-run,from-synced,queue,segments,smart,spend,stats,status,text,types,index}.ts`, `campaigns/mass-store.ts`) y el compositor antiguo de Campañas (`mass-composer.tsx`, `campaign-draft.tsx`, `of-campaigns.ts`, `campaign-runtime.server.ts`, `saveMass`/`previewMass`). La tabla `of_mass_message` (migración `0027`) sigue en la base: no se borra nada.

| Campo de `wizard_json` | Significado |
| --- | --- |
| `kind` | `general` o `prioritario`. |
| `audience.include` / `exclude` | Listas de OnlyFans (`of:fans`, `of:following`, `of:rebill_on`, `of:rebill_off`…), listas del CRM (`list:<id>`) o grupos inteligentes. |
| `audience.spendCents` / `tipsCents` | Gasto total y propinas (céntimos). Un fan sin el dato queda fuera como «sin datos». |
| `audience.online` / `months` / `onlyActive` | Solo prioritario. |
| `messages[]` | El general lleva 1; el prioritario hasta 5. Cada uno: `body`, `vaultIds`, `ppvVaultIds` (los que van como PPV), `prices` por tipo de fan y `delayMinutes`. |
| `tagCreatorIds` | Creadoras etiquetadas. Sin probar contra OnlyFans. |
| `limits` | Límite por fan y enfriamiento. Editable en el prioritario; el general usa el de por defecto. |
| `unsend` | Solo prioritario: retirar lo gratis y los PPV sin comprar pasadas `hours` h y `minutes` min. Sin probar contra OnlyFans. |
| `stopOnReply` | Solo prioritario: si el fan responde no recibe los que quedan. Marcado por defecto. |
| `skipAfterAutoHours` | Mejora 1. |
| `excludeBoughtPpv` | Mejora 2. Marcado por defecto. |

## Masivo general

El «OF mass message» de Infloww. Dos bloques:

1. **Enviar a**: listas de OnlyFans y del CRM para incluir y excluir, con su número de fans y buscador; filtro por gasto total y por propinas. El número de una lista de OnlyFans sale de `of_list_sync.fans_count` si la última lectura llegó al final; si no, «Sin datos», y esa lista no aporta fans (la audiencia queda con el aviso).
2. **Mensaje**: un solo mensaje con texto y emojis, `{name}`, medios de la bóveda (los NO VENDER salen bloqueados), cuáles van como PPV, precio por tipo de fan y creadoras etiquetadas.

## Masivo prioritario

Lo mismo y además: filtro online (solo en línea / quitar a los que están en línea; exige leer la lista de conectados), exclusiones (meses suscrito, solo suscripción activa, límite por fan y enfriamiento), colección de hasta 5 mensajes con espera entre ellos, desenvío automático y «parar la secuencia si el fan responde».

Límites que enseña Infloww: 5.000 fans por masivo prioritario y 700 mensajes por hora por creadora. El asistente no deja guardar un prioritario de más de 5.000 fans. **Dato de Infloww, sin probar contra OnlyFans.**

Al pasar de prioritario a general sale un aviso de confirmación con lo que se pierde (mensajes 2 y siguientes, filtro online, exclusiones, desenvío).

## Mejoras aprobadas por el dueño

1. **No pisar a los automáticos**: se salta a quien recibió un automático en las últimas X horas (6 por defecto). Lee `of_auto_send`. Hoy no hay motor de automáticos, así que esa tabla está vacía y no salta a nadie.
2. **No volver a vender lo ya comprado**: quita a quien ya compró alguno de los PPV del masivo según `of_vault_fan_send.purchased = true`. `purchased` nulo no cuenta como compra. Lo comprado fuera de lo que registra el CRM no se ve.
3. **Precio por tipo de fan**: cada mensaje lleva un precio por cluster de gasto (los de `src/lib/spend-tiers.ts`), con el sugerido de lo que han pagado de verdad en PPV o «Sin datos».
4. **Resultados por masivo**: enviados, pendientes, fallidos y omitidos salen de `of_mass_recipient`. Vistos, comprados e ingresos van «Sin datos»: OnlyFans no los ata hoy a un masivo del CRM.

## `{name}`

Orden del dueño (`massNameOf` en `src/lib/fan-name.ts`):

1. El apodo de la ficha del fan, si alguien lo puso (no cuenta la copia del nombre de OnlyFans ni un nombre automático).
2. El primer nombre real del fan tal cual viene de OnlyFans (primera palabra del nombre visible).
3. «baby» si no hay nombre o es el automático de OnlyFans (`u` + dígitos, p. ej. `u123456789`).

Nunca se deja el hueco. Sin probar contra OnlyFans.

## Mensajes automáticos (fase 1)

Lista de 7 plantillas (online, bienvenida, compra PPV, caduca pronto, caducado, resuscripción y cumpleaños) y «empezar desde cero». El editor guarda en `of_auto_message`: disparador, frecuencia (una vez por fan / siempre), inicio y fin, días antes (caduca pronto), colección de mensajes con `{name}`, desenvío y «parar si responde».

**No hay motor**: guardar no activa nada y ningún automático se dispara. Los disparadores son de Infloww y están sin probar contra OnlyFans. El CRM no lee hoy el cumpleaños del fan.

## Pendiente (sin probar contra OnlyFans)

- Transporte del masivo y del automático (cola de OnlyFans, envío por fan, bandeja prioritaria, etiquetas, desenvío).
- «Masivos de OF»: leer los masivos hechos en OnlyFans. El chip enseña el aviso y ninguna fila.
- Programador: un masivo «programado» no se lanza solo.
- Motor de automáticos.
- Vistos, compras e ingresos por masivo.
