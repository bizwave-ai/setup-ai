/** Exchange rates from the external FX API. */
export interface RatesClient {
  rateToEur(currency: string, month: string): Promise<number>;
}

/** Publishes audit events to the company message bus, consumed by the finance team. */
export interface AuditPublisher {
  publish(event: { type: string; payload: Record<string, unknown> }): Promise<void>;
}

export interface Sale {
  amountCents: number;
  currency: string;
  refunded: boolean;
}

export interface SalesSource {
  salesIn(month: string): Sale[];
}
