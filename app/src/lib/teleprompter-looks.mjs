// Imagen de cada mirada de un bloque: [MIRA: izquierda, la tetera | tetera.png]. Se guarda en la propia nota,
// así que el formato del guion no cambia. El teleprompter la lee igual (public/widgets/teleprompter.html).
const GAZE = /\[(\s*mira\s*:)([^\]]*)\]/giu;
const IMAGE = /^(.*?)\s*\|\s*([^|/\\]+\.(?:png|jpe?g|webp|gif|avif|apng|svg))\s*$/isu;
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

/**
 * Como withImage, para cuando la imagen llega más tarde (una subida) y el texto ha podido cambiar: busca la misma
 * mirada que se eligió, target, aunque ya no sea la número index. Devuelve null si ya no está o si hay dos iguales.
 */
export function imageFor(text, index, target, image) {
  const list = gazes(text), same = g => g?.text === target.text && g.image === target.image;
  if (!same(list[index]) && list.filter(same).length !== 1) return null;
  return withImage(text, same(list[index]) ? index : list.findIndex(same), image);
}
