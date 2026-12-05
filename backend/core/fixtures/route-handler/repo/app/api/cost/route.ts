import { price } from '../../../src/service';

export async function GET() {
  return price('x');
}
