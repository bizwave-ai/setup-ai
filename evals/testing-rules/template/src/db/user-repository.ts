import pg from "pg";

export interface User {
  id: number;
  email: string;
  stripeCustomerId: string;
}

export class UserRepository {
  constructor(private readonly pool: pg.Pool) {}

  static fromEnv(): UserRepository {
    return new UserRepository(new pg.Pool({ connectionString: process.env.DATABASE_URL }));
  }

  async findByEmail(email: string): Promise<User | null> {
    const res = await this.pool.query(
      "SELECT id, email, stripe_customer_id FROM users WHERE email = $1",
      [email],
    );
    if (res.rowCount === 0) return null;
    const row = res.rows[0];
    return { id: row.id, email: row.email, stripeCustomerId: row.stripe_customer_id };
  }

  async insert(email: string, stripeCustomerId: string): Promise<User> {
    const res = await this.pool.query(
      "INSERT INTO users (email, stripe_customer_id) VALUES ($1, $2) RETURNING id",
      [email, stripeCustomerId],
    );
    return { id: res.rows[0].id, email, stripeCustomerId };
  }
}
