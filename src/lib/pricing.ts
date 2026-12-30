export type BillingCycleId = "1m" | "3m" | "6m" | "12m";

export interface BillingCycleOption {
  id: BillingCycleId;
  label: string;
  shortLabel: string;
  months: number;
  badge?: string;
  starterPrice: number;
  starterRegular: number;
  growthPrice: number;
  growthRegular: number;
}

export const BILLING_CYCLES: BillingCycleOption[] = [
  {
    id: "1m",
    label: "1 Month",
    shortLabel: "1M",
    months: 1,
    starterPrice: 499,
    starterRegular: 499,
    growthPrice: 999,
    growthRegular: 999,
  },
  {
    id: "3m",
    label: "3 Months",
    shortLabel: "3M",
    months: 3,
    badge: "Save 33%",
    starterPrice: 999,
    starterRegular: 1497,
    growthPrice: 1999,
    growthRegular: 2997,
  },
  {
    id: "6m",
    label: "6 Months",
    shortLabel: "6M",
    months: 6,
    badge: "Save 47%",
    starterPrice: 1599,
    starterRegular: 2994,
    growthPrice: 2999,
    growthRegular: 5994,
  },
  {
    id: "12m",
    label: "1 Year",
    shortLabel: "1Y",
    months: 12,
    badge: "Limited Offer",
    starterPrice: 2999,
    starterRegular: 5988,
    growthPrice: 4999,
    growthRegular: 11988,
  },
];
