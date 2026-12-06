import { Customer } from "./customer.js";
import { DiscountPolicy } from "./discount-policy.js";

export interface OrderLine {
  sku: string;
  unitPriceCents: number;
  quantity: number;
}

export interface Quote {
  subtotalCents: number;
  discountCents: number;
  taxCents: number;
  totalCents: number;
}

export class PriceCalculator {
  constructor(
    private readonly policy: DiscountPolicy,
    private readonly taxRate: number,
  ) {}

  quote(customer: Customer, lines: OrderLine[]): Quote {
    if (lines.length === 0) throw new Error("An order needs at least one line");
    for (const line of lines) {
      if (line.quantity <= 0) throw new Error(`Invalid quantity for ${line.sku}`);
    }
    const subtotalCents = lines.reduce((sum, l) => sum + l.unitPriceCents * l.quantity, 0);
    const discountCents = Math.round(subtotalCents * this.policy.rateFor(customer, subtotalCents));
    const taxCents = Math.round((subtotalCents - discountCents) * this.taxRate);
    return {
      subtotalCents,
      discountCents,
      taxCents,
      totalCents: subtotalCents - discountCents + taxCents,
    };
  }
}
