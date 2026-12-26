// Local preview can verify a new delivery without touching public or the signed-off review set.
// The game itself has no dependency on Node, Chromium automation or these results.
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
const output='review/publication/'
let busy=false,prior='',stable=0,checked=''
export async function auditPublication(){
  if(busy)return
  const inputs={}
  for(const folder of ['vehicles','env','world','world_whitebox']){
    const name=folder.split('_')[0]+'_manifest.json'
    const data=await readFile('dist/assets/'+folder+'/'+name).catch(()=>null)
    if(data)inputs[folder]=createHash('sha256').update(data).digest('hex')
    if(inputs.world)break
  }
  if(!Object.keys(inputs).length)return
  const signature=JSON.stringify(inputs)
  if(signature!==prior){prior=signature;stable=0}
  if(++stable<3||checked===signature)return
  await mkdir(output,{recursive:true})
  const file=output+'status.json'
  const last=await readFile(file,'utf8').then(s=>JSON.parse(s)).catch(()=>null)
  checked=signature
  if(last?.result==='pass'&&JSON.stringify(last.inputs)===signature)return
  busy=true
  const at=new Date().toISOString()
  const record=(result,log='')=>writeFile(file,JSON.stringify({at,result,inputs,log},null,2)+'\n')
  try{
    await record('checking')
    const win=process.platform==='win32'
    const proc=spawn(win?'py':'python3',[...(win?['-3']:[]),'-B','review/shots.py','0,1,2,3,4,5','18771','1600','','--publication'],
        {windowsHide:true,stdio:['ignore','pipe','pipe']})
    let outputLog=''
    for(const stream of [proc.stdout,proc.stderr])stream.on('data',chunk=>{outputLog=(outputLog+chunk).slice(-8192)})
    const ok=await new Promise(resolve=>{
      proc.on('error',e=>{outputLog+=e.message;resolve(false)})
      proc.on('close',code=>resolve(code===0))
    })
    await record(ok?'pass':'check-failed',outputLog)
    console.log('Publication review',ok?'passed':'needs review',file)
  }finally{busy=false}
}

