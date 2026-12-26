import * as T from 'three'
import { makeGLTFLoader } from './bikeLoader'
import { fallbackBike } from './bikeFallback'
import { finishVehicle } from './finishVehicle'
import { getDetail } from './surfaces'
import { TyreSupport } from './tyreSupport'
import { Suspension } from './suspension'
import { presets as defaults, type Handling, type Ride } from './ride'
import { assetBase } from './track'
import { roster } from './roster'
import { raceTuck } from './tuck'
import type { StrikePose } from './combat'

export interface VehicleEntry {
  id: string
  glb?: string
  url?: string
  file?: string
  label?: string
  frontWheelRadius?: number
  rearWheelRadius?: number
  wheelbase?: number
  steerAxis?: number[]
  maxSteerDeg?: number
  handling?: Handling
}

const axle = new T.Vector3(1,0,0), spin = new T.Quaternion()
const tau = 2*Math.PI, steerDefault=[0,.87993342,.47509709]
const hot = new T.Color(1, .015, .002)

export function disposeModel(root:T.Object3D) {
  const resources = new Set<T.BufferGeometry | T.Material | T.Texture>()
  root.traverse(obj=>{
    if(!(obj instanceof T.Mesh)) return
    if(obj instanceof T.SkinnedMesh) obj.skeleton.dispose()
    resources.add(obj.geometry)
    for (const m of Array.isArray(obj.material)?obj.material:[obj.material]) {
      resources.add(m)
      for (const t of Object.values(m)) if(t instanceof T.Texture) resources.add(t)
    }
  })
  for (const item of resources) {
    item.dispose()
    if(item instanceof T.Texture && typeof ImageBitmap!=='undefined' && item.image instanceof ImageBitmap)
      item.image.close()
  }
}

// The rear tread is wider than the front. Fit a support function from each
// tyre's cross section so leaning lifts the bike onto the correct shoulders.
export function tyreProfile(pivot:T.Object3D, radius:number) {
  const profile = new Float32Array(192)
  const shell:number[]=[]
  const p = new T.Vector3(), matrix = new T.Matrix4()
  pivot.updateWorldMatrix(true,true)
  const inverse = pivot.matrixWorld.clone().invert()
  pivot.traverse(o=>{
    if(!(o instanceof T.Mesh)) return
    const positions = o.geometry.attributes.position
    matrix.multiplyMatrices(inverse,o.matrixWorld)
    for(let i=0;i<positions.count;i++) {
      p.fromBufferAttribute(positions,i).applyMatrix4(matrix)
      const bin = Math.round(Math.abs(p.x)*1000)
      const r = Math.hypot(p.y,p.z)
      if(r>radius*.70) shell.push(p.x,p.y,p.z)
      if(bin<profile.length && r<=radius+.005 && r>profile[bin]) profile[bin]=r
    }
  })
  profile[0]=radius
  // Interpolate by the projection of the rolling axis on the road normal.
  const support = new Float32Array(101), offset = new Float32Array(101)
  for(let i=0;i<=100;i++) {
    const sin=i/100, cos=Math.sqrt(1-sin*sin)
    for(let j=0;j<profile.length;j++) {
      if(!profile[j]) continue
      const reach = profile[j]*cos + j*.001*sin
      if(reach>support[i]) {
        support[i]=reach
        offset[i]=j*.001*cos+(radius-profile[j])*sin
      }
    }
  }
  const lookup = (lut:Float32Array,s:number)=>{
    const position = Math.min(99.999,Math.abs(s)*100)
    const i = Math.floor(position)
    return T.MathUtils.lerp(lut[i],lut[i+1],position-i)
  }
  return {
    shell:new Float32Array(shell),
    height:(s:number)=>lookup(support,s),
    outside:(s:number)=>Math.sign(s)*lookup(offset,s)
  }
}

// Hiding a bone does not hide the vertices it drives. Sort only P1's triangle
// indices once so cockpit view can omit the helmet with a single draw range.
function helmetRange(mesh:T.SkinnedMesh, head:T.Object3D) {
  const joint = mesh.skeleton.bones.findIndex(b=>b===head)
  const geometry = mesh.geometry, index = geometry.index
  if (joint<0 || !index) return
  const {skinIndex,skinWeight} = geometry.attributes
  const helmet = new Uint8Array(skinIndex.count)
  for (let i=0;i<helmet.length;i++) {
    for (let j=0;j<skinIndex.itemSize;j++) {
      if(skinIndex.getComponent(i,j)===joint && skinWeight.getComponent(i,j)>.25) helmet[i]=1
    }
  }
  const body:number[] = [], visor:number[] = []
  for (let i=0;i<index.count;i+=3) {
    const a=index.getX(i), b=index.getX(i+1), c=index.getX(i+2)
    const group = helmet[a]||helmet[b]||helmet[c] ? visor : body
    group.push(a,b,c)
  }
  index.set(body)
  index.set(visor,body.length)
  index.needsUpdate=true
  const bodyCount=body.length, fullCount=index.count
  return (cockpit:boolean)=>geometry.setDrawRange(0,cockpit ? bodyCount : fullCount)
}

// The shipped P1 is a baked crouch with only torso and helmet joints.
// A chassis-space bone holds the rider's grip, seat and peg contacts.
// Transfer only the torso weight, keeping the original helmet blend intact.
function pinRider(mesh:T.SkinnedMesh, rider:T.Object3D, head:T.Object3D) {
  const old=mesh.skeleton
  if(old.bones.length!==2 || old.bones[0]!==rider || old.bones[1]!==head ||
     rider.parent!==mesh || !mesh.bindMatrix.equals(new T.Matrix4()))return false
  const fixed=new T.Bone()
  fixed.name='Rider_Chassis_Contact'
  mesh.add(fixed)
  const {skinIndex,skinWeight,position}=mesh.geometry.attributes
  const smooth=T.MathUtils.smoothstep
  for(let i=0;i<position.count;i++) {
    const x=Math.abs(position.getX(i)), y=position.getY(i), z=position.getZ(i)
    const wrist=smooth(x,.205,.285)*(1-smooth(z,-.245,-.025))
    const mobility=smooth(y,.875,1.105)*(1-wrist)
    let helmet=0
    for(let k=0;k<4;k++)if(skinIndex.getComponent(i,k)===1)helmet+=skinWeight.getComponent(i,k)
    const torso=(1-helmet)*mobility
    skinIndex.setXYZW(i,0,1,2,0)
    skinWeight.setXYZW(i,torso,helmet,1-helmet-torso,0)
  }
  skinIndex.needsUpdate=skinWeight.needsUpdate=true
  mesh.skeleton=new T.Skeleton([...old.bones,fixed],[...old.boneInverses,new T.Matrix4()])
  old.dispose()
  return true
}

// Bind by named pivots. Preserve the authored basis, including glTF import rotations.
function bind(model:T.Object3D, entry:VehicleEntry, source='') {
  const named = (n:string)=>model.getObjectByName(n)
  const pivot = (n:string) => {
    const part = named(n)
    if (!part) throw new Error(entry.id+' 缺少节点 '+n)
    return {part, rest:part.quaternion.clone(), origin:part.position.clone()}
  }
  const fork = pivot('FrontFork_Pivot'), front = pivot('FrontWheel_Pivot')
  const rear = pivot('RearWheel_Pivot'), rider = named('Rider_Root')
  const head = named('Rider_Head_Pivot') ? pivot('Rider_Head_Pivot') : undefined
  const shell = named('Vehicle_Root')
  const setCockpit = shell instanceof T.SkinnedMesh && head ? helmetRange(shell,head.part) : undefined
  const pinned=!!(shell instanceof T.SkinnedMesh && rider && head && pinRider(shell,rider,head.part))
  const classic = entry.id==='M6'
  const anchors:Record<string,T.Object3D> = {}
  function anchor(name:string,x:number,y:number,z:number) {
    let o = named(name)
    if(!o) {
      o = new T.Object3D()
      o.name = name
      o.position.set(x,y,z)
      model.add(o)
    }
    anchors[name] = o
  }
  anchor('FX_Headlight',0,classic?.864:.81,classic?-.863:-.985)
  anchor('FX_Taillight',0,.851,classic?1.1:entry.id==='M1'?1.14:1.048)
  anchor('FX_Exhaust_L',classic?-.269:-.188,classic?.428:.814,classic?1.104:.995)
  anchor('FX_Exhaust_R',classic?.269:.188,classic?.428:.814,classic?1.104:.995)
  anchor('FX_RearTire_Contact',0,0,.921)
  // M6 V2 carries two low cases. Their cyan inlays are centred at
  // x=±0.435 m. Only the procedural stand-in still has a high rear chest.
  if(classic && source) anchor('FX_Seal',0,.4199,.938267)
  else anchor('FX_Seal',0,classic?1.047:entry.id==='M1'?1.004:.93,
    classic?1.114:entry.id==='M1'?1.174:1.048)

  const brakes = new Set<T.MeshStandardMaterial|T.MeshBasicMaterial>()
  const tailPoint={value:new T.Vector3()}, tailPower={value:6}
  const surfaces = new Set<T.MeshStandardMaterial>()
  const roadAxes={value:new T.Matrix3()}, windows={value:1}
  model.traverse(o=>{
    if (!(o instanceof T.Mesh)) return
    for(const m of Array.isArray(o.material)?o.material:[o.material]) {
      const lamp=/brake|taillight|tail_lamp|(^|[_. -])tail($|[_. -])/i.test(m.name)
      if(lamp && m instanceof T.MeshBasicMaterial) brakes.add(m)
      if(!(m instanceof T.MeshStandardMaterial)) continue
      surfaces.add(m)
      if(lamp && !m.emissiveMap) {
        if(Math.max(m.emissive.r,m.emissive.g,m.emissive.b)<.05) m.emissive.copy(hot)
        brakes.add(m)
      }
    }
  })
  // Some exports pack the lens into a shared PBR atlas. Brighten its red
  // emitters only within the lamp housing, leaving the jacket and rims alone.
  for(const m of surfaces) {
    m.onBeforeCompile=shader=>{
      Object.assign(shader.uniforms,{tailPoint,tailPower,roadAxes,windows})
      shader.fragmentShader=`
        uniform vec3 tailPoint;
        uniform float tailPower;
        uniform mat3 roadAxes;
        uniform float windows;
      `+shader.fragmentShader.replace('#include <emissivemap_fragment>',`
        #include <emissivemap_fragment>
        float redExcess=totalEmissiveRadiance.r-2.*max(totalEmissiveRadiance.g,totalEmissiveRadiance.b);
        float toLens=length(vViewPosition+(viewMatrix*vec4(tailPoint,1.)).xyz);
        float lampMask=smoothstep(.015,.15,redExcess)*(1.-smoothstep(.18,.30,toLens));
        totalEmissiveRadiance*=mix(1.,max(1.,tailPower/max(.15,totalEmissiveRadiance.r)),lampMask);
      `).replace('#include <lights_fragment_end>',`
        #include <lights_fragment_end>
        // Roofline apertures, evaluated only in the glossy reflection lobe.
        vec3 eye=normalize(vViewPosition);
        vec3 ray=roadAxes*inverseTransformDirection(reflect(-eye,normal),viewMatrix);
        float ax=abs(ray.x);
        float aperture=ray.y-.23*ax;
        float spread=.07+roughnessFactor*roughnessFactor*.72;
        float strip=exp(-aperture*aperture/(spread*spread))*smoothstep(.1,.74,ax);
        vec3 warm=vec3(1.,.39,.105)*windows;
        vec3 cool=vec3(.12,.43,.64);
        vec3 F0=mix(vec3(.04),diffuseColor.rgb,metalnessFactor);
        vec3 fresnel=mix(F0,vec3(1.),pow(1.-clamp(dot(normal,eye),0.,1.),5.));
        reflectedLight.indirectSpecular+=mix(warm,cool,step(0.,ray.x))*fresnel*strip*.17/spread;
      `)
    }
  }
  // The finish extends the lamp and window hooks above instead of replacing them.
  finishVehicle(model,getDetail())
  const axis = new T.Vector3().fromArray(entry.steerAxis || fork.part.userData.steerAxis || steerDefault).normalize()
  const limit = Math.min(23,entry.maxSteerDeg||23)*Math.PI/180
  const rFront=entry.frontWheelRadius||.371, rRear=entry.rearWheelRadius||.392
  return {
    model, source, fork, front, rear, rider, head, setCockpit, anchors, brakes, axis, limit, tailPoint, tailPower, roadAxes, windows,
    pinned,riderRest:rider?.quaternion.clone(),riderOrigin:rider?.position.clone(),
    riderMesh:source ? shell instanceof T.SkinnedMesh ? shell : rider instanceof T.Mesh ? rider : undefined : undefined,
    racingPose:undefined as ReturnType<typeof raceTuck>|undefined,
    rFront, rRear, wheelbase:entry.wheelbase||1.841,
    frontTyre:tyreProfile(front.part,rFront), rearTyre:tyreProfile(rear.part,rRear),
    handling:entry.handling || defaults[entry.id]
  }
}
type Rig=ReturnType<typeof bind>

function exhaust() {
  // Tapered exhaust jet. Its heat and edge opacity fall off towards the tip.
  const shape = new T.CylinderGeometry(.004,.043,1,18,6,true)
    .rotateX(Math.PI*.5).translate(0,0,.5)
  const mat = new T.ShaderMaterial({
    transparent:true, blending:T.AdditiveBlending, depthWrite:false, side:T.DoubleSide,
    uniforms:{pulse:{value:0},edge:{value:new T.Color(.044,.18,2)},core:{value:new T.Color(.38,2.3,3.4)}},
    vertexShader:`
      varying vec2 flow;
      void main() {
        flow=uv;
        gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
      }`,
    fragmentShader:`
      uniform float pulse;
      uniform vec3 edge, core;
      varying vec2 flow;
      void main(){
        float t=flow.y;
        float swirl=.75+.25*cos(31.4*flow.x+8.*t+pulse);
        float heat=1.-smoothstep(.0,.85,t);
        vec3 c=mix(edge,core,heat*heat);
        gl_FragColor=vec4(c,.78*swirl*(1.-t));
      }`
  })
  mat.forceSinglePass=true
  return new T.Mesh(shape,mat)
}

export class Bike {
  strike: StrikePose|null = null
  readonly root = new T.Group()
  private body = new T.Group()
  private rigs = new Map<string,Rig>()
  private rig!:Rig
  private glb = makeGLTFLoader()
  private beam = new T.SpotLight(0xffe3b4,1200,34,.435,.63,2)
  private jets = [exhaust(),exhaust()]
  private phase = 0
  private glance = new T.Euler(0,0,0,'YXZ')
  private surface=new TyreSupport()
  private suspension=new Suspension()
  private supported=false
  private saddle=new T.Vector3()
  private revision = 0
  private partial = new Map<string,string>()
  private active = ''
  private pilot = 0
  private request = 0
  private rivals = new Map<number, Promise<Rig>>()
  get id() { return this.active }
  get racer() { return this.pilot }
  get ready() { return Boolean(this.rig.source) }
  get handling() { return this.rig.handling }
  get headlight() { return this.beam }
  // Radians, nose up positive. Wheel travel is positive in compression (metres).
  get pitch() { return this.body.rotation.x }
  get suspensionPitch() { return Math.atan2(this.rearTravel-this.frontTravel,this.rig.wheelbase) }
  get frontTravel() { return this.suspension.front }
  get rearTravel() { return this.suspension.rear }
  constructor() {
    this.root.add(this.body, this.beam, this.beam.target, ...this.jets)
    this.beam.position.set(0,.864,-.86)
    this.beam.target.position.set(0,-.33,-11)
    for(const jet of this.jets) jet.visible=false
    this.select('M6')
  }

  async load(entries:VehicleEntry[],resolve:(path:string)=>string) {
    const rev = ++this.revision, errors:unknown[] = []
    // Publish completed vehicles individually, starting with the active chassis.
    const ordered = entries.filter(entry=>Object.hasOwn(defaults,entry.id))
      .sort((a,b)=>Number(b.id===this.id)-Number(a.id===this.id))
    if(!ordered.length) throw new Error('车辆清单尚无可识别的条目')
    for (const entry of ordered) {
      const id = entry.id
      const path = entry.glb || entry.url || entry.file
      if(!path) {
        errors.push(new Error(id+' 缺少 GLB 文件名'))
        continue
      }
      const key = JSON.stringify(entry)
      if(this.partial.get(id)===key) continue
      const url = resolve(path)
      let model:T.Object3D|undefined
      try {
        model = (await this.glb.loadAsync(url)).scene
        if (rev!==this.revision) {
          disposeModel(model)
          return
        }
        const next = bind(model,entry,url)
        const old = this.rigs.get(id)
        this.rigs.set(id,next)
        this.partial.set(id,key)
        if(!this.pilot&&this.id===id) this.activate(id,next,0)
        if(old) disposeModel(old.model)
      } catch (e) {
        if(model) disposeModel(model)
        errors.push(e)
      }
    }
    if(errors.length) throw new AggregateError(errors,'部分车辆尚未就绪 '+errors.map(String).join(' · '))
    this.partial.clear()
  }

  select(id:string) {
    if(!Object.hasOwn(defaults,id)) return
    this.request++
    let rig = this.rigs.get(id)
    if(!rig) {
      rig = bind(fallbackBike(id),{id,glb:''})
      this.rigs.set(id,rig)
    }
    this.activate(id,rig,0)
  }

  // The AI atlases have already released their source attributes. Bind a
  // separate original GLB once per chosen pilot, with all five PBR surfaces
  // and the same steering, suspension and triangle contacts as P1.
  async deploy(index:number, model:string) {
    if(index===0){this.select(model);return}
    const record=roster[index], request=++this.request
    if(!record)throw Error('未知车手 '+index)
    let pending=this.rivals.get(index)
    if(!pending){
      const url=new URL('rivals/'+record.file,assetBase).href
      pending=this.glb.loadAsync(url).then(({scene})=>{
        try {
          if(!scene.getObjectByName('Rider_Root'))throw Error(record.id+' 缺少骑手')
          return bind(scene,{id:record.model},url)
        } catch(e) {disposeModel(scene);throw e}
      }).catch(e=>{this.rivals.delete(index);throw e})
      this.rivals.set(index,pending)
    }
    const rig=await pending
    if(request===this.request)this.activate(record.model,rig,index)
  }

  private activate(id:string,rig:Rig,index:number) {
    this.suspension.reset()
    if(this.rig===rig) return
    this.active=id
    this.pilot=index
    this.rig=rig
    this.supported=false
    this.body.clear().add(rig.model)
    for(const jet of this.jets){
      const {edge,core}=jet.material.uniforms
      if(index){
        edge.value.set(roster[index].glow).multiplyScalar(1.95)
        core.value.copy(edge.value).multiplyScalar(1.8).addScalar(.35)
      }else{
        edge.value.setRGB(.044,.18,2)
        core.value.setRGB(.38,2.3,3.4)
      }
    }
  }

  eye(out:T.Vector3) {
    // All three rival fairings top out below 1 m in local chassis space.
    if(this.pilot)return this.body.localToWorld(out.set(0,1.24,-.305))
    return this.body.localToWorld(this.rig.source?out.set(0,1.217,-.259):out.set(0,1.295,.06))
  }

  bodyRight(out:T.Vector3) {
    this.body.updateWorldMatrix(true,false)
    return out.setFromMatrixColumn(this.body.matrixWorld,0).normalize()
  }

  frontContact() {
    if(this.supported)return this.root.localToWorld(this.surface.front.clone())
    const center=this.rig.front.part.getWorldPosition(new T.Vector3())
    this.root.worldToLocal(center).y=0
    return this.root.localToWorld(center)
  }

  anchor(name:string) {
    if(name==='FX_RearTire_Contact' && this.supported)
      return this.root.localToWorld(this.surface.rear.clone())
    const a = this.rig.anchors[name] || this.rig.model
    const out = a.getWorldPosition(new T.Vector3())
    if(name==='FX_RearTire_Contact') {
      this.root.worldToLocal(out)
      const shoulder=this.rig.rearTyre.outside(-Math.sin(this.body.rotation.z))
      out.x+=Math.cos(this.body.rotation.y)*shoulder
      out.z-=Math.sin(this.body.rotation.y)*shoulder
      out.y=0
      this.root.localToWorld(out)
    }
    return out
  }

  update(ride:Ride,dt:number,firstPerson:boolean,shot=false,tuck:boolean|number=false) {
    const r = this.rig
    const weight = shot || firstPerson ? 0 : typeof tuck==='number' ? T.MathUtils.clamp(tuck,0,1)
      : tuck ? .82+.18*T.MathUtils.smoothstep(ride.speed,0,28) : 0
    const strike=shot?null:this.strike
    if ((weight || strike) && r.riderMesh && !r.racingPose) r.racingPose = raceTuck(r.riderMesh,this.pilot,r.model)
    r.racingPose?.set(weight,strike)
    this.supported=!!ride.track
    const motion=this.suspension
    if(shot||!this.supported)motion.reset()
    else motion.update(ride,dt)
    if(r.rider&&r.riderOrigin&&r.riderRest) {
      // Hips stay planted. Shoulder rotation shifts the visor towards the apex.
      if(r.pinned){
        this.glance.set(-motion.tuck*.024,-motion.torso*.032,-motion.torso*.103)
        spin.setFromEuler(this.glance)
      }else spin.identity()
      r.rider.quaternion.copy(r.riderRest).premultiply(spin)
      this.saddle.set(0,.856,.19)
      r.rider.position.copy(r.riderOrigin).sub(this.saddle).applyQuaternion(spin).add(this.saddle)
    }
    if(r.rider) r.rider.visible=!!r.head||!firstPerson
    if(r.head) {
      r.setCockpit?.(firstPerson)
      r.head.part.visible=!firstPerson
      // Look through the corner and keep the helmet a little more level.
      this.glance.set(motion.tuck*.041,-ride.lean*.13+motion.slip*.116,
        ride.lean*.18+(r.pinned?motion.torso*.044:0))
      r.head.part.quaternion.copy(r.head.rest).multiply(spin.setFromEuler(this.glance))
      // Apply the glance about the displaced helmet without changing the bind pose.
      r.head.part.position.copy(r.head.origin)
      if(weight && r.racingPose) {
        this.saddle.copy(r.racingPose.headShift).multiplyScalar(weight)
        r.head.part.position.add(this.saddle).sub(this.saddle.applyQuaternion(spin))
      }
    }
    const steer=T.MathUtils.clamp(ride.steer,-r.limit,r.limit)
    const sin=Math.sin(ride.lean), cos=Math.cos(ride.lean)
    const frontTilt=sin*Math.cos(steer)+cos*r.axis.z*Math.sin(steer)
    const liftRear=r.rearTyre.height(sin)-r.rRear*cos
    const liftFront=r.frontTyre.height(frontTilt)-r.rFront*cos
    const pitch=(liftFront-liftRear)/r.wheelbase
    this.body.rotation.set(pitch,-ride.yaw,-ride.lean,'YXZ')
    r.fork.part.position.copy(r.fork.origin)
    r.rear.part.position.copy(r.rear.origin)
    this.body.position.y=liftRear+pitch*r.rear.origin.z
    r.fork.part.quaternion.copy(r.fork.rest).multiply(spin.setFromAxisAngle(r.axis,-steer))
    r.front.part.quaternion.copy(r.front.rest)
      .multiply(spin.setFromAxisAngle(axle,-ride.distance/r.rFront%tau))
    r.rear.part.quaternion.copy(r.rear.rest)
      .multiply(spin.setFromAxisAngle(axle,-ride.distance/r.rRear%tau))
    if(this.supported) {
      this.surface.prepare(this.root,ride.track,ride.s)
      // Lock the original chassis pose for fixed review cameras. Static
      // suspension still settles on the same surface as in motion.
      if(!shot){
        const front=this.surface.ground(r.front.part)
        const rear=this.surface.ground(r.rear.part)
        this.body.rotation.x+=Math.atan2(front-rear,r.wheelbase)+this.suspensionPitch
        this.body.position.y+=(front+rear-motion.front-motion.rear)*.5
      }
      this.surface.settle(r.front.part,r.fork.part,r.frontTyre.shell,this.surface.front)
      this.surface.settle(r.rear.part,r.rear.part,r.rearTyre.shell,this.surface.rear)
    }
    r.tailPower.value=ride.braking?18:6
    r.anchors.FX_Taillight.getWorldPosition(r.tailPoint.value)
    r.roadAxes.value.setFromMatrix4(this.root.matrixWorld).transpose()
    r.windows.value=(.97+.12*Math.cos(.52*ride.s))*(1-.6*T.MathUtils.smoothstep(ride.s,840,1040))
    for(const m of r.brakes) {
      if(m instanceof T.MeshStandardMaterial) m.emissiveIntensity=r.tailPower.value
      else m.color.setScalar(ride.braking?3.5:1)
    }
    this.beam.position.copy(this.root.worldToLocal(this.anchor('FX_Headlight')))
    const angle = ride.yaw+ride.steer*.63
    this.beam.target.position.set(11*Math.sin(angle),-.33,-11*Math.cos(angle))
    this.phase+=dt*47
    for(let i=0;i<2;i++) {
      const jet=this.jets[i]
      jet.visible=ride.boosting
      if(!jet.visible) continue
      jet.position.copy(this.root.worldToLocal(this.anchor(i?'FX_Exhaust_R':'FX_Exhaust_L')))
      jet.quaternion.copy(this.body.quaternion)
      jet.scale.z=.72+.11*Math.cos(this.phase+i)+.12*Math.sin(this.phase*1.84)
      jet.material.uniforms.pulse.value=this.phase
    }
  }
}

