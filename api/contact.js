/**
 * Vercel Serverless Function: POST /api/contact
 * Validates inquiry fields and forwards them privately to Telegram
 * using server-side environment variables (never exposed to the client).
 */

async function readJsonBody(req) {
  if (req.body && typeof req.body === "object") {
    return req.body;
  }
  if (typeof req.body === "string") {
    return JSON.parse(req.body);
  }
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > 32768) {
      throw new Error("PAYLOAD_TOO_LARGE");
    }
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString("utf8");
  return raw ? JSON.parse(raw) : {};
}

async function resolveChatId(token) {
  const configured = (process.env.TELEGRAM_CHAT_ID || "").trim();
  if (configured) {
    return { chatId: configured, reason: "" };
  }
  const res = await fetch(`https://api.telegram.org/bot${token}/getUpdates`, {
    method: "GET",
  });
  if (!res.ok) {
    return {
      chatId: "",
      reason: res.status === 401 || res.status === 404
        ? "Invalid TELEGRAM_BOT_TOKEN configured on server"
        : `Telegram API error (${res.status})`,
    };
  }
  const data = await res.json();
  const updates = Array.isArray(data.result) ? data.result : [];
  for (let i = updates.length - 1; i >= 0; i -= 1) {
    const u = updates[i] || {};
    const msg =
      u.message ||
      u.edited_message ||
      u.channel_post ||
      u.edited_channel_post ||
      u.my_chat_member ||
      u.chat_member ||
      (u.callback_query && u.callback_query.message) ||
      {};
    const cid = (msg.chat && msg.chat.id) || (u.my_chat_member && u.my_chat_member.from && u.my_chat_member.from.id);
    if (cid !== undefined && cid !== null) {
      return { chatId: String(cid), reason: "" };
    }
  }
  return {
    chatId: "",
    reason: "Open your bot on Telegram, tap Message, and send hi (or set TELEGRAM_CHAT_ID)",
  };
}

module.exports = async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }

  let data;
  try {
    data = await readJsonBody(req);
  } catch (err) {
    const status = err && err.message === "PAYLOAD_TOO_LARGE" ? 413 : 400;
    return res.status(status).json({ ok: false, error: "Invalid request body" });
  }

  const requiredFields = ["name", "email", "phone", "service", "message"];
  const fields = {};
  for (const key of requiredFields) {
    const val = String((data && data[key]) || "").trim();
    if (!val) {
      return res.status(400).json({ ok: false, error: `Missing ${key}` });
    }
    if (val.length > 4000) {
      return res.status(400).json({ ok: false, error: `Field ${key} is too long` });
    }
    fields[key] = val;
  }

  const token = (process.env.TELEGRAM_BOT_TOKEN || "").trim();
  if (!token) {
    return res
      .status(503)
      .json({ ok: false, error: "Relay not configured on server" });
  }

  try {
    const { chatId, reason } = await resolveChatId(token);
    if (!chatId) {
      return res.status(502).json({
        ok: false,
        error: reason || "Open your bot on Telegram and press Start first",
      });
    }

    const text = [
      "New Portfolio Inquiry",
      "",
      `Name: ${fields.name}`,
      `Email: ${fields.email}`,
      `Phone: ${fields.phone}`,
      `Service: ${fields.service}`,
      "",
      "Message:",
      fields.message,
    ].join("\n");

    const tgRes = await fetch(
      `https://api.telegram.org/bot${token}/sendMessage`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chat_id: chatId, text }),
      }
    );

    const tgData = await tgRes.json().catch(() => ({}));
    if (!tgRes.ok || !tgData.ok) {
      const detail = typeof tgData.description === "string" ? tgData.description : "Relay service rejected the message";
      return res
        .status(502)
        .json({ ok: false, error: detail });
    }

    return res.status(200).json({ ok: true, delivered: true });
  } catch {
    return res
      .status(502)
      .json({ ok: false, error: "Could not reach relay service" });
  }
};
