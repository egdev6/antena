export const FORMATO = 'video-grabado/1';

export const recordedScript = () => ({
  title: 'Vídeo de prueba', formato: FORMATO,
  blocks: [
    { id: 'a', title: 'Presentación', text: 'una dos tres cuatro', tipo: 'presentacion', diapositiva: 'Pizarra / 例 @7' },
    { id: 'b', title: 'Explicación', text: 'palabra clave uno dos', tipo: 'explicacion', paneles: [
      { plantilla: 'largo/flujo', clave: 'palabra clave', contenido: { orden: [3, null, { literal: '  漢\n' }], 'clave.aparte': 0 } },
    ], transicion: 'suave' },
    { id: 'c', title: 'Cierre', text: 'fin aquí ahora', tipo: 'explicacion', paneles: [], transicion: 'marca' },
  ],
});
