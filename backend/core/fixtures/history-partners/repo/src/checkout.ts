import { addItem } from './cart';

export function checkout(cart: string[]) {
  return addItem(cart, 'fee');
}
