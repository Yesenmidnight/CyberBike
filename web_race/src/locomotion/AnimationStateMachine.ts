import {
  AnimationAction, AnimationClip, AnimationMixer, LoopOnce, LoopRepeat, MathUtils,
  Object3D, Quaternion, Vector3
} from 'three'

export const clips = [
  'Idle_Breath','Idle_LookAround','Walk_Fwd','Walk_Back','Strafe_Left','Strafe_Right',
  'Run_Fwd','Sprint_Turbo','Run_Stop_Skid','Turn_Left_90','Turn_Right_90',
  'Jump_Start','Jump_Air_Loop','Jump_Land_Soft','Jump_Land_Roll','Dismount_Bike','Mount_Bike'
] as const
export type ClipName = typeof clips[number]
export type Side = 'L' | 'R'
export type ClipSpec = {
  duration: number
  loop: boolean
  nominalSpeed: number
  cycleMeters: number
  contactOffsets?: number[][]
  footstepPhases: Record<Side,number[]>
}
export type Manifest = {
  clips: Record<ClipName,ClipSpec>
  headLook?: {bone:string; yawDegrees:number; pitchDegrees:number}
  overload?: {material:string; baseStrength:number; peakStrength:number; socket:string}
  mount?: {bike:string; stand:number[]; seatedHips:number[]}
}
export type Step = { side: Side; clip: ClipName; phase: number }
const axes = { up: new Vector3(0,1,0), forward: new Vector3(0,0,-1), right: new Vector3(1,0,0) }
const gait = new Set<ClipName>(['Walk_Fwd','Walk_Back','Run_Fwd','Sprint_Turbo','Strafe_Left','Strafe_Right'])

/** Explicit mixer weights keep an interrupted fade normalized, including rapid input
 * reversals. All active stride tracks consume the same measured ground distance. */
export class AnimationStateMachine {
  readonly mixer: AnimationMixer
  readonly actions = new Map<ClipName,AnimationAction>()
  current: ClipName = 'Idle_Breath'
  private from = new Map<ClipName,number>()
  private fading = 0
  private elapsed = 0
  private additive = new Map<Object3D,Quaternion>()
  private chest?: Object3D
  private head?: Object3D
  private tempAxis = new Vector3()
  private rotation = new Quaternion()
  private parentQ = new Quaternion()
  private look = 0
  private nod = 0
  private maxYaw: number
  private maxPitch: number
  private lean = 0
  private lastSpec?: ClipSpec
  private firstFrame = true
  private currentAction: AnimationAction
  constructor(private root: Object3D, animations: AnimationClip[], readonly manifest: Manifest) {
    this.mixer = new AnimationMixer(root)
    this.head = root.getObjectByName(manifest.headLook?.bone ?? 'Head')
    this.maxYaw = MathUtils.degToRad(manifest.headLook?.yawDegrees ?? 26)
    this.maxPitch = MathUtils.degToRad(manifest.headLook?.pitchDegrees ?? 14)
    this.chest = root.getObjectByName('Chest')
    for (const name of clips) {
      const clip = AnimationClip.findByName(animations, name), meta = manifest.clips[name]
      if (!clip || !meta || !(clip.duration > 0)) throw new Error('Missing animation or metadata: '+name)
      if (gait.has(name) && (!(meta.nominalSpeed > 0) || !(meta.cycleMeters > 0)))
        throw new Error('Missing gait calibration: '+name)
      const a = this.mixer.clipAction(clip)
      a.setLoop(meta.loop ? LoopRepeat : LoopOnce,meta.loop ? Infinity : 1)
      a.clampWhenFinished = !meta.loop
      this.actions.set(name,a)
    }
    this.currentAction = this.actions.get(this.current)!
    this.currentAction.play()
    this.mixer.update(0)
  }
  get spec() { return this.manifest.clips[this.current] }
  get time() { return this.currentAction.time }
  get transitioning() { return this.fading > 0 }
  get duration() { return this.currentAction.getClip().duration }
  get phase() { return Math.min(1,this.time/this.duration) }
  get done() { return !this.spec.loop && this.phase >= 1-1e-6 }
  weight(name: ClipName) {
    const a = this.actions.get(name)!
    return a.isScheduled() ? a.getEffectiveWeight() : 0
  }
  play(name: ClipName, fade = .16, force = false) {
    if (name === this.current && !force) return
    const sameStride = gait.has(this.current) && gait.has(name)
    const phase = this.phase, previous = this.spec
    this.from.clear()
    for (const [key, a] of this.actions) if (a.isScheduled()) {
      const w = a.getEffectiveWeight()
      if (!fade || w < .00001) a.stop()
      else this.from.set(key,w)
    }
    this.current = name
    const a = this.currentAction = this.actions.get(name)!
    this.elapsed = 0; this.fading = fade
    this.lastSpec = previous
    a.reset().setEffectiveWeight(fade ? this.from.get(name) ?? 0 : 1).play()
    const left = this.spec.footstepPhases?.L?.[0] ?? 0
    if (sameStride) {
      // Maintain the left/right contact phase across gaits, not raw clip time.
      const oldLeft = this.lastSpec.footstepPhases?.L?.[0] ?? 0
      a.time = ((phase+left-oldLeft+1)%1) * this.duration
    }
    this.firstFrame = !sameStride
  }
  /** Between 60 Hz keys the skin follows rotating bones along arcs. Evaluate
   * the calibrated local translation error without changing the physics root. */
  contactOffset(out: Vector3) {
    out.set(0,0,0)
    for (const [name,action] of this.actions) {
      const table = this.manifest.clips[name].contactOffsets
      if (!table || !action.isScheduled()) continue
      const time = (action.time/action.getClip().duration)*table.length
      const index = Math.floor(time), t = time-index, u = t-.5
      const c = table[index%table.length]
      const gain = action.getEffectiveWeight()*t*(1-t)
      out.x += gain*(c[0]+u*(c[3]+u*c[6]))
      out.y += gain*(c[1]+u*(c[4]+u*c[7]))
      out.z += gain*(c[2]+u*(c[5]+u*c[8]))
    }
    return out
  }
  private layer(bone: Object3D | undefined, axis: Vector3, radians: number) {
    if (!bone || !bone.parent || Math.abs(radians) < .00001) return
    if (!this.additive.has(bone)) this.additive.set(bone,bone.quaternion.clone())
    // Parent-space conversion works even when bone local axes differ from the GLB scene axes.
    this.root.getWorldQuaternion(this.rotation)
    this.tempAxis.copy(axis).applyQuaternion(this.rotation)
    bone.parent.getWorldQuaternion(this.parentQ)
    this.tempAxis.applyQuaternion(this.parentQ.invert())
    bone.quaternion.premultiply(this.rotation.setFromAxisAngle(this.tempAxis,radians))
  }
  update(dt: number, speed: number, lookYaw: number, turnRate: number, vy = 0, lookPitch = 0): Step[] {
    for (const [bone,q] of this.additive) bone.quaternion.copy(q)
    this.additive.clear()
    if (this.fading) {
      this.elapsed += dt
      const t = MathUtils.smoothstep(this.elapsed/this.fading,0,1)
      for (const [name, start] of this.from) {
        if (name === this.current) continue
        const a = this.actions.get(name)!
        if (t >= 1) a.stop()
        else a.setEffectiveWeight(start*(1-t))
      }
      this.currentAction.setEffectiveWeight((this.from.get(this.current) ?? 0)*(1-t)+t)
      if (t >= 1) { this.fading = 0; this.from.clear() }
    }
    for (const [name,a] of this.actions) {
      if (!a.isScheduled()) continue
      a.timeScale = gait.has(name) ? speed/(this.manifest.clips[name].nominalSpeed*this.root.scale.y) :
        name === 'Jump_Air_Loop' ? 1+MathUtils.clamp(vy*.04,-.28,.28) : 1
    }
    const before = this.phase, advance = this.currentAction.timeScale * dt / this.duration
    this.mixer.update(dt)
    const steps: Step[] = []
    // Count phase crossings even if a whole frame straddles the end of the clip.
    if (gait.has(this.current) && advance > 0) {
      const end = before+advance
      for (const side of ['L','R'] as const) {
        for (const phase of this.spec.footstepPhases[side]) {
          let trigger = phase
          if (trigger <= before+1e-8 && !(this.firstFrame && before === 0)) trigger++
          for (;trigger <= end+1e-8; trigger++)
            steps.push({clip:this.current,side,phase})
        }
      }
    }
    this.firstFrame = false
    const allow = !/Bike|Roll|Turn_|LookAround/.test(this.current)
    this.look = MathUtils.damp(this.look,allow ? MathUtils.clamp(lookYaw,-this.maxYaw,this.maxYaw) : 0,10,dt)
    this.nod = MathUtils.damp(this.nod,allow ? MathUtils.clamp(lookPitch,-this.maxPitch,this.maxPitch) : 0,10,dt)
    this.lean = MathUtils.damp(this.lean,allow ?
      MathUtils.clamp(turnRate*speed*.007,-.18,.18) : 0,11,dt)
    this.layer(this.chest,axes.forward,-this.lean)
    this.layer(this.head,axes.right,this.nod)
    this.layer(this.head,axes.up,this.look)
    return steps
  }
  dispose() {
    for (const [bone,q] of this.additive) bone.quaternion.copy(q)
    this.mixer.stopAllAction(); this.mixer.uncacheRoot(this.root)
  }
}
