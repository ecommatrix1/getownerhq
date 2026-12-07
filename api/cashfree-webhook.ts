import crypto from 'crypto';
import { createClient } from '@supabase/supabase-js';

function safeCompare(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  return bufA.length === bufB.length && crypto.timingSafeEqual(bufA, bufB);
}

function verifyCashfreeWebhook(rawBody: string, timestamp: string, signature: string, secret: string): boolean {
  // Cashfree PG webhooks sign (timestamp + rawBody) in base64; fallback to hex(rawBody)
  if (timestamp) {
    const expectedBase64 = crypto
      .createHmac('sha256', secret)
      .update(`${timestamp}${rawBody}`)
      .digest('base64');
    if (safeCompare(expectedBase64, signature)) return true;
  }

  const expectedHex = crypto
    .createHmac('sha256', secret)
    .update(rawBody)
    .digest('hex');
  return safeCompare(expectedHex, signature);
}

export default async function handler(req: any, res: any) {
  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, message: 'Method not allowed' });
  }

  const clientSecret = process.env.CASHFREE_CLIENT_SECRET;
  const signature = String(req.headers['x-webhook-signature'] || req.headers['X-Webhook-Signature'] || '');
  const timestamp = String(req.headers['x-webhook-timestamp'] || req.headers['X-Webhook-Timestamp'] || '');
  const rawBody = typeof req.body === 'string' ? req.body : JSON.stringify(req.body || {});

  if (clientSecret) {
    if (!signature || !verifyCashfreeWebhook(rawBody, timestamp, signature, clientSecret)) {
      console.error('[Cashfree Webhook] Missing or invalid webhook signature');
      return res.status(401).json({ success: false, message: 'Invalid webhook signature' });
    }
  }

  try {
    const payload = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {});
    console.log('Cashfree Subscription Webhook Received:', JSON.stringify(payload));

    const subData = payload.data?.subscription || payload.subscription || payload.data;
    const customerData = payload.data?.customer_details || payload.customer_details;

    if (subData && (subData.subscription_id || payload.subscription_id)) {
      const subStatus = (subData.subscription_status || payload.type || payload.event || '').toUpperCase();
      const gymId = customerData?.customer_id || subData.customer_id;

      if (gymId && (subStatus.includes('ACTIVE') || subStatus.includes('SUCCESS') || subStatus.includes('CHARGED'))) {
        const supabaseUrl = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || 'https://ydmrupmxtyyecykpxitb.supabase.co';
        const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.VITE_SUPABASE_ANON_KEY || '';
        const supabase = createClient(supabaseUrl, supabaseKey);

        const amount = Number(subData.recurring_amount || subData.authorization_amount || 0);
        const planName = amount >= 999 ? 'Growth' : 'Starter';

        await supabase
          .from('gyms')
          .update({
            subscription_status: 'active',
            subscription_plan: planName
          })
          .eq('id', gymId);
      }
    }

    return res.status(200).json({ status: 'OK' });
  } catch (err: any) {
    console.error('Subscription webhook processing error:', err);
    return res.status(500).json({ status: 'ERROR', message: err.message });
  }
}
