import {
  AnimationClip, CatmullRomCurve3, Group, MathUtils, Object3D, PerspectiveCamera, Quaternion, Vector3, WebGLRenderer
} from 'three'
import { AnimationStateMachine, type ClipName, type Manifest } from './AnimationStateMachine'
import { FootstepAudioAndFX } from './FootstepAudioAndFX'
import { PlayerInput } from './PlayerInput'
import { ShoulderCamera, wrapAngle } from './ShoulderCamera'
import { SoleGuard } from './SoleGuard'
import { TrackSurface, type RoadHit } from './TrackSurface'

export type BikeFrame = {s:number; lateral:number; speed:number; yaw?:number; lean?:number}
export type RideAdapter = {
  begin(frame: BikeFrame): void
  step(dt: number, input: PlayerInput, braking: boolean, driftPressed?:boolean): BikeFrame
  end?(): void
}
export interface CharacterOptions {
  scene: Object3D
  camera: PerspectiveCamera
  renderer?: Pick<WebGLRenderer,'domElement'>
  track: TrackSurface
  character: {scene: Object3D; animations: AnimationClip[]}
  manifest: Manifest
  /** Bike parent is centred on the road, between wheel contact patches, facing local -Z. */
  bike: Object3D
  spawnS?: number
  spawnLateral?: number
  bikeS?: number
  bikeLateral?: number
  colliders?: Object3D[]
  mobile?: boolean
  rideAdapter?: RideAdapter
}
type Mode = 'foot'|'approach'|'mount'|'ride'|'brake'|'dismount'
const up = new Vector3(0,1,0), front = new Vector3(0,0,-1)
const {clamp, damp} = MathUtils
const heading = (v:Vector3) => Math.atan2(-v.x,-v.z)
const moveTowards = (x:number,y:number,d:number) => x+clamp(y-x,-d,d)
const direction = (v:Vector3,yaw:number) => v.set(-Math.sin(yaw),0,-Math.cos(yaw))
const gaitPattern = /^(Walk_|Strafe_|Run_Fwd|Sprint_)/
const turnAngle = (clip: ClipName) => clip === 'Turn_Left_90' ? Math.PI/2 :
  clip === 'Turn_Right_90' ? -Math.PI/2 : 0

export class CharacterController {
  readonly actor = new Group()
  readonly position = new Vector3()
  readonly bike: Object3D
  readonly track: TrackSurface
  readonly animation: AnimationStateMachine
  readonly fx: FootstepAudioAndFX
  readonly input: PlayerInput
  readonly camera: ShoulderCamera
  readonly soles: SoleGuard
  private mode: Mode = 'foot'
  private s = 0
  private lateral = 0
  private vy = 0
  private yaw = 0
  private speed = 0
  private normal = up.clone()
  private velocity = new Vector3()
  private goal = new Vector3()
  private tmp = new Vector3()
  private q = new Quaternion()
  private turnRate = 0
  private grounded = true
  private coyote = 0
  private jumpBuffer = 0
  private departedDeck = false
  private originY = 0
  private sprintJump = false
  private pendingLanding = false
  private overload = 0
  private idleTime = 0
  private lookAtTime = 6
  private bikeS: number
  private bikeLateral: number
  private bikeYaw = 0
  private bikeLean = 0
  private stopTime = 0
  private wheels: Object3D[] = []
  private approachPath = new CatmullRomCurve3()
  private approachYaw = 0
  private approachTime = 0
  private approachDuration = 0
  private approachDistance = 0
  private mountOffset = new Vector3(-.63,0,.315)
  private viewAnchor = new Vector3()
  private cameraTurn = 0
  private rollSpeed = 0
  private rollDirection = new Vector3()
  private respawns = 0
  private disposed = false
  constructor(private options: CharacterOptions) {
    const {track,scene,character,manifest,bike,camera,renderer} = options
    if (manifest.mount?.stand?.length === 3) this.mountOffset.fromArray(manifest.mount.stand)
    this.track = track; this.bike = bike
    this.actor.name = 'P1 • locomotion'
    this.actor.add(character.scene)
    scene.add(this.actor,bike)
    for (const name of ['FrontWheel_Pivot','RearWheel_Pivot']) {
      const wheel = bike.getObjectByName(name)
      if (wheel) this.wheels.push(wheel)
    }
    this.animation = new AnimationStateMachine(character.scene,character.animations,manifest)
    this.fx = new FootstepAudioAndFX(scene,this.actor,track,manifest.overload)
    this.soles = new SoleGuard(this.actor,track)
    this.camera = new ShoulderCamera(camera,track,options.colliders)
    this.input = new PlayerInput(renderer?.domElement,options.mobile,()=>this.fx.audio.resume())
    this.bikeS = options.bikeS ?? (options.spawnS ?? 0)+1.5
    this.bikeLateral = options.bikeLateral ?? 2.25
    this.placeBike()
    this.teleport(options.spawnS ?? 0,options.spawnLateral ?? 1.1)
  }
  get telemetry() {
    const a = this.animation
    return {
      status:this.mode, s:this.s, lateral:this.lateral, sector:this.track.sample(this.s).sector,
      speed:this.speed, vy:this.vy, grounded:this.grounded, yaw:this.yaw, walk:this.input.walk,
      onBike:this.onBike, bikeS:this.bikeS, bikeLateral:this.bikeLateral,
      bikeDistance:this.position.distanceTo(this.bike.position), canMount:this.canMount,
      action:a.current, phase:a.phase, overload:this.overload, respawns:this.respawns
    }
  }
  get onBike() { return this.mode === 'ride' || this.mode === 'brake' }
  get canMount() {
    return this.mode === 'foot' && this.grounded && this.position.distanceTo(this.bike.position) < 4.0
      && this.animation.current !== 'Jump_Land_Roll' && !turnAngle(this.animation.current)
  }
  orbit(yawRelativeRadians=0, pitchRadians=.2, distanceMetres=3.25) {
    this.camera.orbit(this.yaw+yawRelativeRadians,pitchRadians,distanceMetres)
    this.view(0)
  }
  teleport(s:number, lateral=0) {
    if (this.onBike) this.options.rideAdapter?.end?.()
    this.input.clear(); this.fx.reset()
    this.mode = 'foot'; this.grounded = true
    const f = this.track.sample(s)
    this.s = s; this.lateral = clamp(lateral,-f.leftWidth+.4,f.rightWidth-.4)
    this.position.copy(this.track.point(s,this.lateral))
    this.normal.copy(f.normal); this.yaw = heading(f.t)
    this.jumpBuffer = this.idleTime = this.speed = this.vy = this.overload = this.turnRate = 0
    this.sprintJump = this.pendingLanding = this.departedDeck = false
    this.coyote = .12; this.velocity.set(0,0,0)
    this.animation.play('Idle_Breath',0,true)
    this.pose(0); this.orbit()
  }
  /** Recover at the parked vehicle rather than silently snapping to an arbitrary bridge. */
  recall() {
    if (this.onBike) {
      this.bikeYaw = this.bikeLean = 0
      this.placeBike()
    }
    this.teleport(this.bikeS-1.5,this.bikeLateral-1.15)
  }
  /** Resume a rider change on the same deck, safely parked. */
  resumeRide() {
    this.mode='ride'
    this.lockToBike()
    this.animation.play('Mount_Bike',0,true)
    this.animation.actions.get('Mount_Bike')!.time=this.animation.duration
    this.options.rideAdapter?.begin({s:this.bikeS,lateral:this.bikeLateral,speed:0})
    this.pose(0)
    this.orbit()
  }
  update(dtSeconds:number) {
    if (this.disposed || !Number.isFinite(dtSeconds)) return
    const dt = clamp(dtSeconds,0,.15)
    // Look through the corner. A sliding tail can point 30 degrees off
    // the road, so follow the approaching tangent and only part of that yaw.
    let follow:number|undefined
    if(this.onBike){
      const road=heading(this.track.sample(this.bikeS).t)
      const ahead=heading(this.track.sample(this.bikeS+this.speed*.31).t)
      follow=road+wrapAngle(ahead-road)+.24*wrapAngle(this.yaw-road)
    }
    this.camera.input(dt,this.input,follow)
    if (this.input.take('KeyR')) { this.recall(); return }
    const n = Math.ceil(dt*120)
    for (let i=0;i<n;i++) this.step(dt/n,i===n-1)
    this.view(dt)
  }
  private view(dt:number) {
    this.viewAnchor.copy(this.position)
    if (this.mode === 'mount' || this.mode === 'dismount') {
      const progress = this.mode === 'mount' ? this.animation.phase : 1-this.animation.phase
      this.viewAnchor.addScaledVector(this.tmp.copy(this.mountOffset).applyQuaternion(this.bike.quaternion),
        1-MathUtils.smoothstep(progress,.06,.83))
    }
    this.camera.update(dt,this.viewAnchor,this.s,this.overload,this.onBike,
      this.animation.current === 'Jump_Land_Roll',this.speed)
  }
  private step(dt:number, renderPose:boolean) {
    const f = this.input.take('KeyF'), jump = this.input.take('Space')
    const left = this.input.take('KeyQ'), right = this.input.take('KeyE')
    if (f && this.canMount) this.approach()
    else if (f && this.mode === 'ride') { this.mode = 'brake'; this.stopTime=0 }
    const prevYaw = this.yaw
    if (this.mode === 'foot') this.foot(dt,jump,left,right)
    else this.vehicle(dt,jump)
    const turbo = this.animation.current === 'Sprint_Turbo' ||
      (!this.grounded && this.sprintJump) || (this.onBike && this.input.turbo && this.speed > 5)
    this.overload = damp(this.overload,turbo ? 1 : 0, turbo ? 12 : 7,dt)
    this.turnRate = damp(this.turnRate,wrapAngle(this.yaw-prevYaw)/dt,11,dt)
    this.pose(dt,renderPose)
  }
  private pose(dt:number,renderPose=true) {
    const a = this.animation
    this.actor.position.copy(this.position)
    const steps = a.update(dt,this.speed,wrapAngle(this.camera.yaw-this.yaw),this.turnRate,this.vy,
      .2-this.camera.pitch)
    // During an outgoing 90° turn the hip rotation fades out while world heading takes over.
    const release = (name: ClipName) => a.current === name ? 0 : turnAngle(name)*a.weight(name)
    const residual = release('Turn_Left_90')+release('Turn_Right_90')
    const yaw = this.yaw-residual
    this.actor.quaternion.setFromUnitVectors(up,this.normal)
      .multiply(this.q.setFromAxisAngle(up,yaw))
    if (this.onBike) this.actor.quaternion.copy(this.bike.quaternion)
    else if (this.grounded)
      this.actor.position.add(a.contactOffset(this.tmp).multiplyScalar(this.options.character.scene.scale.y)
        .applyQuaternion(this.actor.quaternion))
    // Mount and dismount tracks are keyed in bike space. Cancel the changing origin
    // during fades so the standing pose remains next to the left foot peg.
    const offset = this.mode === 'mount' ? 1-a.weight('Mount_Bike') :
      this.mode === 'foot' ? -a.weight('Dismount_Bike') : 0
    if (offset) this.actor.position.addScaledVector(this.tmp.copy(this.mountOffset).applyQuaternion(this.bike.quaternion),offset)
    this.actor.updateMatrixWorld(true)
    // Retain the full substep guard for fades. At render time also remove
    // residual sub-key error from grounded gaits on the banked road.
    this.soles.apply(this.grounded && (a.transitioning || renderPose) && !this.onBike,this.s,this.normal)
    for (const step of steps) if (this.grounded) this.fx.contact(step,this.s)
    if (this.pendingLanding) { this.fx.landing(this.s); this.pendingLanding = false }
    this.fx.update(dt,this.overload)
  }

  private foot(dt:number, jump:boolean, left:boolean, right:boolean) {
    const a = this.animation, input = this.input
    const x = input.x, z = input.z, magnitude = Math.min(1,Math.hypot(x,z)), moving = magnitude > .14
    this.coyote = this.grounded ? .12 : Math.max(0,this.coyote-dt)
    this.jumpBuffer = jump ? .16 : Math.max(0,this.jumpBuffer-dt)
    if (turnAngle(a.current)) {
      const progress = MathUtils.smoothstep(a.phase,.08,.94)
      this.camera.turn((progress-this.cameraTurn)*turnAngle(a.current))
      this.cameraTurn = progress
      if (!a.done) return
      const delta = turnAngle(a.current)
      this.yaw += delta
      a.play('Idle_Breath',.13)
    }
    if ((left || right) && this.grounded && this.speed < .12 && !moving &&
        a.current.startsWith('Idle_')) {
      a.play(left ? 'Turn_Left_90' : 'Turn_Right_90',.15)
      this.cameraTurn = this.idleTime = 0
      this.velocity.set(0,0,0); this.speed = 0
      return
    }
    let gait: ClipName = input.walk ? 'Walk_Fwd' : 'Run_Fwd'
    if (input.turbo) gait = 'Sprint_Turbo'
    else if (z < -.18) gait = 'Walk_Back'
    else if (Math.abs(x) > .15 && Math.abs(z) < .18) gait = x<0 ? 'Strafe_Left' : 'Strafe_Right'
    const speed = a.manifest.clips[gait].nominalSpeed * magnitude
    const motionYaw = this.camera.yaw - Math.atan2(x,z)
    let facing = gait === 'Walk_Back' ? motionYaw+Math.PI : gait.startsWith('Strafe_') ? this.camera.yaw : motionYaw
    if (!moving) facing = this.yaw
    direction(this.goal,motionYaw).multiplyScalar(moving ? speed : 0)
    const rolling = a.current === 'Jump_Land_Roll' && !a.done
    if (rolling && this.grounded) {
      const t = MathUtils.smoothstep(a.phase,.24,1)
      const end = moving ? speed : .02
      this.velocity.copy(this.rollDirection).multiplyScalar(this.rollSpeed*(1-t)+end*t)
      if (moving && t > .55) this.velocity.lerp(this.goal,(t-.55)/.45)
    } else {
      const jumped = a.current === 'Jump_Start'
      if (this.jumpBuffer > 0 && this.coyote > 0 && !jumped) {
        this.jumpBuffer = this.coyote = 0
        this.sprintJump = this.speed > 6.7 || (moving && input.turbo)
        if (this.grounded) a.play('Jump_Start',.12)
        else this.launch()
      }
      if (a.current === 'Jump_Start' && a.done) this.launch()
      if (!this.grounded && a.current !== 'Jump_Air_Loop') a.play('Jump_Air_Loop',.14)
      if (this.grounded && a.current !== 'Jump_Start') {
        if (!moving && this.speed >= 4.15 && gaitPattern.test(a.current)) a.play('Run_Stop_Skid',.12)
        const locked = !a.done && ((!moving && (a.current === 'Run_Stop_Skid' ||
          a.current === 'Jump_Land_Soft' || a.current === 'Idle_LookAround')) ||
          (a.current === 'Jump_Land_Soft' && a.time < .068))
        if (!locked) {
          if (moving) {
            this.idleTime = 0; a.play(gait, .16)
          } else if (this.speed < .1 || !gaitPattern.test(a.current)) {
            if (a.current === 'Idle_LookAround') {
              this.idleTime = 0; this.lookAtTime = 6+Math.random()*3
            }
            this.idleTime += dt
            a.play(this.idleTime >= this.lookAtTime ? 'Idle_LookAround' : 'Idle_Breath',.2)
          }
        }
      }
      const skid = a.current === 'Run_Stop_Skid'
      const accel = this.grounded ? (skid ? 18 : !moving ? 23 : 29) : moving ? 9 : 1.6
      this.tmp.copy(this.goal).sub(this.velocity).clampLength(0,accel*dt)
      this.velocity.add(this.tmp)
      if (moving && !jumped) this.yaw += clamp(wrapAngle(facing-this.yaw),-11*dt,11*dt)
    }
    this.speed = this.velocity.length()
    this.travel(dt)
  }
  private launch() {
    this.grounded = false
    this.coyote = 0; this.vy = 6.22; this.originY = this.position.y
    this.animation.play('Jump_Air_Loop',.12)
  }
  private support(hit: RoadHit) {
    this.normal.copy(hit.normal)
    this.position.y = hit.height; this.s = hit.s; this.lateral = hit.lateral
    this.grounded = true; this.departedDeck = false
  }
  private travel(dt:number) {
    const p = this.position, oldY = p.y, a = this.animation
    const dir = this.tmp.copy(this.velocity)
    if (this.grounded) {
      // Project the intended heading onto the grade, preserving speed in metres per second.
      dir.y = -dir.dot(this.normal)/Math.max(.25,this.normal.y)
      dir.setLength(this.speed)
    }
    p.x += dir.x*dt; p.z += dir.z*dt
    // Static vehicle capsule. Sliding against the side is allowed, crossing the tank is not.
    if (p.distanceToSquared(this.bike.position) < 5) {
      const relative = this.tmp.copy(p).sub(this.bike.position).applyQuaternion(this.q.copy(this.bike.quaternion).invert())
      const axis = clamp(relative.z,-.96,.96)
      const distance = Math.hypot(relative.x,relative.z-axis)
      if (distance < .57 && relative.y < 1.08 && relative.y > -.55) {
        relative.x = distance > 1e-6 ? relative.x*.57/distance : -.57
        relative.z = distance > 1e-6 ? axis+(relative.z-axis)*.57/distance : axis
        relative.applyQuaternion(this.bike.quaternion).add(this.bike.position)
        this.speed = Math.hypot(this.velocity.x*dt+relative.x-p.x,this.velocity.z*dt+relative.z-p.z)/dt
        this.velocity.set(this.velocity.x+(relative.x-p.x)/dt,0,this.velocity.z+(relative.z-p.z)/dt)
        p.x = relative.x; p.z = relative.z
      }
    }
    let h = this.track.contact(p,this.s)
    if (this.grounded && h && Math.abs(h.height-oldY) <= .16) { this.support(h); return }
    if (this.grounded) {
      this.grounded = false; this.originY = oldY; this.vy = 0
      this.sprintJump = this.speed > 6.7
      a.play('Jump_Air_Loop',.12)
    }
    if (!h) this.departedDeck = true
    else { this.s = h.s; this.lateral = h.lateral }
    this.vy -= 17.4*dt
    p.y += this.vy*dt
    if (this.departedDeck && this.vy < 0) h = this.track.crossedBelow(p,oldY,this.s)
    if (h && this.vy <= 0 && p.y <= h.height && oldY >= h.height-.0001) {
      const roll = this.sprintJump || this.vy < -9 || this.originY-h.height > 2.4
      this.support(h)
      this.vy = 0; this.pendingLanding = true
      this.rollSpeed = clamp(this.speed,2.75,7.1)
      if (this.speed > .5) this.rollDirection.copy(this.velocity).normalize()
      else direction(this.rollDirection,this.yaw)
      this.sprintJump = false
      a.play(roll ? 'Jump_Land_Roll' : 'Jump_Land_Soft',.12)
    } else {
      this.normal.lerp(up,1-Math.exp(-4*dt)).normalize()
      if (p.y < this.originY-95) { this.respawns++; this.recall() }
    }
  }

  private placeBike() {
    const f = this.track.sample(this.bikeS)
    this.bikeLateral = clamp(this.bikeLateral,-f.leftWidth+1.1,f.rightWidth-1.1)
    this.bike.position.copy(this.track.point(this.bikeS,this.bikeLateral))
    this.bike.quaternion.setFromUnitVectors(up,f.normal)
      .multiply(this.q.setFromAxisAngle(up,heading(f.t)+this.bikeYaw))
      .multiply(this.q.setFromAxisAngle(front,this.bikeLean))
  }
  private standPoint() {
    return this.tmp.copy(this.mountOffset).applyQuaternion(this.bike.quaternion).add(this.bike.position)
  }
  private approach() {
    this.mode = 'approach'; this.jumpBuffer = 0
    const local = this.position.clone().sub(this.bike.position).applyQuaternion(this.q.copy(this.bike.quaternion).invert())
    const path = [local]
    // Boarding is keyed on the left peg. Walk round the nearest wheel when called from the right.
    if (local.x > -.54) {
      const z = local.z < -.23 ? -1.75 : 1.75
      if (local.x > .1 && Math.abs(local.z) < 1.65)
        path.push(new Vector3(.84,0,z*.76))
      path.push(new Vector3(.18,0,z),new Vector3(-.73,0,z*.86))
    }
    path.push(this.mountOffset.clone())
    this.approachPath = new CatmullRomCurve3(path.map(v=>v.applyQuaternion(this.bike.quaternion).add(this.bike.position)))
    this.approachDistance = this.approachPath.getLength()
    this.approachTime = 0
    this.approachYaw = this.yaw
    this.approachDuration = clamp(this.approachDistance/2.4,.23,3.35)
    if (this.approachDistance > .1)
      this.animation.play(this.approachDistance > 1.55 ? 'Run_Fwd' : 'Walk_Fwd',.15)
  }
  private lockToBike() {
    this.s = this.bikeS; this.lateral = this.bikeLateral
    this.position.copy(this.bike.position)
    const f = this.track.sample(this.bikeS)
    this.normal.copy(f.normal); this.yaw = heading(f.t)+this.bikeYaw
  }
  private vehicle(dt:number,driftPressed:boolean) {
    const a = this.animation
    if (this.mode === 'approach') {
      this.approachTime += dt
      const t = Math.min(1,this.approachTime/this.approachDuration), e = t*t*(3-2*t)
      const travelYaw = this.approachDistance > .04 ? heading(this.approachPath.getTangentAt(e,this.goal)) :
        this.approachYaw
      if (this.approachDistance > .04) this.approachPath.getPointAt(e,this.position)
      else this.position.copy(this.standPoint())
      const h = this.track.contact(this.position,this.s)
      if (h) this.support(h)
      this.speed = 6*t*(1-t)*this.approachDistance/this.approachDuration
      const readyYaw = heading(this.track.sample(this.bikeS).t)
      const path = this.approachYaw+wrapAngle(travelYaw-this.approachYaw)*MathUtils.smoothstep(t,0,.32)
      this.yaw = path+wrapAngle(readyYaw-path)*MathUtils.smoothstep(t,.53,1)
      if (t >= 1) {
        this.speed = 0; this.velocity.set(0,0,0)
        this.mode = 'mount'; this.lockToBike(); a.play('Mount_Bike',.14)
      }
      return
    }
    if (this.mode === 'mount') {
      if (a.done) {
        this.mode = 'ride'
        this.options.rideAdapter?.begin({s:this.bikeS,lateral:this.bikeLateral,speed:0})
      }
      return
    }
    if (this.mode === 'dismount') {
      if (a.done) {
        this.position.copy(this.standPoint())
        const h = this.track.contact(this.position,this.bikeS)
        if (h) this.support(h)
        this.mode = 'foot'; this.idleTime = 0; this.speed = 0
        a.play('Idle_Breath',.14)
      }
      return
    }
    const braking = this.mode === 'brake'
    if (braking) this.stopTime+=dt
    const next = this.options.rideAdapter?.step(dt,this.input,braking,driftPressed)
    if (next) {
      this.bikeS = next.s; this.bikeLateral = next.lateral
      this.speed = next.speed; this.bikeYaw = next.yaw ?? 0; this.bikeLean = next.lean ?? 0
    } else {
      // Independent sandbox cruise. The race can supply its own tyre and drivetrain solver.
      const throttle = braking ? 0 : Math.max(0,this.input.z)
      const target = throttle*(this.input.turbo ? 50 : 31)
      this.speed = moveTowards(this.speed,target,
        (braking ? 24 : this.input.z < 0 ? 17 : throttle ? 10 : 5)*dt)
      this.bikeS += this.speed*dt
      const steer = braking ? 0 : this.input.x
      this.bikeLateral += steer*Math.min(this.speed*.43,6)*dt
      this.bikeYaw = damp(this.bikeYaw,-steer*Math.min(.18,this.speed*.012),8,dt)
      this.bikeLean = damp(this.bikeLean,steer*Math.min(.52,this.speed*.036),7,dt)
    }
    this.placeBike()
    for (const wheel of this.wheels)
      wheel.rotateX(-this.speed*dt/(wheel.name === 'FrontWheel_Pivot' ? .371 : .392))
    this.lockToBike()
    // Allow the seated rider to sit upright before swinging a leg over.
    if (braking && this.speed <= .15 && this.stopTime>=.32) {
      this.bikeYaw = this.bikeLean = this.speed = 0
      this.placeBike(); this.lockToBike()
      this.options.rideAdapter?.end?.()
      this.mode = 'dismount'; a.play('Dismount_Bike',.14)
    }
  }
  dispose() {
    if (this.disposed) return
    this.disposed = true
    if (this.onBike) this.options.rideAdapter?.end?.()
    this.animation.dispose(); this.camera.dispose(); this.input.dispose(); this.fx.dispose()
    this.actor.removeFromParent(); this.bike.removeFromParent()
    this.options.character.scene.removeFromParent()
  }
}
