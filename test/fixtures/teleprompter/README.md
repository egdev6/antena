# Fixture de guion de vídeo grabado

`video-grabado-ejemplo.json` es la salida sin cambios de Criterio en
`dd8cc4badd683bab44b1d1bdfbe382558ab114b6` (egdev6/criterio#205; los archivos
de origen son idénticos a los de `639e3002f078396bda5449ae473bf5fdef654dfc`).
Se generó desde Criterio, sin ejecutar Antena:

```sh
node skills/planificar-presentacion/scripts/generar-teleprompter.mjs \
  skills/planificar-presentacion/references/ejemplo-video-grabado/GUION.md \
  'Ejemplo de vídeo grabado'
```

La prueba de ida y vuelta no depende de un checkout de Criterio.
