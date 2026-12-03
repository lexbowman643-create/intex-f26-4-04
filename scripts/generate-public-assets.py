# Regenerate bundled responsive assets. Requires Pillow (AVIF), fonttools and brotli.
from pathlib import Path
from PIL import Image, ImageOps
import hashlib, json
root=Path(__file__).resolve().parent.parent/'srca-website'
dest=root/'public'/'optimized'
dest.mkdir(exist_ok=True)
manifest={}
for filename in ['coast.png','schoolhouse.jpg','village-water.jpg','agriculture.jpg','involvement.jpg','corey-lindley.jpg','about-schoolhouse.jpg','about-village-water.jpg','about-agriculture.jpg','srca-emblem.png']:
    im=ImageOps.exif_transpose(Image.open(root/'public'/filename))
    widths=[64,128] if filename=='srca-emblem.png' else [480,960,1600]
    variants=[]
    for width in sorted(set(min(w,im.width) for w in widths)):
        resized=im.resize((width,round(im.height*width/im.width)),Image.Resampling.LANCZOS)
        import io
        stream=io.BytesIO()
        resized.save(stream,format='WEBP',quality=84,method=6)
        data=stream.getvalue()
        name=f'{Path(filename).stem}-{width}-{hashlib.sha256(data).hexdigest()[:12]}.webp'
        (dest/name).write_bytes(data)
        variants.append({'src':'/optimized/'+name,'width':width,'height':resized.height,'bytes':len(data)})
    manifest['/'+filename]=variants
(root/'image-manifest.json').write_text(json.dumps(manifest,indent=2)+'\n')
print(json.dumps({k:[{'width':x['width'],'bytes':x['bytes']} for x in v] for k,v in manifest.items()},indent=2))

from pathlib import Path
from PIL import Image
import sys,io,hashlib,json

from fontTools.ttLib import TTFont
root=Path(__file__).resolve().parent.parent/'srca-website'
manifest=json.loads((root/'image-manifest.json').read_text())
variants=[]
im=Image.open(root/'public/coast.png')
for width in [480,960,1536]:
    resized=im.resize((width,round(im.height*width/im.width)),Image.Resampling.LANCZOS)
    stream=io.BytesIO();resized.save(stream,format='AVIF',quality=70,speed=6)
    data=stream.getvalue();name=f'coast-{width}-{hashlib.sha256(data).hexdigest()[:12]}.avif'
    (root/'public/optimized'/name).write_bytes(data)
    variants.append({'src':'/optimized/'+name,'width':width,'height':resized.height,'bytes':len(data)})
manifest['/coast.avif']=variants
(root/'image-manifest.json').write_text(json.dumps(manifest,indent=2)+'\n')
for path in (root/'public/fonts').glob('*.ttf'):
    font=TTFont(path);font.flavor='woff2';font.save(path.with_suffix('.woff2'))
print('AVIF', [(v['width'],v['bytes']) for v in variants])
print('WOFF2',[(f.name,f.stat().st_size) for f in (root/'public/fonts').glob('*.woff2')])
