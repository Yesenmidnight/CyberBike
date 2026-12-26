import * as T from 'three'
import {makeGLTFLoader} from './bikeLoader'
import {paletteMaterial} from './districtSkin'
import {setOriginalWings} from './wing'
import type {World} from './world'

interface Module {
  label:string; placements?:number[][]; cut:number; layer:string; mirror:boolean
  variants?:number[]; spin?:number
}
type Sheet={
  palette:{id:number;name:string;values:number[]}[]
  modules:Record<string,Module>
  rings:Record<string,{mat:number[];rate:number}>
}
type Batch={key:string;mesh:T.InstancedMesh;spec:Module;records:{matrix:T.Matrix4;sphere:T.Sphere;variant:number}[];tag?:T.InstancedBufferAttribute}
type Fixed={key:string;mesh:T.Mesh;spec:Module}
const files:Record<string,string>={
  banners:new URL('./district/banners.webp',import.meta.url).href,
  eaves:new URL('./district/eaves.webp',import.meta.url).href,
  arcade_lacquer:new URL('./district/arcade_lacquer.webp',import.meta.url).href,
  arcade_normal:new URL('./district/arcade_normal.webp',import.meta.url).href,
  market_lacquer:new URL('./district/market_lacquer.webp',import.meta.url).href,
  market_normal:new URL('./district/market_normal.webp',import.meta.url).href,
  gate_lacquer:new URL('./district/gate_lacquer.webp',import.meta.url).href,
  gate_normal:new URL('./district/gate_normal.webp',import.meta.url).href,
  reactor_lacquer:new URL('./district/reactor_lacquer.webp',import.meta.url).href,
  reactor_normal:new URL('./district/reactor_normal.webp',import.meta.url).href
}
const meshURL=new URL('./district/district.glb',import.meta.url)
const sheetURL=new URL('./district/instances.json',import.meta.url)

// The sheet already contains right-handed, metre-scale glTF transforms, row-major 3 x 4.
function affine(a:number[]){
  if(a.length!==12||!a.every(Number.isFinite))throw Error('精城实例矩阵损坏')
  return new T.Matrix4().set(a[0],a[1],a[2],a[3],a[4],a[5],a[6],a[7],a[8],a[9],a[10],a[11],0,0,0,1)
}
const rotation=new T.Matrix4()
// Meshopt collapse can leave isolated zero normals on the transferred pieces.
// Fill only invalid vertices from neighbouring faces, leave hard seams intact.
function repairNormals(g:T.BufferGeometry){
  const n=g.attributes.normal,p=g.attributes.position,idx=g.index!
  const zeros=new Map<number,T.Vector3>()
  for(let i=0;i<n.count;i++)if(n.getX(i)===0&&n.getY(i)===0&&n.getZ(i)===0)zeros.set(i,new T.Vector3())
  if(!zeros.size)return 0
  const a=new T.Vector3(),b=new T.Vector3(),c=new T.Vector3()
  for(let i=0;i<idx.count;i+=3){
    const j=idx.getX(i),k=idx.getX(i+1),l=idx.getX(i+2)
    if(!zeros.has(j)&&!zeros.has(k)&&!zeros.has(l))continue
    a.fromBufferAttribute(p,j);b.fromBufferAttribute(p,k).sub(a);c.fromBufferAttribute(p,l).sub(a)
    b.cross(c)
    zeros.get(j)?.add(b);zeros.get(k)?.add(b);zeros.get(l)?.add(b)
  }
  for(const [i,v] of zeros){
    if(v.lengthSq()<1e-14)v.set(0,1,0)
    v.normalize()
    n.setXYZ(i,v.x,v.y,v.z)
  }
  n.needsUpdate=true
  return zeros.size
}
// At reflection resolution only the silhouettes, lamps, signs and gate have
// a resolvable contribution on the water. Small props stay in the main view.
const mirrorSkip=/^(?:post|ridge\d|bracket|lions|phoenix|tentRed|tentTeal|steamer|pagodaTree|roof)$/
const frustum=new T.Frustum(),pv=new T.Matrix4()
export class District {
  readonly group=new T.Group()
  readonly clock={value:0}
  private fixed:Fixed[]=[]
  private batches:Batch[]=[]
  private rings:{mesh:T.Mesh;rest:T.Matrix4;rate:number}[]=[]
  private covered=new Set<T.Matrix4>()
  private replaceShops=false
  readonly info={source:'blue_hour/district.glb',modules:0,instances:0,rings:0,visible:0,normalRepairs:0,overlays:[] as string[]}
  constructor(sheet:Sheet,geos:Map<string,T.BufferGeometry>,textures:Record<string,T.Texture>){
    this.group.name='Gate 3 · 长安 / 望仙楼'
    const cache=new Map<string,T.Material>()
    for(const [key,spec] of Object.entries(sheet.modules)){
      const g=geos.get(key)
      if(!g)throw Error('精城缺少模块 '+key)
      if(key==='road'){g.dispose();continue} // one wet road, no duplicate ribbon
      this.info.normalRepairs+=repairNormals(g)
      if(g.attributes.color?.itemSize!==4)throw Error('精城色表通道错误 '+key)
      const id=spec.layer+(spec.spin===undefined?'':'#ring')
      if(!cache.has(id))cache.set(id,paletteMaterial(sheet.palette,textures,this.clock,spec.layer,spec.spin!==undefined))
      const mat=cache.get(id)!
      this.info.modules++
      if(spec.placements){
        const count=spec.placements.length
        const mesh=new T.InstancedMesh(g,mat,count)
        mesh.name=key;mesh.frustumCulled=false
        mesh.instanceMatrix.setUsage(T.DynamicDrawUsage)
        this.info.instances+=count
        g.computeBoundingSphere()
        const records=spec.placements.map((a,i)=>{
          const matrix=affine(a)
          return {matrix,sphere:g.boundingSphere!.clone().applyMatrix4(matrix),variant:spec.variants?.[i]||0}
        })
        const item:Batch={spec,mesh,key,records}
        if(spec.variants){
          item.tag=new T.InstancedBufferAttribute(new Float32Array(count),1).setUsage(T.DynamicDrawUsage)
          g.setAttribute('placard',item.tag)
        }
        this.group.add(mesh);this.batches.push(item)
      }else{
        const mesh=new T.Mesh(g,mat)
        mesh.name=key
        if(spec.spin!==undefined){
          const a=sheet.rings[spec.spin]
          mesh.matrixAutoUpdate=false
          this.rings.push({mesh,rest:affine(a.mat),rate:a.rate})
          this.info.rings++
        }
        mesh.renderOrder=key==='balustrade'||key==='marks'?2:1
        this.group.add(mesh);this.fixed.push({key,spec,mesh})
      }
    }
    for(const key of ['crown','monument','furnace','balustrade','gate','gyre0','gyre1','gyre2','gyre3']){
      if(!this.group.getObjectByName(key))throw Error('缺少长安或望仙楼构件 '+key)
    }
  }
  overlay(items:World['instancedModules']){
    // Compare foundation anchors in 3D. A partial pack never removes a whole
    // district. Only 9 of the 89 Gate 3 watchtowers are on the upgraded lots.
    const hide=new Set<T.Matrix4>()
    let lanes=0,wing=false
    for(const {id,instances} of items){
      if(id==='AV2_Wing'){
        if(instances.length!==2||![43.57055,131.57055].every(x=>instances.some(p=>Math.hypot(p[0]-x,p[1]-71.01438,p[2]+94)<.05)))
          throw Error('翼阁轴位不完整')
        wing=true
        continue
      }
      const key=id==='AV2_Corner'?'watch':id.replace('AV2_Lane_','shops')
      const b=this.batches.find(p=>p.key===key)
      if(!b)throw Error('无法确认待替换模块 '+id)
      for(const xyz of instances){
        const r=b.records.find(o=>{
          const a=o.matrix.elements
          return Math.hypot(a[12]-xyz[0],a[13]-xyz[1],a[14]-xyz[2])<.025
        })
        if(!r||hide.has(r.matrix))throw Error('重复或未知的地基 '+id)
        hide.add(r.matrix)
        if(key!=='watch')lanes++
      }
    }
    const monument=this.group.getObjectByName('monument') as T.Mesh
    if(!setOriginalWings(monument,!wing))throw Error('翼阁母版版本不兼容')
    this.replaceShops=lanes===117
    this.info.overlays=items.map(a=>a.id)
    this.covered=hide
  }
  update(time:number){
    this.clock.value=time
    for(const {mesh,rest,rate} of this.rings){
      mesh.matrix.copy(rest).multiply(rotation.makeRotationY(rate*time))
      mesh.matrixWorldNeedsUpdate=true
    }
  }
  cull(camera:T.PerspectiveCamera,mirror:boolean,low:boolean){
    if(!this.group.visible)return
    frustum.setFromProjectionMatrix(pv.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse))
    for(const f of this.fixed)f.mesh.visible=(!this.replaceShops||f.key!=='joinery')&&(!mirror||f.spec.mirror)&&(!low||!['braces','weep'].includes(f.key))
    let count=0
    for(const b of this.batches){
      let n=0
      if((!mirror||b.spec.mirror&&!mirrorSkip.test(b.key))&&(!this.replaceShops||b.key!=='roof')){
        const far=b.spec.cut*(low?.68:1)*(mirror?.72:1)
        for(const entry of b.records){
          if(this.covered.has(entry.matrix))continue
          if(this.replaceShops&&b.key==='lantern'){
            const e=entry.matrix.elements,x=Math.hypot(e[0],e[1],e[2])
            if(Math.min(Math.abs(x-.79),Math.abs(x-1))<.001)continue
          }
          const s=entry.sphere
          if(s.center.distanceToSquared(camera.position)>(far+s.radius)**2||!frustum.intersectsSphere(s))continue
          b.mesh.setMatrixAt(n,entry.matrix)
          b.tag?.setX(n,entry.variant)
          n++
        }
      }
      b.mesh.count=n;b.mesh.visible=n>0
      count+=n
      if(n){b.mesh.instanceMatrix.needsUpdate=true;if(b.tag)b.tag.needsUpdate=true}
    }
    if(!mirror)this.info.visible=count
  }
}
export async function loadDistrict(){
  const loader=new T.TextureLoader()
  const [sheet,pack,entries]=await Promise.all([
    fetch(sheetURL).then(r=>r.json() as Promise<Sheet>),
    makeGLTFLoader().loadAsync(meshURL.href),
    Promise.all(Object.entries(files).map(async ([key,url])=>{
      const tex=await loader.loadAsync(url)
      tex.colorSpace=T.NoColorSpace
      tex.anisotropy=key==='banners'?8:4
      return [key,tex] as const
    }))
  ])
  const geo=new Map<string,T.BufferGeometry>()
  pack.scene.traverse(node=>{
    if(node instanceof T.Mesh){
      geo.set(node.userData.label||node.name,node.geometry)
      node.material.dispose()
    }
  })
  return new District(sheet,geo,Object.fromEntries(entries))
}

