import { test } from "node:test";
import assert from "node:assert/strict";
import { readAppChatopsSettings } from "../../src/ui/chatops.ts";

test("slack and discord chatops are off until their token is set", () => {
  assert.deepEqual(readAppChatopsSettings({}), { slack: null, discord: null });
  assert.deepEqual(readAppChatopsSettings({ SLACK_COMMAND_CHANNEL_IDS: "C1" }), { slack: null, discord: null });
});

test("a token turns its app on with the channels listed, trimmed and deduplicated", () => {
  const settings = readAppChatopsSettings({
    SLACK_APP_TOKEN: " xapp-1 ",
    SLACK_COMMAND_CHANNEL_IDS: "C1, C2,,C1",
    DISCORD_BOT_TOKEN: "bot",
  });
  assert.deepEqual(settings.slack, { token: "xapp-1", allowedChannelIds: ["C1", "C2"] });
  // No default channel: an empty list is how createChatops knows to warn and stay off.
  assert.deepEqual(settings.discord, { token: "bot", allowedChannelIds: [] });
});
