import { MathUtils } from 'three'
import type { Bike } from './bike'
import type { HUD } from './hud'
import type { Ride } from './ride'
import type { Rivals } from './rivals'
import type { Roam } from './roam'
import type { Showroom } from './showroom'
import type { MotorSound } from './sound'
import { machines, roster, setup } from './roster'
import { shell, destinations, choose, file, optics, report, text, el } from './shell'
import { Timing } from './timing'
import { Combat } from './combat'
import { CombatPanel } from './combatPanel'

type Mode='title'|'select'|'race'|'countdown'|'pause'|'finish'|'freeroam'
const coast={gas:false,turn:0,drift:false,boost:false,brake:false,cruise:true}

export class Director {
  mode:Mode='title'
  readonly combat=new Combat()
  private readonly panel:CombatPanel
  private last:Mode='race'
  index=0
  model='M2'
  p1='M2'
  lens=0
  laps=1
  opponents=6
  remaining=0
  finishAge=0
  private demo=false
  private go=0
  private lastUpdate=0
  private previousCue=''
  private staging=false
  private mounted=false
  private exploringAs?:{index:number,model:string,p1:string}
  timing?:Timing
  get loading(){return this.staging}
  get board(){return this.mode==='finish'&&this.finishAge>=1.1}
  get driving(){return this.mode==='countdown'||this.mode==='race'||this.mode==='pause'}
  constructor(private hud:HUD,private ride:Ride,private bike:Bike,private rivals:Rivals,
    private show:Showroom,private roam:Roam,private audio:MotorSound,private query:URLSearchParams){
    shell()
    this.panel=new CombatPanel((side,kind)=>{
      if(this.mode!=='race'||hud.shot>=0||hud.controls.cruise||this.staging||hud.paused)return
      if(this.combat.start(side,kind)&&!hud.muted)this.audio.strike(side,kind,false)
    })
    const v=query.get('vehicle')??''
    if(Object.hasOwn(machines,v))this.p1=this.model=v
    const count=query.get('rivals')
    this.opponents=count==='3'?3:count==='0'?0:6
    this.laps=[2,3].includes(Number(query.get('laps')))?Number(query.get('laps')):1
    hud.onPause=open=>{
      if(open){this.last=this.mode;this.change('pause')}
      else if(this.mode==='pause')this.change(this.last)
    }
    hud.onRestart=()=>void this.stage('countdown',this.demo)
    el('to-title').onclick=()=>this.action('home')
    el('to-select').onclick=()=>this.action('select')
    el('shell').addEventListener('click',e=>{
      const b=(e.target as HTMLElement).closest('button')?.dataset
      if(!b||this.staging)return
      if(b.act)this.action(b.act)
      if(b.driver)this.pick(+b.driver)
      if(b.model)this.pick(0,b.model)
      if(b.lens)this.focus(+b.lens)
      if(b.laps){this.laps=+b.laps;this.options()}
      if(b.field){
        this.opponents=+b.field;this.options()
        void this.rivals.deploy(this.index,this.opponents)
      }
    })
    addEventListener('keydown',e=>{
      if(e.ctrlKey||e.altKey||e.metaKey||e.repeat||this.staging)return
      if(hud.shot>=0)return
      const k=e.code
      if(this.mode==='pause'){if(k==='KeyG')this.action('select');return}
      if(this.mode==='race')this.panel.key(k)
      if(this.driving)return
      if(this.mode==='freeroam'){
        if(k==='Escape')this.action('home')
        if(k==='KeyG')this.action('select')
        return
      }
      this.audio.unlock()
      if(this.mode==='select'){
        if(k==='Tab'){e.preventDefault();this.focus((this.lens+(e.shiftKey?3:1))%4);return}
        if(['KeyD','KeyA','ArrowRight','ArrowLeft'].includes(k)){
          this.pick((this.index+(['KeyD','ArrowRight'].includes(k)?1:6))%7);return
        }
        if(!this.index&&/^Digit[123]$/.test(k))this.pick(0,['M6','M2','M1'][+k.slice(-1)-1])
      }
      if(this.mode==='finish'&&!this.board)return
      const key:Record<string,string>={Enter:'start',NumpadEnter:'start',Escape:'home',KeyM:'mute'}
      if(this.mode==='title')Object.assign(key,{KeyW:'start',KeyG:'select',KeyE:'roam',KeyV:'demo',KeyQ:'quality'})
      if(this.mode==='select'){
        const confirm=this.exploringAs?'roam':'start'
        Object.assign(key,{KeyE:'roam',KeyW:'start',Escape:'back',Enter:confirm,NumpadEnter:confirm})
      }
      if(this.mode==='finish')Object.assign(key,{KeyG:'select',KeyE:'roam',KeyR:'restart',Enter:'restart'})
      if(key[k]){
        e.preventDefault()
        this.action(key[k])
        if(k==='KeyW')hud.holdGas()
      }
    })
    window.addEventListener('blur',()=>{if(this.driving&&!hud.paused&&hud.shot<0&&!this.demo)el('toggle').click()})
  }
  async begin(){
    const q=this.query
    if(this.hud.shot>=0){
      if(this.query.has('vehicle'))this.bike.select(this.model)
      this.hud.reset()
      this.change('race')
      return
    }
    const review=q.has('start')||q.has('cruise')||q.has('clean')
    await this.stage(review?'race':'title',q.has('cruise'),true)
  }
  private options(){
    choose('laps',this.laps);choose('field',this.opponents)
    text('homeRacer',roster[this.index].name+'　/　'+this.model+' '+machines[this.model])
    text('homeAudio','M　声音 '+(this.hud.muted?'关':'开'))
    text('homeQuality','Q　'+(this.hud.quality?'流畅':'高画质'))
  }
  private action(act:string){
    if(this.staging)return
    if(this.hud.paused)el('resume').click()
    switch(act){
      case 'mute':case 'quality': el(act).click();this.options();break
      case 'home':void this.stage('title');break
      case 'select':
        this.exploringAs=this.mode==='freeroam'?{index:this.index,model:this.model,p1:this.p1}:undefined
        destinations(!!this.exploringAs)
        void this.stage('select')
        break
      case 'back':
        if(this.exploringAs)Object.assign(this,this.exploringAs)
        void this.stage(this.exploringAs?'freeroam':'title')
        break
      case 'roam':void this.stage('freeroam');break
      case 'start':case 'restart':case 'demo':void this.stage('countdown',act==='demo'||act==='restart'&&this.demo);break
    }
  }
  private pick(i:number,model?:string){
    if(model)this.p1=model
    this.index=i;this.model=i?roster[i].model:this.p1;this.lens=model?3:0
    file(i,this.model);optics(this.lens)
    if(!this.hud.muted)this.audio.playCue('scan')
    void this.show.select(i,this.model,this.lens).catch(err=>this.error(err))
  }
  private focus(lens:number){
    this.lens=lens;this.show.focus(lens);optics(lens)
    if(!this.hud.muted)this.audio.playCue('scan')
  }
  private change(mode:Mode){
    this.mode=mode
    document.body.dataset.mode=mode
    this.hud.active=this.driving
    const clean=this.query.has('clean')
    el('shell').hidden=clean||this.hud.shot>=0
    el('hud').hidden=clean||!this.driving
    el('announce').hidden=mode==='pause'||!this.previousCue
    if(mode!=='finish')el('report').hidden=true
    if(mode==='title')this.options()
    this.audio.mute(this.hud.muted||mode==='title'||mode==='select'||mode==='freeroam'||mode==='pause')
    this.mounted=false
    if(mode==='pause'||!this.driving)this.hud.clear()
    if(document.activeElement instanceof HTMLButtonElement)document.activeElement.blur()
  }
  private error(err:unknown){
    console.error(err)
    el('linking').hidden=false;text('linking','加载失败　'+String(err))
  }
  private async stage(mode:Mode,demo=false,initial=false){
    if(this.staging)return
    const resume=this.mode==='select'&&mode==='freeroam'&&!!this.exploringAs
    if(mode!=='select')this.exploringAs=undefined
    this.staging=true
    this.demo=demo
    this.previousCue='';this.finishAge=this.lastUpdate=this.go=0
    this.timing=undefined
    this.combat.reset()
    this.panel.reset()
    this.show.hide();this.roam.leave();this.audio.mute(true)
    this.ride.reset()
    this.hud.shot=-1
    this.hud.targetLaps=this.laps
    this.hud.reset(demo)
    this.hud.active=false
    this.rivals.field.reset(this.ride,0)
    el('linking').hidden=false
    el('report').hidden=el('announce').hidden=true
    try{
      if(mode==='select')this.pick(this.index)
      else if(mode==='freeroam')await this.roam.enter(this.index,this.model,resume)
      else {
        await Promise.all([this.bike.deploy(this.index,this.model),this.rivals.deploy(this.index,this.opponents)])
        this.ride.setHandling(setup(this.index,this.model))
        const start=initial?Number(this.query.get('start')):0
        if(start>0&&start<this.ride.track.length){
          this.ride.reset(start);this.ride.speed=this.ride.track.sample(start).kmh*.945/3.6
          this.rivals.field.reset(this.ride,this.opponents)
        }
        this.hud.controls.cruise=demo;this.hud.refresh()
        text('pilot',roster[this.index].name+'　//　'+(demo?'AUTO DEMO':'PILOT'))
        if(mode!=='title'&&!initial){
          const slots=Array.from({length:this.rivals.field.count},(_,j)=>this.rivals.racerAt(j))
          this.timing=new Timing(this.ride,this.rivals.field,this.laps,this.index,this.model,slots,!initial)
        }
      }
      this.change(mode)
      if(mode==='countdown'){
        this.remaining=3;this.cue('3')
      }else if(mode==='race'&&demo)this.launch(false)
      el('linking').hidden=true
    }catch(err){this.error(err)}
    finally{this.staging=false}
  }
  private cue(label:string){
    if(this.previousCue===label)return
    this.previousCue=label
    const b=el('announce')
    b.hidden=!label
    if(!label)return
    const finish=label==='FINISH'
    b.innerHTML=`<strong>${label}</strong><small>${finish?'完赛　//　FINISH LINE':label==='GO!'?'出击　//　GO':'朱雀干道　//　GRID LOCK'}</small>`
    b.animate([{transform:'scale(1.22)',opacity:.35},{transform:'scale(1)',opacity:1}],{duration:200})
    if(!this.hud.muted)this.audio.signal(finish?'finish':label==='GO!'?'go':'count')
  }
  private launch(banner=true){
    this.change('race');this.rivals.field.start();this.ride.startClock()
    if(banner){this.go=.65;this.cue('GO!')}
  }
  private explore(){
    const t=this.roam.state!
    const status:Record<string,string>={ride:'骑行',brake:'停车',mount:'上车',dismount:'下车',approach:'接近座驾'}
    const pose=status[t.status]??(!t.grounded?'腾空':t.action.includes('Roll')?'翻滚':t.speed>6?'冲刺':t.speed>2?'跑步':t.speed>.1?'慢走':'待机')
    text('roamPose',roster[this.index].name+'　/　'+this.model+'　/　'+pose)
    text('roamSpeed',(t.speed*3.6).toFixed(1)+' KM/H')
    text('reach',t.onBike?'F　停车下车':t.canMount?'F　上车':this.model+'　'+t.bikeDistance.toFixed(1)+' m')
    text('exploreTips',t.onBike?'W 加速　S 制动　A / D 转向　空格 漂移　Shift 氮气':'WASD 移动　Alt 慢走　Shift 冲刺　空格 跳跃　Q / E 转向　R 回车旁')
    if(t.onBike!==this.mounted){this.mounted=t.onBike;this.audio.mute(!t.onBike||this.hud.muted)}
    if(t.onBike)this.audio.update(this.roam.ride)
  }
  advance(dt:number){
    const {ride,hud,audio}=this
    if(this.staging||this.mode==='pause'||hud.shot>=0)return 0
    if(this.mode==='select'){this.show.update(dt);return dt}
    if(this.mode==='title')return dt
    if(this.mode==='freeroam'){this.roam.update(dt,hud.muted);this.explore();return dt}
    if(this.mode==='countdown'){
      this.remaining=Math.max(0,this.remaining-dt)
      ride.rpm=MathUtils.damp(ride.rpm,hud.input().gas?.84:.13,6,dt)
      if(this.remaining>0){this.cue(String(Math.ceil(this.remaining)));audio.update(ride);return dt}
      this.launch()
      return dt
    }
    if(this.go>0){this.go-=dt;if(this.go<=0)this.cue('')}
    const completed=this.mode==='finish'
    if(completed){
      this.finishAge+=dt
      if(this.board){
        this.cue('')
        if(this.lastUpdate!==Infinity&&this.finishAge>this.lastUpdate+.12){
          report(this.timing!,this.combat.hits)
          this.lastUpdate=this.timing!.ranking.every(row=>!row.projected)?Infinity:this.finishAge
        }
      }else dt*=.24
      ride.cruiseLimit=Math.max(8,ride.speed-1.75)
    }
    const input=completed?coast:hud.input()
    // Keep the two clocks and both sets of tyres on the same physics step.
    const hits=this.combat.hits
    const steps=Math.ceil(dt*120)
    for(let i=0;i<steps;i++){
      const sub=dt/steps
      ride.step(sub,input)
      this.rivals.field.step(sub,ride,!completed&&!input.cruise)
      if(!completed)this.combat.step(sub,this.rivals,ride)
      this.timing?.step(sub)
      if(!completed&&this.timing?.done){
        this.combat.stop()
        this.change('finish');this.cue('FINISH');this.go=0;this.hud.camera=0
        break
      }
    }
    const hit=this.combat.lastHit
    if(hit&&hits!==this.combat.hits&&!hud.muted)audio.strike(hit.side,hit.kind,true)
    this.panel.update(this.combat,dt,this.mode==='race'&&!input.cruise)
    audio.update(ride)
    return dt
  }
}
