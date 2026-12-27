# printed-voice

![A sound wave with a round mark in each corner](examples/wave.svg)

Prints a voice as a sound wave and plays it back from a photo of the page. The
recording itself is inside the drawing, so there is no server, account or link that
could stop working one day.

## Do you have a book with a wave like this one?

**English.** You can listen to it even if the app that made your book is gone.
[Download `reader.html`](https://github.com/willpelicari/printed-voice/raw/main/reader.html),
open it in your browser and choose a photo of the wave. It works offline and the
photo never leaves your device, so it's worth keeping a copy of the file with your
photos.

**Português.** Dá para ouvir a onda mesmo que o aplicativo que fez o seu livro não
exista mais. [Baixe o `reader.html`](https://github.com/willpelicari/printed-voice/raw/main/reader.html),
abra no navegador e escolha uma foto da onda. Ele funciona sem internet e a foto não
sai do seu aparelho, então vale a pena guardar uma cópia do arquivo junto com as suas
fotos.

**Français.** Vous pouvez écouter l’onde même si l’application qui a créé votre livre
n’existe plus. [Téléchargez `reader.html`](https://github.com/willpelicari/printed-voice/raw/main/reader.html),
ouvrez-le dans votre navigateur et choisissez une photo de l’onde. Il fonctionne sans
connexion et la photo ne quitte pas votre appareil : pensez à en garder une copie avec
vos photos.

If the link opens a page full of code, save that page as a file whose name ends in
`.html` and open the file. To try it without a book, use
[this photo](examples/photo.jpg), which holds a few made-up vowels.

## Using it in an app

```bash
npm install github:willpelicari/printed-voice
```

It is plain TypeScript with no dependencies, and it doesn't touch the DOM, the file
system or the network, so it should run anywhere JavaScript does. It is tested in
Node, both with `import` and with `require`.

```ts
import { readSound, waveSvg, WaveError, writeVoice } from 'printed-voice';

// Write: mono samples from -1 to 1, 16 000 per second.
const wave = writeVoice(samples);
const svg = waveSvg(wave); // already in the right size for paper

// Read: a grayscale image, one byte per pixel, from 0 (black) to 255 (white).
try {
  const { file, type } = readSound({ width, height, data });
  // `file` is a whole WAV or Ogg file, ready to be played.
} catch (error) {
  if (error instanceof WaveError) error.code; // 'not-found' or 'unreadable'
}
```

Reading a photo takes from a second to well over ten when the page is damaged, so run
it off the main thread if you can.

| Function                                          | What it does                                              |
| ------------------------------------------------- | --------------------------------------------------------- |
| `writeVoice(samples, size?)`                      | recording → wave, at the best quality that fits           |
| `readSound(image)`                                | image → audio file                                        |
| `waveSvg(wave)`, `wavePath(wave)`                 | wave → SVG file, or only the path of its bars             |
| `paintWave(wave, scale)`                          | wave → pixels                                             |
| `levelsOf`, `waveCapacity`, `makeWave`            | the steps of writing, for data of any kind                |
| `readWave(image)`                                 | image → the bytes, their kind and how many were repaired  |
| `encodeVoice`, `decodeVoice`                      | speech ↔ bytes                                            |
| `fromOgg`, `toOgg`                                | Ogg Opus file ↔ bytes (mono, 60 ms packets)               |
| `takePhoto` from `printed-voice/photo`            | fakes a photo of the page, to test without printing       |

`WAVE_SIZES` lists the sizes, from 104 × 44 mm to 161 × 84 mm. The voice is rebuilt
from a compact description, so it says the same thing and resembles the person, but it
isn't a faithful copy, and the longer the recording, the rougher it gets. The largest
size also has room for about 10 seconds of Opus at 6 kbit/s, which is closer to the
original.

## Printing

- Print at the size given in `WAVE_SIZES`, or larger, in dark ink on light paper.
- Leave the white margin alone and put nothing on top of the drawing.
- A quarter of the room is spent on error correction, so stains and scratches are
  usually fine, even over one of the corner marks.
- So far this has been tested with simulated photos (tilt, curved pages, blur, noise,
  shadows, stains and scratches), and **not yet with real paper and cameras**. Print a
  page and read it with your own phone before you order a book.

## The format

[SPEC.md](SPEC.md) describes every dot, so that a reader can be written from scratch in
any language. Waves already on paper can't be updated, which is why the format doesn't
change: `test/golden.json` holds drawings that every version must reproduce and read.

## Working on it

```bash
npm install      # also builds dist/ and reader.html
npm run build && npm test
```

## License

[MIT](LICENSE)
