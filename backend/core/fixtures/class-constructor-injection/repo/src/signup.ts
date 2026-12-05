import { Mailer } from './mailer';

export class Signup {
  constructor(private mailer: Mailer) {}

  register(email: string) {
    return this.mailer.send(email);
  }
}
