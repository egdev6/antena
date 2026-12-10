# Firma y notarización de macOS (#244)

Antena prepara un DMG universal (Apple Silicon e Intel, macOS 13.5 o posterior).
La firma **Developer ID Application** y la notarización de Apple no sustituyen a
**minisign**, que protege las actualizaciones de Tauri. Ningún workflow publica
la release ni crea tags.

## Preparar el entorno en GitHub

En `egdev6/antena`, el mantenedor debe crear el Environment `macos-signing`,
limitarlo a la rama `main` y configurar `egdev6` como revisor obligatorio. Carga
allí los **mismos** certificado Developer ID (equipo `SRD8T33RU5`) y clave API de
App Store Connect que usa Quorb. No guardes los valores en el repositorio, notas,
logs, inputs del workflow ni secretos globales del repositorio.

| Secreto | Valor | Paso que lo recibe |
| --- | --- | --- |
| `APPLE_CERTIFICATE` | Certificado Developer ID Application y su clave privada exportados en un `.p12` codificado en base64 | Compilar la app y el dmg de macOS |
| `APPLE_CERTIFICATE_PASSWORD` | Contraseña de ese `.p12` | Compilar la app y el dmg de macOS |
| `APPLE_SIGNING_IDENTITY` | Nombre completo de la identidad Developer ID Application, incluido el equipo `SRD8T33RU5` | Compilar la app y el dmg de macOS |
| `APPLE_API_KEY_P8` | Contenido del fichero `.p8`, con sus saltos de línea | Enviar el DMG a notarizar sin esperar; Consultar el envío a Apple; Consultar historial, estado y log de Apple |
| `APPLE_API_KEY` | ID de esa clave de App Store Connect | Los mismos pasos de API |
| `APPLE_API_ISSUER` | Issuer ID de App Store Connect | Los mismos pasos de API |

`pnpm desktop:build:mac` firma dentro de Tauri con runtime endurecido. Usa el
sidecar universal de Node y los tres permisos de JIT y carga de librerías de
[`entitlements.plist`](../src-tauri/entitlements.plist). El build de `main` (incluidos
sus hooks) se ejecuta en el paso de firma aprobado; la instalación de dependencias
no recibe los secretos. Se eliminan del entorno de Tauri `APPLE_API_*`, `APPLE_ID`,
`APPLE_PASSWORD` y `APPLE_TEAM_ID`: Tauri no debe iniciar la notarización. El ID de
equipo se comprueba en la firma; no hace falta un secreto aparte. Cada paso API
usa una `.p8` exclusiva `0600` en `RUNNER_TEMP`; se borra al salir y en un paso
`always()` como respaldo.

## Release → reanudar → publicar

1. Desde **Actions › Release**, en `main`, indica la versión sin `v`. Debe coincidir
   con los manifiestos y tener notas en `docs/releases/v<versión>.md`. La opción
   `macos` está activada por defecto. Desmárcala (`macos: false`) para preparar solo
   Windows: se omite `build-macos` antes de pedir aprobación, sin esperar a
   `macos-signing`. Si está activada, tras esa aprobación se firman y comprueban
   la app, Node y el DMG. El `.app.tar.gz` se empaqueta a partir de la app **ya firmada**.
2. `build-macos` guarda `macos-notary-checkpoint-<run_id>-<intento>` (el DMG firmado
   y un manifiesto con tamaño, SHA-256 y origen). Primero guarda y confirma
   `macos-notary-attempt-<versión>` en GitHub; luego consulta
   `notarytool history --output-format json`. Si la consulta es válida y no
   devuelve el mismo nombre de DMG, ejecuta el único `notarytool submit`, sin
   `--wait`. Guarda el UUID en el resumen y en el artifact
   `macos-notary-receipt-<run_id>-<intento>`: es el manifiesto completado con UUID e
   ID/digest del ZIP del checkpoint. Checkpoint y recibo son inmutables y se
   retienen **14 días**. Anota run ID, intento y versión. Que el envío termine
   no implica que Apple lo haya aceptado.
3. El job Windows `sign-and-release`, en `PROD-release`, prepara `v<versión>` como
   borrador. Firma el `.exe` y, si `build-macos` terminó bien, los bytes exactos del
   `.app.tar.gz` con la clave minisign existente. Un único `latest.json` apunta al
   mismo tarball desde `darwin-aarch64` y `darwin-x86_64`; no se toca la clave
   pública. Si se omite, falla o se cancela el job de macOS, el borrador queda
   solo Windows. Rechazar la aprobación de `macos-signing` también deja seguir
   a Windows; su aprobación en `PROD-release` se mantiene. No hace falta
   esperar la respuesta de Apple ni ejecutar resume para crear el borrador.
   En ningún caso se adjunta aquí el DMG.
4. Con el borrador ya creado, ejecuta **Actions › macOS: reanudar notarización**,
   en `main`, con `version`, `source_run_id` y `source_run_attempt`. Deja
   `submission_id` vacío si hay recibo. El preflight sin Environment ni secretos
   Apple solo identifica el run y los artifacts. Tras una nueva aprobación
   `macos-signing`, el job `resume` valida los ZIP y el manifiesto, y comprueba
   el borrador con `contents: write` antes de consultar Apple. GitHub oculta
   los borradores a los tokens de solo lectura. El SHA-256 del DMG **antes**
   del staple no es el digest del ZIP ni el SHA-256 del DMG final.
   - `In Progress` o `Accepted` sin log: pendiente, no se adjunta nada. Vuelve a
     ejecutar **reanudar** más tarde.
   - `Invalid`, `Rejected` o el log no corresponde al checkpoint: no se adjunta
     nada. Investiga el log; no reenvíes el DMG.
   - `Accepted` con UUID y SHA-256 del DMG original confirmados por el log de
     Apple: se grapa el ticket, se verifica el DMG y la app montada en solo
     lectura, y se adjunta **solo** el DMG grapado al mismo borrador, sin
     sobrescribir assets. No recompila ni modifica el actualizador.
5. Revisa los assets de `v<versión>` y prueba el DMG en un Mac real antes de
   publicar una release de macOS. El mantenedor publica el borrador a mano, en
   una operación separada. No publiques ni cambies el borrador mientras corre
   resume. Si el borrador ya tiene actualizador de macOS, no lo publiques como
   si se hubiera verificado tras un resultado pendiente o rechazado. Una
   recuperación que parta de un borrador solo Windows puede adjuntar el DMG,
   pero no añade entradas Darwin al actualizador.

## Envío ambiguo o sin recibo

Si hubo timeout, cancelación o error al guardar el recibo, **no uses Run workflow
para esa misma versión ni vuelvas a enviar el DMG**.

Si el run original se detuvo antes de crear el borrador, abre **ese mismo run**
en Actions y elige **Re-run failed jobs** para recuperar los jobs de Windows y
`sign-and-release` que no terminaron. Se conservan el run ID, el commit y los
artifacts vigentes del intento original; `build-macos` solo se ejecuta en el
primer intento, por lo que este rerun no reenvía nada. Después de crear el
borrador, usa el número de intento **original** del checkpoint en
`source_run_attempt`, no el número del rerun. Si GitHub no ofrece esa opción
o faltan artifacts, revisa el run con el mantenedor, sin abrir otro Release.

El guard consulta el nombre exacto `macos-notary-attempt-<versión>` en **todo el
repositorio**, no solo en el run actual. Si encuentra una marca o la consulta
falla, bloquea el envío. El grupo de concurrencia `release` serializa los runs;
antes de contactar con Apple, el job debe subir la marca inmutable y confirmar
su ID en GitHub. La marca se conserva aunque no llegue el recibo, y se solicita
una retención de **90 días** (sujeta a la configuración de GitHub).

El paso de envío usa las mismas credenciales del equipo para leer todo el
`history` devuelto por `notarytool`, no solo las 20 entradas que muestra
diagnóstico. El historial sirve para **vetar**, no para demostrar que no hubo
un envío. Una coincidencia exacta con `antena_<versión>_universal.dmg` bloquea
el envío en cualquier estado e indica el UUID para diagnóstico y resume. Si
falla la consulta o el JSON no contiene un historial válido, el workflow no
envía nada. El tamaño de la lista y los metadatos de paginación no bloquean
por sí solos.

**Riesgo residual aceptado:** si GitHub ya purgó la marca de 90 días y Apple
ya no muestra el envío original, un nuevo Release de la misma versión podría
reenviar el DMG. **Nunca dispares otro Release para una versión con un envío
ambiguo.** Usa diagnóstico y resume con el run original.

Usa **Actions › macOS: diagnóstico de notarización** en `main` con aprobación
del Environment:

1. Deja `submission_id` vacío para ver hasta 20 envíos recientes (`history`).
   Se comparte clave con Quorb: nombre y fecha sirven para buscar, no para
   identificar el envío con certeza.
2. Usa el UUID candidato para ver `info` y, si terminó, `log`. Si falta el
   recibo, pasa ese UUID en `submission_id` al reanudar. Solo el `jobId` y el
   `sha256` del log de Apple, comparados con el UUID y el DMG retenido, autorizan
   el staple. Diagnóstico no envía paquetes ni escribe en la release.
3. Si no queda un checkpoint vigente, no se reconstruye ni se sustituye. Si
   resulta incierto si GitHub adjuntó el DMG, inspecciona el borrador antes de
   actuar; resume no sobrescribe un nombre existente.

## Comprobar en un Mac real

Descarga el DMG revisado por el canal normal de descarga. No quites la
cuarentena ni desactives Gatekeeper. Estas comprobaciones son independientes
de las pruebas locales con fixtures:

```sh
DMG=antena_1.2.3_universal.dmg  # sustituye 1.2.3 por la versión real
xcrun stapler validate "$DMG"
spctl --assess --type open --context context:primary-signature --verbose=4 "$DMG"

# Tras abrir el DMG, copiar antena.app a Aplicaciones y expulsarlo:
APP=/Applications/antena.app
codesign --verify --deep --strict "$APP"
codesign --verify --deep --strict "$APP/Contents/MacOS/node"
codesign -dv --verbose=4 "$APP"
codesign -dv --verbose=4 "$APP/Contents/MacOS/node"
codesign -d --entitlements - "$APP/Contents/MacOS/node"
spctl --assess --type execute --verbose=4 "$APP"
```

La firma de ambos debe mostrar Developer ID Application para `SRD8T33RU5` y
runtime endurecido. Lanza la app instalada con un perfil de pruebas y sin otro
Antena en el puerto: debe arrancar **su Node embebido** y abrir el panel del
servidor (`127.0.0.1:4500` por defecto). Comprueba la primera apertura bajo
Gatekeeper y prueba ambas arquitecturas cuando haya equipos disponibles. Que
CI verifique el ticket y la app montada no demuestra el arranque en un Mac real
ni la actualización en una instalación existente. El primer run con Apple y
la comprobación manual siguen pendientes.
