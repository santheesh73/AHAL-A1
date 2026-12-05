import { add } from '@/util/math';

export function total(xs: number[]) {
  return add(add(0, xs[0]), xs[1]);
}
