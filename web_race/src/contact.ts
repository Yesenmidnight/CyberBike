import * as T from 'three'
import {FullScreenQuad, Pass} from 'three/addons/postprocessing/Pass.js'
import type {EffectComposer} from 'three/addons/postprocessing/EffectComposer.js'

const vertexShader = /* glsl */`
  void main() { gl_Position = vec4(position.xy, 0., 1.); }
`

// Geometry is reconstructed in view-space metres. No second scene pass.
const estimate = /* glsl */`
  uniform highp sampler2D zBuffer;
  uniform vec4 lens; // inverse projected x,y scale, near, far
  vec3 viewPoint(ivec2 pixel, ivec2 size) {
    pixel = clamp(pixel, ivec2(0), size-1);
    float d = texelFetch(zBuffer, pixel, 0).r;
    float z = lens.z / ((1.-d) + d*(lens.z/lens.w));
    vec2 ray = ((vec2(pixel)+.5)*2./vec2(size)-1.) * lens.xy;
    return vec3(ray, -1.) * z;
  }
  vec3 shorter(vec3 a, vec3 b) {
    return dot(a,a)<dot(b,b) ? a:b;
  }
  void main() {
    ivec2 pix = ivec2(gl_FragCoord.xy);
    ivec2 size = textureSize(zBuffer,0);
    vec3 p = viewPoint(pix,size);
    float z = -p.z;
    gl_FragColor = vec4(0., z, 0., 1.);
    if(z>88. || any(lessThan(pix,ivec2(1))) || any(greaterThanEqual(pix,size-1))) return;

    // At depth steps use neighbours on the same side as the centre pixel.
    vec3 du = shorter(viewPoint(pix+ivec2(1,0),size)-p,p-viewPoint(pix-ivec2(1,0),size));
    vec3 dv = shorter(viewPoint(pix+ivec2(0,1),size)-p,p-viewPoint(pix-ivec2(0,1),size));
    float pitch = 2.*lens.y*z/float(size.y);
    if(max(abs(du.z),abs(dv.z))>pitch*16.) return;
    vec3 n = normalize(cross(du,dv));
    float radius = min(.86,.13+.035*z);
    float reach = clamp(radius/pitch,3.,48.);
    float bias = .002+pitch*.24;

    // Low-discrepancy spiral, spatially interleaved but fixed across frames.
    float phase = fract(52.982*fract(dot(vec2(pix),vec2(.06711056,.00583715))));
    vec2 arm = vec2(cos(6.283185*phase),sin(6.283185*phase));
    float ao = 0.;
    for(int i=0; i<16; ++i) {
      float f = (float(i)+.5)/16.;
      ivec2 q = pix+ivec2(round(arm*(1.55+(reach-1.55)*f*f)));
      arm = mat2(-.737369,.67549,-.67549,-.737369)*arm;
      vec3 v = viewPoint(q,size)-p;
      float d2 = max(dot(v,v),1e-9);
      float angle = max(0.,(dot(v,n)-bias)*inversesqrt(d2)-.075);
      float range = max(0.,1.-d2/(radius*radius));
      ao += angle*range*range;
    }
    gl_FragColor.r = min(.57,ao*(2.25/16.))*(1.-smoothstep(42.,88.,z));
  }
`

const composite = /* glsl */`
  uniform sampler2D sceneColor;
  uniform sampler2D contactDepth;
  void main() {
    ivec2 pix = ivec2(gl_FragCoord.xy);
    ivec2 limit = textureSize(contactDepth,0)-1;
    vec4 hdr = texelFetch(sceneColor,pix,0);
    vec2 center = texelFetch(contactDepth,pix,0).rg;
    float sum = 0., total = 0.;
    // Bilateral denoise. Only AO is filtered, never the original HDR image.
    for(int y=-1; y<=1; ++y) for(int x=-1; x<=1; ++x) {
      ivec2 q = clamp(pix+ivec2(x,y),ivec2(0),limit);
      vec2 tap = texelFetch(contactDepth,q,0).rg;
      float dz = (tap.g-center.g)/(.003+.005*center.g);
      float w = max(0.,1.-dz*dz) * (1.-.23*float(x*x+y*y));
      sum += w*tap.r;
      total += w;
    }
    float bright = max(hdr.r,max(hdr.g,hdr.b));
    float factor = (1.-smoothstep(.15,.9,bright))*sum/max(total,.001);
    gl_FragColor = vec4(hdr.rgb*(1.-factor),hdr.a);
  }
`

class ContactPass extends Pass {
  private field = new T.WebGLRenderTarget(1,1,{
    format:T.RGFormat,type:T.HalfFloatType,depthBuffer:false,
    minFilter:T.NearestFilter,magFilter:T.NearestFilter
  })
  private quad = new FullScreenQuad()
  private estimate = new T.ShaderMaterial({
    vertexShader,fragmentShader:estimate,depthTest:false,depthWrite:false,blending:T.NoBlending,
    uniforms:{zBuffer:{value:null},lens:{value:new T.Vector4()}}
  })
  private overlay = new T.ShaderMaterial({
    vertexShader,fragmentShader:composite,depthTest:false,depthWrite:false,blending:T.NoBlending,
    uniforms:{sceneColor:{value:null},contactDepth:{value:this.field.texture}}
  })
  private samples:number
  constructor(private composer:EffectComposer,private camera:T.PerspectiveCamera) {
    super()
    this.samples=composer.renderTarget1.samples
    // Either buffer can become RenderPass's destination after quality changes.
    for(const target of [composer.renderTarget1,composer.renderTarget2]) {
      target.depthBuffer=true
      target.resolveDepthBuffer=true
      target.depthTexture ??= new T.DepthTexture(target.width,target.height,T.UnsignedIntType)
    }
  }
  override setSize(w:number,h:number) {
    // With a small viewport the MSAA switch need not change the canvas size.
    if(this.samples!==this.composer.renderTarget1.samples) {
      this.samples=this.composer.renderTarget1.samples
      this.composer.renderTarget1.dispose()
      this.composer.renderTarget2.dispose()
    }
    this.field.setSize(Math.max(1,Math.floor(w)),Math.max(1,Math.floor(h)))
  }
  override render(renderer:T.WebGLRenderer,write:T.WebGLRenderTarget,read:T.WebGLRenderTarget) {
    const m=this.camera.projectionMatrix.elements
    this.estimate.uniforms.lens.value.set(1/m[0],1/m[5],this.camera.near,this.camera.far)
    this.estimate.uniforms.zBuffer.value=read.depthTexture
    this.quad.material=this.estimate
    renderer.setRenderTarget(this.field)
    this.quad.render(renderer)
    this.overlay.uniforms.sceneColor.value=read.texture
    this.quad.material=this.overlay
    renderer.setRenderTarget(this.renderToScreen?null:write)
    this.quad.render(renderer)
  }
  override dispose() {
    this.field.dispose()
    this.estimate.dispose()
    this.overlay.dispose()
    this.quad.dispose()
  }
}

// Insert immediately after RenderPass and before UnrealBloomPass.
export function addContact(composer:EffectComposer,camera:T.PerspectiveCamera):{enabled:boolean} {
  const pass=new ContactPass(composer,camera)
  composer.addPass(pass)
  return pass
}
