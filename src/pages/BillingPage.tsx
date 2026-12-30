import { load } from "@cashfreepayments/cashfree-js";
import React, { useState, useEffect } from "react";
import {
  ShieldCheck,
  Check,
  AlertCircle,
  CreditCard,
  ExternalLink,
  Zap,
  Loader2,
  Download,
  Building2,
  History,
  Banknote,
} from "lucide-react";
import { api } from "../lib/api";
import { supabase } from "../lib/supabase";
import { BILLING_CYCLES, BillingCycleId } from "../lib/pricing";
import { Gym } from "../types";

export const BillingPage: React.FC = () => {
  const [gym, setGym] = useState<Gym | null>(null);
  const [currentStatus, setCurrentStatus] = useState("");
  const [currentPlan, setCurrentPlan] = useState("");
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [checkoutLoading, setCheckoutLoading] = useState(false);
  const [selectedCycleId, setSelectedCycleId] = useState<BillingCycleId>("12m");
  const activeCycle = BILLING_CYCLES.find((c) => c.id === selectedCycleId) || BILLING_CYCLES[0];

  useEffect(() => {
    const fetchGym = async () => {
      const currentGym = await api.getCurrentGym();
      if (currentGym) {
        setGym(currentGym);
        setCurrentStatus(currentGym.subscription_status || "trial");
        setCurrentPlan(currentGym.subscription_plan || "Starter");

        // Capture Cashfree return URL feedback and store subscription_id for cancellation
        const hashQuery = window.location.hash.split("?")[1] || "";
        const searchParams = new URLSearchParams(hashQuery || window.location.search);
        const returnedSubId = searchParams.get("subscription_id");
        const returnedStatus = searchParams.get("subscription_status");
        const returnedPlan = searchParams.get("plan_name");

        if (returnedSubId) {
          localStorage.setItem(`cashfree_sub_id_${currentGym.id}`, returnedSubId);
        }
        if (returnedStatus === "ACTIVE") {
          setToastMessage(
            `${returnedPlan || currentGym.subscription_plan || "Subscription"} plan activated via Cashfree AutoPay!`,
          );
          setTimeout(() => setToastMessage(null), 6000);
        }
      }
      setLoading(false);
    };
    fetchGym();
  }, []);

  const daysRemainingInTrial = () => {
    if (!gym || currentStatus !== "trial") return 0;
    const ends = new Date(gym.trial_ends_at).getTime();
    const now = new Date().getTime();
    const diff = Math.ceil((ends - now) / (1000 * 60 * 60 * 24));
    return Math.max(0, diff);
  };

  const handleTriggerCashfree = async (planName: string, amount: number, months: number) => {
    if (!gym || checkoutLoading) return;

    // During an active 30-day Free Trial, 1-month Starter is included free; multi-month offers & Growth require checkout
    if (planName === "Starter" && months === 1 && currentStatus === "trial" && daysRemainingInTrial() > 0) {
      setCheckoutLoading(true);
      await api.updateGymProfile(gym.id, { subscription_plan: planName });
      setCurrentPlan(planName);
      setToastMessage(
        `Starter plan active on your Free Trial — ₹0 due today (${daysRemainingInTrial()} days left).`,
      );
      setTimeout(() => setToastMessage(null), 6000);
      setCheckoutLoading(false);
      return;
    }

    setCheckoutLoading(true);

    try {
      // 1. Create the Cashfree Subscription Session on the backend
      const createRes = await fetch("/api/create-cashfree-session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          gym_id: gym.id,
          plan_name: planName,
          amount,
          intervals: months,
          interval_type: "MONTH",
          owner_name: gym.owner_name,
          owner_email: `${gym.slug}@getownerhq.in`,
          owner_mobile: gym.owner_mobile,
        }),
      });

      const createData = await createRes.json();

      if (
        !createRes.ok ||
        !createData.success ||
        !createData.subscription_session_id
      ) {
        console.error("Cashfree subscription creation failed:", createData);

        alert(
          `Cashfree Subscription Initialization Failed: ${
            createData.message || "Server credentials or network error"
          }`,
        );

        return;
      }

      // 2. Load Cashfree JS SDK AFTER we know the required mode
      const cashfree = await load({
        mode: createData.mode || "sandbox",
      });

      if (!cashfree) {
        throw new Error("Cashfree SDK failed to load");
      }

      // 3. Open Cashfree Subscription Checkout
      const checkoutOptions = {
        subsSessionId: createData.subscription_session_id,
        redirectTarget: "_self",
      };

      console.log("Cashfree subscription checkout starting:", {
        mode: createData.mode,
        subscription_id: createData.subscription_id,
        subscription_session_id: createData.subscription_session_id,
        checkoutOptions,
      });

      const result = await cashfree.subscriptionsCheckout(checkoutOptions);

      console.log("CASHFREE CHECKOUT RESULT:", result);

      if (result?.error) {
        console.error("Cashfree checkout error:", result.error);

        alert(
          `Cashfree Checkout Error: ${
            result.error.message || "Checkout could not be opened."
          }`,
        );

        return;
      }

      console.log("Cashfree subscription checkout opened successfully.");
    } catch (err: any) {
      console.error("Cashfree subscription checkout error:", err);

      alert(
        `Subscription payment flow encountered an error: ${
          err?.message || "Please try again."
        }`,
      );
    } finally {
      setCheckoutLoading(false);
    }
  };

  const handleCancelSubscription = async () => {
    if (!gym) return;
    if (
      confirm(
        "Are you sure you want to cancel your gym subscription? Your members will remain saved, but the dashboard will become read-only at the end of your billing cycle.",
      )
    ) {
      const storedSubId = localStorage.getItem(`cashfree_sub_id_${gym.id}`);
      const { data: sessionData } = await supabase.auth.getSession();
      const accessToken = sessionData?.session?.access_token;

      if (accessToken) {
        await fetch("/api/create-cashfree-session", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${accessToken}`,
          },
          body: JSON.stringify({
            action: "cancel",
            gym_id: gym.id,
            subscription_id: storedSubId || undefined,
          }),
        }).catch(() => {});
      }

      await api.updateGymProfile(gym.id, { subscription_status: "cancelled" });
      localStorage.removeItem(`cashfree_sub_id_${gym.id}`);
      setCurrentStatus("cancelled");
      setToastMessage("Subscription cancelled. You can reactivate anytime.");
      setTimeout(() => setToastMessage(null), 5000);
    }
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center p-12">
        <Loader2 className="w-8 h-8 text-brand-500 animate-spin" />
      </div>
    );
  }

  if (!gym) return null;

  return (
    <div className="space-y-6 max-w-5xl mx-auto pb-12">
      {/* Header */}
      <div>
        <h1 className="text-2xl font-extrabold text-slate-900 tracking-tight">
          Billing & Subscription
        </h1>
        <p className="text-sm font-medium text-slate-500">
          Manage your plan, payment methods, and invoices.
        </p>
      </div>

      {toastMessage && (
        <div className="p-3 bg-emerald-50 text-emerald-800 border border-emerald-200 font-bold text-sm rounded-xl flex items-center justify-between shadow-sm">
          <span>{toastMessage}</span>
          <button
            onClick={() => setToastMessage(null)}
            className="text-emerald-800 hover:text-emerald-900">
            ✕
          </button>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Left Column: Current Plan & Tiers */}
        <div className="lg:col-span-2 space-y-6">
          {/* Current Subscription Card — dark navy per spec */}
          <div className="bg-navy-975 text-white rounded-2xl p-6 shadow-soft-dark border border-navy-600 flex flex-col md:flex-row items-start md:items-center justify-between gap-6">
            <div>
              <div className="flex items-center gap-2 mb-3">
                <span className="text-[10px] font-mono font-bold uppercase tracking-wider bg-brand-500/20 text-brand-300 border border-brand-500/30 px-2.5 py-1 rounded-full">
                  Plan: {currentPlan}
                </span>
                <span
                  className={`text-[10px] font-mono font-bold uppercase tracking-wider px-2.5 py-1 rounded-full border ${currentStatus === "active" ? "bg-emerald-500/20 text-emerald-300 border-emerald-500/30" : currentStatus === "trial" ? "bg-amber-500/20 text-amber-300 border-amber-500/30" : "bg-red-500/20 text-red-300 border-red-500/30"}`}>
                  Status: {currentStatus}
                </span>
              </div>

              <h2 className="text-xl font-extrabold tracking-tight mb-1">
                {currentStatus === "trial"
                  ? `Free Trial Ends in ${daysRemainingInTrial()} Days`
                  : currentStatus === "active"
                    ? "Active Monthly Subscription"
                    : "Subscription Expired (Read-Only)"}
              </h2>
              <p className="text-sm text-slate-400 font-medium">
                {currentStatus === "trial"
                  ? "Upgrade now to prevent losing write access to your dashboard."
                  : "Your next billing cycle triggers automatically via Cashfree AutoPay."}
              </p>
            </div>

            {currentStatus === "active" && (
              <button
                onClick={handleCancelSubscription}
                className="text-xs font-bold text-red-300 hover:text-red-200 border border-red-900/50 px-4 py-2 rounded-xl bg-red-950/30 transition-colors whitespace-nowrap">
                Cancel Plan
              </button>
            )}
          </div>

          {/* Billing Cycle Selector */}
          <div className="flex flex-wrap items-center gap-2">
            {BILLING_CYCLES.map((cycle) => {
              const isSelected = cycle.id === selectedCycleId;
              return (
                <button
                  key={cycle.id}
                  type="button"
                  onClick={() => setSelectedCycleId(cycle.id)}
                  className={`px-3.5 py-2 rounded-xl text-xs font-bold transition-all flex items-center gap-2 border ${
                    isSelected
                      ? "bg-slate-900 dark:bg-white text-white dark:text-slate-900 border-slate-900 dark:border-white shadow-sm"
                      : "bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:border-brand-400"
                  }`}
                >
                  <span>{cycle.label}</span>
                  {cycle.badge && (
                    <span
                      className={`text-[10px] px-2 py-0.5 rounded-full font-extrabold ${
                        isSelected
                          ? "bg-brand-500 text-white"
                          : "bg-emerald-50 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                      }`}
                    >
                      {cycle.badge}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          {/* Pricing Tiers Grid */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            {/* Starter Plan */}
            <div
              className={`bg-white dark:bg-slate-900 p-6 rounded-2xl border ${currentPlan === "Starter" && currentStatus === "active" ? "border-2 border-brand-500 shadow-md ring-2 ring-brand-500/20" : "border-slate-200 dark:border-slate-800"} flex flex-col justify-between transition-colors`}>
              <div>
                <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
                  Starter
                </div>
                <h4 className="text-xl font-extrabold text-slate-900 dark:text-white">
                  Unlimited Members
                </h4>
                <div className="flex items-baseline gap-2 my-3">
                  <span className="text-3xl font-extrabold font-mono text-slate-900 dark:text-white">
                    ₹{activeCycle.starterPrice.toLocaleString("en-IN")}
                  </span>
                  {activeCycle.months > 1 && (
                    <span className="text-xs text-slate-400 line-through font-mono">
                      ₹{activeCycle.starterRegular.toLocaleString("en-IN")}
                    </span>
                  )}
                  <span className="text-xs font-medium text-slate-500 dark:text-slate-400">
                    / {activeCycle.label.toLowerCase()}
                  </span>
                </div>
                {activeCycle.months > 1 && (
                  <div className="text-[11px] font-bold text-emerald-600 dark:text-emerald-400 mb-3">
                    ₹{Math.round(activeCycle.starterPrice / activeCycle.months)}/mo · Save ₹{(activeCycle.starterRegular - activeCycle.starterPrice).toLocaleString("en-IN")}
                  </div>
                )}
                <ul className="space-y-2.5 text-xs font-medium text-slate-600 dark:text-slate-300 mb-6">
                  <li className="flex items-center gap-2">
                    <Check className="w-4 h-4 text-semantic-green" /> Unlimited
                    members & QR standee
                  </li>
                  <li className="flex items-center gap-2">
                    <Check className="w-4 h-4 text-semantic-green" /> Expiry,
                    dues & payment ledger
                  </li>
                  <li className="flex items-center gap-2">
                    <Check className="w-4 h-4 text-semantic-green" /> 1-Tap
                    manual WhatsApp reminders
                  </li>
                </ul>
              </div>
              <button
                onClick={() => handleTriggerCashfree("Starter", activeCycle.starterPrice, activeCycle.months)}
                disabled={checkoutLoading}
                className="w-full py-2.5 bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-200 font-bold text-sm rounded-xl hover:bg-slate-200 dark:hover:bg-slate-700 transition-colors shadow-sm disabled:opacity-50 flex items-center justify-center gap-2">
                {checkoutLoading ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : currentPlan === "Starter" && currentStatus === "active" && activeCycle.months === 1 ? (
                  "Current Plan"
                ) : (
                  `Select Starter (${activeCycle.shortLabel})`
                )}
              </button>
            </div>

            {/* Growth Plan */}
            <div
              className={`bg-white dark:bg-slate-900 p-6 rounded-2xl border-2 border-brand-500 shadow-md flex flex-col justify-between relative transition-colors`}>
              <div className="absolute -top-3 left-6 bg-gradient-brand text-white font-extrabold text-[9px] uppercase px-3 py-1 rounded-full shadow-glow-brand tracking-wider">
                Auto-Pilot · Recommended
              </div>
              <div>
                <div className="text-[10px] font-bold uppercase tracking-wider text-brand-600 dark:text-brand-400 mb-1 mt-1">
                  Growth
                </div>
                <h4 className="text-xl font-extrabold text-slate-900 dark:text-white">
                  WhatsApp Automation
                </h4>
                <div className="flex items-baseline gap-2 my-3">
                  <span className="text-3xl font-extrabold font-mono text-slate-900 dark:text-white">
                    ₹{activeCycle.growthPrice.toLocaleString("en-IN")}
                  </span>
                  {activeCycle.months > 1 && (
                    <span className="text-xs text-slate-400 line-through font-mono">
                      ₹{activeCycle.growthRegular.toLocaleString("en-IN")}
                    </span>
                  )}
                  <span className="text-xs font-medium text-slate-500">
                    / {activeCycle.label.toLowerCase()}
                  </span>
                </div>
                {activeCycle.months > 1 && (
                  <div className="text-[11px] font-bold text-emerald-600 dark:text-emerald-400 mb-3">
                    ₹{Math.round(activeCycle.growthPrice / activeCycle.months)}/mo · Save ₹{(activeCycle.growthRegular - activeCycle.growthPrice).toLocaleString("en-IN")}
                  </div>
                )}
                <ul className="space-y-2.5 text-xs font-medium text-slate-600 dark:text-slate-300 mb-6">
                  <li className="flex items-center gap-2">
                    <Check className="w-4 h-4 text-semantic-green" /> Everything
                    in Starter (Unlimited)
                  </li>
                  <li className="flex items-center gap-2">
                    <Check className="w-4 h-4 text-semantic-green" /> Automated
                    9 AM WhatsApp reminders
                  </li>
                  <li className="flex items-center gap-2">
                    <Check className="w-4 h-4 text-semantic-green" /> Revenue
                    analytics & Priority Support
                  </li>
                </ul>
              </div>
              <button
                onClick={() => handleTriggerCashfree("Growth", activeCycle.growthPrice, activeCycle.months)}
                disabled={checkoutLoading}
                className="btn-brand w-full disabled:opacity-50">
                {checkoutLoading ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : currentPlan === "Growth" && currentStatus === "active" && activeCycle.months === 1 ? (
                  "Current Plan"
                ) : (
                  `Upgrade to Growth (${activeCycle.shortLabel})`
                )}
              </button>
            </div>
          </div>
        </div>

        {/* Right Column: Methods & History */}
        <div className="space-y-6">
          {/* Payment Method */}
          <div className="bg-white rounded-2xl p-6 border border-slate-200 shadow-sm">
            <h3 className="text-sm font-extrabold text-slate-900 mb-4 flex items-center gap-2">
              <CreditCard className="w-4 h-4 text-slate-400" /> Payment Method
            </h3>

            {currentStatus === "active" ? (
              <div className="flex items-center justify-between p-3 bg-slate-50 border border-slate-100 rounded-xl">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-6 bg-navy-800 rounded flex items-center justify-center">
                    <span className="text-[8px] text-white font-bold tracking-wider">
                      UPI / CC
                    </span>
                  </div>
                  <div>
                    <div className="text-xs font-bold text-slate-900">
                      Cashfree AutoPay
                    </div>
                    <div className="text-[10px] text-slate-500 font-mono">
                      Linked to ID: {gym.id.slice(0, 8)}...
                    </div>
                  </div>
                </div>
                <div className="w-2 h-2 rounded-full bg-semantic-green"></div>
              </div>
            ) : (
              <div className="text-xs text-slate-500 font-medium p-4 bg-slate-50 border border-slate-100 rounded-xl text-center">
                No active payment method linked. Select a plan to set up UPI
                AutoPay or Card billing via Cashfree.
              </div>
            )}

            <div className="mt-4 flex items-center justify-center gap-3 grayscale opacity-60">
              <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">
                Secured by Cashfree Payments
              </span>
            </div>
          </div>

          {/* Billing History Placeholder */}
          <div className="bg-white rounded-2xl p-6 border border-slate-200 shadow-sm">
            <h3 className="text-sm font-extrabold text-slate-900 mb-4 flex items-center gap-2">
              <History className="w-4 h-4 text-slate-400" /> Billing History
            </h3>

            <div className="space-y-3">
              {/* Dummy row */}
              <div className="flex items-center justify-between p-3 bg-white border border-slate-100 rounded-xl hover:border-slate-200 transition-colors group cursor-default">
                <div>
                  <div className="text-xs font-bold text-slate-900">
                    {currentPlan} Plan
                  </div>
                  <div className="text-[10px] text-slate-500 font-mono mt-0.5">
                    {new Date().toLocaleDateString()}
                  </div>
                </div>
                <button
                  className="text-brand-600 opacity-0 group-hover:opacity-100 transition-opacity"
                  title="Download Invoice">
                  <Download className="w-4 h-4" />
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
