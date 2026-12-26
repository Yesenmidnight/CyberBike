import { LoadingManager } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js'
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js'

// Vite rewrites these to local hashed assets in dist. A dedicated manager
// resolves only the decoder requests, leaving manifest and texture URLs alone.
const local:Record<string,string> = {
  'draco_wasm_wrapper.js':new URL('../review/node_modules/three/examples/jsm/libs/draco/gltf/draco_wasm_wrapper.js',import.meta.url).href,
  'draco_decoder.wasm':new URL('../review/node_modules/three/examples/jsm/libs/draco/gltf/draco_decoder.wasm',import.meta.url).href,
  'draco_decoder.js':new URL('../review/node_modules/three/examples/jsm/libs/draco/gltf/draco_decoder.js',import.meta.url).href
}
const manager = new LoadingManager().setURLModifier(path=>local[path] || path)
const draco = new DRACOLoader(manager).setWorkerLimit(2)

export function makeGLTFLoader() {
  return new GLTFLoader().setDRACOLoader(draco).setMeshoptDecoder(MeshoptDecoder)
}
