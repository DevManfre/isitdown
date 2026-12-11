/**
 * The channels `isitdown init` offers (roadmap 12.6): the common ones whose
 * whole setup fits the base path's key ceiling (`BASE_PATH_CEILING`, roadmap
 * 16.2) beside one provider. Email is the dearest and sets that ceiling; the
 * manual covers every channel this list leaves out. Email's port stays out:
 * 587 with STARTTLS is the default the operator edits only when it is wrong.
 *
 * Each field is written to `config.yml` as a `${VAR}` reference and its value
 * to `.env`, so no secret ever lands in the YAML. Variable names are the ones
 * `config.example.yml` and `.env.example` already use.
 */
export interface InitField {
  /** The setting's key under `notifications.<channel>`. */
  key: string;
  env: string;
  /** i18n key of the prompt. */
  prompt: string;
}

export interface InitChannel {
  id: string;
  /** i18n key of the name shown in the menu. */
  label: string;
  fields: readonly InitField[];
}

export const INIT_CHANNELS: readonly InitChannel[] = [
  {
    id: "telegram",
    label: "cli.init.channel.telegram",
    fields: [
      { key: "botToken", env: "TELEGRAM_BOT_TOKEN", prompt: "cli.init.field.telegramBotToken" },
      { key: "chatId", env: "TELEGRAM_CHAT_ID", prompt: "cli.init.field.telegramChatId" },
    ],
  },
  { id: "ntfy", label: "cli.init.channel.ntfy", fields: [{ key: "topicUrl", env: "NTFY_TOPIC_URL", prompt: "cli.init.field.ntfyTopicUrl" }] },
  { id: "discord", label: "cli.init.channel.discord", fields: [{ key: "webhookUrl", env: "DISCORD_WEBHOOK_URL", prompt: "cli.init.field.discordWebhookUrl" }] },
  { id: "slack", label: "cli.init.channel.slack", fields: [{ key: "webhookUrl", env: "SLACK_WEBHOOK_URL", prompt: "cli.init.field.slackWebhookUrl" }] },
  { id: "webhook", label: "cli.init.channel.webhook", fields: [{ key: "url", env: "WEBHOOK_URL", prompt: "cli.init.field.webhookUrl" }] },
  {
    id: "email",
    label: "cli.init.channel.email",
    fields: [
      { key: "host", env: "SMTP_HOST", prompt: "cli.init.field.emailHost" },
      { key: "username", env: "SMTP_USERNAME", prompt: "cli.init.field.emailUsername" },
      { key: "password", env: "SMTP_PASSWORD", prompt: "cli.init.field.emailPassword" },
      { key: "from", env: "SMTP_FROM", prompt: "cli.init.field.emailFrom" },
      { key: "to", env: "SMTP_TO", prompt: "cli.init.field.emailTo" },
    ],
  },
];
