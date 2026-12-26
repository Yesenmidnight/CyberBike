import * as T from 'three'
import {mergeGeometries} from 'three/addons/utils/BufferGeometryUtils.js'
import {makeGLTFLoader} from './bikeLoader'
import {dressCity} from './surfaces'
import {installV3Lights} from './practicals'

export interface World {
  revision?:string
  mode:string
  staticGlbs:string[]
  racePropsGlb?:string
  instancedModules:{id:string;glb:string;instances:number[][]}[]
  animatedNodes:{name:string;axis:string|number[];degPerSec:number}[]
}

type Spinner={node:T.Object3D;axis:T.Vector3;rate:number}
const isRail=/^(?:RAIL[_. -]|GuardRail|Railings)/i
const civil=/^(?:Pavement|COL_Driveable|COL_Wall_[LR]|Track_Centerline)(?:\.\d+)?$/i
const hasAnimation=(name:string,world:World)=>world.animatedNodes?.some(a=>a.name===name)
const shared=new T.Matrix4()
function batch(mesh:T.Mesh,transforms:T.Matrix4[],name:string){
  const out=new T.InstancedMesh(mesh.geometry,mesh.material,transforms.length)
  out.name=name
  transforms.forEach((m,i)=>out.setMatrixAt(i,m))
  out.computeBoundingSphere()
  return out
}

// Preserve authored pivots. Static Blender duplicates share transforms and other
// ordinary opaque meshes with identical materials are baked together once.
function optimize(group:T.Group,world:World){
  const byMesh=new Map<string,T.Mesh[]>()
  const byMaterial=new Map<string,T.Mesh[]>()
  let hasRails=false
  group.updateMatrixWorld(true)
  function visit(o:T.Object3D){
    if(isRail.test(o.name))hasRails=true
    if(civil.test(o.name)){o.visible=false;return}
    if(!o.visible||hasAnimation(o.name,world))return
    if(o instanceof T.Mesh && !(o instanceof T.SkinnedMesh) && !(o instanceof T.InstancedMesh) && !o.children.length && !o.morphTargetInfluences &&
       !Array.isArray(o.material)&&!o.material.transparent&&o.matrixWorld.determinant()>0){
      const key=o.geometry.uuid+' '+o.material.uuid
      if(!byMesh.has(key))byMesh.set(key,[])
      byMesh.get(key)!.push(o)
    }
    o.children.forEach(visit)
  }
  visit(group)
  for(const entry of byMesh.values()){
    const head=entry[0]
    if(entry.length>1){
      group.add(batch(head,entry.map(o=>o.matrixWorld),head.name))
      entry.forEach(o=>{o.visible=false})
      continue
    }
    const g=head.geometry
    const signature=Object.entries(g.attributes).map(([k,a])=>k+':'+a.array.constructor.name+':'+a.itemSize+':'+a.normalized).sort()
    const key=(head.material as T.Material).uuid+' '+!!g.index+' '+signature.join('|')
    if(!byMaterial.has(key))byMaterial.set(key,[])
    byMaterial.get(key)!.push(head)
  }
  for(const entry of byMaterial.values()){
    if(entry.length<2)continue
    const transformed=entry.map(o=>o.geometry.clone().applyMatrix4(o.matrixWorld))
    const merged=mergeGeometries(transformed)
    transformed.forEach(g=>g.dispose())
    if(!merged)continue
    const out=new T.Mesh(merged,entry[0].material)
    out.name=entry[0].name
    group.add(out)
    for(const o of entry)o.visible=false
  }
  return hasRails
}

export async function loadWorld(data:World,url:(path:string)=>string){
  const group=new T.Group(),spinners:Spinner[]=[]
  const batches:{mesh:T.InstancedMesh;items:{bounds:T.Sphere;matrix:T.Matrix4}[]}[]=[]
  const loader=makeGLTFLoader()
  const statics=[...new Set([...(data.staticGlbs||[]),...(data.racePropsGlb?[data.racePropsGlb]:[])])]
  const modules=data.instancedModules||[]
  const files=[...new Set([...statics,...modules.map(m=>m.glb)])]
  if(!files.length)throw Error('空城景清单')
  const scenes=new Map(await Promise.all(files.map(async p=>[p,(await loader.loadAsync(url(p))).scene] as const)))
  // A repeated atlas is a single material across this release. Keep versions
  // isolated so a hot replacement cannot inherit the previous world's maps.
  let patina:T.Material|undefined
  if(data.revision?.startsWith('v3-'))for(const root of scenes.values()){
    root.traverse(o=>{
      const m=o instanceof T.Mesh?o.material:null
      if(m?.name!=='RainPatina'||!m.userData.astraPbrBaked)return
      patina??=m
      if(o instanceof T.Mesh&&m!==patina){o.material=patina;m.dispose()}
    })
  }
  for(const p of statics)group.add(scenes.get(p)!)
  let hasRails=optimize(group,data)
  for(const item of modules){
    const base=scenes.get(item.glb)!
    base.updateWorldMatrix(true,true)
    const matrices=item.instances.map(a=>{
      if(a.length!==10||!a.every(Number.isFinite))throw Error('无效实例 '+item.id)
      return new T.Matrix4().compose(new T.Vector3().fromArray(a),new T.Quaternion().fromArray(a,3).normalize(),new T.Vector3().fromArray(a,7))
    })
    if(!matrices.length)continue
    if(isRail.test(item.id))hasRails=true
    base.traverse(node=>{
      if(!(node instanceof T.Mesh)||civil.test(node.name))return
      const mesh=new T.InstancedMesh(node.geometry,node.material,matrices.length)
      mesh.name=item.id+' / '+node.name
      node.geometry.computeBoundingSphere()
      const items=matrices.map((m,i)=>{
        const matrix=shared.multiplyMatrices(m,node.matrixWorld).clone()
        mesh.setMatrixAt(i,matrix)
        return {matrix,bounds:node.geometry.boundingSphere!.clone().applyMatrix4(matrix)}
      })
      // Source placements are immutable. Rebuild the visible prefix separately
      // for the road reflection and the rider's camera.
      mesh.frustumCulled=false
      mesh.instanceMatrix.setUsage(T.DynamicDrawUsage)
      batches.push({mesh,items})
      group.add(mesh)
    })
  }
  for(const anim of data.animatedNodes||[]){
    const axis=Array.isArray(anim.axis)?new T.Vector3().fromArray(anim.axis).normalize():
      new T.Vector3(+(anim.axis.toUpperCase()==='X'),+(anim.axis.toUpperCase()==='Y'),+(anim.axis.toUpperCase()==='Z'))
    if(axis.lengthSq()<.5||!Number.isFinite(anim.degPerSec))continue
    group.traverse(node=>{if(node.name===anim.name)spinners.push({node,axis,rate:anim.degPerSec*Math.PI/180})})
  }
  group.updateMatrixWorld(true)
  dressCity(group,true)
  if(data.revision?.startsWith('v3-'))group.traverse(o=>{
    if(o instanceof T.Mesh && o.material instanceof T.MeshStandardMaterial && o.material.userData.astraPbrBaked)
      installV3Lights(o.material)
  })
  const details={
    revision:data.revision??'',statics:statics.length,modules:modules.length,
    instances:modules.reduce((n,m)=>n+m.instances.length,0),rings:spinners.map(o=>o.node.name),
    tower:!!group.getObjectByName('Wangxian'),hasRails,visible:0
  }
  const frustum=new T.Frustum(),pv=new T.Matrix4()
  const cull=(camera:T.PerspectiveCamera,mirror:boolean,low:boolean)=>{
    frustum.setFromProjectionMatrix(pv.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse))
    let total=0
    for(const {mesh,items} of batches){
      let count=0
      const small=mesh.name.startsWith('part_')
      const far=small?(mirror?112:low?145:220):(mirror?310:low?385:Infinity)
      for(const {matrix,bounds} of items){
        if(!frustum.intersectsSphere(bounds)||bounds.center.distanceToSquared(camera.position)>(far+bounds.radius)**2)continue
        mesh.setMatrixAt(count++,matrix)
      }
      mesh.visible=count>0
      mesh.count=count
      if(count)mesh.instanceMatrix.needsUpdate=true
      total+=count
    }
    if(!mirror)details.visible=total
  }
  return {group,spinners,hasRails,details,cull}
}
