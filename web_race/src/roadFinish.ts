import * as T from 'three'
import { getWeather } from './surfaces'

// Adapted from material_lab/roadFinish.ts and stone.py. The two WebPs are
// linear data. The shared runoff / grain texture belongs to surfaces.ts.
export async function loadStone(length: number) {
  const loader = new T.TextureLoader()
  const [bed, relief, detail] = await Promise.all([
    loader.loadAsync(new URL('./stone/stone-bed.webp', import.meta.url).href),
    loader.loadAsync(new URL('./stone/stone-normal.webp', import.meta.url).href),
    getWeather()
  ])
  for (const texture of [bed, relief]) {
    texture.colorSpace = T.NoColorSpace
    texture.wrapS = texture.wrapT = T.RepeatWrapping
    texture.anisotropy = 8
    texture.needsUpdate = true
  }
  return {
    stoneBed: { value: bed },
    stoneRelief: { value: relief },
    stoneDetail: { value: detail },
    // 8 staggered columns of 64 cm, 16 courses of 40 cm; 330 repeats close the lap.
    stoneScale: { value: new T.Vector2(1 / 5.12, 330 / length) },
    stoneBase: { value: new T.Color(0x080c12) }
  }
}

export const stoneUniforms = `
  uniform sampler2D stoneBed, stoneRelief, stoneDetail;
  uniform vec2 stoneScale;
  uniform vec3 stoneBase;
  uniform float publishedStone;
  varying vec2 stoneMargin;
`

// cyber_web/publish.cjs bakes the same 8×16 stone bed into all three PBR
// channels, including joint occlusion and the wet/dry normal strength.
// Keep only independent weather detail here. Three's map_fragment has
// already decoded the official albedo; leave diffuseColor untouched.
export const bakedSurface = `
  vec2 quarryUV=roadUV*stoneScale;
  vec4 runoff=texture2D(stoneDetail,roadPoint.xz*.071+roadPoint.y*vec2(.031,.041));
  vec2 chipsXY=texture2D(stoneDetail,quarryUV*vec2(4.,5.)).rg-.5;
  float kerb=max(0.,min(stoneMargin.x,stoneMargin.y));
  float shoulder=exp(-kerb*2.7);
  float groove=0.;
  float rainLoad=.21*(runoff.r-.5)+.064*(runoff.a-.5)+.045*shoulder;
  roughnessFactor=clamp(roughnessFactor-rainLoad+.036*chipsXY.y,.06,.78);
  float film=(.78-roughnessFactor)/.72;
`

export const bakedNormal = `
  vec3 nativeNormal=texture2D(normalMap,vNormalMapUv).xyz*2.-1.;
  vec2 stoneSlope=nativeNormal.xy/max(.24,nativeNormal.z)+chipsXY*mix(.14,.064,film);
  normal=normalize(tbn*vec3(stoneSlope,1.));
`

// Use the raw manifest roughness only once, to influence the water mask.
// Nesting contrast curves on the same mask turns whole stone faces into mirrors.
export const stoneSurface = `
  vec2 quarryUV=roadUV*stoneScale;
  vec3 bed=texture2D(stoneBed,quarryUV).rgb;
  vec4 runoff=texture2D(stoneDetail,roadPoint.xz*.071+roadPoint.y*vec2(.031,.041));
  vec2 chipsXY=texture2D(stoneDetail,quarryUV*vec2(4.,5.)).rg-.5;
  float kerb=max(0.,min(stoneMargin.x,stoneMargin.y));
  float groove=1.-smoothstep(.03,.96,bed.g);
  float shoulder=exp(-kerb*2.7);
  float wetness=bed.b+.63*(runoff.r-.5)+.14*(runoff.a-.5)
                +.063*chipsXY.y+.066*shoulder-.063*groove;
  float film=smoothstep(.335,.782,wetness);
  film=mix(film,clamp((.78-roughnessFactor)/.72,0.,1.),.16*publishedStone);
  float flecks=chipsXY.y*.095+(bed.r-.48)*.18;
  roughnessFactor=clamp(mix(.78,.06,film)+flecks+.12*groove,.06,.78);

  // Keep the race's deep slate base. Mineral and wear modulate reflectance;
  // only incident light can reveal them.
  float mineral=clamp(bed.r+.18*chipsXY.y+.1*(runoff.r-.5),0.,1.);
  vec3 dryFace=stoneBase*mix(vec3(.59,.56,.49),vec3(2.31,2.07,1.82),mineral);
  vec3 wetFace=stoneBase*mix(vec3(.30,.33,.37),vec3(1.03,1.12,1.23),mineral);
  vec3 dressed=mix(dryFace,wetFace,film)*(1.-.46*groove);
  vec3 mapped=clamp(diffuseColor.rgb,dressed*.45,dressed*1.95);
  diffuseColor.rgb=mix(dressed,mapped,.30*publishedStone);
`

export const stoneNormal = `
  vec2 nativeSlope=texture2D(normalMap,vNormalMapUv).xy*2.-1.;
  vec2 nearSlope=texture2D(stoneRelief,quarryUV).xy*2.-1.;
  vec2 stoneSlope=nearSlope*mix(1.22,.35,film)+chipsXY*mix(.14,.064,film);
  stoneSlope+=publishedStone*.12*nativeSlope;
  normal=normalize(tbn*vec3(stoneSlope,1.));
`

export const stoneMirror = `
  // The sky is present in the PMREM already. Trade some of its specular
  // contribution for the local reflection instead of lighting the water twice.
  float viewFade=mask*reflectGain*(1.-smoothstep(50.,145.,dist));
  viewFade*=1.-smoothstep(.35,2.5,abs(dot(dv,cross(across,tangent))));
  float mirrorWeight=mix(.025,.39,film*film)*(.22+1.27*fres*fres)*viewFade;
  outgoingLight-=reflectedLight.indirectSpecular*(.61*film*viewFade);
  outgoingLight+=min(image,vec3(6.))*mirrorWeight;
`

export const stoneContact = `
  float aoStone=(1.-.48*groove)*(1.-.47*shoulder)*(1.-.33*exp(-kerb*12.));
  #if NUM_SPOT_LIGHTS > 0
    float beamHit=smoothstep(1.,18.,max(beam.color.r,beam.color.g)*incidence);
    aoStone*=1.-.44*beamHit;
  #endif
  // Constrain both contact patches to the wheel's bridge, even at crossings.
  if(dot(dv,dv)<16.){
    vec3 wheelPath=frontPatch-tyre;
    float wheelbase=max(.1,length(wheelPath));
    vec3 axis=wheelPath/wheelbase;
    vec2 footprint=vec2(dot(dv,cross(axis,cross(across,tangent))),dot(dv,axis));
    vec2 chassis=(footprint-vec2(.0,wheelbase*.5))*vec2(2.52,.89);
    vec2 patchDist=vec2(footprint.x*7.4,min(abs(footprint.y),abs(footprint.y-wheelbase))*4.55);
    aoStone*=(1.-.72*exp(-dot(chassis,chassis)))*(1.-.89*exp(-dot(patchDist,patchDist)));
  }
  outgoingLight*=aoStone;
`
