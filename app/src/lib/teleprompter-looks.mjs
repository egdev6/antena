// Imagen de cada mirada de un bloque: [MIRA: izquierda, la tetera | tetera.png]. Se guarda en la propia nota,
// así que el formato del guion no cambia. El teleprompter la lee igual (public/widgets/teleprompter.html).
const GAZE = /\[(\s*mira\s*:)([^\]]*)\]/giu;
const IMAGE = /^(.*?)\s*\|\s*([^|/\\]+\.(?:png|jpe?g|webp|gif))\s*$/isu;
const split = body => { const [, text = body, image = ''] = IMAGE.exec(body) || []; return { text, image }; };

/** Notas de mirada de un texto, en orden: { text, image }. Una sin contenido no cuenta. */
export function gazes(text) {
  return [...String(text).matchAll(GAZE)].filter(m => m[2].trim()).map(m => { const { text, image } = split(m[2]); return { text: text.trim(), image }; });
}

/** El texto con la imagen de la mirada número index cambiada; image vacío la quita. */
export function withImage(text, index, image) {
  let i = -1;
  return String(text).replace(GAZE, (note, head, body) => {
    if (!body.trim() || ++i !== index) return note;
    return `[${head}${split(body).text.trimEnd()}${image ? ` | ${image}` : ''}]`;
  });
}
