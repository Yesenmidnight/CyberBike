import { machines, roster, setup } from './roster'
import { clock, type Timing } from './timing'
import './shell.css'

export const el=(id:string)=>document.getElementById(id)!
export const text=(id:string,s:string)=>{if(el(id).textContent!==s)el(id).textContent=s}
const pad=(i:number)=>String(i).padStart(2,'0')
const button=(act:string,key:string,label:string,en:string,primary=false)=>
  `<button data-act="${act}" class="action ${primary?'gold':''}"><kbd>${key}</kbd><strong>${label}</strong><small>${en}</small><i></i></button>`
const group=(name:string,values:number[],suffix:string)=>values.map(v=>
  `<button data-${name}="${v}">${v} ${suffix}</button>`).join('')
const lenses=['面甲特写','战术半身','人车全景','座驾检视']
const lensEN=['CLOSE-UP','UPPER BODY','FULL STANCE','BIKE FOCUS']
export function shell(){
  el('shell').innerHTML=`
  <div id="brand">
    <svg viewBox="0 0 56 40" fill="currentColor" aria-hidden="true"><path d="M15 2h11L13 29h38l-10 9H0v-5zM31 2h11L31 25H20zM46 2h10L35 35H25z"/></svg>
    <div>LINGSHU <i>//</i> OS v7.63<small>NEURAL LINK ACTIVE</small></div>
  </div>
  <div id="startpage">
    <div class="sysopts"><button data-act="mute" id="homeAudio"></button><button data-act="quality" id="homeQuality"></button></div>
    <div class="hero">
      <div class="kicker"><b>SECTOR 01</b> CHANG'AN &nbsp; // &nbsp; NIGHT CIRCUIT</div>
      <h1>长安夜雨</h1>
      <div class="keyline">朱雀 <i>//</i> 西市 <i>//</i> 盘龙 <i>//</i> 望仙 <small>2.109 KM</small></div>
      ${button('start','W / ENTER','快速发车','QUICK RACE',true)}
      ${button('select','G','车手与座驾整备','ROSTER & GARAGE')}
      ${button('roam','E','自由探索','FREE ROAM')}
      ${button('demo','V','巡航观赛','AUTO DEMO')}
      <div class="rules"><span>圈数</span>${group('laps',[1,2,3],'圈')}<span>对手</span>${group('field',[6,3,0],'人')}</div>
    </div>
    <div id="signature"><small>01 &nbsp; / &nbsp; 04 &nbsp; ━━━━ &nbsp; ZHUQUE AVENUE</small><strong id="homeRacer"></strong></div>
  </div>
  <div id="selection">
    <div id="scanning"></div>
    <div class="housing dossier">
      <div class="kicker"><b id="call"></b> RIDER FILE <span id="serial"></span></div>
      <div class="identity"><h2 id="cname"></h2><strong id="ename"></strong></div>
      <div class="team"><span id="team"></span> <i>//</i> <span id="style"></span></div>
      <p id="bio"></p>
      <div class="machineSpec"><small>专属座驾 &nbsp; / &nbsp; MACHINE</small><strong id="selectedBike"></strong></div>
      <div id="modelRack">${['M6','M2','M1'].map((v,i)=>`<button data-model="${v}"><kbd>${i+1}</kbd>${v}</button>`).join('')}</div>
      <div id="paint"></div>
      <div id="bars"></div>
      <div class="fileFoot">PERFORMANCE &nbsp; / &nbsp; 12 <i></i></div>
    </div>
    <div class="lensBox">
      <div>${lenses.map((l,i)=>`<button data-lens="${i}">${l}</button>`).join('')}</div>
      <div class="optics"><b id="lensEN"></b> <span>TAB 切镜　拖动环绕　滚轮缩放</span></div>
    </div>
    <div class="pickBar">
      <div class="pickMeta"><button data-act="back" id="backTo">ESC　返回</button><span>车手名册 &nbsp; / &nbsp; ROSTER</span><small>← &nbsp; A / D &nbsp; →</small></div>
      <div class="choices">${roster.map((r,i)=>`<button data-driver="${i}" style="--chip:${r.color}"><small>${r.id}</small><strong>${r.name}</strong></button>`).join('')}</div>
      <div id="destinations"></div>
    </div>
  </div>
  <div id="announce" hidden></div>
  <div id="report" hidden>
    <div class="score housing">
      <div class="kicker"><b>战报结算</b> FINAL CLASSIFICATION <span id="sessionInfo"></span></div>
      <div class="trophy"><strong id="place"></strong><div><b id="award"></b><span id="titleCN"></span></div>
      <div id="medal"><small>评级</small><strong id="grade"></strong></div></div>
      <table><thead><tr><th>排位</th><th>车手</th><th>车型</th><th>总用时</th><th>差距</th><th>峰值 KM/H</th></tr></thead><tbody id="results"></tbody></table>
      <div id="estimate"></div>
    </div>
    <div class="telemetry housing">
      <div class="kicker"><b>个人遥测</b> TELEMETRY <span id="pb">NEW RECORD</span></div>
      <div id="who"></div>
      <div class="myClock"><div>总用时<strong id="total"></strong></div><div>最快单圈<strong id="bestlap"></strong></div></div>
      <div class="splitHead">最快圈分段 <span>与赛前最佳对比</span></div>
      <div id="splitTable"></div>
      <div class="more"><div>峰值 KM/H<b id="vmax"></b></div><div>漂移时长<b id="slideTime"></b></div><div>碰撞次数<b id="hits"></b></div><div>命中次数<b id="strikes"></b></div></div>
    </div>
    <div class="postActs">
      ${button('restart','R / ENTER','再战一局','REMATCH',true)}
      ${button('select','G','更换车手','CHANGE RACER')}
      ${button('roam','E','自由探索','FREE ROAM')}
      ${button('home','ESC','返回主界面','MAIN MENU')}
    </div>
  </div>
  <div id="free">
    <div class="housing"><small>自由探索　//　FREE ROAM</small><strong id="roamPose"></strong><span id="roamSpeed"></span></div>
    <div class="sysopts"><button data-act="home">ESC　主界面</button><button data-act="select">G　更换车手</button><button data-act="start">正赛发车</button></div>
    <div class="roamHelp"><b id="reach"></b><span id="exploreTips"></span></div>
  </div>
  <div id="linking" hidden>正在接入　//　LINKING</div>`
}
export function destinations(resume:boolean){
  const roam=button('roam',resume?'ENTER':'E',resume?'继续探索':'自由探索','FREE ROAM',resume)
  const race=button('start',resume?'W':'ENTER','锁定出击','DEPLOY',!resume)
  text('backTo',resume?'ESC　取消换人':'ESC　返回')
  el('destinations').innerHTML=resume?race+roam:roam+race
}
export function choose(key:string,val:number|string){
  document.querySelectorAll<HTMLElement>('[data-'+key+']').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset[key]===String(val))))
}
export function optics(lens:number){
  choose('lens',lens);text('lensEN',pad(lens+1)+'  //  '+lensEN[lens])
  el('scanning').animate([{transform:'translateY(0)',opacity:0},{opacity:.7,offset:.22},{transform:'translateY(80vh)',opacity:0}],{duration:370})
}
export function file(i:number,model:string){
  const r=roster[i],p=setup(i,model)
  choose('driver',i);choose('model',model)
  el('shell').style.setProperty('--accent',r.color)
  text('call',r.id);text('serial',pad(i+1)+' / 07')
  text('cname',r.name);text('ename',r.alias);text('team',r.team);text('style',r.style);text('bio',r.bio)
  text('selectedBike',model+'  '+machines[model]);text('paint',r.livery+'   //   '+r.height.toFixed(2)+' M')
  el('modelRack').hidden=i!==0
  el('paint').hidden=i===0
  const stat=(label:string,v:number,lo:number,hi:number,decimals:number)=>
    `<div><label>${label}</label><span style="--lit:${100*Math.min(12,Math.max(1,Math.round(12*(v-lo)/(hi-lo))))/12}%"></span><b>${v.toFixed(decimals)}</b></div>`
  el('bars').innerHTML=stat('极速',p.topSpeedKmh,125,195,0)+stat('抓地',p.grip,.8,1.16,2)+stat('转向',p.turn,8,13.5,2)+stat('氮气',p.boost,8,13,2)
}
export function report(t:Timing,strikes=0){
  const {rows,place,grade,record,drift,collisions,splits,best,previous}=t.result
  const champ=place===1, pod=place<=3
  const mine=roster[t.me.index]
  const color=champ?'var(--yellow)':pod?'var(--ice)':'#ff526c'
  el('report').style.setProperty('--award',color)
  text('place','#'+pad(place));text('award',champ?'CHAMPION':pod?'PODIUM':'FINISHED')
  text('titleCN',champ?'制霸长安':pod?'登台完赛':'完成赛程')
  text('grade',grade);el('pb').hidden=!record
  text('sessionInfo',t.laps+' 圈　/　'+rows.length+' 车')
  text('who',mine.id+'　'+mine.name+'　//　'+t.me.model+' '+machines[t.me.model])
  text('total',clock(t.me.seconds!));text('bestlap',clock(best))
  text('strikes',String(strikes))
  text('hits',String(collisions));text('slideTime',drift.toFixed(2)+'s');text('vmax',t.me.peak.toFixed(1))
  el('results').innerHTML=rows.map((r,i)=>{
    const driver=roster[r.index]
    const gap=i===0?'WINNER':isFinite(r.time)?'+'+(r.time-rows[0].time).toFixed(3)+'s':'—'
    return `<tr data-id="${driver.id}" class="${r.player?'self':''}"><td>#${pad(i+1)}</td>
      <td><i style="background:${driver.color}"></i>${driver.name}${r.player?' <small>YOU</small>':''}</td>
      <td>${r.model}</td><td>${r.projected?'≈':''}${clock(r.time)}</td><td>${gap}</td><td>${r.peak.toFixed(1)}</td></tr>`
  }).join('')
  text('estimate',rows.some(r=>r.projected)?'≈ 预计完赛时间，冲线后更新':'全部冲线　//　RESULTS CONFIRMED')
  el('splitTable').innerHTML=splits.map((s,i)=>{
    const diff=s-previous[i]
    return `<div>S${i+1}<b>${clock(s)}</b><span class="${previous[i]&&diff>0?'loss':''}">${previous[i]?(diff>0?'+':'')+diff.toFixed(3)+'s':'首次记录'}</span></div>`
  }).join('')
  el('report').hidden=false
}
