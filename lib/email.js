const { Resend } = require('resend');
const { google } = require('googleapis');
const { recordSystemEvent, maskEmail } = require('./telemetry');

// 1. Resend Client Setup
const getResendClient = () => {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) {
    console.warn('⚠️ RESEND_API_KEY is not configured in environment variables.');
    return null;
  }
  return new Resend(apiKey);
};

const getFromEmail = () => {
  return process.env.RESEND_FROM_EMAIL || 'SCFC Grade Calculator <onboarding@resend.dev>';
};

function isLocalHostname(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  return host === 'localhost' || host === '127.0.0.1' || host === '0.0.0.0' || host === '::1' || host.endsWith('.local');
}

function resolveSafeAppUrl() {
  const isProduction = process.env.VERCEL_ENV === 'production' || process.env.NODE_ENV === 'production' || process.env.VERCEL === '1';
  const rawEnv = String(process.env.APP_URL || '').trim().replace(/\/+$/, '');
  let candidate = rawEnv;

  if (!candidate) {
    if (process.env.VERCEL === '1') {
      const vercelHost = process.env.VERCEL_ENV === 'production'
        ? (process.env.VERCEL_PROJECT_PRODUCTION_URL || process.env.VERCEL_URL || '')
        : (process.env.VERCEL_URL || process.env.VERCEL_PROJECT_PRODUCTION_URL || '');
      const cleanHost = String(vercelHost).trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '');
      if (cleanHost) {
        candidate = `https://${cleanHost}`;
      }
    } else if (!isProduction) {
      candidate = 'http://localhost:3000';
    }
  }

  if (!candidate) {
    return { ok: false, url: '', error: 'APP_URL is not configured for production email links.' };
  }

  let parsed;
  try {
    parsed = new URL(candidate);
  } catch (_) {
    return { ok: false, url: '', error: 'Configured APP_URL is not a valid URL.' };
  }

  if (isProduction) {
    if (parsed.protocol !== 'https:') {
      return { ok: false, url: '', error: 'Production APP_URL must use HTTPS.' };
    }
    if (isLocalHostname(parsed.hostname)) {
      return { ok: false, url: '', error: 'Production APP_URL cannot point to localhost or loopback.' };
    }
  } else if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, url: '', error: 'APP_URL must use http or https.' };
  }

  return { ok: true, url: candidate.replace(/\/+$/, ''), error: null };
}

const getAppUrl = () => {
  const res = resolveSafeAppUrl();
  return res.ok ? res.url : '';
};

// 2. Gmail OAuth2 Client Setup
const getGmailOAuth2Client = () => {
  const clientId = process.env.GOOGLE_CLIENT_ID;
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET;
  const refreshToken = process.env.GOOGLE_REFRESH_TOKEN;

  if (!clientId || !clientSecret || !refreshToken) {
    return null;
  }

  const urlCheck = resolveSafeAppUrl();
  if (!urlCheck.ok) {
    return null;
  }
  const redirectUri = `${urlCheck.url}/api/auth/google/callback`;

  const oauth2Client = new google.auth.OAuth2(
    clientId,
    clientSecret,
    redirectUri
  );

  oauth2Client.setCredentials({
    refresh_token: refreshToken
  });

  return oauth2Client;
};

const getGmailSenderEmail = () => {
  return process.env.GMAIL_SENDER_EMAIL || 'scfc.studentos@gmail.com';
};

/**
 * Constructs RFC 2822 Base64URL-encoded MIME email for Gmail API sending
 */
function createBase64UrlMimeMessage({ to, from, subject, htmlContent, textContent }) {
  const utf8Subject = `=?utf-8?B?${Buffer.from(subject).toString('base64')}?=`;
  const messageParts = [
    `From: SCFC StudentOS <${from}>`,
    `To: ${to}`,
    `Subject: ${utf8Subject}`,
    'MIME-Version: 1.0',
    'Content-Type: multipart/alternative; boundary="===SCFC_BOUNDARY_==="',
    '',
    '--===SCFC_BOUNDARY_===',
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: 7bit',
    '',
    textContent || '',
    '',
    '--===SCFC_BOUNDARY_===',
    'Content-Type: text/html; charset=utf-8',
    'Content-Transfer-Encoding: 7bit',
    '',
    htmlContent || '',
    '',
    '--===SCFC_BOUNDARY_===--'
  ];

  const rawMessage = messageParts.join('\r\n');
  return Buffer.from(rawMessage)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

/**
 * Send email via Gmail API
 */
async function sendViaGmailApi({ toEmail, subject, htmlContent, textContent }) {
  const oauth2Client = getGmailOAuth2Client();
  if (!oauth2Client) {
    return { success: false, reason: 'GMAIL_NOT_CONFIGURED' };
  }

  try {
    const gmail = google.gmail({ version: 'v1', auth: oauth2Client });
    const fromEmail = getGmailSenderEmail();
    const raw = createBase64UrlMimeMessage({
      to: toEmail,
      from: fromEmail,
      subject,
      htmlContent,
      textContent
    });

    const res = await gmail.users.messages.send({
      userId: 'me',
      requestBody: { raw }
    });

    if (res && res.data && res.data.id) {
      console.log(`✅ Email sent via Gmail API to ${maskEmail(toEmail)} (ID: ${res.data.id})`);
      await recordSystemEvent({
        category: 'email',
        severity: 'info',
        eventType: 'email_send_accepted',
        provider: 'gmail',
        deliveryState: 'accepted',
        message: `Gmail API accepted message for ${maskEmail(toEmail)} (ID: ${res.data.id})`
      });
      return { success: true, id: res.data.id, provider: 'gmail' };
    } else {
      await recordSystemEvent({
        category: 'email',
        severity: 'error',
        eventType: 'email_send_failed',
        provider: 'gmail',
        deliveryState: 'failed',
        message: `Gmail API response missing message ID for ${maskEmail(toEmail)}`
      });
      return { success: false, isTransient: true, error: 'Gmail API response missing message ID' };
    }
  } catch (error) {
    const rawMsg = error.message || 'Gmail API delivery failed';
    const statusCode = Number(error.status || error.code || (error.response && error.response.status) || 0) || null;
    const apiErrReason = String(
      (error.response && error.response.data && error.response.data.error && (
        typeof error.response.data.error === 'string'
          ? error.response.data.error
          : (error.response.data.error.errors && error.response.data.error.errors[0] && error.response.data.error.errors[0].reason) || error.response.data.error.message
      )) || ''
    );
    const combined = `${rawMsg} ${apiErrReason}`;
    const isOAuthGrantErr = /invalid_grant|invalid_client|unauthorized_client|insufficient.*permission|token.*expired|token.*revoked/i.test(combined) || statusCode === 401;
    const isRateLimit = statusCode === 429 || /rateLimitExceeded|userRateLimitExceeded|quotaExceeded|too many requests/i.test(combined);
    const isDailyLimit = /dailyLimitExceeded/i.test(combined);
    // Avoid retrying ambiguous post-write network timeouts where Gmail may have accepted the message
    const isUncertainTimeout = /ETIMEDOUT|ESOCKETTIMEDOUT|ECONNRESET|socket hang up/i.test(combined);
    const isSafeDnsFailure = /EAI_AGAIN|ENOTFOUND|ECONNREFUSED/i.test(combined);
    const isRetryableServerStatus = statusCode === 429 || statusCode === 502 || statusCode === 503 || statusCode === 504 || statusCode === 500;
    const isTransient = !isOAuthGrantErr && !isDailyLimit && (isRateLimit || isRetryableServerStatus || isSafeDnsFailure || isUncertainTimeout);
    const isSafeToRetry = !isOAuthGrantErr && !isDailyLimit && !isUncertainTimeout && (isRateLimit || isRetryableServerStatus || isSafeDnsFailure);

    const safeErrMsg = isOAuthGrantErr
      ? 'Gmail OAuth credentials expired, revoked, or lack gmail.send permission. Re-authorize Gmail OAuth on the server.'
      : (isRateLimit ? 'Gmail API rate limit reached; queued for retry backoff.' : rawMsg);

    console.error('❌ Gmail API delivery error:', safeErrMsg);
    await Promise.all([
      recordSystemEvent({
        category: 'email',
        severity: 'error',
        eventType: 'email_send_failed',
        provider: 'gmail',
        deliveryState: 'failed',
        statusCode,
        errorCode: isOAuthGrantErr ? 'OAUTH_GRANT_ERROR' : (isRateLimit ? 'GMAIL_RATE_LIMIT' : 'GMAIL_API_ERROR'),
        message: `Gmail API error for ${maskEmail(toEmail)}: ${safeErrMsg}`
      }),
      isOAuthGrantErr ? recordSystemEvent({
        category: 'oauth',
        severity: 'error',
        eventType: 'gmail_oauth_error',
        provider: 'gmail',
        statusCode,
        errorCode: 'OAUTH_GRANT_ERROR',
        message: `Gmail OAuth error during email send: ${safeErrMsg}`
      }) : Promise.resolve()
    ]);
    return {
      success: false,
      error: safeErrMsg,
      statusCode,
      isAuthError: isOAuthGrantErr,
      isRateLimit,
      isTransient,
      isSafeToRetry
    };
  }
}

function formatResendError(error) {
  if (!error) return 'Failed to dispatch email.';
  const msg = typeof error === 'string' ? error : (error.message || '');
  const statusCode = error.statusCode || error.status;

  if (statusCode === 422 || msg.toLowerCase().includes('invalid `to`') || msg.toLowerCase().includes('invalid email')) {
    return 'Invalid email recipient address provided.';
  }
  if (statusCode === 429 || msg.toLowerCase().includes('rate limit')) {
    return 'Email dispatch rate limit reached. Please try again in a few minutes.';
  }
  if (statusCode === 401 || statusCode === 403) {
    return 'Email service configuration issue. Please contact administrator.';
  }
  return msg || 'Unable to send email right now. Please try again later.';
}

/**
 * Send email via Resend API (Fallback)
 */
async function sendViaResend({ toEmail, subject, htmlContent, textContent }) {
  const resend = getResendClient();
  if (!resend) {
    console.warn(`⚠️ RESEND_API_KEY is not configured. Email dispatch to ${toEmail} skipped.`);
    return { success: false, error: 'Email service is not configured. Please set RESEND_API_KEY or Gmail OAuth credentials.' };
  }

  try {
    const resendResponse = await resend.emails.send({
      from: getFromEmail(),
      to: [toEmail],
      subject: subject,
      html: htmlContent,
      text: textContent
    });

    const { data, error } = resendResponse || {};

    if (error) {
      console.error('[Resend API Error]:', error);
      const formatted = formatResendError(error);
      await recordSystemEvent({
        category: 'email',
        severity: 'error',
        eventType: 'email_send_failed',
        provider: 'resend',
        deliveryState: 'failed',
        errorCode: String(error.statusCode || error.status || 'RESEND_ERROR'),
        message: `Resend API rejected message for ${maskEmail(toEmail)}: ${formatted}`
      });
      return {
        success: false,
        error: formatted
      };
    }

    if (!data || !data.id) {
      console.error('[Resend Error] No email ID returned');
      await recordSystemEvent({
        category: 'email',
        severity: 'error',
        eventType: 'email_send_failed',
        provider: 'resend',
        deliveryState: 'failed',
        message: `Resend API returned no message ID for ${maskEmail(toEmail)}`
      });
      return {
        success: false,
        error: 'Email service did not confirm delivery'
      };
    }

    console.log(`✅ Email sent via Resend to ${toEmail} (ID: ${data.id})`);
    await recordSystemEvent({
      category: 'email',
      severity: 'info',
      eventType: 'email_send_accepted',
      provider: 'resend',
      deliveryState: 'accepted',
      message: `Resend API accepted message for ${maskEmail(toEmail)} (ID: ${data.id}; inbox delivery requires webhook)`
    });
    return { success: true, id: data.id, provider: 'resend' };
  } catch (error) {
    console.error('❌ Resend API network error:', error);
    await recordSystemEvent({
      category: 'email',
      severity: 'error',
      eventType: 'email_send_failed',
      provider: 'resend',
      deliveryState: 'failed',
      message: `Resend network error for ${maskEmail(toEmail)}: ${error.message || 'Network failure'}`
    });
    return { success: false, error: error.message || 'Failed to send email via Resend' };
  }
}

/**
 * Dispatch Email Helper:
 * Attempts primary delivery via Gmail API. If Gmail API is unconfigured or fails, falls back to Resend.
 */
async function dispatchEmail({ toEmail, subject, htmlContent, textContent }) {
  if (toEmail.endsWith('@example.com') || toEmail.endsWith('@test.com') || toEmail.endsWith('@test.local')) {
    console.log(`[Email Service] Mock delivery to test domain: ${maskEmail(toEmail)}`);
    return { success: true, messageId: 'mock-test-id', provider: 'mock' };
  }

  // Primary: Gmail API (with 1 short jittered retry ONLY for safe transient pre-delivery errors)
  let gmailResult = await sendViaGmailApi({ toEmail, subject, htmlContent, textContent });
  if (gmailResult.success) {
    return gmailResult;
  }

  if (gmailResult.isSafeToRetry && !gmailResult.isAuthError) {
    const jitterMs = 250 + Math.floor(Math.random() * 250);
    await new Promise(resolve => setTimeout(resolve, jitterMs));
    gmailResult = await sendViaGmailApi({ toEmail, subject, htmlContent, textContent });
    if (gmailResult.success) {
      return gmailResult;
    }
  }

  if (gmailResult.reason !== 'GMAIL_NOT_CONFIGURED') {
    console.warn(`⚠️ Gmail API dispatch failed (${gmailResult.error}). Falling back to Resend...`);
  }

  // Fallback: Resend
  return await sendViaResend({ toEmail, subject, htmlContent, textContent });
}

/**
 * Send Password Reset Email
 */
async function sendPasswordResetEmail({ toEmail, name, usn, token }) {
  const urlCheck = resolveSafeAppUrl();
  if (!urlCheck.ok) {
    console.error('❌ Blocked password reset email:', urlCheck.error);
    return { success: false, error: urlCheck.error };
  }
  const resetLink = `${urlCheck.url}/reset-password?token=${token}`;

  const subject = 'SCFC – Reset Your Password';
  const htmlContent = `
    <!DOCTYPE html>
    <html>
    <head>
      <meta charset="utf-8">
      <title>Reset Your SCFC Password</title>
      <style>
        body { font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; background-color: #0c1024; color: #f3f5ff; margin: 0; padding: 24px; }
        .container { max-width: 540px; margin: 0 auto; background: #171a30; border: 1px solid rgba(255,255,255,0.12); border-radius: 20px; padding: 32px; box-shadow: 0 10px 30px rgba(0,0,0,0.5); }
        .logo { font-size: 24px; font-weight: 800; color: #6C63FF; text-align: center; margin-bottom: 24px; font-family: 'Outfit', sans-serif; }
        h2 { font-size: 20px; font-weight: 700; color: #ffffff; margin-bottom: 12px; }
        p { font-size: 14px; line-height: 1.6; color: #93a0c7; margin-bottom: 20px; }
        .btn-wrap { text-align: center; margin: 30px 0; }
        .btn { background: linear-gradient(135deg, #6C63FF, #8B5CF6); color: #ffffff !important; text-decoration: none; padding: 14px 28px; border-radius: 12px; font-weight: 700; font-size: 15px; display: inline-block; box-shadow: 0 6px 20px rgba(108,99,255,0.4); }
        .footer { border-top: 1px solid rgba(255,255,255,0.08); padding-top: 18px; margin-top: 24px; font-size: 12px; color: #6b7280; text-align: center; }
        .link-text { font-size: 11px; word-break: break-all; color: #8B5CF6; }
      </style>
    </head>
    <body>
      <div class="container">
        <div class="logo">SCFC Grade Calculator</div>
        <h2>Reset Your Password</h2>
        <p>Hello <b>${name || usn}</b>,</p>
        <p>We received a request to reset your SCFC account password for Enrollment Number (USN) <b>${usn}</b>.</p>
        <p>Click the button below to create a new password:</p>
        <div class="btn-wrap">
          <a href="${resetLink}" class="btn" target="_blank">RESET PASSWORD</a>
        </div>
        <p>This password-reset link is temporary and can only be used once. It will automatically expire in 15 minutes.</p>
        <p>If you did not request this password reset, you can safely ignore this email.</p>
        <div class="footer">
          <p>Or copy and paste this link into your browser:<br><span class="link-text">${resetLink}</span></p>
          <p>Regards,<br><b>SCFC Team</b></p>
        </div>
      </div>
    </body>
    </html>
  `;

  const textContent = `
SCFC Grade Calculator
Reset Your Password

Hello ${name || usn},

We received a request to reset your SCFC account password for USN: ${usn}.

Please use the following link to reset your password:
${resetLink}

This password-reset link is temporary and can only be used once.

If you did not request this password reset, please ignore this email.

Regards,
SCFC Team
  `;

  return await dispatchEmail({ toEmail, subject, htmlContent, textContent });
}

/**
 * Send Student Registration Email-Link Verification (pre-account creation)
 */
async function sendRegistrationVerificationEmail({ toEmail, name, usn, token }) {
  if (!toEmail || !token) {
    return { success: false, error: 'Recipient email and verification token are required.' };
  }
  const urlCheck = resolveSafeAppUrl();
  if (!urlCheck.ok) {
    console.error('❌ Blocked registration verification email:', urlCheck.error);
    return { success: false, error: urlCheck.error };
  }
  const verifyLink = `${urlCheck.url}/verify-email#token=${encodeURIComponent(token)}`;
  const safeName = escapeEmailHtml(name || usn || 'Student');
  const safeUsn = escapeEmailHtml(usn || '');
  const safeVerifyLink = escapeEmailHtml(verifyLink);

  const subject = 'Verify Your Email – SCFC StudentOS Registration';
  const htmlContent = `
    <!DOCTYPE html>
    <html>
    <head>
      <meta charset="utf-8">
      <meta name="viewport" content="width=device-width, initial-scale=1.0">
      <title>Verify Your Email – SCFC StudentOS Registration</title>
      <style>
        body { font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; background-color: #080c1c; color: #f3f5ff; margin: 0; padding: 24px 12px; }
        .container { max-width: 560px; margin: 0 auto; background: #101733; border: 1px solid rgba(108,99,255,0.28); border-radius: 18px; padding: 30px 26px; box-shadow: 0 12px 34px rgba(0,0,0,0.45); }
        .header { display: flex; justify-content: space-between; align-items: center; border-bottom: 1px solid rgba(255,255,255,0.10); padding-bottom: 16px; margin-bottom: 22px; }
        .logo { font-size: 21px; font-weight: 800; color: #8B5CF6; letter-spacing: -0.02em; }
        .badge { display: inline-block; padding: 4px 10px; border-radius: 999px; font-size: 11px; font-weight: 700; background: rgba(34,211,238,0.16); color: #67e8f9; border: 1px solid rgba(34,211,238,0.35); }
        h2 { font-size: 20px; font-weight: 700; color: #ffffff; margin: 0 0 14px; }
        p { font-size: 14px; line-height: 1.65; color: #cbd5e1; margin: 0 0 16px; }
        .btn-wrap { text-align: center; margin: 28px 0; }
        .btn { background: linear-gradient(135deg, #6C63FF, #22D3EE); color: #ffffff !important; text-decoration: none; padding: 14px 30px; border-radius: 12px; font-weight: 700; font-size: 15px; display: inline-block; box-shadow: 0 8px 22px rgba(108,99,255,0.35); }
        .notice { background: rgba(255,255,255,0.04); border: 1px solid rgba(255,255,255,0.09); border-radius: 12px; padding: 12px 14px; font-size: 12.5px; color: #94a3b8; margin-bottom: 18px; }
        .footer { border-top: 1px solid rgba(255,255,255,0.08); padding-top: 16px; margin-top: 22px; font-size: 12px; color: #94a3b8; }
        .link-text { font-size: 11px; word-break: break-all; color: #67e8f9; }
      </style>
    </head>
    <body>
      <div class="container">
        <div class="header">
          <span class="logo">SCFC StudentOS</span>
          <span class="badge">Email Verification</span>
        </div>
        <h2>Verify Your Email Address</h2>
        <p>Hello <b>${safeName}</b>,</p>
        <p>We received a request to register a new <b>SCFC StudentOS</b> account${safeUsn ? ` for Enrollment Number (USN) <b>${safeUsn}</b>` : ''}.</p>
        <p>Click the button below to confirm your email address and complete your account creation:</p>
        <div class="btn-wrap">
          <a href="${safeVerifyLink}" class="btn" target="_blank" rel="noopener noreferrer">Verify My Email</a>
        </div>
        <div class="notice">
          <div>• This verification link expires automatically in <b>30 minutes</b>.</div>
          <div>• This link is <b>single-use only</b> and will be invalidated immediately once verified.</div>
        </div>
        <p>If you did not request registration on SCFC StudentOS, you can safely ignore this email—no account has been created yet.</p>
        <div class="footer">
          <p>Or copy and paste this verification link into your browser:<br><span class="link-text">${safeVerifyLink}</span></p>
          <p style="margin-bottom:0;">Regards,<br><b>SCFC StudentOS Team</b></p>
        </div>
      </div>
    </body>
    </html>
  `;

  const textContent = [
    'SCFC StudentOS — Verify Your Email',
    '',
    `Hello ${name || usn || 'Student'},`,
    '',
    `We received a request to register a new SCFC StudentOS account${usn ? ` for USN ${usn}` : ''}.`,
    'Open the link below and click Verify My Email to complete your registration:',
    verifyLink,
    '',
    'Security Notice:',
    '- This verification link expires in 30 minutes.',
    '- This link is single-use only.',
    '',
    'If you did not request this registration, you can safely ignore this email—no account has been created.',
    '',
    'Regards,',
    'SCFC StudentOS Team'
  ].join('\n');

  return await dispatchEmail({ toEmail, subject, htmlContent, textContent });
}

/**
 * Send Email Verification Link (Recovery / Existing Account Email Link)
 */
async function sendVerificationEmail({ toEmail, name, usn, token }) {
  const urlCheck = resolveSafeAppUrl();
  if (!urlCheck.ok) {
    console.error('❌ Blocked verification email:', urlCheck.error);
    return { success: false, error: urlCheck.error };
  }
  const verifyLink = `${urlCheck.url}/verify-email#token=${encodeURIComponent(token)}`;

  const subject = 'SCFC – Verify Your Email';
  const htmlContent = `
    <!DOCTYPE html>
    <html>
    <head>
      <meta charset="utf-8">
      <title>Verify Your SCFC Email</title>
      <style>
        body { font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; background-color: #0c1024; color: #f3f5ff; margin: 0; padding: 24px; }
        .container { max-width: 540px; margin: 0 auto; background: #171a30; border: 1px solid rgba(255,255,255,0.12); border-radius: 20px; padding: 32px; box-shadow: 0 10px 30px rgba(0,0,0,0.5); }
        .logo { font-size: 24px; font-weight: 800; color: #6C63FF; text-align: center; margin-bottom: 24px; }
        h2 { font-size: 20px; font-weight: 700; color: #ffffff; margin-bottom: 12px; }
        p { font-size: 14px; line-height: 1.6; color: #93a0c7; margin-bottom: 20px; }
        .btn-wrap { text-align: center; margin: 30px 0; }
        .btn { background: linear-gradient(135deg, #22D3EE, #6C63FF); color: #ffffff !important; text-decoration: none; padding: 14px 28px; border-radius: 12px; font-weight: 700; font-size: 15px; display: inline-block; box-shadow: 0 6px 20px rgba(34,211,238,0.4); }
        .footer { border-top: 1px solid rgba(255,255,255,0.08); padding-top: 18px; margin-top: 24px; font-size: 12px; color: #6b7280; text-align: center; }
      </style>
    </head>
    <body>
      <div class="container">
        <div class="logo">SCFC Grade Calculator</div>
        <h2>Verify Your Email Address</h2>
        <p>Hello <b>${name || usn}</b>,</p>
        <p>Thank you for linking your email address to your SCFC account (USN: <b>${usn}</b>).</p>
        <p>Please click the button below to verify your recovery email address:</p>
        <div class="btn-wrap">
          <a href="${verifyLink}" class="btn" target="_blank">VERIFY EMAIL</a>
        </div>
        <div class="footer">
          <p>Regards,<br><b>SCFC Team</b></p>
        </div>
      </div>
    </body>
    </html>
  `;

  const textContent = `
SCFC Grade Calculator
Verify Your Email Address

Hello ${name || usn},

Please verify your recovery email for USN ${usn} using the link below:
${verifyLink}

Regards,
SCFC Team
  `;

  return await dispatchEmail({ toEmail, subject, htmlContent, textContent });
}

/**
 * Send Change Email Address Verification
 */
async function sendChangeEmailVerification({ toEmail, name, usn, token }) {
  const urlCheck = resolveSafeAppUrl();
  if (!urlCheck.ok) {
    console.error('❌ Blocked change-email verification:', urlCheck.error);
    return { success: false, error: urlCheck.error };
  }
  const verifyLink = `${urlCheck.url}/verify-email-change?token=${token}`;

  const subject = 'SCFC – Verify Your New Email Address';
  const htmlContent = `
    <!DOCTYPE html>
    <html>
    <head>
      <meta charset="utf-8">
      <title>Verify Your New SCFC Email</title>
      <style>
        body { font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; background-color: #0c1024; color: #f3f5ff; margin: 0; padding: 24px; }
        .container { max-width: 540px; margin: 0 auto; background: #171a30; border: 1px solid rgba(255,255,255,0.12); border-radius: 20px; padding: 32px; box-shadow: 0 10px 30px rgba(0,0,0,0.5); }
        .logo { font-size: 24px; font-weight: 800; color: #6C63FF; text-align: center; margin-bottom: 24px; font-family: 'Outfit', sans-serif; }
        h2 { font-size: 20px; font-weight: 700; color: #ffffff; margin-bottom: 12px; }
        p { font-size: 14px; line-height: 1.6; color: #93a0c7; margin-bottom: 20px; }
        .btn-wrap { text-align: center; margin: 30px 0; }
        .btn { background: linear-gradient(135deg, #6C63FF, #8B5CF6); color: #ffffff !important; text-decoration: none; padding: 14px 28px; border-radius: 12px; font-weight: 700; font-size: 15px; display: inline-block; box-shadow: 0 6px 20px rgba(108,99,255,0.4); }
        .footer { border-top: 1px solid rgba(255,255,255,0.08); padding-top: 18px; margin-top: 24px; font-size: 12px; color: #6b7280; text-align: center; }
        .link-text { font-size: 11px; word-break: break-all; color: #8B5CF6; }
      </style>
    </head>
    <body>
      <div class="container">
        <div class="logo">SCFC Grade Calculator</div>
        <h2>Verify Your New Email Address</h2>
        <p>Hello <b>${name || usn}</b>,</p>
        <p>A request was made to change the email address associated with your SCFC account (USN: <b>${usn}</b>) to <b>${toEmail}</b>.</p>
        <p>Please click the button below to verify and confirm your new email address:</p>
        <div class="btn-wrap">
          <a href="${verifyLink}" class="btn" target="_blank">VERIFY NEW EMAIL</a>
        </div>
        <p>If you did not request this change, you can safely ignore this email and your existing email address will remain unchanged.</p>
        <div class="footer">
          <p>Or copy and paste this link into your browser:<br><span class="link-text">${verifyLink}</span></p>
          <p>Regards,<br><b>SCFC Team</b></p>
        </div>
      </div>
    </body>
    </html>
  `;

  const textContent = `
SCFC Grade Calculator
Verify Your New Email Address

Hello ${name || usn},

A request was made to update your SCFC account email (USN: ${usn}) to ${toEmail}.

Please confirm your new email address using the link below:
${verifyLink}

If you did not request this email change, please ignore this message.

Regards,
SCFC Team
  `;

  return await dispatchEmail({ toEmail, subject, htmlContent, textContent });
}

function getBulkEmailDispatchPolicy() {
  const dryRunEnv = String(process.env.EMAIL_DRY_RUN || 'true').toLowerCase() !== 'false';
  const productionAuthorized = String(process.env.PRODUCTION_EMAIL_AUTHORIZED || 'false').toLowerCase() === 'true';
  const gmailConfigured = Boolean(
    process.env.GOOGLE_CLIENT_ID &&
    process.env.GOOGLE_CLIENT_SECRET &&
    process.env.GOOGLE_REFRESH_TOKEN
  );
  return {
    dryRunEnv,
    productionAuthorized,
    gmailConfigured,
    productionSendAllowed: !dryRunEnv && productionAuthorized && gmailConfigured,
    senderDomain: (getGmailSenderEmail().split('@')[1] || 'gmail.com')
  };
}

/**
 * Privacy-safe public capability summary for Admin UI (never exposes env flags, tokens, or secrets).
 */
function getPublicEmailCapability() {
  const policy = getBulkEmailDispatchPolicy();
  return {
    liveEmailCapable: Boolean(policy.productionSendAllowed),
    gmailReady: Boolean(policy.gmailConfigured)
  };
}

/**
 * Validate Gmail OAuth2 access-token refresh without sending any email.
 */
async function verifyGmailOAuthConnection() {
  const oauth2Client = getGmailOAuth2Client();
  if (!oauth2Client) {
    return { valid: false, error: 'Gmail OAuth credentials are incomplete on the server.' };
  }
  try {
    const tokenResp = await oauth2Client.getAccessToken();
    const token = tokenResp && (typeof tokenResp === 'string' ? tokenResp : tokenResp.token);
    if (!token) {
      return { valid: false, error: 'Gmail OAuth did not return a valid access token.' };
    }
    return { valid: true };
  } catch (err) {
    const msg = (err && err.message) || 'Gmail OAuth validation failed';
    return {
      valid: false,
      error: /invalid_grant|invalid_client|unauthorized/i.test(msg)
        ? 'Gmail OAuth credentials expired or revoked (invalid_grant). Re-authorize Gmail OAuth on the server.'
        : 'Unable to authenticate with Gmail OAuth.'
    };
  }
}

function escapeEmailHtml(val) {
  return String(val || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Send Bulk Announcement Email via existing Gmail API OAuth2 infrastructure.
 * Respects EMAIL_DRY_RUN and PRODUCTION_EMAIL_AUTHORIZED safeguards:
 * zero real emails are dispatched unless explicitly authorized on the server.
 */
async function sendBulkAnnouncementEmail({
  toEmail,
  studentName,
  usn,
  title,
  subject,
  category = 'General Announcement',
  htmlContent,
  textContent,
  actionText = '',
  actionUrl = '',
  publishAt = null,
  dryRun = true
}) {
  if (!toEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(toEmail).trim())) {
    return { success: false, error: 'Recipient email address is invalid or missing.' };
  }

  const cleanTo = String(toEmail).trim().toLowerCase();
  const safeSubject = String(subject || title || 'SCFC StudentOS Announcement').slice(0, 220);
  const safeTitle = escapeEmailHtml(title || safeSubject);
  const safeCategory = escapeEmailHtml(category || 'General Announcement');
  const safeStudent = escapeEmailHtml(studentName || usn || 'Student');
  const safeActionText = escapeEmailHtml(actionText);
  const safeActionUrl = (actionUrl && /^https?:\/\//i.test(actionUrl))
    ? actionUrl
    : (actionUrl && String(actionUrl).startsWith('/') ? `${getAppUrl()}${actionUrl}` : '');
  const formattedDate = publishAt ? new Date(publishAt).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '';

  const htmlEmail = `
    <!DOCTYPE html>
    <html>
    <head>
      <meta charset="utf-8">
      <title>${safeTitle}</title>
      <style>
        body { font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; background-color: #080c1c; color: #f3f5ff; margin: 0; padding: 24px; }
        .container { max-width: 580px; margin: 0 auto; background: #101733; border: 1px solid rgba(108,99,255,0.28); border-radius: 18px; padding: 28px; box-shadow: 0 12px 34px rgba(0,0,0,0.45); }
        .header { display: flex; justify-content: space-between; align-items: center; border-bottom: 1px solid rgba(255,255,255,0.10); padding-bottom: 16px; margin-bottom: 20px; }
        .brand { font-size: 20px; font-weight: 800; color: #8B5CF6; }
        .badge { display: inline-block; padding: 4px 10px; border-radius: 999px; font-size: 11px; font-weight: 700; background: rgba(108,99,255,0.2); color: #c4b5fd; border: 1px solid rgba(108,99,255,0.35); }
        h2 { font-size: 20px; font-weight: 700; color: #ffffff; margin: 0 0 12px; }
        .body-copy { font-size: 14px; line-height: 1.65; color: #cbd5e1; margin: 14px 0 22px; }
        .btn-wrap { margin: 24px 0; }
        .btn { background: linear-gradient(135deg, #6C63FF, #8B5CF6); color: #ffffff !important; text-decoration: none; padding: 12px 24px; border-radius: 10px; font-weight: 700; font-size: 14px; display: inline-block; }
        .footer { border-top: 1px solid rgba(255,255,255,0.08); padding-top: 16px; margin-top: 24px; font-size: 12px; color: #94a3b8; }
      </style>
    </head>
    <body>
      <div class="container">
        <div class="header">
          <span class="brand">SCFC StudentOS</span>
          <span class="badge">${safeCategory}</span>
        </div>
        <h2>${safeTitle}</h2>
        <p style="font-size:14px; color:#94a3b8; margin:0 0 12px;">Dear <b>${safeStudent}</b>,</p>
        <div class="body-copy">${htmlContent || ''}</div>
        ${(safeActionText && safeActionUrl) ? `<div class="btn-wrap"><a href="${escapeEmailHtml(safeActionUrl)}" class="btn" target="_blank">${safeActionText}</a></div>` : ''}
        <div class="footer">
          ${formattedDate ? `<div>Published: ${escapeEmailHtml(formattedDate)}</div>` : ''}
          <div style="margin-top:6px;">SCFC StudentOS Official Communication · Please do not share sensitive account credentials.</div>
        </div>
      </div>
    </body>
    </html>
  `;

  const textEmail = [
    `SCFC StudentOS — ${category}`,
    title || safeSubject,
    '',
    `Dear ${studentName || usn || 'Student'},`,
    '',
    textContent || '',
    (safeActionText && safeActionUrl) ? `\n${actionText}: ${safeActionUrl}` : '',
    '',
    'Regards,',
    'SCFC StudentOS Administration'
  ].filter(Boolean).join('\n');

  const policy = getBulkEmailDispatchPolicy();
  if (dryRun || !policy.productionSendAllowed) {
    createBase64UrlMimeMessage({
      to: cleanTo,
      from: getGmailSenderEmail(),
      subject: safeSubject,
      htmlContent: htmlEmail,
      textContent: textEmail
    });
    await recordSystemEvent({
      category: 'email',
      severity: 'info',
      eventType: 'email_dry_run_simulated',
      provider: 'gmail-dry-run',
      deliveryState: 'not_applicable',
      usn: usn || '',
      message: `[DRY-RUN] Simulated bulk announcement email to ${maskEmail(cleanTo)} (Subject: ${safeSubject})`
    });
    return {
      success: true,
      simulated: true,
      provider: 'gmail-dry-run',
      id: `dryrun-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    };
  }

  return await sendViaGmailApi({
    toEmail: cleanTo,
    subject: safeSubject,
    htmlContent: htmlEmail,
    textContent: textEmail
  });
}

module.exports = {
  resolveSafeAppUrl,
  getAppUrl,
  dispatchEmail,
  sendPasswordResetEmail,
  sendRegistrationVerificationEmail,
  sendVerificationEmail,
  sendChangeEmailVerification,
  sendViaGmailApi,
  sendBulkAnnouncementEmail,
  getBulkEmailDispatchPolicy,
  getPublicEmailCapability,
  verifyGmailOAuthConnection
};
