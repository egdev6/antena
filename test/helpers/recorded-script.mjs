export const FORMATO = 'video-grabado/1';

export const recordedScript = () => ({
  title: 'Vídeo de prueba', formato: FORMATO, deck: 'ecosistema-gentle/engram-v2',
  blocks: [
    { id: 'a', title: 'Presentación', text: 'una dos tres cuatro', tipo: 'presentacion', diapositiva: 'una-ficha-ocupa-una-fila.c2' },
    { id: 'b', title: 'Explicación', text: 'palabra clave uno dos', tipo: 'explicacion', paneles: [
      { plantilla: 'largo/flujo', clave: 'palabra clave', contenido: { orden: [3, null, { literal: '  漢\n' }], 'clave.aparte': 0 } },
    ], transicion: 'suave' },
    { id: 'c', title: 'Cierre', text: 'fin aquí ahora', tipo: 'explicacion', paneles: [], transicion: 'marca' },
  ],
});
