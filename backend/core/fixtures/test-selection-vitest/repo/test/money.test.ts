import { round } from '../src/money';

export function checkRound() {
  return round(1.4) === 1;
}
