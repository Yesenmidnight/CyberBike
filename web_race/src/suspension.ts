import { MathUtils } from 'three'
import type { Ride } from './ride'

const {clamp,smoothstep}=MathUtils

// Exact damped step for a constant target over dt. The critical limit is
// used at walking speed so the fork does not oscillate after a stop.
class Spring {
  value=0
  private speed=0
  reset(){this.value=this.speed=0}
  step(target:number,dt:number,omega:number,damping:number,low:number,high:number){
    const d=this.value-target
    const decay=damping*omega, w=omega*Math.sqrt(Math.max(0,1-damping*damping))
    const c=Math.cos(w*dt), s=w<1e-5?dt:Math.sin(w*dt)/w
    const e=Math.exp(-decay*dt)
    const x=target+e*(d*c+(this.speed+decay*d)*s)
    const v=e*(this.speed*c-(decay*this.speed+omega*omega*d)*s)
    this.value=clamp(x,low,high)
    this.speed=x===this.value?v:0
  }
}

type Loads=Pick<Ride,'distance'|'speed'|'lean'|'latAccel'|'longAccel'|'slip'> &
  {frontLoad?:number;rearSlip?:number}

export class Suspension {
  private fork=new Spring()
  private shock=new Spring()
  private lean=new Spring()
  private brace=new Spring()
  private slide=new Spring()
  private distance=0
  get front(){return this.fork.value}
  get rear(){return this.shock.value}
  get torso(){return this.lean.value}
  get tuck(){return this.brace.value}
  get slip(){return this.slide.value}
  reset(){
    this.fork.reset()
    this.shock.reset()
    this.lean.reset()
    this.brace.reset()
    this.slide.reset()
    this.distance=0
  }
  update(r:Loads,dt:number) {
    if(r.distance<this.distance-.01)this.reset()
    this.distance=r.distance
    if(dt<=0)return
    dt=Math.min(dt,.1)
    const speed=r.speed??20
    const running=smoothstep(speed,0,3)
    const moving=smoothstep(speed,1.5,8)
    const accel=r.longAccel??0
    const longitudinal=clamp(-accel/(accel<0?14:10),-1,1)
    const load=(r.frontLoad??.48)-.48
    const axial=r.frontLoad===undefined?longitudinal:
      clamp(.70*load/(load<0?.26:.36)+.30*longitudinal,-1,1)
    const transfer=axial*running
    const brake=Math.max(0,transfer), drive=Math.max(0,-transfer)
    const lateral=clamp((r.latAccel??0)/10,-1,1)
    const bank=clamp(r.lean/.559,-1,1)
    const slip=clamp((r.slip??0)/.51,-1,1)
    const skid=clamp(r.rearSlip??Math.abs(slip),0,1)*running
    // Cornering loads both ends. The last part of the travel stiffens
    // progressively near full bank to preserve fairing clearance.
    const squat=(.007*bank*bank+.003*lateral*lateral)*running
    const limit=smoothstep(Math.abs(bank),.62,1)
    const frontMax=.061-.033*limit, rearMax=.050-.021*limit
    const front=squat+.056*brake-.024*drive+.004*skid
    const rear=squat-.030*brake+.045*drive-.005*skid
    const response=moving*smoothstep(Math.max(Math.abs(transfer),skid),.05,.72)
    this.fork.step(Math.min(front,frontMax),dt,18.5,1-.33*response,-.028,frontMax)
    this.shock.step(Math.min(rear,rearMax),dt,16,1-.27*response,-.034,rearMax)
    // A slower upper body follows the initial weight transfer. The visor
    // turns back towards the direction of travel during counter-steering.
    this.lean.step((.84*bank+.16*lateral+.10*slip)*running,dt,15,.92,-1,1)
    this.brace.step(transfer,dt,14,.95,-1,1)
    this.slide.step(slip*running,dt,16,.93,-1,1)
  }
}
