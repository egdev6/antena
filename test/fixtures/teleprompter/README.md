# Fixture de guion de vídeo grabado

`video-grabado-ejemplo.json` es la salida sin cambios de Criterio en
`1ee0809` (egdev6/criterio#206, integrado en `main`).
Se generó desde Criterio, sin ejecutar Antena:

```sh
node skills/planificar-presentacion/scripts/generar-teleprompter.mjs \
  skills/planificar-presentacion/references/ejemplo-video-grabado/GUION.md \
  'Ejemplo de vídeo grabado'
```

La prueba de ida y vuelta no depende de un checkout de Criterio.
