const modules = new URL('./review/node_modules/three/', import.meta.url).pathname
  .replace(/^\/([A-Za-z]:)/, '$1')
const network = { host:'127.0.0.1', strictPort:true }
export default ({mode}:{mode:string})=>({
  define:{__COMPACT__:JSON.stringify(mode==='compact')},
  base:'./',
  cacheDir:'review/.vite',
  resolve: { dedupe:['three'], alias:[
    { find:'three/addons', replacement: modules+'examples/jsm' },
    { find:'three', replacement: modules+'build/three.module.js' }
  ]},
  // Keep the public file index live, but never reload a lap on asset publication.
  server: {...network, port:18770, hmr:false, watch:{ ignored:['**/review/**','**/blue_hour/**'] }},
  preview: {...network, port:18771},
  build: {
    target:'es2022', assetsDir:'engine', chunkSizeWarningLimit:650,
    rollupOptions:{output:{manualChunks(id:string){
      if(id.includes('/three/build/')) return 'three'
      if(id.includes('/three/examples/')) return 'addons'
    }}}
  }
})
