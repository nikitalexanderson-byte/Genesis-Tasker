import assert from 'node:assert/strict';
import { LANGUAGE_CHOICES, REGION_LANGUAGES, languageDirection } from '../app/region-language.ts';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {jpegDimensions} from './jpeg-dimensions.mjs';
import {assertPublicDocumentReferences} from './public-document-references.mjs';

const readJson=async name=>JSON.parse(await readFile(new URL('../app/'+name+'.json',import.meta.url),'utf8'));
const [copy,domestic,pageCopy,retention,weather,regionCopy,availability,paddle]=await Promise.all(['public-product-copy','public-domestic-service-copy','public-page-copy','account-retention-legal-copy','weather-legal-copy','website-region-copy','service-availability-copy','paddle-legal-copy'].map(readJson));
const escape=value=>String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const pages=['home','login','privacy','terms','refund','support','delete-account'];
const paddlePolicies={terms:'buyer-terms',privacy:'privacy',refund:'refund-policy'};
const route=(language,page)=>(page==='home'?'/':'/'+page)+(language==='en'?'':'?lang='+language);

/** Independent document contract: edition and language vary independently;
 * complete authored disclosures and working local navigation remain required. */
export async function verifyPublicLocales(output) {
  const coverHashes = new Set();
  for (const language of REGION_LANGUAGES) {
    const image = await readFile(new URL(`social-preview/${language}.jpg`, output));
    assert.deepEqual(jpegDimensions(image), [1200, 630], language + ': share cover dimensions');
    const hash = createHash('sha256').update(image).digest('hex');
    assert.ok(!coverHashes.has(hash), language + ': share cover must be unique');
    coverHashes.add(hash);
  }
  let verified=0;
  assert.deepEqual(Object.keys(copy).sort(), [...REGION_LANGUAGES].sort());
  for(const [language,baseCopy]of Object.entries(copy))for(const page of pages) {
    const c={...baseCopy,...domestic[language]};
    const directory=language==='en'?'':'_public-locales/'+language+'/';
    const html=await readFile(new URL(directory+(page==='home'?'index':page)+'.html',output),'utf8');
    const label=language+'/'+page,body=html.split('<body>')[1]?.split('</body>')[0];assert.ok(body,label);
    assert.ok(html.includes('<html lang="'+language+'" dir="'+languageDirection(language)+'"'),label+': document language and direction');
    const head = html.match(/<head>([\s\S]*?)<\/head>/i)?.[1];
    assert.ok(head, label + ': head');
    const title = head.match(/<title>([^<]+)<\/title>/)?.[1];
    const description = head.match(/<meta name="description" content="([^"]+)"/)?.[1];
    assert.ok(title && description, label + ': localized title and description');
    const cover = `https://genesiscalendar.com/social-preview/${language}.jpg`;
    const coverAlt = escape(pageCopy[language].title + ' · Genesis Tasker');
    for (const [attribute, name, value] of [
      ['property', 'og:type', 'website'],
      ['property', 'og:url', 'https://genesiscalendar.com' + route(language, page)],
      ['property', 'og:title', title],
      ['property', 'og:description', description],
      ['property', 'og:image', cover],
      ['property', 'og:image:alt', coverAlt],
      ['property', 'og:image:type', 'image/jpeg'],
      ['property', 'og:image:width', '1200'],
      ['property', 'og:image:height', '630'],
      ['name', 'twitter:card', 'summary_large_image'],
      ['name', 'twitter:title', title],
      ['name', 'twitter:description', description],
      ['name', 'twitter:image', cover],
      ['name', 'twitter:image:alt', coverAlt],
    ]) {
      const tag = `<meta ${attribute}="${name}" content="${value}" />`;
      const offset = head.indexOf(tag);
      assert.ok(offset >= 0 && head.lastIndexOf(tag) === offset, label + ': unique ' + name);
      const offsetInHtml = html.indexOf(head) + offset;
      assert.ok(Buffer.byteLength(html.slice(0, offsetInHtml) + tag) <= 50 * 1024, label + ': early ' + name);
    }
    for (const code of REGION_LANGUAGES) {
      const target = (page === 'home' ? '/' : '/' + page) + '?lang=' + code;
      const {country,name} = LANGUAGE_CHOICES[code];
      assert.ok(body.includes('href="'+target+'" lang="'+code+'" hreflang="'+code+'" title="'+name+'"'),label+' language link '+code);
      assert.ok(body.includes('src="/language-flags/'+country+'.svg"'),label+' flag '+code);
    }
    assert.ok(html.includes('rel="canonical" href="https://genesiscalendar.com'+route(language,page)+'"'),label+': canonical');
    for(const alternate of Object.keys(copy))assert.ok(html.includes('hreflang="'+alternate+'" href="https://genesiscalendar.com'+route(alternate,page)+'"'),label+': alternate '+alternate);
    assert.ok(html.includes('hreflang="x-default"'),label+': default locale');
    assert.doesNotMatch(html,/https:\/\/(?:ru|en|de|fr)\.genesiscalendar\.com/,label+': one application origin');
    if (Object.hasOwn(paddlePolicies,page)) {
      assert.ok(paddle[language]&&body.includes(escape(paddle[language])),label+': conditional Paddle disclosure');
      assert.ok(body.includes(`href="https://www.paddle.com/legal/${paddlePolicies[page]}"`),label+': Paddle policy');
    }
    if(page==='refund'||page==='support')assert.ok(body.includes('href="https://paddle.net/"'),label+': Paddle order support');
    assert.doesNotMatch(html,/(?:href|content)="(?:https:\/\/genesiscalendar\.com)?\/ru(?:\/|[?"#])/,label+': one website');
    for(const text of (page==='home'||page==='login'?[c.creator,c.infrastructure]:[c.creator,c.infrastructure,c.paymentRoles]))assert.ok(body.includes(escape(text)),label+': actual parties');
    for(const name of ['terms','privacy','refund','support'])assert.ok(body.includes('href="'+route(language,name)+'"'),label+': localized '+name);
    if(page==='home'||page==='login') {
      const footer=body.match(/<footer class="welcome-footer public-footer">[\s\S]*?<\/footer>/)?.[0];
      assert.ok(footer?.includes(escape(c.merchant))&&footer.includes('772495179010'),label+': performer and tax ID in the visible footer');
      assert.ok(footer.includes('href="'+route(language,'home')+'#pricing"'),label+': current pricing linked from the footer');
      assert.ok(body.includes(escape(pageCopy[language].title)),label+': product title');
      assert.ok(body.includes('Google Calendar')&&body.includes('Google Tasks')&&/AI NCII|АИ НЦИИ/.test(body),label+': product description');
      const pricing=body.match(/<section class="public-section" id="pricing"[\s\S]*?<\/section>/)?.[0];assert.ok(pricing,label+': pricing');
      assert.ok(pricing.includes(language==='ru'?'RUB':'USD'),label+': regional price currency');
      for(const alternate of Object.keys(copy))assert.ok(body.includes('lang="'+alternate+'" hreflang="'+alternate+'"'),label+': language '+alternate+' available without JavaScript');
    } else {
      assertPublicDocumentReferences(html,page,language);
      if(['terms','support','refund'].includes(page))assert.ok(body.includes(escape(availability[language].body)),label+': truthful service availability');
      assert.ok(body.includes('2026-11-24'),label+': policy revision');
      if(page==='privacy'){
        assert.ok(body.includes('AES-256-GCM'),label+': backup cryptography disclosure');
        assert.ok(body.includes(escape(regionCopy[language].privacy)),label+': IP and device location privacy disclosure');
        for(const text of [retention[language].privacyBody,weather[language].solarBody,weather[language].androidSolarBody,weather[language].weatherBody])assert.ok(body.includes(escape(text)),label+': complete privacy disclosure');
      }
    }
    verified++;
  }
  const sitemap=await readFile(new URL('sitemap.xml',output),'utf8');
  for(const language of Object.keys(copy))for(const page of pages.filter(page=>page!=='login'))assert.ok(sitemap.includes('<loc>https://genesiscalendar.com'+route(language,page)+'</loc>'),'sitemap '+language+'/'+page);
  console.log('Public locales: '+verified+' HTML variants, ' + Object.keys(copy).length + ' languages on one website, pricing, social previews, canonical/alternate/sitemap and complete privacy disclosures PASS.');
}
