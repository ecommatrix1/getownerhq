import crypto from 'crypto';
import { createClient } from '@supabase/supabase-js';

const META_GRAPH_VERSION = process.env.META_GRAPH_VERSION || 'v21.0';
const META_GRAPH_BASE = `https://graph.facebook.com/${META_GRAPH_VERSION}`;

function getEncryptionKey(): Buffer {
  const secret = process.env.ENCRYPTION_SECRET || process.env.META_APP_SECRET;
  if (!secret) {
    if (process.env.NODE_ENV === 'production') {
      throw new Error('Critical Security Error: ENCRYPTION_SECRET environment variable is missing in production.');
    }
    return crypto.createHash('sha256').update('ownerhq-local-dev-secret-do-not-use-in-prod').digest();
  }
  return crypto.createHash('sha256').update(secret).digest();
}

function decryptSecret(ciphertext: string): string {
  if (!ciphertext) return '';
  const parts = ciphertext.split(':');
  if (parts.length !== 3) return ciphertext;
  try {
    const [ivHex, encryptedHex, authTagHex] = parts;
    const key = getEncryptionKey();
    const iv = Buffer.from(ivHex, 'hex');
    const authTag = Buffer.from(authTagHex, 'hex');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(authTag);
    let decrypted = decipher.update(encryptedHex, 'hex', 'utf8');
    decrypted += decipher.final('utf8');
    return decrypted;
  } catch (err) {
    console.error('Failed to decrypt secret:', err);
    return '';
  }
}

/**
 * Format local date as YYYY-MM-DD with day offset
 */
function getDateStringWithOffset(offsetDays: number): string {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  return d.toISOString().split('T')[0];
}

/**
 * Format date nicely for WhatsApp display (e.g. 25 Oct 2026)
 */
function formatDisplayDate(dateStr: string): string {
  try {
    if (!dateStr) return '';
    const parts = dateStr.split('-');
    if (parts.length === 3) {
      const year = parseInt(parts[0], 10);
      const monthIndex = parseInt(parts[1], 10) - 1;
      const day = parseInt(parts[2], 10);
      const d = new Date(year, monthIndex, day);
      return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
    }
  } catch (_) {}
  return dateStr;
}

/**
 * Normalize phone to E.164 without leading plus (Meta standard, e.g. 919876543210)
 */
function normalizePhone(phone: string): string {
  const cleaned = (phone || '').replace(/\D/g, '');
  if (cleaned.length === 10) return `91${cleaned}`;
  return cleaned;
}

/**
 * Report 9 AM cron errors directly to Sentry via HTTP Envelope API
 * Uses SENTRY_DSN or VITE_SENTRY_DSN with zero extra dependencies.
 */
async function reportCronAlertToSentry(message: string, extra: Record<string, unknown>) {
  const dsn = process.env.SENTRY_DSN || process.env.VITE_SENTRY_DSN;
  if (!dsn) return;

  try {
    const parsed = new URL(dsn);
    const publicKey = parsed.username;
    const projectId = parsed.pathname.replace(/^\/+/, '');
    if (!publicKey || !projectId) return;

    const eventId = crypto.randomBytes(16).toString('hex');
    const nowIso = new Date().toISOString();
    const envelopeUrl = `${parsed.protocol}//${parsed.host}/api/${projectId}/envelope/`;

    const envelope = [
      JSON.stringify({ event_id: eventId, sent_at: nowIso }),
      JSON.stringify({ type: 'event' }),
      JSON.stringify({
        event_id: eventId,
        timestamp: Math.floor(Date.now() / 1000),
        platform: 'node',
        level: 'error',
        environment: process.env.VERCEL_ENV || process.env.NODE_ENV || 'production',
        server_name: 'vercel-cron',
        tags: { cron: 'whatsapp-reminders', component: 'api/whatsapp-reminders' },
        message: { formatted: message },
        extra,
      }),
    ].join('\n');

    await fetch(envelopeUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-sentry-envelope',
        'X-Sentry-Auth': `Sentry sentry_version=7, sentry_key=${publicKey}, sentry_client=ownerhq-cron/1.0`,
      },
      body: envelope,
    });
  } catch (sentryErr) {
    console.warn('[WhatsApp Reminders] Failed to report alert to Sentry:', sentryErr);
  }
}

/**
 * Automated Expiry Reminders Dispatcher
 * Runs on cron schedule (e.g. daily at 09:00 AM IST)
 * Scans gyms with active official WhatsApp accounts and dispatches renewal reminders.
 */
export default async function handler(req: any, res: any) {
  if (req.method !== 'GET' && req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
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
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    supabaseAnonKey;

  // Authorization verification:
  // 1. Dedicated CRON_SECRET Bearer token (if configured)
  // 2. Official Vercel platform cron header (x-vercel-cron)
  // 3. Authenticated owner session token (for manual dashboard run)
  const cronSecret = process.env.CRON_SECRET;
  const authHeader = (req.headers.authorization || '').trim();
  const isVercelCron = req.headers['x-vercel-cron'] === '1' || (req.headers['user-agent'] || '').includes('vercel-cron');

  let isAuthorized = false;
  if (cronSecret && authHeader === `Bearer ${cronSecret}`) {
    isAuthorized = true;
  } else if (isVercelCron) {
    isAuthorized = true;
  } else if (authHeader) {
    try {
      const token = authHeader.replace(/^Bearer\s+/i, '');
      const supabaseAuth = createClient(supabaseUrl, supabaseAnonKey || supabaseServiceKey);
      const { data: userRes } = await supabaseAuth.auth.getUser(token);
      if (userRes?.user) {
        isAuthorized = true;
      }
    } catch (_) {}
  }

  if (!isAuthorized && (process.env.NODE_ENV === 'production' || cronSecret)) {
    return res.status(401).json({
      error: 'Unauthorized: Requires Vercel Cron execution or valid Bearer authentication.',
    });
  }
  const supabase = createClient(supabaseUrl, supabaseServiceKey);

  try {
    // 1. Fetch all active/trial gyms AND active WhatsApp accounts (BYO-WABA or Central Platform WABA fallback)
    const { data: gymsList, error: gymsErr } = await supabase
      .from('gyms')
      .select('id, name, subscription_status')
      .in('subscription_status', ['active', 'trial']);

    if (gymsErr) {
      console.error('[WhatsApp Reminders] Failed to fetch gyms:', gymsErr);
      await reportCronAlertToSentry('[9 AM Cron] Failed to fetch gyms from Supabase', { error: gymsErr.message });
      return res.status(500).json({ error: gymsErr.message });
    }

    const { data: accounts, error: accErr } = await supabase
      .from('whatsapp_accounts')
      .select('gym_id, phone_number_id, meta_access_token')
      .eq('account_status', 'active');

    if (accErr) {
      console.error('[WhatsApp Reminders] Failed to fetch active accounts:', accErr);
      await reportCronAlertToSentry('[9 AM Cron] Failed to fetch WhatsApp accounts from Supabase', { error: accErr.message });
      return res.status(500).json({ error: accErr.message });
    }

    const accountByGym = new Map<string, { phone_number_id: string; access_token: string }>();
    let fallbackSender: { phone_number_id: string; access_token: string } | null = null;

    if (process.env.PLATFORM_WA_PHONE_NUMBER_ID && process.env.PLATFORM_WA_ACCESS_TOKEN) {
      fallbackSender = {
        phone_number_id: process.env.PLATFORM_WA_PHONE_NUMBER_ID,
        access_token: process.env.PLATFORM_WA_ACCESS_TOKEN,
      };
    }

    for (const acc of accounts || []) {
      const decrypted = decryptSecret(acc.meta_access_token || '');
      if (acc.phone_number_id && decrypted) {
        const sender = { phone_number_id: acc.phone_number_id, access_token: decrypted };
        accountByGym.set(acc.gym_id, sender);
        if (!fallbackSender) {
          fallbackSender = sender;
        }
      }
    }

    if (!gymsList || gymsList.length === 0 || !fallbackSender && accountByGym.size === 0) {
      return res.status(200).json({ status: 'NO_ACTIVE_ACCOUNTS', dispatched: 0 });
    }

    // Days offset configurations to check:
    // 3 days prior, 1 day prior, day of expiry
    const reminderTriggers: Array<{ offset: number; jobType: string }> = [
      { offset: 3, jobType: 'expiry_reminder_3d' },
      { offset: 1, jobType: 'expiry_reminder_1d' },
      { offset: 0, jobType: 'expiry_expired' },
    ];

    let totalDispatched = 0;
    let totalSkipped = 0;
    let totalErrors = 0;
    let lastErrorSample = '';

    for (const gymRow of gymsList) {
      const gymId = gymRow.id;
      const gymName = gymRow.name || 'OwnerHQ Gym';
      const sender = accountByGym.get(gymId) || fallbackSender;

      if (!sender?.phone_number_id || !sender?.access_token) continue;

      const phoneNumberId = sender.phone_number_id;
      const accessToken = sender.access_token;

      for (const trigger of reminderTriggers) {
        const targetDate = getDateStringWithOffset(trigger.offset);

        // Fetch members expiring on target date
        const { data: members, error: memErr } = await supabase
          .from('members')
          .select('id, full_name, mobile, expiry_date, status')
          .eq('gym_id', gymId)
          .eq('expiry_date', targetDate);

        if (memErr || !members || members.length === 0) continue;

        for (const member of members) {
          if (!member.mobile) continue;

          // 2. Deterministic Idempotency Key
          const idempotencyKey = crypto
            .createHash('sha256')
            .update(`${gymId}:${member.id}:${trigger.jobType}:${targetDate}`)
            .digest('hex');

          const recipientPhone = normalizePhone(member.mobile);
          const templateName = 'gym_expiry_reminder_';

          // 3. Pre-Flight Claim: Atomic INSERT with 'sending' status to prevent race conditions
          let { data: claimRecord, error: claimErr } = await supabase
            .from('whatsapp_messages')
            .insert({
              gym_id: gymId,
              member_id: member.id,
              recipient_phone: recipientPhone,
              template_name: templateName,
              idempotency_key: idempotencyKey,
              status: 'sending',
            })
            .select('id')
            .single();

          if (claimErr) {
            // If unique constraint violation on idempotency_key, check if previous attempt failed so we can retry
            if (claimErr.code === '23505' || claimErr.message?.includes('duplicate key')) {
              const { data: existingRow } = await supabase
                .from('whatsapp_messages')
                .select('id, status')
                .eq('idempotency_key', idempotencyKey)
                .maybeSingle();

              if (existingRow?.status === 'failed') {
                const { data: reclaimedRow } = await supabase
                  .from('whatsapp_messages')
                  .update({ status: 'sending', error_message: null })
                  .eq('id', existingRow.id)
                  .eq('status', 'failed')
                  .select('id')
                  .maybeSingle();

                if (reclaimedRow) {
                  claimRecord = reclaimedRow;
                  claimErr = null;
                }
              }

              if (!claimRecord) {
                totalSkipped++;
                continue;
              }
            } else {
              console.error('[WhatsApp Reminders] Failed to pre-claim message send:', claimErr);
              lastErrorSample = `Pre-claim DB error: ${claimErr.message}`;
              totalErrors++;
              continue;
            }
          }

          if (!claimRecord) {
            totalSkipped++;
            continue;
          }

          // 4. Dispatch official WhatsApp message via Meta Graph API
          try {
            const sendUrl = `${META_GRAPH_BASE}/${phoneNumberId}/messages`;
            const formattedDate = formatDisplayDate(member.expiry_date || targetDate);
            const payload = {
              messaging_product: 'whatsapp',
              recipient_type: 'individual',
              to: recipientPhone,
              type: 'template',
              template: {
                name: templateName,
                language: { code: 'en' },
                components: [
                  {
                    type: 'body',
                    parameters: [
                      { type: 'text', text: member.full_name || 'Member' },
                      { type: 'text', text: gymName },
                      { type: 'text', text: formattedDate },
                    ],
                  },
                ],
              },
            };

            const metaRes = await fetch(sendUrl, {
              method: 'POST',
              headers: {
                Authorization: `Bearer ${accessToken}`,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify(payload),
            });

            const metaData = await metaRes.json();

            if (!metaRes.ok || metaData.error) {
              const metaError = metaData.error || {};
              const isRetryable =
                metaRes.status === 429 ||
                metaRes.status >= 500 ||
                metaError.code === 130429 ||
                metaError.is_transient === true;

              console.warn(
                `[WhatsApp Reminders] Meta dispatch error for member ${member.id}:`,
                metaError.message
              );

              const errMsg = `[Code ${metaError.code || metaRes.status}]: ${metaError.message || 'Meta API error'} (Retryable: ${isRetryable})`;
              lastErrorSample = errMsg;
              // Update claimed record to failed with error classification
              await supabase
                .from('whatsapp_messages')
                .update({
                  status: 'failed',
                  error_message: errMsg,
                })
                .eq('id', claimRecord.id);

              totalErrors++;
              continue;
            }

            const wamid = metaData.messages?.[0]?.id || null;

            // 5. Update claimed record to 'sent' with returned wamid
            await supabase
              .from('whatsapp_messages')
              .update({
                wamid: wamid,
                status: 'sent',
                sent_at: new Date().toISOString(),
              })
              .eq('id', claimRecord.id);

            // 6. Dual-write to legacy reminder_logs for backward-compatible dashboard visibility
            try {
              await supabase.from('reminder_logs').insert({
                gym_id: gymId,
                member_id: member.id,
                reminder_type: trigger.jobType,
                sent_at: new Date().toISOString(),
              });
            } catch (legacyErr) {
              console.warn('[WhatsApp Reminders] Legacy reminder_logs write notice:', legacyErr);
            }

            totalDispatched++;
          } catch (sendErr: any) {
            // Provider send ambiguity: Network timed out or failed while Meta may have received it
            console.error(`[WhatsApp Reminders] Ambiguous network exception sending to ${member.id}:`, sendErr);
            lastErrorSample = `Network timeout / ambiguous send: ${sendErr.message}`;
            await supabase
              .from('whatsapp_messages')
              .update({
                status: 'failed',
                error_message: lastErrorSample,
              })
              .eq('id', claimRecord.id);
            totalErrors++;
          }
        }
      }
    }

    if (totalErrors > 0) {
      await reportCronAlertToSentry(
        `[9 AM Cron] WhatsApp Reminders finished with ${totalErrors} error(s)`,
        {
          dispatched: totalDispatched,
          skipped: totalSkipped,
          errors: totalErrors,
          lastErrorSample,
        }
      );
    }

    return res.status(200).json({
      status: 'COMPLETED',
      dispatched: totalDispatched,
      skipped: totalSkipped,
      errors: totalErrors,
    });
  } catch (err: any) {
    console.error('[WhatsApp Reminders] Unexpected cron failure:', err);
    await reportCronAlertToSentry('[9 AM Cron] Unexpected crash in whatsapp-reminders', {
      error: err?.message || String(err),
    });
    return res.status(500).json({ error: 'Internal cron failure', message: err.message });
  }
}
