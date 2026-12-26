import * as T from 'three'
import lights from './district/lights.json'
import fixturesV3 from './fixturesV3.json'

// Global exposure of architectural fixtures only. Set to zero for an A/B check.
export const PRACTICAL_GAIN = 0.072
const gain = {value:PRACTICAL_GAIN}
export const V3_PRACTICAL_GAIN = 0.042
const gainV3 = {value:V3_PRACTICAL_GAIN}
const installed = new WeakSet<T.MeshStandardMaterial>()

// Tile headers and short lists of actual lamp records, not sampled illumination.
// Each list includes every sphere touching that XZ tile. Lights fade completely
// to zero inside the sphere, so crossing a tile edge never switches a light.
const WIDTH=1024, COLS=96, ROWS=112, STEP=6, X0=-126, Z0=-552
function buildTable(fixtures:number[][]) {
  const tiles=Array.from({length:COLS*ROWS},()=>[] as number[])
  for(const [x,y,z,power,r,g,b,radius,dx,dy,dz,kind] of fixtures) {
    const range=Math.min(105,3.4+Math.sqrt(power)*.52)
    const soft=Math.max(1.85,radius*radius,power*.005)
    const record=[x,y,z,1/(range*range),r*power,g*power,b*power,soft,dx,dy,dz,kind]
    const firstX=Math.max(0,Math.floor((x-range-X0)/STEP))
    const firstZ=Math.max(0,Math.floor((z-range-Z0)/STEP))
    for(let j=firstZ;j<ROWS&&Z0+j*STEP<=z+range;j++) {
      for(let i=firstX;i<COLS&&X0+i*STEP<=x+range;i++) {
        const ex=Math.max(0,Math.abs(X0+(i+.5)*STEP-x)-STEP*.5)
        const ez=Math.max(0,Math.abs(Z0+(j+.5)*STEP-z)-STEP*.5)
        if(ex*ex+ez*ez<=range*range) tiles[j*COLS+i].push(...record)
      }
    }
  }
  const total=tiles.reduce((n,t)=>n+t.length/4,tiles.length)
  const height=Math.ceil(total/WIDTH)
  const data=new Float32Array(WIDTH*height*4)
  let index=tiles.length
  tiles.forEach((records,i)=>{
    data[i*4]=index
    data[i*4+1]=records.length/12
    data.set(records,index*4)
    index+=records.length/4
  })
  const texture=new T.DataTexture(data,WIDTH,height,T.RGBAFormat,T.FloatType)
  texture.name='长安灯具 · 分区索引'
  texture.minFilter=texture.magFilter=T.NearestFilter
  texture.generateMipmaps=false
  texture.needsUpdate=true
  return {value:texture}
}
let table:ReturnType<typeof buildTable> | undefined
let tableV3:ReturnType<typeof buildTable> | undefined
const declarations=`
uniform highp sampler2D fixtureTable;
uniform float fixtureGain;
vec4 readFixture(int address) {
  return texelFetch(fixtureTable, ivec2(address % ${WIDTH}, address / ${WIDTH}), 0);
}
`
const direct=`
{
  ivec2 tile=ivec2(floor((cityPos.xz-vec2(${X0}.,${Z0}.))/${STEP}.));
  float fade=1.-smoothstep(105.,235.,length(vViewPosition));
  if(fade>0. && tile.x>=0 && tile.y>=0 && tile.x<${COLS} && tile.y<${ROWS}) {
    ivec2 span=ivec2(readFixture(tile.y*${COLS}+tile.x).xy);
    for(int k=0;k<span.y;k++){
      int entry=span.x+3*k;
      vec4 lamp=readFixture(entry);
      vec3 ray=lamp.xyz-cityPos;
      float dd=dot(ray,ray);
      float edge=1.-dd*lamp.w;
      if(edge<=0.)continue;
      vec3 dir=ray*inversesqrt(max(dd,.0001));
      directLight.direction=mat3(viewMatrix)*dir;
      if(dot(geometryNormal,directLight.direction)<=0.)continue;
      vec4 axis=readFixture(entry+2);
      float facing=dot(-dir,axis.xyz);
      float cone=axis.w<.5?1.:axis.w<1.5?max(0.,facing):smoothstep(.68,.91,facing);
      if(cone<=0.)continue;
      vec4 flux=readFixture(entry+1);
      directLight.color=flux.rgb*(fixtureGain*fade*edge*edge*cone/(dd+flux.w));
      directLight.visible=true;
      RE_Direct(directLight,geometryPosition,geometryNormal,geometryViewDir,
        geometryClearcoatNormal,material,reflectedLight);
    }
  }
}
`

/** Call after the district's palette shader registers its world-space cityPos. */
export function installPracticals(mat:T.MeshStandardMaterial):void {
  install(mat,false)
}

/** V3 glTFs have ordinary and instanced meshes. Undo the camera's rigid view
 * transform on the final position, after all per-instance transforms. */
export function installV3Lights(mat:T.MeshStandardMaterial):void {
  install(mat,true)
}
function install(mat:T.MeshStandardMaterial,v3:boolean):void {
  if(mat.transparent || installed.has(mat))return
  installed.add(mat)
  const compile=mat.onBeforeCompile
  const previousKey=mat.customProgramCacheKey()
  mat.customProgramCacheKey=()=>previousKey+(v3?'|v3-fixtures-v1':'|district-fixtures-v1')
  mat.onBeforeCompile=function(shader,renderer){
    compile.call(this,shader,renderer)
    shader.uniforms.fixtureTable=v3?(tableV3??=buildTable(fixturesV3)):(table??=buildTable(lights))
    shader.uniforms.fixtureGain=v3?gainV3:gain
    const hook='#include <lights_fragment_end>'
    const injection=v3?'{ vec3 cityPos=cameraPosition-vViewPosition*mat3(viewMatrix);\n'+direct+'}\n':direct
    shader.fragmentShader=declarations+shader.fragmentShader.replace(hook,hook+'\n'+injection)
  }
  mat.needsUpdate=true
}

