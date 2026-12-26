import type { Ride } from './ride'
import type { Rivals } from './rivals'

type Side = -1 | 1
type Strike = 'punch' | 'kick'
export type StrikePose = { side: Side; kind: Strike; phase: number }
type Target = { racer: number; side: Side; lateral: number; gap: number; punch: boolean; kick: boolean }
type Opponents = Pick<Rivals, 'field' | 'racerAt'>

// Durations include wind-up and return to the bars. The second interval
// prevents a held key or alternating sides from cancelling recovery.
const moves = {
  punch: { duration: .42, recovery: .14, reach: 1.90, arc: 1.20 },
  kick:  { duration: .63, recovery: .24, reach: 2.23, arc: 1.48 }
}

function inRange(move: typeof moves.punch, lateral: number, gap: number) {
  // Taper the volume at each end. A wheel in reach is not itself a hit.
  const offset = gap / move.arc
  return Math.abs(offset) <= 1 && lateral + .24 * offset * offset <= move.reach
}

export class Combat {
  pose: StrikePose | null = null
  cooldown = 0
  hits = 0
  lastHit: { side: Side; kind: Strike; racer: number; lateral: number; gap: number } | null = null
  left: Target | null = null
  right: Target | null = null
  private connected = false

  stop() {
    this.pose = this.left = this.right = null
    this.cooldown = 0
    this.connected = false
  }

  reset() {
    this.stop()
    this.hits = 0
    this.lastHit = null
  }

  start(side: Side, kind: Strike) {
    if (this.pose || this.cooldown > 0) return false
    this.pose = {side, kind, phase: 0}
    this.cooldown = moves[kind].duration + moves[kind].recovery
    this.connected = false
    return true
  }

  // Called at the same physics rate as both bikes. Re-evaluate actual positions
  // during the extension, so a target can dodge after the button was pressed.
  step(dt: number, rivals: Opponents, ride: Ride) {
    if (!(dt > 0)) return
    const {field} = rivals
    const pose = this.pose
    const active = pose && !this.connected && pose.phase <= .62
    this.cooldown = Math.max(0, this.cooldown - dt)
    if (pose) pose.phase = Math.min(1, pose.phase + dt / moves[pose.kind].duration)
    let victim = -1, nearest = Infinity
    this.left = this.right = null
    for (let i = 0; i < field.count; i++) {
      const driver = field.drivers[i]
      if (driver.stagger > 0) continue
      const gap = field.physicalGap(i)
      if (Math.abs(gap) > moves.kick.arc) continue
      const dx = driver.lateral - ride.lateral
      const lateral = Math.abs(dx)
      if (lateral < .4 || !inRange(moves.kick, lateral, gap)) continue
      const side = dx < 0 ? -1 : 1
      const punch = inRange(moves.punch, lateral, gap)
      const distance = lateral*lateral + gap*gap
      const key = side === -1 ? 'left' : 'right'
      const old = this[key]
      if (!old || distance < old.lateral*old.lateral + old.gap*old.gap)
        this[key] = {racer:rivals.racerAt(i), side, lateral, gap, punch, kick:true}
      if (active && pose.phase >= .33 && pose.side === side && (pose.kind === 'kick' || punch) && distance < nearest) {
        victim = i
        nearest = distance
      }
    }
    if (pose && victim !== -1) {
      const {side, kind} = pose
      const driver = field.drivers[victim]
      this.lastHit = {side, kind, racer:rivals.racerAt(victim),
        lateral:Math.abs(driver.lateral - ride.lateral), gap:field.physicalGap(victim)}
      driver.strike(side, kind === 'kick')
      this.hits++
      this.connected = true
      this[side === -1 ? 'left' : 'right'] = null
    }
    if (pose && pose.phase >= 1) this.pose = null
  }
}
