export enum BeltState {
  Idle = 0,
  Running = 1,
  Paused = 2,
}

export interface WalkingPadStatus {
  beltState: BeltState;
  speed: number; // km/h
  averageSpeed: number; // km/h
  totalDistance: number; // meters
  elapsedTime: number; // seconds
  totalEnergy: number; // kcal
  heartRate: number; // bpm (0 if not available)
}
