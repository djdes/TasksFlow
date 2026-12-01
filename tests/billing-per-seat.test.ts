/** Якорь «≈ 33 ₽ за сотрудника» в карточке тарифа на лендинге. */
import { describe, expect, it } from "vitest";
import { perSeatRub } from "../shared/billing";
import { PLANS } from "../shared/plans";

describe("perSeatRub", () => {
  it("делит месячную цену на лимит людей и округляет вверх", () => {
    expect(perSeatRub(990, PLANS.team.maxUsers)).toBe(33);
    expect(perSeatRub(1000, 30)).toBe(34);
  });

  it("у тарифа без лимита, без цены или с нулевой ценой — ничего", () => {
    expect(perSeatRub(5000, PLANS.business.maxUsers)).toBeNull();
    expect(perSeatRub(null, 30)).toBeNull();
    expect(perSeatRub(0, 30)).toBeNull();
    expect(perSeatRub(990, 0)).toBeNull();
  });
});
