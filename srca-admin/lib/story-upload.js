const express = require('express');

const maxPhotoBytes = 2 * 1024 * 1024;
const parseBody = express.raw({ type: 'multipart/form-data', limit: maxPhotoBytes + 512 * 1024 });

async function readStoryForm(req, res, next) {
  if (!req.is('multipart/form-data')) return next();
  parseBody(req, res, async err => {
    if (err) return next(err);
    try {
      const form = await new Response(req.body, { headers: { 'Content-Type': req.get('Content-Type') } }).formData();
      req.body = Object.fromEntries([...form].filter(([, value]) => typeof value === 'string'));
      const file = form.get('storyPhoto');
      if (file && typeof file !== 'string' && file.size) {
        const data = Buffer.from(await file.arrayBuffer());
        let type;
        if (data.subarray(0, 3).equals(Buffer.from([255, 216, 255]))) type = 'image/jpeg';
        if (data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) type = 'image/png';
        if (data.toString('ascii', 0, 4) === 'RIFF' && data.toString('ascii', 8, 12) === 'WEBP') type = 'image/webp';
        if (!type || data.length > maxPhotoBytes) req.storyPhotoError = 'Choose a JPEG, PNG, or WebP photo up to 2 MB.';
        else req.storyPhoto = { type, data };
      }
    } catch (cause) {
      return next(Object.assign(new Error('Invalid content form', { cause }), { status: 400 }));
    }
    next();
  });
}

module.exports = readStoryForm;
