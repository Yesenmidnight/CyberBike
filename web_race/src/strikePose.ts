import * as T from 'three'
import type { StrikePose } from './combat'

// Hip, knee and ankle landmarks in the seated GLBs, in millimetres.
// Coordinates are local to the bike, reflected onto its right side.
const legs = [
  [ 92,900,312, 323,691,64, 291,398,403],
  [107,902,312, 345,710,30, 302,404,392],
  [ 87,929,312, 321,756,31, 299,398,388],
  [100,940,312, 379,688,49, 312,414,399],
  [ 87,920,312, 336,674,71, 294,389,382],
  [ 94,940,312, 350,693,56, 300,407,402],
  [ 94,937,312, 348,677,55, 303,399,400]
]
const { smoothstep } = T.MathUtils
type V = T.Vector3
const vec = (x=0,y=0,z=0)=>new T.Vector3(x,y,z)

// Rotate each link about its own pivot. Transport the child joint with
// its parent, preserving bone lengths through the wind-up and recovery.
function link(origin:V, direction:V, chamber:V, hit:V, twist=0) {
  const base = direction.clone().normalize()
  const to = (v:V)=>new T.Quaternion().setFromUnitVectors(base,v.normalize())
  const ready = to(chamber), end = to(hit), q = new T.Quaternion()
  if (twist) end.premultiply(new T.Quaternion().setFromAxisAngle(hit,twist))
  const matrix = new T.Matrix4(), offset = vec(), next = vec()
  return {
    matrix,
    rotate(pivot:V, raised:number, extended:number, close=0) {
      q.identity().slerp(ready,raised).slerp(end,extended)
      matrix.makeRotationFromQuaternion(q)
      // Close the extended fingers of the riding glove around the palm.
      if (close) matrix.scale(offset.set(1-.15*close,1,1-.48*close))
      matrix.setPosition(offset.copy(pivot).sub(next.copy(origin).applyMatrix4(matrix)))
      return next.copy(direction).applyQuaternion(q).add(pivot)
    }
  }
}

function chain(arm:boolean, root:V, joint:V, end:V) {
  const a = joint.clone().sub(root), b = end.clone().sub(joint)
  const upper = arm ? link(root,a,vec(.56,.07,.78),vec(1,.16,.08))
                    : link(root,a,vec(.82,.04,-.58),vec(1,-.04,-.19))
  // Fold the boot rearwards before extending so the inside kick clears
  // the road even at the steering model's maximum 32-degree lean.
  const lower = arm ? link(joint,b,vec(.36,.35,-.82),vec(1,.03,-.14))
                    : link(joint,b,vec(.03,-.6,.8),vec(1,-.16,.12))
  const tip = arm ? link(end,vec(0,0,-1),vec(.34,.3,-.9),vec(1,0,-.12))
                  : link(end,vec(0,-1,0),vec(.38,-1,0),vec(1,-.11,0),.93)
  const start = vec()
  return {
    upper:upper.matrix.elements, lower:lower.matrix.elements, tip:tip.matrix.elements,
    split:a.clone().normalize().add(b.clone().normalize()).normalize(),
    pose(raised:number, extended:number) {
      if (arm) start.set(.095*extended,.035*raised,.036*raised-.058*extended)
      else start.set(.028*raised,.025*raised,0)
      const middle = upper.rotate(start.add(root),raised,extended)
      const distal = lower.rotate(middle,raised,extended)
      tip.rotate(distal,raised,extended,arm ? raised : 0)
    }
  }
}

// The vehicles ship with riding meshes baked to one pose. Bind only the
// four limbs, on first use. No extra GLBs, draw calls or shader variants.
export function strikeRig(mesh:T.Mesh, index:number, shoulder:V, elbow:V, wrist:V) {
  const g = mesh.geometry, {position,normal} = g.attributes
  const rest = position.clone(), normals = normal.clone()
  const dp = g.morphAttributes.position![0], dn = g.morphAttributes.normal![0]
  const l = legs[index].map(x=>x*.001)
  const hip=vec().fromArray(l), knee=vec().fromArray(l,3), ankle=vec().fromArray(l,6)
  const punch=chain(true,shoulder,elbow,wrist), kick=chain(false,hip,knee,ankle)
  const ids = [[],[],[],[]] as number[][]
  const weights = new Float32Array(position.count*3)
  const group = new Int8Array(position.count).fill(-1), p=vec()
  // A sloped plane passes through the clearance between forearm and thigh.
  const divide = [.878,.887,.897,.938,.889,.909,.887][index]
  for (let i=0;i<position.count;i++) {
    p.fromBufferAttribute(rest,i)
    const side=p.x<0 ? 0 : 1
    p.x=Math.abs(p.x)
    const {x,y,z}=p
    const cut = y-divide-.42*z, arm = cut>0
    let total:number, bend:number, distal:number
    if (arm) {
      const grip = smoothstep(x,.175,.266)*(1-smoothstep(y,1.02,1.13))*(1-smoothstep(z,-.185,.01))
      const sleeve = smoothstep(x,shoulder.x-.095,shoulder.x+.118)*
        (1-smoothstep(y,shoulder.y+.067,shoulder.y+.152))*(1-smoothstep(z,.144,.236))
      total = Math.max(grip,sleeve)
      bend = smoothstep(p.sub(elbow).dot(punch.split),-.117,.095)
      distal = smoothstep(wrist.z-z,-.044,.046)
    } else {
      total = smoothstep(x,.032,.135)*smoothstep(.7*(x-hip.x)+.56*(hip.y-y)+.45*(hip.z-z),-.035,.197)
      bend = smoothstep(p.sub(knee).dot(kick.split),-.099,.094)
      distal = smoothstep(ankle.y-y,-.068,.043)
    }
    const outer = smoothstep(x,.164,.255)*(1-smoothstep(z,.065,.150))
    total *= T.MathUtils.lerp(smoothstep(Math.abs(cut),0,.072),1,outer)
    if (!total) continue
    group[i] = side + (arm?0:2)
    ids[group[i]].push(i)
    weights[3*i] = total*(1-bend)
    weights[3*i+1] = total*bend*(1-distal)
    weights[3*i+2] = total*bend*distal
  }

  // On the two scans with fused glove/thigh seams, collapse only their
  // connecting triangles while the limbs separate. Restore the exact
  // source indices as soon as the hand or boot returns.
  const tris=g.index, bridges:number[][]=[[],[]]
  if (tris && (index===3 || index===4)) for (let j=0;j<tris.count;j+=3) {
    const i=tris.getX(j), b=tris.getX(j+1), c=tris.getX(j+2)
    const lo=Math.min(group[i],group[b],group[c]), hi=Math.max(group[i],group[b],group[c])
    if (lo>=0 && hi-lo===2 && Math.max(Math.abs(rest.getX(i)),Math.abs(rest.getX(b)),Math.abs(rest.getX(c)))>.23) bridges[lo].push(j,b,c)
  }
  let active=-1
  function seam(id:number, folded:boolean) {
    if (!tris) return
    const list=bridges[id%2]
    for(let k=0;k<list.length;k+=3) {
      const j=list[k], a=tris.getX(j)
      tris.setX(j+1,folded?a:list[k+1])
      tris.setX(j+2,folded?a:list[k+2])
    }
    if (list.length) tris.needsUpdate=true
  }

  // Race tuck remains a GPU morph. Subtract its contribution under the
  // moving link, fading into the original shoulder / seat at the root.
  const n=vec(), q=vec()
  return (strike:StrikePose|null,tuck:number)=>{
    const id=strike ? (strike.kind==='punch'?0:2)+(strike.side>0?1:0) : -1
    if (id!==active) {
      if (active!==-1) {
        for(const i of ids[active]) {
          position.setXYZ(i,rest.getX(i),rest.getY(i),rest.getZ(i))
          normal.setXYZ(i,normals.getX(i),normals.getY(i),normals.getZ(i))
        }
        position.needsUpdate=normal.needsUpdate=true
        seam(active,false)
      }
      if (id!==-1) seam(id,true)
      active=id
    }
    if (!strike) return
    const {side,phase}=strike, limb=id<2?punch:kick
    const raised=smoothstep(phase,0,.23)*(1-smoothstep(phase,.73,1))
    const extended=smoothstep(phase,.16,.4)*(1-smoothstep(phase,.57,.84))
    limb.pose(raised,extended)
    const {upper:a,lower:b,tip:c}=limb
    for(const i of ids[id]) {
      const k=3*i, u=weights[k], v=weights[k+1], w=weights[k+2]
      const fixed=1-u-v-w, cancel=(1-fixed)*raised*tuck
      p.fromBufferAttribute(rest,i); p.x*=side
      n.fromBufferAttribute(normals,i); n.x*=side
      for(let j=0;j<3;j++) {
        const x=u*a[j]+v*b[j]+w*c[j]+(j===0?fixed:0)
        const y=u*a[4+j]+v*b[4+j]+w*c[4+j]+(j===1?fixed:0)
        const z=u*a[8+j]+v*b[8+j]+w*c[8+j]+(j===2?fixed:0)
        const t=u*a[12+j]+v*b[12+j]+w*c[12+j], sign=j===0?side:1
        position.setComponent(i,j,sign*(x*p.x+y*p.y+z*p.z+t)-cancel*dp.getComponent(i,j))
        q.setComponent(j,sign*(x*n.x+y*n.y+z*n.z))
      }
      q.normalize()
      normal.setXYZ(i,q.x-cancel*dn.getX(i),q.y-cancel*dn.getY(i),q.z-cancel*dn.getZ(i))
    }
    position.needsUpdate=normal.needsUpdate=true
  }
}
