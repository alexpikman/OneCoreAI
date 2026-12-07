import {ModuleManager,type ModuleManagerOptions,type ModuleManagerResult} from './moduleManager';
import {ModuleRegistry} from './moduleRegistry';
export interface ModuleSystemInstance{registry:ModuleRegistry;manager:ModuleManager;result:ModuleManagerResult;}
let current:ModuleSystemInstance|undefined;
export function initModuleSystem(options:ModuleManagerOptions):ModuleSystemInstance{
 const registry=new ModuleRegistry(),manager=new ModuleManager(registry,options);
 current={registry,manager,result:manager.initialize()};return current;
}
export function getModuleRegistry():ModuleRegistry|undefined{return current?.registry;}
export function getModuleManager():ModuleManager|undefined{return current?.manager;}
export function shutdownModuleSystem():void{current?.manager.shutdown();current=undefined;}
export * from './manifestValidator';
export * from './moduleRegistry';
export * from './moduleManager';
