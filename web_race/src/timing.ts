import type { Ride } from './ride'
import type { RaceField } from './rivals'
import { roster } from './roster'

const pad=(v:number,n=2)=>String(v).padStart(n,'0')
export function clock(time:number){
  const ms=Math.round(time*1000)
  return Number.isFinite(ms)?pad(Math.floor(ms/60000))+':'+pad(Math.floor(ms/1000)%60)+'.'+pad(ms%1000,3):'--:--.---'
}
export function crossing(from:number,to:number,gate:number,now:number,dt:number){
  return from<gate && to>=gate ? now+dt*(gate-from)/(to-from) : null
}

interface Entry {
  index:number
  model:string
  peak:number
  total:number
  seconds:number|null
  estimate:number
}
function entry(index:number,model:string,total:number):Entry {
  return {index,model,total,peak:0,seconds:null,estimate:Infinity}
}

/** All riders share a simulation clock, including during the finish slow motion.
 * A gate is crossed in unwrapped track coordinates, never by odometer distance. */
export class Timing {
  private entries:Entry[]
  elapsed=0
  drift=0
  collisions=0
  lapTimes:number[]=[]
  splits:number[][]=[[]]
  previous:number[]
  record=false
  private splitStart=0
  private lapStart=0
  private finishLine:number
  private key:string
  constructor(private ride:Ride,private field:RaceField,readonly laps:number,index:number,model:string,
              ids:number[],private save=true){
    this.entries=[entry(index,model,ride.s), ...ids.map((i,j)=>entry(i,roster[i].model,field.drivers[j].total))]
    this.finishLine=laps*ride.track.length
    this.previous=[...ride.sectorTimes]
    this.key='astra.integrated.763:2109.183:total:'+laps+':'+field.count
  }
  get me(){return this.entries[0]}
  get done(){return this.me.seconds!==null}
  get ranking(){
    return this.entries.map(e=>({...e,time:e.seconds??e.estimate,projected:e.seconds===null,player:e===this.me}))
      .sort((a,b)=>a.time-b.time || Number(a.projected)-Number(b.projected))
  }
  get result(){
    const rows=this.ranking, place=rows.findIndex(r=>r.player)+1
    const best=Math.min(...this.lapTimes)
    const grade=(place===1&&this.collisions<=1&&best<86)?'S':
      place<=Math.ceil(rows.length*.45)&&this.collisions<=4?'A':
      place<=Math.ceil(rows.length*.8)&&this.collisions<=9?'B':'C'
    return {rows,place,grade,best,record:this.record,drift:this.drift,collisions:this.collisions,
      previous:this.previous,lapTimes:this.lapTimes,splits:this.splits[this.lapTimes.indexOf(best)]}
  }
  private commit(){
    if(!this.save||!this.me.seconds)return
    try{
      const prev=Number(localStorage.getItem(this.key))
      if(!(prev>0)||this.me.seconds<prev){
        localStorage.setItem(this.key,String(this.me.seconds))
        this.record=true
      }
    }catch{/* Racing and timing work with storage disabled. */}
  }
  step(dt:number){
    const r=this.ride,track=r.track,now=this.elapsed
    const next=now+dt
    this.entries.forEach((row,i)=>{
      if(row.seconds!==null)return
      const ai=this.field.drivers[i-1]
      const total=i?ai.total:(r.lap-1)*track.length+r.s
      const speed=i?ai.speed:r.speed
      row.peak=Math.max(row.peak,speed*3.6)
      row.seconds=crossing(row.total,total,this.finishLine,now,dt)
      const rate=(total-row.total)/dt
      row.estimate=rate>0 ? next+Math.max(0,this.finishLine-total)/rate : Infinity
      if(!i){
        this.collisions=this.field.collisions+r.railHits
        if(r.drift>.34)this.drift+=(row.seconds??next)-now
        const lap=this.lapTimes.length, segment=this.splits[lap].length
        const at=crossing(row.total,total,lap*track.length+track.sectors[segment].end,now,dt)
        if(at!==null){
          this.splits[lap].push(at-this.splitStart)
          this.splitStart=at
          if(segment===track.sectors.length-1){
            this.lapTimes.push(at-this.lapStart)
            this.lapStart=at
            if(!this.done)this.splits.push([])
            else this.commit()
          }
        }
      }
      row.total=total
    })
    this.elapsed=next
  }
}
