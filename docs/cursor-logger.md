# Registro de cursor

En Windows, abre **Ajustes › Registro de cursor** y activa **Registrar el cursor durante el directo**. Viene desactivado y se guarda al cambiarlo. Requiere el PowerShell 5.1 que incluye Windows; no instala nada. En otros sistemas puedes cambiar los ajustes, pero el registrador no está disponible.

Con el ajuste activado, Antena deja un proceso oculto de PowerShell listo en segundo plano («en espera»). Al pulsar **Iniciar directo**, empieza a registrar al confirmarse la emisión. Antes de ese momento no crea ningún archivo. Cuando se confirma la primera grabación, o si ya estaba grabando cuando el archivo está listo, Antena pone una marca automática para sincronizar con la toma de pantalla. No es una garantía de que coincida con el primer fotograma.

Al terminar el directo, desactivar el ajuste o cerrar Antena, el registrador intenta cerrar el archivo abierto con un evento `fin`. Si Antena sigue abierta y el ajuste está activado, prepara otro proceso para el siguiente directo. Cambiar la carpeta sustituye el proceso en espera, sin mover el archivo de un directo en curso. El estado y la ruta del último archivo aparecen en **Ajustes › Registro de cursor**; si el registrador falla, el directo continúa.

Con el ajuste activado, el dock y la vista **Directo** muestran si el cursor se está registrando y si ya tiene la marca de sincronización. Tras cinco segundos de emisión, verás un aviso en rojo si el registrador no está grabando. Si el programa de emisión y el registrador llevan más de cinco segundos grabando a la vez sin la marca, también verás un aviso. Pulsa el aviso de **Directo** para abrir **Ajustes › Registro de cursor**.

## Archivo y privacidad

La carpeta predeterminada es `%USERPROFILE%\Videos\cursor`. Para usar otra, introduce una ruta absoluta local de Windows y pulsa Intro o sal del campo para guardarla. Para volver a la ruta de Windows, pulsa **Usar la carpeta predeterminada**. El nombre es `cursor-AAAA-MM-DD_HH-mm-ss.jsonl` (hora local). El registrador no sobrescribe archivos existentes.

El JSONL v1 contiene una cabecera con la geometría inicial de los monitores y del escritorio virtual. Registra posiciones en píxeles físicos, cuándo pulsas o sueltas los botones izquierdo, derecho y central, marcas y latidos. Cada evento tiene tiempo transcurrido y hora UTC en milisegundos. Evita cambiar la resolución, la disposición o la escala de los monitores durante la toma.

**Privacidad:** no captura pantallas, audio ni texto, ni registra texto tecleado. Solo registra el instante de la combinación de marca (Ctrl+Alt+M) si la usas. El archivo queda en el equipo e incluye su nombre, los monitores y el movimiento y los clics del ratón. Comparte el archivo solo con quien vaya a editar el directo.

## Descargar y comprobar

Haz una prueba corta: inicia el directo y la grabación, mueve el ratón y haz clic durante unos 30 s, y termina el directo. Lista los registros con `GET /api/cursor-logs` o `listar_registros_cursor`; si la página devuelve `next`, pásalo como `after` en HTTP o `despues` en MCP para continuar. Descarga el registro con `GET /api/cursor-logs/:id`; `leer_registro_cursor` también lo lee si no supera 256 KiB. La [referencia HTTP y MCP](public-stream-data.md#cursor-logs) describe la cabecera y los eventos. No hace falta acceder a la carpeta ni mover el original.

Revisa la resolución en la cabecera, que haya un evento `marca` de sincronización y que el último evento sea `fin` tras una parada normal. Entrega la copia JSONL junto con las grabaciones e indica qué monitor corresponde a la toma de pantalla.

El script incluido, `src/cursor-logger.ps1`, conserva `-Carpeta`, Ctrl+Alt+M para marcar y Ctrl+C para parar en una consola. En el modo `-Control` que usa Antena, el script emite `{"standby":true}` al quedar listo y espera `start` por la entrada estándar. Entonces crea el archivo y responde con `{"ready":true,"file":...}`. Durante la captura acepta `marca`; `fin` o EOF cierran el archivo y terminan el proceso. Si recibe `fin` o EOF en espera, termina sin crear el archivo.
