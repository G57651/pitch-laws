import { actorPointAt, type TacticActor } from './tactics';

const SAMPLE_HALF_WINDOW = 0.08;

export function actorMotionSpeed(actor: TacticActor, time: number): number {
  const firstTime = actor.waypoints[0]?.t ?? 0;
  const lastTime = actor.waypoints[actor.waypoints.length - 1]?.t ?? 0;
  const fromTime = Math.max(firstTime, time - SAMPLE_HALF_WINDOW);
  const toTime = Math.min(lastTime, time + SAMPLE_HALF_WINDOW);
  if (toTime - fromTime <= 0.001) return 0;
  const from = actorPointAt(actor, fromTime);
  const to = actorPointAt(actor, toTime);
  if (!from || !to) return 0;
  return Math.hypot(to.x - from.x, to.y - from.y) / (toTime - fromTime);
}

export function runBlendForSpeed(speed: number): number {
  if (!Number.isFinite(speed) || speed <= 0.15) return 0;
  if (speed >= 0.9) return 1;
  const t = (speed - 0.15) / 0.75;
  return t * t * (3 - 2 * t);
}

export function runCadenceForSpeed(speed: number): number {
  if (!Number.isFinite(speed) || speed <= 0) return 0;
  return Math.min(2.2, 1.1 + speed * 0.16);
}
