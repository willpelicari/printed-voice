const TEXTS = {
  pt: {
    title: 'Ouça a voz que está na página',
    intro:
      'Fotografe a onda sonora impressa de perto, com a página bem aberta e as quatro bolinhas dos cantos aparecendo, e escolha a foto aqui embaixo.',
    pick: 'Escolher a foto',
    save: 'Guardar o áudio',
    private:
      'A foto não sai deste aparelho, porque tudo acontece dentro desta página, que também funciona sem internet. Se você guardar uma cópia dela, vai poder ouvir os seus livros mesmo que este site deixe de existir.',
    keep: 'Guardar uma cópia desta página',
    reading: 'Lendo a foto…',
    ready: 'Pronto, é só tocar para ouvir.',
    'not-found':
      'Não achei uma onda nesta foto. Tente de novo mais de perto, com as quatro bolinhas dos cantos dentro do quadro.',
    unreadable:
      'Achei a onda, mas não consegui ler tudo. Uma foto mais nítida, com luz por igual e a página bem esticada, costuma resolver.',
    broken:
      'Este aparelho não conseguiu abrir a imagem. Tente com uma foto em JPEG ou PNG.',
    unknown:
      'Esta onda guarda alguma coisa que não é um som, e esta página não sabe abrir.',
  },
  en: {
    title: 'Listen to the voice on the page',
    intro:
      'Take a close photo of the printed sound wave, with the page lying open and the round marks in all four corners showing, and then choose it below.',
    pick: 'Choose the photo',
    save: 'Save the audio',
    private:
      'The photo never leaves this device, because everything happens inside this page, which also works offline. If you keep a copy of it, you will be able to listen to your books even if this site is gone one day.',
    keep: 'Keep a copy of this page',
    reading: 'Reading the photo…',
    ready: 'It’s ready, just press play.',
    'not-found':
      'I couldn’t find a wave in this photo. Try again from a little closer, keeping all four corner marks inside the frame.',
    unreadable:
      'The wave is there, but I couldn’t read all of it. A sharper photo, with even light and the page held flat, usually does it.',
    broken:
      'This device couldn’t open the image. Try a JPEG or PNG photo instead.',
    unknown:
      'This wave holds something other than a sound, which this page doesn’t know how to open.',
  },
  fr: {
    title: 'Écoutez la voix imprimée sur la page',
    intro:
      'Prenez l’onde sonore en photo de près, avec le livre bien ouvert et les quatre repères ronds des coins visibles, puis choisissez la photo ci-dessous.',
    pick: 'Choisir la photo',
    save: 'Enregistrer le son',
    private:
      'La photo ne quitte pas cet appareil, car tout se passe dans cette page, qui fonctionne aussi sans connexion. Si vous en gardez une copie, vous pourrez écouter vos livres même si ce site disparaît un jour.',
    keep: 'Garder une copie de cette page',
    reading: 'Lecture de la photo…',
    ready: 'C’est prêt, il ne reste plus qu’à écouter.',
    'not-found':
      'Je n’ai pas trouvé d’onde sur cette photo. Réessayez d’un peu plus près, en gardant les quatre repères des coins dans le cadre.',
    unreadable:
      'L’onde est bien là, mais je n’ai pas réussi à tout lire. Une photo plus nette, avec une lumière régulière et une page bien à plat, suffit en général.',
    broken:
      'Cet appareil n’a pas pu ouvrir l’image. Essayez avec une photo en JPEG ou en PNG.',
    unknown:
      'Cette onde contient autre chose qu’un son, et cette page ne sait pas l’ouvrir.',
  },
};

const $ = id => document.getElementById(id);
let texts = TEXTS.en;
let said = '';

function say(what) {
  said = what;
  $('status').textContent = what ? texts[what] : '';
}

function speak(language) {
  texts = TEXTS[language];
  document.documentElement.lang = language === 'pt' ? 'pt-BR' : language;
  document.title = texts.title;
  for (const node of document.querySelectorAll('[data-text]'))
    node.textContent = texts[node.dataset.text];
  for (const button of document.querySelectorAll('[data-language]'))
    button.setAttribute(
      'aria-pressed',
      String(button.dataset.language === language),
    );
  say(said);
}
for (const button of document.querySelectorAll('[data-language]'))
  button.onclick = () => speak(button.dataset.language);
speak(
  (navigator.languages || [navigator.language])
    .map(l => l.slice(0, 2).toLowerCase())
    .find(l => TEXTS[l]) || 'en',
);

// On the web, the page offers itself as a file; a saved copy has no need to.
$('keep').hidden = !location.protocol.startsWith('http');

/** The grays of a photo, made smaller when it is huge. */
function grayOf(source) {
  const [w, h] = [source.naturalWidth, source.naturalHeight];
  const scale = Math.min(1, 4200 / Math.max(w, h));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(w * scale);
  canvas.height = Math.round(h * scale);
  const { width, height } = canvas;
  const pen = canvas.getContext('2d');
  // A see-through image would turn black otherwise.
  pen.fillStyle = '#fff';
  pen.fillRect(0, 0, width, height);
  pen.drawImage(source, 0, 0, width, height);
  const { data } = pen.getImageData(0, 0, width, height);
  const gray = new Uint8Array(width * height);
  for (let i = 0; i < gray.length; i++)
    gray[i] =
      0.3 * data[i * 4] + 0.59 * data[i * 4 + 1] + 0.11 * data[i * 4 + 2];
  return { width, height, data: gray };
}

const urls = [];
const urlOf = blob => {
  urls.push(URL.createObjectURL(blob));
  return urls[urls.length - 1];
};

$('photo').onchange = async event => {
  const [file] = event.target.files;
  if (!file) return;
  event.target.disabled = true;
  $('sound').pause();
  $('result').hidden = true;
  urls.splice(0).forEach(url => URL.revokeObjectURL(url));
  say('reading');
  const image = $('photo-seen');
  try {
    image.src = urlOf(file);
    await image.decode();
  } catch {
    say('broken');
    event.target.disabled = false;
    return;
  }
  // Lets the message show up before the work begins.
  await new Promise(done => setTimeout(done, 50));
  try {
    const sound = voice.readSound(grayOf(image));
    const url = urlOf(new Blob([sound.file], { type: sound.type }));
    $('sound').src = url;
    $('save').href = url;
    $('save').download = sound.type === 'audio/wav' ? 'voice.wav' : 'voice.ogg';
    $('result').hidden = false;
    say('ready');
  } catch (error) {
    say(error instanceof voice.WaveError ? error.code : 'unknown');
  }
  event.target.disabled = false;
  // So that choosing the same photo again works.
  event.target.value = '';
};
