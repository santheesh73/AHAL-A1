import { Mailer } from './mailer';
import { Signup } from './signup';

export function boot() {
  const signup = new Signup(new Mailer());
  return signup;
}
