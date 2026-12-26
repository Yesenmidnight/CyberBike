import { MathUtils, Object3D, PerspectiveCamera, Raycaster, Vector3 } from 'three'
import type { PlayerInput } from './PlayerInput'
import type { TrackSurface } from './TrackSurface'

export const wrapAngle = (a: number) => Math.atan2(Math.sin(a), Math.cos(a))
const up = new Vector3(0,1,0)

export class ShoulderCamera {
  yaw = 0
  pitch = .20
  distance = 3.25
  private goalYaw = 0
  private goalPitch = this.pitch
  private goalDistance = this.distance
  private followDelay = 0
  private ray = new Raycaster()
  private centre = new Vector3()
  private right = new Vector3()
  private back = new Vector3()
  private probe = new Vector3()
  private offset = new Vector3()
  private clearance = 20
  /** Actual orbit radius after rail / road clearance. */
  get armLength() { return this.clearance }
  private mounted = 0
  private tucked = 0
  private initial = true
  private oldNear: number
  private oldFov: number
  constructor(readonly camera: PerspectiveCamera, private track: TrackSurface,
              readonly colliders: Object3D[] = []) {
    this.oldNear = camera.near; this.oldFov = camera.fov
    if (camera.view?.enabled) camera.clearViewOffset()
    camera.near = Math.min(.055, this.oldNear)
  }
  orbit(yaw: number, pitch: number, distance: number) {
    this.yaw = this.goalYaw = yaw
    this.pitch = this.goalPitch = MathUtils.clamp(pitch, -.36, 1.23)
    this.distance = this.goalDistance = MathUtils.clamp(distance, 1.2, 8)
    this.initial = true
    this.followDelay = 2.5
  }
  turn(angle: number) {
    this.goalYaw += angle
    this.yaw += angle
  }
  input(dt: number, input: PlayerInput, bikeYaw?: number) {
    this.followDelay -= dt
    if (input.dx || input.dy) this.followDelay = 2.15
    this.goalYaw -= input.dx * .0055
    this.goalPitch = MathUtils.clamp(this.goalPitch + input.dy * .004, -.36, 1.23)
    this.goalDistance = MathUtils.clamp(this.goalDistance+input.zoom, 1.2, 8)
    input.dx = input.dy = input.zoom = 0
    if (bikeYaw !== undefined && this.followDelay < 0)
      this.goalYaw += wrapAngle(bikeYaw-this.goalYaw) * (1-Math.exp(-5*dt))
    this.yaw += wrapAngle(this.goalYaw-this.yaw) * (1-Math.exp(-24*dt))
    this.pitch = MathUtils.damp(this.pitch,this.goalPitch,24,dt)
    this.distance = MathUtils.damp(this.distance,this.goalDistance,15,dt)
  }
  update(dt: number, p: Vector3, s: number, turbo: number, riding: boolean, low: boolean, speed=0) {
    const camera = this.camera
    const portrait = MathUtils.clamp(1.13-camera.aspect,0,.77)
    this.mounted = this.initial ? Number(riding) : MathUtils.damp(this.mounted,Number(riding),7,dt)
    const sx=Math.sin(this.yaw), cz=Math.cos(this.yaw)
    // Follow the grade when mounted, including during a camera orbit.
    const n=this.track.sample(s).normal
    const grade=-(sx*n.x+cz*n.z)/Math.max(.25,n.y)
    const pitch = this.pitch + (Math.atan(grade)+.013)*this.mounted
    const cp = Math.cos(pitch)
    this.right.set(cz,0,-sx)
    this.back.set(sx*cp, Math.sin(pitch), cz*cp)
    const center = this.centre.copy(p)
    this.tucked = this.initial ? Number(low) : MathUtils.damp(this.tucked,Number(low),12,dt)
    center.y += 1.06+.28*this.mounted-.26*this.tucked
    // As in race mode, the close chase arm starts at the back of the
    // wheelbase. Rotate that anchor with an inspection drag to keep the
    // foremost wheel clear of the near plane when viewed from the front.
    const offset=.9205*this.mounted
    center.x+=sx*offset
    center.z+=cz*offset
    center.y+=grade*offset
    center.addScaledVector(this.right, (.37-.28*this.mounted)*(1-portrait))
    // Blend to a separate close chase radius, keeping the walking zoom for dismount.
    const speedRatio = MathUtils.smoothstep(speed,4,49)
    const chase = MathUtils.clamp(3.08+(this.distance-3.25)*.3+.08*speedRatio-.13*turbo,2.95,3.2)
    const distance = MathUtils.lerp(this.distance+portrait*.88,chase,this.mounted)
    let safe = distance
    // Five parallel feelers cover the centre and near-plane margins.
    if (this.colliders.length) {
      this.ray.far = distance+.14
      for (let i=0; i<5; i++) {
        this.probe.copy(center)
        if (i) this.probe.addScaledVector(i<3 ? this.right : up, i%2 ? .115 : -.115)
        this.ray.set(this.probe, this.back)
        const hit = this.ray.intersectObjects(this.colliders, true)[0]
        if (hit) safe = Math.min(safe,hit.distance-.16)
      }
    }
    // Traverse the local road, including steep banks. Ignore upper decks during a fall.
    if (this.back.y < .35) {
      for (let d=.36; d<=safe+.18; d+=.18) {
        this.probe.copy(center).addScaledVector(this.back,Math.min(safe,d))
        const ground = this.track.contact(this.probe,s)
        if (ground && center.y > ground.height && this.probe.y-ground.height < .13) {
          safe = Math.min(safe,d-.18); break
        }
      }
    }
    safe = Math.max(.12,safe)
    this.clearance = safe < this.clearance || this.initial ? safe :
      MathUtils.damp(this.clearance,safe,7,dt)
    const desired = this.offset.copy(this.back).multiplyScalar(this.clearance)
    camera.position.copy(center).add(desired)
    camera.up.copy(up); camera.lookAt(center)
    const fov = (riding ? 56+6*speedRatio+6*turbo : 48+10*turbo) + 6*portrait
    camera.fov = this.initial ? fov : MathUtils.damp(camera.fov,fov,7,dt)
    camera.updateProjectionMatrix(); camera.updateMatrixWorld()
    this.initial = false
  }
  dispose() {
    this.camera.near = this.oldNear; this.camera.fov = this.oldFov
    this.camera.updateProjectionMatrix()
  }
}
