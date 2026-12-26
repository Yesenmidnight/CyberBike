import {
  AdditiveBlending, BufferAttribute, BufferGeometry, Color, DoubleSide,
  DynamicDrawUsage, Mesh, MeshBasicMaterial, MeshStandardMaterial, Object3D,
  Points, ShaderMaterial, Vector3
} from 'three'
import type { Manifest, Side, Step } from './AnimationStateMachine'
import type { TrackSurface } from './TrackSurface'

const count = 160, segments = 26
const impact = {walk:.48, run:.71, sprint:.94, land:1.2}
type Impact = keyof typeof impact

/** Wet stone transients. One filtered noise burst, a short sole resonance and a
 * delayed, brighter splash per contact. Audio is allocated on the first gesture. */
class WetStone {
  private ctx?: AudioContext
  private noise?: AudioBuffer
  muted = false
  resume() {
    if (typeof AudioContext === 'undefined' || this.muted) return
    if (!this.ctx) {
      const c = this.ctx = new AudioContext()
      this.noise = c.createBuffer(1,Math.floor(c.sampleRate*.32),c.sampleRate)
      const channel = this.noise.getChannelData(0)
      for (let i=0; i<channel.length; i++) channel[i] = Math.random()*2-1
    }
    if (this.ctx.state === 'suspended') void this.ctx.resume().catch(()=>{})
  }
  play(type: Impact, side: Side) {
    const c = this.ctx
    if (this.muted || !c || !this.noise || c.state !== 'running') return
    const power = impact[type], start = c.currentTime
    const pan = c.createStereoPanner()
    pan.pan.value = side === 'L' ? -.15 : .15
    pan.connect(c.destination)
    const tone = c.createOscillator(), body = c.createGain()
    tone.frequency.setValueAtTime(158-27*power+Math.random()*22,start)
    tone.frequency.exponentialRampToValueAtTime(51,start+.078)
    body.gain.setValueAtTime(.0001,start)
    body.gain.exponentialRampToValueAtTime(.125*power,start+.006)
    body.gain.exponentialRampToValueAtTime(.0001,start+.13)
    tone.connect(body).connect(pan)
    tone.start(start); tone.stop(start+.136)
    for (let i=0; i<3; i++) {
      const noise = c.createBufferSource(), filter = c.createBiquadFilter(), env = c.createGain()
      noise.buffer = this.noise
      noise.playbackRate.value = .91+Math.random()*.17
      filter.type = 'bandpass'
      filter.frequency.value = [600,2450,6400][i]*(.86+Math.random()*.24)
      filter.Q.value = i === 0 ? .67 : 1.25
      const at = start + [0,.008,.028][i], duration = [.1,.084,.1+.086*power][i]
      env.gain.setValueAtTime(.0001,at)
      env.gain.exponentialRampToValueAtTime([.37,.18,.091][i]*power,at+.005)
      env.gain.exponentialRampToValueAtTime(.0001,at+duration)
      noise.connect(filter).connect(env).connect(pan)
      noise.start(at,.036*Math.random()); noise.stop(at+duration+.002)
      if (i === 2) noise.onended = () => pan.disconnect()
    }
  }
  dispose() { if (this.ctx) void this.ctx.close() }
}

/** Two pooled GPU batches irrespective of the particle count. The ribbon samples
 * stay in world space so they follow a turn instead of swinging around the actor. */
export class FootstepAudioAndFX {
  readonly audio = new WetStone()
  private feet: Partial<Record<Side,Object3D>>
  private socket?: Object3D
  private materials = new Map<MeshStandardMaterial,number>()
  private positions = new Float32Array(count*3)
  private velocity = new Float32Array(count*3)
  private life = new Float32Array(count)
  private floor = new Float32Array(count)
  private drops: Points<BufferGeometry,ShaderMaterial>
  private trail: Mesh<BufferGeometry,MeshBasicMaterial>
  private ribbon = new Float32Array(segments*2*2*3)
  private colors = new Float32Array(segments*2*2*3)
  private history = Array.from({length:segments}, () => ({
    p:new Vector3(), x:new Vector3(), t:-10, power:0
  }))
  private clock = 0
  private cursor = 0
  private index = 0
  private tmp = new Vector3()
  private cool = new Color(0x50eaff)
  private right = new Vector3()
  constructor(scene: Object3D, private actor: Object3D, private track: TrackSurface,
              private overload?: Manifest['overload']) {
    this.feet = {
      L:actor.getObjectByName('Socket_Foot_L') ?? actor.getObjectByName('Foot_L'),
      R:actor.getObjectByName('Socket_Foot_R') ?? actor.getObjectByName('Foot_R')
    }
    this.socket = actor.getObjectByName(overload?.socket ?? 'Socket_Spine_FX') ?? actor.getObjectByName('Chest')
    actor.traverse(obj => {
      if (!(obj instanceof Mesh)) return
      for (const m of (Array.isArray(obj.material) ? obj.material : [obj.material])) {
        if (m instanceof MeshStandardMaterial && (!overload || m.name === overload.material)
          && (m.emissiveMap || m.emissive.getHex() !== 0))
          this.materials.set(m,m.emissiveIntensity)
      }
    })
    const geometry = new BufferGeometry()
    geometry.setAttribute('position',new BufferAttribute(this.positions,3).setUsage(DynamicDrawUsage))
    geometry.setAttribute('life',new BufferAttribute(this.life,1).setUsage(DynamicDrawUsage))
    const material = new ShaderMaterial({
      transparent:true,depthWrite:false,blending:AdditiveBlending,
      vertexShader:`
        attribute float life;
        varying float alpha;
        void main(){
          vec4 p=modelViewMatrix*vec4(position,1.);
          alpha=smoothstep(.0,.085,life);
          gl_Position=projectionMatrix*p;
          gl_PointSize=alpha*clamp(14./max(.1,-p.z),1.,7.);
        }`,
      fragmentShader:`
        varying float alpha;
        void main(){
          float r=length(gl_PointCoord-.5);
          gl_FragColor=vec4(.46,.83,1.,alpha*(1.-smoothstep(.05,.5,r))*.72);
        }`
    })
    this.drops = new Points(geometry,material)
    const geo = new BufferGeometry(), indices:number[] = []
    geo.setAttribute('position',new BufferAttribute(this.ribbon,3).setUsage(DynamicDrawUsage))
    geo.setAttribute('color',new BufferAttribute(this.colors,3).setUsage(DynamicDrawUsage))
    for (let side=0; side<2; side++) for (let i=0; i<segments-1; i++) {
      const k = (side*segments+i)*2
      indices.push(k,k+1,k+2,k+1,k+3,k+2)
    }
    geo.setIndex(indices)
    this.trail = new Mesh(geo,new MeshBasicMaterial({
      blending:AdditiveBlending,transparent:true,opacity:.84,side:DoubleSide,depthWrite:false,vertexColors:true
    }))
    this.trail.name = 'P1 • spinal ion wake'; this.drops.name = 'P1 • rain spray'
    this.trail.visible = this.drops.visible = this.trail.frustumCulled = this.drops.frustumCulled = false
    scene.add(this.trail,this.drops)
  }
  reset() {
    this.life.fill(0)
    for (const sample of this.history) sample.t = -10
    this.drops.visible = this.trail.visible = false
  }
  contact(step: Step, s: number) {
    this.emit(step.side,s,step.clip === 'Sprint_Turbo' ? 'sprint' : step.clip === 'Run_Fwd' ? 'run' : 'walk')
  }
  landing(s: number) {
    this.emit('L',s,'land'); this.emit('R',s,'land',false)
  }
  private emit(side: Side, s: number, type: Impact, audible = true) {
    const socket = this.feet[side]
    if (!socket) return
    const p = socket.getWorldPosition(this.tmp), h = this.track.contact(p,s)
    if (!h) return
    if (audible) this.audio.play(type,side)
    const energy = impact[type]
    for (let i=0; i<Math.round(27*energy); i++) {
      const j = this.index++%count, k = 3*j
      const angle = Math.random()*Math.PI*2, radius = .024+Math.random()*.045
      const speed = (.25+Math.random()*1.3)*energy
      this.positions[k] = p.x+Math.cos(angle)*radius
      this.positions[k+1] = h.height+.018
      this.positions[k+2] = p.z+Math.sin(angle)*radius
      this.velocity[k] = speed*Math.cos(angle)
      this.velocity[k+1] = (Math.random()*1.68+.55)*energy
      this.velocity[k+2] = speed*Math.sin(angle)
      this.life[j] = .24+.12*Math.random()
      this.floor[j] = h.height
    }
  }
  update(dt: number, power: number) {
    let active = false
    for (let j=0; j<count; j++) {
      if (this.life[j] <= 0) continue
      const k = j*3
      this.velocity[k+1] -= 12.4*dt
      for (let a=0;a<3;a++) this.positions[k+a] += this.velocity[k+a]*dt
      this.life[j] = this.positions[k+1] < this.floor[j] ? 0 : Math.max(0,this.life[j]-dt)
      active = true
    }
    this.drops.visible = active
    if (active) {
      this.drops.geometry.attributes.position.needsUpdate = true
      this.drops.geometry.attributes.life.needsUpdate = true
    }
    for (const [m,base] of this.materials) m.emissiveIntensity =
      (this.overload?.baseStrength ?? base)*(1-power) + (this.overload?.peakStrength ?? base*2.55)*power
    this.clock += dt
    if (!this.socket) return
    const prev = this.history[this.cursor]
    if (this.clock-prev.t >= 1/120-1e-7) {
      this.cursor = (this.cursor+1)%segments
      const sample = this.history[this.cursor]
      this.socket.getWorldPosition(sample.p)
      sample.x.copy(this.right.set(1,0,0).applyQuaternion(this.actor.quaternion))
      sample.t = this.clock; sample.power = power
    }
    this.trail.visible = power > .01 || prev.power > .01
    if (!this.trail.visible) return
    for (let side=0; side<2; side++) {
      let last = this.history[this.cursor]
      for (let i=0; i<segments; i++) {
        const sample = this.history[(this.cursor-i+segments)%segments]
        const t = Math.min(1,(this.clock-sample.t)/.204)
        if (t<1) last = sample
        const fade = (1-t)**1.5*sample.power
        for (let edge=0; edge<2; edge++) {
          const at = ((side*segments+i)*2+edge)*3
          const lateral = (side ? 1 : -1)*(.102+t*.113)+(edge ? 1 : -1)*.022*fade
          this.tmp.copy(last.p).addScaledVector(last.x,lateral)
          this.tmp.y += .08*t
          this.tmp.toArray(this.ribbon,at)
          this.colors[at] = this.cool.r*fade
          this.colors[at+1] = this.cool.g*fade*1.7
          this.colors[at+2] = this.cool.b*fade*2.25
        }
      }
    }
    this.trail.geometry.attributes.position.needsUpdate = true
    this.trail.geometry.attributes.color.needsUpdate = true
  }
  dispose() {
    this.audio.dispose()
    for (const [m,base] of this.materials) m.emissiveIntensity = base
    for (const o of [this.drops,this.trail]) {
      o.removeFromParent(); o.geometry.dispose(); o.material.dispose()
    }
  }
}
