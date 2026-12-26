import {Vector3} from 'three'

type Vec = [number,number,number]
interface Station<T> {
  p:T; right:T; normal:T; t:T
  s:number; bankDeg:number; leftWidth:number; rightWidth:number; curvature:number; kmh:number; sector:string
}
export type Frame = Station<Vector3>
export type Sample = Station<Vec>
export type Corner = {id:string;turn:number;radius:number;bank:number;transition:number;start:number;end:number;apex:number}
export interface TrackData {
  length:number; step:number; samples:Sample[]; corners:Corner[]; events:Record<string,number>
  sectors:{id:string;label:string;start:number;end:number}[]
  checkpoints:{id:string;at:number;name:string}[]
}
export const assetBase = new URL('./assets/', documentBase())
function documentBase(){ return typeof document !== 'undefined' ? document.baseURI : 'http://localhost/' }

export class Track {
  readonly length:number; readonly step:number; readonly samples:Sample[]; readonly corners:Corner[]
  readonly events:TrackData['events']; readonly sectors:TrackData['sectors']; readonly checkpoints:TrackData['checkpoints']
  constructor(data:TrackData,readonly edges:Float32Array){
    this.length=data.length; this.step=data.step; this.samples=data.samples
    this.corners=data.corners; this.events=data.events; this.sectors=data.sectors; this.checkpoints=data.checkpoints
    if(edges.length!==data.samples.length*6 || Math.abs(this.step*this.samples.length-this.length)>0.001)
      throw Error('赛道站点与边界带不匹配')
  }
  static async load(){
    const fetchFile=async (path:string)=>{
      const r=await fetch(new URL(path,assetBase))
      if(!r.ok) throw Error('赛道文件不可用 '+path)
      return r
    }
    const [data,meta,bin]=await Promise.all([
      fetchFile('track_spline.json').then(r=>r.json()),
      fetchFile('track_edges.json').then(r=>r.json()),
      fetchFile('track_edges.f32').then(r=>r.arrayBuffer())
    ])
    if(meta.stride!==24 || meta.count*meta.stride!==bin.byteLength)throw Error('边界带字节长度错误')
    return new Track(data,new Float32Array(bin))
  }
  wrap(s:number){ return ((s%this.length)+this.length)%this.length }
  sample(s:number):Frame{
    s=this.wrap(s)
    const u=s/this.step, i=Math.floor(u)%this.samples.length, f=u-Math.floor(u)
    const a=this.samples[i], b=this.samples[(i+1)%this.samples.length]
    const mix=(x:number,y:number)=>x+(y-x)*f
    const vec=(v:Vec,w:Vec)=>new Vector3(mix(v[0],w[0]),mix(v[1],w[1]),mix(v[2],w[2]))
    const t=vec(a.t,b.t).normalize(), right=vec(a.right,b.right).normalize()
    const normal=new Vector3().crossVectors(right,t).normalize()
    right.crossVectors(t,normal)
    const sector=this.sectors.find(v=>s<v.end)?.id??'S4'
    return {s,p:vec(a.p,b.p),t,right,normal,sector,bankDeg:mix(a.bankDeg,b.bankDeg),
      leftWidth:mix(a.leftWidth,b.leftWidth), rightWidth:mix(a.rightWidth,b.rightWidth),
      curvature:mix(a.curvature,b.curvature), kmh:mix(a.kmh,b.kmh)}
  }
}
