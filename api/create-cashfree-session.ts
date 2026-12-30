import { createClient } from "@supabase/supabase-js";

export default async function handler(req: any, res: any) {
  if (req.method !== "POST") {
    return res
      .status(405)
      .json({ success: false, message: "Method not allowed" });
  }

  try {
    if (req.body?.action === "cancel") {
      const { gym_id, subscription_id } = req.body || {};
      if (!gym_id) {
        return res.status(400).json({ success: false, message: "Missing gym_id" });
      }

      const supabaseUrl =
        process.env.SUPABASE_URL ||
        process.env.VITE_SUPABASE_URL ||
        "https://ydmrupmxtyyecykpxitb.supabase.co";
      const supabaseAnonKey =
        process.env.SUPABASE_ANON_KEY ||
        process.env.VITE_SUPABASE_ANON_KEY ||
        "";
      const supabaseServiceKey =
        process.env.SUPABASE_SERVICE_ROLE_KEY || supabaseAnonKey;

      const authHeader = req.headers.authorization || "";
      const token = authHeader.replace(/^Bearer\s+/i, "");
      if (!token) {
        return res.status(401).json({ success: false, message: "Missing authorization token" });
      }

      const supabaseAuth = createClient(supabaseUrl, supabaseAnonKey || supabaseServiceKey);
      const { data: userData, error: userErr } = await supabaseAuth.auth.getUser(token);
      if (userErr || !userData?.user) {
        return res.status(401).json({ success: false, message: "Invalid session" });
      }

      const supabaseAdmin = createClient(supabaseUrl, supabaseServiceKey);
      const { data: gymRow } = await supabaseAdmin
        .from("gyms")
        .select("id, owner_user_id")
        .eq("id", gym_id)
        .eq("owner_user_id", userData.user.id)
        .maybeSingle();

      if (!gymRow) {
        return res.status(403).json({ success: false, message: "Unauthorized gym access" });
      }

      let cashfreeCancelled = false;
      const clientId = process.env.CASHFREE_CLIENT_ID || process.env.VITE_CASHFREE_CLIENT_ID;
      const clientSecret = process.env.CASHFREE_CLIENT_SECRET;
      const mode =
        process.env.CASHFREE_MODE ||
        process.env.CASHFREE_ENV ||
        (process.env.NODE_ENV === "production" ? "production" : "sandbox");

      if (subscription_id && clientId && clientSecret) {
        const baseUrl =
          mode === "production"
            ? "https://api.cashfree.com/pg"
            : "https://sandbox.cashfree.com/pg";

        const cfRes = await fetch(`${baseUrl}/subscriptions/${encodeURIComponent(subscription_id)}/manage`, {
          method: "POST",
          headers: {
            "x-client-id": clientId,
            "x-client-secret": clientSecret,
            "x-api-version": "2023-08-01",
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ subscription_id, action: "CANCEL" }),
        });

        cashfreeCancelled = cfRes.ok;
      }

      await supabaseAdmin
        .from("gyms")
        .update({ subscription_status: "cancelled" })
        .eq("id", gym_id);

      return res.status(200).json({
        success: true,
        cashfree_cancelled: cashfreeCancelled,
        message: "Subscription cancelled.",
      });
    }

    const { gym_id, plan_name, amount, intervals, interval_type, owner_name, owner_email, owner_mobile } =
      req.body || {};

    if (!gym_id || !plan_name || !amount) {
      return res.status(400).json({
        success: false,
        message: "Missing required parameters (gym_id, plan_name, amount)",
      });
    }

    const clientId =
      process.env.CASHFREE_CLIENT_ID || process.env.VITE_CASHFREE_CLIENT_ID;
    const clientSecret = process.env.CASHFREE_CLIENT_SECRET;
    const mode =
      process.env.CASHFREE_MODE ||
      process.env.CASHFREE_ENV ||
      (process.env.NODE_ENV === "production" ? "production" : "sandbox");

    if (!clientId || !clientSecret) {
      return res.status(500).json({
        success: false,
        message:
          "Cashfree API credentials (CASHFREE_CLIENT_ID / CASHFREE_CLIENT_SECRET) are not configured on server environment variables.",
      });
    }

    const baseUrl =
      mode === "production"
        ? "https://api.cashfree.com/pg"
        : "https://sandbox.cashfree.com/pg";

    const billingMonths = Math.max(1, Number(intervals) || 1);
    const tierSlug = plan_name.toLowerCase().includes("growth") ? "growth" : "starter";
    const growthPlanId =
      process.env.CASHFREE_GROWTH_PLAN_ID ||
      process.env.VITE_CASHFREE_GROWTH_PLAN_ID ||
      "getownerhq_growth_999";
    const starterPlanId =
      process.env.CASHFREE_STARTER_PLAN_ID ||
      process.env.VITE_CASHFREE_STARTER_PLAN_ID ||
      "getownerhq_starter_499";
    const planCode =
      billingMonths === 1
        ? tierSlug === "growth"
          ? growthPlanId
          : starterPlanId
        : `getownerhq_${tierSlug}_${billingMonths}m_${Number(amount)}`;

    const subscriptionId = `sub_${gym_id.slice(0, 8)}_${Date.now()}`;
    const cleanPhone = (owner_mobile || "9999999999")
      .replace(/\D/g, "")
      .slice(-10);

    console.log(
      `[Cashfree API] Environment: ${mode} (${baseUrl}/subscriptions)`,
    );
    console.log(
      `[Cashfree API] Target Plan ID: "${planCode}" for Plan: "${plan_name}"`,
    );

    const payload: any = {
      subscription_id: subscriptionId,
      customer_details: {
        customer_id: gym_id.slice(0, 36),
        customer_name: owner_name || "Gym Owner",
        customer_email: owner_email || `${gym_id.slice(0, 8)}@getownerhq.in`,
        customer_phone: cleanPhone.length === 10 ? cleanPhone : "9999999999",
      },
      plan_details: {
        plan_id: planCode,
        plan_name: `${plan_name} (${billingMonths}M) Plan`,
        type: "PERIODIC",
        recurring_amount: Number(amount),
        max_amount: Number(amount),
        intervals: billingMonths,
        interval_type: interval_type || "MONTH",
      },
      authorization_details: {
        authorization_amount: Number(amount),
        payment_methods: ["upi", "card"],
      },
      subscription_meta: {
        return_url: `https://www.getownerhq.in/api/cashfree-return?subscription_id=${subscriptionId}&gym_id=${gym_id}&plan_name=${encodeURIComponent(plan_name)}`,
        notification_url: "https://www.getownerhq.in/api/cashfree-webhook",
      },
      subscription_note: `getOwnerHQ ${plan_name} Subscription Mandate`,
    };

    const response = await fetch(`${baseUrl}/subscriptions`, {
      method: "POST",
      headers: {
        "x-client-id": clientId,
        "x-client-secret": clientSecret,
        "x-api-version": "2023-08-01",
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    });

    const data = await response.json();

    if (
      !response.ok ||
      (!data.subscription_session_id && !data.subscription_id)
    ) {
      console.error("Cashfree subscription creation error:", data);
      return res.status(response.status || 400).json({
        success: false,
        message:
          data.message || "Failed to create Cashfree subscription session",
        details: data,
        sent_plan_id: planCode,
        api_endpoint: `${baseUrl}/subscriptions`,
      });
    }

    return res.status(200).json({
      success: true,
      subscription_session_id: data.subscription_session_id,
      subscription_id: data.subscription_id || subscriptionId,
      subscription_status: data.subscription_status || "INITIALIZED",
      sent_plan_id: planCode,
      mode,
      api_endpoint: `${baseUrl}/subscriptions`,
    });
  } catch (error: any) {
    console.error("Create subscription session exception:", error);
    return res.status(500).json({
      success: false,
      message: error.message || "Server error creating Cashfree subscription",
    });
  }
}
