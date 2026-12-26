import * as T from 'three'
import {loadWorld,type World} from './world'
import {loadDistrict,type District} from './district'

import {assetBase} from './track'
import type {Bike, VehicleEntry} from './bike'
import type {RainRoad} from './road'
import type {createStreets} from './streets'

type Streets=ReturnType<typeof createStreets>
type Resolve=(path:string)=>string
type FileRef=string|{url?:string;src?:string;path?:string;file?:string;texture?:string;image?:string}
interface Environment {
  skybox:FileRef;skyboxDark?:FileRef
  roadPbr:{albedo:FileRef;normal:FileRef;roughness:FileRef;tileMeters:[number,number]}
  signs:FileRef[]
}
const pathOf=(v:FileRef)=>typeof v==='string'?v:v.url||v.src||v.path||v.file||v.texture||v.image||''

// Original reference images remain available offline while env_manifest is in production.
const referenceSky=new URL('./reference/skybox_01_blue_hour_rain_4k.png',import.meta.url).href
const referenceSigns=[
  new URL('./reference/sign_01_changan_jisong.png',import.meta.url).href,
  new URL('./reference/sign_02_taibai_lou.png',import.meta.url).href,
  new URL('./reference/sign_03_zhuque_fang.png',import.meta.url).href,
  new URL('./reference/sign_04_wangxian_lou.png',import.meta.url).href,
  new URL('./reference/sign_05_xishi_yefang.png',import.meta.url).href
]
async function panorama(url:string){
  const t=await new T.TextureLoader().loadAsync(url)
  const max=matchMedia('(pointer:coarse)').matches?1024:2048
  if(t.image.width>max&&typeof createImageBitmap!=='undefined'){
    const bitmap=await createImageBitmap(t.image,{resizeWidth:max,resizeHeight:max/2,resizeQuality:'high',imageOrientation:'flipY'})
    t.image=bitmap;t.flipY=false
    t.addEventListener('dispose',()=>bitmap.close())
  }
  return t
}
function skyFallback(){
  const w=1024,h=w/2, data=new Uint8Array(w*h*4)
  let seed=3833
  const n=Float32Array.from({length:256*256},()=>((seed=Math.imul(seed,48271)>>>0)/4294967296))
  function cloud(x:number,y:number,m:number){
    x*=m;y*=m
    const i=Math.floor(x),j=Math.floor(y),dx=x-i,dy=y-j
    const a=dx*dx*(3-2*dx),b=dy*dy*(3-2*dy),k=(i+1)%m
    return (n[i+256*j]*(1-a)+n[k+256*j]*a)*(1-b)+(n[i+256*(j+1)]*(1-a)+n[k+256*(j+1)]*a)*b
  }
  for(let i=0;i<w*h;i++){
    const x=i%w/w,y=Math.floor(i/w)/h
    let v=0
    for(let j=0;j<6;j++) v+=cloud(x,y,6<<j)*Math.pow(.55,j)
    const light=Math.exp(-Math.abs(y-.54)*8)*(.12+.73*v*v)
    data.set([6+light*49,13+light*70,29+light*84,255],i*4)
  }
  const tex=new T.DataTexture(data,w,h)
  tex.magFilter=tex.minFilter=T.LinearFilter;tex.needsUpdate=true
  return tex
}

function free(root:T.Object3D){
  const resources=new Set<T.BufferGeometry|T.Material|T.Texture>()
  root.traverse(node=>{
    if(!(node instanceof T.Mesh))return
    if(node instanceof T.InstancedMesh)node.dispose()
    resources.add(node.geometry)
    for(const m of Array.isArray(node.material)?node.material:[node.material]){
      resources.add(m)
      for(const value of Object.values(m)) if(value instanceof T.Texture)resources.add(value)
    }
  })
  resources.forEach(r=>r.dispose())
}
export class Assets {
  state={defaultId:'',vehicles:'fallback',env:'fallback',world:'fallback',city:null as District['info']|null,
    worldInfo:null as Awaited<ReturnType<typeof loadWorld>>['details']|null,errors:[] as string[],checking:false}
  private cullWorld?:Awaited<ReturnType<typeof loadWorld>>['cull']
  private signatures=new Map<string,string>()
  private pmrem:T.PMREMGenerator
  private cubemap?:T.WebGLRenderTarget
  private world?:T.Group
  private district?:District
  private readonly useDistrict=new URLSearchParams(location.search).get('district')!=='0'
  private readonly gateOnly=new URLSearchParams(location.search).get('edition')==='gate3'
  private spinners:Awaited<ReturnType<typeof loadWorld>>['spinners']=[]
  private serial=0
  constructor(private scene:T.Scene,renderer:T.WebGLRenderer,private bike:Bike,private road:RainRoad,private streets:Streets){
    this.pmrem=new T.PMREMGenerator(renderer)
    this.sky(skyFallback())
  }
  private sky(texture:T.Texture){
    if((texture.image?.width||0)<128 || (texture.image?.height||0)<64)throw Error('缺少有效的全景天空纹理')
    texture.mapping=T.EquirectangularReflectionMapping; texture.colorSpace=T.SRGBColorSpace
    const cube=this.pmrem.fromEquirectangular(texture)
    this.cubemap?.dispose()
    if(this.scene.background instanceof T.Texture)this.scene.background.dispose()
    this.cubemap=cube
    this.scene.background=texture; this.scene.environment=cube.texture
    this.scene.backgroundIntensity=.72; this.scene.environmentIntensity=.78
  }
  private async reference(){
    const loader=new T.TextureLoader()
    const [sky,signs]=await Promise.all([panorama(referenceSky),Promise.all(referenceSigns.map(url=>loader.loadAsync(url)))])
    this.sky(sky)
    this.streets.setSigns(signs)
    this.state.env='bundled'
  }
  private async environment(data:Environment,url:Resolve){
    const load=(file:FileRef)=>new T.TextureLoader().loadAsync(url(pathOf(file)))
    const p=data.roadPbr
    const [sky,albedo,normal,roughness,signs]=await Promise.all([
      panorama(url(pathOf(data.skybox))).catch(e=>data.skyboxDark?panorama(url(pathOf(data.skyboxDark))):Promise.reject(e)),
      load(p.albedo),load(p.normal),load(p.roughness),
      Promise.all((data.signs||[]).map(async ref=>{const t=await load(ref);t.colorSpace=T.SRGBColorSpace;return t}))
    ])
    this.sky(sky)
    this.road.setStone({albedo,normal,roughness,tileMeters:p.tileMeters||[4,4]})
    if(signs.length)this.streets.setSigns(signs)
  }
  private async manifest(folder:string,name:string){
    const loc=new URL(folder+'/'+name+'_manifest.json',assetBase)
    try{
      const res=await fetch(loc,{cache:'no-store'})
      if(!res.ok||res.headers.get('content-type')?.includes('html'))return
      const raw=await res.text()
      if(raw.trimStart().startsWith('<'))return
      return {raw,data:JSON.parse(raw),folder,tag:res.headers.get('last-modified')||res.headers.get('etag')||''}
    }catch{ return }
  }
  async check(force=false){
    if(this.state.checking)return
    this.state.checking=true
    this.state.errors.length=0
    try{
      // Only ordinary static GETs. Each manifest is parsed before any children are requested.
      const vehicles=await this.manifest('vehicles','vehicles')
      const env=await this.manifest('env','env')
      const world=this.gateOnly?undefined:await this.manifest('world','world') || (this.state.world!=='world' ? await this.manifest('world_whitebox','world') : undefined)
      const stamp=Date.now()+'-'+(++this.serial)
      const apply=async (key:'vehicles'|'world'|'env',m:typeof vehicles,load:(data:any,url:Resolve)=>Promise<void>)=>{
        if(!m)return
        const sig=m.folder+m.tag+m.raw
        if(this.signatures.get(key)===sig&&!force)return
        const url=(path:string)=>{
          const file=path.replaceAll('\\','/').replace(/^\/?(?:public\/)?assets\//,'')
          const u=new URL(file,/^(vehicles|env|world|world_whitebox)\//.test(file)?assetBase:new URL(m.folder+'/',assetBase))
          u.searchParams.set('v',stamp)
          return u.href
        }
        try{
          await load(m.data,url)
          this.signatures.set(key,sig);this.state[key]=m.folder
        }catch(e){
          this.state.errors.push(key+' '+String(e));console.warn(key+' 资源尚未就绪',e)
        }
      }
      const city=async(source:typeof world)=>{
        const info=source?.data as World|undefined
        const replacements=info?.instancedModules?.filter(m=>/^AV2_/.test(m.id))??[]
        // AV2 is published separately from the foundations, bridge and tower.
        const partial=!!replacements.length&&!info?.staticGlbs?.length&&replacements.length===info?.instancedModules?.length
        const complete=source?.folder==='world'&&!partial
        if(this.useDistrict&&!complete&&!this.district&&!this.world){
          try{
            this.district=await loadDistrict()
            this.scene.add(this.district.group)
            this.streets.setMode('world',true)
            this.state.world='world'
            this.state.city=this.district.info
          }catch(e){
            console.warn('精城加载失败，保留过渡街景',e)
            this.state.errors.push('district '+String(e))
          }
        }
        if(!source||source.folder==='world_whitebox'&&this.district)return
        await apply('world',source,async (data,url)=>{
          if(partial&&!this.district)throw Error('缺少 AV2 街区的基础城景')
          const {group,spinners,hasRails,details,cull}=await loadWorld(data,url)
          if(this.district){
            try{this.district.overlay(partial?replacements:[])}catch(error){free(group);throw error}
            this.district.group.visible=partial
            this.state.city=partial?this.district.info:null
          }
          if(this.world){this.scene.remove(this.world);free(this.world)}
          this.streets.setMode(source.folder==='world'?'world':'world_whitebox',partial||hasRails)
          this.world=group;this.spinners=spinners;this.scene.add(group)
          this.state.worldInfo=details;this.cullWorld=cull
        })
      }
      await Promise.all([
        apply('vehicles',vehicles,async (v:{vehicles:VehicleEntry[],defaultId?:string},url)=>{
          await this.bike.load(v.vehicles,url)
          if(v.defaultId&&v.vehicles.some(x=>x.id===v.defaultId))this.state.defaultId=v.defaultId
        }),
        apply('env',env,(e,url)=>this.environment(e,url)).then(async ()=>{
          if(this.state.env==='fallback')try{await this.reference()}catch(e){console.warn('备用天光读取失败',e)}
        }),
        city(world).then(async ()=>{
          if(world?.folder==='world'&&!this.world&&!this.district)await city(await this.manifest('world_whitebox','world'))
        })
      ])
    }finally{this.state.checking=false}
  }
  cull(camera:T.PerspectiveCamera,mirror:boolean,low:boolean){
    this.district?.cull(camera,mirror,low)
    this.cullWorld?.(camera,mirror,low)
  }
  update(dt:number,time:number){
    this.district?.update(time)
    if(this.streets.city.visible)this.streets.update(time)
    for(const {node,axis,rate} of this.spinners)node.rotateOnAxis(axis,rate*dt)
  }
}


