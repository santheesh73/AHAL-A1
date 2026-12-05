import { l7 } from '../src/l7';

export function checkFar() {
  return l7(1) === 8;
}
