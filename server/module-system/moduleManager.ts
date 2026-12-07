import fs from 'fs';
import path from 'path';
import type { BuiltinServerModuleDefinition, ModuleManifest, ModulePermission, RegisteredModuleRecord } from '../../modules/sdk';
import {MODULE_REGISTRY_WRITE_TOKEN} from './moduleRegistryInternal';
import {ModuleRegistry} from './moduleRegistry';
import {isModulePermissionAllowed,MODULE_APP_VERSION,MODULE_RUNTIME_API_VERSION,validateModuleManifest} from './manifestValidator';
interface ModuleState{enabled?:boolean;grantedPermissions?:string[];}
interface RegistryState{version:1;modules:Record<string,ModuleState>;}
export type BuiltinModuleRegistrationInput = ModuleManifest | BuiltinServerModuleDefinition<never> | { manifest: ModuleManifest };
export interface ModuleManagerOptions{modulesDir:string;runtimeApiVersion?:string;appVersion?:string;builtinModules?:readonly BuiltinModuleRegistrationInput[];}
export interface ModuleManagerDiagnostic{moduleId?:string;status:'discovered'|'validated'|'disabled'|'failed';code:string;message:string;}
export interface ModuleManagerResult{modules:RegisteredModuleRecord[];diagnostics:ModuleManagerDiagnostic[];}
interface Candidate{manifest:ModuleManifest;rootDir:string;}
function object(v:unknown):v is Record<string,unknown>{return Boolean(v)&&typeof v==='object'&&!Array.isArray(v);}
function validId(v:string):boolean{return /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(v);}
function inside(root:string,candidate:string):boolean{const r=path.relative(path.resolve(root),path.resolve(candidate));return r===''||(!r.startsWith('..')&&!path.isAbsolute(r));}
function version(v:string):[number,number,number]|null{const m=/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.exec(v);return m?[+m[1],+m[2],+m[3]]:null;}
function satisfies(actualText:string,range:string):boolean{
 const actual=version(actualText),m=/^(\^|~)?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?$/.exec(range);
 if(!actual||!m)return false;const required:[number,number,number]=[+m[2],+m[3],+m[4]];
 const cmp=actual[0]!==required[0]?Math.sign(actual[0]-required[0]):actual[1]!==required[1]?Math.sign(actual[1]-required[1]):Math.sign(actual[2]-required[2]);
 if(!m[1])return cmp===0;if(cmp<0)return false;
 if(m[1]==='~')return actual[0]===required[0]&&actual[1]===required[1];
 if(required[0]>0)return actual[0]===required[0];
 if(required[1]>0)return actual[0]===0&&actual[1]===required[1];
 return actual[0]===0&&actual[1]===0&&actual[2]===required[2];
}
function readState(file:string):RegistryState{
 if(!fs.existsSync(file)){const initial:RegistryState={version:1,modules:{}};fs.writeFileSync(file,JSON.stringify(initial,null,2),{encoding:'utf8',mode:0o600});return initial;}
 const stat=fs.lstatSync(file);if(!stat.isFile()||stat.isSymbolicLink())throw new Error('Module registry state must be a regular file.');
 const parsed:unknown=JSON.parse(fs.readFileSync(file,'utf8'));
 if(!object(parsed)||parsed.version!==1||!object(parsed.modules))throw new Error('Module registry state file has an invalid format.');
 const modules:Record<string,ModuleState>={};
 for(const [id,value] of Object.entries(parsed.modules)){
  if(!validId(id)||!object(value))continue;
  modules[id]={...(typeof value.enabled==='boolean'?{enabled:value.enabled}:{}),
   grantedPermissions:Array.isArray(value.grantedPermissions)?value.grantedPermissions.filter((p):p is string=>typeof p==='string'&&isModulePermissionAllowed(p)):[]};
 }
 return{version:1,modules};
}
function unwrapBuiltinManifest(entry:BuiltinModuleRegistrationInput):unknown{
 return object(entry)&&'manifest'in entry?entry.manifest:entry;
}
export class ModuleManager{
 private readonly diagnostics:ModuleManagerDiagnostic[]=[];
 constructor(private readonly registry:ModuleRegistry,private readonly options:ModuleManagerOptions){}
 initialize():ModuleManagerResult{
  this.diagnostics.length=0;const root=path.resolve(this.options.modulesDir),external=path.join(root,'external'),registryDir=path.join(root,'registry');
  try{
   fs.mkdirSync(external,{recursive:true});fs.mkdirSync(registryDir,{recursive:true});
   for(const dir of [external,registryDir]){const s=fs.lstatSync(dir);if(!s.isDirectory()||s.isSymbolicLink())throw new Error('Module storage directories must be real directories, not symbolic links.');}
   const state=readState(path.join(registryDir,'state.json')),found=new Map<string,Candidate>();
   for(const rawBuiltin of this.options.builtinModules??[]){
    const candidateManifest=unwrapBuiltinManifest(rawBuiltin);
    const checked=validateModuleManifest(candidateManifest,{runtimeApiVersion:this.options.runtimeApiVersion??MODULE_RUNTIME_API_VERSION,appVersion:this.options.appVersion??MODULE_APP_VERSION});
    if(!checked.valid){
     const candidateId=object(candidateManifest)&&typeof candidateManifest.id==='string'?candidateManifest.id:undefined;
     this.diagnostics.push({...(candidateId?{moduleId:candidateId}:{}),status:'failed',code:'INVALID_MANIFEST',message:checked.errors.join(' ')});
     continue;
    }
    if(checked.manifest.kind!=='builtin'){
     this.diagnostics.push({moduleId:checked.manifest.id,status:'failed',code:'MODULE_KIND_MISMATCH',message:'Built-in module registration requires kind "builtin".'});
     continue;
    }
    if(found.has(checked.manifest.id)){
     this.diagnostics.push({moduleId:checked.manifest.id,status:'failed',code:'DUPLICATE_MODULE_ID',message:`Duplicate built-in module "${checked.manifest.id}".`});
     continue;
    }
    found.set(checked.manifest.id,{manifest:checked.manifest,rootDir:path.join('builtin',checked.manifest.id)});
    this.diagnostics.push({moduleId:checked.manifest.id,status:'discovered',code:'MODULE_DISCOVERED',message:'Built-in module manifest discovered.'});
    this.diagnostics.push({moduleId:checked.manifest.id,status:'validated',code:'MANIFEST_VALIDATED',message:'Built-in module manifest passed validation.'});
   }
   for(const entry of fs.readdirSync(external,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name))){
    const moduleRoot=path.resolve(external,entry.name);
    if(!validId(entry.name)||entry.isSymbolicLink()||!entry.isDirectory()||!inside(external,moduleRoot)){
     this.diagnostics.push({status:'failed',code:'INVALID_MODULE_DIRECTORY',message:`Skipped unsafe or invalid module directory "${entry.name}".`});continue;
    }
    try{
     const rootStat=fs.lstatSync(moduleRoot);if(!rootStat.isDirectory()||rootStat.isSymbolicLink())throw new Error('Module root must be a real directory.');
     const manifestPath=path.join(moduleRoot,'module.manifest.json');if(!inside(moduleRoot,manifestPath))throw new Error('Manifest path escapes module directory.');
     const manifestStat=fs.lstatSync(manifestPath);if(!manifestStat.isFile()||manifestStat.isSymbolicLink())throw new Error('Module manifest must be a regular file.');
     const parsed:unknown=JSON.parse(fs.readFileSync(manifestPath,'utf8'));
     const checked=validateModuleManifest(parsed,{moduleRoot,runtimeApiVersion:this.options.runtimeApiVersion??MODULE_RUNTIME_API_VERSION,appVersion:this.options.appVersion??MODULE_APP_VERSION});
     if(!checked.valid){this.diagnostics.push({moduleId:entry.name,status:'failed',code:'INVALID_MANIFEST',message:checked.errors.join(' ')});continue;}
     if(checked.manifest.kind!=='external'||checked.manifest.id!==entry.name){this.diagnostics.push({moduleId:entry.name,status:'failed',code:'MODULE_ID_MISMATCH',message:'External folder and manifest id must match, and kind must be external.'});continue;}
     if(found.has(checked.manifest.id)){this.diagnostics.push({moduleId:entry.name,status:'failed',code:'DUPLICATE_MODULE_ID',message:`External module "${checked.manifest.id}" conflicts with an existing module.`});continue;}
     found.set(checked.manifest.id,{manifest:checked.manifest,rootDir:moduleRoot});
     this.diagnostics.push({moduleId:entry.name,status:'discovered',code:'MODULE_DISCOVERED',message:'Module manifest discovered.'});
     this.diagnostics.push({moduleId:entry.name,status:'validated',code:'MANIFEST_VALIDATED',message:'Module manifest passed validation.'});
    }catch(error){this.diagnostics.push({moduleId:entry.name,status:'failed',code:'MODULE_DISCOVERY_FAILED',message:error instanceof Error?error.message:String(error)});}
   }
   for(const [id,candidate] of found){
    const isBuiltin=candidate.manifest.kind==='builtin';
    const missing=Object.entries(candidate.manifest.dependencies??{}).find(([depId,range])=>{
     const dep=found.get(depId);if(!dep||!satisfies(dep.manifest.version,range))return true;
     const depState=state.modules[depId];if(depState?.enabled===false)return true;
     if(dep.manifest.kind==='builtin')return false;
     const grants=new Set(depState?.grantedPermissions??[]);
     return(dep.manifest.permissions??[]).some((p)=>p.required===true&&!grants.has(p.id));
    });
    if(missing){this.diagnostics.push({moduleId:id,status:'failed',code:'DEPENDENCY_NOT_SATISFIED',message:`Dependency "${missing[0]}" is missing, disabled, or outside version range "${missing[1]}".`});continue;}
    const current=state.modules[id]??{enabled:true,grantedPermissions:[]};
    if(current.enabled===false){this.diagnostics.push({moduleId:id,status:'disabled',code:'MODULE_DISABLED',message:'Module is disabled in registry state.'});continue;}
    const requested=new Set<ModulePermission>((candidate.manifest.permissions??[]).map((p)=>p.id));
    const grants=isBuiltin
     ?requested
     :new Set<ModulePermission>((current.grantedPermissions??[]).filter((permission):permission is ModulePermission=>isModulePermissionAllowed(permission)&&requested.has(permission)));
    const required=(candidate.manifest.permissions??[]).find((p)=>p.required===true&&!grants.has(p.id));
    if(required){this.diagnostics.push({moduleId:id,status:'disabled',code:'REQUIRED_PERMISSION_NOT_GRANTED',message:`Required permission "${required.id}" has not been granted.`});continue;}
    const result=this.registry.registerModule(MODULE_REGISTRY_WRITE_TOKEN,{manifest:candidate.manifest,rootDir:candidate.rootDir,status:'registered',grantedPermissions:[...grants]});
    if(!result.ok)this.diagnostics.push({moduleId:id,status:'failed',code:result.code,message:result.message});
   }
  }catch(error){this.diagnostics.push({status:'failed',code:'MODULE_SYSTEM_INITIALIZATION_FAILED',message:error instanceof Error?error.message:String(error)});}
  return{modules:this.registry.listModules(),diagnostics:[...this.diagnostics]};
 }
 getDiagnostics():ModuleManagerDiagnostic[]{return[...this.diagnostics];}
 shutdown():void{/* Metadata-only Stage 1 has no module runtime to stop. */}
}
