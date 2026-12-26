import { Object3D, SkinnedMesh, Vector3 } from 'three'
import type { TrackSurface } from './TrackSurface'

/** Slerp between two valid joint configurations need not keep either foot above
 * the ground. Evaluate the actual four-weight foot vertices.
 * Use each foot's lowest point along the local normal for two exact road queries. */
export class SoleGuard {
  private groups: {mesh:SkinnedMesh; left:number[]; right:number[]}[] = []
  private point = new Vector3()
  private lowest = new Vector3()
  lastCorrection = 0
  peakCorrection = 0
  evaluations = 0
  constructor(private actor:Object3D, private track:TrackSurface) {
    actor.traverse(mesh=>{
      if (!(mesh instanceof SkinnedMesh)) return
      const position = mesh.geometry.attributes.position
      const left:number[] = [], right:number[] = []
      for (let i=0;i<position.count;i++) {
        if (position.getY(i) <= .145) (position.getX(i)<0 ? left : right).push(i)
      }
      this.groups.push({mesh,left,right})
    })
  }
  apply(enabled:boolean, s:number, normal:Vector3) {
    this.lastCorrection = 0
    if (!enabled || !this.groups.length) return
    this.evaluations++
    for (const g of this.groups) {
      for (const indices of [g.left,g.right]) {
        if (!indices.length) continue
        let min = Infinity
        for (const id of indices) {
          g.mesh.getVertexPosition(id,this.point).applyMatrix4(g.mesh.matrixWorld)
          const altitude = this.point.dot(normal)
          if (altitude < min) {
            min = altitude
            this.lowest.copy(this.point)
          }
        }
        const floor = this.track.contact(this.lowest,s)
        // Allow a tenth of a millimetre for Float32 world matrices and the
        // change of triangle normal between neighbouring sole vertices.
        if (floor) this.lastCorrection = Math.max(this.lastCorrection,floor.height-this.lowest.y+.0001)
      }
    }
    if (this.lastCorrection > 0) {
      this.peakCorrection = Math.max(this.peakCorrection,this.lastCorrection)
      this.actor.position.y += this.lastCorrection
      this.actor.updateMatrixWorld(true)
    }
  }
}
