import path from 'path';
import type { ModuleManifest, ModulePermission } from '../../modules/sdk';
export const MODULE_RUNTIME_API_VERSION = '1.0.0';
export const MODULE_APP_VERSION = '1.0.0';
const ALLOWED_PERMISSIONS = new Set<ModulePermission>([
  'storage.module.read','storage.module.write','network.http','ui.navigation',
  'server.routes','agent.tools','configuration.read','configuration.write',
]);
const MODULE_ID_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const SEMVER_PATTERN = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z.-]+))?(?:\+([0-9A-Za-z.-]+))?$/;
const SERVER_METHODS = new Set(['GET','POST','PUT','PATCH','DELETE']);
export interface ManifestValidationOptions { moduleRoot?: string; runtimeApiVersion?: string; appVersion?: string; }
export type ManifestValidationResult = {valid:true;manifest:ModuleManifest}|{valid:false;errors:string[]};
function isObject(v:unknown):v is Record<string,unknown>{return Boolean(v)&&typeof v==='object'&&!Array.isArray(v);}
function nonEmpty(v:unknown):v is string{return typeof v==='string'&&v.trim().length>0;}
function parseVersion(v:unknown):[number,number,number]|null{
 if(typeof v!=='string')return null;const m=SEMVER_PATTERN.exec(v);
 return m?[Number(m[1]),Number(m[2]),Number(m[3])]:null;
}
function compareVersions(aText:string,bText:string):number|null{
 const a=parseVersion(aText),b=parseVersion(bText);if(!a||!b)return null;
 for(let i=0;i<3;i++)if(a[i]!==b[i])return a[i]<b[i]?-1:1;return 0;
}
function compatible(required:string,current:string):boolean{
 const a=parseVersion(required),b=parseVersion(current);
 return Boolean(a&&b&&a[0]===b[0]&&compareVersions(required,current)!==1);
}
function safeEntry(v:unknown):v is string{
 if(!nonEmpty(v)||v.includes('\\')||v.includes('\0'))return false;
 if(path.isAbsolute(v)||/^[a-zA-Z]:/.test(v)||v.startsWith('/'))return false;
 return v.split('/').every((s)=>s.length>0&&s!=='.'&&s!=='..');
}
function safeRoute(v:unknown):v is string{
 if(typeof v!=='string'||!v.startsWith('/')||v.startsWith('//')||v.includes('\\')||v.includes('\0'))return false;
 return v.split('/').every((s)=>s!=='.'&&s!=='..');
}
function validateContributions(v:unknown,errors:string[],moduleId?:string,kind?:unknown):void{
 const isBuiltin=kind==='builtin';
 if(!isObject(v)){errors.push('contributions must be an object.');return;}
 for(const key of Object.keys(v))if(!['ui','server','tools','config','blocks','agent'].includes(key))errors.push(`contributions contains unsupported key "${key}".`);
 if(v.ui!==undefined){
  if(!Array.isArray(v.ui))errors.push('contributions.ui must be an array.');
  else {
   const ids=new Set<string>(),navIds=new Set<string>();
   v.ui.forEach((item,i)=>{
    if(!isObject(item)){errors.push(`contributions.ui[${i}] must be an object.`);return;}
    if(typeof item.id!=='string'||!MODULE_ID_PATTERN.test(item.id))errors.push(`contributions.ui[${i}].id is invalid.`);
    else if(ids.has(item.id))errors.push(`contributions.ui contains duplicate id "${item.id}".`);else ids.add(item.id);
    if(!nonEmpty(item.title)||item.title.length>120)errors.push(`contributions.ui[${i}].title is invalid.`);
    if(item.route!==undefined){
     if(!safeRoute(item.route))errors.push(`contributions.ui[${i}].route is unsafe.`);
     else if(!isBuiltin&&moduleId&&!((item.route as string)===`/modules/${moduleId}`||(item.route as string).startsWith(`/modules/${moduleId}/`)))errors.push(`contributions.ui[${i}].route must stay under /modules/${moduleId}.`);
    }
    if(item.navId!==undefined){
     if(!nonEmpty(item.navId)||!/^[a-z0-9][a-z0-9._-]{0,95}$/i.test(item.navId))errors.push(`contributions.ui[${i}].navId is invalid.`);
     else if(navIds.has(item.navId))errors.push(`contributions.ui contains duplicate navId "${item.navId}".`);else navIds.add(item.navId);
    }
    if(item.order!==undefined&&(typeof item.order!=='number'||!Number.isFinite(item.order)))errors.push(`contributions.ui[${i}].order must be finite.`);
    if(item.sectionId!==undefined&&!nonEmpty(item.sectionId))errors.push(`contributions.ui[${i}].sectionId is invalid.`);
    if(item.subsectionId!==undefined&&!nonEmpty(item.subsectionId))errors.push(`contributions.ui[${i}].subsectionId is invalid.`);
   });
  }
 }
 if(v.server!==undefined){
  if(!Array.isArray(v.server))errors.push('contributions.server must be an array.');
  else {
   const ids=new Set<string>(),routes=new Set<string>();
   v.server.forEach((item,i)=>{
    if(!isObject(item)){errors.push(`contributions.server[${i}] must be an object.`);return;}
    if(typeof item.id!=='string'||!MODULE_ID_PATTERN.test(item.id))errors.push(`contributions.server[${i}].id is invalid.`);
    else if(ids.has(item.id))errors.push(`contributions.server contains duplicate id "${item.id}".`);else ids.add(item.id);
    if(!safeRoute(item.basePath))errors.push(`contributions.server[${i}].basePath is unsafe.`);
    else if(isBuiltin&&!(item.basePath as string).startsWith('/api/'))errors.push(`contributions.server[${i}].basePath for builtin modules must stay under /api/.`);
    else if(!isBuiltin&&moduleId&&!((item.basePath as string)===`/api/modules/${moduleId}`||(item.basePath as string).startsWith(`/api/modules/${moduleId}/`)))errors.push(`contributions.server[${i}].basePath must stay under /api/modules/${moduleId}.`);
    if(!Array.isArray(item.methods)||item.methods.length===0||item.methods.some((m)=>typeof m!=='string'||!SERVER_METHODS.has(m)))errors.push(`contributions.server[${i}].methods are invalid.`);
    else for(const method of item.methods as string[]){const key=`${method}:${String(item.basePath)}`;if(routes.has(key))errors.push(`contributions.server contains duplicate route "${key}".`);else routes.add(key);}
    if(item.authRequired!==undefined&&typeof item.authRequired!=='boolean')errors.push(`contributions.server[${i}].authRequired must be boolean.`);
    if(item.authRequired===false)errors.push(`contributions.server[${i}].authRequired must be true for module API routes.`);
   });
  }
 }
 if(v.tools!==undefined){
  if(!Array.isArray(v.tools))errors.push('contributions.tools must be an array.');
  else {
   const names=new Set<string>();
   v.tools.forEach((item,i)=>{
    if(!isObject(item)){errors.push(`contributions.tools[${i}] must be an object.`);return;}
    if(typeof item.name!=='string'||!/^[a-z][a-z0-9_.-]{1,63}$/.test(item.name))errors.push(`contributions.tools[${i}].name is invalid.`);
    else if(names.has(item.name))errors.push(`contributions.tools contains duplicate name "${item.name}".`);else names.add(item.name);
    if(!nonEmpty(item.description))errors.push(`contributions.tools[${i}].description is required.`);
    if(!isObject(item.inputSchema))errors.push(`contributions.tools[${i}].inputSchema must be an object.`);
    if(item.permissionKey!==undefined&&(typeof item.permissionKey!=='string'||!ALLOWED_PERMISSIONS.has(item.permissionKey as ModulePermission)))errors.push(`contributions.tools[${i}].permissionKey is not allowed.`);
   });
  }
 }
 if(v.config!==undefined){
  if(!Array.isArray(v.config))errors.push('contributions.config must be an array.');
  else {
   const namespaces=new Set<string>();
   v.config.forEach((item,i)=>{
    if(!isObject(item)){errors.push(`contributions.config[${i}] must be an object.`);return;}
    if(typeof item.namespace!=='string'||!/^[a-z][a-z0-9._-]{1,95}$/.test(item.namespace))errors.push(`contributions.config[${i}].namespace is invalid.`);
    else if(namespaces.has(item.namespace))errors.push(`contributions.config contains duplicate namespace "${item.namespace}".`);else namespaces.add(item.namespace);
    if(!Number.isInteger(item.schemaVersion)||(item.schemaVersion as number)<1)errors.push(`contributions.config[${i}].schemaVersion must be positive.`);
    if(item.defaults!==undefined&&!isObject(item.defaults))errors.push(`contributions.config[${i}].defaults must be an object.`);
   });
  }
 }
 if(v.blocks!==undefined){
  if(!Array.isArray(v.blocks))errors.push('contributions.blocks must be an array.');
  else {
   const blockIds=new Set<string>();
   v.blocks.forEach((item,i)=>{
    if(!isObject(item)){errors.push(`contributions.blocks[${i}] must be an object.`);return;}
    if(typeof item.id!=='string'||!/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(item.id))errors.push(`contributions.blocks[${i}].id is invalid.`);
    else if(blockIds.has(item.id))errors.push(`contributions.blocks contains duplicate id "${item.id}".`);else blockIds.add(item.id);
    if(!nonEmpty(item.title)||item.title.length>120)errors.push(`contributions.blocks[${i}].title is invalid.`);
    if(typeof item.portability!=='string'||!['portable','page-bound','reusable'].includes(item.portability))errors.push(`contributions.blocks[${i}].portability is invalid.`);
   });
  }
 }
 if(v.agent!==undefined){
  if(!Array.isArray(v.agent))errors.push('contributions.agent must be an array.');
  else {
   v.agent.forEach((item,i)=>{
    if(!isObject(item)){errors.push(`contributions.agent[${i}] must be an object.`);return;}
    if(typeof item.id!=='string'||!MODULE_ID_PATTERN.test(item.id))errors.push(`contributions.agent[${i}].id is invalid.`);
    if(!nonEmpty(item.summary)||item.summary.length>300)errors.push(`contributions.agent[${i}].summary is invalid.`);
   });
  }
 }
}
export function validateModuleManifest(input:unknown,options:ManifestValidationOptions={}):ManifestValidationResult{
 const errors:string[]=[];if(!isObject(input))return{valid:false,errors:['Manifest must be a JSON object.']};
 if(typeof input.id!=='string'||!MODULE_ID_PATTERN.test(input.id))errors.push('id must be a lowercase module identifier.');
 if(!nonEmpty(input.name)||input.name.length>120)errors.push('name must be a non-empty string of at most 120 characters.');
 if(typeof input.version!=='string'||!parseVersion(input.version))errors.push('version must be valid semantic version.');
 if(input.kind!=='builtin'&&input.kind!=='external')errors.push('kind must be "builtin" or "external".');
 if(input.description!==undefined&&typeof input.description!=='string')errors.push('description must be a string.');
 if(!isObject(input.compatibility))errors.push('compatibility must be an object.');
 else{
  const api=input.compatibility.runtimeApiVersion;
  if(typeof api!=='string'||!parseVersion(api))errors.push('compatibility.runtimeApiVersion must be valid semantic version.');
  else if(!compatible(api,options.runtimeApiVersion??MODULE_RUNTIME_API_VERSION))errors.push('Module runtime API version is incompatible.');
  if(input.compatibility.minAppVersion!==undefined){
   const min=input.compatibility.minAppVersion;
   if(typeof min!=='string'||!parseVersion(min))errors.push('compatibility.minAppVersion must be valid semantic version.');
   else if(compareVersions(min,options.appVersion??MODULE_APP_VERSION)===1)errors.push('Module requires a newer OneCoreAI application version.');
  }
 }
 if(input.dependencies!==undefined){
  if(!isObject(input.dependencies))errors.push('dependencies must be an object keyed by module id.');
  else for(const [id,range] of Object.entries(input.dependencies)){
   if(!MODULE_ID_PATTERN.test(id))errors.push(`Dependency id "${id}" is invalid.`);
   if(typeof range!=='string'||!/^(?:\^|~)?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?$/.test(range))errors.push(`Dependency range for "${id}" must be exact, caret, or tilde semantic version.`);
  }
 }
 if(input.permissions!==undefined){
  if(!Array.isArray(input.permissions))errors.push('permissions must be an array.');
  else{
   const seen=new Set<string>();
   input.permissions.forEach((p,i)=>{
    if(!isObject(p)){errors.push(`permissions[${i}] must be an object.`);return;}
    if(typeof p.id!=='string'||!ALLOWED_PERMISSIONS.has(p.id as ModulePermission))errors.push(`permissions[${i}].id is not allowed.`);
    else if(seen.has(p.id))errors.push(`permissions contains duplicate id "${p.id}".`);else seen.add(p.id);
    if(p.reason!==undefined&&typeof p.reason!=='string')errors.push(`permissions[${i}].reason must be a string.`);
    if(p.required!==undefined&&typeof p.required!=='boolean')errors.push(`permissions[${i}].required must be boolean.`);
   });
  }
 }
 validateContributions(input.contributions,errors,typeof input.id==='string'?input.id:undefined,input.kind);
 if(input.entry!==undefined){
  if(!isObject(input.entry))errors.push('entry must be an object.');
  else{
   for(const key of Object.keys(input.entry))if(key!=='client'&&key!=='server')errors.push(`entry contains unsupported key "${key}".`);
   if(input.entry.client!==undefined&&!safeEntry(input.entry.client))errors.push('entry.client must be a safe relative path.');
   if(input.entry.server!==undefined&&!safeEntry(input.entry.server))errors.push('entry.server must be a safe relative path.');
   if(options.moduleRoot)for(const entry of [input.entry.client,input.entry.server]){
    if(typeof entry!=='string')continue;
    const root=path.resolve(options.moduleRoot),resolved=path.resolve(root,...entry.split('/'));
    const relative=path.relative(root,resolved);
    if(relative.startsWith('..')||path.isAbsolute(relative))errors.push('Module entry path escapes its module directory.');
   }
  }
 }
 return errors.length?{valid:false,errors}:{valid:true,manifest:input as unknown as ModuleManifest};
}

export function isModulePermissionAllowed(permission: string): permission is ModulePermission {
  return ALLOWED_PERMISSIONS.has(permission as ModulePermission);
}
