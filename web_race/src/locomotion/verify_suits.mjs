/** Native vertex + actual joint track regression. No browser or texture I/O.
 * From web_race run node src/locomotion/verify_suits.mjs.
 */
import {createRequire} from 'node:module'
import {readFileSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import assert from 'node:assert/strict'
import {MeshoptDecoder} from '../../review/node_modules/three/examples/jsm/libs/meshopt_decoder.module.js'
import {publishedCharacter} from './readCharacter.mjs'

const load=name=>readFileSync(new URL(name,import.meta.url))
const bytes=name=>load('../../public/assets/'+name)
const require=createRequire(new URL('../../review/package.json',import.meta.url))
const bundle=require('esbuild').buildSync({
  stdin:{contents:`
    export * as T from 'three'
    export * from './index'
    export {bindSuit} from './bindSuit'
    export {roamingVehicle} from './rideAdapter'
    export {Track} from '../track'
    export {ROAD_STRIPS} from '../tyreSupport'
    export {roster,setup} from '../roster'
  `,resolveDir:fileURLToPath(new URL('.',import.meta.url))},
  nodePaths:[fileURLToPath(new URL('../../review/node_modules/',import.meta.url))],
  bundle:true,write:false,format:'cjs',platform:'node',target:'node20'
})
const mod={exports:{}}
new Function('module','exports',bundle.outputFiles[0].text)(mod,mod.exports)
const {T,Track,TrackSurface,CharacterController,ROAD_STRIPS,bindSuit,roamingVehicle,roster,setup}=mod.exports
const spline=JSON.parse(bytes('track_spline.json')),buffer=bytes('track_edges.f32')
const edges=new Float32Array(buffer.buffer,buffer.byteOffset,buffer.length/4)
const track=new TrackSurface(spline,edges,ROAD_STRIPS)
const {ride,adapter}=roamingVehicle(new Track(spline,edges))
const manifest=JSON.parse(bytes('character/character_manifest.json'))
const results=[]
await MeshoptDecoder.ready
function standing(name) {
  const data=bytes('rivals/standing/'+name), end=20+data.readUInt32LE(12)
  const doc=JSON.parse(data.subarray(20,end))
  assert(!doc.skins && !doc.animations)
  const primitive=doc.meshes[0].primitives[0]
  function decode(i,ArrayType,k) {
    const view=doc.bufferViews[doc.accessors[i].bufferView].extensions.EXT_meshopt_compression
    const dst=new ArrayType(view.count*k)
    const start=end+8+view.byteOffset
    MeshoptDecoder.decodeGltfBuffer(new Uint8Array(dst.buffer),view.count,view.byteStride,
      data.subarray(start,start+view.byteLength),view.mode,view.filter)
    return new T.BufferAttribute(dst,k)
  }
  const g=new T.BufferGeometry(), m=new T.MeshPhysicalMaterial()
  m.name=doc.materials[primitive.material].name
  g.setAttribute('position',decode(primitive.attributes.POSITION,Float32Array,3))
  g.setAttribute('uv',decode(primitive.attributes.TEXCOORD_0,Float32Array,2))
  g.setIndex(decode(primitive.indices,Uint16Array,1))
  return new T.Mesh(g,m)
}

for (const [index,member] of roster.entries()) {
  if (!index) continue
  const character=await publishedCharacter(T,bytes,manifest)
  const original=standing(member.file), uv=original.geometry.attributes.uv
  const stream=load('./bindings/'+member.file.replace('.glb','.bin'))
  const suit=bindSuit(character.scene,original,stream.buffer.slice(stream.byteOffset,stream.byteOffset+stream.byteLength),member.height)
  const mesh=character.mesh, g=mesh.geometry
  assert.equal(g.attributes.uv,uv)
  assert.equal(mesh.skeleton.bones.length,36)
  assert.equal(character.animations.length,17)
  const {position,skinWeight,skinIndex}=g.attributes
  const feet=[], influences=new Set()
  for(let i=0;i<position.count;i++){
    let sum=0
    for(let k=0;k<4;k++) {
      const weight=skinWeight.getComponent(i,k)
      sum+=weight
      if(weight>0) influences.add(skinIndex.getComponent(i,k))
    }
    assert(Math.abs(sum-1)<1e-5 && Math.max(...influences)<36)
    if(position.getY(i)<.145)feet.push(i)
  }
  assert(feet.length>80)
  ride.setHandling(setup(index,member.model))
  const scene=new T.Scene(),bike=new T.Group(),camera=new T.PerspectiveCamera()
  const p=new CharacterController({scene,bike,camera,character,track,manifest,rideAdapter:adapter,
    spawnS:5.5,spawnLateral:5.9,bikeS:7,bikeLateral:7.05})
  const q=new T.Vector3(), actions=new Set(), states=new Set()
  const points=Array.from({length:position.count},()=>new T.Vector3())
  let longestEdgeSq=0
  let maxFloorError=0,peakJump=0,groundFrames=0,frames=0,maxGap=0
  function frame(){
    p.update(1/60)
    const t=p.telemetry
    suit.blend(t.status,t.phase)
    frames++
    // Check for scan bridges between the hands and hips. Correctly separated
    // limbs leave no long triangles across the body during a sprint or roll.
    if(t.status==='foot' && frames%20===0 && frames<310){
      for(let i=0;i<points.length;i++)mesh.getVertexPosition(i,points[i])
      for(let i=0;i<g.index.count;i+=3)for(let j=0;j<3;j++){
        const a=points[g.index.getX(i+j)],b=points[g.index.getX(i+(j+1)%3)]
        longestEdgeSq=Math.max(longestEdgeSq,a.distanceToSquared(b))
      }
    }
    actions.add(t.action);states.add(t.status)
    if(t.onBike || t.status==='mount' || t.status==='dismount') return
    if(!t.grounded){
      peakJump=Math.max(peakJump,p.position.y-track.contact(p.position,t.s).height)
      return
    }
    groundFrames++
    let low=Infinity
    for(const i of feet){
      mesh.getVertexPosition(i,q).applyMatrix4(mesh.matrixWorld)
      const floor=track.contact(q,t.s)
      assert(floor && Number.isFinite(q.y))
      low=Math.min(low,q.y-floor.height)
    }
    // Unlike the running cycle, walking has no aerial phase.
    if(t.action==='Walk_Fwd'&&!p.animation.transitioning)maxGap=Math.max(maxGap,low)
    maxFloorError=Math.max(maxFloorError,-low)
  }
  const step=n=>{for(let i=0;i<n;i++)frame()}
  const tap=k=>{p.input.set(k,true);p.input.set(k,false)}
  const bounds=new T.Box3().setFromObject(p.actor,true)
  const idleHeight=bounds.max.y-bounds.min.y
  assert(Math.abs(idleHeight-member.height)<.05,[member.name,idleHeight])
  step(6); tap('AltLeft');p.input.set('KeyW',true); step(45)
  tap('AltLeft');step(52);p.input.set('ShiftLeft',true);step(40)
  tap('Space');step(33);p.input.clear();step(125)
  tap('KeyR');step(6);tap('KeyF');step(148);assert(p.onBike)
  p.input.set('KeyW',true);step(112);assert(p.telemetry.speed>10)
  p.input.set('KeyA',true);tap('Space');step(13)
  const tapDrift=ride.drift
  assert(tapDrift>.05)
  p.input.set('KeyA',false);p.input.set('KeyD',true);step(13)
  assert(ride.drift<tapDrift)
  p.input.clear();tap('KeyF');step(215);assert(!p.onBike)
  assert(states.has('mount')&&states.has('ride')&&states.has('brake')&&states.has('dismount'))
  for(const name of ['Idle_Breath','Walk_Fwd','Run_Fwd','Sprint_Turbo','Jump_Air_Loop',
    'Jump_Land_Roll','Mount_Bike','Dismount_Bike'])assert(actions.has(name),name)
  assert(peakJump>1)
  assert(maxFloorError<.0002,[member.name,maxFloorError])
  assert(Math.sqrt(longestEdgeSq)<.175,[member.name,longestEdgeSq])
  results.push({id:member.id,model:member.model,suit:suit.material,vertices:position.count,
    feet:feet.length,joints:mesh.skeleton.bones.length,weightedJoints:influences.size,clips:character.animations.length,
    idleHeight,frames,groundFrames,maxFloorErrorMm:maxFloorError*1000,peakJump,
    maxWalkGapMm:maxGap*1000,maxEdgeMm:Math.sqrt(longestEdgeSq)*1000,
    tapDrift,states:[...states],actions:[...actions]})
  p.dispose()
  assert(!p.actor.parent && !bike.parent)
}
console.log(JSON.stringify(results,null,2))
