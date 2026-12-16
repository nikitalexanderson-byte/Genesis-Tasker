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

const sunnaRoot=path.join(root,'public/product-preview/sunna');
const sunna=JSON.parse(readFileSync(path.join(sunnaRoot,'manifest.json'),'utf8'));
assert.equal(sunna.direction,'sunna');
assert.equal(sunna.plan,'free');
assert.equal(sunna.syntheticData,true);
assert.equal(sunna.images.length,6);
for(const language of ['ru','en']){
  const shots=sunna.images.filter(item=>item.language===language);
  assert.deepEqual(shots.map(item=>item.id).sort(),['calendar','ibadat','today']);
  for(const item of shots){
    const relative=`${language}/${item.id}.jpg`;
    const data=readFileSync(path.join(sunnaRoot,relative));
    const hash=createHash('sha256').update(data).digest('hex');
    assert.equal(hash,item.sha256,relative);
    assert.ok(!hashes.has(hash),`Duplicate screenshot: ${relative}`);hashes.add(hash);
    assert.deepEqual(jpegDimensions(data),item.pixels,relative);
    assert.deepEqual(item.pixels,[1440,1000],relative);
    assert.deepEqual(item.viewport,[1440,1000],relative);
  }
}
console.log('Sunna gallery: six distinct screenshots of the free account, with Russian and English captures.');
