// New captures only. Never change the bytes/size of a queued or partial upload.
(function (scope) {
  'use strict';
  const MAX_BYTES = 200 * 1024;
  const dataUrl = blob => new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
  async function decode(file) {
    // HTMLImageElement handles camera orientation and works on iOS versions
    // where createImageBitmap fails or produces an unusable preview.
    const image = new Image();
    const loaded = new Promise((resolve, reject) => {
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error('Photo could not be decoded'));
    });
    image.src = await dataUrl(file);
    return loaded;
  }
  const encode = (canvas, quality) => new Promise((resolve, reject) => canvas.toBlob(
    blob => blob?.size ? resolve(blob) : reject(new Error('Photo encoding failed')), 'image/jpeg', quality));
  function draw(image, side) {
    const scale = Math.min(1, side / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const context = canvas.getContext('2d');
    context.fillStyle = '#fff'; context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas;
  }
  async function prepare(file) {
    const image = await decode(file);
    let blob;
    // Prefer detail at a reasonable quality, then reduce dimensions for noisy
    // images. Simple images may be below 100 KB; never pad or upscale them.
    for (const side of [1280, 1024, 820, 656, 524, 420]) {
      const canvas = draw(image, side);
      for (const quality of [.8, .68, .56]) {
        blob = await encode(canvas, quality);
        if (blob.size <= MAX_BYTES) break;
      }
      canvas.width = canvas.height = 1;
      if (blob.size <= MAX_BYTES) break;
    }
    if (blob.size > MAX_BYTES) throw new Error('Photo could not be reduced safely');
    const canvas = draw(image, 200);
    const thumb = await encode(canvas, .65);
    const thumbData = await dataUrl(thumb);
    canvas.width = canvas.height = 1;
    return { blob, size: blob.size, thumb, thumbData };
  }
  async function preview(photo) {
    if (typeof photo.thumbData === 'string' && photo.thumbData.startsWith('data:image/jpeg;base64,')) return photo.thumbData;
    if (photo.thumb instanceof Blob && photo.thumb.size) return dataUrl(photo.thumb);
    if (photo.blob instanceof Blob) {
      const image = await decode(photo.blob);
      const canvas = draw(image, 200);
      const thumb = await encode(canvas, .65);
      canvas.width = canvas.height = 1;
      return dataUrl(thumb);
    }
    return null;
  }
  scope.SrcaPhoto = { prepare, preview, dataUrl, MAX_BYTES };
})(window);
