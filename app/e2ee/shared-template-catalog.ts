import starters from '../../contracts/shared-template-starters-v1.json' with {type:'json'};
import translations from '../../server/resources/template-starters.json' with {type:'json'};
import {decodeE2eeBytes,encodeE2eeBytes} from './envelope.ts';
import {assertTechnical,exactKeys} from './keys.ts';

type Row=Record<string,unknown>;
const languages=translations as Record<string,Record<string,string>>;
const PAGE_SIZE=50;

function translateTemplate(value:unknown,copy:Record<string,string>):unknown{
 if(typeof value==='string')return Object.hasOwn(copy,value)?copy[value]:value;
 if(Array.isArray(value))return value.map(item=>translateTemplate(item,copy));
 if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).map(([key,item])=>[key,translateTemplate(item,copy)]));
 return value;
}

/** The bundled starters use the public PHP catalogue's canonical Russian metadata. */
export function sharedPublicTemplateStarters(language:string):Row[]{
 if(language==='ru')return structuredClone(starters);
 if(!Object.hasOwn(languages,language))throw new Error('TEMPLATE_LANGUAGE_INVALID');
 return translateTemplate(starters,languages[language]) as Row[];
}

export function sharedTemplateSummary(template:Row):Row{
 const {id,spaceId,projectId,ownerId,title,kind,revision,deleted,projectCount,taskCount,updatedAt,system,canEdit}=template;
 return{id,spaceId,projectId,ownerId,title,kind,revision,deleted,projectCount,taskCount,updatedAt,system,canEdit};
}

export async function sharedTemplatePage(items:Row[],spaceId:string,language:string,deleted:boolean,cursor:string|null){
 const rows=items.filter(item=>item.deleted===deleted).sort((left,right)=>
  String(right.updatedAt).localeCompare(String(left.updatedAt),'en')||String(left.id).localeCompare(String(right.id),'en'));
 const identities=rows.map(row=>{assertTechnical(row.id);return[row.id,row.revision,row.updatedAt];});
 if(new Set(identities.map(([id])=>id)).size!==rows.length)throw new Error('E2EE_SHARED_DOMAIN_INVALID');
 const bytes=new TextEncoder().encode(JSON.stringify([spaceId,language,deleted,identities]));
 const fingerprint=encodeE2eeBytes(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)));
 let start=0;
 if(cursor){
  if(cursor.length>512)throw new Error('TEMPLATE_PAGE_INVALID');
  let value:unknown;
  try{value=JSON.parse(new TextDecoder().decode(decodeE2eeBytes(cursor,1,384)));}catch{throw new Error('TEMPLATE_PAGE_INVALID');}
  exactKeys(value,['fingerprint','offset']);
  if(value.fingerprint!==fingerprint)throw new Error('TEMPLATE_LIST_CHANGED');
  if(typeof value.offset!=='number'||!Number.isSafeInteger(value.offset)||value.offset<PAGE_SIZE||value.offset%PAGE_SIZE!==0||value.offset>=rows.length)throw new Error('TEMPLATE_PAGE_INVALID');
  start=value.offset;
 }
 const end=start+PAGE_SIZE,hasMore=end<rows.length;
 const nextCursor=hasMore?encodeE2eeBytes(new TextEncoder().encode(JSON.stringify({fingerprint,offset:end}))):null;
 const systems=sharedPublicTemplateStarters(language);
 return{templates:rows.slice(start,end).map(sharedTemplateSummary),systemTemplates:deleted||cursor?[]:systems.map(sharedTemplateSummary),
  total:rows.length,hasMore,nextCursor};
}
