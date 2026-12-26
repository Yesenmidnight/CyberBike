import * as T from 'three'
// material_lab surfaces.ts, adapted to the mixed-material meshes of Gate 3.

const query=new URLSearchParams(location.search)
export const enhanced=query.get('finish')!=='0'
const want=(key:string)=>enhanced&&query.get(key)!=='0'
const width=1024
const urls:Record<string,string>={
  'weather.rgba':new URL('./finish/weather.rgba',import.meta.url).href,
  'response0.jpg':new URL('./finish/response0.jpg',import.meta.url).href,
  'slope0.jpg':new URL('./finish/slope0.jpg',import.meta.url).href,
  'response1.jpg':new URL('./finish/response1.jpg',import.meta.url).href,
  'slope1.jpg':new URL('./finish/slope1.jpg',import.meta.url).href,
  'response2.jpg':new URL('./finish/response2.jpg',import.meta.url).href,
  'slope2.jpg':new URL('./finish/slope2.jpg',import.meta.url).href,
  'response3.jpg':new URL('./finish/response3.jpg',import.meta.url).href,
  'slope3.jpg':new URL('./finish/slope3.jpg',import.meta.url).href
}
const url=(s:string)=>urls[s]
async function layers(id:string){
  const pixels=new Uint8Array(width*width*4*4)
  await Promise.all([0,1,2,3].map(async i=>{
    const img=await new T.ImageLoader().loadAsync(url(id+i+'.jpg'))
    const c=document.createElement('canvas'); c.width=c.height=width
    const ctx=c.getContext('2d')!
    ctx.translate(0,width);ctx.scale(1,-1);ctx.drawImage(img,0,0)
    pixels.set(ctx.getImageData(0,0,width,width).data,i*width*width*4)
  }))
  return configure(new T.DataArrayTexture(pixels,width,width,4))
}
function configure<Tex extends T.Texture>(t:Tex):Tex{
  t.colorSpace=T.NoColorSpace
  t.wrapS=t.wrapT=T.RepeatWrapping
  t.minFilter=T.LinearMipmapLinearFilter;t.magFilter=T.LinearFilter;t.generateMipmaps=true
  t.anisotropy=4;t.needsUpdate=true
  return t
}
async function weather(){
  const data=await (await fetch(url('weather.rgba'))).arrayBuffer()
  if(data.byteLength!==width*width*4)throw Error('weather.rgba 数据长度有误')
  return configure(new T.DataTexture(new Uint8Array(data),width,width))
}
let pending:Promise<T.DataTexture>|undefined
export const getWeather=()=>pending??=weather()
export const getDetail=()=>maps?.detail
export const cityEnabled=()=>!!maps&&want('city')
let maps:Awaited<ReturnType<typeof library>>|undefined
async function library(){
  const [detail,response,slope]=await Promise.all([getWeather(),layers('response'),layers('slope')])
  return {detail,response,slope}
}
export async function prepareSurfaces(){
  if(!enhanced)return
  try{maps=await library()}catch(e){console.error('无法载入材质，保留原版',e)}
}
// The material id is encoded per vertex by the district exporter. Never infer
// a whole module's finish from the first face in a merged palette.
export function districtFinish(){
  if(!maps||!want('city'))return
  const {detail,response,slope}=maps
  return {
    uniforms:{labDetail:{value:detail},labData:{value:response},labSlope:{value:slope}},
    declarations:fragment,
    code:`
    if(cityFamily>=0. && distance(cameraPosition,cityPos)<148.){
      vec4 labFace=vec4(cityPos.xz,24.,24.);
      vec4 labLocal=vec4(cityPos.y,12.,12.,0.);
      vec3 labKind=vec3(cityFamily,cityPhase,cityGrain);
      ${finish}
      float visibleFinish=1.-smoothstep(102.,148.,length(vViewPosition));
      diffuseColor.rgb=mix(rawPigment,diffuseColor.rgb,visibleFinish);
      roughnessFactor=mix(rawRoughness,roughnessFactor,visibleFinish);
      metalnessFactor=mix(rawMetalness,metalnessFactor,visibleFinish);
      cityOcclusion=mix(1.,labOcclusion,visibleFinish);
    }`
  }
}

// Primitive sizes are metres, and the grain follows each beam's longest axis.
// Family 0 timber, 1 stone, 2 iron, 3 bronze, 4 plaster, 5 tile, 6 fabric.
function family(mat:T.MeshStandardMaterial){
  const name=String(mat.userData.palette_key||mat.name).toLowerCase()
  if(/beam|timber|wood|bark|lacquer|pillar|朱漆|木/.test(name))return 0
  if(/ashlar|base|core|masonry|stone|砖|石/.test(name))return 1
  if(/iron|metal|gutter|panel|steel|铁/.test(name))return 2
  if(/patina|gold|bronze|fascia|trim|copper|铜|金/.test(name))return 3
  if(/plaster|wall|stucco|墙/.test(name))return 4
  if(/roof|tile|瓦/.test(name))return 5
  if(/canvas|flag|teal|cloth|silk|幔/.test(name))return 6
  return -1
}
const done=new WeakSet<T.Material>()
export function dressCity(root:T.Object3D,fromGLB=false){
  if(!maps||!want('city'))return
  root.traverse(obj=>{
    if(!(obj instanceof T.Mesh))return
    if(!fromGLB && obj.name==='栏灯与转向' && obj.material instanceof T.MeshBasicMaterial){
      if(!done.has(obj.material)){
        obj.material=obj.material.clone()
        lantern(obj.material)
        done.add(obj.material)
      }
      return
    }
    for(const mat of Array.isArray(obj.material)?obj.material:[obj.material]){
      if(done.has(mat)||mat.transparent||mat.userData.astraPbrBaked||mat.userData.weathered||obj.userData.astraPbrBaked)continue
      if(!fromGLB&&mat instanceof T.MeshBasicMaterial&&obj.name==='隔扇'){
        screens(mat);done.add(mat);continue
      }
      if(!(mat instanceof T.MeshStandardMaterial)||mat.emissiveMap||mat.emissive.getHex()!==0)continue
      const roof=obj.name==='歇山与攒尖'
      const boxes=!fromGLB&&['梁柱台基','桥身栏柱','招幌托架'].includes(obj.name)
      const id=roof?5:boxes?0:family(mat)
      // No second material stamped over an artist-authored atlas or a luminous sign.
      if(id<0||((fromGLB||!roof)&&(mat.map||mat.normalMap||mat.roughnessMap||mat.aoMap||mat.metalnessMap)))continue
      finishMaterial(mat,boxes,roof,id)
      done.add(mat)
    }
  })
}
function finishMaterial(mat:T.MeshStandardMaterial,boxes:boolean,roof:boolean,family:number){
  const {detail,response,slope}=maps!
  const prior=mat.onBeforeCompile, cache=mat.customProgramCacheKey()
  const defines=(boxes?'#define LAB_BOX\n':'')+(roof?'#define LAB_ROOF\n':'')
  mat.customProgramCacheKey=()=>cache+'|rain-v4'+defines
  mat.onBeforeCompile=function(shader,renderer){
    prior.call(this,shader,renderer)
    Object.assign(shader.uniforms,{labDetail:{value:detail},labData:{value:response},labSlope:{value:slope},labFamily:{value:family}})
    shader.vertexShader=defines+varyings+'uniform float labFamily;\n'+shader.vertexShader.replace('#include <begin_vertex>','#include <begin_vertex>\n'+vertex)
    shader.fragmentShader=defines+varyings+fragment+shader.fragmentShader.replace('#include <normal_fragment_maps>',
      '#include <normal_fragment_maps>\n'+finish).replace('#include <aomap_fragment>',`
      #include <aomap_fragment>
      reflectedLight.indirectDiffuse*=labOcclusion;
      reflectedLight.indirectSpecular*=mix(labOcclusion,1.,.22);
    `)
  }
  mat.needsUpdate=true
}
const varyings=`
  varying vec4 labFace;
  varying vec4 labLocal;
  varying vec3 labKind;
`
const vertex=`
  vec3 extent=vec3(1.);
  vec3 centre=modelMatrix[3].xyz;
  vec3 wp=(modelMatrix*vec4(position,1.)).xyz;
  #ifdef USE_INSTANCING
    extent=vec3(length(instanceMatrix[0].xyz),length(instanceMatrix[1].xyz),length(instanceMatrix[2].xyz));
    centre=(modelMatrix*instanceMatrix[3]).xyz;
    wp=(modelMatrix*instanceMatrix*vec4(position,1.)).xyz;
  #endif
  vec3 axis=abs(normal);
  float kind=labFamily;
  float phase=fract(sin(dot(centre,vec3(2.36,12.37,5.17)))*412.29);
  labLocal=vec4(wp.y,12.,12.,axis.y);
  labFace=vec4(wp.xz,24.,24.);
  float crossgrain=0.;
  #ifdef LAB_BOX
    vec3 local=position*extent;
    if(axis.x>.5)labFace=vec4(local.zy,extent.zy);
    else if(axis.z>.5)labFace=vec4(local.xy,extent.xy);
    else labFace=vec4(local.xz,extent.xz);
    labLocal=vec4(wp.y,local.y+.5*extent.y,.5*extent.y-local.y,normal.y);
    crossgrain=step(labFace.w,labFace.z);
    #ifdef USE_INSTANCING_COLOR
      vec3 k=instanceColor;
      if(k.r>.37&&k.g>.17)kind=3.;
      else if(k.b>k.r&&k.g>.073&&k.r<.032)kind=6.;
      else if(k.b>k.r&&k.b>.095)kind=1.;
      else if(k.b>k.r)kind=2.;
      else if(k.r>.19&&k.r<.245)kind=6.;
      else kind=0.;
      if(kind==0.&&abs(extent.y-.52)<.001&&abs(extent.z-.069)<.001)kind=6.;
    #endif
  #elif defined(LAB_ROOF)
    labFace=vec4(uv*vec2(8.,3.),16.,6.);
    labLocal.w=normal.y;
  #else
    // For flat GLB parts without a UV set the fragment stage selects the
    // dominant projection using actual world derivatives, never model scale.
    labFace.xy=wp.xz;
  #endif
  labKind=vec3(kind,phase,crossgrain);
`
const fragment=`
  uniform highp sampler2DArray labData, labSlope;
  uniform sampler2D labDetail;
  vec3 labTangent(vec3 v,vec3 n){return normalize(v-n*dot(v,n)+vec3(1.e-10));}
`
const finish=`
  float familyId=labKind.x, seedA=labKind.y;
  bool timber=familyId<.5;
  bool mason=abs(familyId-1.)<.4;
  bool metal=familyId>1.5&&familyId<3.5;
  bool copper=abs(familyId-3.)<.4;
  bool clay=abs(familyId-5.)<.4;
  bool fabric=familyId>5.5;
  vec2 metres=labFace.xy;
  vec2 margin=vec2(10.);
  float foot=0., shelter=0.;
  float skyward=clamp(labLocal.w,0.,1.);
  #ifdef LAB_BOX
    margin=max(vec2(0.),.5*labFace.zw-abs(metres));
    float side=1.-abs(labLocal.w);
    foot=exp(-labLocal.y*3.75)*side*smoothstep(.65,1.8,labFace.w);
    shelter=exp(-labLocal.z*3.5)*side*smoothstep(.4,1.2,labFace.w);
  #elif !defined(LAB_ROOF)
    vec3 wp=vec3(metres.x,labLocal.x,metres.y);
    vec3 wn=normalize(cross(dFdx(wp),dFdy(wp)));
    skyward=max(wn.y,0.);
    if(abs(wn.y)<.68)metres=abs(wn.z)>abs(wn.x)?wp.xy:wp.zy;
  #endif
  vec2 offset=vec2(seedA*3.06,seedA*7.17);
  vec2 axisUV=timber&&labKind.z>.5?metres.yx:metres;
  if(mason&&skyward>.8&&labFace.w>labFace.z)axisUV=metres.yx;
  float layerID=timber?0.:mason?1.:metal?2.:3.;
  vec2 tileSize=timber?vec2(1.85,3.38):mason?vec2(5.8,5.6):metal?vec2(1.32):vec2(3.52);
  vec2 uvA=axisUV/tileSize+offset;
  vec3 surfaceA=texture(labData,vec3(uvA,layerID)).rgb;
  vec2 slopes=texture(labSlope,vec3(uvA,layerID)).rg*2.-1.;
  vec4 microA=texture2D(labDetail,metres*.83+offset);
  vec4 stains=texture2D(labDetail,metres*vec2(.234,.158)+offset);
  float runoff=smoothstep(.42,.87,stains.a+.32*(microA.r-.5));
  float edgeDist=min(margin.x,margin.y);
  float bevelWidth=metal?.009:mason?.028:.018;
  float bevel=1.-smoothstep(.0,bevelWidth,edgeDist);
  float edgeWear=1.-smoothstep(.0,2.7*bevelWidth,edgeDist);
  float chipNoise=microA.r+.69*(microA.g-.5)+.55*(.5-surfaceA.r);
  float chipped=smoothstep(.80,1.02,chipNoise+.29*edgeWear+.14*foot);
  float wet=clamp(.14+.26*skyward+.51*runoff+.29*foot-.19*shelter+.31*(stains.r-.5),0.,1.);
  float abrasion=clamp(chipped+.45*microA.b+.36*bevel,0.,1.);
  float cavity=clamp(surfaceA.b,0.,1.);
  float labOcclusion=clamp((.19+.81*cavity)*(1.-.46*foot)*(1.-.56*shelter),.16,1.);
  float feature=clamp((surfaceA.r-.50)*2.15,-.72,.96);
  float lightness=max(.19,1.+feature+(stains.r-.5)*.83+(microA.g-.5)*.25);
  vec3 pigment=diffuseColor.rgb;
  // Wet pigment darkens. Rough exposed fibres remain visible within a paint loss.
  if(timber){
    pigment=mix(pigment,vec3(.147,.071,.029),chipped*.84);
    pigment*=1.+.27*edgeWear;
  }else if(metal){
    float oxide=smoothstep(.54,.86,.53*stains.r+.36*microA.r+.40*runoff+.21*foot-.27*abrasion);
    pigment=mix(pigment,copper?vec3(.034,.108,.087):vec3(.104,.043,.018),oxide*.84);
    pigment=mix(pigment,copper?vec3(.67,.39,.119):vec3(.19,.205,.212),abrasion*.78);
    metalnessFactor=clamp((copper?.79:.66)-.62*oxide+.13*abrasion,.04,.95);
    lightness=mix(lightness,1.,.23);
  }else if(mason){
    pigment=mix(pigment*1.34,vec3(.052,.076,.057),foot*.64);
  }else if(fabric){
    float drape=metres.x*23.+stains.r*2.;
    float pleat=(.14*sin(drape)-.062*cos(2.*drape))*(1.-smoothstep(.15,1.2,fwidth(drape)));
    pigment*=1.28+pleat;
    slopes.x+=.21*cos(drape);
    lightness=mix(lightness,1.,.53);
  }
  if(!metal)metalnessFactor=clay?.038:.01;
  float rough=timber?.53:mason?.79:metal?(copper?.40:.49):clay?.52:fabric?.81:.74;
  roughnessFactor=clamp(rough+.56*(surfaceA.g-.5)+.14*(microA.r-.5)+.26*chipped
     -(fabric?.09:.27)*wet-(metal?.14*abrasion:0.),metal?.155:.21,.95);
  diffuseColor.rgb=pigment*lightness*(.85+.31*seedA)*(1.-.34*wet)*(1.-.43*foot)*(1.-.38*shelter)*(.57+.43*cavity);
  vec3 dxLab=dFdx(-vViewPosition),dyLab=dFdy(-vViewPosition);
  vec2 uxLab=dFdx(uvA),uyLab=dFdy(uvA);
  vec3 txLab=cross(dyLab,normal),tyLab=cross(normal,dxLab);
  vec3 tu=txLab*uxLab.x+tyLab*uyLab.x,tv=txLab*uxLab.y+tyLab*uyLab.y;
  float detLab=dot(dxLab,txLab);
  float edgeHeight=-bevelWidth*.30*bevel*bevel-(metal?.00042:.00125)*chipped;
  vec3 gradient=(txLab*dFdx(edgeHeight)+tyLab*dFdy(edgeHeight))*sign(detLab)/max(abs(detLab),1.e-9);
  gradient*=min(1.,.56/max(length(gradient),.00001));
  float strength=timber?.72:mason?1.02:metal?.58:.62;
  vec3 fibre=(labTangent(tu,normal)*slopes.x+labTangent(tv,normal)*slopes.y)*sign(detLab);
  float fade=1.-smoothstep(42.,118.,length(vViewPosition));
  normal=normalize(normal+fade*(fibre*strength-gradient));
`

// Screen-printed paper in the brass housings. Size test excludes the shared
// lane-marker batch. Derivative filtering prevents the fine ribs shimmering.
function lantern(m:T.MeshBasicMaterial){
  const detail=maps!.detail
  m.customProgramCacheKey=()=>'rail-paper-v1'
  m.onBeforeCompile=shader=>{
    shader.uniforms.paperAge={value:detail}
    shader.vertexShader='varying vec3 vPaper;\n'+shader.vertexShader.replace('#include <begin_vertex>',`
      #include <begin_vertex>
      vPaper=vec3(uv,1.-step(.003,abs(length(instanceMatrix[1].xyz)-.46)));
    `)
    shader.fragmentShader='varying vec3 vPaper;uniform sampler2D paperAge;\n'+shader.fragmentShader.replace('#include <color_fragment>',`
      #include <color_fragment>
      vec2 p=vPaper.xy;
      vec2 d=min(p,1.-p);
      vec2 aa=clamp(fwidth(p),.001,.08);
      vec2 frame=smoothstep(vec2(.043,.056)-aa,vec2(.043,.056)+aa,d);
      vec4 fibre=texture2D(paperAge,p*.62);
      float falloff=exp(-dot(p-.5,p-.5)*4.8);
      float band=1.-smoothstep(.006,.006+aa.y,abs(d.y-.119));
      float rib=1.-smoothstep(.007,.007+aa.x,abs(d.x-.139));
      float pattern=1.-.66*max(band,rib)*(1.-smoothstep(.016,.052,max(aa.x,aa.y)));
      vec3 paper=mix(vec3(.027,.021,.014),vec3(1.,.84,.51)*pattern*
        (.11+1.21*falloff)*(.58+.42*fibre.r+.41*fibre.g),frame.x*frame.y);
      diffuseColor.rgb*=mix(vec3(1.),paper,vPaper.z);
    `)
  }
}

// Vary the light behind each paper section. Preserve the existing lattice,
// and keep bright lettering and physical lamp meshes out of the wear pass.
function screens(m:T.MeshBasicMaterial){
  const detail=maps!.detail
  const previous=m.onBeforeCompile,key=m.customProgramCacheKey()
  m.customProgramCacheKey=()=>key+'|paper-v2'
  m.onBeforeCompile=function(shader,renderer){
    previous.call(this,shader,renderer)
    shader.uniforms.labDetail={value:detail}
    shader.vertexShader='varying float screenPhase;\n'+shader.vertexShader.replace('#include <begin_vertex>',`
      #include <begin_vertex>
      screenPhase=fract(sin(dot(instanceMatrix[3].xz,vec2(13.61,4.22)))*457.42);
    `)
    shader.fragmentShader='varying float screenPhase; uniform sampler2D labDetail;\n'+shader.fragmentShader.replace('#include <map_fragment>',`
      #include <map_fragment>
      vec2 localPaper=vMapUv;
      vec4 grain=texture2D(labDetail,localPaper*vec2(2.8,.8)+screenPhase);
      float bay=fract(31.41*sin(screenPhase+floor(localPaper.x*8.)*2.11));
      float rim=4.*localPaper.y*(1.-localPaper.y);
      float glow=.24+.92*rim*(.50+.73*bay);
      diffuseColor.rgb*=glow*(.70+.46*grain.r+.16*grain.g);
    `)
  }
  m.needsUpdate=true
}

