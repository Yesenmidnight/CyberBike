import * as T from 'three'
import type { Track } from './track'

export const ROAD_STRIPS=12
const ROW=ROAD_STRIPS+1

// Neighbouring stations only. All coordinates below are in the local track
// frame of this bike, including its current lateral offset and bank.
class Face {
  origin=new T.Vector3()
  u=new T.Vector3()
  v=new T.Vector3()
  inv=0
  set(a:T.Vector3,b:T.Vector3,c:T.Vector3) {
    this.origin.copy(a)
    this.u.subVectors(b,a)
    this.v.subVectors(c,a)
    this.inv=1/(this.u.x*this.v.z-this.v.x*this.u.z)
  }
  height(x:number,z:number) {
    x-=this.origin.x
    z-=this.origin.z
    const s=(x*this.v.z-z*this.v.x)*this.inv
    const t=(z*this.u.x-x*this.u.z)*this.inv
    return s>=-1e-6 && t>=-1e-6 && s+t<=1.000001
      ? this.origin.y+s*this.u.y+t*this.v.y : NaN
  }
}

export class TyreSupport {
  private points=Array.from({length:ROW*11},()=>new T.Vector3())
  private faces=Array.from({length:20*ROAD_STRIPS},()=>new Face())
  private inverse=new T.Matrix4()
  private local=new T.Matrix4()
  private axis=new T.Vector3()
  private at=0
  readonly front=new T.Vector3()
  readonly rear=new T.Vector3()
  prepare(root:T.Object3D, track:Track, s:number) {
    root.updateWorldMatrix(true,false)
    this.inverse.copy(root.matrixWorld).invert()
    const i=Math.floor(track.wrap(s)/track.step)-5
    const n=track.samples.length
    for(let j=0;j<11;j++){
      const offset=6*((i+j+n)%n)
      const e=track.edges, x=e[offset], y=e[offset+1], z=e[offset+2]
      for(let k=0;k<ROW;k++){
        const u=k/ROAD_STRIPS
        this.points[j*ROW+k].set(
          Math.fround(x+(e[offset+3]-x)*u),
          Math.fround(y+(e[offset+4]-y)*u),
          Math.fround(z+(e[offset+5]-z)*u)
        ).applyMatrix4(this.inverse)
      }
    }
    // Exactly the winding and diagonal of road.ts ribbon().
    for(let j=0;j<10;j++)for(let k=0;k<ROAD_STRIPS;k++) {
      const p=j*ROW+k, f=(j*ROAD_STRIPS+k)*2
      this.faces[f].set(this.points[p],this.points[p+1],this.points[p+ROW])
      this.faces[f+1].set(this.points[p+1],this.points[p+ROW+1],this.points[p+ROW])
    }
  }
  private height(x:number,z:number) {
    // Nearby tyre vertices typically share a face. Find the longitudinal
    // interval before trying other faces, avoiding a full ribbon scan.
    const last=this.faces[this.at].height(x,z)
    if(Number.isFinite(last))return last
    let row=0
    for(;row<9;row++) {
      const start=(row+1)*ROW, a=this.points[start], b=this.points[start+ROAD_STRIPS]
      if((x-a.x)*(b.z-a.z)<(z-a.z)*(b.x-a.x))break
    }
    const first=row*ROW, a=this.points[first], b=this.points[first+ROAD_STRIPS]
    const dx=b.x-a.x, dz=b.z-a.z
    const col=Math.floor(ROAD_STRIPS*((x-a.x)*dx+(z-a.z)*dz)/(dx*dx+dz*dz))
    const start=2*(row*ROAD_STRIPS+Math.max(0,col-1))
    const end=2*(row*ROAD_STRIPS+Math.min(ROAD_STRIPS,col+2))
    for(let i=start;i<end;i++) {
      const y=this.faces[i].height(x,z)
      if(Number.isFinite(y)) {
        this.at=i
        return y
      }
    }
    // Float32 interpolation can move a vertex across the row boundary.
    for(let i=0;i<this.faces.length;i++){
      const y=this.faces[i].height(x,z)
      if(Number.isFinite(y)){this.at=i;return y}
    }
    // A tyre can overhang an edge during contact. Never search another deck.
    return 0
  }
  ground(pivot:T.Object3D) {
    pivot.updateWorldMatrix(true,false)
    const m=this.local.multiplyMatrices(this.inverse,pivot.matrixWorld).elements
    return this.height(m[12],m[14])
  }
  settle(pivot:T.Object3D,carrier:T.Object3D,cloud:Float32Array,contact:T.Vector3) {
    pivot.updateWorldMatrix(true,false)
    const m=this.local.multiplyMatrices(this.inverse,pivot.matrixWorld).elements
    let best=Infinity
    const ground=this.height(m[12],m[14])
    for(let i=0;i<cloud.length;i+=3) {
      const a=cloud[i],b=cloud[i+1],c=cloud[i+2]
      const y=m[1]*a+m[5]*b+m[9]*c+m[13]
      if(y>ground+.16)continue
      const x=m[0]*a+m[4]*b+m[8]*c+m[12]
      const z=m[2]*a+m[6]*b+m[10]*c+m[14]
      const surface=this.height(x,z)
      const gap=y-surface
      if(gap<best) { best=gap; contact.set(x,surface,z) }
    }
    if(!Number.isFinite(best)){
      contact.set(m[12],ground,m[14])
      return
    }
    // Translate the wheel carrier along the track normal, expressed in its
    // parent's frame. Steering and spin remain in the authored local axes.
    this.local.multiplyMatrices(this.inverse,carrier.parent!.matrixWorld).invert()
    this.axis.set(0,1,0).transformDirection(this.local)
    carrier.position.addScaledVector(this.axis,-best)
  }
}
