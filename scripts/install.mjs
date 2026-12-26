import fs from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {homedir} from 'node:os';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

async function exists(path){try{return await fs.lstat(path);}catch(e){if(e.code==='ENOENT')return null;throw e;}}
async function safeDirectory(path){
 const stat=await exists(path);
 if(stat&&(stat.isSymbolicLink()||!stat.isDirectory()))throw new Error(`Expected a real directory: ${path}`);
 return stat;
}
async function moveToBackup(home,target){
 const backups=join(home,'plugin-backups');
 await safeDirectory(backups);
 await fs.mkdir(backups,{recursive:true});
 const backup=join(backups,`pixel-worlds-${Date.now()}-${randomUUID()}`);
 await fs.rename(target,backup);
 return backup;
}
export async function installPlugin({home=process.env.HERMES_HOME||join(homedir(),'.hermes'),remove=false,source=new URL('../plugin.js',import.meta.url)}={}){
 home=resolve(home);const parent=join(home,'desktop-plugins'),target=join(parent,'pixel-worlds'),file=join(target,'plugin.js');
 await safeDirectory(home);await safeDirectory(parent);
 const old=await safeDirectory(target),oldFile=await exists(file);
 if(oldFile?.isSymbolicLink())throw new Error('Refusing to replace a symlinked plugin.js');
 if(remove)return old?{status:'removed',target,backup:await moveToBackup(home,target)}:{status:'absent',target};

 const bytes=await fs.readFile(source);
 if(!bytes.length)throw new Error('Empty build; run npm run build first.');
 if(oldFile&&bytes.equals(await fs.readFile(file)))return {status:'unchanged',target:file};

 // Hermes can discover any folder in desktop-plugins. Verify the copy outside that tree.
 await fs.mkdir(home,{recursive:true});
 let staged=await fs.mkdtemp(join(home,'.pixel-worlds-install-'));
 try{
  const candidate=join(staged,'plugin.js');
  await fs.copyFile(source,candidate);
  if(!(await fs.readFile(candidate)).equals(bytes))throw new Error('Installed bytes differ from the local build');

  await safeDirectory(parent);
  await fs.mkdir(parent,{recursive:true});
  const current=await safeDirectory(target);
  if(current?.dev!==old?.dev||current?.ino!==old?.ino)throw new Error('Pixel Worlds changed during installation. Try again.');
  const backup=old?await moveToBackup(home,target):null;
  try{
   await fs.rename(staged,target);
   staged=null;
  }catch(error){
   if(backup){
    if(await exists(target))throw new Error(`Pixel Worlds changed during installation. The previous files are in ${backup}`,{cause:error});
    await fs.rename(backup,target);
   }
   throw error;
  }
  return {status:'installed',target:file,backup};
 }finally{
  if(staged)await fs.rm(staged,{recursive:true,force:true});
 }
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
 try{const args=process.argv.slice(2);let home,remove=false;for(let i=0;i<args.length;i++){if(args[i]==='--hermes-home'&&args[i+1]&&!args[i+1].startsWith('--'))home=args[++i];else if(args[i]==='--remove')remove=true;else if(args[i]==='--help'){console.log('node scripts/install.mjs [--hermes-home PATH] [--remove]\nExisting installs are moved to HERMES_HOME/plugin-backups. No Hermes restart.');process.exit(0);}else throw new Error(`Unknown or incomplete argument: ${args[i]}`);}console.log(JSON.stringify(await installPlugin({home,remove}),null,2));}
 catch(e){console.error(e.message);process.exitCode=1;}
}
