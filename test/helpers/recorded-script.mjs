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

export const chapterScript = () => {
  const { title, formato, blocks: [, explanation, closing] } = recordedScript();
  return { title, formato, blocks: [
    { id: 'hook', title: 'Gancho', text: 'Vamos a verlo.', tipo: 'explicacion' },
    { id: 'intro', title: 'Introducción', text: 'Una breve introducción.', tipo: 'explicacion', transicion: 'suave' },
    { ...explanation, tipo: 'demo', pantalla: 'captura-01', inicio_s: 0,
      capitulo: { numero: 1, total: 2, titulo: '  Uno\tdos  tres\ncuatro cinco seis  ' } },
    { ...closing, capitulo: { numero: 2, total: 2, titulo: 'á'.repeat(48) } },
  ] };
};
