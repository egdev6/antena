// The script editor picks the picture of each gaze note; it is stored inside the note itself.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gazes, withImage } from '../app/src/lib/teleprompter-looks.mjs';

const text = 'Hola [VOZ: baja] uno [MIRA: izquierda, la tetera] dos\n[mira:arriba | vieja.png] tres [MIRA] [MIRA: ] [nota | x.png] fin [MIRA: a cámara]';

test('gazes lists the gaze notes of a block with their picture', () => {
  assert.deepEqual(gazes(text), [
    { text: 'izquierda, la tetera', image: '' }, { text: 'arriba', image: 'vieja.png' }, { text: 'a cámara', image: '' },
  ]);
  assert.deepEqual(gazes('sin notas'), []);
});

test('withImage sets, changes and removes the picture of one note and leaves everything else as it is', () => {
  const set = withImage(text, 0, 'tetera roja.png');
  assert.equal(set, text.replace('la tetera]', 'la tetera | tetera roja.png]'));
  assert.equal(withImage(set, 0, ''), text);
  assert.equal(withImage(text, 1, 'nueva.webp'), text.replace('[mira:arriba | vieja.png]', '[mira:arriba | nueva.webp]'));
  assert.equal(withImage(text, 1, ''), text.replace('[mira:arriba | vieja.png]', '[mira:arriba]'));
  assert.equal(withImage(text, 2, 'a$&b.png'), text.replace('a cámara]', () => 'a cámara | a$&b.png]'));
  assert.equal(withImage(text, 9, 'x.png'), text);
});
