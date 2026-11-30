const { isProd, isTest } = require("./config");

// In tests, messages are collected here instead of being sent.
const outbox = [];

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function verificationEmail(name, link) {
  const n = escapeHtml(name);
  const l = escapeHtml(link);
  return {
    subject: "Confirm your email for Pet Care Passport",
    text:
      `Hi ${name},\n\nWelcome to Pet Care Passport. Confirm your email to get started:\n\n${link}\n\n` +
      `This link works for 24 hours. If you didn't create an account, you can ignore this email.\n`,
    html: `<div style="background:#FBF6EC;padding:32px 16px;font-family:Arial,Helvetica,sans-serif;color:#2E2419">
  <div style="max-width:480px;margin:0 auto;background:#FFFDF8;border:1px solid #EADFCB;border-radius:16px;padding:32px">
    <h1 style="font-family:Georgia,'Times New Roman',serif;font-size:24px;margin:0 0 12px">Welcome, ${n}</h1>
    <p style="font-size:16px;line-height:1.5;margin:0 0 24px">Confirm your email so you can start keeping your pet's care in one place.</p>
    <p style="margin:0 0 24px"><a href="${l}" style="display:inline-block;background:#3B6B5A;color:#ffffff;text-decoration:none;font-weight:bold;padding:14px 22px;border-radius:12px">Confirm my email</a></p>
    <p style="font-size:13px;line-height:1.5;color:#6B5B4B;margin:0 0 8px">Or paste this link into your browser:<br>${l}</p>
    <p style="font-size:13px;line-height:1.5;color:#6B5B4B;margin:0">This link works for 24 hours. If you didn't create an account, you can safely ignore this email.</p>
  </div>
</div>`,
  };
}

async function postJson(url, headers, body, label) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) {
    const detail = (await res.text().catch(() => "")).slice(0, 300);
    throw new Error(`${label} rejected the email (HTTP ${res.status}): ${detail}`);
  }
}

// Plain HTTPS APIs on purpose: Render's free tier blocks outbound SMTP ports.
async function sendMail({ to, subject, text, html }) {
  if (isTest()) {
    outbox.push({ to, subject, text, html });
    return;
  }
  const fromEmail = process.env.MAIL_FROM_EMAIL;
  const fromName = process.env.MAIL_FROM_NAME || "Pet Care Passport";

  if (process.env.RESEND_API_KEY) {
    await postJson(
      "https://api.resend.com/emails",
      { Authorization: `Bearer ${process.env.RESEND_API_KEY}` },
      { from: `${fromName} <${fromEmail || "onboarding@resend.dev"}>`, to: [to], subject, text, html },
      "Resend"
    );
    return;
  }
  if (process.env.BREVO_API_KEY) {
    if (!fromEmail) throw new Error("MAIL_FROM_EMAIL is required when using Brevo");
    await postJson(
      "https://api.brevo.com/v3/smtp/email",
      { "api-key": process.env.BREVO_API_KEY },
      { sender: { name: fromName, email: fromEmail }, to: [{ email: to }], subject, textContent: text, htmlContent: html },
      "Brevo"
    );
    return;
  }
  if (!isProd()) {
    // Local development: no provider needed, the link is printed instead.
    console.log(`\n[dev email] To: ${to}\n${text}\n`);
    return;
  }
  throw new Error("No email provider configured");
}

module.exports = { sendMail, verificationEmail, outbox };
