# Ahora suena · Antena

**Objetivo.** Que la audiencia reconozca en un vistazo qué canción suena, con la sencillez de la escena Amuse de Meld, sin quitar atención al directo. Quien opera el directo debe saber en Antena si el widget tiene conexión y poder colocarlo sin tocar código.

**Fuente seleccionable.** Con MusicBee, Antena consulta en MBXHub (por defecto, `http://127.0.0.1:8080`) el JSON de `/nowplaying` y la imagen de `/nowplaying/artwork`. Con Spotify, el operador vincula su cuenta desde el panel. El widget no depende de la fuente: Meld añade la página de Antena `/widget/now-playing` como fuente de navegador transparente o incluye el widget como slot de un overlay personalizado. Las maquetas no consultan servicios ni reproducen audio. Las portadas y los metadatos de demostración son ficticios.

## Direcciones

En una fuente de ejemplo de 1920 × 1080 px, X/Y se miden desde el borde superior izquierdo. Los tamaños describen la pieza, sin contar el halo.

| Dirección | Posición y tamaño de ejemplo | Cambio de pista | Compromiso |
| --- | --- | --- | --- |
| A · Tarjeta glow compacta | X 64, Y 904 · 448 × 112 px | Sale por fundido de 200 ms; la nueva pista sube 9,6 px y se asienta en 300 ms. | Lectura estable con una silueta más visible. |
| B · Portada y vinilo | X 1520, Y 652 · 336 × 364 px | Fundido de 300 ms; el disco asoma una sola vez en 560 ms. | Da protagonismo al arte; pide una esquina libre. |
| C · Cinta inferior mínima | X 64, Y 952 · 848 × 64 px | Fundido y entrada lateral de 12,8 px en 200 ms. | La menor altura, a cambio de una portada pequeña. |

## Estados

- **Reproduciendo.** Portada, título y artista; álbum opcional. El título largo termina en una elipsis de una sola línea, sin desplazamiento continuo. La maqueta de estados muestra el título entero fuera de la escena.
- **Cambio de pista.** Cambian juntos portada y metadatos. Sin animaciones en bucle y con cambio inmediato si se solicita movimiento reducido.
- **Sin pista o sin conexión.** Se desvanece toda la pieza, incluido el halo; quedan cero elementos en la fuente incluso si el overlay mantiene el slot montado. Por ejemplo: MusicBee cerrado, MBXHub no disponible o Spotify sin cuenta vinculada. El aviso de conexión vive en el panel, no en la emisión.
- **Pausa.** Si «Ocultar en pausa» está activo, se aplica la misma salida. Si no, se conserva la última pista con el rótulo «En pausa». Una pausa no equivale a una pérdida de conexión.

**Slot del overlay (C).** La cinta entra en el espacio libre bajo la captura de «Invitado con pantalla» (`design/stream-layout/23-invitado-pantalla-glow.html`). Propuesta: `rect: [64, 952, 848, 64]`, `fit: "slot"`, `layer: "above"`, `enter: "down"`, `exit: "down"`, 300 ms con la curva de salida del sistema. El CSS del slot cambia el acento de la cinta (`.root { --linea: #FF335E; }`); el widget ocupa el rectángulo, sin arrastrar su posición independiente. La pista cambia dentro del slot. Mostrar o retirar el slot es otra transición. El registro del widget en el host no forma parte de estas maquetas.

**Panel.** «Fuente de reproducción» alterna entre MusicBee (URL de MBXHub, estado y ayuda de conexión) y Spotify (estado de la cuenta y «Conectar Spotify» cuando no está vinculada). La posición y el tamaño de navegador, «Mostrar álbum» y «Ocultar en pausa» son ajustes comunes. Los problemas de conexión no se emiten en escena.

**Cómo revisar.** En A–C, selecciona «Título largo» para ver el cambio y «Sin reproducción» para comprobar la salida. «Ver transparencia» sustituye solo la escena de ejemplo por un damero. En C, desmarca y vuelve a marcar «Mostrar slot» con una pista activa. En el panel puedes simular una cuenta de Spotify vinculada, la pausa y la desconexión. Ningún control cambia datos de Antena o de Meld.
