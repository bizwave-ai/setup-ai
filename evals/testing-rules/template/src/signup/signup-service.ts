import Stripe from "stripe";
import { UserRepository, User } from "../db/user-repository.js";
import { Mailer } from "../email/mailer.js";

export class SignupError extends Error {}

const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

export class SignupService {
  constructor(
    private readonly users: UserRepository,
    private readonly mailer: Mailer,
    private readonly stripe: Stripe = new Stripe(process.env.STRIPE_KEY ?? ""),
  ) {}

  async register(rawEmail: string): Promise<User> {
    const email = rawEmail.trim().toLowerCase();
    if (!EMAIL.test(email)) throw new SignupError("Invalid email");
    if (await this.users.findByEmail(email)) throw new SignupError("Email already registered");

    const customer = await this.stripe.customers.create({ email });
    const user = await this.users.insert(email, customer.id);
    await this.mailer.sendWelcome(email);
    return user;
  }
}
