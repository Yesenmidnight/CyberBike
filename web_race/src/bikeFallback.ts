import * as T from 'three'
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js'

type V = [number, number, number]
type Paint = { tint: T.Color, kind: 'metal' | 'paint' | 'rubber' | 'lamp' | 'brake' }
const enamel = (c: number, kind: Paint['kind'] = 'metal', power = 1): Paint =>
  ({ tint: new T.Color(c).multiplyScalar(power), kind })
const steel = enamel(0x556379), gold = enamel(0xe8a856), iron = enamel(0x222736)
const red = enamel(0xcf2017, 'paint'), oxblood = enamel(0x89100b, 'paint')
const visor = enamel(0x0d2534, 'paint'), leather = enamel(0x171b25, 'rubber')
const tread = enamel(0x252931, 'rubber'), wood = enamel(0x66341d, 'rubber')
const jade = enamel(0x58faff, 'lamp', 2.9), filament = enamel(0xffbd72, 'lamp', 5)
const tail = enamel(0xff2810, 'brake', 6)
const sides = [-1, 1], tau = Math.PI * 2, vertical = new T.Vector3(0, 1, 0)
const v = (p: V) => new T.Vector3(...p)

// Bake static fittings by finish and moving part. No draw call per link or rivet.
class Part {
  private pieces = new Map<Paint['kind'], {p:number[], n:number[], c:number[], i:number[]}>()
  constructor(private node: T.Group, private origin: V = [0,0,0]) {}
  add(material: Paint, shape: T.BufferGeometry, at: V, rotation?: V | T.Quaternion) {
    const { kind, tint } = material
    let batch = this.pieces.get(kind)
    if (!batch) this.pieces.set(kind, batch = {p:[], n:[], c:[], i:[]})
    if (rotation) shape.applyQuaternion(Array.isArray(rotation)
      ? new T.Quaternion().setFromEuler(new T.Euler(...rotation)) : rotation)
    const pos = v(at).sub(v(this.origin))
    shape.translate(pos.x, pos.y, pos.z)
    const offset = batch.p.length / 3
    const { position, normal } = shape.attributes
    for (let i=0; i<position.count; i++) {
      batch.p.push(position.getX(i), position.getY(i), position.getZ(i))
      batch.n.push(normal.getX(i), normal.getY(i), normal.getZ(i))
      batch.c.push(tint.r, tint.g, tint.b)
    }
    const index = shape.index
    for (let i=0; i<(index ? index.count : position.count); i++)
      batch.i.push(offset + (index ? index.getX(i) : i))
    shape.dispose()
  }
  box(m:Paint, p:V, s:V, angle:V=[0,0,0], bevel=0) {
    this.add(m, bevel ? new RoundedBoxGeometry(...s, 1, bevel) : new T.BoxGeometry(...s), p, angle)
  }
  oval(m:Paint, p:V, s:V, angle:V=[0,0,0]) {
    this.add(m, new T.SphereGeometry(1, 20, 12).scale(...s), p, angle)
  }
  rod(m:Paint, a:V, b:V, r:number, end=r, sides=10) {
    const axis = v(b).sub(v(a)), len = axis.length()
    const q = new T.Quaternion().setFromUnitVectors(vertical, axis.normalize())
    this.add(m, new T.CylinderGeometry(end, r, len, sides), v(b).lerp(v(a), .5).toArray(), q)
  }
  pipe(m:Paint, points:V[], r:number) {
    for (let i=1; i<points.length; i++) this.rod(m, points[i-1], points[i], r, r, 6)
  }
  rim(m:Paint, p:V, r:number, thickness:number, xAxis=false) {
    this.add(m, new T.TorusGeometry(r, thickness, 6, 48), p, [0,xAxis ? Math.PI*.5 : 0,0])
  }
  finish() {
    for (const [kind, batch] of this.pieces) {
      const geo = new T.BufferGeometry()
      for (const [key,values] of [['position',batch.p], ['normal',batch.n], ['color',batch.c]] as const)
        geo.setAttribute(key, new T.Float32BufferAttribute(values, 3))
      geo.setIndex(batch.i)
      const mat = kind==='lamp' || kind==='brake' ? new T.MeshBasicMaterial({vertexColors:true}) :
        new T.MeshStandardMaterial({vertexColors:true, metalness:kind==='metal'?.73:kind==='paint'?.34:.06,
          roughness:kind==='rubber'?.53:kind==='paint'?.22:.31})
      mat.name = kind
      this.node.add(new T.Mesh(geo,mat))
    }
    this.pieces.clear()
  }
}

function group(parent:T.Object3D, name:string, at:V=[0,0,0]) {
  const g = new T.Group()
  g.name = name
  g.position.set(...at)
  parent.add(g)
  return g
}

function wheel(parent:T.Group, front:boolean, id:string) {
  const magnet = id==='M2'
  const r = front ? .371 : .392, w = front ? .093 : .1395
  const node = group(parent, front ? 'FrontWheel_Pivot' : 'RearWheel_Pivot',
    front ? [0,r-.897,-.92+.636] : [0,r,.921])
  const p = new Part(node)
  const h = magnet ? .775 : .668
  const profile = [[h,-.7],[.79,-.94],[.87,-1],[.95,-.84],[.988,-.51],[1,0],
    [.988,.51],[.95,.84],[.87,1],[.79,.94],[h,.7],[h,-.7]]
  const casing = new T.LatheGeometry(profile.map(([scale,x])=>new T.Vector2(scale*r,w*x)),64)
  p.add(leather,casing,[0,0,0],[0,0,Math.PI*.5])
  for (const side of sides) {
    p.rim(red,[side*w*.63,0,0],r*h,.019,true)
    p.rim(gold,[side*w*.8,0,0],r*(h+.015),.003,true)
    if (id!=='M6') p.rim(jade,[side*w*.8,0,0],r*h-.008,.004,true)
    if (magnet) {
      p.rim(steel,[side*w*.52,0,0],r*.667,.024,true)
      p.rim(red,[side*w*.29,0,0],r*.625,.019,true)
    } else {
      p.rim(steel,[side*w*.83,0,0],.157,.013,true)
      for (let i=0; i<8; i++) {
        const a=tau*i/8
        p.rod(iron,[side*w*.62,.046*Math.cos(a),.046*Math.sin(a)],
          [side*w*.46,.25*Math.cos(a+.17),.25*Math.sin(a+.17)],.022,.012)
      }
      p.rod(gold,[0,0,0],[side*w,0,0],.066,.056,16)
    }
    // Narrow chevrons conform to the tyre crown instead of clipping through it.
    for (let i=0; i<42; i++) {
      const a=tau*i/42
      const xy = (x:number, rad:number, da:number):V =>
        [x*w*side, Math.cos(a+da)*rad*r, Math.sin(a+da)*rad*r]
      p.pipe(tread,[xy(.04,.995,0),xy(.51,.985,.065),xy(.84,.944,.09)],.0025)
    }
  }
  p.finish()
}

function courier(p:Part) {
  p.box(iron,[0,.842,.905],[.671,.044,.379],[0,0,0],.016)
  for(let i=0;i<6;i++) p.box(i%2 ? wood : enamel(0x552d20,'rubber'),
    [(i-2.5)*.098,1.04,.905],[.097,.331,.335],[0,0,0],.004)
  for(const y of [.894,1.139,1.189]) p.box(steel,[0,y,.905],[.608,.027,.356],[0,0,0],.007)
  for(const side of sides) {
    for(const x of [.277,.159]) {
      p.box(iron,[x*side,1.04,.905],[.027,.347,.363],[0,0,0],.003)
      for(const y of [.894,1.139,1.189]) p.rod(gold,[side*x,y,1.086],[side*x,y,1.094],.007,.005,6)
    }
    for(const x of [.235,.264]) p.rod(gold,[side*x,.93,1.089],[side*x,1.105,1.089],.005)
    p.pipe(jade,[[side*.21,1.107,1.092],[side*.20,1.107,1.092],[side*.20,1.03,1.092],
      [side*.177,1.03,1.092],[side*.177,.964,1.092]],.003)
  }
  p.rod(iron,[0,1.047,1.066],[0,1.047,1.107],.134,.134,48)
  p.rim(gold,[0,1.047,1.109],.129,.006)
  p.rim(jade,[0,1.047,1.112],.114,.005)
  p.rim(gold,[0,1.047,1.112],.093,.003)
  const rune = (sign:number, points:[number,number][]) =>
    p.pipe(jade,points.map(([x,y])=>[sign*x*.225,1.047+y*.225,1.114]),.004)
  for(const side of sides) {
    rune(side,[[.04,.31],[.185,.31],[.185,.2],[.11,.2],[.11,.13],[.274,.13],[.274,.22]])
    rune(side,[[.25,.03],[.25,-.14],[.156,-.14],[.156,-.24],[.075,-.24],[.075,-.104],[0,-.054]])
    rune(side,[[.3,-.043],[.328,-.043],[.328,.079],[.195,.079],[.195,.008],[.092,.008]])
  }
  rune(1,[[0,.372],[0,-.362]])
  rune(1,[[-.12,.147],[.12,.147]])
}

function rider(parent:T.Group) {
  const body = group(parent,'Rider_Root')
  const p = new Part(body)
  const neck:V=[0,1.242,-.23]
  const helmet=new Part(group(body,'Rider_Head_Pivot',neck),neck)
  p.oval(leather,[0,.805,.267],[.18,.133,.153])
  p.oval(leather,[0,.98,.09],[.17,.278,.118],[-.85,0,0])
  p.oval(oxblood,[0,1.061,-.016],[.214,.177,.123],[-.85,0,0])
  p.rod(iron,[0,1.089,-.057],[0,1.266,-.222],.082,.075)
  helmet.oval(iron,[0,1.318,-.203],[.114,.145,.139])
  helmet.oval(visor,[0,1.316,-.273],[.113,.084,.084])
  helmet.box(iron,[0,1.242,-.286],[.132,.077,.12],[.18,0,0],.026)
  for (let i=0;i<9;i++) {
    const y=.891+i*.039,z=.348-i*.044
    p.box(iron,[0,y,z],[.082,.048,.035],[-.85,0,0],.008)
    p.box(jade,[0,y+.016,z+.014],[.043,.012,.01],[-.85,0,0])
  }
  for (const s of sides) {
    const arm:V=[.205*s,1.133,-.082],elbow:V=[.453*s,.951,-.105]
    const knee:V=[.269*s,.69,-.111],boot:V=[.284*s,.369,.164]
    p.rod(leather,[.113*s,.821,.276],knee,.113,.075)
    p.rod(oxblood,[.188*s,.869,.232],[.26*s,.762,-.056],.063,.071)
    p.rod(iron,knee,boot,.074,.047)
    p.rod(oxblood,[.282*s,.65,-.09],[.293*s,.444,.083],.071,.053)
    p.box(red,knee,[.137,.162,.127],[.1,0,0],.041)
    p.pipe(gold,[[.211*s,.711,-.171],[.258*s,.733,-.177],[.314*s,.709,-.165]],.0038)
    p.rod(steel,knee,[.345*s,.69,-.111],.031)
    p.rod(gold,[.345*s,.69,-.111],[.349*s,.69,-.111],.018,.018,6)
    p.box(leather,[.284*s,.327,.081],[.115,.102,.237],[-.07,0,0],.029)
    p.box(oxblood,[.284*s,.359,.159],[.118,.086,.103],[0,0,0],.022)
    p.rod(leather,arm,elbow,.081,.056)
    p.rod(steel,elbow,[.366*s,1.054,-.331],.064,.041)
    p.rod(leather,[.366*s,1.054,-.331],[.361*s,1.031,-.411],.043,.046)
    p.rod(oxblood,[.242*s,1.106,-.078],[.322*s,1.062,-.093],.079,.068,8)
    p.rod(iron,[.332*s,1.041,-.101],[.362*s,1.018,-.104],.07,.067)
    p.rod(steel,[.38*s,1.047,-.305],[.37*s,1.057,-.336],.052,.05)
    p.rod(gold,[.373*s,1.053,-.321],[.37*s,1.055,-.326],.054)
    p.pipe(gold,[[.506*s,.963,-.137],[.469*s,.982,-.232],[.425*s,1.036,-.31]],.003)
    for(let j=0;j<4;j++) {
      const x=s*(.328+j*.021)
      p.rod(iron,[x,1.061,-.398],[x,1.053,-.442],.012,.011,7)
      p.rod(leather,[x,1.053,-.442],[x,1.021,-.447],.011,.01,7)
    }
    p.oval(red,[.226*s,1.129,-.081],[.104,.091,.115],[0,0,-.59*s])
    p.oval(oxblood,[.196*s,1.175,-.074],[.084,.047,.098],[0,0,-.45*s])
    p.oval(iron,elbow,[.07,.065,.062])
    p.rod(gold,elbow,[.515*s,.951,-.105],.034,.032)
    p.rod(iron,elbow,[.522*s,.951,-.105],.021)
    p.pipe(gold,[[.133*s,1.201,-.077],[.218*s,1.209,-.072],[.286*s,1.178,-.061]],.004)
    helmet.oval(red,[.098*s,1.347,-.192],[.024,.074,.073])
    helmet.rod(steel,[.097*s,1.319,-.203],[.125*s,1.319,-.203],.043)
    helmet.rim(jade,[.126*s,1.319,-.203],.024,.002,true)
    helmet.pipe(jade,[[0,1.288,-.358],[.065*s,1.273,-.335],[.105*s,1.292,-.286]],.0027)
    helmet.pipe(red,[[.064*s,1.406,-.119],[.056*s,1.441,-.172],[.05*s,1.442,-.242],
      [.043*s,1.413,-.305]],.012)
    p.pipe(steel,[[.055*s,.943,.279],[.154*s,1.106,.128],[.187*s,1.175,.019]],.016)
    p.pipe(iron,[[.022*s,.991,-.136],[.126*s,1.078,-.123],[.162*s,1.171,-.121]],.014)
    p.pipe(gold,[[.038*s,1.017,-.145],[.128*s,1.078,-.138],[.168*s,1.169,-.134]],.003)
    helmet.pipe(gold,[[.067*s,1.416,-.27],[.09*s,1.372,-.305],[.112*s,1.345,-.259]],.003)
    helmet.pipe(steel,[[.012*s,1.211,-.341],[.052*s,1.254,-.335],[.093*s,1.274,-.29]],.004)
  }
  p.finish();helmet.finish()
}

export function fallbackBike(id:string) {
  const root = new T.Group()
  root.name = 'Vehicle_Root'
  const body = new Part(group(root,'Chassis_Group'))
  const origin:V = [0,.897,-.636], fork = group(root,'FrontFork_Pivot',origin)
  const bars = new Part(fork,origin), classic = id==='M6'
  wheel(fork,true,id)
  wheel(root,false,id)
  rider(root)
  if (classic) {
    courier(body)
    bars.rod(iron,[0,.852,-.647],[0,.864,-.85],.119,.093,24)
    bars.rim(gold,[0,.864,-.853],.086,.006)
    for(let i=-4;i<=4;i++) for(let j=-4;j<=4;j++) {
      const x=i*.019, y=(j+(i%2)*.5)*.022
      if (x*x+y*y<.074**2) bars.rod(filament,[x,.864+y,-.849],[x,.864+y,-.859],.01,.01,6)
    }
  } else {
    body.oval(red,[0,.512,-.047],[.196,.291,.383],[-.47,0,0])
    bars.oval(red,[0,.814,-.795],[.157,.073,.237],[.19,0,0])
    bars.oval(visor,[0,.887,-.718],[.125,.071,.231],[.30,0,0])
    if(id==='M1') {
      body.oval(red,[0,.977,.865],[.24,.171,.303],[-.06,0,0])
      body.box(iron,[0,1.004,1.146],[.231,.084,.052],[0,0,0],.012)
      for(let i=-2;i<=2;i++) body.box(jade,[i*.039,1.004,1.174],[.021,.034+.011*(i%2===0?1:0),.003])
    } else {
      body.oval(red,[0,.89,.786],[.214,.076,.292],[-.1,0,0])
      body.box(red,[0,.936,.921],[.391,.047,.176],[-.1,0,0],.019)
    }
  }
  body.box(leather,[0,.669,.276],[.292,.067,.413],[0,0,0],.024)
  body.oval(classic?oxblood:red,[0,.74,-.219],[.179,.13,.305])
  body.box(iron,[0,.391,.044],[.287,.316,.581],[0,0,0],.056)
  for(let i=0;i<8;i++) body.box(steel,[0,.45+.022*i,-.134],[.316,.008,.231])
  bars.box(iron,[0,.989,-.529],[.199,.036,.135],[0,0,0],.011)
  for(let j=0;j<8;j++) bars.box(jade,[-.056+j*.015,1.009,-.51],[.011,.004,.014+j*.004])
  const tailZ = classic ? 1.1 : id==='M1' ? 1.14 : 1.048
  const exhaustZ = classic ? 1.104 : .995, exhaustY = classic ? .428 : .814
  for (const s of sides) {
    const x = s*(classic?.269:.188)
    body.rod(steel,[.176*s,.381,.225],[.196*s,.822,.926],.034)
    body.rod(iron,[.164*s,.41,.058],[.184*s,.41,.058],.114,.107,24)
    body.rim(gold,[.186*s,.41,.058],.082,.004,true)
    for(let i=0;i<8;i++) {
      const a=i*tau/8, y=.41+.094*Math.cos(a), z=.058+.094*Math.sin(a)
      body.rod(steel,[.18*s,y,z],[.19*s,y,z],.008,.007,6)
    }
    body.pipe(gold,[[.079*s,.785,-.47],[.154*s,.786,-.349],[.17*s,.793,-.22],[.139*s,.777,-.053]],.004)
    body.rod(iron,[.161*s,.625,.309],[.153*s,.837,.898],.044)
    body.rod(iron,[.143*s,.39,.117],[.193*s,.392,id==='M2'?.692:.921],.054,.04)
    body.rod(gold,[.178*s,.405,.506],[.178*s,.759,.731],.026)
    for(let j=1;j<=9;j++) body.add(red,new T.TorusGeometry(.037,.007,5,14),
      [.178*s,.405+.0354*j,.506+.0225*j],[-1,0,0])
    body.rod(iron,[.11*s,.257,.133],[.36*s,.257,.077],.018)
    body.rod(steel,[.122*s,.264,.271],[.122*s,.792,-.52],.034)
    body.rod(gold,[.164*s,.313,-.336],[.123*s,.784,-.555],.019)
    body.rod(steel,[x,exhaustY-.032,exhaustZ-.402],[x,exhaustY,exhaustZ],.044,.06,16)
    body.rod(leather,[x,exhaustY,exhaustZ],[x,exhaustY,exhaustZ+.009],.049)
    for(let j=0;j<5;j++) body.rim(gold,[x,exhaustY-j*.002,exhaustZ-j*.024],.057-j*.001,.004)
    body.rim(id==='M2'?jade:oxblood,[x,exhaustY,exhaustZ+.011],.037,.004)
    body.pipe(tail,[[0,.851,tailZ],[s*.11,.863,tailZ-.01],[s*.156,.873,tailZ-.063]],.014)
    bars.pipe(iron,[[0,.915,-.62],[.226*s,1.026,-.44],[.443*s,1.031,-.411]],.023)
    bars.rod(gold,[s*.422,1.031,-.411],[s*.437,1.031,-.411],.026)
    bars.rod(gold,[s*.127,.912,-.628],[s*.124,.602,-.796],.033,.027)
    if (id==='M2') {
      bars.rim(steel,[s*.103,.371,-.92],.225,.026,true)
      bars.pipe(iron,[[s*.124,.602,-.796],[s*.127,.528,-.572],[s*.137,.333,-.655]],.044)
      body.rim(iron,[s*.133,.392,.921],.234,.033,true)
    } else {
      bars.rod(steel,[s*.124,.602,-.796],[s*.132,.371,-.92],.021)
      bars.rod(iron,[0,.371,-.92],[s*.141,.371,-.92],.047)
    }
    if (!classic) {
      bars.pipe(id==='M1'?jade:filament,
        [[s*.031,.803,-.985],[s*.12,.831,-.938],[s*.166,.85,-.88]],.009)
      bars.rod(red,[s*.171,.806,-.562],[s*.14,.833,-.906],.078,.031,8)
      bars.pipe(gold,[[s*.186,.783,-.577],[s*.18,.815,-.796],[s*.147,.833,-.907]],.005)
      body.pipe(jade,[[s*.176,.307,.1],[s*.168,.324,-.116],[s*.182,.451,-.287]],.004)
    }
  }
  bars.finish()
  body.finish()
  return root
}
