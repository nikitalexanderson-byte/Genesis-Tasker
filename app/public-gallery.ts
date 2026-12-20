import copy from './public-gallery-copy.json';
import sunnaCopy from './sunna-copy.json';
import type {CalendarDirection} from './calendar-direction';
import {sunnaCalendarLabel} from './sunna-calendar';

export const PUBLIC_GALLERY_IDS=['today','today-tasks','projects','project-create','task-create','task-recurrence','calendar-gregorian','calendar-sacred','calendar-lunar','calendar-year','habits','habit-settings','habit-statistics','mood','sleep','diary','mindmap','stoicheion','theokyklos','day-rhythm'] as const;
export function publicGalleryCopy(language:string){return copy[language as keyof typeof copy]??copy.en;}
export function publicGalleryItems(language:string,direction:CalendarDirection="aurora"){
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
  const items = PUBLIC_GALLERY_IDS.map((id,index)=>({id,src:`/product-preview/free/${locale}/${id}.jpg`,caption:publicGalleryCopy(locale).items[index]}));
  return direction === "tasker" ? items.filter(({ id }) =>
    ["projects", "project-create", "task-create", "task-recurrence", "mindmap"].includes(id)) : items;
}
