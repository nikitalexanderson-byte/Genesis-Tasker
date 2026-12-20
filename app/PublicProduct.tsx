"use client";
import {useEffect,useState} from 'react';
import {publicFeatureIntroHtml,publicFooterHtml,publicPricingCardsHtml,publicPricingTermsHtml,publicProductCopy} from './public-product';
import {PublicGallery} from './PublicGallery';
import {isCalendarDirection,type CalendarOption} from './calendar-direction';
import sunnaCopy from './sunna-copy.json';
import {PUBLIC_CURRENCY_KEY,publicCurrency,requestedPublicCurrency,resolvePublicCurrency,savedPublicCurrency,savePublicCurrency,type PublicCurrency} from './public-currency';
import pricingCopy from './public-pricing-copy.json';
import {currentPublicEdition,type PublicEdition} from './public-route';

export function PublicProduct({language,edition=currentPublicEdition(),direction="aurora"}:{language:string;edition?:PublicEdition;direction?:CalendarOption}) {
  const sunna=direction==='sunna',sunnaText=sunnaCopy[language as keyof typeof sunnaCopy]??sunnaCopy.en;
  const c=publicProductCopy(language,edition),p=pricingCopy[language as keyof typeof pricingCopy]??pricingCopy.en;
  const [manual,setManual]=useState(()=>requestedPublicCurrency()??savedPublicCurrency());
  useEffect(()=>{
    const requested=requestedPublicCurrency();
    if(requested)savePublicCurrency(requested);
    const storage=(event:StorageEvent)=>{if(event.key===PUBLIC_CURRENCY_KEY)setManual(publicCurrency(event.newValue));};
    window.addEventListener('storage',storage);
    return()=>window.removeEventListener('storage',storage);
  },[]);
  const selection=resolvePublicCurrency({manual,language});
  const choose=(currency:PublicCurrency|null)=>{
    setManual(currency);
    savePublicCurrency(currency);
  };
  return <div className="public-product" data-no-translate>
    <section className="public-section" id="features" aria-labelledby="public-features-title">
      {sunna ? <h2 id="public-features-title">{sunnaText.screenshots}</h2> : <div dangerouslySetInnerHTML={{__html:publicFeatureIntroHtml(language,edition,direction)}} />}
      {isCalendarDirection(direction) ? <><PublicGallery key={`${language}:${direction}`} direction={direction} language={language} title={sunna ? sunnaText.screenshots : c.previews} />
        <p className="public-caption">{c.sampleData}</p></> : null}
    </section>
    <section className="public-section" id="pricing" aria-labelledby="public-pricing-title">
      <h2 id="public-pricing-title">{c.pricing}</h2><p>{c.free}</p>{sunna ? <p>{sunnaText.free}</p> : null}
      <div className="public-currency-controls">
        <span id="public-currency-label">{p.currency}</span>
        <div className="public-currency-switch" role="group" aria-labelledby="public-currency-label">
          {(['RUB','USD'] as const).map(currency=><button key={currency} type="button" aria-pressed={selection.currency===currency} onClick={()=>choose(currency)}>{currency}</button>)}
        </div>
        <button className="public-currency-auto" type="button" aria-pressed={manual===null} onClick={()=>choose(null)}>{p.auto}</button>
      </div>
      <div className="public-plans" data-currency={selection.currency} dangerouslySetInnerHTML={{__html:publicPricingCardsHtml(language,selection.currency,undefined,edition,direction)}} />
      <div dangerouslySetInnerHTML={{__html:publicPricingTermsHtml(language,selection.currency,undefined,edition)}} />
    </section>
    <div dangerouslySetInnerHTML={{__html:publicFooterHtml(language,undefined,edition)}} />
  </div>;
}
