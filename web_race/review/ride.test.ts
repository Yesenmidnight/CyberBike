import { strict as assert } from 'node:assert'
import { registerHooks } from 'node:module'
import { readFileSync, existsSync } from 'node:fs'
import { presets, Ride, type Controls, type Handling } from '../src/ride'

// Dependencies live only in review/. Resolve the real Track using the same Three build as Vite.
const three = import.meta.resolve('three')
registerHooks({
  resolve(id, context, next) {
    return id === 'three' ? { url: three, shortCircuit: true } : next(id, context)
  }
})
const { Track } = await import('../src/track')
const base = new URL('../public/assets/', import.meta.url)
const edges = readFileSync(new URL('track_edges.f32', base))
const track = new Track(JSON.parse(readFileSync(new URL('track_spline.json', base), 'utf8')),
  new Float32Array(edges.buffer, edges.byteOffset, edges.length / 4))
let ride = new Ride(track)
const idle: Controls = { gas: false, brake: false, turn: 0, drift: false, boost: false, cruise: false }
const cruise = { ...idle, cruise: true }
const gas = { ...idle, gas: true }

const frameChecks = () => {
  const f = track.sample(ride.s)
  assert.ok(ride.s >= 0 && ride.s < track.length)
  assert.ok(ride.lateral >= -f.leftWidth + 0.9 && ride.lateral <= f.rightWidth - 0.9)
  assert.ok(Math.abs(ride.lean) <= 32 * Math.PI / 180 && Math.abs(ride.steer) <= 23 * Math.PI / 180)
  assert.ok(ride.nitro >= 0 && ride.nitro <= 1 && ride.speed >= 0)
  assert.ok(ride.rpm >= 0 && ride.rpm <= 1 && 1 <= ride.gear && ride.gear <= 6)
}

for (const c of track.corners) {
  ride.reset(c.start - 89.99)
  const g = ride.guide()
  assert.ok(g && g.meters === 90 && g.direction === Math.sign(c.turn) && g.speed === Math.round(track.sample(c.apex).kmh),
    c.id + ' ' + JSON.stringify(g))
}

ride.reset()
ride.step(1, idle)
assert.equal(ride.lapTime, 0)
ride.step(3, gas)
assert.ok(ride.speed > 19 && ride.gear >= 2)
const beforeCoast = ride.speed
ride.step(0.3, idle)
assert.ok(ride.speed < beforeCoast && ride.speed > beforeCoast - 2)
ride.step(0.8, { ...gas, turn: -1 })
assert.ok(ride.lateral < -1 && ride.lean < 0)
const beforeBoost = ride.nitro
ride.step(0.5, { ...gas, boost: true, turn: 1 })
assert.ok(ride.nitro < beforeBoost && ride.boosting && ride.speed > beforeCoast)
ride.step(4, { ...idle, brake: true })
assert.equal(ride.speed, 0)
ride.reset()
assert.equal(ride.s + ride.speed + ride.lateral + ride.lapTime + ride.distance, 0)
for (const id of ['H1','Cloud','H2']) {
  const c = track.corners.find(t => t.id === id)!
  ride.reset(c.apex - 4)
  ride.speed = track.sample(c.apex).kmh / 3.6
  const n = ride.nitro, dir = Math.sign(c.turn)
  ride.step(0.65, { ...gas, drift: true, turn: dir })
  assert.ok(ride.drift > 0.9 && ride.nitro > n && ride.yaw * dir > 0.28 && ride.steer * dir < 0)
  frameChecks()
  console.log(id, 'drift / counter-steer', (ride.yaw * 180 / Math.PI).toFixed(1), (ride.steer * 180 / Math.PI).toFixed(1))
}

for (const side of [-1,1]) {
  ride.reset()
  ride.speed = 25
  for (let i=0; i<240 && ride.impact === 0; i++) {
    ride.step(1/60, { ...gas, turn: side })
    frameChecks()
  }
  assert.ok(ride.impact > 0 && ride.impactSide === side)
  const edge = ride.lateral
  // Continue scraping for a moment, then release. One continuous contact
  // costs speed only once and must not redirect the bike across the lanes.
  ride.step(.22, { ...gas, turn:side })
  ride.step(.5, gas)
  assert.equal(ride.railHits,1)
  assert.ok(Math.abs(ride.lateral-edge)<.03 && ride.speed>5)
  ride.step(.35, { ...gas, turn:-side })
  assert.ok((edge-ride.lateral)*side>.7,'must be able to steer off the rail immediately')
}

const manual=new Ride(track,null)
manual.setHandling(presets.M2)
manual.speed=100/3.6
manual.step(.3,{...gas,turn:1})
assert.ok(manual.lateral>.8,'prompt response on a straight')
const atRelease=manual.lateral
manual.step(.6,gas)
assert.ok(manual.lateral-atRelease<1.15 && Math.abs(manual.lateralSpeed)<.05)
manual.reset()
manual.speed=187/3.6
manual.step(.1,{...gas,brake:true})
assert.ok(manual.brakePressure>.9)
manual.step(1.75,{...idle,brake:true})
assert.equal(manual.speed,0)
assert.ok(manual.distance<47,'stop within the available approach to H1')
for(const c of track.corners){
  manual.reset(c.start)
  manual.speed=presets.M2.topSpeedKmh/3.6
  const steering={...gas,turn:Math.sign(c.turn)}
  const hairpin=c.id.startsWith('H')
  // Even a single input tick can initiate a slide with the direction held.
  manual.step(1/120,{...steering,drift:hairpin})
  manual.step(.18,steering)
  if(hairpin)assert.ok(manual.drift>.85 && Math.abs(manual.slip)>.25)
  for(let i=0;i<600&&manual.s<c.end;i++)manual.step(1/60,steering)
  assert.ok(manual.s>=c.end && !manual.railHits,c.id+' manual full-throttle turn')
}

const configs: {id: string, handling?: Handling}[] = [{id:'fallback'}]
const manifest = new URL('vehicles/vehicles_manifest.json', base)
if (existsSync(manifest)) configs.push(...JSON.parse(readFileSync(manifest, 'utf8')).vehicles)
else configs.push(...Object.keys(presets).map(id=>({id})))

let cruiseTime = 0
for (const { id, handling } of configs) {
  ride = new Ride(track)
  ride.setHandling(handling ?? presets[id])
  const passed = new Set<number>()
  let maxOffset = 0, hits = 0
  const dt = 1/60
  for (let i=0; i < 60*240 && ride.lap < 3; i++) {
    const f = track.sample(ride.s)
    ride.step(dt, cruise)
    const next = track.sample(ride.s)
    assert.ok(f.p.distanceTo(next.p) < 1.5, 'position discontinuity')
    assert.ok(Math.abs(f.p.y - next.p.y) < 0.2, 'height discontinuity')
    frameChecks()
    passed.add(ride.sector)
    maxOffset = Math.max(maxOffset, Math.abs(ride.lateral))
    if (ride.impact > 0) hits++
  }
  console.log(id,'cruise laps',ride.lap-1,'sectors',passed.size,'best',ride.best.toFixed(3),'max offset',maxOffset.toFixed(3),'contact frames',hits)
  assert.ok(ride.lap === 3 && ride.lastLap > 0 && ride.best > 0 && passed.size === 4)
  assert.equal(hits, 0)
  if (id === 'fallback') cruiseTime = ride.best
  assert.ok(ride.sectorTimes.every(sec=>sec>0))
  ride.step(3,cruise)
  ride.step(.9,{...idle,brake:true})
  assert.ok(Number.isFinite(ride.delta)&&ride.delta>0,'live sector difference should follow a slower line')
}
ride.setHandling()
ride.reset()
let wallHits = 0
for (let i=0; i<60*140 && ride.lap < 2; i++) {
  const impact = ride.impact
  ride.step(1/60, gas)
  if (ride.impact > impact) wallHits++
  frameChecks()
}
assert.equal(ride.lap,2)
assert.ok(wallHits > 0 && ride.lastLap > cruiseTime)
console.log('Full throttle without steering', ride.lastLap.toFixed(3), 'wall impacts', wallHits)

// Starting near the finish for a review cannot set a bogus PB.
ride.reset(track.length - 0.5)
const saved = ride.best
ride.speed = 30
ride.step(0.1, cruise)
assert.ok(ride.s < 3 && ride.lap === 1 && ride.best === saved && ride.lastLap === 0)

// At the same speed and radius the Cloud banking should reduce the load on the tires.
const flat = Object.create(track)
flat.sample = (s: number) => ({ ...track.sample(s), bankDeg: 0 })
const flatRide = new Ride(flat)
for (const r of [flatRide, ride]) {
  r.reset(track.events.Cloud)
  r.speed = 25.5
  r.step(0.32, cruise)
}
assert.ok(flatRide.lean > ride.lean && ride.lean > 0)
console.log('Full throttle turns, wall slide, lane changes, braking, drift taps, shift, times, guides and nitro passed.')

// A change of lane on a straight consumes distance. Without a drift, the
// resulting direction must match the bike, including during a fast reversal.
const motion=new Ride(track)
motion.setHandling(presets.M2)
motion.speed=26
let maxYaw=0,maxErr=0
for(let i=0;i<225;i++){
  const s=motion.s,l=motion.lateral,d=motion.distance
  motion.step(1/120,{...gas,turn:i<72?1:i<163?-1:0})
  const ds=motion.s-s,dl=motion.lateral-l
  assert.ok(Math.abs(Math.hypot(ds,dl)-(motion.distance-d))<.00001)
  maxYaw=Math.max(maxYaw,Math.abs(motion.yaw))
  maxErr=Math.max(maxErr,Math.abs(Math.atan2(dl,ds)-motion.yaw))
}
assert.ok(maxYaw>.12 && maxErr<.00001)
const normal=new Ride(track),empty=new Ride(track)
normal.nitro=empty.nitro=0
for(let i=0;i<60*32;i++){
  normal.step(1/60,cruise)
  empty.step(1/60,{...cruise,boost:true})
  assert.equal(empty.s,normal.s)
  assert.equal(empty.lateral,normal.lateral)
}
console.log('Rolling direction, travel conservation and exhausted boost passed.')


// Integrated standings, including a start delay, multiple laps and post-flag coasting.
registerHooks({
  resolve(id,context,next){
    return id.startsWith('three/addons/') ? {url:new URL('../examples/jsm/'+id.slice(13),three).href,shortCircuit:true}:next(id,context)
  }
})
const {RaceField}=await import('../src/rivals')
const {Timing,clock,crossing}=await import('../src/timing')
const {setup,roster}=await import('../src/roster')
assert.equal(clock(59.9998),'01:00.000')
assert.equal(crossing(1,5,4,10,.5),10.375)
assert.equal(crossing(4,5,4,10,.5),null)
for(const [laps,count] of [[1,6],[2,3],[3,0]]){
  const r=new Ride(track,null)
  r.setHandling(setup(4,'M1'))
  const field=new RaceField(track)
  field.reset(r,count)
  const ids=[1,2,3,0,5,6].slice(0,count)
  const t=new Timing(r,field,laps,4,'M1',ids,false)
  const step=1/120
  r.startClock();field.start()
  for(let i=0;i<120*300&&!t.done;i++){
    r.step(step,i<75?idle:cruise);field.step(step,r);t.step(step)
    if(i===65&&count)assert.ok(field.drivers[0].total>23.6&&r.s===0)
  }
  assert.ok(t.done&&t.me.seconds!>75*laps)
  assert.equal(t.lapTimes.length,laps)
  assert.equal(t.ranking.length,count+1)
  assert.ok(Math.abs(t.me.seconds!-t.lapTimes.reduce((a,b)=>a+b,0))<1e-6)
  for(let i=0;i<laps;i++){
    assert.equal(t.splits[i].length,4)
    assert.ok(Math.abs(t.splits[i].reduce((a,b)=>a+b,0)-t.lapTimes[i])<1e-6)
  }
  const flag=t.me.seconds,peak=t.me.peak,rank=t.result.place
  r.cruiseLimit=9
  for(let i=0;i<120*20;i++){r.step(step,cruise);field.step(step,r);t.step(step)}
  assert.equal(t.me.seconds,flag)
  assert.equal(t.me.peak,peak)
  assert.equal(t.result.place,rank)
  assert.ok(t.ranking.every(x=>!x.projected&&x.seconds!>0&&x.peak>0))
  assert.equal(new Set(t.ranking.map(x=>roster[x.index].name)).size,count+1)
  console.log(laps,'laps',count+1,'riders | flag',clock(flag!), 'rank',rank, 'all actual times verified')
}

// Reach, side, wind-up, recovery, lap seam and a pass through an empty grid.
const {Combat}=await import('../src/combat')
{
  const r=new Ride(track,null),field=new RaceField(track),combat=new Combat()
  const rivals={field,racerAt:(i:number)=>i+1}
  const tick=(n:number)=>{for(let i=0;i<n;i++)combat.step(1/120,rivals,r)}
  field.reset(r,3)
  const [far,near]=field.drivers
  far.total=track.length-.4;far.lateral=2.08
  near.total=1.60;near.lateral=-1.5
  tick(1)
  assert.equal(combat.left,null)
  assert.ok(combat.right?.kick&&!combat.right.punch&&Math.abs(combat.right.gap+.4)<1e-5)
  assert.ok(combat.start(1,'punch'))
  tick(51)
  assert.equal(combat.pose,null)
  assert.equal(combat.hits,0)
  assert.ok(!combat.start(-1,'kick'),'recovery applies to both sides')
  tick(25)
  assert.ok(combat.start(-1,'kick'))
  tick(120)
  assert.equal(combat.hits,0,'cannot hit a bike on the other side')
  near.total=.1;near.lateral=1.65
  assert.ok(combat.start(1,'kick'))
  tick(18)
  assert.equal(combat.hits,0,'wind-up does not connect')
  near.total=2.8 // The nearest rider leaves before extension.
  tick(10)
  assert.equal(combat.lastHit?.racer,1)
  assert.ok(combat.lastHit?.lateral===2.08&&Math.abs(combat.lastHit.gap+.4)<1e-5)
  assert.equal(far.lateral,2.08,'impact must not snap lateral position')
  assert.ok(far.stagger>0&&far.sideSpeed>0)
  near.total=.1
  tick(60)
  assert.equal(combat.hits,1,'one strike cannot hit a second target')
  assert.equal(near.stagger,0)
  combat.reset()
  field.reset(r,0)
  assert.equal(combat.lastHit,null)
  assert.equal(far.stagger,0)
  assert.ok(combat.start(-1,'punch'))
  tick(90)
  assert.ok(!combat.pose&&!combat.left&&!combat.right&&!combat.hits)
}

// A real launch on every playable bike. No target placement or lane changes.
for(const [player,pilot] of roster.entries())for(const model of player?[pilot.model]:['M2','M6','M1']){
  const r=new Ride(track,null),field=new RaceField(track),combat=new Combat()
  r.setHandling(setup(player,model))
  field.reset(r,6);field.start()
  const rivals={field,racerAt:(i:number)=>i+1===player?0:i+1}
  const events:number[]=[]
  let move=0
  for(let i=0;i<6*120;i++){
    r.step(1/120,gas);field.step(1/120,r,true)
    const before=combat.hits
    combat.step(1/120,rivals,r)
    if(combat.hits>before)events.push(combat.lastHit!.racer)
    if(move===0&&combat.left?.punch&&combat.start(-1,'punch'))move++
    if(move===1&&combat.right&&combat.start(1,'kick'))move++
  }
  assert.deepEqual(events,[rivals.racerAt(3),rivals.racerAt(2)],pilot.id+' '+model)
  assert.equal(field.collisions,0,'a clean strike is not a chassis collision')
  assert.ok(field.drivers.every(d=>d.stagger===0&&d.lateral>=d.lo&&d.lateral<=d.hi))
}
console.log('Side strikes, reach, cooldown, lap wrap, P1 substitute and nine real launches passed.')
