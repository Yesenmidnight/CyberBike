import * as T from 'three'

// Exact half-open triangle ranges in the decoded Gate 3 monument, verified by
// review/wing-check.mjs against 04 | Cantilever · -1 and · 1 in the master.
// The interval between them contains a separate watchtower and must survive.
const ranges=[[2232,8068],[11580,17416]] as const
const hidden=new WeakMap<T.Mesh,{full:T.BufferGeometry,trimmed:T.BufferGeometry}>()

function isVerifiedMonument(g:T.BufferGeometry) {
  const pos=g.getAttribute('position'), color=g.getAttribute('color'), index=g.index
  if(!pos || !color || !index || g.groups.length ||
      !(pos.array instanceof Float32Array) || pos.array.length!==336558*3 ||
      !(color.array instanceof Uint8Array) || color.array.length!==336558*4 ||
      !(index.array instanceof Uint32Array) || index.count!==220816*3)return false
  // Fail closed if the district is repacked or the decoder changes face order.
  const words=new Uint32Array(pos.array.buffer,pos.array.byteOffset,pos.array.length)
  let h=2166136261
  for(const array of [words,index.array,color.array]) {
    for(let i=0;i<array.length;i++)h=Math.imul(h^array[i],16777619)
  }
  return (h>>>0)===3577011238
}

/** Call with false only for a ready, complete pair of AV2 wings. If this
 * returns false, keep the original monument and suppress the replacement. */
export function setOriginalWings(monument:T.Mesh,visible:boolean):boolean {
  const state=hidden.get(monument)
  if(state) {
    if(monument.geometry!==state.trimmed)return false
    if(visible) {
      monument.geometry=state.full
      state.trimmed.dispose()
      hidden.delete(monument)
    }
    return true
  }
  if(visible)return true
  const full=monument.geometry
  if(!isVerifiedMonument(full))return false
  const src=full.index!.array
  // Keep all source attributes untouched, including quantized normals and
  // the palette ID in COLOR_0.a. One compact index buffer keeps a single draw.
  const out=new Uint32Array(src.length-11672*3)
  let cursor=0,offset=0
  for(const [first,end] of ranges) {
    out.set(src.subarray(cursor,first*3),offset)
    offset+=first*3-cursor
    cursor=end*3
  }
  out.set(src.subarray(cursor),offset)
  const trimmed=full.clone()
  trimmed.setIndex(new T.BufferAttribute(out,1))
  trimmed.setDrawRange(0,out.length)
  hidden.set(monument,{full,trimmed})
  monument.geometry=trimmed
  return true
}

