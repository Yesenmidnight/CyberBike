import type { RideAdapter } from './CharacterController'
import { Ride, presets } from '../ride'
import type { Track } from '../track'

/** Isolate free roaming from the competitive clock and storage. */
export function roamingVehicle(track:Track) {
  const ride=new Ride(track,null)
  ride.setHandling(presets.M2)
  const adapter:RideAdapter={
    begin({s,lateral}) { ride.reset(s); ride.lateral=lateral },
    step(dt,input,braking,driftPressed=false) {
      ride.step(dt,{
        gas:!braking && input.z>.12, brake:braking || input.z<-.12,
        turn:braking ? 0 : input.x, drift:!braking && (driftPressed || input.held('Space')),
        boost:!braking && input.turbo, cruise:false
      })
      return {s:ride.s,lateral:ride.lateral,speed:ride.speed,yaw:-ride.yaw,lean:ride.lean}
    },
    end(){ ride.reset(ride.s) }
  }
  return {ride,adapter}
}
