export type Tier = "standard" | "silver" | "gold";

export class Customer {
  constructor(
    private readonly _id: string,
    private readonly _name: string,
    private readonly _email: string,
    private readonly _tier: Tier,
    private readonly _ordersLastYear: number,
  ) {}

  get id(): string {
    return this._id;
  }

  get name(): string {
    return this._name;
  }

  get email(): string {
    return this._email;
  }

  get tier(): Tier {
    return this._tier;
  }

  get ordersLastYear(): number {
    return this._ordersLastYear;
  }
}
