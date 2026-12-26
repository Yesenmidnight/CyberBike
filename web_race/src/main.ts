import { Director } from './director'
import { Roam } from './roam'
import { Showroom } from './showroom'
import * as T from 'three'
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js'
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js'
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js'
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js'
import { Track, type Frame } from './track'
import { Ride } from './ride'
import { Chase } from './chase'
import { ROAD_STRIPS } from './tyreSupport'
import { Bike } from './bike'
import { StrikeFlash } from './strikeFlash'
import { MotorSound } from './sound'
import { createStreets } from './streets'
import { RainRoad } from './road'
import { Weather } from './weather'
import { Assets } from './assets'
import { HUD } from './hud'
import { Rivals } from './rivals'
import {prepareSurfaces,dressCity,enhanced,cityEnabled,getDetail} from './surfaces'
import {addContact} from './contact'

const q=new URLSearchParams(location.search)
const A=new T.Vector3(),B=new T.Vector3(),Y=new T.Vector3(0,1,0)
const basis=new T.Matrix4()
const chase=new Chase()
const boxSide=new T.Vector3()
const hiddenPatch=new T.Vector3(0,-1000,0)
const mount={back:0,height:0,center:0}
function fly(camera:T.PerspectiveCamera,f:Frame,bike:Bike,clock:number,victory=false){
  const a=victory?clock*.32:-.377+.112*Math.sin(clock*.27)
  const amount=victory?T.MathUtils.smoothstep(clock,0,1.25):1
  const dist=victory?3.82+.79*Math.sin(a)**2:3.46+.21*Math.cos(clock*.4)
  const target=B.copy(bike.root.position).addScaledVector(f.normal,victory?.73:.83)
  camera.position.copy(target).addScaledVector(f.right,Math.sin(a)*dist)
    .addScaledVector(f.t,-Math.cos(a)*dist).addScaledVector(f.normal,victory?-.17+.13*Math.sin(a):.22+.2*Math.sin(clock*.28))
  camera.up.copy(Y).lerp(f.normal,.6).normalize()
  camera.near=.2
  camera.lookAt(target)
  camera.fov=victory?46+8*Math.sin(a)**2:49
  camera.setViewOffset(camera.aspect,1, (victory?-.092:-.18)*camera.aspect*amount,victory?.018:-.066,camera.aspect,1)
  camera.updateMatrixWorld()
}
// Project the actual deformed vehicle meshes for review only. No framebuffer
// readback or per-vertex inspection occurs during normal driving.
function coverage(camera:T.PerspectiveCamera,bike:Bike){
  const point=new T.Vector3()
  let top=Infinity,bottom=-Infinity,near=Infinity
  bike.root.traverseVisible(node=>{
    if(!(node instanceof T.Mesh)||node.material instanceof T.ShaderMaterial||node.material.transparent)return
    if(node instanceof T.SkinnedMesh)node.skeleton.update()
    const n=node.geometry.attributes.position?.count??0
    for(let i=0;i<n;i++){
      node.getVertexPosition(i,point).applyMatrix4(node.matrixWorld).applyMatrix4(camera.matrixWorldInverse)
      near=Math.min(-point.z,near)
      point.applyMatrix4(camera.projectionMatrix)
      const y=(1-point.y)*.5
      top=Math.min(top,y);bottom=Math.max(bottom,y)
    }
  })
  return {top,bottom,fraction:bottom-top,nearest:near,clearance:near-camera.near}
}
const dom=(id:string)=>document.getElementById(id)!

function view(camera:T.PerspectiveCamera,f:Frame,ride:Ride,hud:HUD,bike:Bike,dt:number){
  if(camera.view?.enabled)camera.clearViewOffset()
  const p=bike.root.position
  const portrait=Math.max(0,1-camera.aspect)
  const cinema=hud.shot===5||hud.shot===4
  const low=hud.camera===1,front=hud.camera===2,orbit=hud.camera===3
  const driving=hud.shot<0&&!orbit
  if(driving)chase.update(f,ride,dt,front,low)
  else chase.clear()
  const fw=A.copy(f.t),right=f.right,up=f.normal
  const lean=ride.lean
  // Preserve centimetre-scale relief at the H2 sight line, over 300 m away.
  camera.near=front?(bike.ready?.175:.325):orbit?.16:driving?(low?.21:.29):low?.31:.48
  camera.up.copy(Y).lerp(up,.55).normalize()
  if(orbit){
    const {az,el,r}=hud.orbit
    const target=B.copy(p).addScaledVector(up,.73)
    camera.position.copy(target).addScaledVector(right,Math.sin(az)*Math.cos(el)*r)
      .addScaledVector(up,Math.max(-.48,r*Math.sin(el))).addScaledVector(fw,-Math.cos(az)*Math.cos(el)*r)
    camera.lookAt(target)
  }else{
    const shake=ride.impact*.048*Math.sin(ride.distance*2.35)
    const stroke=driving?bike.suspensionPitch:0
    const grid=driving&&!low&&hud.rivals?.field.count ? 1-T.MathUtils.smoothstep(ride.distance,0,28) : 0
    const height=(driving?(low?.81:2.02):low?.84:cinema?1.24:1.67)+grid*.14+(driving?chase.lift:0)-stroke*.46
    // Normal chase follows the rear axle. The hero cam and the original
    // registered shots measure from Vehicle_Root (midpoint of both axles).
    const arm=low?T.MathUtils.clamp(2.62+chase.reach,2.45,2.65):
      T.MathUtils.clamp(3.15+chase.reach+grid*.15,2.70,3.30)
    const back=(driving?arm+(low?0:.9205):low?3.78:4.34)+portrait*2.25
    mount.back=arm;mount.height=height;mount.center=back
    const side=T.MathUtils.clamp(driving?chase.side:low?.78:cinema?-.68:ride.yaw*(-.86),
      -f.leftWidth-ride.lateral+.64,f.rightWidth-ride.lateral-.64)
    if(front)bike.eye(camera.position)
    else camera.position.copy(p).addScaledVector(fw,-back).addScaledVector(up,height+shake).addScaledVector(right,side)
    const look=driving
      ? front ? Math.tan(ride.yaw*.76)+chase.look*.35
        : chase.look-side/back*(low?.68:.43)
      : (front?ride.yaw*.9:ride.yaw*.115-side/back*(cinema?.25:.78))+f.curvature*(front?2:2.65)
    // Frame the tyre's contact patch below the shoulders while climbing,
    // braking or turning. The higher chase still uses the close rear arm.
    const down=driving&&!low&&!front
      ? Math.tan(Math.atan2(height,back-.9205)-.35) : 0
    fw.addScaledVector(right,look)
      .addScaledVector(up,(front?-.141:driving?(low?-.079:-down):low?-.012:cinema?.055:-.088)+(driving?chase.pitch:0)+stroke*(front?.54:.27))
    camera.lookAt(fw.add(camera.position))
    camera.rotateZ(driving?chase.roll:-lean*(front?.68:.115))
  }
  camera.fov=T.MathUtils.damp(camera.fov,(orbit?49:driving?chase.fov:front?69:62)+portrait*7,6.8,dt)
  camera.updateProjectionMatrix();camera.updateMatrixWorld()
}
async function begin(){
  const [track]=await Promise.all([Track.load(),prepareSurfaces()])
  const renderer=new T.WebGLRenderer({canvas:dom('stage'),powerPreference:'high-performance',alpha:false,antialias:false})
  renderer.toneMapping=T.ACESFilmicToneMapping;renderer.toneMappingExposure=1
  renderer.info.autoReset=false
  const scene=new T.Scene(), camera=new T.PerspectiveCamera(62,innerWidth/innerHeight,.055,1350)
  scene.fog=new T.FogExp2(0x1d3045,.00255)
  const moon=new T.DirectionalLight(0xabcfff,1.25)
  moon.position.set(20,32,-18)
  scene.add(moon,new T.HemisphereLight(0xb5d6ff,0x4a4362,.62))
  const road=new RainRoad(track),ride=new Ride(track,q.has('start')||q.has('shot')||q.has('cruise')||q.has('clean')?null:undefined),bike=new Bike(),streets=createStreets(track),weather=new Weather()
  dressCity(streets.city);dressCity(streets.rails)
  await road.ready
  const flash=new StrikeFlash(bike.root)
  const audio=new MotorSound()
  scene.add(road.mesh,streets.city,streets.rails,bike.root,weather.root)
  const assets=new Assets(scene,renderer,bike,road,streets)
  const rivals=new Rivals(track,ride)
  const hud=new HUD(track,ride,bike,audio,assets,rivals)
  audio.bindHUD(()=>!hud.muted&&hud.shot===-1)
  const showroom=new Showroom(scene,camera,track,renderer.domElement)
  const roam=new Roam(scene,camera,renderer,track)
  const director=new Director(hud,ride,bike,rivals,showroom,roam,audio,q)
  const target=new T.WebGLRenderTarget(1,1,{type:T.HalfFloatType,samples:4})
  const composer=new EffectComposer(renderer,target)
  const bloom=new UnrealBloomPass(new T.Vector2(1,1),.25,.34,1.13)
  // Keep the high-pass luminance finite even with a malformed future GLB.
  const bright=bloom.materialHighPassFilter
  bright.fragmentShader=bright.fragmentShader.replace('float v = luminance( texel.xyz );',`
    if(!all(lessThan(abs(texel),vec4(65504.))))texel=vec4(0.);
    texel.rgb=clamp(texel.rgb,vec3(0.),vec3(16.));
    float v=luminance(texel.xyz);
  `)
  composer.addPass(new RenderPass(scene,camera))
  const contactPass=enhanced&&q.get('ao')!=='0'?addContact(composer,camera):null
  composer.addPass(bloom)
  const grade=new OutputPass()
  // Lift the filmic toe while retaining black, and roll off the shadow correction by mid-grey.
  grade.material.fragmentShader=grade.material.fragmentShader.replace('#include <colorspace_pars_fragment>',`
    #include <colorspace_pars_fragment>
    uniform float rush;
  `).replace('gl_FragColor = texture2D( tDiffuse, vUv );',`
    vec2 radial=vUv-vec2(.5,.49);
    float edge=smoothstep(.23,.72,length(radial));
    vec2 trail=radial*rush*edge;
    gl_FragColor = texture2D( tDiffuse, vUv );
    if(rush>.0001){
      gl_FragColor.rgb=gl_FragColor.rgb*.43+
        (texture2D(tDiffuse,vUv-trail*.33).rgb+texture2D(tDiffuse,vUv-trail*.67).rgb+
        texture2D(tDiffuse,vUv-trail).rgb)*.19;
    }
    gl_FragColor.rgb*=1.-edge*.21;
  `).replace('gl_FragColor = sRGBTransferOETF( gl_FragColor );',`
    gl_FragColor = sRGBTransferOETF( gl_FragColor );
    vec3 c = max(gl_FragColor.rgb,vec3(0.));
    float l = dot(c,vec3(.2126,.7152,.0722));
    c = pow(c,vec3(mix(.66,1.,smoothstep(.016,.51,l))));
    c = mix(vec3(dot(c,vec3(.2126,.7152,.0722))),c,.93);
    float grain=fract(52.982*fract(dot(gl_FragCoord.xy,vec2(.06711,.005838))))-.5;
    // Separate wet lit mids from the shadows without pushing the lamp cores.
    float mid=dot(c,vec3(.2126,.7152,.0722));
    float lift=smoothstep(.135,.42,mid)*(1.-smoothstep(.42,.68,mid));
    c+=.21*lift*c*clamp(1.8*(1.-c),0.,1.);
    gl_FragColor.rgb=c+.008*grain;
  `)
  const rush={value:0}
  Object.assign(grade.uniforms,{rush})
  composer.addPass(grade)
  if(q.has('low'))hud.quality=1
  const stations=[0,615,957,1218,1486,1633]
  if(q.has('shot')&&/^[0-5]$/.test(q.get('shot')!)){
    hud.shot=Number(q.get('shot'))
    ride.reset(stations[hud.shot])
    const f=track.sample(ride.s)
    ride.speed=hud.shot?f.kmh/3.6:0; ride.gear=ride.speed>24?4:ride.speed>0?3:1
    ride.lean=[0,-.39,-.48,.47,-.13,0][hud.shot]
    ride.lateral=[0,1.2,1.45,-.8,-.36,0][hud.shot]
    ride.yaw=[0,-.08,-.24,.1,-.03,0][hud.shot]
    ride.braking=hud.shot===2;ride.drift=ride.braking?.85:0
    ride.steer=ride.braking?.17:ride.lean*.19
  }
  await Promise.all([assets.check(),rivals.load(scene,q)])
  await director.begin()
  let size='',time=0,previous=performance.now(),frames=0,fps=0,counter=0,stamp=previous
  const finish={city:cityEnabled(),bike:!!getDetail()&&q.get('bike')!=='0',stone:document.documentElement.dataset.stone,get bakedStone(){return !!road.material.userData.bakedStone},contact:false}
  const stats={finish,roadStrips:ROAD_STRIPS,fps:0,calls:0,triangles:0,mainCalls:0,frame:0,ready:false,assets:assets.state}
  Object.defineProperty(window,'race',{value:{
    stats,coverage:()=>coverage(camera,bike),get state(){
      const exploring=director.mode==='freeroam'
      return {mode:director.mode,combat:director.combat,loading:director.loading,player:exploring?director.index:bike.racer,selected:director.index,laps:director.laps,
        remaining:director.remaining,finishAge:director.finishAge,board:director.board,
        results:director.timing?.done?director.timing.result:null,elapsed:director.timing?.elapsed,
        meters:director.timing?.me.total,show:showroom.state,roam:roam.state,
        view:{...mount,near:camera.near},memory:{...renderer.info.memory,programs:renderer.info.programs?.length},
        id:exploring?director.model:bike.id,glb:bike.ready,railHits:ride.railHits,rivals:rivals.state,s:ride.s,speed:ride.speed,y:bike.root.position.y,lateral:ride.lateral,lean:ride.lean,
        yaw:ride.yaw,course:ride.course,slip:ride.slip,lateralSpeed:ride.lateralSpeed,longAccel:ride.longAccel,latAccel:ride.latAccel,
        rpm:ride.rpm,impact:ride.impact,frontLoad:ride.frontLoad,rearSlip:ride.rearSlip,frontGrip:ride.frontGrip,rearGrip:ride.rearGrip,
        brakePressure:ride.brakePressure,rollRate:ride.rollRate,pitch:bike.pitch,suspensionPitch:bike.suspensionPitch,
        frontTravel:bike.frontTravel,rearTravel:bike.rearTravel,controls:{...hud.controls},
        cameraSide:chase.side,cameraLift:chase.lift,cameraReach:chase.reach,
        frontPatch:bike.frontContact().toArray(),rearPatch:bike.anchor('FX_RearTire_Contact').toArray(),
        steer:ride.steer,drift:ride.drift,boost:ride.boosting,nitro:ride.nitro,fov:camera.fov,cam:hud.camera,
        roadY:bike.root.position.y-ride.lateral*track.sample(ride.s).right.y,
        muted:hud.muted,cruise:hud.controls.cruise,shot:hud.shot,lap:ride.lap,time:ride.lapTime,lastLap:ride.lastLap,gear:ride.gear}
    }
  }})
  if(!__COMPACT__)setInterval(()=>{if(!document.hidden)void assets.check()},8000)
  document.addEventListener('visibilitychange',()=>{previous=performance.now();audio.mute(document.hidden||hud.muted||hud.paused||!director.driving&&!roam.state?.onBike)})
  const cullMirror=(c:T.PerspectiveCamera)=>assets.cull(c,true,!!hud.quality)
  function frame(now:number){
    const dt=Math.min(.1,Math.max(0,(now-previous)/1000))
    previous=now
    const refresh=innerWidth+':'+innerHeight+':'+hud.quality
    if(size!==refresh){
      size=refresh
      const density=Math.min(devicePixelRatio,Math.sqrt((hud.quality?960000:2850000)/(innerWidth*innerHeight)),hud.quality?1:1.7)
      camera.aspect=innerWidth/innerHeight
      renderer.setPixelRatio(density);renderer.setSize(innerWidth,innerHeight,false)
      composer.renderTarget1.samples=composer.renderTarget2.samples=hud.quality?0:4
      composer.setPixelRatio(density);composer.setSize(innerWidth,innerHeight)
      bloom.enabled=!hud.quality
      if(contactPass)contactPass.enabled=finish.contact=!hud.quality
    }
    if(director.loading){requestAnimationFrame(frame);return}
    const delta=director.advance(dt)
    const showing=director.mode==='select', exploring=director.mode==='freeroam'
    const activeRide=exploring?roam.ride:ride
    const f=track.sample(showing?16:activeRide.s)
    bike.root.visible=!(showing||exploring)
    let contact=hiddenPatch
    if(bike.root.visible){
      bike.root.position.copy(f.p).addScaledVector(f.right,ride.lateral).addScaledVector(f.normal,.004)
      bike.root.quaternion.setFromRotationMatrix(basis.makeBasis(f.right,f.normal,A.copy(f.t).negate()))
      const standard=hud.shot<0&&hud.camera===0&&(director.driving||director.mode==='finish'&&!director.board)
      bike.strike=director.combat.pose
      flash.update(director.combat,delta)
      bike.update(ride,delta,hud.camera===2&&!director.board,hud.shot>=0,standard)
      if(director.mode==='title'){chase.clear();fly(camera,f,bike,time)}
      else if(director.board)fly(camera,f,bike,director.finishAge-1.1,true)
      else {
        if(director.mode==='countdown'&&director.remaining>2.93)camera.fov=57
        view(camera,f,ride,hud,bike,hud.paused?0:dt)
      }
      contact=bike.anchor('FX_RearTire_Contact')
      road.lamps(f,bike.anchor('FX_Taillight'),bike.anchor('FX_Seal'),contact,ride.braking,time,bike.id==='M6'&&bike.ready,bike.frontContact(),bike.bodyRight(boxSide))
    }else if(exploring){
      contact=roam.contact
      roam.lamps(road,time)
    }else showroom.lamps(road,time)
    time+=delta
    rivals.update(camera,director.driving)
    assets.update(delta,time)
    if(hud.shot>=0&&frames===0)for(let j=0;j<24;j++)weather.update(0,1/60,ride,f,B.copy(contact).addScaledVector(f.t,-(23-j)*ride.speed/60),!!hud.quality)
    weather.update(time,delta,activeRide,f,contact,!!hud.quality)
    if(director.driving)hud.update()
    renderer.info.reset()
    // Include the actual rotating wheels and chassis in the wet mirror.
    // Rain is composited afterwards; the headlamp is already in the main pass.
    weather.root.visible=bike.headlight.visible=false
    road.reflect(renderer,scene,camera,f,hud.quality?180:396,cullMirror)
    assets.cull(camera,false,!!hud.quality)
    const reflections=renderer.info.render.calls
    weather.root.visible=bike.headlight.visible=true
    rush.value=hud.shot>=0?.0048*Math.min(1,ride.speed/43):director.mode==='finish'?.095*Math.exp(-director.finishAge*4)+.024*Math.sin(Math.min(1,director.finishAge/1.1)*Math.PI):hud.camera===3||!director.driving?0:chase.rush
    composer.render(dt)
    counter++
    if(now-stamp>=1000){
      fps=counter*1000/(now-stamp);stamp=now;counter=0
    }
    stats.fps=fps;stats.calls=renderer.info.render.calls;stats.mainCalls=stats.calls-reflections
    stats.triangles=renderer.info.render.triangles;stats.frame=++frames;stats.ready=frames>4&&!assets.state.checking&&rivals.ready
    if(frames===1)dom('loading').hidden=true
    requestAnimationFrame(frame)
  }
  requestAnimationFrame(frame)
}
begin().catch(error=>{
  console.error(error)
  dom('loading').textContent='加载失败 · '+String(error.message||error)
})
