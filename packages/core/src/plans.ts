import type { PlanId } from "./types";

export interface Plan {
  id: PlanId;
  name: string;
  monthlyRequests: number;
  monthlyPriceUsd: number;
  annualMonthlyPriceUsd: number;
}

export const PLANS: Record<PlanId, Plan> = {
  free: {
    id: "free",
    name: "Free Dev",
    monthlyRequests: 25_000,
    monthlyPriceUsd: 0,
    annualMonthlyPriceUsd: 0,
  },
  pro: {
    id: "pro",
    name: "Pro Builder",
    monthlyRequests: 250_000,
    monthlyPriceUsd: 29,
    annualMonthlyPriceUsd: 24,
  },
  team: {
    id: "team",
    name: "Team Growth",
    monthlyRequests: 1_500_000,
    monthlyPriceUsd: 149,
    annualMonthlyPriceUsd: 119,
  },
};
