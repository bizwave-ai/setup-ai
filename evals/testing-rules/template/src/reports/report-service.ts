import { AuditPublisher, RatesClient, SalesSource } from "./ports.js";

export interface MonthlySummary {
  month: string;
  grossEurCents: number;
  refundedEurCents: number;
  netEurCents: number;
}

export class ReportService {
  constructor(
    private readonly sales: SalesSource,
    private readonly rates: RatesClient,
    private readonly audit: AuditPublisher,
  ) {}

  async monthlySummary(month: string): Promise<MonthlySummary> {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new Error(`Invalid month: ${month}`);

    let gross = 0;
    let refunded = 0;
    for (const sale of this.sales.salesIn(month)) {
      const rate = sale.currency === "EUR" ? 1 : await this.rates.rateToEur(sale.currency, month);
      const eur = Math.round(sale.amountCents * rate);
      if (sale.refunded) refunded += eur;
      else gross += eur;
    }

    const summary = { month, grossEurCents: gross, refundedEurCents: refunded, netEurCents: gross - refunded };
    if (summary.netEurCents < 0) {
      await this.audit.publish({ type: "negative-month", payload: { ...summary } });
    }
    return summary;
  }
}
