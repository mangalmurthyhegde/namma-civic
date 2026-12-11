// Namma Civic — Gmail API mailer (server-side only).
// Sends real transactional email through the Gmail API using the Google OAuth2
// refresh-token flow. Scope is gmail.send ONLY — the token cannot read mail.
// Credentials never leave the server and are never logged: googleapis error
// objects can contain the Authorization header, so only the error code and
// HTTP status are ever recorded.
// Test seam: __setTestMailer(fn) replaces sending in automated tests ONLY.
'use strict';
const { google } = require('googleapis');

let testMailer = null;

function isMailerConfigured() {
  return Boolean(
    (process.env.GOOGLE_CLIENT_ID || '').trim() &&
    (process.env.GOOGLE_CLIENT_SECRET || '').trim() &&
    (process.env.GOOGLE_REFRESH_TOKEN || '').trim() &&
    (process.env.GMAIL_SENDER_EMAIL || '').trim()
  );
}

function purposeLabel(purpose) {
  if (purpose === 'register') return { en: 'verify your email address', kn: 'ನಿಮ್ಮ ಇಮೇಲ್ ವಿಳಾಸವನ್ನು ಪರಿಶೀಲಿಸಿ' };
  if (purpose === 'reset') return { en: 'reset your password', kn: 'ನಿಮ್ಮ ಪಾಸ್‌ವರ್ಡ್ ಮರುಹೊಂದಿಸಿ' };
  return { en: 'sign in', kn: 'ಸೈನ್ ಇನ್ ಮಾಡಿ' };
}

function buildOtpEmail({ to, code, purpose }) {
  const from = (process.env.GMAIL_SENDER_EMAIL || '').trim();
  const label = purposeLabel(purpose);
  const subject = `Your Namma Civic verification code: ${code}`;
  const text = [
    'Namma Civic — email verification',
    '',
    `Your verification code is: ${code}`,
    '',
    `Use this code to ${label.en}. The code is valid for 10 minutes and can be used only once.`,
    '',
    'Never share this code with anyone. Namma Civic staff will never ask for it.',
    "If you did not request this code, ignore this email — no account change has been made.",
    '',
    '—',
    'ನಮ್ಮ ಸಿವಿಕ್ — ಇಮೇಲ್ ಪರಿಶೀಲನೆ',
    '',
    `ನಿಮ್ಮ ಪರಿಶೀಲನಾ ಕೋಡ್: ${code}`,
    '',
    `ಈ ಕೋಡ್ ಬಳಸಿ ${label.kn}. ಕೋಡ್ 10 ನಿಮಿಷಗಳ ಕಾಲ ಮಾತ್ರ ಮಾನ್ಯವಾಗಿರುತ್ತದೆ ಮತ್ತು ಒಮ್ಮೆ ಮಾತ್ರ ಬಳಸಬಹುದು.`,
    '',
    'ಈ ಕೋಡ್ ಅನ್ನು ಯಾರೊಂದಿಗೂ ಹಂಚಿಕೊಳ್ಳಬೇಡಿ. ನಮ್ಮ ಸಿವಿಕ್ ಸಿಬ್ಬಂದಿ ಇದನ್ನು ಎಂದಿಗೂ ಕೇಳುವುದಿಲ್ಲ.',
    'ನೀವು ಈ ಕೋಡ್ ಕೇಳಿಲ್ಲದಿದ್ದರೆ, ಈ ಇಮೇಲ್ ನಿರ್ಲಕ್ಷಿಸಿ — ಯಾವುದೇ ಖಾತೆ ಬದಲಾವಣೆ ಆಗಿಲ್ಲ.',
    '',
    'Namma Civic — independent civic-tech project, not a government service.',
  ].join('\n');
  const html = `<!DOCTYPE html><html><body style="font-family:Arial,sans-serif;color:#111;line-height:1.6;max-width:560px;margin:0 auto;padding:24px;">
<h2 style="margin:0 0 8px;">Namma Civic — email verification</h2>
<p>Your verification code is:</p>
<p style="font-size:32px;font-weight:700;letter-spacing:6px;margin:8px 0;">${code}</p>
<p>Use this code to ${label.en}. The code is valid for <strong>10 minutes</strong> and can be used only once.</p>
<p><strong>Never share this code with anyone.</strong> Namma Civic staff will never ask for it.</p>
<p>If you did not request this code, ignore this email — no account change has been made.</p>
<hr style="border:none;border-top:1px solid #ddd;margin:24px 0;">
<h2 style="margin:0 0 8px;">ನಮ್ಮ ಸಿವಿಕ್ — ಇಮೇಲ್ ಪರಿಶೀಲನೆ</h2>
<p>ನಿಮ್ಮ ಪರಿಶೀಲನಾ ಕೋಡ್:</p>
<p style="font-size:32px;font-weight:700;letter-spacing:6px;margin:8px 0;">${code}</p>
<p>ಈ ಕೋಡ್ ಬಳಸಿ ${label.kn}. ಕೋಡ್ <strong>10 ನಿಮಿಷಗಳ</strong> ಕಾಲ ಮಾತ್ರ ಮಾನ್ಯವಾಗಿರುತ್ತದೆ ಮತ್ತು ಒಮ್ಮೆ ಮಾತ್ರ ಬಳಸಬಹುದು.</p>
<p><strong>ಈ ಕೋಡ್ ಅನ್ನು ಯಾರೊಂದಿಗೂ ಹಂಚಿಕೊಳ್ಳಬೇಡಿ.</strong> ನಮ್ಮ ಸಿವಿಕ್ ಸಿಬ್ಬಂದಿ ಇದನ್ನು ಎಂದಿಗೂ ಕೇಳುವುದಿಲ್ಲ.</p>
<p style="color:#555;font-size:13px;">Namma Civic — independent civic-tech project, not a government service.</p>
</body></html>`;
  return { from, to, subject, text, html };
}

function toRawMessage({ from, to, subject, text, html }) {
  const encodedSubject = `=?UTF-8?B?${Buffer.from(subject, 'utf8').toString('base64')}?=`;
  const boundary = 'nc-otp-' + require('crypto').randomBytes(8).toString('hex');
  const parts = [
    `From: "Namma Civic" <${from}>`,
    `To: ${to}`,
    `Subject: ${encodedSubject}`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: 8bit',
    '',
    text,
    '',
    `--${boundary}`,
    'Content-Type: text/html; charset="UTF-8"',
    'Content-Transfer-Encoding: 8bit',
    '',
    html,
    '',
    `--${boundary}--`,
    '',
  ];
  return Buffer.from(parts.join('\r\n'), 'utf8').toString('base64url');
}

async function sendOtpEmail({ to, code, purpose }) {
  if (testMailer) return testMailer({ to, code, purpose });
  if (!isMailerConfigured()) {
    const err = new Error('Gmail is not configured');
    err.code = 'MAILER_NOT_CONFIGURED';
    err.status = 503;
    throw err;
  }
  const oauth2 = new google.auth.OAuth2(
    process.env.GOOGLE_CLIENT_ID,
    process.env.GOOGLE_CLIENT_SECRET
  );
  oauth2.setCredentials({ refresh_token: process.env.GOOGLE_REFRESH_TOKEN });
  const gmail = google.gmail({ version: 'v1', auth: oauth2 });
  const raw = toRawMessage(buildOtpEmail({ to, code, purpose }));
  try {
    const res = await gmail.users.messages.send({ userId: 'me', requestBody: { raw } });
    return { messageId: res.data && res.data.id ? res.data.id : null };
  } catch (err) {
    // Never log the raw error: googleapis errors can carry the Authorization header.
    const status = (err && err.response && err.response.status) || 502;
    const apiError = err && err.response && err.response.data && err.response.data.error;
    const mapped = new Error('Gmail send failed');
    if (apiError === 'invalid_grant') mapped.code = 'GMAIL_REFRESH_TOKEN_INVALID';
    else if (status === 403) mapped.code = 'GMAIL_FORBIDDEN';
    else mapped.code = 'GMAIL_SEND_FAILED';
    mapped.status = status;
    console.error('[mailer] Gmail send failed:', mapped.code, 'http', status);
    throw mapped;
  }
}

function __setTestMailer(fn) { testMailer = fn || null; }
function __clearTestMailer() { testMailer = null; }
function __hasTestMailer() { return Boolean(testMailer); }

module.exports = { sendOtpEmail, isMailerConfigured, buildOtpEmail, __setTestMailer, __clearTestMailer, __hasTestMailer };
