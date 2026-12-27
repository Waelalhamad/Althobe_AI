// Reads settings from environment variables (.env). Fails fast if something required is missing.

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`Missing required environment variable: ${name} (see .env.example)`);
  }
  return value;
}

function optional(name: string, fallback: string): string {
  return process.env[name]?.trim() || fallback;
}

export const config = {
  port: Number(optional("PORT", "3000")),

  openai: {
    // OPENAI_API_KEY is read by the OpenAI SDK itself.
    model: optional("OPENAI_MODEL", "gpt-5.4-mini"),
    // How much the model "thinks" before answering. Thinking tokens are billed,
    // and shop questions need little of it. Values: minimal | low | medium | high
    reasoningEffort: optional("OPENAI_REASONING_EFFORT", "low") as "none" | "minimal" | "low" | "medium" | "high",
    // Background work (the check before a reply goes out, follow-ups, lessons, order drafts, chat reviews):
    // a cheaper model, so only the customer replies pay for the big one.
    supportModel: optional("OPENAI_SUPPORT_MODEL", "gpt-5.4-mini"),
  },

  // WhatsApp Cloud API with Coexistence (number stays in the WhatsApp Business app).
  // Provider "dualhook" (default, cheapest) or "360dialog".
  whatsapp: {
    provider: optional("WHATSAPP_PROVIDER", "dualhook") as "dualhook" | "360dialog",
    get enabled() {
      return Boolean(
        this.provider === "dualhook" ? process.env.DUALHOOK_API_KEY?.trim() : process.env.D360_API_KEY?.trim(),
      );
    },
    dualhook: {
      baseUrl: optional("DUALHOOK_BASE_URL", "https://api.dualhook.com/v25.0").replace(/\/+$/, ""),
      get apiKey() {
        return required("DUALHOOK_API_KEY");
      },
    },
    d360: {
      baseUrl: optional("D360_BASE_URL", "https://waba-v2.360dialog.io").replace(/\/+$/, ""),
      get apiKey() {
        return required("D360_API_KEY");
      },
    },
    // Our number's Phone Number ID (from the provider dashboard). Required for Dualhook;
    // also used to ignore webhooks that aren't for our number.
    phoneNumberId: process.env.WA_PHONE_NUMBER_ID?.trim() || undefined,
    // More numbers on Dualhook, each with its own key: "<phone number id>:<api key>,…". A customer who writes to one
    // of them gets the AI's replies from it. Same webhook URL and verify token as the main number.
    extraLines: (process.env.WA_EXTRA_LINES ?? "")
      .split(",")
      .map((pair) => pair.split(":").map((s) => s.trim()))
      .flatMap(([id, key]) => (id && key ? [{ phoneNumberId: id, apiKey: key }] : [])),
    // Meta's webhook verification (GET hub.challenge) checks this value. Set the same value in Dualhook.
    verifyToken: process.env.WA_VERIFY_TOKEN?.trim() || undefined,
    // When the team replies from the WhatsApp Business app, or the AI hands off,
    // the AI stays silent with that customer for this many hours.
    humanPauseHours: Number(optional("HUMAN_PAUSE_HOURS", "12")),
  },

  // Messenger (the Facebook page) and Instagram (linked to the page), straight from Meta: our own app,
  // a system user's token and webhooks on /meta/webhook.
  meta: {
    get enabled() {
      return Boolean(this.accessToken && this.appSecret);
    },
    graphUrl: optional("META_GRAPH_URL", "https://graph.facebook.com/v25.0").replace(/\/+$/, ""),
    appId: process.env.META_APP_ID?.trim() || undefined,
    // Signs every webhook (X-Hub-Signature-256); deliveries without a valid signature are refused.
    appSecret: process.env.META_APP_SECRET?.trim() ?? "",
    // The system user's token (or the page token itself); the page token is read from it at startup.
    accessToken: process.env.META_ACCESS_TOKEN?.trim() ?? "",
    // Meta's webhook verification (GET hub.challenge) checks this value.
    verifyToken: process.env.META_VERIFY_TOKEN?.trim() || undefined,
    pageId: optional("META_PAGE_ID", "113663356959082"),
    instagramId: optional("META_INSTAGRAM_ID", "17841451978447995"),
    // Instagram API with Instagram Login (the app's "API setup with Instagram login"): the account's own token
    // ("Generate token") and the Instagram app secret shown there. With them Instagram is read and sent through
    // graph.instagram.com, which serves our own account without Advanced Access; without them, through the page.
    igToken: process.env.META_IG_TOKEN?.trim() ?? "",
    igAppSecret: process.env.META_IG_APP_SECRET?.trim() ?? "",
    igGraphUrl: optional("META_IG_GRAPH_URL", "https://graph.instagram.com/v23.0").replace(/\/+$/, ""),
  },

  // Instagram + Messenger through Chatwoot.
  chatwoot: {
    enabled: Boolean(process.env.CHATWOOT_BOT_TOKEN?.trim()),
    baseUrl: optional("CHATWOOT_BASE_URL", "https://app.chatwoot.com").replace(/\/+$/, ""),
    // Access token of the Agent Bot (Settings → Bots → your bot).
    get botToken() {
      return required("CHATWOOT_BOT_TOKEN");
    },
    // An agent's own access token (Profile settings → Access Token): reads the conversation's messages, which
    // Chatwoot doesn't let a bot do. Without it the AI sees only the message it answers.
    userToken: process.env.CHATWOOT_USER_TOKEN?.trim() || undefined,
    // Optional: if Chatwoot signs deliveries (X-Chatwoot-Signature), set the webhook secret here.
    webhookSecret: process.env.CHATWOOT_WEBHOOK_SECRET?.trim() || undefined,
  },

  // Secret part of the webhook URLs: https://your-server/whatsapp/<WEBHOOK_TOKEN>
  get webhookToken() {
    return required("WEBHOOK_TOKEN");
  },

  // "off" = listen-only: store incoming messages but never reply. Use while the knowledge files aren't ready.
  aiReplies: optional("AI_REPLIES", "on") !== "off",

  databasePath: optional("DATABASE_PATH", "data/agent.db"),

  // Files: downloaded photos/voice notes (DATA_DIR/media) and product photos (DATA_DIR/catalog).
  // On Railway: DATA_DIR=/data (the volume).
  dataDir: optional("DATA_DIR", "data"),

  // Public address of this server; WhatsApp downloads the product photos we send from here.
  publicUrl: (
    process.env.PUBLIC_URL?.trim() ||
    (process.env.RAILWAY_PUBLIC_DOMAIN ? `https://${process.env.RAILWAY_PUBLIC_DOMAIN}` : "")
  ).replace(/\/+$/, ""),

  media: {
    // Speech-to-text for voice notes.
    transcribeModel: optional("OPENAI_TRANSCRIBE_MODEL", "gpt-4o-mini-transcribe"),
    // How many of the customer's latest photos the AI looks at when replying.
    maxImagesPerReply: Number(optional("MAX_IMAGES_PER_REPLY", "3")),
  },

  // Folder with the knowledge files the AI answers from (editable in the dashboard).
  knowledgeDir: optional("KNOWLEDGE_DIR", "knowledge"),

  dashboard: {
    // Password for /dashboard. The dashboard stays locked while this is not set.
    password: process.env.DASHBOARD_PASSWORD?.trim() || undefined,
    // Password of the Libya employee: it opens only his page (his cash and his stock), nothing else.
    staffPassword: process.env.STAFF_PASSWORD?.trim() || undefined,
    // Clock used for "today", the daily charts and every hour set in the dashboard (working hours, reports):
    // the team's, in Syria (Damascus is UTC+3 all year). Libya is UTC+2.
    timezoneOffsetHours: Number(optional("DASHBOARD_TZ_OFFSET_HOURS", "3")),
    // OpenAI prices in US$ per 1M tokens, for the cost estimate of a model not in MODEL_PRICES.
    price: {
      input: Number(optional("OPENAI_PRICE_INPUT", "0.25")),
      cachedInput: Number(optional("OPENAI_PRICE_CACHED_INPUT", "0.025")),
      output: Number(optional("OPENAI_PRICE_OUTPUT", "2")),
    },
  },

  // Darb Assabil (درب السبيل), the courier: confirmed orders become shipments from the dashboard.
  darb: {
    enabled: Boolean(process.env.DARB_API_KEY?.trim() && process.env.DARB_ACCOUNT_ID?.trim()),
    baseUrl: optional("DARB_BASE_URL", "https://v2.sabil.ly").replace(/\/+$/, ""),
    apiKey: process.env.DARB_API_KEY?.trim() ?? "",
    accountId: process.env.DARB_ACCOUNT_ID?.trim() ?? "",
  },

  // Wait this long after the customer's last message before replying,
  // so several quick messages ("hi" / "price?" / "size M") get one answer.
  debounceMs: Number(optional("REPLY_DEBOUNCE_MS", "4000")),

  // How many recent messages of the conversation the AI sees.
  // 20 lost what the customer had chosen: six color photos and the talk about size and price pushed his «اسود» out, and
  // the order was saved and shipped beige (#394, Dec 2026).
  historyLimit: Number(optional("HISTORY_LIMIT", "80")),
};

// OpenAI list prices in US$ per 1M tokens, by model name prefix (the API answers with e.g. "gpt-5.5-2026-04-23").
// Models not listed use the OPENAI_PRICE_* values.
const MODEL_PRICES: Record<string, { input: number; cachedInput: number; output: number }> = {
  "gpt-5.5": { input: 5, cachedInput: 0.5, output: 30 },
  "gpt-5-mini": { input: 0.25, cachedInput: 0.025, output: 2 }, // retired by OpenAI 2026-12-11
  "gpt-5.4-mini": { input: 0.75, cachedInput: 0.075, output: 4.5 },
};

// What one AI call cost. completion includes the thinking tokens.
export function aiCostUsd(model: string | null | undefined, prompt: number, cached: number, completion: number): number {
  const key = Object.keys(MODEL_PRICES)
    .filter((k) => model?.startsWith(k))
    .sort((a, b) => b.length - a.length)[0];
  const p = key ? MODEL_PRICES[key]! : config.dashboard.price;
  return ((prompt - cached) * p.input + cached * p.cachedInput + completion * p.output) / 1_000_000;
}
