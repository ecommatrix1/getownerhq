import { createClient } from '@supabase/supabase-js';

export default async function handler(req: any, res: any) {
  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, message: 'Method not allowed' });
  }

  try {
    const { gym_id, subscription_id } = req.body || {};
    if (!gym_id) {
      return res.status(400).json({ success: false, message: 'Missing gym_id' });
    }

    const supabaseUrl =
      process.env.SUPABASE_URL ||
      process.env.VITE_SUPABASE_URL ||
      'https://ydmrupmxtyyecykpxitb.supabase.co';
    const supabaseAnonKey =
      process.env.SUPABASE_ANON_KEY ||
      process.env.VITE_SUPABASE_ANON_KEY ||
      '';
    const supabaseServiceKey =
      process.env.SUPABASE_SERVICE_ROLE_KEY || supabaseAnonKey;

    const authHeader = req.headers.authorization || '';
    const token = authHeader.replace(/^Bearer\s+/i, '');
    if (!token) {
      return res.status(401).json({ success: false, message: 'Missing authorization token' });
    }

    const supabaseAuth = createClient(supabaseUrl, supabaseAnonKey || supabaseServiceKey);
    const { data: userData, error: userErr } = await supabaseAuth.auth.getUser(token);
    if (userErr || !userData?.user) {
      return res.status(401).json({ success: false, message: 'Invalid session' });
    }

    const supabaseAdmin = createClient(supabaseUrl, supabaseServiceKey);
    const { data: gymRow } = await supabaseAdmin
      .from('gyms')
      .select('id, owner_user_id')
      .eq('id', gym_id)
      .eq('owner_user_id', userData.user.id)
      .maybeSingle();

    if (!gymRow) {
      return res.status(403).json({ success: false, message: 'Unauthorized gym access' });
    }

    let cashfreeCancelled = false;
    const clientId = process.env.CASHFREE_CLIENT_ID || process.env.VITE_CASHFREE_CLIENT_ID;
    const clientSecret = process.env.CASHFREE_CLIENT_SECRET;
    const mode =
      process.env.CASHFREE_MODE ||
      process.env.CASHFREE_ENV ||
      (process.env.NODE_ENV === 'production' ? 'production' : 'sandbox');

    if (subscription_id && clientId && clientSecret) {
      const baseUrl =
        mode === 'production'
          ? 'https://api.cashfree.com/pg'
          : 'https://sandbox.cashfree.com/pg';

      const cfRes = await fetch(`${baseUrl}/subscriptions/${encodeURIComponent(subscription_id)}/manage`, {
        method: 'POST',
        headers: {
          'x-client-id': clientId,
          'x-client-secret': clientSecret,
          'x-api-version': '2023-08-01',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          subscription_id,
          action: 'CANCEL',
        }),
      });

      cashfreeCancelled = cfRes.ok;
      if (!cfRes.ok) {
        const cfErr = await cfRes.json().catch(() => ({}));
        console.warn('[Cancel Cashfree Subscription] Cashfree API notice:', cfErr);
      }
    }

    await supabaseAdmin
      .from('gyms')
      .update({ subscription_status: 'cancelled' })
      .eq('id', gym_id);

    return res.status(200).json({
      success: true,
      cashfree_cancelled: cashfreeCancelled,
      message: 'Subscription cancelled.',
    });
  } catch (err: any) {
    console.error('[Cancel Cashfree Subscription] Error:', err);
    return res.status(500).json({ success: false, message: err.message || 'Cancellation failed' });
  }
}
