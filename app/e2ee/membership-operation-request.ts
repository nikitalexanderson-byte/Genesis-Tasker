import {exactKeys} from './keys.ts';
import {validateMembershipOperation,type MembershipOperation} from './membership-operation-plan.ts';
import type {SharedDomainBinding} from './shared-domain.ts';

/** Map existing ordinary controls to the reviewed business operation. Source
 * HTTP fields stay in the encrypted normal request, never become consent. */
export function membershipOperationForSharedRequest(binding:SharedDomainBinding,method:string,path:string,body:Record<string,unknown>):MembershipOperation|null{
 const parts=path.split('?')[0].split('/').filter(Boolean),extra=Object.hasOwn(body,'requestId')?['requestId']:[];
 const roleUpdate=method==='PATCH'||method==='POST';
 if(parts[0]==='members'&&parts.length===2&&binding.kind==='project'&&(roleUpdate||method==='DELETE')){
  exactKeys(body,[...(roleUpdate?['role']:[]),...extra]);return validateMembershipOperation({kind:roleUpdate?'project-role':'project-remove',projectId:binding.resourceId,userId:parts[1],...(roleUpdate?{role:body.role}:{})});
 }
 if(binding.kind==='space'&&parts[0]==='members'){
  if(parts.length===2&&roleUpdate){exactKeys(body,['role',...(Object.hasOwn(body,'permissions')?['permissions']:[]),...(Object.hasOwn(body,'canOrganizeTasks')?['canOrganizeTasks']:[]),...extra]);
   return validateMembershipOperation({kind:'space-role',spaceId:binding.resourceId,userId:parts[1],role:body.role,...(Object.hasOwn(body,'permissions')?{permissions:body.permissions}:{}),...(Object.hasOwn(body,'canOrganizeTasks')?{canOrganizeTasks:body.canOrganizeTasks}:{})});}
  if(method==='PATCH'&&parts.length===3&&parts[2]==='permissions'){exactKeys(body,['categoryId','permissions',...extra]);return validateMembershipOperation({kind:'member-permissions',spaceId:binding.resourceId,userId:parts[1],categoryId:body.categoryId,permissions:body.permissions});}
  if(method==='PATCH'&&parts.length===3&&parts[2]==='project-access'){exactKeys(body,['allProjects','grants','expectedFingerprint','operationId']);if(typeof body.expectedFingerprint!=='string'||!/^[a-f0-9]{64}$/.test(body.expectedFingerprint))throw new Error('PROJECT_ACCESS_CONFLICT');return validateMembershipOperation({kind:'project-grants',spaceId:binding.resourceId,userId:parts[1],allProjects:body.allProjects,grants:body.grants});}
 }
 if(binding.kind==='space'&&parts[0]==='member-categories'&&parts.length===2&&method==='PATCH'){
  exactKeys(body,['permissions','expectedRevision',...(Object.hasOwn(body,'title')?['title']:[]),...extra]);return validateMembershipOperation({kind:'category-permissions',spaceId:binding.resourceId,categoryId:parts[1],expectedRevision:body.expectedRevision,permissions:body.permissions,...(Object.hasOwn(body,'title')?{rename:true,privateTitle:body.title}:{})});
 }
 return null;
}
