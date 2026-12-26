import * as T from 'three'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { makeGLTFLoader } from './bikeLoader'
import { assetBase, type Frame, type Track } from './track'
import { TyreSupport } from './tyreSupport'
import type { Ride } from './ride'
import { roster } from './roster'

const { clamp, damp, lerp, smoothstep } = T.MathUtils
const rad = Math.PI / 180, maxLean = 28 * rad
type Team = {id:string; name:string; bike:string; file:string; color:string; glow:string}
type Traffic = {total:number; lateral:number; speed:number; sideSpeed:number; lean:number; yaw:number}

const profiles = [
  // Standing order is independent of the manifest's file order.
  {slot:4, pace:.987, launch:8.3, turn:10.6, lane:-.82, sight:.25, roll:.71},
  {slot:2, pace:.938, launch:8.1, turn:10.5, lane:-1.7, sight:.24, roll:.70},
  {slot:1, pace:.934, launch:7.9, turn:10.8, lane:1.55, sight:.08, roll:.78},
  {slot:0, pace:.925, launch:8.2, turn:14.5, lane:-2.6, sight:.20, roll:.76},
  {slot:3, pace:.925, launch:8.4, turn:11.5, lane:2.6, sight:.22, roll:.73},
  {slot:5, pace:.999, launch:8.4, turn:13.5, lane:.82, sight:.16, roll:.86}
]
const grid = [4.2, 7.1, 12.3, 16.2, 23.6, 29.4]
const signed = (s:number, length:number) => s - Math.round(s/length)*length
const bell = (d:number) => Math.exp(-d*d)
const clearance = (a:Traffic,b:Traffic) =>
  1.35+Math.abs(a.lean-b.lean)*.94+1.18*(Math.abs(Math.sin(a.yaw))+Math.abs(Math.sin(b.yaw)))

class Driver {
  total=0; lateral=0; speed=0; sideSpeed=0; yaw=0; lean=0; travel=0
  passing=0; lane=0; brake=0; flash=0; jet=0; cooldown=0; scrape=0
  lo=0; hi=0; steer=0
  stagger=0; recoil=0; recovery=0
  readonly profile
  constructor(readonly index:number){this.profile=profiles[index]}
  place(track:Track, start:number, moving:boolean) {
    const slot=this.profile.slot
    this.total=start+grid[slot]
    this.lateral=(slot%2?1:-1)*(2.55-.10*Math.floor(slot/2))
    this.yaw=this.sideSpeed=this.passing=this.travel=this.flash=this.scrape=this.jet=0
    this.stagger=this.recoil=this.recovery=0
    this.lane=this.lateral
    const f=track.sample(this.total)
    this.speed=moving?f.kmh*.945/3.6:0
    this.brake=moving&&Math.abs(f.curvature)>.03?.8:0
    this.cooldown=moving?.4+.21*this.index:3.5+.52*this.index
    this.lean=this.tilt(f,0)
    this.steer=Math.atan(1.841*f.curvature)
    this.bounds(f)
  }
  bounds(f:Frame){
    this.lo=-f.leftWidth+1.22
    this.hi=f.rightWidth-1.22
  }
  strike(side:-1|1,kick:boolean) {
    // Only velocities and control inputs change on contact. Normal tyre,
    // lane and separation constraints still apply throughout the reaction.
    this.recoil=side*(kick?1:.70)
    this.stagger=this.recovery=kick?.68:.46
    this.sideSpeed=clamp(this.sideSpeed*.4+this.recoil*3.6,-4.9,4.9)
    this.flash=.26;this.brake=.45
    this.jet=this.passing=0
    this.cooldown=Math.max(this.cooldown,1.5)
  }
  tilt(f:Frame,side:number){
    const demand=this.speed**2*f.curvature/Math.max(.6,1-f.curvature*this.lateral)
    const angle=Math.atan2(demand-9.81*Math.sin(f.bankDeg*rad)+side*.57,9.81)
    return clamp(angle*this.profile.roll,-maxLean,maxLean)*smoothstep(this.speed,1,8)
  }
}

/** Longitudinal coordinates remain unwrapped for rank. Only physical proximity
 * and track sampling wrap, so bridges and lapped traffic use the right deck. */
export class RaceField {
  readonly drivers=profiles.map((_,i)=>new Driver(i))
  readonly player:Traffic={total:0,lateral:0,speed:0,sideSpeed:0,lean:0,yaw:0}
  private traffic:Traffic[]=[]
  private started=false
  private pursuit=0
  private lastContact=new Float64Array(profiles.length)
  collisions=0
  count=0
  time=0
  position=1
  nearest=-1
  constructor(readonly track:Track){}
  physicalGap(index:number) {
    return signed(this.drivers[index].total-this.player.total,this.track.length)
  }
  start(){this.started=true}
  reset(ride:Ride,count:number) {
    this.count=count
    this.started=ride.speed>0
    this.time=this.collisions=this.pursuit=0
    this.lastContact.fill(-Infinity)
    const p=this.player
    p.total=(ride.lap-1)*this.track.length+ride.s
    p.lateral=ride.lateral;p.speed=ride.speed;p.sideSpeed=ride.lateralSpeed;p.lean=ride.lean;p.yaw=ride.yaw
    this.traffic=[...this.drivers.slice(0,count),p]
    this.drivers.forEach(d=>d.place(this.track,p.total,this.started))
    this.rank()
  }
  private rank(){
    this.position=1;this.nearest=-1
    let best=Infinity
    for(let i=0;i<this.count;i++){
      const gap=this.drivers[i].total-this.player.total
      if(gap>0)this.position++
      if(Math.abs(gap)<best){best=Math.abs(gap);this.nearest=i}
    }
  }
  private line(d:Driver) {
    const p=d.profile, look=d.total+d.speed*(d.index===3?.52:.41)
    let line=p.lane, bend=0
    for(const c of this.track.corners){
      const half=(c.end-c.start)*.5, delta=signed(look-c.apex,this.track.length)
      if(Math.abs(delta)>half+90)continue
      const apex=bell(delta/(half*.69))
      const outer=bell((delta+half+14)/26)+.61*bell((delta-half-9)/24)
      const bite=d.index===2&&c.id.startsWith('H')?3.65:d.index===0?2.9:2.24
      bend+=Math.sign(c.turn)*(apex*bite-outer*1.54)
    }
    line+=bend
    return clamp(line,d.lo+.3,d.hi-.3)
  }
  // Score both passing lanes against present occupancy and short projections.
  // A brief commitment prevents two nearby riders dithering left and right.
  private pass(d:Driver, lead:Traffic, line:number) {
    let score=-Infinity
    for(const sign of [-1,1]) {
      const x=clamp(lead.lateral+sign*3.12,d.lo,d.hi)
      if(Math.abs(x-lead.lateral)<2.64)continue
      let room=6
      for(const car of this.traffic){
        if(car===d||car===lead)continue
        const gap=signed(car.total-d.total,this.track.length)
        const future=gap+(car.speed-d.speed)*.8
        if(Math.min(gap,future)>13 || Math.max(gap,future)<-7)continue
        room=Math.min(room,Math.abs(x-car.lateral),Math.abs(x-car.lateral-car.sideSpeed*.6))
        if(Math.abs(gap)<4.3 && (car.lateral-x)*(car.lateral-d.lateral)<0)room=0
      }
      const merit=room-.22*Math.abs(x-d.lateral)-.1*Math.abs(x-line)
      if(room>2.15&&merit>score) {
        score=merit;d.lane=x;d.passing=1.32
      }
    }
  }
  private advance(d:Driver,dt:number,duels:boolean) {
    const f=this.track.sample(d.total), p=d.profile
    d.bounds(f)
    const ahead=this.track.sample(d.total+d.speed*p.sight)
    const gap=d.total-this.player.total
    // Pace correction operates on target speed only, never on position.
    const elastic=clamp((gap-3)/325,-.115,.13)
    const special=d.index===1&&f.sector==='S4'?.046:
      d.index===3&&f.sector==='S2'?.063:d.index===2&&Math.abs(f.curvature)>.029?.037:0
    const pace=p.pace+special-elastic+.012*Math.sin(.27*this.time+d.index*2.4)
    // Equal cornering load permits a little more speed on the longer outside arc.
    const ref=Math.min(f.kmh,ahead.kmh)/3.6*Math.sqrt(1-f.curvature*d.lateral)
    const fast=Math.abs(f.curvature)<.003&&ahead.kmh>=f.kmh-.2
    d.passing=Math.max(0,d.passing-dt);d.flash=Math.max(0,d.flash-dt)
    d.jet=Math.max(0,d.jet-dt);d.cooldown-=dt
    if(!fast||gap>38)d.jet=0
    if(fast&&d.cooldown<=0&&gap<34&&d.speed>21&&d.speed<ref*1.04){
      d.jet=d.index===4?1.24:d.index===5?1.05:.78
      d.cooldown=d.index===4?4.2:d.index===1&&f.sector==='S4'?5:8.5+d.index*.47
    }
    let target=ref*pace+(d.jet>0?(d.index===5?10.8:4.8):0)
    // A trailing rider can carry extra speed through a bend only after
    // seeing a fast manual turn. Keep the existing acceleration and top speed.
    if(this.pursuit>0 && gap < -10){
      // R1 and R6 also use the speed profile's braking and exit ramps. No
      // bonus remains on a full straight (155 km/h reference speed).
      const leader=d.index===0||d.index===5
      const bend=leader ? 1-smoothstep(ref,28,39) : smoothstep(Math.abs(f.curvature),.002,.012)
      const strength=smoothstep(this.player.speed,28,33)*smoothstep(-gap,10,95)
      target+=ref*(leader?.83:.32)*this.pursuit*bend*strength
    }
    // If the player is well off the reference pace, let the pack regroup
    // gradually. A stopped player can still be passed and eventually lapped.
    if(gap>55)target=lerp(target,Math.min(target,Math.max(6,this.player.speed*.91)),smoothstep(gap,55,105))
    const line=this.line(d)
    let lane=line, lead:Traffic|undefined, aheadGap=16, blocked=false
    for(const car of this.traffic){
      if(car===d)continue
      const ds=signed(car.total-d.total,this.track.length), dx=d.lateral-car.lateral
      // Leave a shoulder-width margin for a close pass on a clear flank.
      // Never cross the player, pull through a teammate or cut off a drift.
      if(car!==this.player && Math.abs(ds)<5.6 && Math.abs(dx)<2.8)blocked=true
      if(car===this.player && duels && !blocked && d.stagger<=0 && Math.abs(ds)<8 &&
        car.speed>6 && Math.abs(dx)>.8 && Math.abs(dx)<4.4 && Math.abs(car.sideSpeed)<3){
        const room=clearance(d,car)+.29+.12*Math.abs(car.sideSpeed)
        const flank=car.lateral+Math.sign(dx)*room
        if(flank>=d.lo && flank<=d.hi) {
          lane=flank;d.passing=0
          continue
        }
      }
      if(ds>0&&ds<aheadGap&&Math.abs(dx)<2.6&&(d.speed>car.speed+.35||ds<5.4&&target>car.speed+.1&&d.speed>8)){
        lead=car;aheadGap=ds
      }
      // Leave space alongside, including a fast player coming up from behind.
      const approaching=ds<0&&ds>-14&&car.speed>d.speed+1
      if((Math.abs(ds)<5.5||approaching)&&Math.abs(dx)<2.75){
        const dir=Math.sign(dx)||(d.profile.lane<0?-1:1)
        const away=car.lateral+dir*2.82
        lane=dir>0?Math.max(lane,away):Math.min(lane,away)
      }
    }
    if(lead){
      if(d.passing<.12)this.pass(d,lead,line)
      const close=Math.abs(d.lateral-lead.lateral)<2.18
      if(close && (!d.passing || aheadGap<7.6))
        target=Math.min(target,Math.max(0,lead.speed+(aheadGap-5.6)*1.48))
    }
    if(d.passing>0)lane=d.lane
    // Stagger the two rear grid launches slightly to open an early duel.
    const launch=duels && this.time<3.8 && p.slot<2 ? p.launch-.86 : p.launch
    let accel=clamp((target-d.speed)*4.2,-(d.index===2?16.5:14.6),launch*(1-.36*(d.speed/49)**2)+(d.jet>0?6.2:0))
    let wobble=0, balance=1
    if(d.stagger>0){
      d.stagger=Math.max(0,d.stagger-dt)
      const strength=d.stagger/d.recovery
      lane=d.lateral+d.recoil*strength
      accel=Math.min(accel,-15*Math.abs(d.recoil)*strength)
      balance=1-strength
      wobble=d.recoil*strength*Math.sin(balance*Math.PI*2.5)*.52
    }
    d.speed=clamp(d.speed+(accel-f.t.y*9.81)*dt,0,d.index===5?55:52)
    if(accel<-2.5)d.brake=.48
    else d.brake=Math.max(0,d.brake-dt)
    if(accel<0)d.jet=0
    const turn=clamp((clamp(lane,d.lo,d.hi)-d.lateral)*p.turn-5.6*d.sideSpeed,-p.turn,p.turn)
    const sideLimit=Math.min(d.index===3?5.9:4.9,d.speed*.24)
    d.sideSpeed=clamp(d.sideSpeed+turn*dt,-sideLimit,sideLimit)
    d.lateral=clamp(d.lateral+d.sideSpeed*dt,d.lo,d.hi)
    const forward=Math.sqrt(Math.max(0,d.speed**2-d.sideSpeed**2))
    d.total+=forward*dt/Math.max(.6,1-f.curvature*d.lateral)
    d.travel+=d.speed*dt
    d.yaw=damp(d.yaw,Math.atan2(d.sideSpeed,Math.max(2,forward)),13,dt)
    const lean=d.tilt(f,turn*balance)+wobble
    d.lean=damp(d.lean,clamp(lean,-maxLean,maxLean),d.stagger>0?14:d.index===3?11:8,dt)
    d.steer=damp(d.steer,Math.atan2(1.841*(d.speed**2*f.curvature+turn),Math.max(65,d.speed**2)),12,dt)
    const scrape=Math.abs(d.lean)>.42&&Math.abs(f.curvature)>.028
    d.scrape=scrape?(d.index===2?1:.54):0
  }
  // Project residual contacts in the local tangent frame. The wider footprint
  // of a yawed bike and relative lean both enlarge the lateral clearance.
  private separate(ride:Ride){
    for(let iteration=0;iteration<16;iteration++){
      let touched=false
      for(let i=0;i<this.count;i++)for(let j=i+1;j<=this.count;j++){
        const a=this.drivers[i], b=this.traffic[j]
        const ds=signed(b.total-a.total,this.track.length)
        if(Math.abs(ds)>5.6)continue
        const dx=b.lateral-a.lateral
        const width=clearance(a,b)*(1-smoothstep(Math.abs(ds),3.64,5.6))
        const overlap=width-Math.abs(dx)
        if(overlap<=.00001)continue
        touched=true
        const dir=Math.sign(dx)||1
        const player=j===this.count, fresh=a.flash<.01, contact=Math.abs(ds)<3.9
        const push=width-dir*dx+.001
        const move=clamp(a.lateral-dir*push*(player?1:.5),a.lo,a.hi)-a.lateral
        a.lateral+=move
        a.sideSpeed-=dir*clamp(.48+dir*(a.sideSpeed-b.sideSpeed),0,2.5)
        if(contact)a.flash=.22
        if(!player){
          const other=this.drivers[j]
          const shift=clamp(other.lateral+move+dir*push,other.lo,other.hi)-other.lateral
          other.lateral+=shift
          a.lateral=clamp(a.lateral+shift-move-dir*push,a.lo,a.hi)
          other.sideSpeed+=dir*.68
          if(contact)other.flash=.22
        }else{
          if(contact){
            // Solver iterations and sustained side-to-side contact belong to
            // one player impact. Two different opponents count independently.
            if(this.time-this.lastContact[i]>.22)this.collisions++
            this.lastContact[i]=this.time
          }
          // If the player squeezes a bike against the rail, return the
          // unabsorbed impulse to the player instead of swapping sides.
          const residual=move+dir*push
          if(Math.abs(residual)>.00001){
            b.lateral+=residual
            ride.lateral+=residual
            if(ride.course*dir<0)ride.course*=-.17
          }
          if(iteration===0&&fresh&&contact){
            ride.course=clamp(ride.course+dir*.42/Math.max(7,ride.speed),-.53,.53)
            ride.speed*=.995
          }
        }
      }
      if(!touched)break
    }
  }
  step(dt:number,ride:Ride,duels=false){
    if(!this.count||!dt)return
    if(!this.started){
      if(!ride.speed)return
      this.started=true
    }
    // Interpolate the actual player sweep at physics rate even during a long frame.
    const p=this.player, start=p.total, end=start+signed(ride.s-start,this.track.length), dx=ride.lateral-p.lateral
    p.speed=ride.speed;p.sideSpeed=ride.lateralSpeed;p.lean=ride.lean;p.yaw=ride.yaw
    let pace=0
    if(ride.manualSteering && ride.speed>28 && !ride.impact){
      const k=this.track.sample(ride.s).curvature
      pace=smoothstep(ride.speed,28,43)*smoothstep(ride.manualSteering*k,.002,.012)
    }
    this.pursuit=ride.speed<=28?0:damp(this.pursuit,pace,pace>this.pursuit?4:.21,dt)
    const n=Math.ceil(dt*90)
    for(let k=1;k<=n;k++){
      p.total=lerp(start,end,k/n);p.lateral+=dx/n
      this.time+=dt/n
      for(let i=0;i<this.count;i++)this.advance(this.drivers[i],dt/n,duels)
      this.separate(ride)
    }
    this.rank()
  }
}


// For each GLB keep its actual hierarchy as the animation rig. Render the
// original indexed surfaces with a rigid matrix per node; no mesh copies in
// the wet mirror, and no per-driver draw for either wheel or the fork.
const AXLE=new T.Vector3(1,0,0), STEER=new T.Vector3(0,.986873,.1615)
const basis=new T.Matrix4(), v=new T.Vector3(), spin=new T.Quaternion()
const roadFrame=new T.Object3D(), support=new TyreSupport()
function tread(pivot:T.Object3D,radius:number){
  const inverse=pivot.matrixWorld.clone().invert()
  const points:number[]=[]
  pivot.traverse(node=>{
    if(!(node instanceof T.Mesh))return
    const local=basis.multiplyMatrices(inverse,node.matrixWorld)
    const attr=node.geometry.attributes.position
    for(let i=0;i<attr.count;i++){
      v.fromBufferAttribute(attr,i).applyMatrix4(local)
      if(Math.hypot(v.y,v.z)>radius*.85)points.push(v.x,v.y,v.z)
    }
  })
  return new Float32Array(points)
}
class Rig {
  readonly glow:T.Color
  readonly marker=new T.Vector3()
  readonly tail=new T.Vector4()
  readonly root=new T.Group()
  readonly patch=new T.Vector3()
  readonly frontTread; readonly rearTread
  readonly fork; readonly front; readonly rear
  readonly lamp; readonly exhaust
  visible=false
  constructor(readonly team:Team,readonly body:T.Group) {
    this.root.add(body)
    this.glow=new T.Color(team.glow)
    const named=(name:string)=>{
      const part=body.getObjectByName(name)
      if(!part)throw Error(team.id+' 缺少 '+name)
      return part
    }
    const pivot=(name:string)=>{
      const node=named(name)
      return {node,rest:node.quaternion.clone(),origin:node.position.clone()}
    }
    this.front=pivot('FrontWheel_Pivot')
    this.rear=pivot('RearWheel_Pivot')
    this.fork=pivot('FrontFork_Pivot')
    this.lamp=named('FX_Taillight')
    this.exhaust=[named('FX_Exhaust_L'),named('FX_Exhaust_R')]
    this.root.updateMatrixWorld(true)
    this.frontTread=tread(this.front.node,.371)
    this.rearTread=tread(this.rear.node,.392)
  }
  pose(d:Driver,f:Frame,track:Track) {
    roadFrame.position.copy(f.p).addScaledVector(f.right,d.lateral)
    roadFrame.quaternion.setFromRotationMatrix(basis.makeBasis(f.right,f.normal,v.copy(f.t).negate()))
    this.root.position.copy(roadFrame.position)
    this.root.quaternion.copy(roadFrame.quaternion)
    this.root.rotateY(-d.yaw).rotateZ(-d.lean)
    this.fork.node.position.copy(this.fork.origin)
    this.rear.node.position.copy(this.rear.origin)
    this.fork.node.quaternion.copy(this.fork.rest).multiply(spin.setFromAxisAngle(STEER,-d.steer))
    this.front.node.quaternion.copy(this.front.rest).multiply(spin.setFromAxisAngle(AXLE,-d.travel/.371))
    this.rear.node.quaternion.copy(this.rear.rest).multiply(spin.setFromAxisAngle(AXLE,-d.travel/.392))
    // Use the same longitudinal ribbon triangles as P1. Bank transitions
    // change pitch off centre, even if the track centreline is horizontal.
    support.prepare(roadFrame,track,d.total)
    const front=support.ground(this.front.node),rear=support.ground(this.rear.node)
    this.root.position.addScaledVector(f.normal,(front+rear)*.5+.094*(1-Math.cos(d.lean)))
    this.root.quaternion.copy(roadFrame.quaternion)
    this.root.rotateY(-d.yaw).rotateX(Math.atan2(front-rear,1.841)).rotateZ(-d.lean)
    support.settle(this.front.node,this.fork.node,this.frontTread,support.front)
    support.settle(this.rear.node,this.rear.node,this.rearTread,support.rear)
    this.patch.copy(support.rear).applyMatrix4(roadFrame.matrixWorld)
    this.root.updateMatrixWorld(true)
    v.setFromMatrixPosition(this.lamp.matrixWorld)
    this.tail.set(v.x,v.y,v.z,d.brake>0?1:0)
    this.marker.copy(this.root.position).addScaledVector(f.normal,1.68)
  }
}

type Surface = T.MeshStandardMaterial
// All six liveries have the same channels and factors. Keep vehicle clearcoat
// and suit ORM separate. UVs stay in their original texels within each tile.
function atlas(inputs:T.Texture[]) {
  const c=document.createElement('canvas')
  c.width=3072;c.height=2048
  const ctx=c.getContext('2d',{alpha:false})!
  inputs.forEach((t,i)=>ctx.drawImage(t.image,i%3*1024,Math.floor(i/3)*1024,1024,1024))
  const out=new T.CanvasTexture(c)
  out.flipY=false
  out.colorSpace=inputs[0].colorSpace
  out.anisotropy=4
  return out
}
const hiddenPose=new T.Matrix4().multiplyScalar(0)
function batch(rigs:Rig[], rider:boolean) {
  const materials:Surface[]=[], parts:T.BufferGeometry[]=[], ends:number[]=[]
  const joints:{slot:number; node:T.Mesh; inverse:T.Matrix4; world:T.Matrix4}[]=[]
  let length=0
  rigs.forEach((rig,i)=>{
    const suit=rig.body.getObjectByName('Rider_Root')
    rig.body.traverse(node=>{
      if(!(node instanceof T.Mesh))return
      let a:T.Object3D|null=node
      while(a&&a!==suit)a=a.parent
      if(Boolean(a)!==rider)return
      const m=node.material as Surface
      if(!m.map||!m.normalMap||!m.roughnessMap||!m.emissiveMap)throw Error('缺少 PBR 贴图 '+node.name)
      materials[i]=m
      const g=node.geometry as T.BufferGeometry
      const b=new T.BufferGeometry()
      const points=g.attributes.position.count
      for(const name of ['position','normal','uv']){
        const attr=g.attributes[name], size=attr.itemSize
        const buf=new T.BufferAttribute(new Float32Array(points*size),size)
        for(let k=0;k<points;k++){
          if(size===3)buf.setXYZ(k,attr.getX(k),attr.getY(k),attr.getZ(k))
          else buf.setXY(k,attr.getX(k),attr.getY(k))
        }
        b.setAttribute(name,buf)
      }
      if(g.index)b.setIndex(g.index)
      else b.setIndex(Array.from({length:points},(_,n)=>n))
      // KHR_mesh_quantization may store a decode scale on the mesh node.
      b.applyMatrix4(node.matrixWorld)
      const uv=b.attributes.uv, coord=new T.Vector2()
      m.map.updateMatrix()
      for(let k=0;k<points;k++){
        coord.set(uv.getX(k),uv.getY(k)).applyMatrix3(m.map.matrix)
        uv.setXY(k,(clamp(coord.x,0,1)+i%3)/3,(clamp(coord.y,0,1)+Math.floor(i/3))/2)
      }
      b.setAttribute('joint',new T.BufferAttribute(new Uint8Array(points).fill(joints.length),1))
      b.setAttribute('team',new T.BufferAttribute(new Uint8Array(points).fill(i),1))
      joints.push({slot:i,node,inverse:node.matrixWorld.clone().invert(),world:new T.Matrix4()})
      parts.push(b);length+=b.index!.count
    })
    if(!materials[i])throw Error(rig.team.id+' 骑手或车体缺失')
    ends.push(length)
  })
  const merged=mergeGeometries(parts)
  if(!merged)throw Error('无法合并对手网格')
  const surface=materials[0].clone()
  surface.map=atlas(materials.map(m=>m.map!))
  surface.normalMap=atlas(materials.map(m=>m.normalMap!))
  surface.roughnessMap=surface.metalnessMap=atlas(materials.map(m=>m.roughnessMap!))
  surface.emissiveMap=atlas(materials.map(m=>m.emissiveMap!))
  if(surface.aoMap)surface.aoMap=surface.roughnessMap
  if(surface instanceof T.MeshPhysicalMaterial){
    if(surface.clearcoatMap)surface.clearcoatMap=surface.roughnessMap
    if(surface.clearcoatRoughnessMap)surface.clearcoatRoughnessMap=surface.roughnessMap
  }
  surface.onBeforeCompile=shader=>{
    shader.uniforms.anchors={value:rigs.map(r=>r.tail)}
    shader.uniforms.joints={value:joints.map(j=>j.world)}
    shader.vertexShader=`
      attribute float joint;
      attribute float team;
      uniform mat4 joints[${joints.length}];
      uniform vec4 anchors[6];
      varying vec4 vLens;
    `+shader.vertexShader.replace('#include <beginnormal_vertex>',`
      mat4 pose = joints[int(joint)];
      // An excluded slot has no normal transform. Clip it before normalizing.
      if (pose[3][3] == 0.) { gl_Position = vec4(2., 2., 2., 1.); return; }
      vec4 lamp = anchors[int(team)];
      vLens = vec4((viewMatrix * vec4(lamp.xyz,1.)).xyz,lamp.w);
      vec3 objectNormal = mat3(pose) * normal;
    `).replace('#include <begin_vertex>','vec3 transformed = (pose * vec4(position,1.)).xyz;')
    if(!rider)shader.fragmentShader='varying vec4 vLens;\n'+shader.fragmentShader.replace('#include <emissivemap_fragment>',`
      #include <emissivemap_fragment>
      float red = totalEmissiveRadiance.r - 1.45 * max(totalEmissiveRadiance.g,totalEmissiveRadiance.b);
      float mask = smoothstep(.04,.45,red) * (1.-smoothstep(.18,.42,length(vLens.xyz+vViewPosition)));
      totalEmissiveRadiance += vec3(1.,.014,.002)*mask*(2.+14.*vLens.w);
    `)
  }
  surface.customProgramCacheKey=()=>'rivals/'+rider+'/'+joints.length
  const mesh=new T.Mesh(merged,surface)
  mesh.name=rider?'Rivals_Riders':'Rivals_Vehicles'
  mesh.frustumCulled=false
  // Review reads the very same joint uniforms consumed by the shader.
  // Ignore slots beyond the submitted index range in a reduced field.
  const maskMatches=(count:number,excluded:number)=>joints.every(j=>
    j.slot>=count || j.world.equals(hiddenPose)===(j.slot===excluded))
  return {mesh,maskMatches,update(count:number,excluded:number) {
    mesh.visible=count>0
    if(!count)return
    merged.setDrawRange(0,ends[count-1])
    for(const j of joints){
      if(j.slot===excluded)j.world.copy(hiddenPose)
      else j.world.multiplyMatrices(j.node.matrixWorld,j.inverse)
    }
  }}
}

// A single premultiplied pass for tyre shade, rain spray, brake bloom,
// exhaust plumes and streaks. Additive light has zero coverage, so the
// amber sparks can share the same draw with the soft contact shadows.
const white=new T.Color(.5,.68,.81), black=new T.Color(0,0,0)
const red=new T.Color(1,.025,.004), fire=new T.Color(1,.29,.035)
const center=new T.Vector3(), axis=new T.Vector3(), across=new T.Vector3(), up=new T.Vector3()
class Wake {
  private pos=new T.BufferAttribute(new Float32Array(256*4*3),3).setUsage(T.DynamicDrawUsage)
  private rgba=new T.BufferAttribute(new Float32Array(256*4*4),4).setUsage(T.DynamicDrawUsage)
  private used=0
  readonly mesh
  constructor() {
    const g=new T.BufferGeometry()
    g.setAttribute('position',this.pos)
    g.setAttribute('tint',this.rgba)
    const indices:number[]=[], uv:number[]=[]
    for(let i=0;i<256*4;i+=4){
      indices.push(i,i+1,i+2,i+2,i+1,i+3)
      uv.push(-1,-1,1,-1,-1,1,1,1)
    }
    g.setAttribute('uv',new T.Float32BufferAttribute(uv,2));g.setIndex(indices)
    const mat=new T.ShaderMaterial({
      transparent:true,depthWrite:false,premultipliedAlpha:true,side:T.DoubleSide,
      vertexShader:`
        attribute vec4 tint; varying vec4 shade; varying vec2 spot;
        void main() {
          shade=tint;spot=uv;
          gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
        }`,
      fragmentShader:`
        varying vec4 shade; varying vec2 spot;
        void main() {
          float w=max(0.,1.-dot(spot,spot));
          gl_FragColor=shade*w*w;
        }`
    })
    mat.forceSinglePass=true
    this.mesh=new T.Mesh(g,mat)
    this.mesh.frustumCulled=false
    this.mesh.renderOrder=3
    this.mesh.name='Rivals_Spray'
  }
  private spot(x:T.Vector3,w:number,y:T.Vector3,h:number,c:T.Color,power:number,alpha=0){
    const start=this.used++*4
    for(let n=0;n<4;n++){
      const dx=n%2?w:-w,dy=n<2?-h:h
      this.pos.setXYZ(start+n,center.x+dx*x.x+dy*y.x,center.y+dx*x.y+dy*y.y,center.z+dx*x.z+dy*y.z)
      this.rgba.setXYZW(start+n,c.r*power,c.g*power,c.b*power,alpha)
    }
  }
  add(rig:Rig,d:Driver,f:Frame,t:number){
    const p=rig.root.position,q=rig.root.quaternion, x=f.right,z=f.t
    axis.set(0,0,1).applyQuaternion(q)
    across.set(1,0,0).applyQuaternion(q)
    up.set(0,1,0).applyQuaternion(q)
    center.copy(p).addScaledVector(f.normal,.013)
    this.spot(x,.59,z,1.84,black,0,.66)
    center.addScaledVector(z,-.84)
    this.spot(x,.52,z,.98,rig.glow,.22)
    center.setFromMatrixPosition(rig.lamp.matrixWorld).addScaledVector(axis,.047)
    this.spot(across,.24,up,.041,red,d.brake?15:3.8)
    this.spot(across,d.brake?.47:.32,up,d.brake?.25:.135,red,d.brake?1.4:.33)
    if(d.jet>0)for(const nozzle of rig.exhaust){
      const len=.59+.09*Math.sin(t*51+d.index)
      center.setFromMatrixPosition(nozzle.matrixWorld).addScaledVector(axis,len*.73)
      for(const dir of [up,across])this.spot(dir,.094,axis,len,rig.glow,2.6)
      center.addScaledVector(axis,-.14)
      this.spot(up,.043,axis,.41,white,5)
    }
    if(d.speed>5)for(let n=0;n<10;n++){
      const k=n*4.829+d.index, age=(k+t*3.7)%1
      center.copy(rig.patch).addScaledVector(z,-age*d.speed*.26)
        .addScaledVector(x,Math.sin(k)*(.08+age*.36)).addScaledVector(f.normal,.06+age*.36)
      this.spot(x,.13+.42*age,f.normal,.1+.32*age,white,.007,.061*(1-age))
    }
    const strength=d.flash>0?1:d.scrape
    if(strength>0)for(let n=0;n<13*strength;n++){
      const k=d.index*73+n*3.83, age=(k+t*5.8)%1
      center.copy(p).addScaledVector(z,-.72-age*(1.65+Math.cos(k)*.68))
        .addScaledVector(x,Math.sign(d.lean)*.34+Math.sin(k)*age*.52)
        .addScaledVector(f.normal,.055+age*(1-age)*(.54+.43*Math.sin(k)))
      this.spot(f.normal,.016,z,.10+.13*age,fire,5.8*(1-age))
    }
  }
  finish(){
    this.mesh.geometry.setDrawRange(0,this.used*6)
    this.mesh.visible=this.used>0
    this.pos.needsUpdate=this.rgba.needsUpdate=true
    this.used=0
  }
}


const $=(id:string)=>document.getElementById(id)!
const svgNS='http://www.w3.org/2000/svg'
function marker(team:Team){
  const dot=document.createElementNS(svgNS,'g')
  dot.dataset.id=team.id
  for(const r of [15,9]){
    const point=document.createElementNS(svgNS,'circle')
    point.setAttribute('r',String(r));point.setAttribute('fill',team.color)
    point.setAttribute('opacity',r===15?'.31':'1')
    if(r===9){point.setAttribute('stroke','#061422');point.setAttribute('stroke-width','3')}
    dot.append(point)
  }
  $('marker').before(dot)
  const tag=document.createElement('span')
  tag.className='rival-name'
  tag.style.cssText='position:absolute;top:0;left:0;font:800 12px/19px "Noto Sans SC",sans-serif;letter-spacing:.13em;background:#061422bb;padding:0 6px 0 7px;border-left:2px solid '+team.color+';box-shadow:0 1px 5px #02071133;white-space:nowrap;'
  tag.textContent=team.name
  tag.hidden=true
  dot.style.display='none'
  $('hud').append(tag)
  return {tag,dot}
}

// Fallback offsets for the rare case of a marker trapped between two others.
const spread: {x:number;z:number}[]=[{x:0,z:0}]
for(let r=3;r<=60;r+=3)for(let k=0;k<24;k++){
  const a=(k+r*.27)*Math.PI/12
  spread.push({x:r*Math.cos(a),z:r*Math.sin(a)})
}

class RaceHUD {
  private plates
  private showTags=true
  private rank=document.createElement('div')
  private pos=document.createElement('strong')
  private nearby=document.createElement('span')
  private xmin;private zmin
  private drawn:{x:number;y:number}[]=[]
  private dots:{x:number;z:number}[]=[]
  constructor(private rigs:Rig[],private field:RaceField,private clean:boolean){
    const t=field.track
    this.xmin=Math.min(...t.samples.map(s=>s.p[0]))
    this.zmin=Math.min(...t.samples.map(s=>s.p[2]))
    this.plates=rigs.map(r=>marker(r.team))
    $('map').style.overflow='visible'
    this.rank.id='race-pos'
    this.rank.style.cssText='margin-top:10px;display:flex;align-items:center;gap:12px;font-size:13px;letter-spacing:.08em'
    this.pos.style.cssText='color:var(--aqua);font-size:15px;transform:skew(-7deg);font-weight:600'
    this.nearby.style.cssText='border-left:1px solid #b8ced477;padding-left:12px;font-size:12px;color:#dce6eb'
    this.rank.append(this.pos,this.nearby)
    $('guide').before(this.rank)
    const menu=(id:string,name:string,onClick:()=>void)=>{
      const button=document.createElement('button'), value=document.createElement('b')
      button.id=id;button.append(name,value)
      button.onclick=onClick
      $('restart').before(button)
      return value
    }
    const tags=menu('rivals-labels','车手名牌',()=>{
      this.showTags=!this.showTags;tags.textContent=this.showTags?'开':'关'
    })
    tags.textContent='开'
  }
  refresh(){
    this.plates.forEach(({tag,dot},i)=>{
      const team=this.rigs[i].team
      dot.dataset.id=team.id
      for(const circle of dot.children)circle.setAttribute('fill',team.color)
      tag.textContent=team.name
      tag.style.borderLeftColor=team.color
    })
  }
  update(camera:T.PerspectiveCamera,showUI:boolean){
    const {count,drivers,position,player,nearest}=this.field
    const hide=!count||this.clean||!showUI
    if(hide&&this.rank.hidden)return
    this.rank.hidden=hide
    if(this.rank.hidden){
      for(const {tag,dot} of this.plates){
        tag.hidden=true
        dot.style.display='none'
      }
      return
    }
    if(nearest!==-1){
      const gap=drivers[nearest].total-player.total
      const pos='POS '+position+' / '+(count+1)
      if(this.pos.textContent!==pos)this.pos.textContent=pos
      const name=(gap>0?'追赶 ':'后车 ')+this.rigs[nearest].team.name+'  '+Math.round(Math.abs(gap))+' m'
      if(this.nearby.textContent!==name)this.nearby.textContent=name
    }
    this.drawn.length=this.dots.length=0
    const point=this.field.track.sample(player.total).p
    this.dots.push({x:point.x,z:point.z})
    this.plates.forEach(({tag,dot},i)=>{
      dot.style.display=i<count?'':'none'
      tag.hidden=true
      if(i>=count)return
      const rig=this.rigs[i], d=drivers[i], p=rig.root.position
      // Separate overlapping dots just enough to read the individual colours.
      // This is a purely screen-space offset and never feeds vehicle physics.
      let x=p.x,z=p.z
      for(let pass=0;pass<4;pass++)for(const other of this.dots){
        const dx=x-other.x,dz=z-other.z, dist=Math.hypot(dx,dz)
        const min=other===this.dots[0]?26:18
        if(dist<min){
          x=other.x+(dist?dx/dist:1)*min
          z=other.z+(dist?dz/dist:0)*min
        }
      }
      outer:for(const q of spread){
        const u=x+q.x,w=z+q.z
        for(const other of this.dots){
          const min=other===this.dots[0]?24:16
          if((u-other.x)**2+(w-other.z)**2<min*min)continue outer
        }
        x=u;z=w;break
      }
      this.dots.push({x,z})
      dot.setAttribute('transform','translate('+(x-this.xmin).toFixed(1)+' '+(z-this.zmin).toFixed(1)+')')
      const gap=Math.abs(signed(d.total-player.total,this.field.track.length))
      if(!this.showTags||!rig.visible||gap>35)return
      v.copy(rig.marker).project(camera)
      if(v.z>1||v.z< -1||Math.abs(v.x)>.97||Math.abs(v.y)>.97)return
      const sx=(1+v.x)*.5*innerWidth
      let sy=(1-v.y)*.5*innerHeight-5
      for(let n=0;n<5&&this.drawn.some(t=>Math.abs(t.x-sx)<47&&Math.abs(t.y-sy)<21);n++)sy-=21
      this.drawn.push({x:sx,y:sy})
      tag.style.transform='translate3d('+Math.round(sx)+'px,'+Math.round(sy)+'px,0) translate(-50%,-100%)'
      tag.style.opacity=String(.86-.34*smoothstep(gap,11,35))
      tag.hidden=false
    })
  }
}

export class Rivals {
  readonly field:RaceField
  private originals:Rig[]=[]
  private rigs:Rig[]=[]
  private batches:ReturnType<typeof batch>[]=[]
  private spare=new T.Group()
  private reserve?:Promise<Rig>
  private replaced=-1
  private request=0
  private hud?:RaceHUD
  private wake?:Wake
  private frustum=new T.Frustum()
  private sphere=new T.Sphere(new T.Vector3(),1.7)
  ready=false
  constructor(private track:Track,private ride:Ride){
    this.field=new RaceField(track)
  }
  async load(scene:T.Scene,query:URLSearchParams){
    const selected=query.get('rivals')
    const folder=new URL('rivals/',assetBase)
    try{
      // Older fixed review shots stay solo unless an explicit field is requested.
      if(query.has('shot')&&selected===null)return
      const response=await fetch(new URL('rivals_manifest.json',folder),{cache:'no-store'})
      if(!response.ok||response.headers.get('content-type')?.includes('html'))return
      const entries:Team[]=(await response.json()).rivals
      if(!Array.isArray(entries)||entries.length!==6)return
      entries.sort((a,b)=>a.id.localeCompare(b.id))
      if(entries.some((e,i)=>!e.id.startsWith('R'+(i+1)+'_')||!/^[\w-]+\.glb$/.test(e.file)))return
      const loader=makeGLTFLoader()
      const rigs=await Promise.all(entries.map(async e=>new Rig(e,(await loader.loadAsync(new URL(e.file,folder).href)).scene)))
      const batches=[batch(rigs,false),batch(rigs,true)]
      // The original nodes keep animating. Release decoded source textures and
      // attributes once their data is held by the two immutable PBR batches.
      const seen=new Set<T.Texture>()
      for(const r of rigs)r.body.traverse(o=>{
        if(!(o instanceof T.Mesh))return
        for(const t of Object.values(o.material))if(t instanceof T.Texture&&!seen.has(t)){
          seen.add(t);t.dispose()
          if(typeof ImageBitmap!=='undefined'&&t.image instanceof ImageBitmap)t.image.close()
        }
        o.geometry.dispose()
        o.geometry=new T.BufferGeometry()
        o.material.dispose()
      })
      this.originals=rigs
      this.rigs=rigs.slice()
      this.batches=batches
      this.wake=new Wake()
      this.field.reset(this.ride,selected==='0'?0:selected==='3'?3:6)
      this.hud=new RaceHUD(this.rigs,this.field,query.has('clean'))
      // The newer four-panel HUD docks the radar in the tool column.
      // The race launcher requests the left dock. Keep touch controls clear.
      const radar=$('map').closest<HTMLElement>('.radar')
      if(radar&&query.get('radar')==='left'){
        const parent=radar.parentElement!, after=radar.nextSibling
        const wide=matchMedia('(min-width: 950px) and (min-height: 720px) and (pointer:fine)')
        const dock=()=>{
          if(wide.matches){
            $('hud').append(radar)
            Object.assign(radar.style,{position:'absolute',left:'var(--left)',bottom:'calc(var(--bottom) + 106px)',
              width:'clamp(228px,16vw,296px)',zIndex:'1'})
          }else{
            parent.insertBefore(radar,after)
            for(const key of ['position','left','bottom','width','z-index'])radar.style.removeProperty(key)
          }
        }
        dock()
        wide.addEventListener('change',dock)
      }
      this.spare.visible=false
      scene.add(...batches.map(b=>b.mesh),this.wake.mesh,this.spare)
    }catch(error){
      console.warn('对手包未能完整读取，保留单人模式',error)
      this.field.reset(this.ride,0)
    }finally{this.ready=true}
  }
  // Load the authored P1 riding skin independently. It shares no mutable
  // transforms, draw ranges or materials with the player's M2 cockpit.
  private replacement(){
    if(!this.reserve){
      const {id,name,color,glow}=roster[0]
      const team:Team={id,name,color,glow,bike:'M2',file:'M2.glb'}
      this.reserve=makeGLTFLoader().loadAsync(new URL('vehicles/'+team.file,assetBase).href)
        .then(({scene})=>{
          const p1=new Rig(team,scene)
          this.spare.add(p1.root)
          return p1
        }).catch(e=>{this.reserve=undefined;throw e})
    }
    return this.reserve
  }
  async deploy(index:number,count:number){
    const request=++this.request
    if(!this.originals.length){this.field.reset(this.ride,0);return}
    // In a reduced field the player may have picked someone outside the
    // starting three. Use the last active grid place for P1 in that case.
    const slot=Math.min(index,count)-1
    const spare=slot>=0?await this.replacement():undefined
    if(request!==this.request)return
    this.replaced=slot
    for(let i=0;i<this.originals.length;i++)
      this.rigs[i]=i===slot&&spare?spare:this.originals[i]
    this.spare.visible=!!spare
    this.field.reset(this.ride,count)
    this.hud?.refresh()
  }
  racerAt(i:number){return i===this.replaced?0:i+1}
  update(camera:T.PerspectiveCamera,showUI=true){
    if(!this.wake)return
    const {drivers,count,time}=this.field
    this.spare.visible=this.replaced>=0&&this.replaced<count
    this.frustum.setFromProjectionMatrix(basis.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse))
    for(let i=0;i<count;i++){
      const d=drivers[i], rig=this.rigs[i], f=this.track.sample(d.total)
      rig.pose(d,f,this.track)
      this.sphere.center.copy(rig.root.position).addScaledVector(f.normal,.69)
      rig.visible=this.frustum.intersectsSphere(this.sphere)
      this.wake.add(rig,d,f,time)
    }
    this.wake.finish()
    this.batches.forEach(b=>b.update(count,this.replaced))
    this.hud?.update(camera,showUI)
  }
  get state(){
    const {drivers,player,count,position,nearest}=this.field
    const masked=this.batches.every(b=>b.maskMatches(count,this.replaced))
    return {
      loaded:this.rigs.length===6,count,position,nearest:this.rigs[nearest]?.team.name??'',
      hiddenRig:!masked?-1:this.replaced<count?this.replaced+1:0,
      collisions:this.field.collisions,substitute:this.spare.visible?this.replaced:-1,
      drivers:drivers.slice(0,count).map((d,i)=>({
        id:this.rigs[i].team.id,s:this.track.wrap(d.total),total:d.total,gap:d.total-player.total,
        racer:this.racerAt(i),name:this.rigs[i].team.name,bike:this.rigs[i].team.bike,color:this.rigs[i].team.color,
        lateral:d.lateral,speed:d.speed,lean:d.lean,stagger:d.stagger,braking:d.brake>0,boosting:d.jet>0,
        passing:d.passing>0,sparks:d.flash>0||d.scrape>0,visible:this.rigs[i].visible,
        y:this.rigs[i].root.position.y
      }))
    }
  }
}

