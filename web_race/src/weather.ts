import * as T from 'three'
import type {Frame} from './track'
import type {Ride} from './ride'

// Short camera-facing ribbons fade continuously towards both edges.
function curtain(){
  const material=new T.ShaderMaterial({
    uniforms:{clock:{value:0},fall:{value:new T.Vector3()}},
    vertexShader:`
      uniform float clock;
      uniform vec3 fall;
      attribute vec3 seed;
      varying vec2 edge;
      varying float alpha;
      void main(){
        edge=uv*2.-1.;
        vec3 size=vec3(28.,17.,28.);
        vec3 base=mod(seed*size+vec3(1.8,-13.,1.2)*clock-cameraPosition+size*.5,size)-size*.5;
        vec3 v=mat3(viewMatrix)*base;
        vec3 trail=mat3(viewMatrix)*fall;
        float d=length(base);
        if(v.z>-.45 || d>13.){alpha=0.;gl_Position=vec4(2.,2.,2.,1.);return;}
        float r=fract(seed.y*469.15);
        vec2 perp=normalize(vec2(-trail.y,trail.x)+.0001);
        v+=trail*(.0035+.006*r)*edge.y;
        v.xy+=perp*edge.x*(.0025+.00077*d);
        alpha=(.042+.10*r)*(1.-smoothstep(7.,13.,d))*smoothstep(.8,2.9,d);
        gl_Position=projectionMatrix*vec4(v,1.);
      }`,
    fragmentShader:`varying vec2 edge; varying float alpha;
      void main(){
        // MSAA may evaluate a subpixel ribbon outside its triangle.
        if(!(abs(edge.x)<=1. && abs(edge.y)<=1.)) discard;
        vec2 soft=1.-edge*edge;
        gl_FragColor=vec4(.25,.43,.58,clamp(alpha,0.,.15)*soft.x*soft.y);
      }`,
    blending:T.AdditiveBlending,transparent:true,depthWrite:false,side:T.DoubleSide
  })
  material.forceSinglePass=true
  const base=new T.PlaneGeometry(1,1)
  const g=new T.InstancedBufferGeometry()
  g.index=base.index;g.attributes=base.attributes
  let seed=5831
  g.setAttribute('seed',new T.InstancedBufferAttribute(Float32Array.from({length:4800*3},()=>((seed=Math.imul(seed,16807)>>>0)/4294967296)),3))
  const mesh=new T.Mesh(g,material)
  mesh.frustumCulled=false
  return mesh
}
const count=280
function particles(){
  const mat=new T.ShaderMaterial({
    transparent:true,depthWrite:false,blending:T.AdditiveBlending,side:T.DoubleSide,
    vertexShader:`
      attribute vec3 center,tail;
      attribute vec3 life;
      varying vec2 xy;
      varying vec3 light;
      void main(){
        xy=uv*2.-1.;
        light=life;
        vec4 base=viewMatrix*vec4(center,1.);
        if(base.z>-.2 || life.x<=0.){gl_Position=vec4(2.,2.,2.,1.);return;}
        if(abs(life.y)>.5){
          vec3 streak=mat3(viewMatrix)*tail;
          vec2 crosswise=normalize(vec2(streak.y,-streak.x)+.00001);
          base.xyz-=streak*uv.y;
          base.xy+=crosswise*xy.x*life.z;
        }else base.xy+=xy*life.z;
        gl_Position=projectionMatrix*base;
      }`,
    fragmentShader:`
      varying vec2 xy;
      varying vec3 light;
      void main(){
        if(!(abs(xy.x)<=1. && abs(xy.y)<=1.)) discard;
        if(light.y<-.5){
          float glint=(1.-xy.x*xy.x)*(1.-xy.y*xy.y);
          gl_FragColor=vec4(.36,.62,.81,light.x*glint*glint);
        }else if(light.y>0.){
          gl_FragColor=vec4(vec3(5.,1.45,.22)*(1.-.64*abs(xy.x)),light.x*(1.-abs(xy.x))*(.5-.5*xy.y));
        }else{
          float mist=max(0.,1.-dot(xy,xy));
          gl_FragColor=vec4(.44,.61,.7,light.x*mist*mist);
        }
      }`
  })
  mat.forceSinglePass=true
  const base=new T.PlaneGeometry(),g=new T.InstancedBufferGeometry()
  g.index=base.index;g.attributes=base.attributes
  for(const key of ['center','tail','life'])g.setAttribute(key,new T.InstancedBufferAttribute(new Float32Array(count*3),3).setUsage(T.DynamicDrawUsage))
  const m=new T.Mesh(g,mat);m.frustumCulled=false
  return m
}
export class Weather {
  root=new T.Group()
  private rain=curtain()
  private dust=particles()
  private drops=Array.from({length:count},()=>({p:new T.Vector3(),v:new T.Vector3(),age:2,span:1,spark:false,grain:false}))
  private forward=new T.Vector3()
  private cross=new T.Vector3()
  private previous=new T.Vector3()
  private i=0
  private emitted=0
  constructor(){this.root.add(this.rain,this.dust)}
  update(time:number,dt:number,ride:Ride,f:Frame,tyre:T.Vector3,low:boolean){
    const uniforms=this.rain.material.uniforms
    this.rain.geometry.instanceCount=low?2600:4800
    uniforms.clock.value=time
    uniforms.fall.value.set(1.8,-13,1.2).addScaledVector(f.t,-ride.speed*.46)
    const speed=Math.min(1,ride.speed/32),spark=Math.min(1,ride.drift*.6+ride.impact)
    const forward=this.forward.copy(f.t).multiplyScalar(Math.cos(ride.course)).addScaledVector(f.right,Math.sin(ride.course))
    const cross=this.cross.crossVectors(forward,f.normal)
    // Sub-frame births along the patch travel keep the spray joined to the
    // tyre even at 200 km/h. A reset never draws a line across decks.
    if(this.previous.distanceToSquared(tyre)>64||!ride.distance&&time>0)this.previous.copy(tyre)
    const amount=dt*(speed*460+spark*260)
    this.emitted+=amount
    while(this.emitted>=1){
      this.emitted--
      const p=this.drops[this.i++%count]
      p.spark=Math.random()<spark*.55
      p.grain=!p.spark&&Math.random()<.58
      const since=dt*this.emitted/Math.max(.001,amount)
      p.age=since-dt;p.span=p.spark?.18+Math.random()*.29:.13+Math.random()*.17
      const k=Math.random()-.5
      const flank=Math.sign(k)
      p.p.copy(tyre).lerp(this.previous,since/Math.max(.001,dt))
        .addScaledVector(f.normal,.024).addScaledVector(cross,.085*flank+.10*k)
      if(p.spark&&ride.impact>.05)p.p.addScaledVector(f.right,ride.impactSide*.73)
      p.v.copy(forward).multiplyScalar(ride.speed*(.38+.36*Math.random())-1)
        .addScaledVector(cross,k*(p.spark?8:5.5)+flank*(.65+speed)-ride.slip*4)
        .addScaledVector(f.normal,(p.spark?3:1.45)*Math.random()+.55)
      p.p.addScaledVector(p.v,since-dt)
    }
    this.previous.copy(tyre)
    const a=this.dust.geometry.attributes
    for(let i=0;i<count;i++){
      const p=this.drops[i]
      p.age+=dt
      if(p.age>=p.span){a.life.setXYZ(i,0,0,0);continue}
      const u=p.age/p.span
      p.p.addScaledVector(p.v,dt)
      if(p.spark||p.grain)p.v.y-=dt*10
      a.center.setXYZ(i,p.p.x,p.p.y,p.p.z)
      a.tail.setXYZ(i,-p.v.x*.029,-p.v.y*.015,-p.v.z*.029)
      if(p.spark)a.life.setXYZ(i,1-u,1,.007+speed*.006)
      else if(p.grain){
        a.tail.setXYZ(i,(p.v.x-forward.x*ride.speed)*.007,p.v.y*.007,(p.v.z-forward.z*ride.speed)*.007)
        a.life.setXYZ(i,.32*(1-u)*speed,-1,.005+.003*speed)
      }else a.life.setXYZ(i,Math.sin(Math.sqrt(u)*Math.PI)*(.047+.03*ride.drift)*speed,0,.05+.29*u)
    }
    for(const key of ['center','tail','life'])a[key].needsUpdate=true
  }
}
