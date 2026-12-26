import * as T from 'three'
import {districtFinish} from './surfaces'
import {installPracticals} from './practicals'

// district.glb packs the material index into COLOR_0.w. It is never opacity.
// The original H3.5 colour and slope/roughness atlases are already weathered.
type Palette={id:number,name:string,values:number[]}
const vary=`
  varying vec3 cityPos,cityInk;
  varying vec2 cityUV;
  flat varying vec4 cityPbr;
  flat varying float cityPhase,cityFamily,cityGrain;
`
const vertex=`
  mat4 building=modelMatrix;
  #ifdef USE_INSTANCING
    building*=instanceMatrix;
  #endif
  int code=int(color.a*255.+.5);
  cityPos=(building*vec4(position,1.)).xyz;
  cityInk=pow(clamp(color.rgb,0.,1.),vec3(2.2));
  cityPbr=cityPalette[code];
  cityUV=uv;
  cityPhase=fract(sin(dot(building[3].xyz,vec3(.93433,.4831,.074)))*403.577);
  cityFamily=-1.;
  cityGrain=0.;
  if(cityPbr.z==0. && cityPbr.w<20.){
    if(code==4||code==22||code==36){cityFamily=0.;cityGrain=code==4?1.:0.;}
    if(code==0||code==3||code==14)cityFamily=1.;
    if(code==8||code==2||code==12||code==29)cityFamily=2.;
    if(code==10||code==28||code==5)cityFamily=3.;
    if(code==20)cityFamily=4.;
    if(code==11)cityFamily=5.;
    if(code==18||code==23||code==26)cityFamily=6.;
  }
  #ifdef CITY_SIGNS
    cityPbr.w=40.+placard;
    cityUV.x=(uv.x*1024.-352.+(placard-1.)*320.)/1600.;
  #endif
`
const functions=`
  uniform sampler2D cityPaint,cityRelief;
  uniform float cityTime;
  float celHash(vec2 p){
    vec3 n=fract(vec3(p.xyx)*vec3(.1031,.1030,.0973));
    n+=dot(n,n.yzx+33.33);
    return fract((n.x+n.y)*n.z);
  }
  float flameNoise(vec2 p){
    vec2 f=fract(p),i=floor(p);
    f=f*f*(3.-2.*f);
    return mix(mix(celHash(i),celHash(i+vec2(1,0)),f.x),mix(celHash(i+vec2(0,1)),celHash(i+1.),f.x),f.y);
  }
  vec3 litScreen(){
    float u=cityPos.x+cityPos.z;
    float w=celHash(floor(vec2(u*.41,cityPos.y*.23))+cityPhase*77.);
    float e=saturate(w*2.29-1.305);
    vec2 pane=vec2(u*2.24,cityPos.y*.861);
    vec2 px=max(fwidth(pane),vec2(.001));
    vec2 size=vec2(.079,.047);
    vec2 bars=smoothstep(size-.5*px,size+.5*px,fract(pane));
    bars=mix(bars,1.-size,smoothstep(vec2(.25),vec2(.82),px));
    float m=bars.x*bars.y;
    vec3 glass=cityPhase>.798?vec3(.099,.481,.764):vec3(1.,.319,.076);
    return glass*(.012+e*e*(.72+.33*cityPhase))*(.12+.88*m);
  }
  vec3 cityMapNormal(vec3 n,vec2 slope){
    vec3 x=dFdx(-vViewPosition),y=dFdy(-vViewPosition);
    vec2 s=dFdx(cityUV),t=dFdy(cityUV);
    float hand=sign(s.x*t.y-s.y*t.x);
    vec3 a=x*t.y-y*s.y,b=y*s.x-x*t.x;
    a-=dot(a,n)*n;b-=dot(b,n)*n;
    vec3 k=slope.x*a*inversesqrt(dot(a,a)+1e-18)+slope.y*b*inversesqrt(dot(b,b)+1e-18);
    vec3 perturbed=n*sqrt(max(.15,1.-dot(slope,slope)))+hand*k*.83;
    return perturbed*inversesqrt(max(dot(perturbed,perturbed),1.e-12));
  }
`
const paletteShader=`
  int cityKind=int(cityPbr.w+.1);
  float cityOcclusion=1.;
  roughnessFactor=cityPbr.x;
  metalnessFactor=cityPbr.y;
  diffuseColor=vec4(clamp(cityInk,0.,1.),1.);
  totalEmissiveRadiance=diffuseColor.rgb*cityPbr.z;
  #ifdef CITY_SIGNS
    vec4 glyph=texture2D(cityPaint,cityUV);
    if(glyph.a<.31)discard;
    vec3 sil=pow(glyph.rgb,vec3(2.2));
    if(cityKind==41||cityKind==45) sil=mix(vec3(.003,.011,.014),cityKind==41?vec3(.053,.717,.903):vec3(.028,.847,.487),sil.r);
    diffuseColor.rgb=sil;
    totalEmissiveRadiance=sil*(cityKind==44?3.55:2.98);
  #endif
  #ifdef CITY_ATLAS
    vec3 texel=texture2D(cityPaint,cityUV).rgb;
    vec3 vector=texture2D(cityRelief,cityUV).rgb;
    vec3 nn=cityMapNormal(normal,clamp((vector.xy-.5)*2.,vec2(-.75),vec2(.75)));
    if(cityKind>=20&&cityKind<40){
      vec3 base=pow(texel,vec3(2.16));
      normal=nn;
      roughnessFactor=clamp(vector.b,.22,.79);
      metalnessFactor=saturate(.93-roughnessFactor*1.22);
      float lit=saturate((base.r-.47*base.g)*3.25-.19);
      if(cityKind==21)totalEmissiveRadiance=vec3(1.,.224,.051)*(lit*3.51+.11*base.r);
      if(cityKind==22)totalEmissiveRadiance=vec3(1.,.281,.078)*lit*.244;
      if(cityKind==23)totalEmissiveRadiance=vec3(1.,.292,.07)*lit*.13;
      if(cityKind==25)totalEmissiveRadiance=vec3(.851,.532,.146)*lit*.16;
      if(cityKind==26)base*=1.29;
      if(cityKind==27)base*=.87;
      diffuseColor.rgb=base;
    }
  #endif
  if(cityKind==1){
    totalEmissiveRadiance=litScreen();
    diffuseColor.rgb=vec3(.007,.014,.025);
  }else if(cityKind==2){
    totalEmissiveRadiance=mix(vec3(1.,.114,.021),vec3(1.,.427,.111),cityPhase)*(1.12+cityPhase*1.65);
  }else if(cityKind==3){
    float flux=flameNoise(vec2(cityPos.x+cityPos.z,cityPos.y*.045-cityTime*.36)*1.26);
    totalEmissiveRadiance=mix(vec3(1.,.076,.003),vec3(1.,.481,.09),flux)*(1.54+flux*5.4);
  }
  #ifdef CITY_GYRE
    float spark=smoothstep(.98,.999,sin(atan(cityPos.z+95.,cityPos.x-87.57)*11.+cityTime*3.74));
    totalEmissiveRadiance*=1.+spark*.68;
  #endif
  vec3 rawPigment=diffuseColor.rgb;
  float rawRoughness=roughnessFactor,rawMetalness=metalnessFactor;
`
export function paletteMaterial(palette:Palette[],textures:Record<string,T.Texture>,time:{value:number},layer:string,spin:boolean){
  const lut=new Float32Array(96*4)
  for(const p of palette)lut.set(p.values,p.id*4)
  const defs:Record<string,number>={}
  if(layer==='signs')defs.CITY_SIGNS=1
  else if(layer==='lanes')defs.CITY_EAVES=1
  else if(layer)defs.CITY_ATLAS=1
  if(spin)defs.CITY_GYRE=1
  const lab=layer==='signs'?undefined:districtFinish()
  const mat=new T.MeshStandardMaterial({vertexColors:true,side:T.DoubleSide})
  mat.name='Gate 3 / '+(layer||'palette')
  const header=Object.keys(defs).map(k=>'#define '+k+' 1\n').join('')
  mat.customProgramCacheKey=()=>['district',layer,+spin,!!lab].join(':')
  mat.onBeforeCompile=shader=>{
    Object.assign(shader.uniforms,lab?.uniforms,{
      cityPalette:{value:lut},cityTime:time,
      cityPaint:{value:textures[layer==='lanes'?'eaves':layer==='signs'?'banners':layer+'_lacquer']||null},
      cityRelief:{value:textures[layer+'_normal']||null}
    })
    shader.vertexShader=header+vary+`
      uniform vec4 cityPalette[96];
      #ifdef CITY_SIGNS
        attribute float placard;
      #endif
    `+shader.vertexShader.replace('#include <begin_vertex>','#include <begin_vertex>\n'+vertex)
    shader.fragmentShader=header+vary+(lab?.declarations||'')+shader.fragmentShader
      .replace('void main() {',functions+'\nvoid main() {')
      .replace('#include <color_fragment>','')
      .replace('#include <normal_fragment_maps>',paletteShader+(lab?.code||'')+`
        #ifdef CITY_EAVES
          // Eave atlas is baked cavity only, not a second albedo.
          vec3 occlusion=clamp(pow(texture2D(cityPaint,cityUV).rgb,vec3(1.34))*1.42,.43,1.);
          cityOcclusion=min(cityOcclusion,dot(occlusion,vec3(.2126,.7152,.0722)));
        #endif
      `)
      .replace('#include <opaque_fragment>',`
        // Grazing, subpixel triangles can have undefined normal derivatives.
        // Keep those samples from poisoning the HDR convolution or mirror.
        if(any(isnan(outgoingLight))||any(isinf(outgoingLight)))outgoingLight=vec3(0.);
        outgoingLight=clamp(outgoingLight,0.,12.);
        #include <opaque_fragment>
      `)
      .replace('#include <aomap_fragment>',`
        reflectedLight.indirectDiffuse*=cityOcclusion;
        reflectedLight.indirectSpecular*=mix(cityOcclusion,1.,.22);
      `)
  }
  if(layer!=='signs')installPracticals(mat)
  return mat
}

