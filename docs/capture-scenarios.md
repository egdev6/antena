# Escenarios de captura

Desde la versión **0.26.0**, Antena publica las entradas de captura en
[`escenarios/manifest.json`](../escenarios/manifest.json) y las acciones en
[`escenarios/escenarios.mjs`](../escenarios/escenarios.mjs). No son un catálogo
de capturas ya producidas. Cada pantalla o toma aparece en
[`capabilities.json`](../capabilities.json) con `kind: "scenario"` y el mismo ID
del manifiesto, sin prefijo. Todas son web; las tomas publican duración y tamaño
del viewport en píxeles CSS. El tamaño y el recorte de las pantallas se deciden
por captura.

## Cobertura

El manifiesto conserva los 32 IDs de captura del perfil de Antena 0.21 de
Montaje y las cuatro tomas web de 0.21.1. Desde la versión 0.30.0 añade las
tomas `widget-pregunta` y `widget-tierlist`, y la alerta editada por MCP.

| Escenario | Pantallas |
| --- | --- |
| Editor del dock y controles abiertos | `paneles.vista.dock-editor`, `dock.control`, `dock.columnas`, `dock.atajos`, `dock.emision` |
| YouTube y alertas | `conexiones.youtube`, `overlay.alerta.ytsubcount`, `historial.alertas`, `alertas.bienvenida.variaciones`, `overlay.alerta.bienvenida`, `overlay.alerta.racha`, `overlay.alerta.jewels` |
| Conexión experimental | `conexiones.obs` |
| Entrevista | `widgets.entrevista`, `entrevistas.lista`, `entrevistas.editor`, `entrevistas.guardar`, `entrevistas.parar`, `dock.entrevista`, `widget.entrevista` |
| Personalizados | `overlays.editor.permisos`, `overlays.editor.codigo-css`, `personalizados.lista`, `personalizados.valores`, `personalizados.campos` |
| Temas | `apariencia.temas`, `apariencia.temas.activar` |
| Widgets | `widgets.redes-sociales`, `widget.redes-sociales`, `widgets.mensajes-en-pantalla`, `widget.mensajes-en-pantalla` |
| Registro | `registro.directos` |
| Alerta editada por MCP | `mcp-alerta-antes`, `mcp-alerta-despues` |

Las tomas son `alerta-overlay` (8 s), `temas-en-vivo` (10 s),
`widget-rotador` (9 s), `chat-demo` (7 s), `widget-pregunta` (9 s) y
`widget-tierlist` (9 s).

La sección `alertaMcp` arranca el servidor MCP real de la exportación
(`src/mcp.mjs`, por stdio) contra la instancia del escenario. Crea un tema
inactivo con `crear_tema`, cambia su alerta de seguidor con `editar_alerta` y
captura la vista previa antes y después. El proceso MCP solo puede hacer
peticiones a esa instancia y no arranca otra.

Con el panel de 0.25 se muestra la vista previa en vivo en la tarjeta de
Personalizados, la pregunta de entrevista sin media sobre fondo transparente
y la cabecera actual de Directos anteriores. El dock comprueba que cambia tras
guardar sin recargar la página. El escenario de OBS muestra el estado real
sin conexión, sin contactar con ninguna instalación de OBS. No se declaran
tomas nativas, capturas externas ni pantallas derivadas; los escenarios de
Temas conservan los grupos de máscaras de sus muestras para que el arnés
pueda derivar capturas aparte.

## Consumo y validación

El arnés ejecuta `instalar` y `construir` en una exportación desechable de la
versión indicada. `fuentes.origen` se resuelve respecto a la raíz de recursos
del arnés; `fuentes.destino`, dentro de la exportación. La interfaz React debe
estar compilada. Para cada sección o toma, `arrancar({ raiz, datos })` recibe
esa exportación y un directorio de datos temporal vacío. Arranca la app en
un puerto de bucle local, con datos ficticios. El arnés proporciona Chromium
y el grabador, limita la red a bucle local y llama a `parar()` al terminar.
Para grabar las tomas sin peticiones al CDN, `prepararTomas` elimina los enlaces
remotos de tipografías solo en la exportación desechable. `raiz` puede estar
anidada en otro checkout, como las exportaciones de Montaje bajo `.montaje/`,
si sus archivos no están rastreados, estén ignorados o no. Si detecta `.git`
en `raiz` o sus ancestros (incluidos los worktrees enlazados), el hook consulta
el índice de Git y se detiene si no puede comprobarlo o si está rastreado
alguno de los cinco HTML: `public/overlay.html`, `public/widgets/chat.html`,
`public/widgets/goal.html`, `public/widgets/question.html` y
`public/widgets/tierlist.html`. Sin `.git`, no ejecuta Git. Antes de escribir,
comprueba que los cinco sean archivos regulares sin enlaces, que se puedan leer
y que los que vaya a modificar se puedan escribir.

Al editar un escenario, actualiza el manifiesto y su entrada en el contrato.
El test comprueba que cada ID usado como `pantalla` se declare en el manifiesto.
Desde la raíz de Antena, con las dependencias de desarrollo instaladas, las
comprobaciones no arrancan el arnés ni necesitan un checkout de Kede:

```sh
node --test test/capabilities.test.mjs
```

Con un checkout de Kede en un directorio hermano se pueden comprobar los
archivos con su CLI:

```sh
node ../kede/bin/kede-capabilities.mjs validate capabilities.json
node ../kede/bin/kede-capabilities.mjs validate-scenarios escenarios/manifest.json
```
