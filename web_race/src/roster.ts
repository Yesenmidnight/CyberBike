import { presets, type Handling } from './ride'

export const machines: Record<string,string> = { M2:'朱漆磁轮', M6:'符箓重机', M1:'急送驼峰' }
export const roster = [
  {id:'P1',name:'赤影',alias:'RED SHIFT',team:'朱雀快骑',style:'全能型',bio:'入弯前收油，贴着弯心走线。三种底盘随赛道更换。',livery:'朱漆绯红',model:'M2',height:1.78,color:'#ff2a4b',glow:'#ff2a4b',file:'P1_locomotion.glb',tune:[0,0,0,0]},
  {id:'R1',name:'霜翎',alias:'FROSTWING',team:'白羽车队',style:'尾流超越',bio:'跟住前车，在长直道末段点火，从外侧完成超越。',livery:'珠白香槟金',model:'M2',height:1.74,color:'#fff9e5',glow:'#ffdf96',file:'R1_shuangling.glb',tune:[3,-.01,-.2,.45]},
  {id:'R2',name:'浑仪',alias:'ARMILLARY',team:'司天工坊',style:'精准走线',bio:'借桥面的倾角稳住重心，连续弯里很少修正方向。',livery:'午夜靛蓝古铜',model:'M2',height:1.80,color:'#efa52b',glow:'#ffad26',file:'R2_hunyi.glb',tune:[-1,.024,.4,-.1]},
  {id:'R3',name:'玄甲',alias:'IRONCLAD',team:'玄甲卫队',style:'重刹压弯',bio:'把制动点推到发卡弯前，用宽胎咬住湿滑的内线。',livery:'枪灰赤橙',model:'M6',height:1.86,color:'#ff4b26',glow:'#ff3813',file:'R3_xuanjia.glb',tune:[1,.032,-.22,.52]},
  {id:'R4',name:'碧落',alias:'JADE SKY',team:'青鸾急送',style:'敏捷变线',bio:'在西市连弯快速换边，用轻车架抢下第一个出弯位。',livery:'翡翠冰青',model:'M1',height:1.68,color:'#22efc0',glow:'#51ffea',file:'R4_biluo.glb',tune:[0,.018,.55,.18]},
  {id:'R5',name:'鎏沙',alias:'GOLDDUST',team:'西市商团',style:'短程爆发',bio:'留住半罐氮气，等车身立直再把出弯速度推到极限。',livery:'锻碳铜金',model:'M1',height:1.80,color:'#c38b66',glow:'#67d9ff',file:'R5_liusha.glb',tune:[3,-.012,-.18,.87]},
  {id:'R6',name:'墨影',alias:'UMBRA',team:'无灯夜行',style:'高速追击',bio:'从对手的视野边缘切入，在飞桥上连续加速。',livery:'哑黑幽紫',model:'M2',height:1.79,color:'#ac64ff',glow:'#ac55ff',file:'R6_moying.glb',tune:[4,-.014,.12,.8]}
]

// Both the garage instruments and the integrator read this exact configuration.
export function setup(index:number,model:string): Required<Handling> {
  const base=presets[model], [speed,grip,turn,boost]=roster[index].tune
  return {...base,topSpeedKmh:base.topSpeedKmh+speed,grip:base.grip+grip,
    turn:({M6:11.15,M1:12.55,M2:11.8}[model]??11.8)+turn,
    boost:({M6:12.3,M1:11.1,M2:11.8}[model]??11.8)+boost}
}
