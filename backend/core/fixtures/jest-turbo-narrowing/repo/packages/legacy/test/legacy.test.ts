import { total } from '@acme/core';

export function checkLegacy() {
  return total([]) === 0;
}
