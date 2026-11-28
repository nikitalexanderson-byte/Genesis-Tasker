import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import {jpegDimensions} from './jpeg-dimensions.mjs';

const root=fileURLToPath(new URL('../',import.meta.url));
const copy=JSON.parse(readFileSync(path.join(root,'app/public-gallery-copy.json'),'utf8'));
const manifest=JSON.parse(readFileSync(path.join(root,'public/product-preview/free/manifest.json'),'utf8'));
assert.equal(manifest.plan,'free');
assert.equal(manifest.syntheticData,true);
assert.equal(Object.keys(copy).length,18);
assert.equal(manifest.images.length,Object.keys(copy).length * 20);
const hashes=new Set(),paths=new Set();
for(const language of Object.keys(copy)){
  const images=manifest.images.filter(item=>item.language===language);
  assert.equal(images.length,20,language);
  assert.equal(new Set(images.map(item=>item.id)).size,20,language);
  assert.equal(copy[language].items.length,20,language);
  assert.equal(readdirSync(path.join(root,'public/product-preview/free',language)).filter(file=>file.endsWith('.jpg')).length,20,language);
  for(const item of images){
    assert.match(item.id,/^[a-z-]+$/);
    const relative=`product-preview/free/${language}/${item.id}.jpg`;
    assert.ok(!paths.has(relative));paths.add(relative);
    const data=readFileSync(path.join(root,'public',relative));
    const hash=createHash('sha256').update(data).digest('hex');
    assert.equal(hash,item.sha256,relative);
    assert.ok(!hashes.has(hash),`Duplicate screenshot: ${relative}`);hashes.add(hash);
    const pixels=jpegDimensions(data);
    assert.deepEqual(pixels,item.pixels,relative);
    // The browser omits its scrollbar in some captures; the CSS fixes the displayed height.
    assert.ok(['1440x1000','1425x990'].includes(pixels.join('x')),relative);
    assert.deepEqual(item.viewport,[1440,1000],relative);
    assert.equal(item.images,true,relative);
  }
}
console.log('Public gallery: '+manifest.images.length+' distinct JPEG screenshots, 20 per language, 1440×1000 capture viewport, pixel sizes, hashes and provenance verified.');
