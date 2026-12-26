import * as T from 'three'
import type { GLTF } from 'three/addons/loaders/GLTFLoader.js'
import { makeGLTFLoader } from './bikeLoader'
import { disposeModel } from './bike'
import { assetBase, type Frame, type Track } from './track'
import type { RainRoad } from './road'
import { roster } from './roster'

const { clamp, damp, lerp } = T.MathUtils
const turn = 2 * Math.PI

// Body and vehicle atlases are independent in all nine production GLBs.
// Vehicle_Root itself carries P1's skin. Preserve the wheel pivots and
// their world matrices before discarding that skin and the rider sockets.
function unmount(root: T.Object3D) {
  const skins: T.SkinnedMesh[] = []
  root.traverse(node => { if (node instanceof T.SkinnedMesh) skins.push(node) })
  for (const body of skins) {
    for (const part of [...body.children]) body.parent!.attach(part)
    body.removeFromParent()
    disposeModel(body)
  }
  const rider = root.getObjectByName('Rider_Root')
  if (rider) {
    rider.visible = false
    rider.removeFromParent()
    disposeModel(rider)
  }
  for (const pivot of ['FrontFork_Pivot', 'FrontWheel_Pivot', 'RearWheel_Pivot']) {
    if (!root.getObjectByName(pivot)) throw Error('缺少座驾节点 ' + pivot)
  }
}

function idlePerformance({ scene, animations }: Pick<GLTF,'scene'|'animations'>) {
  const mixer = new T.AnimationMixer(scene)
  const clip = (name: string) => {
    const action = T.AnimationClip.findByName(animations, name)
    if (!action) throw Error('缺少待机动作 ' + name)
    return mixer.clipAction(action)
  }
  const breath = clip('Idle_Breath').play()
  const look = clip('Idle_LookAround').setLoop(T.LoopOnce, 1)
  look.clampWhenFinished = true
  const fade = .32
  let next = 2 * breath.getClip().duration, looking = false
  return {
    get action() { return (looking ? look : breath).getClip().name },
    advance(dt: number) {
      if (!looking && mixer.time >= next) {
        look.reset().play().crossFadeFrom(breath, fade, false)
        looking = true
      } else if (looking && look.time >= look.getClip().duration - fade) {
        breath.reset().play().crossFadeFrom(look, fade, false)
        looking = false
        next = mixer.time + 2 * breath.getClip().duration
      }
      mixer.update(dt)
    },
    stop() { mixer.stopAllAction(); mixer.uncacheRoot(scene) }
  }
}

function prepare(gltf: GLTF, bike: boolean) {
  const { scene } = gltf
  if (bike) unmount(scene)
  scene.updateMatrixWorld(true)
  // Precise expansion includes the bind matrices of the 36-joint body.
  const box = new T.Box3().setFromObject(scene, true)
  scene.position.y -= box.min.y
  const height = box.max.y - box.min.y
  scene.updateMatrixWorld(true)
  return { animations: gltf.animations, scene, height, floor: box.setFromObject(scene, true).min.y }
}

type Exhibit = ReturnType<typeof prepare>

// The seven suits have different stances. Measure their two sole contact
// regions in bind pose; the idle clips leave the supporting feet planted.
function soles(scene: T.Object3D) {
  const bounds = [new T.Box3(), new T.Box3()]
  const p = new T.Vector3()
  scene.traverse(mesh => {
    if (!(mesh instanceof T.Mesh)) return
    const vertices = mesh.geometry.attributes.position.count
    for (let i=0; i<vertices; i++) {
      mesh.getVertexPosition(i,p).applyMatrix4(mesh.matrixWorld)
      if (p.y < .025) bounds[+(p.x > 0)].expandByPoint(p)
    }
  })
  return bounds.map(b => {
    const center = b.getCenter(new T.Vector3()), size = b.getSize(new T.Vector3())
    return new T.Vector4(center.x, center.z, 1/(.06+size.x*.48), 1/(.065+size.z*.48))
  })
}

function contactShadow() {
  const mat = new T.ShaderMaterial({
    transparent: true, depthWrite: false,
    uniforms: { feet: { value: [new T.Vector4(), new T.Vector4()] } },
    vertexShader: `varying vec2 road;
      void main() {
        road=position.xy*vec2(1.,-1.);
        gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
      }`,
    fragmentShader: `uniform vec4 feet[2]; varying vec2 road;
      float footOcclusion(vec4 foot) {
        vec2 v=(road-foot.xy)*foot.zw;
        return exp(-dot(v,v));
      }
      void main(){
        vec2 v=road*vec2(2.5,3.6);
        float shade=.26*exp(-dot(v,v))+.77*max(footOcclusion(feet[0]),footOcclusion(feet[1]));
        gl_FragColor=vec4(.001,.002,.005,min(.93,shade));
      }`
  })
  const mesh = new T.Mesh(new T.PlaneGeometry(2, 1.6), mat)
  mesh.rotation.x = -Math.PI/2
  mesh.position.y = .001
  return mesh
}

// Screen coordinates describe the optical axis. An off-axis frustum keeps
// the visor square to the viewer without putting it under the dossier.
function framing(lens: number, h: number) {
  switch (lens) {
    case 1: return { fov: 38, distance: 1.69, aim: .65, x: .64, y: .70, yaw: .09, pitch: .089, bike: 0 }
    case 2: return { fov: 44, distance: Math.max(3.15, h*1.81), aim: .50, x: .535, y: .461, yaw: .08, pitch: -.06, bike: 0 }
    case 3: return { fov: 39, distance: 3.46, aim: .30, x: .67, y: .554, yaw: 1.86, pitch: -.034, bike: 1 }
    default: return { fov: 34.8, distance: 1.16, aim: .84, x: .639, y: .555, yaw: .115, pitch: -.08, bike: 0 }
  }
}
const channels = Object.keys(framing(0,1)) as (keyof ReturnType<typeof framing>)[]

export class Showroom {
  private readonly loader = makeGLTFLoader()
  private readonly cache = new Map<string, Promise<Exhibit>>()
  private readonly group = new T.Group()
  private readonly roadFrame: Frame
  private readonly front = new T.Vector3()
  private readonly rear = new T.Vector3()
  private readonly tail = new T.Vector3()
  private readonly seal = new T.Vector3()
  private readonly away = new T.Vector3(0,-1000,0)
  private readonly actor = new T.Group()
  private readonly shadow = contactShadow()
  private readonly parked = new T.Group()
  private readonly lights = new T.Group()
  private readonly rim = new T.PointLight(0xff2a4b, 19, 6)
  private readonly back = new T.PointLight(0xffb860, 18, 6)
  private readonly pivot = new T.Vector3()
  private readonly offset = new T.Vector3()
  private readonly frame = framing(0, 1.78)
  private target = framing(0, 1.78)
  private portrait?: Exhibit
  private machine?: Exhibit
  private idle?: ReturnType<typeof idlePerformance>
  private events?: AbortController
  private saved?: { near: number, fov: number }
  private serial = 0
  private ready = false
  private clock = 0
  private index = -1
  private model = ''
  private lens = 0
  private zoom = 1
  private zoomGoal = 1
  private finger = -1
  private x = 0
  private y = 0

  constructor(private scene: T.Scene, private camera: T.PerspectiveCamera, track: Track, private canvas: HTMLElement) {
    const f = track.sample(16)
    this.group.position.copy(f.p).addScaledVector(f.right, -4.05)
    this.group.quaternion.setFromRotationMatrix(new T.Matrix4().makeBasis(f.right, f.normal, f.t.clone().negate()))
    this.actor.rotation.y = Math.PI
    this.parked.position.set(1.14, 0, -1.42)
    this.parked.rotation.y = -2.4
    this.roadFrame = f
    f.t.applyAxisAngle(f.normal, this.parked.rotation.y)
    f.right.applyAxisAngle(f.normal, this.parked.rotation.y)
    const key = new T.PointLight(0xbcefff, 27, 7)
    key.position.set(-1.36, 2.18, 1.72)
    this.rim.position.set(1.36, 2.12, -.81)
    this.lights.add(key, this.rim, this.back)
    this.group.add(this.lights, this.actor, this.parked)
  }

  private listen() {
    const el = this.canvas
    this.events = new AbortController()
    const { signal } = this.events
    el.addEventListener('pointerdown', e => {
      if (e.button !== 0 || this.finger !== -1) return
      this.finger = e.pointerId
      this.x = e.clientX
      this.y = e.clientY
      el.setPointerCapture(e.pointerId)
    }, { signal })
    el.addEventListener('pointermove', e => {
      if (this.finger !== e.pointerId) return
      this.target.yaw -= (e.clientX - this.x) * .009
      this.target.pitch = clamp(this.target.pitch + (e.clientY - this.y) * .005, -.32, .73)
      this.x = e.clientX
      this.y = e.clientY
    }, { signal })
    el.addEventListener('lostpointercapture', () => { this.finger = -1 }, { signal })
    el.addEventListener('wheel', e => {
      e.preventDefault()
      const px = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 600 : 1)
      this.zoomGoal = clamp(this.zoomGoal * Math.exp(px * .001), .58, 2.25)
    }, { signal, passive: false })
  }

  private load(path: string, bike: boolean) {
    const cached = this.cache.get(path)
    if (cached) return cached
    const request = this.loader.loadAsync(new URL(path, assetBase).href).then(gltf => {
      try { return prepare(gltf, bike) }
      catch (e) { disposeModel(gltf.scene); throw e }
    })
    this.cache.set(path, request)
    request.catch(() => { if (this.cache.get(path) === request) this.cache.delete(path) })
    return request
  }

  async select(index: number, model: string, lens = 0) {
    const sequence = ++this.serial
    const member = roster[index]
    this.ready = false
    if (!this.events) {
      this.saved = { near: this.camera.near, fov: this.camera.fov }
      this.listen()
      this.scene.add(this.group)
      this.clock = 0
      Object.assign(this.frame, framing(1, member.height))
    }
    this.focus(lens)
    const [portrait, machine] = await Promise.all([
      this.load(index ? 'rivals/standing/' + member.file : 'character/' + member.file, false),
      this.load(index ? 'rivals/' + member.file : 'vehicles/' + model + '.glb', true)
    ])
    if (sequence !== this.serial) return
    // Changing a model while already looking at the same lens still gets
    // a short settling move. Avoid carrying a zoomed-in crop to a new face.
    if (this.machine && this.machine !== machine) {
      if (this.lens === 3 && this.frame.bike > .9) {
        this.frame.yaw += .18
        this.frame.distance += .36
      } else if (this.lens === 0 && this.frame.distance < 1.32) {
        this.frame.distance = 1.32
      }
      this.zoom = Math.max(1, this.zoom)
    }
    if (portrait !== this.portrait) {
      this.idle?.stop()
      this.portrait = portrait
      portrait.scene.updateMatrixWorld(true)
      this.shadow.material.uniforms.feet.value = soles(portrait.scene)
      this.actor.clear().add(portrait.scene, this.shadow)
      this.idle = index === 0 ? idlePerformance(portrait) : undefined
      this.rim.color.set(member.glow)
    }
    this.machine = machine
    this.parked.clear().add(machine.scene)
    this.group.updateMatrixWorld(true)
    this.index = index
    this.model = index ? member.model : model
    // The car is stationary on the level starting straight. Sample the
    // pivots only on replacement and use the same seal anchors as Bike.
    machine.scene.getObjectByName('FX_Taillight')!.getWorldPosition(this.tail)
    machine.scene.getObjectByName('FrontWheel_Pivot')!.getWorldPosition(this.front)
    machine.scene.getObjectByName('RearWheel_Pivot')!.getWorldPosition(this.rear)
    this.front.y = this.rear.y = this.group.position.y
    const heavy = this.model === 'M6', courier = this.model === 'M1'
    this.parked.localToWorld(this.seal.set(0, heavy ? .4199 : courier ? 1.004 : .93,
      heavy ? .938267 : courier ? 1.174 : 1.048))
    this.target.distance = framing(this.lens, portrait.height).distance
    this.ready = true
  }

  lamps(road: RainRoad, time: number) {
    const frame = this.roadFrame, off = this.away
    if (this.machine && this.parked.visible) {
      road.lamps(frame, this.tail, this.seal, this.rear, false, time, this.model === 'M6', this.front, frame.right)
    } else road.lamps(frame, off, off, off, false, time, false, off, frame.right)
  }

  focus(lens: number) {
    this.lens = lens
    this.target = framing(lens, this.portrait?.height ?? 1.78)
    // Always return by the shortest arc, even after multiple full turns.
    this.target.yaw += turn * Math.round((this.frame.yaw - this.target.yaw) / turn)
    this.zoomGoal = 1
  }

  update(dt: number) {
    if (!this.events) return
    this.clock += dt
    this.idle?.advance(dt)
    const c = this.camera, f = this.frame, h = this.portrait?.height ?? 1.78
    for (const k of channels) f[k] = damp(f[k], this.target[k], 8.8, dt)
    this.zoom = damp(this.zoom, this.zoomGoal, 10, dt)
    const yaw = f.yaw + .009 * Math.sin(.8 * this.clock)
    const pitch = f.pitch + .004 * Math.sin(.73 * this.clock)
    const narrow = Math.max(1, 1.6 / c.aspect)
    const distance = Math.min(4.6, f.distance * narrow * this.zoom + .015 * Math.sin(1.13 * this.clock))
    this.pivot.copy(this.parked.position).multiplyScalar(f.bike)
    this.pivot.y = lerp(f.aim * h, (this.machine?.height ?? 1) * .49, f.bike)
    this.lights.position.copy(this.pivot).setY(-.5 * f.bike)
    this.lights.rotation.y = yaw - .115
    this.back.position.set(-.8 + .95*f.bike, 2.37 + .3*f.bike, -1.49 - .37*f.bike)
    this.back.intensity = 18 - 8*f.bike
    this.offset.setFromSphericalCoords(distance, Math.PI/2 - pitch, yaw)
    this.offset.y = Math.max(this.offset.y, .135 - this.pivot.y)
    this.offset.add(this.pivot)
    // Both exhibits stay visible at every preset. Only cull an intervening
    // object when the viewer orbits through the space it occupies.
    this.actor.visible = f.bike < .47 || this.offset.x > .62 || this.offset.z < -.68
    this.parked.visible = f.bike > .1 || this.offset.y > 1.38 ||
      this.offset.x < .19 || this.offset.z > -.22
    c.position.copy(this.offset).applyQuaternion(this.group.quaternion).add(this.group.position)
    this.pivot.applyQuaternion(this.group.quaternion).add(this.group.position)
    c.up.set(0, 1, 0)
    c.lookAt(this.pivot)
    c.near = .075
    c.fov = f.fov
    c.setViewOffset(c.aspect, 1, (.5 - f.x) * c.aspect, .5 - f.y, c.aspect, 1)
    c.updateMatrixWorld()
  }

  hide() {
    if (!this.events) return
    ++this.serial
    if (this.finger !== -1 && this.canvas.hasPointerCapture(this.finger)) this.canvas.releasePointerCapture(this.finger)
    this.finger = -1
    this.events.abort()
    this.events = undefined
    this.group.removeFromParent()
    this.actor.clear()
    this.shadow.geometry.dispose()
    this.shadow.material.dispose()
    this.parked.clear()
    this.idle?.stop()
    this.idle = this.machine = this.portrait = undefined
    this.index = -1
    this.model = ''
    this.ready = false
    this.zoom = 1
    Object.assign(this.camera, this.saved)
    this.camera.clearViewOffset()
    // Pending requests own their decoded scene, including late arrivals.
    for (const request of this.cache.values()) request.then(g => disposeModel(g.scene), () => {})
    this.cache.clear()
  }

  get state() {
    let passengers = 0
    this.machine?.scene.traverseVisible(node => {
      if (node.name === 'Rider_Root' || node instanceof T.SkinnedMesh) passengers++
    })
    const screen = (y: number) => {
      const p = this.group.position.clone().add(new T.Vector3(0, y, 0)).project(this.camera)
      return [(1 + p.x)/2, (1 - p.y)/2]
    }
    const height = this.portrait?.height ?? 0
    const sole = this.idle ? new T.Box3().setFromObject(this.actor, true).min.y - this.group.position.y : this.portrait?.floor
    return {
      ready: this.ready, index: this.index, model: this.model, lens: this.lens,
      height, footY: sole, bikeFootY: this.machine?.floor, passengers,
      action: this.idle?.action ?? '', lights: this.group.parent ? this.lights.children.length : 0,
      screen: { top: screen(height), visor: screen(.925 * height), feet: screen(0) },
      actorVisible: this.actor.visible, bikeVisible: this.parked.visible,
      distance: this.camera.position.distanceTo(this.pivot), yaw: this.frame.yaw, zoom: this.zoom
    }
  }
}
