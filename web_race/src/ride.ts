import type { Track } from './track'

export interface Handling {
  topSpeedKmh: number
  accel: number
  brake: number
  grip: number
  driftGrip: number
  turn?: number
  boost?: number
}

export interface Controls {
  gas: boolean
  brake: boolean
  turn: number
  drift: boolean
  boost: boolean
  cruise: boolean
}

export interface Guide {
  direction: number
  text: string
  speed: number
  meters: number
}

const clamp = (x: number, low: number, high: number) => Math.max(low, Math.min(high, x))
const ease = (x: number, target: number, rate: number, dt: number) =>
  x + (target - x) * (1 - Math.exp(-rate * dt))
const rad = Math.PI / 180
export const presets:Record<string, Handling> = {
  M6: {topSpeedKmh:174,accel:8.3,brake:14.5,grip:1.07,driftGrip:.76},
  M2: {topSpeedKmh:187,accel:8.7,brake:13.8,grip:1.01,driftGrip:.69},
  M1: {topSpeedKmh:166,accel:9.4,brake:15.1,grip:1.12,driftGrip:.81}
}
const defaults=presets.M6
const recordKey = 'astra.integrated.763:2109.183:lap'

/** Ground speed is in m/s. Course is measured from the banked track tangent. */
export class Ride {
  readonly track: Track
  s = 0
  distance = 0
  lateral = 0
  speed = 0
  lean = 0
  yaw = 0
  steer = 0
  drift = 0
  impact = 0
  impactSide = 0
  nitro = 0.42
  gear = 1
  rpm = 0.13
  lap = 1
  sector = 0
  lapTime = 0
  best = 0
  lastLap = 0
  delta = 0
  boosting = false
  braking = false

  private handling = defaults
  course = 0
  longAccel = 0
  latAccel = 0
  // Load is the fraction of normal force on the front contact patch.
  frontLoad = .48
  rearSlip = 0
  frontGrip = 0
  rearGrip = 0
  brakePressure = 0
  rollRate = 0
  private throttle = 0
  private slipRate = 0
  private turnLoad = 0
  get slip(){return this.slipAngle}
  get lateralSpeed(){return this.speed*Math.sin(this.course)}
  private inputTurn = 0
  private slipAngle = 0
  private driftHold = 0
  private contactTime = 0
  private shiftTime = 0
  private running = false
  private validLap = true
  private splitStart = 0
  private splits: number[]
  // Time of crossing each two-metre interval of the personal best sector.
  private traces:number[][]
  private trace=[0]
  private showSplitUntil=0
  get sectorTimes():readonly number[]{return this.splits}
  private corners: (Guide & { start: number, end: number })[]

  railHits = 0
  manualSteering = 0
  cruiseLimit = Infinity
  startClock(){ this.running = true }
  constructor(track: Track, private storageKey:string|null=recordKey) {
    this.track = track
    this.splits = track.sectors.map(() => 0)
    this.traces = track.sectors.map(()=>[])
    this.corners = track.corners.map(c => {
      const degrees = Math.abs(c.turn)
      const grade = degrees === 180 ? (c.radius < 40 ? '发卡弯' : '回环') :
        c.radius >= 60 ? '高速弯' : c.radius <= 42 ? '急弯' : '中弯'
      return {
        direction: Math.sign(c.turn), text: degrees + '° ' + grade,
        meters: 0, speed: Math.round(track.sample(c.apex).kmh),
        start: c.start, end: c.end
      }
    })
    try {
      if(!this.storageKey)return
      const saved = JSON.parse(localStorage.getItem(this.storageKey) || '{}')
      if (Number.isFinite(saved.best) && saved.best > 0) this.best = saved.best
      this.splits = this.splits.map((_, i) => {
        const samples=saved.traces?.[i]
        if(Array.isArray(samples)&&samples.every(Number.isFinite))this.traces[i]=samples
        const t = saved.splits?.[i]
        return Number.isFinite(t) && t > 0 ? t : 0
      })
    } catch { /* Timing still works if storage is unavailable. */ }
  }

  reset(s = 0) {
    this.cruiseLimit=Infinity; this.railHits=this.manualSteering=0
    this.s = (s % this.track.length + this.track.length) % this.track.length
    this.lateral = this.speed = this.yaw = this.steer = this.lean = 0
    this.course = this.longAccel = this.latAccel = this.turnLoad = this.inputTurn = this.slipAngle = 0
    this.impact = this.impactSide = this.contactTime = this.shiftTime = this.driftHold = 0
    this.frontLoad=.48
    this.rearSlip=this.slipRate=this.rollRate=this.throttle=this.brakePressure=0
    this.frontGrip=this.rearGrip=0
    this.drift = this.distance = this.lastLap = this.lapTime = this.delta = this.splitStart = 0
    this.gear = this.lap = 1
    this.rpm = 0.13
    this.boosting = this.braking = this.running = false
    this.nitro = 0.42
    this.sector = this.track.sectors.findIndex(sec => this.s >= sec.start && this.s < sec.end)
    this.validLap = this.s === 0
    this.trace=[0]; this.showSplitUntil=0
  }

  setHandling(h: Partial<Handling> = {}) {
    const next = { ...defaults }
    for (const key of Object.keys(defaults) as (keyof Handling)[]) {
      const value = h[key]
      if (value !== undefined && Number.isFinite(value) && value > 0) next[key] = value
    }
    // Accept tire coefficients or the equivalent acceleration in m/s².
    if (next.grip > 3) next.grip /= 9.81
    if (next.driftGrip > 3) next.driftGrip /= 9.81
    this.handling = {...next, turn:h.turn, boost:h.boost}
  }

  guide(): Guide | null {
    let current: typeof this.corners[number] | undefined
    for (const c of this.corners) {
      if (this.s >= c.start && this.s < c.end) current = c
      const left = (c.start - this.s + this.track.length) % this.track.length
      if (left <= 90 + 1e-6) {
        return { direction: c.direction, text: c.text, speed: c.speed, meters: Math.ceil(left - 1e-6) }
      }
    }
    return current ? { direction: current.direction, text: current.text, speed: current.speed, meters: 0 } : null
  }

  step(dt: number, input: Controls) {
    if (!(dt > 0) || !Number.isFinite(dt)) return
    const steps = Math.ceil(dt * 120)
    for (let i = 0; i < steps; i++) this.integrate(dt / steps, input)
  }

  // A soft line for the hands-off demo only. Turn in from the outside, clip
  // the inside and unwind. This requests tyre force, never a position change.
  private racingLine(s:number){
    let line=0
    const bell=(d:number)=>Math.abs(d)>3?0:Math.exp(-d*d)
    for(const c of this.track.corners){
      const half=(c.end-c.start)*.5
      if(s<c.start-105||s>c.end+90)continue
      const arc=bell((s-c.apex)/(half*.76))
      const entry=bell((s-c.start+17)/31)
      const exit=bell((s-c.end-7)/26)
      line+=Math.sign(c.turn)*(2.65*arc-1.55*entry-.86*exit)
    }
    return clamp(line,-2.8,2.8)
  }

  private integrate(dt: number, input: Controls) {
    const track = this.track
    const f = track.sample(this.s)
    const h = this.handling
    const turn = clamp(input.turn, -1, 1)
    const bank = f.bankDeg * rad
    const gravity = Math.sin(bank) * 9.81
    const limit = h.topSpeedKmh / 3.6
    const ratio = this.speed / limit
    const k = f.curvature
    const oldSpeed=this.speed
    const manual=!input.cruise
    this.manualSteering=manual?turn:0
    this.inputTurn=ease(this.inputTurn,turn,manual?36:18,dt)
    // A short handbrake tap leaves time for the tail to come around.
    // Releasing or reversing the steering cancels the slide immediately.
    if(!manual||input.brake||input.boost||Math.abs(turn)<.12)this.driftHold=0
    else if(input.drift&&this.speed>4)this.driftHold=Math.sign(turn)*.4
    else this.driftHold=Math.sign(turn)*Math.max(0,Math.sign(turn)*this.driftHold-dt)
    const hand=input.drift||this.driftHold!==0
    this.boosting=input.boost&&!input.brake&&!hand&&this.nitro>0
    const cruise=input.cruise&&!input.gas&&!this.boosting
    const throttle=(input.gas||input.cruise||this.boosting)&&!input.brake
    const grade=-f.t.y*9.81
    const accel=h.accel*(1-.36*Math.min(1,ratio*ratio))
    const low=clamp(this.speed/6,0,1)
    const scale=Math.max(.55,1-k*this.lateral)
    const forward=this.speed*Math.cos(this.course)
    const demand=this.speed*forward*k/scale
    const steering=this.contactTime>0&&this.inputTurn*this.impactSide>0?0:this.inputTurn
    const bankLimit=h.grip*9.81*Math.cos(bank)
    const maxLock=this.speed*this.speed*Math.tan(23*rad)/1.841
    const fullLean=32*rad

    let request:number,arcForce=0,sideForce=0
    if(input.cruise){
      const handsOff=(1-Math.abs(this.inputTurn))*(1-this.drift)
      const line=this.racingLine(this.s+forward*.55)*clamp((this.distance-10)/30,0,1)
      request=(demand-gravity)+steering*10.5+handsOff*clamp((line-this.lateral)*3.7,-7.2,7.2)
        -this.lateralSpeed*(2.5+.74*handsOff-1.45*Math.abs(steering))
    }else{
      // Magnetic grip turns a held key into two independent forces. One
      // follows the local arc, the other moves across it. No racing line,
      // lane target or reference speed enters the manual controller.
      const into=clamp(Math.sign(k)*steering*1.16,0,1)
      const support=24*h.grip+this.speed**2*(.018+.033*h.driftGrip*this.drift)
      const arc=clamp(demand-gravity,-support,support)
      arcForce=arc*into
      const bend=clamp(Math.abs(k)*480,0,1)*into
      const agility=(h.turn??11.8)/11.8
      const sideSpeed=steering*agility*((1-bend)*6.9+bend*(.22+1.2*this.drift))
      sideForce=(sideSpeed-this.lateralSpeed)*(9.4-3.4*Math.abs(steering))
      // Steering starts at the fork. The rider's weight follows the bars.
      request=steering*(h.turn??11.8)+.35*clamp(arcForce,-7,7)
    }

    // Steering torque rotates a damped mass. Neither rapid key reversals nor
    // releasing the bars can flip the lean from one stop straight to the other.
    const command=clamp(request,-maxLock,maxLock)
    const targetLean=clamp(Math.atan2(command*low,9.81)*.76,-fullLean,fullLean)
    const freq=input.cruise?17:21
    const rollAccel=(targetLean-this.lean)*freq*freq-1.82*freq*this.rollRate
    const rollLimit=manual?4.8:2.42
    this.rollRate=clamp(this.rollRate+dt*rollAccel,-rollLimit,rollLimit)
    this.lean=clamp(this.lean+this.rollRate*dt,-fullLean,fullLean)
    const tilt=Math.abs(this.lean)/fullLean

    // Build pressure and throttle independently. A rear brake can lock the
    // wheel in a straight line, but a slide needs both speed and steering.
    const pedal=input.brake?1:0
    this.brakePressure=ease(this.brakePressure,pedal,manual?(pedal?32:20):(pedal?12:8.2),dt)
    this.throttle=ease(this.throttle,throttle?1:0,throttle?11:32,dt)
    const threshold=manual?4:5
    const activeBrake=hand&&this.speed>threshold
    const side=clamp(this.lean/fullLean*(manual?.36:.68)+this.inputTurn*(manual?.81:.53),-1,1)
    const launch=activeBrake?clamp((this.speed-threshold)/(manual?3:5),0,1):0
    const lockup=launch*(.45+.55*Math.min(1,Math.abs(side)*1.7))
    const restoreGrip=manual?7:4.35
    this.rearSlip=ease(this.rearSlip,lockup,lockup>this.rearSlip?(manual?22:7.8):restoreGrip,dt)
    this.drift=ease(this.drift,launch*Math.min(1,Math.abs(side)*1.82),launch?(manual?22:7.6):restoreGrip,dt)

    // Forward load transfer follows actual acceleration, with a finite time
    // to load the fork. Front and rear each have their own friction ellipse.
    const transfer=clamp(.48-.029*this.longAccel,.22,.84)
    this.frontLoad=ease(this.frontLoad,transfer,13,dt)
    const front=this.frontLoad,rear=1-front
    const coast=1.05+1.62*ratio*ratio
    const torqueCut=this.shiftTime>.08&&!this.boosting?1-.67*clamp((this.shiftTime-.08)/.04,0,1):1
    const pedalEff=this.brakePressure*(1-.16*tilt*tilt)
    const pull=this.throttle*torqueCut*(1-this.brakePressure)*(1-.44*tilt*tilt)
    const traction=Math.min(pull*accel,rear*bankLimit*1.54)
    const drag=coast*(1-this.throttle)*(1-this.brakePressure)
    const brakePower=h.brake*(manual?2.4:1)
    let force=traction-drag-pedalEff*brakePower
    if(this.boosting)force+=(h.boost??11.8)*(1-.58*tilt*tilt)
    if(activeBrake){
      const handbrake=manual?-(throttle?.8:5.4)-27*clamp((this.speed-22)/14,0,1):
        throttle?-.55-3.9*(1-this.rearSlip):-5.4
      force=Math.min(force,handbrake)
    }
    if(cruise&&!input.brake&&!activeBrake){
      const reserve=Math.sqrt(Math.min(1,h.grip/.98,h.brake/12))
      const target=Math.min(this.cruiseLimit,limit,f.kmh/3.6,track.sample(this.s+this.speed*.26).kmh/3.6)*.945*reserve
      force=clamp(5.8*(target-this.speed)-grade,-h.brake,accel*torqueCut)
    }
    this.braking=input.brake||activeBrake||(cruise&&force < -3)
    if(this.contactTime>0){
      // Scraping a rail costs speed until the rider steers off it. At low
      // speed there is still enough torque to roll away uphill.
      const release=clamp(-steering*this.impactSide,0,1)
      force=Math.min(force,5.4-22*Math.min(this.speed/20,1)+25*release)
    }
    if(!throttle&&this.speed<.35)force=Math.min(-1,force)

    const brakeUse=clamp((-force-drag)/brakePower,0,1)
    const driveUse=clamp(force/Math.max(2,rear*bankLimit*1.54),0,1)
    const trailBrake=clamp(brakeUse*(1.025-.09*front),0,.98)
    const backBrake=clamp(brakeUse*.82+this.rearSlip*.73,0,.965)
    const driveOrBrake=Math.max(backBrake,driveUse*.9)
    const rearFriction=1-(1-h.driftGrip/h.grip)*this.rearSlip
    this.frontGrip=bankLimit*front*Math.sqrt(1-trailBrake**2)
    this.rearGrip=bankLimit*rear*rearFriction*Math.sqrt(1-driveOrBrake**2)
    const grip=this.frontGrip+this.rearGrip
    const budget=Math.min(maxLock,manual?(h.turn??11.8)*2.8*(.26+.84*grip/bankLimit):grip)

    // Camber thrust develops as the bike rolls. Rear breakaway leaves the
    // front wheel in control. Rear grip returns progressively after release.
    const thrust=9.81*Math.tan(this.lean/.76)
    const asked=input.cruise?request:sideForce
    this.turnLoad=ease(this.turnLoad,clamp(asked,-budget,budget),input.cruise?13:42,dt)
    const tire=clamp(arcForce+clamp(this.turnLoad,-budget,budget),-maxLock,maxLock)
    this.latAccel=(tire+gravity)*low
    const rearLoss=Math.max(0,Math.abs(thrust)*rear-this.rearGrip)
    const lateralScrub=(.32*Math.min(Math.abs(tire),bankLimit)*this.rearSlip+rearLoss*.23)*low
    const ceiling=limit*(this.boosting?1.23:1)
    this.speed=Math.max(0,Math.min(this.speed+(force+grade-lateralScrub)*dt,
      Math.max(ceiling,this.speed-dt*8)))
    this.longAccel=ease(this.longAccel,clamp((this.speed-oldSpeed)/dt,manual?-42:-18,21),15,dt)
    const rate=this.latAccel/Math.max(.6,this.speed)-k*this.speed*Math.cos(this.course)/scale
    this.course=clamp(this.course+rate*dt,-.53,.53)
    if(this.speed<2)this.course=ease(this.course,0,9*(1-this.speed/2),dt)
    const travel=this.speed*dt
    this.lateral+=travel*Math.sin(this.course)
    const ds=travel*Math.cos(this.course)/scale
    this.distance+=travel
    this.advance(ds,dt)

    // Check widths at the destination, including sections which become narrower.
    const edge = track.sample(this.s)
    const left = -edge.leftWidth + 0.9, right = edge.rightWidth - 0.9
    this.contactTime = Math.max(0, this.contactTime - dt)
    this.impact = Math.max(0, this.impact - dt * 3.8)
    const scraping=this.contactTime>0&&turn*this.impactSide>0&&
      (this.impactSide<0?this.lateral-left:right-this.lateral)<.015
    if (this.lateral < left || this.lateral > right || scraping) {
      const side = this.lateral < left ? -1 : this.lateral>right?1:this.impactSide
      this.lateral = clamp(this.lateral, left, right)
      const severity = Math.min(1, Math.abs(this.lateralSpeed) / 6 + this.speed / 100)
      if (this.contactTime <= 0 || side!==this.impactSide) {
        this.railHits++
        this.impactSide = side
        this.impact = severity
        this.speed *= 1 - (.09+.14*severity)*Math.min(this.speed/18,1)
      }
      // Inelastic slide along the rail. Only remove outward motion, leaving
      // steering away from the wall available on the very next physics tick.
      this.contactTime=.18
      if(this.course*side>0)this.course=0
      if(this.turnLoad*side>0||turn*side>=0)this.turnLoad=0
      if(this.inputTurn*side>0)this.inputTurn=0
    }

    const breakaway=clamp(rearLoss/3.3,0,1)
    const targetSlip=this.rearSlip*side*(.46+.105*breakaway)*low
    const recovery=manual?(targetSlip*this.slipAngle<0?27:21):targetSlip*this.slipAngle<0?15:10.5
    this.slipRate+=((targetSlip-this.slipAngle)*recovery**2-1.77*recovery*this.slipRate)*dt
    this.slipAngle=clamp(this.slipAngle+this.slipRate*dt,-.55,.55)
    this.yaw=this.course+this.slipAngle
    const lock=Math.atan2(1.841*tire,Math.max(this.speed*this.speed,15))
    this.steer=ease(this.steer,clamp(lock+steering*(1-low)*.32-this.slipAngle*.86,-23*rad,23*rad),16,dt)
    const charged = this.speed > 7 && !this.contactTime && hand ?
      this.drift * Math.abs(this.slipAngle) * 0.34 : 0
    this.nitro = clamp(this.nitro + dt * (this.boosting ? -0.235 : charged), 0, 1)
    this.shiftTime = Math.max(0, this.shiftTime - dt)
    const up = [0, 0.235, 0.385, 0.55, 0.72, 0.865, 1.16]
    if (this.shiftTime <= 0) {
      if (this.gear < 6 && ratio > up[this.gear]) {
        this.gear++
        this.shiftTime = 0.145
      } else if (this.gear > 1 && ratio < up[this.gear - 1] * 0.83) {
        this.gear--
        this.shiftTime = 0.1
      }
    }
    const rev = 0.13 + 0.81 * ratio / up[this.gear] + 0.06 * this.drift -
      this.shiftTime * 0.9 + (throttle ? 0.046 : 0)
    this.rpm = ease(this.rpm, clamp(rev, 0.13, 1), 17, dt)
  }

  private advance(ds: number, dt: number) {
    if (ds > 0) this.running = true
    if (!this.running) return
    this.s += ds
    this.lapTime += dt
    const {start,end} = this.track.sectors[this.sector]
    while(this.validLap && ds>0 && start+2*this.trace.length<=Math.min(this.s,end)){
      this.trace.push(this.lapTime-this.splitStart-(this.s-start-2*this.trace.length)*dt/ds)
    }
    if (this.s < end) {
      const t=this.lapTime-this.splitStart
      if(this.validLap&&t>this.showSplitUntil) {
        const curve=this.traces[this.sector], u=(this.s-start)*.5, i=Math.floor(u)
        const next=curve[i+1]??this.splits[this.sector]
        const fraction=(u-i)/Math.min(1,(end-start)*.5-i)
        this.delta=curve[i]!==undefined ? t-curve[i]-(next-curve[i])*fraction : 0
      }
      return
    }
    const remainder = (this.s - end) * dt / ds
    const split = this.lapTime - remainder - this.splitStart
    const previous = this.splits[this.sector]
    this.delta = this.validLap && previous ? split - previous : 0
    if (this.validLap && (!previous || split < previous)) {
      this.splits[this.sector] = split
      this.traces[this.sector]=this.trace
    }
    this.trace=[0];this.showSplitUntil=1.5
    this.splitStart = this.lapTime - remainder
    this.sector++
    if (this.sector === this.splits.length) {
      if (this.validLap) {
        this.lastLap = this.lapTime - remainder
        if (!this.best || this.lastLap < this.best) this.best = this.lastLap
        this.lap++
      }
      this.validLap = true
      this.s -= this.track.length
      this.lapTime = remainder
      this.splitStart = this.sector = 0
    }
    if (this.validLap) {
      try { if(this.storageKey && this.cruiseLimit===Infinity) localStorage.setItem(this.storageKey, JSON.stringify({ best: this.best, splits: this.splits, traces:this.traces })) }
      catch { /* Private mode. */ }
    }
  }
}

