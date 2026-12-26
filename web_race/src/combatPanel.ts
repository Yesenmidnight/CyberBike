import type { Combat, StrikePose } from './combat'
import { roster } from './roster'
import './combat.css'

const commands = [
  ['U',-1,'punch','左拳'], ['J',-1,'kick','左踢'],
  ['I', 1,'punch','右拳'], ['K', 1,'kick','右踢']
] as const

type Attack = (side:StrikePose['side'],kind:StrikePose['kind'])=>void

/** One set of controls for mouse, multi-touch and physical keyboard. */
export class CombatPanel {
  private readonly panel=document.createElement('div')
  private readonly message=document.createElement('output')
  private readonly buttons:HTMLButtonElement[]=[]
  private flash=0
  private hits=0
  private label=''
  constructor(private readonly attack:Attack){
    const root=this.panel
    root.id='duel'
    root.hidden=true
    for(const [key,side,kind,name] of commands){
      const b=document.createElement('button')
      b.type='button'
      b.dataset.strike=key
      b.setAttribute('aria-keyshortcuts',key)
      b.setAttribute('aria-label',name)
      b.innerHTML='<kbd>'+key+'</kbd>'+name
      const perform=()=>this.attack(side,kind)
      b.onpointerdown=e=>{
        if(e.button===0){e.preventDefault();perform()}
      }
      b.onclick=e=>{if(e.detail===0)perform()}
      this.buttons.push(b)
      root.appendChild(b)
    }
    root.appendChild(this.message)
    document.getElementById('hud')!.appendChild(root)
  }
  key(code:string){
    const cmd=commands.find(c=>'Key'+c[0]===code)
    if(cmd)this.attack(cmd[1],cmd[2])
  }
  reset(){
    this.panel.hidden=true
    this.flash=this.hits=0
    this.label=''
    this.message.textContent=''
  }
  update(combat:Combat,dt:number,enabled:boolean){
    const root=this.panel
    if(root.hidden!==!enabled)root.hidden=!enabled
    if(!enabled)return
    if(this.hits!==combat.hits&&combat.lastHit){
      const {side,kind,racer}=combat.lastHit
      this.hits=combat.hits
      this.flash=.84
      this.label=(side<0?'左':'右')+(kind==='punch'?'拳':'踢')+'命中　'+roster[racer].name
    }else this.flash=Math.max(0,this.flash-dt)
    const msg=this.flash?this.label:'命中　'+String(this.hits).padStart(2,'0')
    if(this.message.textContent!==msg)this.message.textContent=msg
    this.message.classList.toggle('landed',!!this.flash)
    const move=combat.pose
    for(let i=0;i<commands.length;i++){
      const [,side,kind]=commands[i], b=this.buttons[i]
      const target=side===-1?combat.left:combat.right
      const ready=!!target?.[kind]&&!combat.cooldown
      const active=move?.side===side&&move.kind===kind
      const state=active?'swing':combat.cooldown?'wait':ready?'reach':''
      if(b.className!==state)b.className=state
    }
  }
}
