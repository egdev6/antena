# Ahora suena

**Widgets › Ahora suena** muestra portada, título y artista de MusicBee o Spotify en una capa transparente. Elige una fuente y pulsa **Guardar**. **Desactivado** es el valor inicial: no consulta ningún reproductor. El widget no reproduce audio ni controla la reproducción.

## MusicBee

1. [Instala el complemento de Antena](../integrations/musicbee/README.md). Si la release incluye `mb_AntenaNowPlaying.zip`, descárgalo; si no, compílalo.
2. En MusicBee, ve a **Editar › Preferencias › Plugins** y habilita **Antena Ahora suena**. El complemento solo escucha en `127.0.0.1` en el mismo Windows que MusicBee.
3. En Antena, ve a **Widgets › Ahora suena**, escoge **MusicBee**, indica `http://127.0.0.1:8080` (o el puerto que hayas configurado) y guarda. No añadas `/nowplaying`. La conexión la abre Antena, no Meld.
4. Si el panel indica **Sin conexión**, comprueba que MusicBee esté abierto, que el complemento esté activo y que la URL tenga el puerto correcto. Una pausa no equivale a una desconexión.

Antena consulta `/nowplaying` y `/nowplaying/artwork`. Meld recibe la portada desde Antena, en `/api/nowplaying/artwork`.

Si ya usabas MBXHub, puedes conservar la URL y el complemento. Antena sigue aceptando las direcciones HTTP(S) de loopback o de IP privada de la LAN, sin credenciales, consulta ni fragmento.

## Spotify

1. Crea tu propia aplicación en el [Spotify Developer Dashboard](https://developer.spotify.com/dashboard) eligiendo **Web API**. Registra la URI exacta `http://127.0.0.1:4500/oauth/spotify`. Si Antena usa otro puerto, registra esa misma URI con el puerto real. Usa la IP de loopback, no `localhost`.
2. En **Conexiones › Spotify**, pega el **Client ID**, guarda y pulsa **Conectar Spotify** para autorizar tu cuenta. Antena usa OAuth con PKCE; no necesita Client Secret. Si tu aplicación está en modo de desarrollo, revisa qué cuentas tiene admitidas en el Dashboard.
3. En **Widgets › Ahora suena**, selecciona **Spotify** y guarda. La cuenta y los errores de lectura aparecen en el panel. Puedes volver a **Conexiones › Spotify** desde el widget.

Se solicita solo `user-read-currently-playing`. Antena lee `/v1/me/player/currently-playing`: una respuesta 204 significa que no hay reproducción y, ante un 429, se respeta `Retry-After`.

## Añadir a la emisión

- **Meld:** copia la URL de **Fuente de navegador**, normalmente `http://127.0.0.1:4500/widget/nowplaying`. Añádela como fuente de navegador de **1920×1080** y coloca la capa en tu escena. No uses `?demo` en la emisión: esa URL muestra datos ficticios y sirve para revisar el diseño sin conectar un reproductor.
- **Overlay propio:** el hueco coloca el widget en su rectángulo `[x, y, ancho, alto]`. `params.design` puede sobrescribir el diseño guardado para ese hueco; usa `card`, `vinyl` o `strip`, no `layout`.

```js
antena.slots.place({
  musica: { widget: 'nowplaying', params: { design: 'strip' },
    rect: [64, 952, 848, 64], fit: 'slot', enter: 'down', exit: 'down' },
}, { duration: 300 });
```

El panel ofrece **A · Tarjeta glow** (`card`), **B · Portada y vinilo** (`vinyl`) y **C · Cinta inferior** (`strip`). **Mostrar álbum** añade el nombre del álbum, no controla la portada. **Ocultar en pausa** deja la capa transparente al pausar; si está apagado, mantiene los datos de la pista pausada. Sin pista activa o si se pierde la conexión, la capa se oculta.

El diseño, la visibilidad y el **CSS personalizado** (`widgets.nowPlaying`) pertenecen al tema. Por ejemplo, `.track-title { color: #fff; }` cambia el color del título; guarda CSS vacío para volver al estilo base. La fuente y la conexión (`nowPlaying` y `spotify` en la configuración general) son independientes del tema.

Por MCP, `ver_widgets` devuelve `urls.ahoraSuena`. `editar_widget` con `widget: "nowPlaying"` y `cambios: { design: "vinyl" }` cambia solo el aspecto.

## Comprobaciones pendientes

- **MusicBee:** el 25/12/2026 se comprobaron en MusicBee 3.7.1 (edición de Microsoft Store) el título, el artista, el álbum, la portada, los cambios de pista y de álbum, la pausa, la reanudación y el cierre. Queda pendiente probar la edición con instalador. La compatibilidad con MBXHub se comprueba con respuestas simuladas.
- **Spotify real:** no se han verificado el consentimiento y la reproducción con una cuenta real ni que el alcance baste para una app nueva bajo las restricciones actuales del modo de desarrollo, tipo de cuenta y cuota. Las respuestas HTTP se prueban con simulaciones; los límites concretos de Spotify dependen del modo de la app y no se garantizan.
