import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

/** Read the fixture's current and oldest PNG from the rendered private map editor. */
export async function verifyMigratedMapImages({page, source, unlock, timeout}) {
  await page.goto('/?affairs=personal&mindmap=catalog#projects');
  await unlock(page.locator('.private-vault-dialog'));
  const results = [];
  const revisions = source.legacyVersions / source.legacyMaps;
  assert(Number.isSafeInteger(revisions) && revisions > 1);
  const samples = [
    {map:source.legacyMaps - 1, revision:revisions, ordinal:source.legacyImages - 1, hash:source.lastImageSha256},
    {map:0, revision:1, ordinal:0, hash:source.firstImageSha256}
  ];
  for (const sample of samples) {
    const title = 'Synthetic colour samples ' + sample.map;
    await page.locator('.mindmap-catalog-open').filter({has:page.getByText(title,{exact:true})}).click({timeout});
    await page.getByRole('button',{name:'Настройка карты',exact:true}).click();
    await page.getByRole('dialog',{name:'Настройка карты'}).getByRole('button',{name:'История',exact:true}).click();
    const history = page.getByRole('dialog',{name:'История карты'});
    const version = history.locator('article').filter({has:page.getByRole('heading',{name:'Версия ' + sample.revision,exact:true})});
    await version.waitFor({timeout});
    assert.equal(await history.locator('article').count(), revisions);
    if (sample.revision === revisions) {
      await history.getByRole('button',{name:'Закрыть',exact:true}).click();
    } else {
      await version.getByRole('button',{name:'Восстановить эту версию карты',exact:true}).click();
    }
    const image = page.getByRole('img',{name:'Pixel ' + sample.ordinal,exact:true}).first();
    await image.waitFor({timeout});
    const uri = await image.getAttribute('src');
    assert.match(uri, /^data:image\/png;base64,[A-Za-z0-9+/]+=*$/);
    const bytes = Buffer.from(uri.slice(uri.indexOf(',') + 1), 'base64');
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    assert.equal(sha256, sample.hash);
    await image.evaluate(async element => { await element.decode(); });
    results.push({map:sample.map,revision:sample.revision,historyCount:revisions,byteLength:bytes.length,sha256});
    if (sample.revision === revisions) await page.getByRole('button',{name:'Все майндмепы',exact:true}).click();
  }
  return results;
}
