# Mi Grimorio — Worker de notificaciones push

Envío diario real por Web Push: horóscopo (8:00 por defecto) y carta del
día (8:05 por defecto), en la zona horaria local de cada usuaria, con
preferencias y horarios configurables desde «Mis notificaciones» en la app.

## Piezas

- `../index.html` — invitación elegante, preferencias y suscripción
  PushManager asociada a la usuaria.
- `../sw.js` — recibe el push, muestra la notificación con el icono nuevo
  y al tocarla abre la sección exacta (horóscopo / Carta del Día).
  La carta la asigna el sistema existente al abrir: nunca se genera otra.
- `../push-schema.sql` — tablas `grimorio_push_subs` (suscripción por
  dispositivo, con RLS) y `grimorio_push_envios` (control de duplicados).
- Este Worker — cron cada 5 minutos; lee suscripciones con la
  service_role key, respeta tz/horarios/preferencias, reclama el envío
  del día (sin duplicados), cifra con RFC 8291 (aes128gcm), firma VAPID,
  reintenta ante fallos temporales y borra suscripciones inválidas
  (404/410).

## Activación en vivo (pasos exactos)

1. **Crear las tablas**: en Supabase → SQL Editor, ejecutar
   `../push-schema.sql` completo.
2. **Generar claves VAPID** (una sola vez; guardarlas bien, si se pierden
   hay que re-suscribir a todas):
   ```bash
   npx web-push generate-vapid-keys
   ```
   Entrega `Public Key` y `Private Key` en base64url.
3. **Poner la clave pública** (no es secreta) en dos lugares, la misma:
   - `../index.html`: constante `VAPID_PUBLICA`.
   - `wrangler.toml`: `VAPID_PUBLIC_KEY`.
   Publicar de nuevo la app (GitHub → Cloudflare Pages).
4. **Desplegar el Worker** (cuenta Cloudflare de AppIA):
   ```bash
   cd worker-push
   npx wrangler login
   npx wrangler secret put SUPABASE_SERVICE_KEY   # service_role de Supabase
   npx wrangler secret put VAPID_PRIVATE_KEY      # clave privada del paso 2
   npx wrangler deploy
   ```
   La clave privada y la service_role viven solo como secrets del Worker:
   nunca en el frontend ni en el repositorio.
5. **Probar**:
   - Abrir `https://mi-grimorio-push.<cuenta>.workers.dev/salud` → `{"ok":true}`.
   - En la app (iPhone: primero agregada a pantalla de inicio, iOS 16.4+;
     Android: Chrome), activar en «Mis notificaciones».
   - Poner un horario a unos minutos en el futuro y esperar el cron
     (cada 5 min); la notificación debe llegar con la app cerrada y al
     tocarla abrir la sección exacta, con la misma carta de Inicio.
   - Logs: `npx wrangler tail` muestra el resumen de cada corrida.

## Notas

- El horóscopo solo se envía si la usuaria guardó su signo; el texto es el
  definido por Erika y el contenido personal se ve al abrir la sección.
- Ventana de envío: 10 minutos tras la hora elegida; el reclamo en
  `grimorio_push_envios` garantiza un solo envío por dispositivo, tipo y
  fecha local aunque el cron corra varias veces.
- Si un envío falla por red/5xx, se reintenta en la corrida y se libera el
  reclamo para reintentar en el siguiente cron dentro de la ventana.
- Cambiar de dispositivo: cada uno crea su propia suscripción; las
  preferencias viajan en la cuenta y el historial no se pierde.

## Cloudflare Git (importante)
El repo `erikaxingu/app-grimorio` contiene Pages (raíz) y dos Workers
(`worker-push/`, `worker-pagos/`), cada uno con su `wrangler.toml`.
Para `mi-grimorio-push`, en Cloudflare → Worker → Settings → Build:
- Root directory: `worker-push`
- Deploy command: `npx wrangler deploy`
Si el root queda en la raíz del repo, cada commit de la app redespliega
una versión vieja/equivocada y sobrescribe despliegues manuales
(/prueba 404, sin portal). No poner wrangler.toml en la raíz: es Pages.
