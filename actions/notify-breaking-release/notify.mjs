import { appendFileSync } from "node:fs";
import { extractBreakingChanges, formatTelegramMessage } from "./parse-breaking.mjs";

function setOutput(name, value) {
  const outputPath = process.env.GITHUB_OUTPUT;
  if (!outputPath) return;
  const serialized = String(value ?? "").replace(/\r?\n/g, " ");
  appendFileSync(outputPath, `${name}=${serialized}\n`);
}

function appendSummary(markdown) {
  const summaryPath = process.env.GITHUB_STEP_SUMMARY;
  if (!summaryPath) return;
  appendFileSync(summaryPath, `${markdown}\n`);
}

async function main() {
  const productName = (process.env.PRODUCT_NAME || "").trim();
  const tag = (process.env.RELEASE_TAG || "").trim();
  const releaseUrl = (process.env.RELEASE_URL || "").trim();
  const releaseBody = process.env.RELEASE_BODY || "";
  const isDraft = process.env.RELEASE_DRAFT === "true";
  const isPrerelease = process.env.RELEASE_PRERELEASE === "true";
  const dryRun = process.env.DRY_RUN === "true";
  const botToken = (process.env.TELEGRAM_BOT_TOKEN || "").trim();
  const chatId = (process.env.TELEGRAM_CHAT_ID || "").trim();
  const threadIdRaw = (process.env.TELEGRAM_MESSAGE_THREAD_ID || "").trim();

  if (!productName) {
    throw new Error("PRODUCT_NAME is required");
  }
  if (!tag) {
    throw new Error("RELEASE_TAG is required");
  }
  if (!releaseUrl) {
    throw new Error("RELEASE_URL is required");
  }

  if (isDraft) {
    console.log(`Skipping ${productName} ${tag}: release is a draft.`);
    appendSummary(`Skipped Telegram post for **${productName} ${tag}** (draft release).`);
    setOutput("posted", "false");
    setOutput("reason", "draft");
    return;
  }

  if (isPrerelease) {
    console.log(`Skipping ${productName} ${tag}: release is a pre-release.`);
    appendSummary(`Skipped Telegram post for **${productName} ${tag}** (pre-release).`);
    setOutput("posted", "false");
    setOutput("reason", "prerelease");
    return;
  }

  const breakingMarkdown = extractBreakingChanges(releaseBody);
  if (!breakingMarkdown) {
    console.log(`Skipping ${productName} ${tag}: no ## Breaking Changes section found.`);
    appendSummary(
      `Skipped Telegram post for **${productName} ${tag}** (no \`## Breaking Changes\` section).`
    );
    setOutput("posted", "false");
    setOutput("reason", "no-breaking-changes");
    return;
  }

  const messageHtml = formatTelegramMessage({
    productName,
    tag,
    releaseUrl,
    breakingMarkdown,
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
    setOutput("posted", "false");
    setOutput("reason", "dry-run");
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
  setOutput("posted", "true");
  setOutput("reason", "sent");
  setOutput("message_id", String(messageId));
}

main().catch((err) => {
  console.error(err?.message || String(err));
  process.exit(1);
});
