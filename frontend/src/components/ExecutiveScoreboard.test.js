/**
 * @jest-environment jsdom
 */
import { executiveLeadRegisterPath } from "./ExecutiveScoreboard";

test("executiveLeadRegisterPath builds field → register chain URL", () => {
  expect(executiveLeadRegisterPath("Amit", { month: "2026-11", from: "field" }))
    .toBe("/leads?executive=Amit&month=2026-11&from=field");
  expect(executiveLeadRegisterPath("Devang", { year: "2026", from: "field" }))
    .toBe("/leads?executive=Devang&year=2026&from=field");
  expect(executiveLeadRegisterPath("")).toBe("/leads");
});
