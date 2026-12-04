import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { extractBreakingChanges, formatTelegramMessage } from "./parse-breaking.mjs";

function appendSummary(markdown) {
  const summaryPath = process.env.GITHUB_STEP_SUMMARY;
  if (!summaryPath) return;
  appendFileSync(summaryPath, `${markdown}\n`);
}

function loadRelease(env = process.env) {
  const eventName = (env.EVENT_NAME || "").trim();
  const inputTag = (env.INPUT_TAG || "").trim();
  const eventPayload = env.GITHUB_EVENT_PATH
    ? JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, "utf8"))
    : {};

  if (eventName === "release" && eventPayload.action && eventPayload.action !== "published") {
    return { skippedAction: String(eventPayload.action) };
  }

  if (
    eventName === "release" &&
    eventPayload.release &&
    (!inputTag || inputTag === eventPayload.release.tag_name)
  ) {
    return { release: eventPayload.release };
  }

  const tag = inputTag || eventPayload.release?.tag_name;
  if (!tag) {
    throw new Error("No release tag provided and event has no release payload.");
  }

  const repo = (env.GITHUB_REPOSITORY || "").trim();
  if (!repo) {
    throw new Error("GITHUB_REPOSITORY is required to look up a release by tag.");
  }

  const raw = execFileSync(
    "gh",
    ["api", `repos/${repo}/releases/tags/${encodeURIComponent(tag)}`],
    { encoding: "utf8" }
  );
  return { release: JSON.parse(raw) };
}

async function main() {
  const productName = (process.env.PRODUCT_NAME || "").trim();
  const dryRun = process.env.DRY_RUN === "true";
  const botToken = (process.env.TELEGRAM_BOT_TOKEN || "").trim();
  const chatId = (process.env.TELEGRAM_CHAT_ID || "").trim();
  const threadIdRaw = (process.env.TELEGRAM_MESSAGE_THREAD_ID || "").trim();

  if (!productName) {
    throw new Error("PRODUCT_NAME is required");
  }

  const loaded = loadRelease(process.env);
  if (loaded.skippedAction) {
    console.log(`Skipped ${productName}: release action is "${loaded.skippedAction}", not "published".`);
    appendSummary(
      `Skipped Telegram post for **${productName}** (release action \`${loaded.skippedAction}\`).`
    );
    return;
  }

  const { release } = loaded;
  const tag = String(release.tag_name || "").trim();
  const releaseUrl = String(release.html_url || "").trim();
  const releaseBody = String(release.body || "");

  if (!tag) {
    throw new Error("Release is missing tag_name");
  }
  if (!releaseUrl) {
    throw new Error("Release is missing html_url");
  }

  if (release.draft) {
    console.log(`Skipped ${productName} ${tag}: draft release.`);
    appendSummary(`Skipped Telegram post for **${productName} ${tag}** (draft release).`);
    return;
  }

  if (release.prerelease) {
    console.log(`Skipped ${productName} ${tag}: pre-release.`);
    appendSummary(`Skipped Telegram post for **${productName} ${tag}** (pre-release).`);
    return;
  }

  const breakingText = extractBreakingChanges(releaseBody);
  if (!breakingText) {
    console.log(`Skipped ${productName} ${tag}: no ## Breaking Changes section.`);
    appendSummary(
      `Skipped Telegram post for **${productName} ${tag}** (no \`## Breaking Changes\` section).`
    );
    return;
  }

  const messageHtml = formatTelegramMessage({
    productName,
    tag,
    releaseUrl,
    breakingText,
  });

  if (dryRun) {
    console.log("Dry run enabled. Rendered Telegram HTML:\n");
    console.log(messageHtml);
    appendSummary(
      [
        `### Dry run: Breaking release message for ${productName} ${tag}`,
        "",
        "```html",
        messageHtml,
        "```",
      ].join("\n")
    );
    return;
  }

  if (!botToken) {
    throw new Error("TELEGRAM_BOT_TOKEN is required to post breaking release notifications");
  }
  if (!chatId) {
    throw new Error("TELEGRAM_CHAT_ID is required to post breaking release notifications");
  }

  const payload = {
    chat_id: chatId,
    text: messageHtml,
    parse_mode: "HTML",
    link_preview_options: { is_disabled: true },
  };

  if (threadIdRaw !== "") {
    const threadId = Number(threadIdRaw);
    if (!Number.isInteger(threadId)) {
      throw new Error(`TELEGRAM_MESSAGE_THREAD_ID must be an integer, got "${threadIdRaw}"`);
    }
    payload.message_thread_id = threadId;
  }

  const apiBase = (process.env.TELEGRAM_API_BASE || "https://api.telegram.org").replace(/\/+$/, "");
  const response = await fetch(`${apiBase}/bot${botToken}/sendMessage`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });

  const data = await response.json().catch(() => null);
  if (!response.ok || !data?.ok) {
    const desc = data?.description || response.statusText || "Unknown error";
    throw new Error(`Telegram sendMessage failed (${response.status}): ${desc}`);
  }

  const messageId = data.result?.message_id ?? "";
  console.log(`Posted breaking release announcement for ${productName} ${tag} (message_id=${messageId}).`);
  appendSummary(
    `Posted breaking release announcement for **${productName} ${tag}** to Telegram (message_id \`${messageId}\`).`
  );
}

main().catch((err) => {
  console.error(err?.message || String(err));
  process.exit(1);
});
