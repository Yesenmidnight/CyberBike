import * as T from 'three'
import { CharacterController, TrackSurface, type RideAdapter, type Manifest } from './locomotion'
import { roamingVehicle } from './locomotion/rideAdapter'
import { bindSuit } from './locomotion/bindSuit'
import { roster, setup } from './roster'
import { raceTuck } from './tuck'
import { makeGLTFLoader } from './bikeLoader'
import { disposeModel, tyreProfile } from './bike'
import { finishVehicle } from './finishVehicle'
import { getDetail } from './surfaces'
import type { Ride } from './ride'
import { assetBase, type Track } from './track'
import { ROAD_STRIPS, TyreSupport } from './tyreSupport'
import type { RainRoad } from './road'

const bindings=[
  '',new URL('./locomotion/bindings/R1_shuangling.bin',import.meta.url).href,
  new URL('./locomotion/bindings/R2_hunyi.bin',import.meta.url).href,
  new URL('./locomotion/bindings/R3_xuanjia.bin',import.meta.url).href,
  new URL('./locomotion/bindings/R4_biluo.bin',import.meta.url).href,
  new URL('./locomotion/bindings/R5_liusha.bin',import.meta.url).href,
  new URL('./locomotion/bindings/R6_moying.bin',import.meta.url).href
]

// These short double-sided ribbons are raycast only. They follow the actual
// banked edges, so the camera cannot see through a rail or snap between decks.
function cameraWalls(track: Track) {
  const walls = new T.Group()
  const material = new T.MeshBasicMaterial({side:T.DoubleSide})
  const n = track.samples.length
  for (let start=0; start<n; start+=32) {
    const xyz:number[] = [], indices:number[] = []
    for (const side of [-1,1]) for (let j=start; j<=Math.min(start+32,n); j++) {
      const i = j%n, f = track.samples[i], k = xyz.length/3
      const p = new T.Vector3().fromArray(track.edges,i*6+(side>0 ? 3 : 0))
        .addScaledVector(new T.Vector3().fromArray(f.right),side*.16)
      xyz.push(...p.toArray(),...p.addScaledVector(new T.Vector3().fromArray(f.normal),4).toArray())
      if (j>start) indices.push(k-2,k-1,k,k-1,k,k+1)
    }
    const geometry = new T.BufferGeometry()
    geometry.setAttribute('position',new T.Float32BufferAttribute(xyz,3))
    geometry.setIndex(indices)
    geometry.computeBoundingSphere()
    walls.add(new T.Mesh(geometry,material))
  }
  walls.updateMatrixWorld()
  return walls
}

// Vehicle_Root in P1 vehicles is both a passenger and the chassis parent.
// Separate the chassis before toggling the seated rider. Keep the original
// two-bone rig together, including its head pivot.
function roamingBike(bike:T.Object3D,index:number,model:string) {
  const required = (name:string) => {
    const node=bike.getObjectByName(name)
    if (!node) throw Error(model+' 缺少部件 '+name)
    return node
  }
  const rider=required(index?'Rider_Root':'Vehicle_Root')
  if (!(rider instanceof T.Mesh)) throw Error('未找到车辆骑手')
  if (rider instanceof T.SkinnedMesh) {
    for (const child of [...rider.children]) if (child.name!=='Rider_Root') rider.parent!.attach(child)
  }
  if (!index) finishVehicle(bike,getDetail())
  const tuck=raceTuck(rider,index,bike)
  rider.visible=false
  required('Chassis_Group')
  const fork=required('FrontFork_Pivot'), front=required('FrontWheel_Pivot'), rear=required('RearWheel_Pivot')
  const tail=required('FX_Taillight'), seal=bike.getObjectByName('FX_Seal')
  const axis = new T.Vector3().fromArray(fork.userData.steerAxis).normalize()
  const frontShell=tyreProfile(front,front.userData.radius).shell
  const rearShell=tyreProfile(rear,rear.userData.radius).shell
  const forkHome=fork.position.clone(), rest=fork.quaternion.clone(), rearHome=rear.position.clone()
  const ground=new TyreSupport(), frame=new T.Object3D(), basis=new T.Matrix4(), turn=new T.Quaternion()
  const tmp=new T.Vector3()
  return {
    rider,tuck,
    rearPoint:new T.Vector3(), frontPoint:new T.Vector3(), side:new T.Vector3(),
    tailPoint:new T.Vector3(), sealPoint:new T.Vector3(),
    // The controller spins both wheels. Use the same tread vertices and
    // road solver as the race for final fork steering and contact placement.
    pose(track:Track, station:number, steering:number) {
      const f=track.sample(station)
      frame.position.copy(bike.position)
      frame.quaternion.setFromRotationMatrix(basis.makeBasis(f.right,f.normal,tmp.copy(f.t).negate()))
      ground.prepare(frame,track,station)
      fork.position.copy(forkHome)
      fork.quaternion.copy(rest).multiply(turn.setFromAxisAngle(axis,-steering))
      rear.position.copy(rearHome)
      ground.settle(front,fork,frontShell,ground.front)
      ground.settle(rear,rear,rearShell,ground.rear)
      this.frontPoint.copy(ground.front).applyMatrix4(frame.matrixWorld)
      this.rearPoint.copy(ground.rear).applyMatrix4(frame.matrixWorld)
      tail.getWorldPosition(this.tailPoint)
      if (seal) seal.getWorldPosition(this.sealPoint)
      else bike.localToWorld(this.sealPoint.set(0,model==='M6'?.4199:model==='M1'?1.004:.93,
        model==='M6'?.938267:model==='M1'?1.174:1.048))
      this.side.set(1,0,0).applyQuaternion(bike.quaternion)
    }
  }
}

export class Roam {
  readonly ride:Ride
  private readonly adapter:RideAdapter
  private serial=0
  private last?:CharacterController['telemetry']
  private active?:{
    player:CharacterController
    rig:ReturnType<typeof roamingBike>
    index:number
    model:string
    suit?:ReturnType<typeof bindSuit>
    tucked:number
    seatPhase:number
    skinVertices:number
    bones:number
    suitName:string
    fill:T.PointLight
    parked:boolean
    release:()=>void
  }
  private fallback = new T.Vector3()
  constructor(private scene:T.Scene, private camera:T.PerspectiveCamera,
              private renderer:T.WebGLRenderer, private track:Track) {
    const vehicle = roamingVehicle(track)
    this.ride=vehicle.ride
    this.adapter=vehicle.adapter
  }

  async enter(index=0, model='M2', resume=false) {
    this.camera.clearViewOffset()
    this.leave()
    const member=roster[index]
    if(index) model=member.model
    const origin=resume?this.last:undefined
    this.ride.setHandling(setup(index,model))
    const serial=this.serial, loader=makeGLTFLoader()
    const load=(path:string)=>loader.loadAsync(new URL(path,assetBase).href)
    const [actor,bike,meta,standing,binding]=await Promise.allSettled([
      load('character/P1_locomotion.glb'),load(index?'rivals/'+member.file:'vehicles/'+model+'.glb'),
      fetch(new URL('character/character_manifest.json',assetBase)).then(response=>{
        if(!response.ok) throw Error('P1 manifest '+response.status)
        return response.json() as Promise<Manifest>
      }),
      index?load('rivals/standing/'+member.file):null,
      index?fetch(bindings[index]).then(r=>{
        if(!r.ok)throw Error(member.name+' 蒙皮 '+r.status)
        return r.arrayBuffer()
      }):null
    ])
    // A mode switch can interrupt either GLB load. Dispose every fulfilled
    // result, including late arrivals. Never share a mutable race skeleton.
    const discarded=new T.Group()
    const release=()=>{
      if(actor.status==='fulfilled') discarded.add(actor.value.scene)
      if(bike.status==='fulfilled') discarded.add(bike.value.scene)
      if(standing.status==='fulfilled' && standing.value) discarded.add(standing.value.scene)
      disposeModel(discarded)
    }
    if(serial!==this.serial) { release(); return }
    try {
      if(actor.status==='rejected') throw actor.reason
      if(bike.status==='rejected') throw bike.reason
      if(meta.status==='rejected') throw meta.reason
      if(standing.status==='rejected') throw standing.reason
      if(binding.status==='rejected') throw binding.reason
      const rig=roamingBike(bike.value.scene,index,model)
      let suit:ReturnType<typeof bindSuit>|undefined
      if(index) {
        const mesh=standing.value?.scene.getObjectByName('Rider_Root')
        if(!(mesh instanceof T.Mesh) || !binding.value) throw Error('缺少站姿 '+member.name)
        suit=bindSuit(actor.value.scene,mesh,binding.value,member.height)
        if (meta.value.overload) Object.assign(meta.value.overload,{
          material:suit.material,baseStrength:suit.intensity,peakStrength:suit.intensity*2.55
        })
      }
      let skinVertices=0,bones=0,suitName=''
      actor.value.scene.traverse(node=>{
        if(node instanceof T.SkinnedMesh) {
          skinVertices+=node.geometry.attributes.position.count
          bones=Math.max(bones,node.skeleton.bones.length)
          suitName=(Array.isArray(node.material)?node.material[0]:node.material).name
        }
      })
      const walls=cameraWalls(this.track)
      discarded.add(walls)
      const player=new CharacterController({
        scene:this.scene, camera:this.camera, renderer:this.renderer,
        character:actor.value,manifest:meta.value,bike:bike.value.scene,
        track:new TrackSurface(this.track,this.track.edges,ROAD_STRIPS),
        spawnS:origin?.s??5.5,spawnLateral:origin?.lateral??5.9,
        bikeS:origin?.bikeS??7,bikeLateral:origin?.bikeLateral??7.05,
        colliders:walls.children,rideAdapter:this.adapter
      })
      // One local reflection of the shopfronts lifts red paint and the dark
      // visor. Remove the light with the controller when returning to race.
      const fill=new T.PointLight(0xcbe9ff,13,5.6)
      this.scene.add(fill)
      this.active={player,rig,release,fill,parked:false,index,model,suit,skinVertices,bones,suitName,tucked:0,seatPhase:0}
      player.actor.name=member.id+' • locomotion'
      if (origin?.onBike) player.resumeRide()
      else if (origin?.status==='mount'||origin?.status==='dismount') player.recall()
      this.update(0,true)
    } catch(error) {
      if(this.active) this.leave()
      else release()
      throw error
    }
  }

  update(dt:number,muted:boolean) {
    if (!this.active) return
    const {player,rig,fill}=this.active
    player.fx.audio.muted=muted
    player.update(dt)
    fill.position.set(-1.35,2.36,1.64).applyAxisAngle(this.camera.up,player.camera.yaw).add(player.position)
    const t=player.telemetry
    player.actor.visible=!t.onBike
    rig.rider.visible=t.onBike
    this.active.suit?.blend(t.status,t.phase)
    this.active.seatPhase=t.onBike?T.MathUtils.clamp(this.active.seatPhase+dt*(t.status==='ride'?2.5:-4),0,1):0
    this.active.tucked=T.MathUtils.smoothstep(this.active.seatPhase,0,1)*(.82+.18*T.MathUtils.smoothstep(t.speed,0,28))
    rig.tuck.set(this.active.tucked)
    if (!t.onBike) {
      // Weather samples this station even on foot. No race clock is advanced.
      this.ride.s=this.track.wrap(t.s)
      this.ride.lateral=t.lateral
    }
    if (t.onBike || !this.active.parked) {
      rig.pose(this.track,t.bikeS,t.onBike ? this.ride.steer : 0)
      this.active.parked=!t.onBike
    }
  }

  get contact() { return this.active?.rig.rearPoint ?? this.fallback }
  lamps(road:RainRoad,time:number) {
    if (!this.active) return
    const {player,rig}=this.active, f=this.track.sample(player.telemetry.bikeS)
    road.lamps(f,rig.tailPoint,rig.sealPoint,rig.rearPoint,this.ride.braking,time,this.active.model==='M6',rig.frontPoint,rig.side)
  }
  get state() {
    if (!this.active) return null
    const {player,rig,index,model,tucked,skinVertices,bones,suitName}=this.active, t=player.telemetry
    const h=player.track.contact(player.position,t.s)
    return {...t,index,model,id:roster[index].id,name:roster[index].name,skinVertices,
      bones,suitName, riderName:rig.rider.name,
      actorVisible:player.actor.visible,riderVisible:rig.rider.visible,bikeVisible:player.bike.visible,
      visiblePilots:Number(player.actor.visible)+Number(rig.rider.visible),tucked,
      drift:this.ride.drift,boosting:this.ride.boosting,y:player.position.y, groundY:h?.height ?? null,
      cameraDistance:player.camera.armLength, cameraFov:this.camera.fov,
      peakCorrection:player.soles.peakCorrection, soleCorrection:player.soles.lastCorrection,
      soleEvaluations:player.soles.evaluations}
  }
  leave() {
    this.serial++
    if (!this.active) return
    const {player,release,fill}=this.active
    this.last=player.telemetry
    this.active=undefined
    fill.removeFromParent()
    fill.dispose()
    player.dispose()
    release()
    this.ride.reset()
  }
}
