// The script editor picks the picture of each gaze note; it is stored inside the note itself.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gazes, imageFor, withImage } from '../app/src/lib/teleprompter-looks.mjs';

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

test('every image the library offers can go into a note and come out of it', () => {
  for (const image of ['a.png', 'a.JPG', 'a.jpeg', 'a.webp', 'a.gif', 'a.avif', 'a.apng', 'a.svg', 'a #%.JPG']) {
    const note = '[MIRA: izquierda]', changed = withImage(note, 0, image);
    assert.deepEqual(gazes(changed), [{ text: 'izquierda', image }]);
    assert.equal(withImage(changed, 0, ''), note);
  }
});

test('imageFor puts an uploaded picture on the same gaze even if the text changed meanwhile, or gives up', () => {
  const before = '[MIRA: izquierda] uno [MIRA: abajo] dos', target = gazes(before)[0];
  assert.equal(imageFor(before, 0, target, 'a.png'), '[MIRA: izquierda | a.png] uno [MIRA: abajo] dos');
  assert.equal(imageFor('[MIRA: arriba] cero ' + before, 0, target, 'a.png'), '[MIRA: arriba] cero [MIRA: izquierda | a.png] uno [MIRA: abajo] dos');
  assert.equal(imageFor('uno [MIRA: abajo] dos', 0, target, 'a.png'), null, 'it is gone');
  assert.equal(imageFor('[MIRA: arriba] [MIRA: izquierda] [MIRA: izquierda]', 0, target, 'a.png'), null, 'it could be either');
});
