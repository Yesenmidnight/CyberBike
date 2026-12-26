import * as T from 'three'
import type { Track } from './track'

const PI = Math.PI, forward = new T.Vector3(0, 0, 1)
type Tint = number | T.Color
const hdr = (hex: number, gain: number) => new T.Color(hex).multiplyScalar(gain)
const timber = 0x713128, red = 0xa43b24, bronze = 0xb58648, iron = 0x263744
const stone = 0x445061, tile = 0x26394a, wood = 0x382630
const amber = hdr(0xffa75b, 2.7), jade = hdr(0x70edf5, 1.9), ember = hdr(0xff5820, 3.2)
const transform = (p: T.Vector3, yaw = 0) => new T.Matrix4().makeRotationY(yaw).setPosition(p)
const local = (m: T.Matrix4, x: number, y: number, z: number, yaw = 0) =>
  transform(new T.Vector3(x,y,z), yaw).premultiply(m)

// Keep meshes instanced even in the stand-in city. Never bake the raceway into a city mesh.
class Parts {
  private matrices: T.Matrix4[] = []
  private colors: Tint[] = []
  constructor(readonly name: string, readonly geometry: T.BufferGeometry, readonly material: T.Material) {}
  put(frame: T.Matrix4, x: number, y: number, z: number, w: number, h: number, d: number, c: Tint, rotation?: T.Quaternion) {
    this.matrices.push(new T.Matrix4().compose(new T.Vector3(x,y,z), rotation || identity, new T.Vector3(w,h,d)).premultiply(frame))
    this.colors.push(c)
  }
  finish(group: T.Group) {
    if (!this.colors.length) return
    const mesh = new T.InstancedMesh(this.geometry,this.material,this.colors.length)
    mesh.name = this.name
    this.matrices.forEach((m,i) => {
      const c = this.colors[i]
      mesh.setMatrixAt(i,m)
      mesh.setColorAt(i,typeof c === 'number' ? new T.Color(c) : c)
    })
    group.add(mesh)
    this.matrices.length = this.colors.length = 0
  }
}
const identity = new T.Quaternion(), world = new T.Matrix4()

// Static light assignment only. The view-space point-light equation is evaluated
// per fragment against the actual lamp centres, in the main and mirror passes.
// The two nearest lamps of each instance share two attributes, not a global
// light array. A negative strength denotes the blue-green shop signs.
function lampLighting(root:T.Group, sources:T.Vector4[]) {
  const cells=new Map<number,T.Vector4[]>()
  for(const p of sources) {
    const key=Math.floor(p.x/9)*8192+Math.floor(p.z/9)
    if(!cells.has(key))cells.set(key,[])
    cells.get(key)!.push(p)
  }
  root.traverse(node=>{
    if(!(node instanceof T.InstancedMesh) || !(node.material instanceof T.MeshStandardMaterial))return
    const a=new Float32Array(node.count*4), b=new Float32Array(a.length)
    const mat=new T.Matrix4(), pt=new T.Vector3()
    for(let i=0;i<node.count;i++) {
      node.getMatrixAt(i,mat)
      pt.setFromMatrixPosition(mat)
      const key=Math.floor(pt.x/9)*8192+Math.floor(pt.z/9)
      let first:T.Vector4|undefined, second:T.Vector4|undefined, d1=81, d2=81
      for(let u=-1;u<=1;u++)for(let v=-1;v<=1;v++) {
        const candidates=cells.get(key+u*8192+v)
        if(!candidates)continue
        for(const p of candidates) {
          const d=(p.x-pt.x)**2+(p.y-pt.y)**2+(p.z-pt.z)**2
          if(d<d1){d2=d1;second=first;d1=d;first=p}
          else if(d<d2){d2=d;second=p}
        }
      }
      first?.toArray(a,i*4)
      second?.toArray(b,i*4)
    }
    node.geometry=node.geometry.clone()
    node.geometry.setAttribute('lampA',new T.InstancedBufferAttribute(a,4))
    node.geometry.setAttribute('lampB',new T.InstancedBufferAttribute(b,4))
    node.material.onBeforeCompile=shader=>{
      const varying='varying vec4 vLampA, vLampB;\n'
      shader.vertexShader=varying+'attribute vec4 lampA, lampB;\n'+shader.vertexShader.replace(
        '#include <begin_vertex>',
        '#include <begin_vertex>\n'+
        'vLampA=vec4((viewMatrix*vec4(lampA.xyz,1.)).xyz,lampA.w);\n'+
        'vLampB=vec4((viewMatrix*vec4(lampB.xyz,1.)).xyz,lampB.w);'
      )
      const illuminate=(p:string)=>[
        'if (abs('+p+'.w)>.001) {',
        ' vec3 segment='+p+'.xyz-geometryPosition;',
        ' float distanceToLamp=max(length(segment),.01);',
        ' directLight.direction=segment/distanceToLamp;',
        ' directLight.color='+p+'.w>0.?vec3(1.,.341,.073):vec3(.055,.67,1.);',
        ' directLight.color*=abs('+p+'.w)*getDistanceAttenuation(max(.93,distanceToLamp),6.6,2.);',
        ' directLight.visible=true;',
        ' RE_Direct(directLight,geometryPosition,geometryNormal,geometryViewDir,geometryClearcoatNormal,material,reflectedLight);',
        '}'
      ].join('\n')
      shader.fragmentShader=varying+shader.fragmentShader.replace('#include <lights_fragment_end>',
        '#include <lights_fragment_end>\n'+illuminate('vLampA')+'\n'+illuminate('vLampB'))
    }
  })
}

// Four swept hips. Corners rise independently from the concave rain slope.
function roofGeometry() {
  const pos:number[] = [], colors:number[] = [], uv:number[] = [], indices:number[] = []
  for (let side=0; side<4; side++) {
    const base = pos.length / 3, nx = side%2 ? 4 : 8
    for (let j=0; j<=4; j++) {
      const t = Math.max(0,j-1)/3
      for (let i=0; i<=nx; i++) {
        const u = -Math.cos(PI*i/nx)
        let x = (side%2 ? 1 : u)*(.5 - .28*t)
        let z = (side%2 ? -u : 1)*(.5 - .499*t)
        const lift = Math.pow(Math.abs(u), 4) * (.40 - .20*t)
        if (side>1) { x*=-1; z*=-1 }
        pos.push(x,.27*t+.73*t*t+lift-(j===0 ? .10 : 0),z)
        const k = j===0 ? 1.75 : 1
        colors.push(k,j===0 ? 1.2 : 1,j===0 ? .7 : 1)
        uv.push(.5+.5*u, t)
        if (i<nx && j<4) {
          const a = base+j*(nx+1)+i, b = a+nx+1
          indices.push(a,a+1,b,b,a+1,b+1)
        }
      }
    }
  }
  const g = new T.BufferGeometry()
  g.setAttribute('position',new T.Float32BufferAttribute(pos,3))
  g.setAttribute('color',new T.Float32BufferAttribute(colors,3))
  g.setAttribute('uv',new T.Float32BufferAttribute(uv,2))
  g.setIndex(indices)
  g.computeVertexNormals()
  return g
}

function paint(w: number, h: number, draw: (c:CanvasRenderingContext2D)=>void) {
  const canvas = document.createElement('canvas')
  canvas.width = w; canvas.height = h
  draw(canvas.getContext('2d')!)
  const tex = new T.CanvasTexture(canvas)
  tex.colorSpace = T.SRGBColorSpace
  tex.anisotropy = 4
  return tex
}
function placard(name: string, vertical: boolean, blue: boolean) {
  const w = vertical ? 256 : 1024, h = vertical ? 1024 : 256
  return paint(w,h,c=>{
    c.fillStyle = '#081622'; c.fillRect(0,0,w,h)
    c.strokeStyle = blue ? '#58e5f4' : '#ffab63'; c.lineWidth=4
    c.strokeRect(11,11,w-22,h-22)
    c.lineWidth=1.5; c.strokeRect(21,21,w-42,h-42)
    for (const x of [33,w-33]) for (const y of [33,h-33]) c.strokeRect(x-6,y-6,12,12)
    c.font = 'bold 173px KaiTi, STKaiti, SimSun, serif'
    c.textAlign='center'; c.textBaseline='middle'
    c.shadowColor = blue ? '#17a7ca' : '#fe5717'; c.shadowBlur=22
    c.fillStyle=blue ? '#92eeff' : '#ffd385'
    Array.from(name).forEach((letter,i)=>{
      const u = (i+.5)/name.length
      c.fillText(letter, vertical ? w/2 : 62+u*(w-124), vertical ? 62+u*(h-124) : h/2)
    })
  })
}
export function createStreets(track: Track) {
  const root = new T.Group(), city = new T.Group(), rails = new T.Group()
  const shopfronts = new T.Group(), claySigns = new T.Group()
  root.name='过渡城景'; city.name='街市与望仙楼'; rails.name='桥基与路栏'
  shopfronts.name='铺面招牌与过街灯'; claySigns.name='白模坊门匾'
  claySigns.visible=false
  root.add(city,shopfronts,claySigns)
  let seed = 781
  const rand = () => (seed=(Math.imul(seed,1664525)+1013904223)>>>0)/4294967296
  const cube = new T.BoxGeometry(), plane = new T.PlaneGeometry()
  const lights:T.Vector4[]=[]
  function source(m:T.Matrix4,x:number,y:number,z:number,strength:number) {
    const p=new T.Vector3(x,y,z).applyMatrix4(m)
    lights.push(new T.Vector4(p.x,p.y,p.z,strength))
  }
  const solid = new T.MeshStandardMaterial({roughness:.57,metalness:.21})
  const fire = new T.MeshBasicMaterial()
  const structure = new Parts('桥身栏柱',cube,solid)
  const guide = new Parts('栏灯与转向',cube,fire)
  const blocks = new Parts('梁柱台基',cube,solid)
  const brackets = new Parts('招幌托架',cube,solid)
  const glints = new Parts('檐灯',cube,fire)
  const roofs = new Parts('歇山与攒尖',roofGeometry(),new T.MeshStandardMaterial({
    roughness:.41,metalness:.32,vertexColors:true,side:T.DoubleSide,
    map:paint(512,32,c=>{
      for(let i=0;i<512;i++) {
        const b = 140 + 105*Math.sin(i%8 * PI/8)
        c.fillStyle = 'rgb('+b+','+b+','+b+')'; c.fillRect(i,0,1,32)
      }
    })
  }))
  const windows = new Parts('隔扇',plane,new T.MeshBasicMaterial({map:paint(512,128,c=>{
    c.fillStyle='#ffe4c0'; c.fillRect(0,0,512,128)
    c.fillStyle='#200e0b'
    for(let x=0;x<512;x+=8) c.fillRect(x,0,x%64===0 ? 7 : 1.7,128)
    for(const y of [0,16,21,62,106,111,125]) c.fillRect(0,y,512,3)
    for(let x=0;x<512;x+=64) {
      if(rand()<.22) { c.fillStyle='rgba(24,11,6,.85)'; c.fillRect(x,0,64,128) }
    }
  })}))
  const lamps = new Parts('绛纱灯',new T.LatheGeometry([
    [.15,-.5],[.36,-.4],[.48,-.18],[.48,.18],[.36,.4],[.15,.5]
  ].map(([x,y])=>new T.Vector2(x,y)),10),new T.MeshBasicMaterial({map:paint(128,128,c=>{
    const g=c.createLinearGradient(0,0,0,128)
    g.addColorStop(0,'#6e3428');g.addColorStop(.45,'#fff7d7');g.addColorStop(1,'#7c3226')
    c.fillStyle=g;c.fillRect(0,0,128,128)
    c.fillStyle='rgba(47,11,10,.4)'
    for(let x=0;x<128;x+=16)c.fillRect(x,0,1.4,128)
    for(let y=0;y<128;y+=8)c.fillRect(0,y,128,.8)
  })}))
  const signs=['长安急送','酒肆','朱雀天街','望仙楼','西市夜坊'].map((name,i)=>
    new Parts(name,plane,new T.MeshBasicMaterial({map:placard(name,true,i%2===0),alphaTest:.32})))
  const tablets=['朱雀天街','西市夜坊','望仙楼'].map(name=>
    new Parts(name,plane,new T.MeshBasicMaterial({map:placard(name,false,false)})))
  const station = (s:number) => {
    const f = track.sample(s)
    return transform(f.p,Math.atan2(-f.t.x,-f.t.z))
  }
  const sides = [-1,1]
  // Sample the same six-float edge pairs as the visible stone surface. No planar queries.
  const edge = (index:number,side:number) => new T.Vector3().fromArray(track.edges,6*(index%track.samples.length)+(side>0?3:0))
  const count = track.samples.length
  for(let i=0; i<count; i+=4) {
    const next = Math.min(i+4,count)
    const a=edge(i,-1), b=edge(i,1), c=edge(next,-1), d=edge(next,1)
    const x=b.clone().sub(a).add(d).sub(c).normalize(), z=a.clone().add(b).sub(c).sub(d).normalize()
    const y=z.clone().cross(x).normalize()
    const center=a.clone().add(b).add(c).add(d).multiplyScalar(.25)
    const basis=new T.Matrix4().makeBasis(x,y,x.clone().cross(y)).setPosition(center)
    const width=(a.distanceTo(b)+c.distanceTo(d))*.5
    structure.put(basis,0,-.84,0,width+.26,1.28,Math.max(a.distanceTo(c),b.distanceTo(d))+.20,stone)
    for (const side of sides) {
      const p=side<0?a:b, q=side<0?c:d
      const r=p.clone().lerp(q,.5).addScaledVector(x,.115*side)
      const zz=p.clone().sub(q).normalize()
      const frame=new T.Matrix4().makeBasis(y.clone().cross(zz),y,zz).setPosition(r)
      const len=p.distanceTo(q)
      structure.put(frame,0,-.23,0,.41,.74,len+.05,stone)
      structure.put(frame,0,.50,len*.5,.17,1.03,.16,iron)
      structure.put(frame,0,.92,0,.15,.11,len+.02,bronze)
      structure.put(frame,0,.42,0,.09,.10,len+.01,iron)
      if(i%8===0) guide.put(frame,-side*.21,.065,.08,.032,.034,len*.62,hdr(0xffbd70,.63))
    }
  }
  for(let s=6;s<track.length;s+=12) {
    const f = track.sample(s)
    for(const side of sides) {
      if(track.corners.some(c=>s>=c.start-3 && s<=c.end+3 && side*c.turn<0))continue
      const base = f.p.clone().addScaledVector(f.right,side*((side<0?f.leftWidth:f.rightWidth)+.20))
      const m = new T.Matrix4().makeBasis(f.right,f.normal,f.t.clone().negate()).setPosition(base)
      structure.put(m,0,.86,0,.28,1.65,.28,iron)
      structure.put(m,0,1.51,0,.51,.13,.51,bronze)
      structure.put(m,0,2.09,0,.62,.13,.62,iron)
      structure.put(m,0,2.21,0,.28,.15,.28,bronze)
      guide.put(m,0,1.8,0,.37,.46,.37,amber)
      source(m,0,1.8,0,4.2)
      structure.put(m,0,1.8,.19,.036,.47,.03,wood)
    }
  }
  // Blade markers face the approaching lane and stay above the handrail.
  for(const corner of track.corners) {
    const dir=Math.sign(corner.turn)
    for(let s=corner.start+7; s<corner.end-4; s+=corner.radius>50?14:9) {
      const f=track.sample(s)
      const base=f.p.clone().addScaledVector(f.right,-dir*((dir>0?f.leftWidth:f.rightWidth)+1.04))
      const support=new T.Matrix4().makeBasis(f.right,f.normal,f.t.clone().negate()).setPosition(base)
      const m=local(support,0,0,0,dir*.77)
      structure.put(support,dir*.46,-.13,0,1.03,.16,.18,iron)
      structure.put(m,0,1.14,0,.12,2.56,.12,iron)
      structure.put(m,0,2.19,0,2.33,1.24,.14,0x14202c)
      for (const x of [-.68,0,.68]) for (const sign of sides) {
        guide.put(m,x,2.19+sign*.21,.081,.59,.16,.031,amber,new T.Quaternion().setFromAxisAngle(forward,-dir*sign*.79))
      }
    }
  }
  structure.finish(rails); guide.finish(rails)

  function lamp(m:T.Matrix4,x:number,y:number,z:number,k:number, tint=ember) {
    lamps.put(m,x,y,z,k,k*1.18,k,tint)
    source(m,x,y,z,10.6*k)
    blocks.put(m,x,y+.67*k,z,.21*k,.48*k,.21*k,bronze)
    blocks.put(m,x,y-.58*k,z,.35*k,.12*k,.35*k,bronze)
    glints.put(m,x,y-.80*k,z,.055*k,.42*k,.055*k,hdr(0xf25322,.85))
  }
  function roof(m:T.Matrix4, y:number, w:number, d:number, h:number) {
    roofs.put(m,0,y,0,w,h,d,tile)
    blocks.put(m,0,y+h+.02,0,w*.47,h*.12,.38,bronze)
    blocks.put(m,0,y-.19,0,w*.83,.40,d*.82,timber)
    blocks.put(m,0,y-.43,0,w*.78,.13,d*.78,bronze)
    for(const side of sides) {
      blocks.put(m,side*w*.225,y+h*1.12,0,.28,h*.36,.49,bronze)
      glints.put(m,0,y-.31,side*d*.412,w*.78,.045,.04,hdr(0xff9d43,.74))
    }
  }
  function hall(m:T.Matrix4, y:number, w:number, depth:number, height:number, rich:boolean, twoSided:boolean) {
    blocks.put(m,0,y+height*.5,0,w,height,depth,wood)
    blocks.put(m,0,y+.17,0,w+1.7,.31,depth+1.65,stone)
    const bays=Math.max(3,Math.round(w/3.7))
    for(const side of (twoSided ? sides : [1])) {
      const front = side===1 ? m : local(m,0,0,0,PI)
      const tint=rand()>.88 ? 0x80e0fc : 0xffb667
      for(let bay=0;bay<bays;bay+=3) {
        const n=Math.min(3,bays-bay)
        windows.put(front,w*((bay+n*.5)/bays-.5),y+height*.54,depth*.5+.11,w/bays*n-.22,height*.52,1,hdr(tint,.65*(rich?.78:.28)*(.14+rand()*1.65)))
      }
      blocks.put(front,0,y+height*.86,depth*.5+.18,w+.9,.18,.49,timber)
      for(let j=0;j<=bays;j++) {
        const x=w*(j/bays-.5)
        blocks.put(front,x,y+height*.5,depth*.5+.16,.24,height,.32,red)
        blocks.put(front,x,y+height*.78,depth*.5+.24,.69,.22,.57,bronze)
        if(rich && j%2===0) lamp(front,x,y+height-.81,depth*.5+.99,.58)
      }
    }
    roof(m,y+height,w+3.8,depth+3.45,Math.max(1.28,Math.min(4.3,w*.078)))
  }
  function portal(s:number, width:number, y:number, id:number) {
    const m=station(s)
    const main=id===0
    for(const side of sides) {
      const x=side*(width*.5+.98)
      for(const dx of [0,3.5]) {
        const px=x+side*dx
        blocks.put(m,px,y*.5,0,1.23,y+2.8,1.89,red)
        blocks.put(m,px,.74,0,1.68,2.1,2.34,stone)
        for (const h of [2.05,y-1.04,y-.52,y+1.12]) blocks.put(m,px,h,0,1.39,.24,2.11,bronze)
        for(const k of [0,1,2])blocks.put(m,px,y+1.43+k*.36,0,1.6+k*.79,.32,2.21+k*.46,k===1?bronze:red)
      }
      roof(local(m,x+side*1.7,0,0),y+2.47,main?10.2:8.2,6.9,1.79)
      const brace=new T.Quaternion().setFromAxisAngle(forward,-side*.71)
      blocks.put(m,x-side*1.67,y-1.1,.29,4.62,.43,.76,red,brace)
      blocks.put(m,x-side*1.67,y-1.1,.74,4.55,.11,.08,bronze,brace)
      for(let j=0;j<3;j++)lamp(m,side*(6.66+j*1.91),y+1.52,1.98,.84)
      lamp(m,x+side*1.69,y-.82,1.72,.94)
    }
    blocks.put(m,0,y+1.18,0,width+12.4,2.53,1.36,timber)
    for(const h of [y,y+.36,y+1.98,y+2.36])blocks.put(m,0,h,0,width+13,.18,1.74,bronze)
    for(let x=-width*.5;x<=width*.5;x+=.81) {
      blocks.put(m,x,y+1.14,.7,.19,1.65,.23,iron)
      blocks.put(m,x,y+2.45,0,.39,.29,3.14,red)
      blocks.put(m,x,y+2.91,.82,.23,.71,3.22,bronze)
    }
    blocks.put(m,0,y+1.36,1.36,11.97,3.45,1.2,bronze)
    tablets[id].put(m,0,y+1.36,2.02,11.63,3.12,1,hdr(0xffffff,1.52))
    roof(m,y+3.66,width+(main?10.42:7.11),7.98,3.46)
  }
  const clayTablet=new Parts('朱雀天街 · 白模',plane,tablets[0].material)
  for (const s of [45,154,337]) {
    portal(s,18,9.4,0)
    clayTablet.put(station(s),0,11.69,2.13,6.3,2.96,1,hdr(0xffffff,1.38))
  }
  for (const s of [track.events.S2,702,track.events.S3]) portal(s,16,10.4,1)
  for(let s=1;s<903;s+=13.5) {
    for (const side of sides) {
      if ([45,154,337,430,702,902].some(v=>Math.abs(v-s)<7)) continue
      const f=track.sample(s), edgeWidth=side<0 ? f.leftWidth : f.rightWidth
      const gap=1.88+rand()*2.5+(s>805 ? 1.4 : 0)
      const m=local(station(s),side*(edgeWidth+gap+4.95),-.51+side*f.right.y*edgeWidth,0,-side*PI*.5)
      const floors = 2+Math.floor(rand()*4)
      const w=(11+rand()*2.4)*(1+side*Math.sign(-f.curvature)*.06)
      const height=4.2+rand()*.72
      blocks.put(m,0,-2.05,3.2,w+1.65,4.25,6.82,stone)
      for (let j=0;j<floors;j++) {
        const narrower=j===floors-1 ? .84 : 1
        hall(m,j*height,w*narrower,9*narrower,height,j===0,false)
      }
      // Market canvas and slatted counters, recessed beyond the stone parapets.
      const awningDepth=gap*.71, front=4.51+awningDepth
      const shade=(s%31)<15 ? 0x225263 : 0x812e25
      const width=w*.65, x=side*.91
      blocks.put(m,x,3.02,4.51+awningDepth*.5,width,.085,awningDepth*1.05,shade,
        new T.Quaternion().setFromAxisAngle(new T.Vector3(1,0,0),.26))
      const lip=3.02-.134*awningDepth
      for (let j=0;j<8;j++) {
        const xx=x+(j-3.5)*width/8
        blocks.put(m,xx,lip-.225,front,width/8-.033,.52,.069,j%2?shade:timber)
        blocks.put(m,xx,lip-.431,front+.04,width/8-.064,.04,.038,bronze)
      }
      for(const k of sides)blocks.put(m,x+k*width*.48,lip*.5,front,.068,lip,.078,bronze)
      blocks.put(m,x,.68,front-.54,width-.53,1.14,.69,wood)
      blocks.put(m,x,1.25,front-.54,width-.22,.092,.87,timber)
      glints.put(m,x,lip-.026,front-.097,width*.96,.038,.068,hdr(0xffb35d,1.58))
      if(rand()>.21) {
        const k=rand(), length=3.2+k*3.9, h=5.3+length*.5+rand()*2.1
        const x=side*(3.7-rand()*1.5), z=3.73+gap
        const tag=local(m,x,h,z,side*PI*.43)
        brackets.put(m,x,h*.5+length*.26,z-1.41,.16,h+length*.52+1.44,.16,iron)
        for(const dy of [-.48,.48]) {
          brackets.put(m,x,h+length*dy,z-.76,.16,.14,1.8,bronze)
          brackets.put(tag,0,length*dy,0,length*.315,.15,.36,bronze)
        }
        let id=Math.floor(rand()*signs.length)
        if(s<410 && id===4)id=2
        if(s>430 && id===2)id=4
        signs[id].put(tag,0,0,.13,length*.31,length,1,hdr(0xffffff,1.5))
        source(tag,0,0,.24,id%2===0 ? -8.9 : 7.3)
        brackets.put(tag,0,0,0,length*.28,length*.99,.22,iron)
      }
    }
  }
  const silk = new Parts('过街绛纱灯',lamps.geometry,lamps.material)
  for(const s of [24,77,115,202,247,289,382,488,538,602,658,743,785,843]) {
    const m=station(s), half=track.sample(s).leftWidth+2.08
    for(const side of sides) {
      brackets.put(m,side*half,5.33,0,.17,12.86,.17,iron)
      brackets.put(m,side*half,11.43,0,.31,.15,1.64,bronze)
    }
    for(const depth of [0,-.64]) {
      const sag=depth<0 ? 1.14 : 2.17
      const y=(u:number)=>11.42-sag*(1-u*u)
      for(let j=0;j<16;j++) {
        const a=j/8-1,b=a+.125,dx=half/8,dy=y(b)-y(a)
        const rotation=new T.Quaternion().setFromAxisAngle(forward,Math.atan2(dy,dx))
        brackets.put(m,(a+b)*half*.5,.5*(y(a)+y(b)),depth,Math.hypot(dx,dy)+.03,.044,.044,iron,rotation)
        if(depth===0 && j>0 && (Math.abs(a)>.19||s%3===0)) {
          const k=.42+(j%2)*.056
          silk.put(m,a*half,y(a)-.44,0,k,k*1.21,k,hdr(0xff6431,3.62))
          brackets.put(m,a*half,y(a)-.12,0,.066,.39,.061,bronze)
          brackets.put(m,a*half,y(a)-.85,0,.049,.32,.045,red)
        }
      }
    }
  }
  // Lower-city towers stay clear of the switchbacks and the view down the flyover.
  const highrise = new Parts('远城灯窗',plane,new T.MeshBasicMaterial({
    map:paint(768,2048,c=>{
      c.fillStyle='#0a1624'; c.fillRect(0,0,768,2048)
      for(let y=0;y<2048;y+=32) for(let x=0;x<768;x+=36) {
        if(rand()<.74)continue
        const tone=rand()<.46 ? '#ffbe63':'#6dabc4'
        const power=.08+rand()*.76
        const width=rand()>.77 ? 5 : 3
        c.fillStyle=tone
        for(let j=0;j<width;j++) {
          c.globalAlpha=power*(j%3===1?.66:1)
          c.fillRect(x+7*j,y,6,10)
        }
        c.globalAlpha=power*.34
        c.fillRect(x,y+11,7*width-1,3)
      }
    })
  }))
  blocks.put(world,128,-3,-200,2300,2,2300,0x162332)
  for(let i=0;i<284;i++) {
    const a=rand()*2*PI, radius=372+rand()*390
    const m=transform(new T.Vector3(152+Math.cos(a)*radius,-4,-242+Math.sin(a)*radius),PI*1.5-a)
    const w=11+rand()*34, h=35+Math.pow(rand(),3)*270
    blocks.put(m,0,h*.5,0,w,h,w,0x213142)
    blocks.put(m,0,h,0,w*.63,h*.23,w*.73,iron)
    const hue=rand()<.45 ? jade:amber
    highrise.put(m,0,h*.49,w*.501,w*.92,h*.94,1,hdr(0xffffff,.72))
    glints.put(m,w*.37,h*.58,w*.51,.19,h*.65,.21,hue)
    if(radius<496) {
      for(const side of sides) {
        highrise.put(local(m,0,0,0,side*PI*.5),0,h*.5,w*.501,w*.91,h*.89,1,hdr(0xffffff,.64))
        for(const j of [.07,.31,.459])
          blocks.put(m,side*w*j,h*.5,w*.507,w*.034,h,w*.053,iron)
      }
      for(let j=0;j<h;j+=12.5) {
        blocks.put(m,0,j,0,w*1.06,.72,w*1.06,tile)
        if((i+Math.floor(j))%4===0)
          glints.put(m,-.17*w,j,w*.533,w*.51,.09,.14,hue)
      }
    }
    if(i%4===0) roof(m,h*1.09,w*1.41,w*1.36,4.6)
  }
  for(let i=0;i<190;i++) {
    const x=-106+rand()*587,z=-600+rand()*682
    if(track.samples.some((p,i)=>i%8===0 && Math.hypot(x-p.p[0],z-p.p[2])<33)) continue
    const m=transform(new T.Vector3(x,-2,z),rand()*.2)
    const h=3+rand()*(x>24 && x<240?27:59)
    blocks.put(m,0,h*.5,0,14,h,14,iron)
    for(let j=4;j<h-3;j+=6.4) {
      blocks.put(m,0,j,0,15,.37,15,tile)
      for(const side of sides) {
        const front=local(m,0,0,0,side===1?0:PI)
        windows.put(front,0,j+1.42,7.032,12.2,1.72,1,hdr(j%2>.8 ? 0x63bccb : 0xffa356,.16))
        for(const q of [-5.94,0,5.94])blocks.put(front,q,j+.81,7.21,.29,5.72,.45,iron)
      }
    }
    for(let j=0;j<2;j++) {
      const at=h+5*j
      blocks.put(m,0,at+2.5,0,13,5,13,wood)
      roof(m,at+5,19-j*3,19-j*3,2.2)
      for (const side of sides) windows.put(local(m,0,0,0,side>0?0:PI),0,at+2.5,6.52,12.8,1.77,1,hdr(0xffa352,.338))
    }
  }
  for(let s=926;s<1930;s+=29){
    const f=track.sample(s), h=f.p.y
    if(track.samples.some((p,i)=>i%4===0 && p.p[1]<h-9 && Math.hypot(p.p[0]-f.p.x,p.p[2]-f.p.z)<16))continue
    const m=station(s)
    blocks.put(m,0,-h*.5-1,0,5,h,5,stone)
    blocks.put(m,0,-3.11,0,12.1,1.94,6.14,iron)
    blocks.put(m,0,-5.6,0,8.9,3.1,5.2,stone)
    for (const side of sides) glints.put(m,side*2.56,-h*.5-3,0,.03,h*.68,.23,hdr(0xf39638,.62))
  }

  // Small clusters of actual leaves keep their profile in the mirror camera,
  // at street level and from the elevated return. The stems stay off the road.
  const leaves = new T.BufferGeometry()
  const foliage:number[]=[]
  for(let i=0;i<51;i++) {
    const a=rand()*PI*2, r=.73*Math.sqrt(rand())
    const x=Math.sin(a)*r, y=rand()*.52-.22, z=Math.cos(a)*r
    const u=Math.sin(a)*.23, v=Math.cos(a)*.23
    foliage.push(x-u*.51,y,z-v*.51, x-v*.49,y+.15,z+u*.49, x+u,y+.078,z+v)
  }
  leaves.setAttribute('position',new T.Float32BufferAttribute(foliage,3))
  leaves.computeVertexNormals()
  const crowns=new Parts('槐树枝叶',leaves,new T.MeshStandardMaterial({
    roughness:.49,metalness:.04,side:T.DoubleSide
  }))
  for(const side of sides)for(let s=7.75;s<816;s+=13.5) {
    if(s>26 && rand()>.32)continue
    if([45,154,337,430,702].some(v=>Math.abs(v-s)<8))continue
    const f=track.sample(s)
    if(side*f.curvature<-.01)continue
    const width=side<0?f.leftWidth:f.rightWidth
    const m=local(station(s),side*(width+1.38),side*width*f.right.y,0)
    const h=3.98+rand()*.68
    blocks.put(m,0,.03,0,.81,1.38,.86,stone)
    blocks.put(m,0,h*.5,0,.21,h,.24,wood)
    for(let j=0;j<5;j++) {
      const theta=j*PI*.4+rand()*.72
      const x=Math.cos(theta)*1.31-side*.41,z=Math.sin(theta)*1.49,y=1.2+rand()*1.2
      const v=new T.Vector3(x,y,z)
      const rot=new T.Quaternion().setFromUnitVectors(forward,v.clone().normalize())
      blocks.put(m,x*.5,h+y*.5-.28,z*.5,.103,.114,v.length(),wood,rot)
      for(let k=0;k<3;k++){
        const yaw=new T.Quaternion().setFromAxisAngle(new T.Vector3(0,1,0),rand()*PI*2)
        crowns.put(m,x+(rand()-.5)*1.37,h+y-.18+rand()*.59,z+rand()-.5,1.24,1.3,1.2,
          k===0?0x335348:0x214738,yaw)
      }
    }
  }

  const palace = station(track.events.Wangxian)
  // The throughway rises into an elliptical barrel vault. Give the brass inlay
  // its own narrow lip, so the portal stays legible even from the high shoulder.
  const vault = 32
  for(let i=0;i<vault;i++) {
    const a=(i+.5)*PI/vault, x=10.92*Math.cos(a), y=4.62+7.62*Math.sin(a)
    const dx=-10.92*Math.sin(a), dy=7.62*Math.cos(a)
    const rotation=new T.Quaternion().setFromAxisAngle(forward,Math.atan2(dy,dx))
    const span=Math.hypot(dx,dy)*PI/vault
    blocks.put(palace,x,y,0,span*1.17,.91,25.4,stone,rotation)
    glints.put(palace,x,y,12.76,span*1.02,.143,.08,amber,rotation)
    if(Math.abs(x)>2.1) {
      const height=12.8-y
      blocks.put(palace,x,y+height*.5,0,span,height,24.1,stone)
    }
  }
  for (const side of sides) {
    const base = local(palace,side*32,0,0)
    blocks.put(base,0,-7,0,41,44,30,stone)
    blocks.put(base,0,13.4,0,42,1.41,31.2,bronze)
    for(const y of [2.8,9.28,13.94]) {
      blocks.put(base,0,y,15.87,40,.38,1.76,iron)
      glints.put(base,0,y-.18,16.78,36,.084,.053,hdr(0xdd8c52,1.23))
    }
    for(let i=0;i<6;i++) {
      const x=(i-2.5)*5.4
      windows.put(base,x,6.13,15.06,3.06,4.98,1,hdr(i%3===1?0x79d6e1:0xf6a759,.31))
      lamp(base,x,8.51,16.74,.81)
    }
    for(let i=0;i<7;i++)blocks.put(base,(i-3)*5.4,1,15.2,1.2,25,1.4,iron)
    blocks.put(palace,side*11.63,0,0,2.36,10.2,25.4,stone)
    glints.put(palace,side*10.92,1.25,12.76,.143,6.86,.08,amber)
    for(let j=0;j<4;j++) {
      const m=local(palace,side*(38+j*3.86),0,-3-j*4.1)
      blocks.put(m,0,14+j*5,0,26-j*2,9+j*9,17-j*2,stone)
      hall(m,17+j*11.3,37-j*3.9,21-j*2,9.2,true,true)
      const span=45-j*3.89
      roof(m,26.32+j*11.3,span,28-j*2,5.61)
      glints.put(m,0,26.02+j*11.3,12-j,span*.84,.145,.12,
        hdr(j%3===1 ? 0x73eef3 : 0xffbc75,1.28))
    }
    const lookout = local(palace,side*57,0,43)
    blocks.put(lookout,0,-1,0,11,59,11,stone)
    for(let k=0;k<5;k++){
      const y=3+k*5.85
      blocks.put(lookout,0,y,0,12.61,.52,12.6,tile)
      windows.put(lookout,0,y+1.5,5.55,10.34,1.84,1,hdr(0xf8ab53,.21))
    }
    for(let j=0;j<5;j++)hall(lookout,28+j*5,13-j*1.3,13-j*1.3,5.4,false,true)
  }
  blocks.put(palace,0,14.6,0,24,5.6,24,stone)
  tablets[2].put(palace,0,14.55,12.1,10,2.56,1,hdr(0xffffff,1.58))
  for(let j=0;j<3;j++)hall(palace,17+j*8.8,68-j*12,24-j*4,9.3,true,true)
  const core=local(palace,0,0,-28)
  for(let j=0;j<7;j++) {
    const w=35-j*4.7
    blocks.put(core,0,98+140*j,-15,w,145,w,iron)
    blocks.put(core,0,166+140*j,-15,w+4.2,3.4,w+4.2,bronze)
  }
  blocks.put(core,0,166,0,21,284,18,iron)
  for(const side of sides) {
    blocks.put(core,side*8.8,112,11,2.2,163,6,bronze)
    blocks.put(core,side*14.8,74,0,7.2,111,21,stone)
    for(let j=0;j<10;j++) {
      const h=189-j*12.5
      const x=side*(12.2+j*2.93)
      blocks.put(core,x,17+h*.5,1,3.84,h,22,iron)
      blocks.put(core,x,17+h*.5,12.4,.69,h,2.1,bronze)
      for(let i=0;i<Math.floor(h/6.4);i++)if((j+i*2)%7>1)
        glints.put(core,x+1.12,19+i*6.4,12.26,.31,3.19,.14,hdr(0xffb064,.84))
    }
    const rot=new T.Quaternion().setFromAxisAngle(forward,side*.34)
    blocks.put(core,side*30,86,15.75,4.4,110,4.2,stone,rot)
    glints.put(core,side*30,86,17.88,.22,109,.13,amber,rot)
    glints.put(core,side*6.55,113,12.4,.34,169,.2,jade)
  }
  glints.put(core,0,133,10.35,11.38,199,1,hdr(0xff8335,4.65))
  for(let i=-3;i<=3;i++)blocks.put(core,i*1.76,133,11.31,.36,199,.74,bronze)
  for(let i=0;i<23;i++) {
    blocks.put(core,0,40+i*8.6,11.7,14.72,1.24,.81,iron)
    glints.put(core,0,40.7+i*8.6,11.72,12.8,.29,.32,amber)
  }
  const rings:T.Group[]=[]
  for(const side of sides) {
    const pivot=new T.Group()
    pivot.position.setFromMatrixPosition(local(core,0,89+side*9,0))
    city.add(pivot)
    const ring = new T.Group()
    ring.rotation.x=PI*.5+side*.26
    ring.rotation.y=side*.25
    pivot.add(ring)
    rings.push(pivot)
    const r=48-side*6
    for(const [offset, tube, mat] of [
      [0,.59,new T.MeshStandardMaterial({color:bronze,metalness:.6,roughness:.36})],
      [1.11,.31,new T.MeshBasicMaterial({color:side>0?amber:jade})],
      [-1.13,.22,new T.MeshBasicMaterial({color:side>0?amber:jade})]
    ] as const) ring.add(new T.Mesh(new T.TorusGeometry(r+offset,tube,6,128),mat))
    const ticks=new Parts('星环刻度',cube,fire)
    for(let i=0;i<120;i++) {
      const a=i/120*PI*2
      ticks.put(world,Math.cos(a)*r,Math.sin(a)*r,0,i%5?.77:1.77,.16,1.33,side>0?amber:jade,new T.Quaternion().setFromAxisAngle(forward,a))
    }
    ticks.finish(ring)
  }
  for(const batch of [blocks,glints,roofs,windows,lamps,highrise,crowns,...tablets])batch.finish(city)
  for(const batch of [brackets,silk,...signs])batch.finish(shopfronts)
  clayTablet.finish(claySigns)
  lampLighting(root,lights)
  lampLighting(rails,lights)
  return {
    city:root,rails,
    setMode(mode:'fallback'|'world_whitebox'|'world', hasRails=false) {
      root.visible=mode!=='world'
      city.visible=mode==='fallback'
      claySigns.visible=mode==='world_whitebox'
      rails.visible=!hasRails
    },
    update(time:number) {
      rings[0].rotation.y=.68+time*.094
      rings[1].rotation.y=-.32-time*.067
    },
    setSigns(textures:T.Texture[]) {
      textures.slice(0,signs.length).forEach((tex,i)=>{
        if(!tex)return
        const mat=signs[i].material as T.MeshBasicMaterial
        mat.map?.dispose()
        const cropped=tex.clone()
        if(cropped.image?.width===cropped.image?.height) {
          cropped.repeat.set(.292,.912)
          cropped.offset.set(.354,.044)
        }
        cropped.colorSpace=T.SRGBColorSpace
        cropped.needsUpdate=true
        mat.map=cropped
        mat.needsUpdate=true
      })
    }
  }
}

