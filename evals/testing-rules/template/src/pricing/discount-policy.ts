import { Customer } from "./customer.js";

const TIER_RATES = { standard: 0, silver: 0.05, gold: 0.1 } as const;

export class DiscountPolicy {
  /** Returns the discount rate (0..0.25) for a customer and a subtotal in cents. */
  rateFor(customer: Customer, subtotalCents: number): number {
    let rate: number = TIER_RATES[customer.tier];
    if (customer.ordersLastYear >= 12) rate += 0.05;
    if (subtotalCents >= 50_000) rate += 0.05;
    return Math.min(rate, 0.25);
  }
}
