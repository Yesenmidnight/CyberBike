/**
 * Headless geometry regression adapted from character_locomotion/web_module/verify.mjs.
 * Test the integrated 12-strip deck, real P1 skin and motions, and M2 drivetrain.
 * No renderer or texture loads. Actual vehicle appearance is tested in Playwright.
 * From web_race, after npm run setup, run node src/locomotion/verify.mjs.
 */
import {createRequire} from 'node:module'
import {publishedCharacter} from './readCharacter.mjs'
import {fileURLToPath} from 'node:url'
import {readFileSync} from 'node:fs'
const bytes = name => readFileSync(new URL('../../public/assets/'+name,import.meta.url))
import assert from 'node:assert/strict'

const root = fileURLToPath(new URL('.',import.meta.url))
const require = createRequire(new URL('../../review/package.json',import.meta.url))
const {buildSync} = require('esbuild')
const bundle = buildSync({
  stdin:{contents:"export * from './index.ts'; export * from './rideAdapter.ts'; export { Track } from '../track.ts'; export { ROAD_STRIPS } from '../tyreSupport.ts'; export * as T from 'three'",resolveDir:root},
  nodePaths:[fileURLToPath(new URL('../../review/node_modules/',import.meta.url))],
  bundle:true,write:false,format:'cjs',platform:'node',target:'node20'
})
const mod = {exports:{}}
new Function('module','exports',bundle.outputFiles[0].text)(mod,mod.exports)
const {TrackSurface, CharacterController, roamingVehicle, Track, ROAD_STRIPS, T} = mod.exports
const spline = JSON.parse(bytes('track_spline.json'))
const buf = bytes('track_edges.f32')
const track = new TrackSurface(spline,new Float32Array(buf.buffer,buf.byteOffset,buf.byteLength/4),ROAD_STRIPS)
const manifest = JSON.parse(bytes('character/character_manifest.json'))
const accesses = []
globalThis.localStorage = {getItem:key=>accesses.push(key), setItem:key=>accesses.push(key)}
const {ride,adapter} = roamingVehicle(new Track(spline,track.edges))
const character = await publishedCharacter(T,bytes,manifest)
const bike = new T.Group(), scene = new T.Scene(), camera = new T.PerspectiveCamera()
const p = new CharacterController({scene,track,bike,camera,character,manifest,rideAdapter:adapter})
// Pure CPU per guard evaluation, excluding vertex-by-vertex validation below.
const apply = p.soles.apply.bind(p.soles), costs = []
p.soles.apply = (...args) => {
  const t = performance.now()
  apply(...args)
  if (args[0]) costs.push(performance.now()-t)
}
let steps = 0
const advance = seconds => {
  for (let i=0;i<Math.round(seconds*60);i++) { p.update(1/60); steps++ }
}
const key = (code,on=true) => p.input.set(code,on)
const tap = code => { key(code); key(code,false) }
const expect = name => assert.equal(p.telemetry.action,name,'Unexpected state '+JSON.stringify(p.telemetry))
const near = (a,b,eps=1e-4) => assert(Math.abs(a-b)<eps, a+' != '+b+' ± '+eps)
const overlap = [], lengths = {}
let maxContactError = 0, edgeTests = 0, faces = 0
for (let i=0;i<spline.samples.length;i++) {
  const s = (i+.37)*spline.step, f = track.sample(s)
  // Independently reconstruct the exact Float32 road triangles from the two edges.
  const pointAt = (row,col) => {
    const j = row % spline.samples.length*6
    const p = new T.Vector3()
    for(let a=0;a<3;a++) p.setComponent(a,Math.fround(track.edges[j+a]+
      col/ROAD_STRIPS*(track.edges[j+a+3]-track.edges[j+a])))
    return p
  }
  for (let c=0;c<ROAD_STRIPS;c++) {
    const a=pointAt(i,c),b=pointAt(i,c+1),d=pointAt(i+1,c),e=pointAt(i+1,c+1)
    for (const tri of [[a,b,d],[b,e,d]]) {
      const point = new T.Vector3()
      tri.forEach((v,n)=>point.addScaledVector(v,[.21,.51,.28][n]))
      const h = track.contact(point,s)
      assert(h)
      maxContactError = Math.max(maxContactError,Math.abs(h.height-point.y))
      faces++
    }
  }
  for (const x of [-f.leftWidth+.05,0,f.rightWidth-.05]) {
    const point = f.p.clone().addScaledVector(f.right,x), h = track.contact(point,s-.5)
    assert(h,'Missing road '+s)
    near(h.s,s,.06); near(h.lateral,x,.04); near(h.normal.length(),1)
    edgeTests++
  }
  for (const x of [-f.leftWidth-.05,f.rightWidth+.05]) {
    assert(!track.contact(f.p.clone().addScaledVector(f.right,x),s),'Hit outside strip '+s)
    edgeTests++
  }
}
for (const [lower,upper] of [[891,2239],[1014,2077],[1263,1741]]) {
  const sl = lower*track.step, su = upper*track.step
  const pos = track.point(sl,0), lo = track.contact(pos,sl), hi = track.contact(pos,su)
  assert(hi && lo && hi.height-lo.height > 30)
  assert.equal(track.crossedBelow(pos.clone().setY(hi.height-1),hi.height-.1,su),null)
  const caught = track.crossedBelow(pos.clone().setY(lo.height-.01),lo.height+.01,su)
  assert(caught); near(caught.height,lo.height)
  for (const s of [sl,su]) {
    p.teleport(s-4)
    key('KeyW'); key('ShiftLeft'); advance(.33)
    tap('Space')
    for (let i=0;i<90;i++) {
      advance(1/60)
      assert(Math.abs(p.telemetry.s-s)<18)
      const hit = track.contact(p.position,s)
      assert(hit && Math.abs(hit.height-p.position.y) < 2)
    }
  }
  overlap.push(Number((hi.height-lo.height).toFixed(4)))
}
assert(maxContactError<1e-7)
p.teleport(track.length-.7)
key('KeyW');advance(.85)
assert(p.telemetry.s>track.length)
for (const [name,codes] of Object.entries({
  Walk_Fwd:['AltLeft','KeyW'],Walk_Back:['KeyS'],Strafe_Left:['KeyA'],Strafe_Right:['KeyD'],
  Run_Fwd:['KeyW'],Sprint_Turbo:['KeyW','ShiftLeft']
})) {
  p.teleport(90); p.input.walk = false
  for (const code of codes) key(code)
  advance(.52); expect(name)
  const position = p.position.clone(), spec = manifest.clips[name], phase = p.telemetry.phase
  const events = []
  p.fx.contact = e=>events.push(e.side)
  advance(spec.duration)
  near(position.distanceTo(p.position),spec.cycleMeters,.003)
  near(p.telemetry.phase,phase)
  assert.deepEqual(events.sort(),['L','R'])
  lengths[name] = +position.distanceTo(p.position).toFixed(5)
}
p.input.clear();advance(.15);expect('Run_Stop_Skid');advance(1.2);expect('Idle_Breath')
p.teleport(90)
advance(6.12); expect('Idle_LookAround');tap('KeyQ');advance(.13);expect('Turn_Left_90')
advance(1); near(p.telemetry.yaw,Math.PI/2);tap('KeyE');advance(1.2);near(p.telemetry.yaw,0)
p.teleport(0);tap('Space');advance(.12);expect('Jump_Start')
advance(.4);expect('Jump_Air_Loop');assert(p.position.y>6.5)
advance(.52);expect('Jump_Land_Soft')
p.teleport(0);tap('Space');advance(.89);tap('Space');advance(.22);expect('Jump_Start')
p.teleport(0);key('KeyW');key('ShiftLeft');advance(.6);tap('Space');advance(1.1)
expect('Jump_Land_Roll');advance(1.25);expect('Sprint_Turbo')
p.teleport(1,8.5);key('KeyD');advance(.25)
assert(!p.telemetry.grounded);tap('Space');advance(.07);assert(p.telemetry.vy>2)
p.teleport(1,8.5);key('KeyD');advance(.75);assert(!p.telemetry.grounded && p.position.y<5)
p.recall(); assert(p.telemetry.canMount);tap('KeyF');advance(.9);expect('Mount_Bike')
advance(2); assert(p.onBike)
const parked = p.telemetry.bikeS
key('KeyW'); advance(1.5); assert(p.telemetry.bikeS>parked+8)
const arm=p.camera.armLength
assert(arm>=2.95 && arm<=3.2)
const centreDistance=camera.position.distanceTo(p.position)
assert.equal(ride.speed,p.telemetry.speed)
tap('KeyF');key('KeyW',false);advance(1.3);expect('Dismount_Bike')
advance(2); expect('Idle_Breath');near(p.position.distanceTo(bike.position),
  Math.hypot(...(manifest.mount?.stand ?? [-.63,0,.315])),.01)
p.teleport(1)
const wall = new T.Mesh(new T.BoxGeometry(5,5,.16),new T.MeshBasicMaterial())
wall.position.copy(p.position);wall.position.z+=1.4;wall.position.y+=1
scene.add(wall);wall.updateMatrixWorld()
p.camera.colliders.push(wall)
p.orbit();assert(camera.position.z < wall.position.z-.08)
const mesh = character.mesh, pos = mesh.geometry.attributes.position
const feet = [], point = new T.Vector3()
for (let i=0;i<pos.count;i++) if (pos.getY(i)<=.145) feet.push(i)
const stations = [108,218,575,580,658,821,1130,1220,1350,1455]
let maxPenetration=0, soleFrames=0
for (const station of stations) {
  p.teleport(station)
  for (const controls of [['KeyW'],['KeyS'],['KeyW'],['KeyW','ShiftLeft'],['KeyA'],['KeyD'],[]]) {
    p.input.clear()
    p.input.walk = controls.length===1 && controls.includes('KeyW')
    for (const code of controls) key(code)
    for (let k=0;k<28;k++) {
      advance(1/60)
      const s = p.telemetry.s
      for (const id of feet) {
        mesh.getVertexPosition(id,point).applyMatrix4(mesh.matrixWorld)
        const floor = track.contact(point,s)
        assert(floor)
        maxPenetration = Math.max(maxPenetration,floor.height-point.y)
      }
      soleFrames++
    }
  }
}
assert(soleFrames && maxPenetration===0)
p.dispose()
assert(!p.actor.parent && !bike.parent)
assert.deepEqual(accesses,[])
costs.sort((a,b)=>a-b)
console.log(JSON.stringify({
  sha256:manifest.sha256,roadSamples:spline.samples.length,edgeTests,faces,overpassDrops:overlap,
  maxTriangleDeltaMm:+(maxContactError*1000).toExponential(3),cycleMeters:lengths,
  simulatedFrames:steps,stations,soleFrames,footVertices:feet.length,
  maxPenetrationMm:maxPenetration*1000,peakCorrectionMm:p.soles.peakCorrection*1000,
  skinEvaluations:p.soles.evaluations,mountedRadius:arm,centreDistance,mountRideDismount:true,
  soleGuardMeanMs:costs.reduce((a,b)=>a+b,0)/costs.length,soleGuardP95Ms:costs[Math.floor(costs.length*.95)],
  skid:true,buffer:true,coyote:true,collision:true,storageAccesses:accesses
},null,2))
