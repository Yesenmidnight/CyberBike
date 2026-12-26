import * as T from 'three'
import type {Ride} from './ride'
import type {Frame} from './track'

const {clamp,damp,smoothstep}=T.MathUtils

// Position follows the tyre path; the camera can lag a lane change without
// cutting across another deck. Only the local chase offset is filtered.
export class Chase {
  private initialized=false
  private lateral=0
  private load=0
  private steer=0
  private tilt=0
  private throttle=0
  private shift=0
  private gear=1
  private turn=0
  private crest=0
  private prev=0
  private aim=new T.Vector3()
  side=0
  lift=0
  reach=0
  look=0
  pitch=0
  roll=0
  fov=62
  rush=0
  clear(){this.initialized=false}
  update(f:Frame,r:Ride,dt:number,front:boolean,low:boolean){
    if(!this.initialized||r.distance<this.prev||r.distance===0){
      this.lateral=r.lateral
      this.load=this.throttle=this.shift=0
      this.tilt=r.lean
      this.steer=r.course
      this.turn=f.curvature*3
      this.crest=0
      this.initialized=true
      this.gear=r.gear
    }
    this.prev=r.distance
    const v=r.speed,fast=smoothstep(v,4,46),rolling=smoothstep(v,0,13)
    const ahead=r.track.sample(r.s+6+v*.37)
    this.aim.subVectors(ahead.p,f.p)
    const along=Math.max(1,this.aim.dot(f.t))
    const bend=clamp(this.aim.dot(f.right)/along,-.235,.235)
    const slope=clamp(this.aim.dot(f.normal)/along,-.075,.075)
    this.turn=damp(this.turn,bend,9,dt)
    this.crest=damp(this.crest,slope,7,dt)
    this.tilt=damp(this.tilt,r.lean,7,dt)
    this.lateral=damp(this.lateral,r.lateral,7,dt)
    this.steer=damp(this.steer,r.course,8.8,dt)
    this.throttle=damp(this.throttle,clamp(r.longAccel/12,-1,1),6.8,dt)
    if(r.gear>this.gear)this.shift=1
    this.gear=r.gear
    this.shift=damp(this.shift,0,14,dt)
    this.load=damp(this.load,(this.throttle-.25*this.shift)*rolling,10,dt)

    const drag=clamp(this.lateral-r.lateral,-.81,.81)
    const headroom=low?.53:1
    this.side=(low?.52:0)+drag*.94-.24*this.tilt+.55*r.slip
    this.reach=clamp(-.138*fast+.13*this.load+.1*Number(r.boosting),-.35,.15)*(low?.35:1)
    // Small, distance-locked road texture. The camera, never the tyres, takes
    // the residual bounce from the suspension. Weight transfer dominates it.
    const road=rolling*(.004*Math.sin(r.distance*1.17)+.002*Math.sin(r.distance*2.62))
    this.lift=(low||front?-.14*fast-.06*this.load:-.055*fast-.025*this.load)*headroom+
      (.017*this.shift+road)*headroom
    this.look=this.turn*.69+this.steer*.47+r.slip*.15
    this.pitch=low||front ? this.crest*.76+.020*this.load+.011*this.shift+fast*.024 :
      this.crest*.58+.009*this.load+.005*this.shift+fast*.013
    this.roll=-this.tilt*(front?.61:low?.135:.19)
    this.fov=front?69+fast*3:low?53+fast:57+fast*5
    if(r.boosting)this.fov=front?73:low?54:68
    this.rush=rolling*(.005+.021*fast)+(r.boosting?.024:0)
  }
}
