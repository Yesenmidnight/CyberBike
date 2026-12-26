import { Vector3 } from 'three'

type Sample = {
  p: number[]; t: number[]; normal: number[]; right: number[]
  leftWidth: number; rightWidth: number; sector: string
}
export type Spline = { length: number; step: number; samples: Sample[] }
export type RoadHit = {
  s: number; lateral: number; height: number; normal: Vector3; segment: number
}
const mix = (a: number, b: number, t: number) => a + (b - a) * t
const interpolate = (a: number[], b: number[], t: number) =>
  new Vector3(mix(a[0], b[0], t), mix(a[1], b[1], t), mix(a[2], b[2], t))

/** Closely matches RainRoad.ribbon: L0,R0,L1 and R0,R1,L1. Y is up.
 * No centreline snapping: a point outside both triangles has no support.
 * The caller retains unwrapped s until contact actually breaks. */
export class TrackSurface {
  readonly samples: Sample[]
  readonly length: number
  readonly step: number
  private readonly count: number
  private readonly ribbon: Float32Array
  private bounds: Float32Array
  constructor(data: Spline, readonly edges: Float32Array, private readonly strips = 1) {
    this.samples = data.samples
    this.step = data.step
    this.length = data.length
    this.count = data.samples.length
    if (!this.count || !(this.step > 0) || Math.abs(this.step * this.count - this.length) > .001 ||
        edges.length !== this.count * 6 || !edges.every(Number.isFinite)) {
      throw new Error('Invalid track spline or edge strip')
    }
    // The sandbox uses a single strip. Match the actual Float32 vertices of
    // RainRoad's subdivided deck, including bank transitions and the seam.
    this.ribbon = new Float32Array(this.count*(strips+1)*3)
    this.bounds = new Float32Array(this.count * 4)
    for (let i = 0; i < this.count; i++) {
      const j = i * 6, k = (i + 1) % this.count * 6
      for (let c=0; c<=strips; c++) for (let axis=0; axis<3; axis++) {
        const start = j + axis
        this.ribbon[(i*(strips+1)+c)*3+axis] = mix(edges[start],edges[start+3],c/strips)
      }
      for (const d of [0, 2]) {
        const corners = [edges[j+d], edges[j+3+d], edges[k+d], edges[k+3+d]]
        this.bounds[i*4+d] = Math.min(...corners)
        this.bounds[i*4+d+1] = Math.max(...corners)
      }
    }
  }
  wrap(s: number) { return s - this.length * Math.floor(s / this.length) }
  sample(s: number) {
    const u = this.wrap(s) / this.step, i = Math.floor(u) % this.count, t = u - Math.floor(u)
    const a = this.samples[i], b = this.samples[(i + 1) % this.count]
    const tangent = interpolate(a.t, b.t, t).normalize()
    const right = interpolate(a.right, b.right, t).normalize()
    const normal = new Vector3().crossVectors(right, tangent).normalize()
    right.crossVectors(tangent, normal)
    return {
      s, p: interpolate(a.p, b.p, t), t: tangent, right, normal, sector: a.sector,
      leftWidth: mix(a.leftWidth, b.leftWidth, t), rightWidth: mix(a.rightWidth, b.rightWidth, t)
    }
  }
  point(s: number, lateral: number) {
    const f = this.sample(s)
    const p = f.p.addScaledVector(f.right, lateral)
    const hit = this.contact(p, s)
    if (hit) p.y = hit.height
    return p
  }

  private triangle(x: number, z: number, i: number, a: number, b: number, c: number,
                   second: boolean): RoadHit | null {
    const e = this.ribbon
    const bx = e[b]-e[a], bz = e[b+2]-e[a+2], cx = e[c]-e[a], cz = e[c+2]-e[a+2]
    const rx = x-e[a], rz = z-e[a+2], area = bx*cz - bz*cx
    if (Math.abs(area) < 1e-10) return null
    const v = (rx*cz-rz*cx)/area, w = (bx*rz-bz*rx)/area, u = 1-v-w
    if (v < -1e-7 || w < -1e-7 || u < -1e-7) return null
    const j = (i + 1) % this.count, f = second ? v+w : w
    const s0 = this.samples[i], s1 = this.samples[j]
    // The triangle's UV station is biased across tight curves. Invert the interpolated
    // centre/right frame separately, preserving the actual triangle height and smooth normal.
    const dx = s1.p[0]-s0.p[0], dz = s1.p[2]-s0.p[2]
    const ax = s1.right[0]-s0.right[0], az = s1.right[2]-s0.right[2]
    let t = f
    for (let n=0; n<3; n++) {
      const px = x-s0.p[0]-t*dx, pz = z-s0.p[2]-t*dz
      const xx = s0.right[0]+t*ax, zz = s0.right[2]+t*az
      const derivative = -dx*zz + px*az + dz*xx - pz*ax
      if (Math.abs(derivative) < 1e-9) break
      t = Math.min(1,Math.max(0,t-(px*zz-pz*xx)/derivative))
    }
    const right = interpolate(s0.right,s1.right,t).normalize()
    return {
      s: (i + t) * this.step, segment: i,
      height: u*e[a+1] + v*e[b+1] + w*e[c+1],
      normal: interpolate(s0.normal, s1.normal, f).normalize(),
      lateral: ((x-s0.p[0]-t*dx)*right.x + (z-s0.p[2]-t*dz)*right.z) /
        (right.x*right.x+right.z*right.z)
    }
  }
  private at(x: number, z: number, i: number) {
    const b = this.bounds, k = 4*i
    if (x < b[k]-1e-6 || x > b[k+1]+1e-6 || z < b[k+2]-1e-6 || z > b[k+3]+1e-6) return null
    const row = (this.strips+1)*3
    let j = row*i, l = row*((i+1) % this.count)
    for (let c=0; c<this.strips; c++,j+=3,l+=3) {
      const hit = this.triangle(x,z,i,j,j+3,l,false) ?? this.triangle(x,z,i,j+3,l+3,l,true)
      if (hit) return hit
    }
    return null
  }
  /** Restrict candidate faces AND final station to ±35 m through the start/finish seam. */
  contact(p: Pick<Vector3,'x'|'z'>, s: number): RoadHit | null {
    const base = Math.floor(s / this.step)
    const count = Math.ceil(35 / this.step)
    for (let n=0; n<=2*count; n++) {
      const j = base + (n%2 ? (n+1)/2 : -n/2), i = ((j%this.count)+this.count)%this.count
      const hit = this.at(p.x,p.z,i)
      if (!hit) continue
      hit.s += (j-i)*this.step
      if (Math.abs(hit.s-s) <= 35) return hit
    }
    return null
  }
  /** Only for a free fall off the deck. A second deck may catch a falling player
   * solely on downward crossing, never by proximity to its XZ centreline. */
  crossedBelow(p: Vector3, previousY: number, s: number) {
    if (p.y >= previousY) return null
    let best: RoadHit | null = null
    for (let i=0; i<this.count; i++) {
      const h = this.at(p.x,p.z,i)
      if (!h || h.height < p.y || h.height > previousY) continue
      if (!best || best.height < h.height) best = h
    }
    if (best) best.s += Math.round((s-best.s)/this.length)*this.length
    return best
  }
}
