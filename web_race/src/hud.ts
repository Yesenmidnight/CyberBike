import type {Ride, Controls} from './ride'
import type {Bike} from './bike'
import type {MotorSound} from './sound'
import type {Track} from './track'
import type {Assets} from './assets'
import type {Rivals} from './rivals'

const $=(id:string)=>document.getElementById(id)!
const names=['追尾','低机位','车头','自由审车']
const pad=(v:number,n=2)=>String(Math.floor(v)).padStart(n,'0')
const fmt=(sec:number)=>pad(sec/60)+':'+pad(sec%60)+'.'+pad(sec*1000%1000,3)
const text=(id:string,value:string)=>{if($(id).textContent!==value)$(id).textContent=value}
const pick=(id:string,v:string)=>{ $(id).querySelector('b')!.textContent=v }
const svg=(id:string,attrs:Record<string,string>)=>{
  const el=$(id)
  for(const key in attrs)if(el.getAttribute(key)!==attrs[key])el.setAttribute(key,attrs[key])
}
const models:Record<string,string>={M6:'符箓重机',M2:'朱漆磁轮',M1:'急送驼峰'}
const empty='--:--.---'

function map(track:Track){
  const x=track.samples.map(a=>a.p[0]),z=track.samples.map(a=>a.p[2])
  const xmin=Math.min(...x),zmin=Math.min(...z)
  const y=track.samples.map(a=>a.p[1])
  text('length',(track.length/1000).toFixed(3)+' KM')
  text('rise','Δ'+Math.round(Math.max(...y)-Math.min(...y))+'M')
  const pos=(x:number,z:number)=>(x-xmin).toFixed(2)+' '+(z-zmin).toFixed(2)
  svg('map',{viewBox:'-30 -30 '+(Math.max(...x)-xmin+60)+' '+(Math.max(...z)-zmin+60)})
  const path=(start:number,end:number)=>'M'+track.samples.filter((a,i)=>!(i%4)&&a.s>=start&&a.s<=end)
    .map(a=>pos(a.p[0],a.p[2])).join('L')
  for(const id of ['basepath','route'])svg(id,{d:path(0,track.length)+'Z'})
  for(const c of track.corners.filter(c=>c.id==='H1'||c.id==='H2')){
    const p=track.sample(c.apex).p
    $('pins').innerHTML+='<g transform="translate('+pos(p.x,p.z)+')"><circle class="pulse" r="23" stroke="#fcee0a" stroke-width="4"/><circle r="12" fill="#fcee0a" stroke="#100a0c" stroke-width="4"/></g>'
  }
  const segments=track.sectors.map(({start,end})=>path(start,end))
  let section=-1
  return (ride:Ride)=>{
    if(section!==ride.sector){
      section=ride.sector
      svg('highlight',{d:segments[section]})
      text('sectorCode','SEC-'+pad(section+1))
      document.querySelectorAll('#splits i').forEach((el,i)=>el.className=i===section?'current':i<section?'done':'')
    }
    const {p,t}=track.sample(ride.s)
    svg('marker',{transform:'translate('+pos(p.x,p.z)+') rotate('+((Math.atan2(t.x,-t.z)+ride.yaw)*180/Math.PI)+')'})
  }
}

export class HUD {
  controls:Controls={gas:false,brake:false,turn:0,boost:false,drift:false,cruise:false}
  camera=0
  quality=matchMedia('(pointer:coarse)').matches?1:0
  muted=false
  shot=-1
  orbit={az:.84,el:.29,r:3.15}
  private coarse=matchMedia('(pointer:coarse)')
  private keys=new Set<string>()
  private touchTurn=0
  private tappedDrift=false
  private held=new Set<string>()
  private finger=-1
  private drawMap
  active=false
  targetLaps=1
  onRestart=()=>{}
  onPause=(_paused:boolean)=>{}
  private lastLap=0
  private lapStart=-10
  private lastSector=0
  private splitBest=0
  private lapSplits:number[]=[]
  private revs=0
  private effect=0
  private bank=Infinity
  get paused(){return !$('menu').hidden}
  constructor(private track:Track,private ride:Ride,private bike:Bike,private audio:MotorSound,private assets:Assets,readonly rivals?:Rivals){
    this.drawMap=map(track)
    this.splitBest=ride.sectorTimes[0]
    const ticks=$('ticks')
    for(let i=0;i<24;i++){
      const led=document.createElementNS('http://www.w3.org/2000/svg','path')
      led.setAttribute('d',`M${i*10+4} 0h7l-4 15h-7Z`)
      ticks.append(led)
    }
    const setMenu=(open:boolean)=>{
      this.onPause(open);$('menu').hidden=!open;$('toggle').setAttribute('aria-expanded',String(open))
      $('hud').classList.toggle('paused',open)
      if(open){this.clear();this.audio.mute(true)}
      else this.audio.mute(this.muted)
    }
    const toggle=(id:string,fn:()=>void)=>$(id).onclick=()=>{fn();this.labels()}
    toggle('toggle',()=>setMenu(!this.paused))
    toggle('resume',()=>setMenu(false))
    for(const id of ['mute','quality','camera'])$('quick-'+id).onclick=()=>$(id).click()
    toggle('camera',()=>{this.camera=(this.camera+1)%4;setMenu(false)})
    toggle('quality',()=>{this.quality=(this.quality+1)%2})
    toggle('restart',()=>{
      setMenu(false);this.onRestart()
    })
    toggle('cruise',()=>{this.controls.cruise=!this.controls.cruise;this.shot=-1;setMenu(false)})
    toggle('auto',()=>$('cruise').click())
    toggle('mute',()=>{this.muted=!this.muted;this.audio.mute(this.paused||this.muted)})
    const shortcuts:Record<string,string>={KeyR:'restart',KeyM:'mute',KeyC:'camera',KeyV:'cruise',Escape:'toggle'}
    const unlock=()=>{if(this.shot===-1)this.audio.unlock()}
    addEventListener('keydown',e=>{
      if(!this.active||e.metaKey||e.ctrlKey||e.altKey)return
      if(['Space','ArrowDown','ArrowUp','ArrowLeft','ArrowRight'].includes(e.code))e.preventDefault()
      if(e.repeat)return
      if(shortcuts[e.code])$(shortcuts[e.code]).click()
      if(!this.paused&&/^(Key[WASD]|Shift.*|Space|Arrow.*)$/.test(e.code)){
        this.shot=-1;this.keys.add(e.code)
        if(e.code==='Space')this.tappedDrift=true
      }
      unlock()
    })
    addEventListener('keyup',e=>this.keys.delete(e.code))
    addEventListener('blur',()=>{this.clear();audio.mute(true)})
    addEventListener('focus',()=>audio.mute(!this.active||this.paused||this.muted))
    addEventListener('pointerdown',unlock)
    // One thumb can hold the throttle and steer. A second pointer can
    // operate either brake or boost without disturbing that steering origin.
    let x=0,y=0,x0=0
    const startSteering=(e:PointerEvent)=>{
      if(this.finger!==-1)return
      this.finger=e.pointerId;x=x0=e.clientX;y=e.clientY
    }
    const releaseSteering=(e:PointerEvent)=>{
      if(e.pointerId===this.finger){
        this.finger=-1;this.touchTurn=0
        $('steer').style.removeProperty('--steer')
      }
    }
    const steer=(e:PointerEvent,range:number)=>{
      if(this.finger!==e.pointerId)return
      const dx=e.clientX-x0
      this.touchTurn=Math.sign(dx)*Math.min(1,Math.max(0,Math.abs(dx)-3)/range)
      $('steer').style.setProperty('--steer',String(this.touchTurn))
    }
    for(const id of ['gas','stop','slide','boost']){
      const b=$(id)
      let owner=-1
      b.onpointerdown=e=>{
        if(this.paused||this.held.has(id))return
        owner=e.pointerId;b.setPointerCapture(owner);this.shot=-1;this.held.add(id)
        b.classList.add('held')
        if(id==='slide')this.tappedDrift=true
        if(id==='gas'&&this.camera!==3)startSteering(e)
      }
      if(id==='gas')b.onpointermove=e=>steer(e,Math.min(48,innerWidth*.12))
      b.onpointerup=b.onpointercancel=b.onlostpointercapture=e=>{
        if(e.pointerId!==owner)return
        b.classList.remove('held')
        owner=-1;this.held.delete(id);releaseSteering(e)
      }
    }
    const canvas=$('stage')
    canvas.onpointerdown=e=>{
      if(!this.active)return
      if(this.paused){setMenu(false);return}
      if(this.finger!==-1)return
      canvas.setPointerCapture(e.pointerId);startSteering(e)
    }
    canvas.onpointermove=e=>{
      if(this.finger!==e.pointerId)return
      if(this.camera===3){
        this.orbit.az-=(e.clientX-x)*.009;this.orbit.el=Math.min(1.4,Math.max(-.13,this.orbit.el+(e.clientY-y)*.007))
        x=e.clientX;y=e.clientY
      }else steer(e,Math.min(100,innerWidth*.19))
    }
    canvas.onpointerup=canvas.onpointercancel=canvas.onlostpointercapture=releaseSteering
    canvas.onwheel=e=>{if(this.active&&this.camera===3)this.orbit.r=Math.min(6.3,Math.max(2,this.orbit.r+e.deltaY*.003))}
    this.labels()
  }
  reset(cruise=false){
    this.clear();this.lapSplits=[];this.splitBest=this.ride.sectorTimes[0]
    this.lastLap=this.lastSector=0;this.lapStart=-10
    this.controls.cruise=cruise;this.input();this.camera=0;this.labels()
  }
  refresh(){this.labels()}
  holdGas(){this.keys.add('KeyW')}
  clear(){
    this.held.forEach(id=>$(id).classList.remove('held'))
    $('steer').style.removeProperty('--steer')
    this.tappedDrift=false
    this.keys.clear();this.held.clear();this.finger=-1;this.touchTurn=0
  }
  private labels(){
    $('auto').classList.toggle('active',this.controls.cruise)
    $('auto').setAttribute('aria-pressed',String(this.controls.cruise))
    pick('cruise',this.controls.cruise?'开':'关');pick('quality',this.quality?'流畅':'精细')
    pick('camera',names[this.camera]);pick('mute',this.muted?'关':'开')
    text('machine',this.bike.id);text('variant',models[this.bike.id])
    $('quick-mute').setAttribute('aria-pressed',String(this.muted))
    $('quick-quality').setAttribute('aria-pressed',String(this.quality===1))
    if(this.paused)this.printTimes()
  }
  private printTimes(){
    const r=this.ride
    text('lapNo','LAP '+pad(r.lap))
    text('lapClock',fmt(r.lapTime))
    text('records','最佳 '+(r.best?fmt(r.best):empty)+'　上圈 '+(r.lastLap?fmt(r.lastLap):empty))
    const row=(...values:string[])=>{
      const line=document.createElement('div')
      for(const v of values){
        const cell=document.createElement('span')
        cell.textContent=v;line.append(cell)
      }
      return line
    }
    const rows=[row('赛段 // SECTOR','本圈','最佳')]
    const elapsed=r.lapTime-this.lapSplits.reduce((a,b)=>a+b,0)
    this.track.sectors.forEach((s,i)=>{
      const t=i===r.sector?elapsed:this.lapSplits[i],best=r.sectorTimes[i]
      const line=row(s.id+'  '+(i===0?'朱雀干道':s.label),t===undefined?empty:fmt(t),best?fmt(best):empty)
      if(i===r.sector)line.classList.add('current')
      rows.push(line)
    })
    $('bestSplits').replaceChildren(...rows)
  }
  // Ride exposes the exact difference from the previous record on crossing
  // each split. Reconstruct elapsed splits for display without polling physics.
  private observeSplit(r:Ride){
    if(r.sector===this.lastSector)return
    if(!r.sector)this.lapSplits=[]
    else if(r.sector===this.lastSector+1&&r.lapTime>0&&this.shot<0){
      this.lapSplits[this.lastSector]=this.splitBest?this.splitBest+r.delta:r.sectorTimes[this.lastSector]
    }
    this.lastSector=r.sector
    this.splitBest=r.sectorTimes[r.sector]
  }
  private instruments(r:Ride){
    const rpm=Math.round(24*r.rpm),ticks=$('ticks').children
    if(rpm!==this.revs){
      for(let i=Math.min(this.revs,rpm);i<Math.max(this.revs,rpm);i++)ticks[i].classList.toggle('lit',i<rpm)
      this.revs=rpm
    }
    const angle=Math.round(r.lean*180/Math.PI)
    if(this.bank!==angle){
      this.bank=angle
      text('lean',Math.abs(angle)+'°')
      $('lean').parentElement!.style.setProperty('--lean',String(angle/32))
    }
    const state=Number(r.boosting)|(Number(r.drift>.34)<<1)|(Number(r.impact>.09)<<2)
    if(this.effect!==state){
      const hud=$('hud')
      hud.classList.toggle('boosting',r.boosting)
      hud.classList.toggle('drifting',r.drift>.34)
      if((state&~this.effect)&&!matchMedia('(prefers-reduced-motion: reduce)').matches){
        hud.animate([
          {boxShadow:'inset 3px 0 #00f0ffa8, inset -3px 0 #ff2a4bd1, inset 0 0 44px #ff2a4b65'},
          {boxShadow:'inset -2px 0 #00f0ffa8, inset 2px 0 #ff2a4bd1, inset 0 0 20px #ff2a4b44'},
          {boxShadow:'none'}
        ],{duration:34})
      }
      this.effect=state
    }
  }
  input(){
    const c=this.controls, pressed=(a:string,b:string)=>this.keys.has(a)||this.keys.has(b)
    c.gas=pressed('KeyW','ArrowUp')||this.held.has('gas');c.brake=pressed('KeyS','ArrowDown')||this.held.has('stop')
    c.turn=this.touchTurn||Number(pressed('KeyD','ArrowRight'))-Number(pressed('KeyA','ArrowLeft'))
    // Preserve a tap even when press and release land between rendered frames.
    c.drift=this.tappedDrift||this.keys.has('Space')||this.held.has('slide')
    this.tappedDrift=false
    c.boost=pressed('ShiftLeft','ShiftRight')||this.held.has('boost')
    return c
  }
  update(){
    const r=this.ride,preview=r.guide(),sec=this.track.sectors[r.sector]
    // In manual mode keep the current steering direction on screen until
    // exit, even if the next hairpin is already in the 90 m preview.
    const manual=!this.controls.cruise&&this.shot<0
    const active=preview?.meters ? this.track.corners.find(c=>c.start<=r.s&&r.s<c.end) : undefined
    const pin=preview&&!(manual&&active)&&this.track.corners.find(c=>(c.id==='H1'||c.id==='H2')&&c.start-r.s<=90&&r.s<c.end)
    const g=active&&!pin?{
      direction:Math.sign(active.turn),meters:0,speed:Math.round(this.track.sample(active.apex).kmh),
      text:Math.abs(active.turn)+'° '+(active.radius>=60?'高速弯':active.radius<=42?'急弯':'中弯')
    }:preview
    this.drawMap(r)
    this.observeSplit(r)
    this.instruments(r)
    text('sector',sec.id);text('street',r.sector===0?'朱雀干道':sec.label);text('lap','LAP '+pad(r.lap)+'/'+pad(this.targetLaps))
    text('best',r.best?fmt(r.best):empty)
    if(r.lastLap!==this.lastLap){this.lastLap=r.lastLap;this.lapStart=performance.now()}
    text('time',fmt(r.lapTime))
    text('delta',this.lapStart>0&&performance.now()-this.lapStart<3000&&r.lastLap?'上圈 '+fmt(r.lastLap):(r.delta>0?'+':r.delta<0?'':'±')+(Math.abs(r.delta)<.0005?0:r.delta).toFixed(3))
    $('delta').classList.toggle('slower',r.delta>0)
    $('guide').hidden=!g
    $('nextTurn').hidden=!active
    if(g){
      $('guide').classList.toggle('hairpin',!!pin)
      if(active&&preview){
        const next='下弯 '+(preview.direction>0?'右':'左')+' '+preview.meters+'M'+
          (manual?(preview.text.includes('发卡')?' · 发卡弯':''):' · '+preview.speed+' KM/H')
        text('nextTurn',pin?'当前 '+(active.turn>0?'右':'左')+'弯 '+Math.abs(active.turn)+'°':next)
      }
      svg('curve',{d:g.text.includes('180')?'M36 41V17A12 12 0 0 0 12 17V34M2 24L12 35L22 24':'M38 41V28Q38 14 24 14H6M17 3L5 14L17 25',
        transform:g.direction===1?'scale(-1 1) translate(-46 0)':''})
      text('turn',pin?'HAIRPIN '+pin.id:g.text)
      text('meters',g.meters?' // '+g.meters+'M':'')
      let advice=g.speed+' KM/H'
      if(manual){
        const key=g.direction>0?'D':'A'
        const turn=this.coarse.matches?(g.direction>0?'右转':'左转'):key
        const slide=this.coarse.matches?'点漂':'点按空格'
        const sliding=r.drift>.35&&r.lean*g.direction>0
        if(sliding)advice='漂移中'
        else if(pin&&r.speed>30)advice=turn+' + '+slide
        else advice=g.meters?'准备 '+turn:'按住 '+turn
      }
      text('advice',advice)
    }
    text('speed',pad(Math.round(r.speed*3.6),3));text('gear','G'+r.gear)
    text('percent',Math.round(r.nitro*100)+'%')
    svg('charge',{'stroke-dasharray':(r.nitro*100).toFixed(1)+' 101'})
  }
}
