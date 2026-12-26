// Mirror completed publications into dist; the preview server itself only serves static files.
import {preview} from 'vite'
import {auditPublication} from './publication.mjs'
import {readdir,stat,copyFile,mkdir,readFile,rename} from 'node:fs/promises'
import path from 'node:path'
const dest=path.resolve('dist/assets')
const src=path.resolve('public/assets')
const known=new Map()
async function mirror(dir){
  const root=path.join(src,dir)
  let files
  try{files=await readdir(root,{recursive:true,withFileTypes:true})}catch(e){if(e.code==='ENOENT')return;throw e}
  const items=files.filter(f=>f.isFile() && /\.(json|glb|bin|webp|png|jpe?g|ktx2|hdr|exr|avif)$/i.test(f.name))
  const manifest=f=>/_manifest\.json$/i.test(f.name)
  if(!items.some(manifest))return
  for(const f of items.sort((a,b)=>Number(manifest(a))-Number(manifest(b)))){
    const source=path.join(f.parentPath,f.name)
    const target=path.join(dest,path.relative(src,source))
    const before=await stat(source)
    if(known.get(source)===before.mtimeMs)continue
    if(!before.size||Date.now()-before.mtimeMs<800)return
    if(manifest(f))JSON.parse(await readFile(source,'utf8'))
    const previous=await stat(target).catch(()=>null)
    if(!previous||previous.size!==before.size||before.mtimeMs>previous.mtimeMs){
      await mkdir(path.dirname(target),{recursive:true})
      await copyFile(source,target+'.incoming')
      if((await stat(source)).mtimeMs!==before.mtimeMs)return
      await rename(target+'.incoming',target)
      console.log('Updated',path.relative(dest,target))
    }
    known.set(source,before.mtimeMs)
  }
}
async function refresh(){
  for(const d of ['vehicles','env','world_whitebox','world']){
    try{await mirror(d)} catch(e){console.warn('Retrying '+d+' after publication:',e.message)}
  }
}
const server=await preview({configLoader:'runner'})
server.printUrls()
async function poll(){
  await refresh()
  if(process.env.RACE_REVIEW!=='0')void auditPublication().catch(e=>console.warn('Review skipped',e.message))
  setTimeout(poll,3500).unref()
}
void poll()
