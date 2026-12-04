import test from "node:test";
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  extractBreakingChanges,
  formatTelegramMessage,
} from "./parse-breaking.mjs";

const execFileAsync = promisify(execFile);
const DIR = fileURLToPath(new URL(".", import.meta.url));
const NOTIFY_SCRIPT = join(DIR, "notify.mjs");

function writeEvent(dir, name, release) {
  const path = join(dir, `${name}.json`);
  writeFileSync(path, JSON.stringify({ release }));
  return path;
}

test("extractBreakingChanges returns null when no breaking section exists", () => {
  const body = [
    "## What's Changed",
    "* feat: verify hydra crank caller by @Dodecahedr0x",
    "",
    "**Full Changelog**: https://github.com/magicblock-labs/ephemeral-rollups-sdk/compare/v0.18.0...v0.18.1",
  ].join("\n");

  assert.equal(extractBreakingChanges(body), null);
});

test("extractBreakingChanges extracts content under ## Breaking Changes until next ## or Full Changelog", () => {
  const body = [
    "## Highlights",
    "- Faster startup",
    "",
    "## Breaking Changes",
    "- Removed `legacy_crank_pda` from `ephemeral-rollups-sdk`.",
    "- Changed `DelegateArgs` layout to 96 bytes.",
    "",
    "### Migration",
    "Call `require_hydra_crank` instead.",
    "",
    "**Full Changelog**: https://github.com/magicblock-labs/ephemeral-rollups-sdk/compare/v0.18.1...v0.20.0",
  ].join("\n");

  assert.equal(
    extractBreakingChanges(body),
    [
      "- Removed `legacy_crank_pda` from `ephemeral-rollups-sdk`.",
      "- Changed `DelegateArgs` layout to 96 bytes.",
      "",
      "### Migration",
      "Call `require_hydra_crank` instead.",
    ].join("\n")
  );
});

test("extractBreakingChanges ignores headings inside HTML comments and preserves comments inside code fences", () => {
  const commentedOutSection = [
    "<!--",
    "## Breaking Changes",
    "- Commented-out template example",
    "-->",
    "",
    "## Changes",
    "- Normal fix",
  ].join("\n");
  assert.equal(extractBreakingChanges(commentedOutSection), null);

  const commentedOutStopHeading = [
    "## Breaking Changes",
    "- First breaking change.",
    "<!--",
    "## Old Section",
    "-->",
    "- Second breaking change.",
    "",
    "```html",
    "<!-- keep this code example comment -->",
    "## Not a heading",
    "```",
    "",
    "## What's Changed",
    "- Non-breaking item",
  ].join("\n");

  assert.equal(
    extractBreakingChanges(commentedOutStopHeading),
    [
      "- First breaking change.",
      "- Second breaking change.",
      "",
      "```html",
      "<!-- keep this code example comment -->",
      "## Not a heading",
      "```",
    ].join("\n")
  );
});

test("extractBreakingChanges treats None placeholders with GitHub Full Changelog footer as non-breaking", () => {
  const noneWithFooter = [
    "## Breaking Changes",
    "- None",
    "",
    "**Full Changelog**: https://github.com/magicblock-labs/hydra/compare/v0.2.1...v0.2.2",
  ].join("\n");

  assert.equal(extractBreakingChanges(noneWithFooter), null);
  assert.equal(extractBreakingChanges("## Breaking Changes\n<!-- placeholder -->\n\n## Changes\n- fix"), null);
  assert.equal(extractBreakingChanges("## Breaking Changes\n\nN/A\n"), null);
});

test("formatTelegramMessage escapes excerpt without nested HTML tags and enforces maxLength", () => {
  const shortMsg = formatTelegramMessage({
    productName: "Private Payment API",
    tag: "spl-tokens-api@v0.2.0",
    releaseUrl: "https://github.com/magicblock-labs/ephemeral-spl-token/releases/tag/spl-tokens-api%40v0.2.0",
    breakingText: "### Removed `Vec<AccountMeta>` & `POST /v1/spl/legacy-send`",
  });

  assert.equal(
    shortMsg,
    [
      "<b>Breaking Change: Private Payment API spl-tokens-api@v0.2.0</b>",
      "",
      "### Removed `Vec&lt;AccountMeta&gt;` &amp; `POST /v1/spl/legacy-send`",
      "",
      '<a href="https://github.com/magicblock-labs/ephemeral-spl-token/releases/tag/spl-tokens-api%40v0.2.0">View full release notes</a>',
    ].join("\n")
  );
  assert.doesNotMatch(shortMsg, /<code>/);

  const hugeBullets = Array.from(
    { length: 200 },
    (_, i) => `- Breaking item #${i}: replaced method_${i}<T> & helper_${i}`
  ).join("\n");

  const truncated = formatTelegramMessage({
    productName: "MagicBlock Validator",
    tag: "v3.0.0",
    releaseUrl: "https://github.com/magicblock-labs/magicblock-validator/releases/tag/v3.0.0",
    breakingText: hugeBullets,
    maxLength: 500,
  });

  assert.ok(truncated.length <= 500, `expected <= 500, got ${truncated.length}`);
  assert.match(truncated, /\.\.\.truncated\. See full release notes\./);
  assert.doesNotMatch(truncated, /&[a-z]*$/);
});

test("notify.mjs skips non-breaking/draft/prerelease releases and previews on dry-run", () => {
  const dir = mkdtempSync(join(tmpdir(), "notify-test-"));
  try {
    const skipSummary = join(dir, "skip-summary.md");
    const nonBreakingEvent = writeEvent(dir, "non-breaking", {
      tag_name: "v0.2.2",
      html_url: "https://github.com/magicblock-labs/hydra/releases/tag/v0.2.2",
      body: "## What's Changed\n* feat: raise MAX_ACCOUNTS",
      draft: false,
      prerelease: false,
    });
    execFileSync(process.execPath, [NOTIFY_SCRIPT], {
      env: {
        ...process.env,
        EVENT_NAME: "release",
        GITHUB_EVENT_PATH: nonBreakingEvent,
        GITHUB_STEP_SUMMARY: skipSummary,
        PRODUCT_NAME: "Hydra",
        DRY_RUN: "false",
      },
      encoding: "utf8",
    });
    assert.match(readFileSync(skipSummary, "utf8"), /no `## Breaking Changes` section/);

    const preSummary = join(dir, "pre-summary.md");
    const preEvent = writeEvent(dir, "prerelease", {
      tag_name: "v0.20.0-alpha.3",
      html_url: "https://github.com/magicblock-labs/ephemeral-rollups-sdk/releases/tag/v0.20.0-alpha.3",
      body: "## Breaking Changes\n- New API",
      draft: false,
      prerelease: true,
    });
    execFileSync(process.execPath, [NOTIFY_SCRIPT], {
      env: {
        ...process.env,
        EVENT_NAME: "release",
        GITHUB_EVENT_PATH: preEvent,
        GITHUB_STEP_SUMMARY: preSummary,
        PRODUCT_NAME: "Ephemeral Rollups SDK",
        DRY_RUN: "false",
      },
      encoding: "utf8",
    });
    assert.match(readFileSync(preSummary, "utf8"), /pre-release/);

    const drySummary = join(dir, "dry-summary.md");
    const dryEvent = writeEvent(dir, "dry", {
      tag_name: "v0.3.0",
      html_url: "https://github.com/magicblock-labs/magic-router/releases/tag/v0.3.0",
      body: "## Breaking Changes\n- Removed `getLegacyRoutes` RPC method.",
      draft: false,
      prerelease: false,
    });
    const stdout = execFileSync(process.execPath, [NOTIFY_SCRIPT], {
      env: {
        ...process.env,
        EVENT_NAME: "release",
        GITHUB_EVENT_PATH: dryEvent,
        GITHUB_STEP_SUMMARY: drySummary,
        PRODUCT_NAME: "Magic Router",
        DRY_RUN: "true",
      },
      encoding: "utf8",
    });
    assert.match(stdout, /Breaking Change: Magic Router v0\.3\.0/);
    assert.match(readFileSync(drySummary, "utf8"), /Dry run: Breaking release message/);

    // Missing Telegram secrets on a live breaking release fails clearly.
    assert.throws(
      () =>
        execFileSync(process.execPath, [NOTIFY_SCRIPT], {
          env: {
            ...process.env,
            EVENT_NAME: "release",
            GITHUB_EVENT_PATH: dryEvent,
            PRODUCT_NAME: "Magic Router",
            DRY_RUN: "false",
            TELEGRAM_BOT_TOKEN: "",
            TELEGRAM_CHAT_ID: "",
          },
          encoding: "utf8",
          stdio: "pipe",
        }),
      /TELEGRAM_BOT_TOKEN is required/
    );

    // workflow_dispatch looks up the release by tag via gh api.
    const binDir = join(dir, "bin");
    const fakeGh = join(binDir, "gh");
    execFileSync("mkdir", ["-p", binDir]);
    writeFileSync(
      fakeGh,
      [
        "#!/bin/sh",
        'if [ "$1" != "api" ] || [ "$2" != "repos/magicblock-labs/ephemeral-spl-token/releases/tags/spl-tokens-api%40v0.2.0" ]; then',
        '  echo "unexpected args: $*" >&2',
        "  exit 1",
        "fi",
        "cat <<'EOF'",
        '{"tag_name":"spl-tokens-api@v0.2.0","html_url":"https://github.com/magicblock-labs/ephemeral-spl-token/releases/tag/spl-tokens-api%40v0.2.0","body":"## Breaking Changes\\n- Dropped legacy route.","draft":false,"prerelease":false}',
        "EOF",
      ].join("\n"),
      { mode: 0o755 }
    );
    const dispatchOut = execFileSync(process.execPath, [NOTIFY_SCRIPT], {
      env: {
        ...process.env,
        PATH: `${binDir}:${process.env.PATH || ""}`,
        EVENT_NAME: "workflow_dispatch",
        GITHUB_EVENT_PATH: writeEvent(dir, "dispatch", null),
        GITHUB_REPOSITORY: "magicblock-labs/ephemeral-spl-token",
        INPUT_TAG: "spl-tokens-api@v0.2.0",
        PRODUCT_NAME: "Private Payment API",
        DRY_RUN: "true",
      },
      encoding: "utf8",
    });
    assert.match(dispatchOut, /Breaking Change: Private Payment API spl-tokens-api@v0\.2\.0/);
    assert.match(dispatchOut, /- Dropped legacy route\./);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("notify.mjs sends expected Telegram payload with thread ID and surfaces API errors without leaking token", async () => {
  const requests = [];
  let nextResponse = { status: 200, body: { ok: true, result: { message_id: 42 } } };

  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
    });
    req.on("end", () => {
      requests.push({ url: req.url, method: req.method, body: JSON.parse(raw) });
      res.writeHead(nextResponse.status, { "content-type": "application/json" });
      res.end(JSON.stringify(nextResponse.body));
    });
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const apiBase = `http://127.0.0.1:${port}`;
  const dir = mkdtempSync(join(tmpdir(), "notify-http-"));

  try {
    const eventPath = writeEvent(dir, "breaking", {
      tag_name: "v3.0.0",
      html_url: "https://github.com/magicblock-labs/magicblock-validator/releases/tag/v3.0.0",
      body: "## Breaking Changes\n- Superblock v2 requires clean shutdown.",
      draft: false,
      prerelease: false,
    });
    const summaryPath = join(dir, "summary.md");

    await execFileAsync(process.execPath, [NOTIFY_SCRIPT], {
      env: {
        ...process.env,
        EVENT_NAME: "release",
        GITHUB_EVENT_PATH: eventPath,
        GITHUB_STEP_SUMMARY: summaryPath,
        PRODUCT_NAME: "MagicBlock Validator",
        DRY_RUN: "false",
        TELEGRAM_API_BASE: apiBase,
        TELEGRAM_BOT_TOKEN: "test-token",
        TELEGRAM_CHAT_ID: "-1001234567890",
        TELEGRAM_MESSAGE_THREAD_ID: "77",
      },
      encoding: "utf8",
    });

    assert.equal(requests.length, 1);
    assert.equal(requests[0].url, "/bottest-token/sendMessage");
    assert.equal(requests[0].body.chat_id, "-1001234567890");
    assert.equal(requests[0].body.message_thread_id, 77);
    assert.equal(requests[0].body.parse_mode, "HTML");
    assert.deepEqual(requests[0].body.link_preview_options, { is_disabled: true });
    assert.match(requests[0].body.text, /Superblock v2 requires clean shutdown/);
    assert.match(readFileSync(summaryPath, "utf8"), /message_id `42`/);

    nextResponse = { status: 400, body: { ok: false, description: "Bad Request: chat not found" } };
    await assert.rejects(
      () =>
        execFileAsync(process.execPath, [NOTIFY_SCRIPT], {
          env: {
            ...process.env,
            EVENT_NAME: "release",
            GITHUB_EVENT_PATH: eventPath,
            PRODUCT_NAME: "MagicBlock Validator",
            DRY_RUN: "false",
            TELEGRAM_API_BASE: apiBase,
            TELEGRAM_BOT_TOKEN: "secret-should-not-leak",
            TELEGRAM_CHAT_ID: "-100999",
          },
          encoding: "utf8",
        }),
      (err) => {
        const stderr = String(err.stderr || "");
        assert.match(stderr, /Bad Request: chat not found/);
        assert.doesNotMatch(stderr, /secret-should-not-leak/);
        return true;
      }
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
    await new Promise((resolve) => server.close(resolve));
  }
});
