import * as T from 'three'
import type { StrikePose } from './combat'
import { strikeRig } from './strikePose'

// Vehicle-space anchors in mm, Y up, -Z forward. P1 comes from
// v2_remaster/p1/pose.py and the rivals from rivals_pack/work/*/rig.json.
// The shipped Web meshes retain the riding pose but not the arm joints.
//                    hipY   skull Y/Z  shoulder XYZ    elbow XYZ     wrist XYZ
const landmarks = [
  [900, 1211,-250, 193,1135, -79, 356,1002,-10, 404, 932,-249],
  [902, 1153,-171, 154,1099, -60, 312, 999, 39, 395, 970,-255],
  [929, 1180,-258, 145,1128,-112, 311,1018, 16, 395, 956,-249],
  [940, 1213,-262, 229,1176,-111, 368,1085, 36, 411,1011,-247],
  [920, 1146,-158, 146,1117, -16, 322,1002,-34, 395, 954,-256],
  [940, 1162,-273, 198,1121,-105, 331,1034, 13, 395, 993,-255],
  [937, 1167,-279, 203,1112,-113, 355,1011, 19, 395, 966,-253]
]
const { smoothstep: smooth, lerp } = T.MathUtils
const X = new T.Vector3(1,0,0)
// 64 mm leaves clearance for P1's left glove over the wider M1 fairing.
const bar = new T.Vector3(-.064,-.018,-.028)

// All three chassis have the same clip-ons in vehicle coordinates. Keep
// the yoke fixed, taper the riser, move the grip, lever and end cap rigidly.
function bars(out:T.Vector3, x:number, y:number, z:number) {
  const side = Math.abs(x)
  // Exported cap, lever and riser rings have split material seams.
  // Select the rings as units so the neighbouring fairing stays still.
  const ring = side>.239 && side+y>1.085 && y>.830 && z<-.320 && z>-.440
  const k = ring ? side>.269 ? 1 : .62 : 0
  return out.set(x+Math.sign(x)*k*bar.x,y+k*bar.y,z+k*bar.z)
}

function solve(index: number) {
  const a = landmarks[index].map(v=>v*.001)
  const hip = new T.Vector3(0,a[0],.312), skull = new T.Vector3(0,a[1],a[2])
  const shoulder = new T.Vector3().fromArray(a,3), elbow = new T.Vector3().fromArray(a,6)
  const wrist = new T.Vector3().fromArray(a,9)
  const pitch = -11*Math.PI/180
  const bend = (p:T.Vector3)=>p.clone().sub(hip).applyAxisAngle(X,pitch).add(hip)
  // Keep the helmet level. Roll the shoulder in, then rotate the elbow
  // around the shoulder-to-grip axis, preserving both segment lengths.
  const reach = [.090,.074,.069,.032,.101,.058,.060][index]
  const headShift = bend(skull).sub(skull)
  headShift.z -= reach*.50
  const start = bend(shoulder).add(new T.Vector3(-.026,0,-reach))
  const u = wrist.clone().add(bar).sub(start), d = u.length()
  u.normalize()
  const along = (d*d+shoulder.distanceToSquared(elbow)-elbow.distanceToSquared(wrist))/(2*d)
  const radius = Math.sqrt(shoulder.distanceToSquared(elbow)-along*along)
  const pole = new T.Vector3(0,.09,1).projectOnPlane(u).normalize()
  const joint = start.clone().addScaledVector(u,along).addScaledVector(pole,radius)
  const shift = joint.sub(elbow)
  const sin = Math.sin(pitch), cos = Math.cos(pitch)

  // Blend displacement in metric chassis coordinates, including at UV seams.
  // The lower blend protects the tank and the thighs below the elbow.
  function move(out:T.Vector3, x:number, y:number, z:number) {
    const side = Math.abs(x), sign = Math.sign(x)
    const glove = smooth(side,.15,.272)*smooth(-z,.105,.255)*smooth(y,.806,.853)*(1-smooth(y,1.00,1.13))
    const floor = .800+.040*(1-smooth(side,.140,.295))+.034*smooth(-z,.1,.255)
    // R3 and R4 have a planar coat panel running from the hip towards
    // the grip. Keep its long, coplanar triangles on their original plane.
    const coat = index===3 || index===4 ? smooth(side,.18,.266)*(1-smooth(y+.43*z,.885,.988)) : 0
    const grip = lerp(glove,T.MathUtils.clamp((.135-z)/.445,0,1)*smooth(y,.698,.756),coat)
    const active = (1-coat)*(1-glove)*(1-smooth(z,.058,.115))*smooth(y,floor,floor+.226-.102*smooth(side,.264,.327))
    if (!active && !grip) return out.set(x,y,z)
    const head = (1-smooth(side,.109,.207))*smooth(y-.42*z,1.085,1.27)
    const arm = smooth(side,.09,shoulder.x+.048)
    const cuff = smooth(side,.128,elbow.x)
    const dx = lerp(-.026*arm,shift.x,cuff)
    const dy = lerp((cos-1)*(y-hip.y)-sin*(z-hip.z),shift.y,cuff)
    const dz = lerp(sin*(y-hip.y)+(cos-1)*(z-hip.z)-reach*(.5+.5*arm),shift.z,cuff)
    return out.set(x+sign*(active*dx*(1-head)+grip*bar.x),
      y+active*lerp(dy,headShift.y,head)+grip*bar.y,
      z+active*lerp(dz,headShift.z,head)+grip*bar.z)
  }
  return { move, headShift, shoulder, elbow, wrist }
}

/** One GPU morph per affected mesh. No index, UV or rest-pose edits. */
function morph(mesh:T.Mesh, move:typeof bars) {
  const g = mesh.geometry, {position,normal} = g.attributes
  const dp = new T.BufferAttribute(new Float32Array(position.count*3),3)
  const dn = new T.BufferAttribute(new Float32Array(position.count*3),3)
  const p = new T.Vector3(), q = new T.Vector3(), n = new T.Vector3()
  const u = new T.Vector3(), v = new T.Vector3(), w = new T.Vector3()
  const jacobian = new T.Matrix4(), inv = new T.Matrix3(), eps = .0002
  let changed = false
  for (let i=0; i<position.count; i++) {
    const {x,y,z} = p.fromBufferAttribute(position,i)
    move(q,x,y,z)
    if (q.equals(p)) continue
    changed = true
    dp.setXYZ(i,q.x-x,q.y-y,q.z-z)
    // Transform authored normals by the local inverse transpose. Do not
    // recompute split normals from the decimated triangle boundaries.
    move(u,x+eps,y,z).sub(q).divideScalar(eps)
    move(v,x,y+eps,z).sub(q).divideScalar(eps)
    move(w,x,y,z+eps).sub(q).divideScalar(eps)
    inv.getNormalMatrix(jacobian.makeBasis(u,v,w))
    n.fromBufferAttribute(normal,i).applyNormalMatrix(inv)
    dn.setXYZ(i,n.x-normal.getX(i),n.y-normal.getY(i),n.z-normal.getZ(i))
  }
  if (!changed) return false
  g.morphTargetsRelative = true
  g.morphAttributes.position = [dp]
  g.morphAttributes.normal = [dn]
  mesh.updateMorphTargets()
  return true
}

export function raceTuck(mesh:T.Mesh, index:number, model:T.Object3D) {
  const { move, headShift, shoulder, elbow, wrist } = solve(index)
  let limbs:ReturnType<typeof strikeRig>|undefined
  const targets:T.Mesh[] = []
  if (morph(mesh,move)) targets.push(mesh)
  model.getObjectByName('Chassis_Group')?.traverse(node=>{
    if (node instanceof T.Mesh && morph(node,bars)) targets.push(node)
  })
  return {
    headShift,
    set(active:boolean|number,strike:StrikePose|null=null) {
      const k = T.MathUtils.clamp(+active,0,1)
      for (const target of targets) target.morphTargetInfluences![0] = k
      if (strike && !limbs) limbs = strikeRig(mesh,index,shoulder,elbow,wrist)
      limbs?.(strike,k)
    }
  }
}
