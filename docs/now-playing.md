# Ahora suena

**Widgets › Ahora suena** muestra portada, título y artista de MusicBee o Spotify en una capa transparente. Elige una fuente y pulsa **Guardar**. **Desactivado** es el valor inicial: no consulta ningún reproductor. El widget no reproduce audio ni controla la reproducción.

## MusicBee (MBXHub)

1. Descarga el complemento MBXHub para MusicBee. Cierra MusicBee, descomprime el paquete si hace falta y coloca la DLL del complemento y los archivos que indique su distribución en la carpeta `Plugins` de MusicBee.
2. Vuelve a abrir MusicBee. En **Editar › Preferencias › Complementos**, habilita MBXHub y comprueba que esté sirviendo HTTP. La dirección predeterminada en Antena es `http://127.0.0.1:8080`.
3. En **Widgets › Ahora suena**, escoge **MusicBee**, indica la URL base de MBXHub (sin añadir `/nowplaying`) y guarda. La dirección se interpreta desde el equipo donde corre Antena, no desde Meld. Usa HTTP(S) de loopback o una IP privada de tu LAN, sin credenciales, consulta ni fragmento. No expongas MBXHub a Internet.
4. Si el panel indica **Sin conexión**, revisa que MusicBee esté abierto, que MBXHub esté activo y que el equipo de Antena pueda acceder a la URL. Una pausa no equivale a una desconexión.

Antena consulta `/nowplaying` y `/nowplaying/artwork`. Sirve la portada de la pista actual desde su propia ruta `/api/nowplaying/artwork`; Meld no consulta MBXHub.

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

- **MBXHub real:** la forma exacta del JSON de `/nowplaying` no se ha verificado con MusicBee. El adaptador se probó con datos simulados (etiquetas planas o dentro de `track`/`currentTrack` y estados de reproducción explícitos o booleanos). Falta confirmar los campos, los estados y el tipo de la respuesta de `/nowplaying/artwork` con el complemento real.
- **Spotify real:** no se han verificado el consentimiento y la reproducción con una cuenta real ni que el alcance baste para una app nueva bajo las restricciones actuales del modo de desarrollo, tipo de cuenta y cuota. Las respuestas HTTP se prueban con simulaciones; los límites concretos de Spotify dependen del modo de la app y no se garantizan.
