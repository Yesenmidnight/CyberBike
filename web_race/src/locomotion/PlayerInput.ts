import { MathUtils } from 'three'

const keys = new Set(['KeyW','KeyA','KeyS','KeyD','KeyQ','KeyE','KeyR','KeyF','AltLeft','AltRight',
                      'ShiftLeft','ShiftRight','Space','ArrowUp','ArrowDown','ArrowLeft','ArrowRight'])

/** Events are consumed once per simulation step, including short taps between rendered frames. */
export class PlayerInput {
  private down = new Set<string>()
  private pressed = new Set<string>()
  private abort = new AbortController()
  private mobileRoot?: HTMLElement
  private drag?: { id: number; x: number; y: number }
  private restoreTouch = ''
  private stickX = 0
  private stickZ = 0
  dx = 0
  dy = 0
  zoom = 0
  walk = false
  constructor(private canvas?: HTMLCanvasElement, mobile?: boolean, wakeAudio?: () => void) {
    if (!canvas || typeof window === 'undefined') return
    this.restoreTouch = canvas.style.touchAction
    canvas.style.touchAction = 'none'
    const signal = this.abort.signal
    window.addEventListener('keydown', e => {
      if (e.ctrlKey || e.metaKey || !keys.has(e.code) || (e.target instanceof HTMLElement &&
         (e.target.isContentEditable || e.target.matches('textarea,input,select')))) return
      e.preventDefault()
      if (!e.repeat) { this.set(e.code, true); wakeAudio?.() }
    }, {signal})
    window.addEventListener('keyup', e => this.set(e.code, false), {signal})
    window.addEventListener('blur', () => this.clear(), {signal})
    canvas.addEventListener('wheel', e => {
      this.zoom += MathUtils.clamp(e.deltaY * .003, -.5, .5)
      e.preventDefault()
    }, {signal, passive:false})
    canvas.addEventListener('pointerdown', e => {
      wakeAudio?.()
      if (this.drag || e.button !== 0) return
      this.drag = {id:e.pointerId, x:e.clientX, y:e.clientY}
      canvas.setPointerCapture(e.pointerId)
    }, {signal})
    canvas.addEventListener('pointermove', e => {
      if (!this.drag || this.drag.id !== e.pointerId) return
      this.dx += e.clientX - this.drag.x
      this.dy += e.clientY - this.drag.y
      this.drag.x = e.clientX; this.drag.y = e.clientY
    }, {signal})
    canvas.addEventListener('lostpointercapture', e => {
      if (this.drag?.id === e.pointerId) this.drag = undefined
    }, {signal})
    if (mobile ?? matchMedia('(pointer:coarse)').matches) this.addMobile(signal, wakeAudio)
  }
  set(key: string, held: boolean) {
    if (held) {
      if (!this.down.has(key)) {
        this.pressed.add(key)
        if (key === 'AltLeft' || key === 'AltRight') this.walk = !this.walk
      }
      this.down.add(key)
    } else this.down.delete(key)
  }
  take(key: string) { return this.pressed.delete(key) }
  held(...codes: string[]) { return codes.some(k => this.down.has(k)) }
  get x() {
    return MathUtils.clamp(this.stickX + Number(this.held('KeyD','ArrowRight'))
      - Number(this.held('KeyA','ArrowLeft')), -1, 1)
  }
  get z() {
    return MathUtils.clamp(this.stickZ + Number(this.held('KeyW','ArrowUp'))
      - Number(this.held('KeyS','ArrowDown')), -1, 1)
  }
  get turbo() { return this.held('ShiftLeft','ShiftRight') }
  clear() {
    if (this.drag && this.canvas?.hasPointerCapture(this.drag.id)) this.canvas.releasePointerCapture(this.drag.id)
    this.pressed.clear(); this.down.clear()
    this.stickX = this.stickZ = this.dx = this.dy = this.zoom = 0
    this.drag = undefined
  }
  dispose() {
    this.abort.abort(); this.mobileRoot?.remove(); this.clear()
    if (this.canvas) this.canvas.style.touchAction = this.restoreTouch
  }
  private addMobile(signal: AbortSignal, wakeAudio?: () => void) {
    const root = this.mobileRoot = document.createElement('div')
    root.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:8;user-select:none;touch-action:none'
    document.body.appendChild(root)
    const side = (which:'left'|'right')=>{
      const group = document.createElement('div')
      group.style.cssText = 'position:absolute;bottom:env(safe-area-inset-bottom,0px);'+which+
        ':env(safe-area-inset-'+which+',0px);transform-origin:'+which+' bottom'
      const size=()=>{group.style.transform='scale('+Math.min(1,innerWidth/570)+')'}
      size()
      window.addEventListener('resize',size,{signal})
      root.append(group)
      return group
    }
    const left=side('left'), right=side('right')
    const button = (text: string, style: string) => {
      const b = document.createElement('button')
      b.type = 'button'; b.textContent = text
      b.style.cssText = 'position:absolute;pointer-events:auto;touch-action:none;border-radius:50%;'+
        'color:var(--ice);font:800 14px var(--sans);letter-spacing:.03em;border:1px solid #89e8fa70;'+
        'background:#080f1dc9;box-shadow:inset 0 0 15px #22d5fc20;'+style
      const group = text ? right : left
      group.append(b)
      return b
    }
    const bottom = (px: number) => 'bottom:'+px+'px;'
    const pad = button('', 'width:116px;height:116px;left:22px;'+bottom(28))
    pad.ariaLabel = '移动'
    const knob = document.createElement('div')
    knob.style.cssText = 'width:44px;height:44px;border:1px solid #99f4ff;border-radius:50%;'+
      'pointer-events:none;margin:auto;background:#34d8eb65'
    pad.append(knob)
    let active = -1
    const move = (e: PointerEvent) => {
      if (active !== e.pointerId) return
      const p = pad.getBoundingClientRect()
      const x = (e.clientX-p.left-p.width*.5)*116/p.width, y = (e.clientY-p.top-p.height*.5)*116/p.height
      const r = Math.max(38, Math.hypot(x,y))
      this.stickX = x/r; this.stickZ = -y/r
      knob.style.transform = 'translate('+(38*x/r)+'px,'+(38*y/r)+'px)'
    }
    pad.addEventListener('pointerdown', e => {
      active = e.pointerId; pad.setPointerCapture(active); move(e); wakeAudio?.()
    }, {signal})
    pad.addEventListener('pointermove', move, {signal})
    pad.addEventListener('lostpointercapture', () => {
      active = -1; this.stickX = this.stickZ = 0; knob.style.transform = ''
    }, {signal})
    for (const [label,code,x,y,d] of [
      ['走跑','AltLeft',154,24,48],['跳','Space',88,27,58],
      ['冲','ShiftLeft',17,57,66],['上下车','KeyF',91,99,56]
    ] as const) {
      const b = button(label, 'right:'+x+'px;width:'+d+'px;height:'+d+'px;'+bottom(y)+'padding:0')
      b.addEventListener('pointerdown', e => {
        b.setPointerCapture(e.pointerId); this.set(code,true); wakeAudio?.()
        b.style.color = 'var(--yellow)'
      }, {signal})
      b.addEventListener('lostpointercapture', () => {
        this.set(code,false); b.style.color = 'var(--ice)'
      }, {signal})
    }
  }
}
