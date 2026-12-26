import * as T from 'three'

// Adapted from material_lab/vehicle.ts. Rebuild the attributes from the
// loaded GLB, never from the trial geometry or an old vertex ordering.
const finished = new WeakSet<T.Material>()
const cooked = new WeakSet<T.Object3D>()
const moving = new Set(['FrontWheel_Pivot','RearWheel_Pivot','FrontFork_Pivot','Rider_Head_Pivot'])
const query = new URLSearchParams(typeof location==='undefined' ? '' : location.search)
const enabled = query.get('finish')!=='0' && query.get('bike')!=='0'
const probes: [number, number, number, number][] = []
for (let i=-1; i<=1; i++) for (let j=-1; j<=1; j++) for (let k=-1; k<=1; k++) {
  const len = Math.hypot(i,j,k)
  if (len) probes.push([i,j,k,1/len])
}

function measure(parts:T.Mesh[], origin:T.Object3D) {
  const inv = origin.matrixWorld.clone().invert()
  const p = new T.Vector3(), n = new T.Vector3()
  const bounds = new T.Box3()
  const entries = parts.map(part=>{
    const geo = part.geometry as T.BufferGeometry
    const m = inv.clone().multiply(part.matrixWorld)
    const pos = geo.getAttribute('position'), norm = geo.getAttribute('normal')
    const count = pos.count
    const xyz = new Float32Array(3*count)
    for(let i=0;i<count;i++) {
      p.fromBufferAttribute(pos,i).applyMatrix4(m)
      p.toArray(xyz,3*i)
      bounds.expandByPoint(p)
    }
    return {geo,xyz,pos,norm,count,rotation:new T.Matrix3().getNormalMatrix(m)}
  })
  // Local occupancy from actual surface samples. Bounded to ~2 MB per group.
  const cell = Math.max(.027,bounds.getSize(p).length()/116)
  const size = bounds.getSize(p).divideScalar(cell).ceil().addScalar(9)
  const sx=size.x, sz=sx*size.y, start=bounds.min
  const cells = new Uint8Array(sz*size.z)
  const key = (x:number,y:number,z:number) =>
    4+Math.floor((x-start.x)/cell)+sx*(4+Math.floor((y-start.y)/cell))+sz*(4+Math.floor((z-start.z)/cell))
  function stamp(x:number,y:number,z:number) { cells[key(x,y,z)]=1 }
  for (const {geo,xyz,norm,pos,count} of entries) {
    const edge=new Float32Array(count), degree=new Uint16Array(count)
    // Signed one-ring bend distinguishes outer ridges from recessed joints.
    function bend(i:number,j:number) {
      const x=pos.getX(i)-pos.getX(j), y=pos.getY(i)-pos.getY(j), z=pos.getZ(i)-pos.getZ(j)
      const d=Math.sqrt(x*x+y*y+z*z+1e-12)
      edge[i]+=(x*norm.getX(i)+y*norm.getY(i)+z*norm.getZ(i))/d
      edge[j]-=(x*norm.getX(j)+y*norm.getY(j)+z*norm.getZ(j))/d
      degree[i]++;degree[j]++
    }
    for(let i=0;i<xyz.length;i+=3) stamp(xyz[i],xyz[i+1],xyz[i+2])
    const idx=geo.index, len=idx?.count??count
    for(let i=0;i+2<len;i+=3) {
      const a=idx?idx.getX(i):i, b=idx?idx.getX(i+1):i+1, c=idx?idx.getX(i+2):i+2
      bend(a,b);bend(b,c);bend(c,a)
      stamp((xyz[3*a]+xyz[3*b]+xyz[3*c])/3,(xyz[3*a+1]+xyz[3*b+1]+xyz[3*c+1])/3,
            (xyz[3*a+2]+xyz[3*b+2]+xyz[3*c+2])/3)
    }
    const attr = new T.BufferAttribute(new Float32Array(count*2),2)
    for(let i=0;i<count;i++) attr.setY(i,T.MathUtils.clamp(4*edge[i]/(degree[i]||1),-1,1))
    geo.setAttribute('vFinishData',attr)
  }
  for(const {geo,xyz,norm,count,rotation} of entries) {
    const attr=geo.getAttribute('vFinishData')
    for(let i=0;i<count;i++) {
      n.fromBufferAttribute(norm,i).applyNormalMatrix(rotation)
      const at=key(xyz[3*i],xyz[3*i+1],xyz[3*i+2])
      let total=0, hits=0
      for(let j=0;j<probes.length;j++) {
        const q=probes[j]
        const w=(q[0]*n.x+q[1]*n.y+q[2]*n.z)*q[3]-.26
        if(w<=0) continue
        const offset=q[0]+sx*q[1]+sz*q[2]
        hits+=w*Math.max(cells[at+2*offset],.55*cells[at+3*offset])
        total+=w
      }
      attr.setX(i,Math.min(1,hits/(total||1)*1.55))
    }
  }
}

function finish(mat:T.MeshStandardMaterial, detail:T.Texture, onRider:boolean) {
  if (finished.has(mat)) return
  const name=mat.name.toLowerCase()
  if(mat.transparent || mat.opacity<1 || mat.alphaTest>0 ||
     /(?:^|[_ .-])(?:face|skin|eyes?|iris|lashes|brows?|lips?|tongue|teeth|hair|cornea)(?:$|[_ .-])|皮肤|面部|人脸/.test(name) ||
     (mat instanceof T.MeshPhysicalMaterial&&mat.clearcoatMap&&mat.userData.astraPbrBaked===true) ||
     /visor|obsidian|canopy|lens|glass|seal_cyan|magnetic_cyan|energy|lamp|brake|scarlet|amber|arc\b/.test(name) ||
     (!mat.emissiveMap && mat.emissiveIntensity>0 && mat.emissive.getHex()!==0)) return
  finished.add(mat)
  const soft=/rubber|tread|tyre|tire|leather|fabric/.test(name)
  const textile=/carbon|woven|weave/.test(name)
  const rider=/p1_.*_paint/.test(name)
  const helmet=rider&&/head/.test(name)
  const paint=/^paint$|shell|vermillion|oxide|basalt|lacquer/.test(name)
  const alloy=/iron|gold|bronze|piston|metal|vanes|inlay|alloy/.test(name)
  const leather=soft&&(onRider||/leather/.test(name))
  const mapped=!!mat.roughnessMap
  const baked=mat.userData.astraPbrBaked===true

  // Add a bias to the G channel after map sampling. A scalar adjustment
  // alone cannot recover roughness when most texels are nearly black.
  const bias = helmet ? .19 : rider ? .29 : paint ? .105 : 0
  const gain = helmet ? .79 : rider ? .78 : paint ? .83 : 1
  const height = soft ? (leather ? .00073 : .00068) : textile ? .00038 :
    rider && !helmet ? .00049 : alloy ? .00051 : .00033
  const wear = soft ? .05 : textile ? .08 : alloy ? .52 : paint ? .32 : helmet ? .14 : .19
  const response = new T.Vector4(
    mapped&&!baked ? bias : 0, mapped&&!baked ? gain : 1, height, wear
  )
  const substrate = new T.Vector4(soft || textile ? 0 : .77, name==='paint' && mat.vertexColors ? 1 : 0, rider&&!helmet ? 1 : 0, baked ? 1 : 0)
  if(!mapped&&!baked) {
    if(soft) mat.roughness=leather ? .60 : .68
    else if(textile) mat.roughness=.44
    else if(alloy) mat.roughness=Math.max(mat.roughness,.315)
    else if(paint) mat.roughness=Math.max(mat.roughness,.31)
  }
  if(!mat.metalnessMap&&!baked) {
    if(soft) mat.metalness=0
    else if(textile) mat.metalness=.065
    else if(paint) mat.metalness=Math.min(mat.metalness,.105)
  }
  if(mat.normalMap && mapped&&!baked) mat.normalScale.multiplyScalar(1.27)
  if(!baked&&mat instanceof T.MeshPhysicalMaterial) {
    const limit=soft ? 0 : textile ? .075 : helmet ? .21 : rider ? .065 : paint ? .235 : .045
    mat.clearcoat=Math.min(mat.clearcoat,limit)
    mat.clearcoatRoughness=Math.max(mat.clearcoatRoughness,paint||helmet ? .225 : .34)
  }
  const previous=mat.onBeforeCompile
  const cache=mat.customProgramCacheKey()
  mat.customProgramCacheKey=()=>cache+'|vehicle-weather-v2'
  mat.onBeforeCompile=function(shader,renderer){
    previous.call(this,shader,renderer)
    shader.uniforms.finishMap={value:detail}
    shader.uniforms.finishResponse={value:response}
    shader.uniforms.finishSubstrate={value:substrate}
    shader.vertexShader = `
      attribute vec2 vFinishData;
      varying vec2 finishData;
      varying vec3 finishPoint, finishAxis;
    `+shader.vertexShader.replace('#include <begin_vertex>',`
      #include <begin_vertex>
      finishData=vFinishData;
      finishPoint=position;
      finishAxis=normal;
    `)
    shader.fragmentShader = `
      uniform sampler2D finishMap;
      uniform vec4 finishResponse;
      uniform vec4 finishSubstrate;
      varying vec2 finishData;
      varying vec3 finishPoint, finishAxis;
    `+shader.fragmentShader.replace('#include <normal_fragment_maps>',`
      #include <normal_fragment_maps>
      // Object space projection works on the unwrapped GLB and the UV-less fallback.
      vec3 axes=finishAxis*finishAxis;
      axes*=axes;
      axes/=max(dot(axes,vec3(1.)),1e-6);
      vec3 localM=finishPoint/0.64;
      vec4 relief=texture2D(finishMap,localM.zy)*axes.x
                 +texture2D(finishMap,localM.xz+vec2(.32,.51))*axes.y
                 +texture2D(finishMap,localM.xy+vec2(.69,.19))*axes.z;
      float pores=relief.g-.5, cloud=relief.r-.5;
      float crevice=clamp(finishData.x+.52*max(0.,-finishData.y),0.,1.);
      float ridge=smoothstep(.10,.72,finishData.y);
      float exposed=1.-crevice;
      // The fallback visor and lacquer share a vertex-coloured material.
      float lens=finishSubstrate.y*smoothstep(.005,.017,diffuseColor.b-diffuseColor.r);
      // In the P1 atlas, the black undersuit shares its slot with red plates.
      // Keep saturated paint and light inlays, soften only neutral dark areas.
      float underSuit=finishSubstrate.z*(1.-smoothstep(.005,.045,diffuseColor.r-max(diffuseColor.g,diffuseColor.b)))
        *(1.-smoothstep(.028,.128,max(diffuseColor.r,max(diffuseColor.g,diffuseColor.b))));
      float chips=ridge*smoothstep(.60,.92,relief.r+.41*pores);
      float scratches=relief.b*(.42+.58*ridge);
      float worn=min(1.,chips+scratches)*finishResponse.w*exposed*(1.-lens)*(1.-.86*underSuit);
      float wet=smoothstep(.54,.90,relief.a)*exposed;
      float patina=cloud*.16+pores*.18+crevice*.105-wet*.070;
      roughnessFactor=clamp(finishResponse.x+roughnessFactor*finishResponse.y+patina
                           +.11*scratches-.14*worn,.145,.92);
      roughnessFactor=mix(roughnessFactor,.17+.06*cloud,lens);
      roughnessFactor=mix(roughnessFactor,clamp(.615+patina,.45,.82),underSuit*.91*(1.-finishSubstrate.w));
      metalnessFactor*=1.-.96*underSuit;
      diffuseColor.rgb+=vec3(.009,.010,.012)*underSuit;
      diffuseColor.rgb*=max(.53,1.+.40*cloud+.30*pores-.19*crevice-.14*wet);
      diffuseColor.rgb=mix(diffuseColor.rgb,vec3(.38,.34,.28)+.23*diffuseColor.rgb,worn);
      metalnessFactor=mix(metalnessFactor,finishSubstrate.x,worn);
      // Differentiate the filtered relief per fragment. Screen gradients of
      // noisy height alone would repeat a specular highlight over a 2x2 quad.
      vec3 stepX=dFdx(localM)*.53,stepY=dFdy(localM)*.53;
      vec2 bumpXY=vec2(0.);
      for(int f=0;f<2;f++){
        vec3 stepM=(f==0)?stepX:stepY;
        vec3 l=localM-stepM,r=localM+stepM;
        vec4 a=texture2D(finishMap,l.zy)*axes.x
             +texture2D(finishMap,l.xz+vec2(.32,.51))*axes.y
             +texture2D(finishMap,l.xy+vec2(.69,.19))*axes.z;
        vec4 b=texture2D(finishMap,r.zy)*axes.x
             +texture2D(finishMap,r.xz+vec2(.32,.51))*axes.y
             +texture2D(finishMap,r.xy+vec2(.69,.19))*axes.z;
        bumpXY[f]=dot(b-a,vec4(.42,1.,-.21,0.))*finishResponse.z*(1.-.85*lens);
      }
      vec3 px=dFdx(-vViewPosition), py=dFdy(-vViewPosition);
      vec3 tx=cross(py,normal), ty=cross(normal,px);
      float den=dot(px,tx);
      vec3 slope=(tx*bumpXY.x+ty*bumpXY.y)*sign(den)/max(abs(den),1.e-10);
      slope*=min(1.,.17/max(length(slope),.001));
      normal=normalize(normal-slope);
      nonPerturbedNormal=normalize(nonPerturbedNormal-.45*slope);
    `).replace('#include <aomap_fragment>',`
      #include <aomap_fragment>
      reflectedLight.indirectDiffuse*=1.-.59*crevice;
      reflectedLight.indirectSpecular*=1.-.46*crevice;
      #ifdef USE_CLEARCOAT
        clearcoatSpecularIndirect*=1.-.46*crevice;
      #endif
    `)
  }
  mat.needsUpdate=true
}

export function finishVehicle(root:T.Object3D, detail?:T.Texture):void {
  if(!enabled || !detail || cooked.has(root)) return
  root.updateWorldMatrix(true,true)
  const groups=new Map<T.Object3D,T.Mesh[]>()
  const surfaces=new Map<T.MeshStandardMaterial,boolean>()
  const seen=new Set<T.BufferGeometry>()
  root.traverse(o=>{
    if(!(o instanceof T.Mesh) || !o.geometry.attributes.position || !o.geometry.attributes.normal) return
    // A singly skinned atlas has no rigid boundaries. Keep its native shading.
    if(o instanceof T.SkinnedMesh) return
    if(seen.has(o.geometry)) o.geometry=o.geometry.clone()
    seen.add(o.geometry)
    let origin=root, rider=false
    // Use the nearest independent pivot. The front wheel is a child of
    // the fork but must not retain the fork's occlusion while spinning.
    for(let parent:T.Object3D|null=o;parent && parent!==root;parent=parent.parent) {
      if(origin===root && moving.has(parent.name)) origin=parent
      if(parent.name==='Rider_Root') rider=true
    }
    const list=groups.get(origin)??[]
    list.push(o)
    groups.set(origin,list)
    for(const mat of Array.isArray(o.material)?o.material:[o.material])
      if(mat instanceof T.MeshStandardMaterial) surfaces.set(mat,rider)
  })
  for(const [group,meshes] of groups) measure(meshes,group)
  for(const [mat,rider] of surfaces) finish(mat,detail,rider)
  cooked.add(root)
}
