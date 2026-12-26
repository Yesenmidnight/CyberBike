import * as T from 'three'
import type { Combat } from './combat'

// One reusable mesh in the player's road frame. The flash follows the
// measured longitudinal offset, including a rival passing the finish line.
export class StrikeFlash {
  private readonly pos=new T.BufferAttribute(new Float32Array(36*6*3),3).setUsage(T.DynamicDrawUsage)
  private readonly color=new T.BufferAttribute(new Float32Array(36*6*3),3).setUsage(T.DynamicDrawUsage)
  private readonly geo=new T.BufferGeometry()
  private readonly mat=new T.MeshBasicMaterial({transparent:true,vertexColors:true,side:T.DoubleSide,
    blending:T.AdditiveBlending,depthWrite:false,toneMapped:false})
  private readonly root=new T.Mesh(this.geo,this.mat)
  private age=1
  private seen=0
  private n=0
  constructor(parent:T.Object3D){
    this.geo.setAttribute('position',this.pos)
    this.geo.setAttribute('color',this.color)
    this.root.frustumCulled=false
    this.root.visible=false
    this.mat.forceSinglePass=true
    parent.add(this.root)
  }
  private streak(x:number,y:number,z:number,dx:number,dy:number,dz:number,width:number,kick:boolean){
    const l=Math.hypot(dx,dy)||1
    const a=dy*width/l, b=-dx*width/l, n=this.n
    this.pos.setXYZ(n,x+a,y+b,z).setXYZ(n+1,x-a,y-b,z).setXYZ(n+2,x+dx,y+dy,z+dz)
    for(let i=0;i<2;i++)this.color.setXYZ(n+i,kick?4.2:.26,kick?1.24:2.2,kick?.16:4.2)
    this.color.setXYZ(n+2,kick?1.7:.02,kick?.11:.74,kick?.01:2.1)
    this.n+=3
  }
  update(combat:Combat,dt:number){
    const hit=combat.lastHit
    if(!hit){this.seen=0;this.age=1}
    else if(combat.hits!==this.seen){this.age=0;this.seen=combat.hits}
    else this.age+=dt
    this.root.visible=this.age<.34
    if(!this.root.visible||!hit)return
    this.n=0
    const t=this.age/.34, s=hit.side, kick=hit.kind==='kick'
    const x=s*(hit.lateral-.33), y=kick?.84:1.16, z=-hit.gap
    const power=(1-t)*(kick?1.14:1)
    this.mat.opacity=power
    // Short arc from the glove or boot to the struck rider's armour.
    if(t<.41){
      const width=.032*(1-t/.41)
      for(let j=0;j<3;j++)this.streak(x,y,z,s*(kick?1:.77)-x,.08*(j-1),-z-.1,width,kick)
    }
    for(let i=0;i<30;i++){
      const a=i*2.4, dx=Math.cos(a),dy=.76*Math.sin(a)
      const r=(.025+.06*(1+Math.sin(i*5))+t*(.56+Math.sin(i*19)*.37))*(kick?1.22:1)
      const tail=(.088+.084*Math.cos(i*3.1)+.055*power)*power
      this.streak(x+dx*r+s*t*.3,y+dy*r-.52*t*t,z+t*(1.4+Math.sin(i)),
        dx*tail,dy*tail,.43*t+.06,.007*power,kick)
    }
    this.geo.setDrawRange(0,this.n)
    this.pos.needsUpdate=this.color.needsUpdate=true
  }
}
