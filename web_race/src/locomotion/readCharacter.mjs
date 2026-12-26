// Shared test decoder for the published asset. No texture or UI dependencies.
import {createHash} from 'node:crypto'
import assert from 'node:assert/strict'
import {MeshoptDecoder} from '../../review/node_modules/three/examples/jsm/libs/meshopt_decoder.module.js'

export async function publishedCharacter(T,bytes,manifest) {
  const file = bytes('character/P1_locomotion.glb')
  assert.equal(createHash('sha256').update(file).digest('hex'),manifest.sha256)
  const end = file.readUInt32LE(12)+20
  const doc = JSON.parse(file.subarray(20,end))
  const scene = new T.Group()
  const nodes = doc.nodes.map(node=>{
    const bone = new T.Bone()
    bone.name = node.name
    if (node.translation) bone.position.fromArray(node.translation)
    if (node.rotation) bone.quaternion.fromArray(node.rotation)
    if (node.scale) bone.scale.fromArray(node.scale)
    return bone
  })
  doc.nodes.forEach((node,i)=>node.children?.forEach(j=>nodes[i].add(nodes[j])))
  doc.scenes[doc.scene ?? 0].nodes.forEach(i=>scene.add(nodes[i]))
  function floats(id) {
    const a = doc.accessors[id], view = doc.bufferViews[a.bufferView]
    assert.equal(a.componentType,5126)
    assert(!view.extensions?.EXT_meshopt_compression && !view.byteStride)
    const ofs = file.byteOffset+end+8+(a.byteOffset ?? 0)+(view.byteOffset ?? 0)
    return new Float32Array(file.buffer,ofs,a.count*({SCALAR:1,VEC3:3,VEC4:4,MAT4:16}[a.type]))
  }
  await MeshoptDecoder.ready
  const geometry = new T.BufferGeometry()
  const attrs = doc.meshes[0].primitives[0].attributes
  for (const [attr,kind,ArrayType,n] of [['POSITION','position',Float32Array,3],
    ['JOINTS_0','skinIndex',Uint8Array,4],['WEIGHTS_0','skinWeight',Uint16Array,4]]) {
    const acc = doc.accessors[attrs[attr]]
    const compressed = doc.bufferViews[acc.bufferView].extensions.EXT_meshopt_compression
    const ofs = end+8+compressed.byteOffset, dst = new ArrayType(acc.count*n)
    MeshoptDecoder.decodeGltfBuffer(new Uint8Array(dst.buffer),acc.count,compressed.byteStride,
      file.subarray(ofs,ofs+compressed.byteLength),compressed.mode,compressed.filter)
    geometry.setAttribute(kind,new T.BufferAttribute(dst,n,!!acc.normalized))
  }
  const skin = doc.skins[0], ibm = floats(skin.inverseBindMatrices)
  const skel = new T.Skeleton(skin.joints.map(id=>nodes[id]),skin.joints.map((_,i)=>
    new T.Matrix4().fromArray(ibm,i*16)))
  const mesh = new T.SkinnedMesh(geometry,new T.MeshPhysicalMaterial())
  mesh.bind(skel,new T.Matrix4())
  scene.add(mesh)
  const animations = doc.animations.map(clip=>{
    const tracks = clip.channels.map(({sampler,target})=>{
      const s = clip.samplers[sampler]
      assert(!s.interpolation || s.interpolation === 'LINEAR')
      const key = {translation:'position',rotation:'quaternion',scale:'scale'}[target.path]
      const C = target.path === 'rotation' ? T.QuaternionKeyframeTrack : T.VectorKeyframeTrack
      return new C(nodes[target.node].name+'.'+key,floats(s.input),floats(s.output))
    })
    return new T.AnimationClip(clip.name,-1,tracks)
  })
  return {scene,animations,mesh}
}
