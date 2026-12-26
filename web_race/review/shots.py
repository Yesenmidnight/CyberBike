"""Local WebGL smoke run. python review/shots.py 0,1,2,3,4,5 18771 1600"""
import sys, os, json, time
from hashlib import sha256
from pathlib import Path
import numpy as np
from PIL import Image
from playwright.sync_api import sync_playwright

sys.stdout.reconfigure(encoding='utf-8',errors='replace')
HERE=Path(__file__).resolve().parent
temp=HERE/'temp'
temp.mkdir(exist_ok=True)
os.environ.update(TEMP=str(temp),TMP=str(temp))
def launch(p):
    return p.chromium.launch(headless=True, args=['--enable-gpu','--ignore-gpu-blocklist','--use-angle=d3d11','--disable-background-timer-throttling','--disable-renderer-backgrounding','--disable-backgrounding-occluded-windows'])
def page_for(b,width,height,touch=False):
    page=b.new_page(viewport={'width':width,'height':height},device_scale_factor=1,has_touch=touch,is_mobile=touch)
    page.on('console',lambda msg:print('console',msg.type,msg.text[:2600],flush=True) if msg.type in ['warning','error'] else None)
    page.on('pageerror',lambda msg:print('JS error',msg.stack,flush=True))
    return page
def load(page,url):
    page.goto(url,wait_until='domcontentloaded')
    page.wait_for_function('window.race?.stats.ready',timeout=90000)
    page.wait_for_function('window.race.stats.frame>=12',timeout=90000)
def release(port):
    root=HERE.parent/('dist' if str(port)=='18771' else 'public')
    files=[root/'assets'/n/(n+'_manifest.json') for n in ['vehicles','env','world']]
    if str(port)=='18771':files.append(root/'index.html')
    return {f.name:sha256(f.read_bytes()).hexdigest() for f in files if f.is_file()}
def summary(path):
    a=np.array(Image.open(path).convert('RGB').resize((256,144))).astype(float)
    b=a@np.array([.2126,.7152,.0722])
    return {'P05_P50_P95_P99':np.round(np.percentile(b,[5,50,95,99]),1).tolist(),'blue':round(np.mean(a[:,:,2]-a[:,:,0]>18)*100,1)}
def read(page):
    return page.evaluate("""()=>{const gl=document.querySelector('canvas').getContext('webgl2'),ext=gl.getExtension('WEBGL_debug_renderer_info')
    return {gpu:ext?gl.getParameter(ext.UNMASKED_RENDERER_WEBGL):'',...race.stats,...race.state}}""")
if __name__=='__main__':
    shots=sys.argv[1].split(',') if len(sys.argv)>1 else list('012345')
    port=sys.argv[2] if len(sys.argv)>2 else '18771'
    width=int(sys.argv[3]) if len(sys.argv)>3 else 1600
    suffix=sys.argv[4] if len(sys.argv)>4 else ''
    result=[]
    automatic='--publication' in sys.argv[5:]
    output=HERE/'publication' if automatic else HERE
    inputs=release(port)
    output.mkdir(exist_ok=True)
    with sync_playwright() as p:
        b=launch(p)
        page=page_for(b,width,round(width*9/16))
        errors=[]
        page.on('console',lambda m:errors.append(m.text) if m.type=='error' and '404' not in m.text else None)
        page.on('pageerror',lambda e:errors.append(str(e)))
        for i in shots:
            path=output/('shot'+i+suffix.replace('&','_')+'.png')
            try:
                load(page,'http://127.0.0.1:'+port+'/?shot='+i+suffix)
                run=page.evaluate("""async ()=>{const frames=[],draws=[];
                let prev=await new Promise(requestAnimationFrame);
                for(let i=0;i<75;i++){
                    const t=await new Promise(requestAnimationFrame);
                    frames.push(t-prev);prev=t;draws.push(race.stats.calls)
                }return {frames,draws}}""")
                page.screenshot(path=str(path))
                info={'file':path.name,**read(page),**summary(path),'fps':round(1000/float(np.mean(run['frames'])),2),'p95ms':round(float(np.percentile(run['frames'],95)),2),'maxCalls':max(run['draws'])}
                print(i,info['P05_P50_P95_P99'],info['fps'],info['calls'],info['assets'],flush=True)
                assert not errors,errors[:1]
                assert info['P05_P50_P95_P99'][1]>8 and info['P05_P50_P95_P99'][2]>35, 'Blank image or corrupt bloom '+str(info)
                assert not info['assets']['errors'] and info['maxCalls']<150,info
                assert release(port)==inputs,'Release changed during capture'
                info['release']=inputs
                if info['assets'].get('worldInfo',{} ) and info['assets']['worldInfo']['revision'].startswith('v3-'):
                    world=info['assets']['worldInfo']
                    base=HERE.parent/('dist' if str(port)=='18771' else 'public')/'assets'/'world'
                    expected=json.loads((base/'world_manifest.json').read_text(encoding='utf-8-sig'))
                    assert world['tower'] and world['hasRails'] and not info['assets']['city']
                    assert world['revision']==expected['revision']
                    animated=[n['name'] for n in expected['animatedNodes']]
                    assert {'Gyre_0','Gyre_1'}<=set(animated) and sorted(world['rings'])==sorted(animated),world
                    assert world['modules']==len(expected['instancedModules'])
                    assert world['instances']==sum(len(m['instances']) for m in expected['instancedModules'])
                    assert info['P05_P50_P95_P99'][0]>1 and info['finish']['bakedStone'],info
                if automatic:
                    root=HERE.parent/'dist'/'assets'
                    for name in ('vehicles','env','world','world_whitebox'):
                        key=name.split('_')[0]
                        if (root/name/(key+'_manifest.json')).exists():
                            assert info['assets'][key]==name,info['assets']
                            if key=='vehicles': assert info['glb']
                            if key=='world': break
                result.append(info)
            except Exception:
                print(page.locator('body').inner_text()[:200],flush=True)
                page.screenshot(path=str(output/'failed.png'))
                raise
        (output/('stats'+suffix.replace('&','_')+'.json')).write_text(json.dumps(result,indent=2,ensure_ascii=False),encoding='utf8')
        page.close();b.close()

