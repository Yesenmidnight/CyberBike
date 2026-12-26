import type { Ride } from './ride'

/** Synthesised combustion pulses and filtered air/water noise. No audio network requests. */
export class MotorSound {
  private context?: AudioContext
  private muted = false
  private master!: GainNode
  private engine!: OscillatorNode
  private motorGain!: GainNode
  private intake!: BiquadFilterNode
  private tire!: BiquadFilterNode
  private tireGain!: GainNode
  private jet!: BiquadFilterNode
  private jetGain!: GainNode
  private previousGear = 1
  private previousSpeed = 0
  private lastTime = 0
  private shiftAt = -1
  private throttle = 0

  // Lazy mono transients share the unlocked game context. Keep them off the
  // engine fader so a paused menu still responds at a consistent volume.
  private readonly cues = new Map<string, AudioBuffer>()
  private cancelCue?: () => void
  private lastCue = -1
  playCue(kind: 'hover' | 'click' | 'scan') {
    const ac = this.context
    if (!ac || ac.state !== 'running' || document.hidden || !document.hasFocus()) return
    const gap = ac.currentTime - this.lastCue
    if (kind === 'hover' && (gap < .1 || this.cancelCue)) return
    let buffer = this.cues.get(kind)
    if (!buffer) {
      const seconds = kind === 'hover' ? .021 : kind === 'scan' ? .122 : .056
      buffer = ac.createBuffer(1, Math.ceil(ac.sampleRate * seconds), ac.sampleRate)
      const data = buffer.getChannelData(0)
      for (let i = 0; i < data.length; i++) {
        const t = i / ac.sampleRate, p = 2 * Math.PI * t
        const attack = 1 - Math.exp(-4600*t)
        // A short switch detent and its quieter rebound, then a swept scanner on selection.
        const hit = .061*Math.sin(1210*p) + .033*Math.sin(3493*p) + .025*Math.sin(5230*p)
        const bounce = Math.max(0, t - .012)
        const click = hit*Math.exp(-197*t) + .034*Math.sin(2*Math.PI*1790*bounce)*Math.exp(-141*bounce)
        const sweep = kind === 'scan' ? .033*Math.sin(p*(740 + 6310*t))*Math.sin(Math.PI*t/seconds)**2 : 0
        data[i] = attack * (kind === 'hover' ? .029*Math.sin(2740*p)*Math.exp(-279*t) : click + sweep)
      }
      this.cues.set(kind, buffer)
    }
    this.cancelCue?.()
    const sound = ac.createBufferSource()
    sound.buffer = buffer
    const gain = ac.createGain()
    sound.connect(gain).connect(ac.destination)
    const cut = () => {
      gain.gain.setTargetAtTime(0, ac.currentTime, .0008)
      sound.stop(ac.currentTime + .004)
    }
    sound.onended = () => {
      sound.disconnect()
      gain.disconnect()
      if (this.cancelCue === cut) this.cancelCue = undefined
    }
    this.lastCue = ac.currentTime
    this.cancelCue = cut
    sound.start()
  }

  // Reuse four short waveforms. A side-panned air movement precedes
  // contact. Only a confirmed strike gets the low thump and metal click.
  strike(side:-1|1,kind:'punch'|'kick',hit:boolean){
    const ac=this.context
    if(!ac||this.muted||document.hidden||ac.state!=='running')return
    const key=kind+(hit?'Hit':'Air'), kick=kind==='kick'
    let wave=this.cues.get(key)
    if(!wave){
      const duration=hit?.26:kick?.24:.16
      wave=ac.createBuffer(1,Math.ceil(ac.sampleRate*duration),ac.sampleRate)
      const data=wave.getChannelData(0)
      let low=0, slow=0
      for(let i=0;i<data.length;i++){
        const t=i/ac.sampleRate, p=2*Math.PI*t, n=2*Math.random()-1
        low+=.35*(n-low);slow+=.12*(n-slow)
        if(hit){
          const thump=Math.sin(p*((kick?69:106)+80*Math.exp(-38*t)))
          const shell=.19*Math.sin(p*1737)+.26*(n-low)
          data[i]=(1-Math.exp(-2000*t))*(.47*thump*Math.exp(-22*t)+shell*Math.exp(-54*t))
        }else data[i]=.36*(low-slow)*Math.sin(Math.PI*t/duration)**2
      }
      this.cues.set(key,wave)
    }
    const source=ac.createBufferSource(), pan=ac.createStereoPanner()
    source.buffer=wave;pan.pan.value=.64*side
    source.connect(pan).connect(this.master)
    source.onended=()=>{source.disconnect();pan.disconnect()}
    source.start()
  }

  signal(kind:'count'|'go'|'finish'){
    const ac=this.context
    if(!ac || document.hidden)return
    const t=ac.currentTime, osc=ac.createOscillator(), gain=ac.createGain()
    const duration=kind==='count'?.145:kind==='go'?.43:.76
    osc.type=kind==='finish'?'triangle':'sine'
    osc.frequency.setValueAtTime(kind==='count'?610:kind==='go'?1220:230,t)
    if(kind==='finish')osc.frequency.exponentialRampToValueAtTime(1810,t+duration)
    gain.gain.setValueAtTime(.0001,t)
    gain.gain.exponentialRampToValueAtTime(.115,t+.008)
    gain.gain.exponentialRampToValueAtTime(.0001,t+duration)
    osc.connect(gain).connect(ac.destination)
    osc.onended=()=>{osc.disconnect();gain.disconnect()}
    osc.start(t);osc.stop(t+duration)
  }

  bindHUD(enabled: () => boolean) {
    // A paused HUD silences the engine, but only M should mute menu feedback.
    const cue = (kind: 'hover' | 'click' | 'scan') => {
      if (enabled()) this.playCue(kind)
      else this.cancelCue?.()
    }
    const pedals = '#gas, #stop, #slide, #boost'
    const button = (e: Event) => (e.target as Element).closest('button')
    document.addEventListener('pointerover', e => {
      const b = button(e)
      if (b && e.pointerType === 'mouse' && !b.contains(e.relatedTarget as Node)) cue('hover')
    })
    window.addEventListener('pointerdown', e => {
      if (button(e)?.matches(pedals)) cue('click')
    })
    // Keyboard shortcuts invoke click() before unlocking audio. Coalesce nested
    // proxy button clicks and let the existing input handler finish first.
    let lastClick = -Infinity
    document.addEventListener('click', e => {
      const b = button(e)
      if (!b || b.matches('[data-strike]') || b.matches(pedals) || Math.abs(e.timeStamp - lastClick) < 12) return
      lastClick = e.timeStamp
      queueMicrotask(() => cue(b.matches('[data-driver],[data-model],[data-lens]') ? 'scan' : 'click'))
    })
    window.addEventListener('blur', () => this.cancelCue?.())
    document.addEventListener('visibilitychange', () => { if (document.hidden) this.cancelCue?.() })
  }

  unlock() {
    const Context = globalThis.AudioContext ??
      (globalThis as typeof globalThis & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (!Context) return
    if (!this.context) {
      const ac = this.context = new Context()
      this.master = ac.createGain()
      this.master.gain.value = 0
      this.master.connect(ac.destination)
      this.intake = ac.createBiquadFilter()
      this.intake.type = 'lowpass'
      this.intake.frequency.value = 370
      this.intake.Q.value = -3
      this.motorGain = ac.createGain()
      this.motorGain.gain.value = 0.075
      this.intake.connect(this.motorGain).connect(this.master)
      this.engine = ac.createOscillator()
      const sin = Float32Array.of(0, 0.68, 0.91, 0.25, 0.44, 0.18, 0.054, 0.076, 0.04, 0.018)
      this.engine.setPeriodicWave(ac.createPeriodicWave(new Float32Array(sin.length), sin))
      this.engine.frequency.value = 38
      this.engine.connect(this.intake)
      this.engine.start()

      // Uneven firing at idle, with no sudden phase jump on a shift.
      const vibration = ac.createOscillator()
      const depth = ac.createGain()
      vibration.frequency.value = 7.9
      depth.gain.value = 0.8
      vibration.connect(depth).connect(this.engine.frequency)
      vibration.start()

      const noise = ac.createBuffer(1, ac.sampleRate * 2, ac.sampleRate)
      const samples = noise.getChannelData(0)
      for (let i = 0; i < samples.length; i++) samples[i] = Math.random() * 2 - 1
      const wind = ac.createBufferSource()
      wind.buffer = noise
      wind.loop = true
      const band = (hz: number, q: number): [BiquadFilterNode, GainNode] => {
        const filter = ac.createBiquadFilter(), gain = ac.createGain()
        filter.type = 'bandpass'
        filter.frequency.value = hz
        filter.Q.value = q
        gain.gain.value = 0
        wind.connect(filter).connect(gain).connect(this.master)
        return [filter, gain]
      }
      ;[this.tire, this.tireGain] = band(820, 0.83)
      ;[this.jet, this.jetGain] = band(300, 0.68)
      wind.start()
      this.mute(this.muted)
    }
    if (this.context.state === 'suspended') void this.context.resume().catch(() => {})
  }

  mute(muted: boolean) {
    this.muted = muted
    if (this.context) this.master.gain.setTargetAtTime(muted ? 0 : 0.7, this.context.currentTime, 0.025)
  }

  update(ride: Ride) {
    const ac = this.context
    if (!ac || ac.state !== 'running') return
    const time = ac.currentTime
    const dt = Math.max(time - this.lastTime, 1 / 240)
    this.lastTime = time
    if (this.previousGear !== ride.gear) this.shiftAt = time
    this.previousGear = ride.gear
    const load = Math.min(1, Math.max(0, (ride.speed - this.previousSpeed) / (dt * 7)))
    this.previousSpeed = ride.speed
    this.throttle += (load - this.throttle) * (1 - Math.exp(-dt * 7))
    const rpm = ride.rpm
    const speed = Math.min(1, ride.speed / 53)
    const boost = ride.boosting ? 1 : 0
    const torque = 1 - 0.52 * Math.exp(-17 * (time - this.shiftAt))
    const mod = (param: AudioParam, to: number, response = 0.052) =>
      param.setTargetAtTime(to, time, response)
    mod(this.engine.frequency, 24 + rpm * 95 + ride.drift * 6 + boost * 5, 0.025)
    mod(this.intake.frequency, 245 + rpm * 390 + this.throttle * 230 + boost * 150)
    mod(this.motorGain.gain, (0.054 + rpm * 0.054 + this.throttle * 0.036) * torque, 0.024)
    const corner=Math.min(1,Math.abs(ride.latAccel)/10)*speed
    const brake=Math.max(0,-ride.longAccel/16)*speed
    const skid=ride.rearSlip*speed
    mod(this.tire.frequency, 680 + speed * 490 + skid*605 + corner*220 + brake*190)
    mod(this.tireGain.gain, speed*.048+corner*.027+brake*.056+skid*.104+ride.impact*.16,.028)
    mod(this.jet.frequency, 220 + speed * 250 + boost * 260)
    mod(this.jetGain.gain, boost * .14 + speed*speed * .078)
  }
}
