import copy from './public-gallery-copy.json';
import conceptCopy from './public-gallery-concept-copy.json';
import sunnaCopy from './sunna-copy.json';
import {isCalendarDirection, type CalendarOption} from './calendar-direction';
import {sunnaCalendarLabel} from './sunna-calendar';
import orthodoxCopy from './orthodox-ui-copy.json';
import orthodoxReaderCopy from './orthodox-reader-copy.json';

export const PUBLIC_GALLERY_IDS=['today','today-tasks','projects','project-create','task-create','task-recurrence','calendar-gregorian','calendar-sacred','calendar-lunar','calendar-year','habits','habit-settings','habit-statistics','mood','sleep','diary','mindmap','stoicheion','theokyklos','day-rhythm'] as const;
export function publicGalleryCopy(language:string){
  return {...(copy[language as keyof typeof copy]??copy.en), concept:conceptCopy[language as keyof typeof conceptCopy]??conceptCopy.en};
}
export function publicGalleryItems(language:string,direction:CalendarOption="aurora"){
  const galleryLocale = language === "ru" ? "ru" : "en";
  const captions = publicGalleryCopy(language);
  if (!isCalendarDirection(direction)) {
    return ["today", "calendar"].map((id, index) => ({
      id, caption: captions.items[index === 0 ? 0 : 6], src: `/product-preview/${direction}/${galleryLocale}/${id}.jpg`,
    }));
  }
  if (direction === "tasker") {
    return ["today", "calendar", "projects"].map((id, index) => ({
      id, caption: captions.items[[0,6,2][index]], src: `/product-preview/tasker/${galleryLocale}/${id}.jpg`,
    }));
  }
  if (direction === "orthodox") {
    const labels = orthodoxCopy[language as keyof typeof orthodoxCopy] ?? orthodoxCopy.en;
    const reader = orthodoxReaderCopy[language as keyof typeof orthodoxReaderCopy] ?? orthodoxReaderCopy.en;
    return ["today", "gregorian", "calendar", "icons"].map((id, index) => ({
      id, caption: [reader[2], labels[1], labels[2], labels[5]][index], src: `/product-preview/orthodox/${galleryLocale}/${id}.jpg`,
    }));
  }
  if(direction==='sunna'){
    const locale=language==='ru'?'ru':'en';
    const captions=sunnaCopy[language as keyof typeof sunnaCopy]??sunnaCopy.en;
    return [
      {id:'today',caption:captions.dailyVerse},
      {id:'calendar',caption:sunnaCalendarLabel(language,true)},
      {id:'ibadat',caption:captions.ibadat},
    ].map(({id,caption})=>({id,caption,src:`/product-preview/sunna/${locale}/${id}.jpg`}));
  }
  const locale=Object.hasOwn(copy,language)?language:'en';
  return PUBLIC_GALLERY_IDS.map((id,index)=>({id,src:`/product-preview/free/${locale}/${id}.jpg`,caption:publicGalleryCopy(locale).items[index]}));
}
