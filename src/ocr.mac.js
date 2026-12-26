// Legge il testo di una foto con il riconoscimento incluso in macOS (Vision): funziona senza internet.
// Lo esegue osascript, non Node. Stesse entrate e uscite di ocr.ps1: OCR_IN, OCR_OUT e le parole in JSON.
ObjC.import('AppKit');
ObjC.import('CoreImage');
ObjC.import('Vision');

function run() {
  const env = $.NSProcessInfo.processInfo.environment;
  const variable = (name) => ObjC.unwrap(env.objectForKey(name));

  // Il verso scritto nella foto (EXIF) viene applicato subito.
  const options = $.NSDictionary.dictionaryWithObjectForKey($.NSNumber.numberWithBool(true), $.kCIImageApplyOrientationProperty);
  const photo = $.CIImage.imageWithContentsOfURLOptions($.NSURL.fileURLWithPath(variable('OCR_IN')), options);
  if (photo.isNil()) throw new Error('BAD_IMAGE');

  /** `turn` è un verso EXIF: 1 diritta, 6 un quarto di giro a destra, 8 a sinistra, 3 capovolta. */
  function readTurned(turn) {
    const bitmap = $.NSBitmapImageRep.alloc.initWithCIImage(photo.imageByApplyingOrientation(turn));
    const request = $.VNRecognizeTextRequest.alloc.init;
    request.recognitionLevel = 0; // Accurato.
    request.usesLanguageCorrection = false; // Correggerebbe sigle e prezzi.
    request.recognitionLanguages = $(['it-IT', 'en-US']);
    const handler = $.VNImageRequestHandler.alloc.initWithCGImageOptions(bitmap.CGImage, $({}));
    const error = Ref();
    if (!handler.performRequestsError($([request]), error)) throw new Error(`OCR ${ObjC.unwrap(error[0].localizedDescription)}`);

    const [width, height] = [Number(bitmap.pixelsWide), Number(bitmap.pixelsHigh)];
    const point = ({ x, y }) => [x * width, (1 - y) * height]; // Vision misura da 0 a 1, con l'origine in basso.
    const lines = [];
    const along = [0, 0]; // Direzione complessiva della scrittura: le righe lunghe contano di più.
    for (let i = 0; i < Number(request.results.count); i += 1) {
      const line = request.results.objectAtIndex(i);
      const [start, end, below, last] = [line.topLeft, line.topRight, line.bottomLeft, line.bottomRight].map(point);
      along[0] += end[0] - start[0];
      along[1] += end[1] - start[1];
      lines.push({ text: ObjC.unwrap(line.topCandidates(1).objectAtIndex(0).string), start, end, below, last });
    }

    // Vision legge anche il testo di traverso o inclinato: le posizioni vanno riportate in orizzontale.
    const angle = Math.atan2(along[1], along[0]);
    const words = lines.map(({ text, start, end, below, last }) => {
      const [x, y] = [0, 1].map((axis) => (start[axis] + end[axis] + below[axis] + last[axis]) / 4);
      const [w, h] = [Math.hypot(end[0] - start[0], end[1] - start[1]), Math.hypot(below[0] - start[0], below[1] - start[1])];
      const [flatX, flatY] = [x * Math.cos(angle) + y * Math.sin(angle), y * Math.cos(angle) - x * Math.sin(angle)];
      return [text, ...[flatX - w / 2, flatY - h / 2, w, h].map(Math.round)];
    });
    const text = words.map(([word]) => word).join(' ');
    const prices = (text.match(/\d\s?[.,]\s?\d\d(?!\d)/g) || []).length;
    const upright = [1, 8, 3, 6][(Math.round(angle / (Math.PI / 2)) + 4) % 4];
    return { bitmap, words, prices, upright, score: prices * 1000 + text.length };
  }

  let best = readTurned(1);
  if (best.upright !== 1) best = readTurned(best.upright);
  // Senza prezzi leggibili si provano gli altri versi.
  if (best.prices < 2) {
    for (const turn of [6, 8, 3]) {
      const turned = readTurned(turn);
      if (turned.upright === 1 && turned.score > best.score) best = turned;
    }
  }

  const jpeg = best.bitmap.representationUsingTypeProperties(3, $({})); // 3: JPEG.
  if (!jpeg.writeToFileAtomically(variable('OCR_OUT'), true)) throw new Error('WRITE');
  return JSON.stringify({ words: best.words });
}
