import * as T from 'three'
import type {Track, Frame} from './track'
import {ROAD_STRIPS} from './tyreSupport'
import {loadStone,stoneUniforms,stoneSurface,stoneNormal,stoneMirror,stoneContact,bakedSurface,bakedNormal} from './roadFinish'

export interface Stone {albedo:T.Texture; normal:T.Texture; roughness:T.Texture; tileMeters:[number,number]}

function paving():Stone {
  const size=768, color=new Uint8Array(size*size*4), normals=new Uint8Array(color.length), rough=new Uint8Array(color.length)
  let seed=854
  const rand=()=> (seed=Math.imul(seed,1664525)+1013904223>>>0)/4294967296
  const field=Float32Array.from({length:65536},rand)
  function noise(x:number,y:number,n:number){
    x*=n;y*=n
    const i=Math.floor(x),j=Math.floor(y),a=x-i,b=y-j,ii=(i+1)%n,jj=(j+1)%n
    return (field[i+j*256]*(1-a)+field[ii+j*256]*a)*(1-b)+(field[i+jj*256]*(1-a)+field[ii+jj*256]*a)*b
  }
  for(let i=0;i<size*size;i++){
    const x=i%size/size, y=Math.floor(i/size)/size, row=Math.floor(y*12)
    const xx=(x*8+row%2*.5)%1, yy=y*12-row
    const n=noise(x,y,64)*.46+noise(x,y,128)*.34+rand()*.2
    const dx=Math.min(xx,1-xx)*.5, dy=Math.min(yy,1-yy)/3
    const edge=Math.min(dx,dy)+(n-.5)*.007, gap=edge<.003
    const value=field[row*8+Math.floor(x*8+row%2*.5)%8]
    const puddle=noise(x,y,3)*.52+noise(x,y,8)*.25+noise(x,y,21)*.15+n*.08
    const dry=T.MathUtils.smoothstep(puddle,.452,.57)
    const k=i*4, c=(gap?.19:1)*(.62+value*.31+n*.46)
    color.set([8*c,12*c,18*c,255],k)
    const r=gap?199:15+184*dry
    rough.set([r,r,r,255],k)
    const bevel=Math.max(0,1-edge/.012)*94
    normals.set([127+(rand()-.5)*22+(dx<dy?Math.sign(xx-.5)*bevel:0),
      127+(n-.5)*65+(dy<dx?Math.sign(yy-.5)*bevel:0),252,255],k)
  }
  function texture(data:Uint8Array){
    const t=new T.DataTexture(data,size,size)
    t.minFilter=T.LinearMipMapLinearFilter; t.magFilter=T.LinearFilter; t.generateMipmaps=true; t.needsUpdate=true
    return t
  }
  return {albedo:texture(color),normal:texture(normals),roughness:texture(rough),tileMeters:[4,4]}
}

// Keep the signed lateral coordinate and the unwrapped station as varyings.
// Mesh UV repetition never changes the physical size of the masonry.
function ribbon(track:Track){
  const n=track.samples.length,row=ROAD_STRIPS+1,points=(n+1)*row
  const pos=new Float32Array(3*points),norm=pos.slice()
  const uv=new Float32Array(2*points),margin=new Float32Array(uv.length),idx=[]
  for(let i=0;i<=n;i++){
    const at=i%n,s=track.samples[at],edges=track.edges
    const width=s.leftWidth+s.rightWidth
    for(let c=0;c<=ROAD_STRIPS;c++){
      const j=i*row+c,u=c/ROAD_STRIPS
      for(let d=0;d<3;d++){
        const a=at*6+d
        pos[3*j+d]=edges[a]+u*(edges[a+3]-edges[a])
      }
      norm.set(s.normal,j*3)
      uv.set([u*width-s.leftWidth,i*track.step],j*2)
      margin.set([u*width,(1-u)*width],j*2)
      if(i<n&&c<ROAD_STRIPS)idx.push(j,j+1,j+row,j+1,j+row+1,j+row)
    }
  }
  const g=new T.BufferGeometry()
  g.setAttribute('position',new T.BufferAttribute(pos,3));g.setAttribute('normal',new T.BufferAttribute(norm,3))
  g.setAttribute('uv',new T.BufferAttribute(uv,2));g.setIndex(idx)
  g.setAttribute('kerbDistance',new T.BufferAttribute(margin,2))
  return g
}
export class RainRoad {
  readonly ready:Promise<boolean>
  private baked=false
  private finish?:Awaited<ReturnType<typeof loadStone>>
  readonly mirror=new T.PerspectiveCamera()
  private rt=new T.WebGLRenderTarget(640,360,{type:T.HalfFloatType})
  private uniforms={
    reflection:{value:this.rt.texture}, mirrorPV:{value:new T.Matrix4()},
    tailPos:{value:new T.Vector3()},sealPos:{value:new T.Vector3()}, tyre:{value:new T.Vector3()},
    tangent:{value:new T.Vector3()},across:{value:new T.Vector3()},brake:{value:0},
    frontPatch:{value:new T.Vector3()},boxSide:{value:new T.Vector3()},
    twin:{value:0},wetTime:{value:0},reflectGain:{value:1},publishedStone:{value:0}
  }
  material=new T.MeshStandardMaterial({roughness:1,metalness:.08,normalScale:new T.Vector2(.25,.25)})
  mesh:T.Mesh
  constructor(track:Track){
    this.mesh=new T.Mesh(ribbon(track),this.material)
    this.mesh.name='湿青石 · 寸缝'
    this.setStone(paving(),false)
    this.ready=this.prepareStone(track.length)
    this.material.customProgramCacheKey=()=>(this.finish?'rain-stone-5':'rain-base-5')+(this.baked?'-env':'')
    this.material.onBeforeCompile=shader=>{
      Object.assign(shader.uniforms,this.uniforms,this.finish)
      shader.vertexShader=`
        attribute vec2 kerbDistance;
        varying vec2 stoneMargin;
        varying vec3 roadPoint;
        varying vec2 roadUV;
        `+shader.vertexShader.replace('#include <begin_vertex>',`
          #include <begin_vertex>
          roadPoint=position;
          roadUV=uv;
          stoneMargin=kerbDistance;
        `)
      shader.fragmentShader=(this.finish?stoneUniforms:'')+`
        varying vec3 roadPoint;
        varying vec2 roadUV;
        uniform sampler2D reflection;
        uniform mat4 mirrorPV;
        uniform vec3 tailPos,sealPos,tyre,tangent,across,frontPatch,boxSide;
        uniform float brake,twin,wetTime,reflectGain;
        float streak(vec3 src,float width,float scatter){
          vec3 d=roadPoint-src;
          vec2 offset=vec2(dot(d,across),dot(d,tangent));
          vec2 look=normalize(vec2(dot(cameraPosition-src,across),dot(cameraPosition-src,tangent))+.0001);
          float depth=dot(look,offset);
          float transverse=abs(dot(vec2(-look.y,look.x),offset)+scatter);
          return smoothstep(-.22,.22,depth)*exp(-1.8*transverse/(width+.07*max(depth,0.0))-max(depth,0.)*.68);
        }
        `+shader.fragmentShader.replace('#include <roughnessmap_fragment>',`
          #include <roughnessmap_fragment>
          ${this.finish?(this.baked?bakedSurface:stoneSurface):this.baked?`
            roughnessFactor=clamp(roughnessFactor,.06,.78);
            float film=(.78-roughnessFactor)/.72;
          `:`
            float film=1.-smoothstep(.06,.78,roughnessFactor);
            roughnessFactor=mix(.78,.06,film);
          `}
        `).replace('#include <normal_fragment_maps>',this.finish?(this.baked?bakedNormal:stoneNormal):'#include <normal_fragment_maps>')
        .replace('#include <opaque_fragment>',`
          // Break the reflected silhouettes into irregular fine vertical streaks.
          ${this.finish?`
            vec2 micro=stoneSlope*(1.23+.58*film);
            vec2 grain=chipsXY*.31;
          `:`
            vec2 micro=texture2D(normalMap,vNormalMapUv).xy*2.-1.;
            vec2 grain=texture2D(normalMap,vNormalMapUv*vec2(1.15,2.75)+vec2(.4,.63)).xy*2.-1.;
          `}
          float dist=length(cameraPosition-roadPoint);
          float fres=1.-clamp(dot(normal,normalize(vViewPosition)),0.,1.);
          vec4 proj=mirrorPV*vec4(roadPoint,1.);
          vec2 p=proj.xy/max(.001,proj.w)*.5+.5;
          float mask=smoothstep(0.,.035,min(min(p.x,1.-p.x),min(p.y,1.-p.y)))*step(.01,proj.w);
          // Raindrop ripples in local metres, independent of the material's repeat.
          vec2 cell=roadUV*3.6;
          float seed=fract(sin(dot(mod(floor(cell),128.),vec2(17.34,35.82)))*1049.);
          vec2 delta=fract(cell)-.5+.16*vec2(cos(113.*seed),sin(242.*seed));
          float age=fract(wetTime*.92+seed*17.);
          float rad=length(delta);
          float ring=sin(rad*108.-age*34.)*(1.-smoothstep(.0,.056,abs(rad-.31*age)))*(1.-age);
          ring*=film*(1.-smoothstep(4.,19.,dist));
          float scatter=(micro.y+.44*grain.x)*(.37+.63*film)+.19*ring;
          float jitter=sin(wetTime*3.+dot(roadUV,vec2(31.,12.)))*.0012;
          p+=vec2(.029*(micro.x+grain.y*.53),scatter*.30+jitter);
          vec2 blur=vec2(.00055,.009+.017*(1.-film));
          vec3 image=texture2D(reflection,p).rgb*.34;
          image+=(texture2D(reflection,p+blur).rgb+texture2D(reflection,p-blur).rgb)*.21;
          image+=(texture2D(reflection,p+blur*2.2).rgb+texture2D(reflection,p-blur*2.2).rgb)*.12;
          vec3 dv=roadPoint-tyre;
          ${this.finish?stoneMirror:`
            float layer=mix(.046,.44,film)*(.26+fres*fres*1.15);
            outgoingLight+=min(image,vec3(6.))*mask*reflectGain*layer*(1.-smoothstep(50.,145.,dist));
            float dark=exp(-pow(abs(dot(dv,across))*2.6,2.)-pow(abs(dot(dv,tangent)-.88)*.79,2.));
            outgoingLight*=1.-.85*dark;
          `}
          if(length(dv)<9.){
            float speckle=(.24+.76*film)*clamp(.68+scatter*5.,.05,1.6);
            vec3 red=vec3(1.,.009,.001)*(.82+brake*1.9)*streak(tailPos,.21,scatter*.79);
            float cold=streak(sealPos,.51,scatter*.47);
            if(twin>.5)cold=.63*(streak(sealPos+boxSide*.435,.13,scatter*.42)+streak(sealPos-boxSide*.435,.13,scatter*.42));
            vec3 jade=vec3(.006,.62,.76)*cold;
            float rearView=smoothstep(-.18,.38,dot(normalize(cameraPosition-tyre),-tangent));
            outgoingLight+=speckle*(red+jade*.39)*rearView;
          }
          #if NUM_SPOT_LIGHTS > 0
            IncidentLight beam;
            getSpotLightInfo(spotLights[0],-vViewPosition,beam);
            // Backscatter from water spray scaled by irradiance and local stone relief.
            float incidence=saturate(dot(normal,beam.direction));
            float backscatter=incidence*(.0028+.0034*film+.0018*ring);
            outgoingLight+=min(vec3(.19),beam.color*backscatter*vec3(.94,.82,.66));
          #endif
          ${this.finish?stoneContact:''}
          #include <opaque_fragment>
        `)
    }
  }
  private async prepareStone(length:number){
    const q=new URLSearchParams(location.search)
    const status=document.documentElement.dataset
    if(q.get('finish')==='0'||q.get('road')==='0'){
      status.stone='off'
      return false
    }
    status.stone='loading'
    try{
      this.finish=await loadStone(length)
      this.material.metalness=.012
      this.material.needsUpdate=true
      status.stone='ready'
      return true
    }catch(error){
      status.stone='error'
      console.warn('青石细节纹理暂未就绪，沿用原湿路。',error)
      return false
    }
  }
  setStone(stone:Stone,published=true){
    const m=this.material
    this.uniforms.publishedStone.value=Number(published)
    // Match both the publisher's atlas layout and the three image names.
    // Ignore cache-busting query strings. An unrelated env keeps its old path.
    this.baked=published && Math.abs(stone.tileMeters[0]-5.12)<.0001 &&
      Math.abs(stone.tileMeters[1]-6.3914645)<.0001 &&
      (['albedo','normal','roughness'] as const).every(key=>{
        const image=stone[key].image as HTMLImageElement|undefined
        const src=image?.currentSrc||image?.src||''
        return src.split(/[?#]/)[0].split('/').pop()==='bluestone_'+key+'.webp'
      })
    m.normalScale.setScalar(this.baked?1:.25)
    m.userData.bakedStone=this.baked
    for(const t of [m.map,m.normalMap,m.roughnessMap])t?.dispose()
    for(const t of [stone.albedo,stone.normal,stone.roughness]){
      t.wrapS=t.wrapT=T.RepeatWrapping;t.anisotropy=8
      t.repeat.set(1/stone.tileMeters[0],1/stone.tileMeters[1]); t.needsUpdate=true
    }
    stone.albedo.colorSpace=T.SRGBColorSpace
    m.map=stone.albedo;m.normalMap=stone.normal;m.roughnessMap=stone.roughness;m.needsUpdate=true
  }
  lamps(f:Frame,tail:T.Vector3,seal:T.Vector3,tyre:T.Vector3,braking:boolean,time:number,twin:boolean,front:T.Vector3,side:T.Vector3){
    const u=this.uniforms
    u.frontPatch.value.copy(front);u.boxSide.value.copy(side)
    u.tailPos.value.copy(tail);u.sealPos.value.copy(seal);u.tyre.value.copy(tyre)
    u.tangent.value.copy(f.t);u.across.value.copy(f.right);u.brake.value=+braking;u.twin.value=+twin;u.wetTime.value=time
  }
  // Reflect across the moving road frame. Oblique near plane rejects bridge undersides.
  reflect(renderer:T.WebGLRenderer,scene:T.Scene,camera:T.PerspectiveCamera,f:Frame,scale:number,prepare?:(c:T.PerspectiveCamera)=>void){
    const c=this.mirror, n=f.normal
    c.position.copy(camera.position).sub(f.p).reflect(n).add(f.p)
    const dir=camera.getWorldDirection(new T.Vector3()).reflect(n)
    c.up.set(0,1,0).applyQuaternion(camera.quaternion).reflect(n)
    c.lookAt(dir.add(c.position));c.updateMatrixWorld()
    c.projectionMatrix.copy(camera.projectionMatrix)
    this.uniforms.mirrorPV.value.multiplyMatrices(c.projectionMatrix,c.matrixWorldInverse)
    const plane=new T.Plane().setFromNormalAndCoplanarPoint(n,f.p).applyMatrix4(c.matrixWorldInverse)
    const v=new T.Vector4(...plane.normal.toArray(),plane.constant)
    const e=c.projectionMatrix.elements
    const q=new T.Vector4((Math.sign(v.x)+e[8])/e[0],(Math.sign(v.y)+e[9])/e[5],-1,(1+e[10])/e[14])
    v.multiplyScalar(2/v.dot(q));e[2]=v.x;e[6]=v.y;e[10]=v.z+1;e[14]=v.w
    c.projectionMatrixInverse.copy(c.projectionMatrix).invert()
    this.rt.setSize(Math.round(scale*camera.aspect),scale)
    prepare?.(c)
    this.mesh.visible=false
    renderer.setRenderTarget(this.rt); renderer.render(scene,c)
    renderer.setRenderTarget(null);this.mesh.visible=true
  }
}
