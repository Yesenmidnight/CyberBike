import * as T from 'three'

/** Keep the standing model's exact UVs, PBR suit and topology. Bind it to
 * the 36-joint action rig using the authored native vertex correspondences
 * exported by bind_rivals.py. Both sources are private to this visit. */
export function bindSuit(character:T.Object3D, source:T.Mesh, bytes:ArrayBuffer, height:number) {
  let body:T.SkinnedMesh|undefined
  character.traverse(node=>{if(node instanceof T.SkinnedMesh) body=node})
  if (!body || body.skeleton.bones.length!==36) throw Error('需要 36 骨动作系统')
  const geo=source.geometry, mat=source.material
  if (!(mat instanceof T.MeshStandardMaterial)) throw Error('缺少角色材质')
  const [magic,count,faces,cuts]=new Uint32Array(bytes,0,4)
  if (magic!==0x31545341 || !geo.index || count!==geo.attributes.position.count ||
    faces*3!==geo.index.count || bytes.byteLength!==16+count*30+cuts*2) throw Error('车手蒙皮索引不匹配')
  const indexes=new Uint8Array(bytes,16,count*4)
  const weights=new Uint16Array(bytes,16+count*4,count*4)
  geo.setAttribute('skinIndex',new T.BufferAttribute(indexes,4))
  geo.setAttribute('skinWeight',new T.BufferAttribute(weights,4,true))
  const base=geo.attributes.position, scale=height/1.78
  const decode=(offset:number)=>{
    const shift=new Int16Array(bytes,16+count*offset,count*3)
    const p=new Float32Array(shift.length)
    for(let i=0;i<count;i++) for(let k=0;k<3;k++)
      p[i*3+k]=base.getComponent(i,k)+shift[i*3+k]*.0001
    return new T.BufferAttribute(p,3)
  }
  const normal=(offset:number)=>new T.BufferAttribute(new Int8Array(bytes,16+count*offset,count*3),3,true)
  geo.setAttribute('seatPosition',decode(18))
  geo.setAttribute('seatNormal',normal(27))
  geo.setAttribute('position',decode(12))
  geo.setAttribute('normal',normal(24))
  if(cuts) {
    // A handful of scan triangles on R3 and R4 connect a fingertip to
    // the thigh. Omit just those faces while the limbs move independently.
    const skip=new Set(new Uint16Array(bytes,16+count*30,cuts))
    const triangles=geo.index.array.filter((_,i)=>!skip.has(Math.floor(i/3)))
    geo.setIndex(new T.BufferAttribute(triangles,1))
  }
  geo.computeBoundingSphere()
  geo.computeBoundingBox()
  // Correct to the solved seating surface *after* skinning. Both endpoints
  // share the same original Studio vertex IDs. No overlapping rider meshes.
  const seat={value:0}
  mat.customProgramCacheKey=()=> 'astra-roam-seat-v1'
  mat.onBeforeCompile=shader=>{
    shader.uniforms.seatBlend=seat
    shader.vertexShader='attribute vec3 seatPosition,seatNormal; uniform float seatBlend;\n'+shader.vertexShader
      .replace('#include <skinning_vertex>', '#include <skinning_vertex>\ntransformed=mix(transformed,seatPosition,seatBlend);')
      .replace('#include <skinnormal_vertex>', '#include <skinnormal_vertex>\nobjectNormal=mix(objectNormal,seatNormal,seatBlend);')
  }
  // Swap instead of sharing ownership. Both trees will be disposed together.
  source.geometry=body.geometry
  source.material=body.material
  body.geometry=geo
  body.material=mat
  body.frustumCulled=false
  body.name=mat.name
  character.scale.setScalar(scale)
  const blend=(status:string,phase:number)=>{
    const u=status==='mount'?phase:status==='dismount'?1-phase:0
    seat.value=T.MathUtils.smoothstep(u,.64,.985)
  }
  return {blend,scale,count,material:mat.name,intensity:mat.emissiveIntensity}
}
