import test from "node:test";
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  extractBreakingChanges,
  formatTelegramMessage,
  markdownToTelegramHtml,
} from "./parse-breaking.mjs";

const execFileAsync = promisify(execFile);
const DIR = fileURLToPath(new URL(".", import.meta.url));
const NOTIFY_SCRIPT = join(DIR, "notify.mjs");

test("extractBreakingChanges returns null when no breaking section exists", () => {
  const body = [
    "## What's Changed",
    "* feat: verify hydra crank caller by @Dodecahedr0x",
    "",
    "**Full Changelog**: https://github.com/magicblock-labs/ephemeral-rollups-sdk/compare/v0.18.0...v0.18.1",
  ].join("\n");

  assert.equal(extractBreakingChanges(body), null);
});

test("extractBreakingChanges extracts content under ## Breaking Changes until next ##", () => {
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
    "## What's Changed",
    "* feat!: new crank format",
  ].join("\n");

  const extracted = extractBreakingChanges(body);
  assert.equal(
    extracted,
    [
      "- Removed `legacy_crank_pda` from `ephemeral-rollups-sdk`.",
      "- Changed `DelegateArgs` layout to 96 bytes.",
      "",
      "### Migration",
      "Call `require_hydra_crank` instead.",
    ].join("\n")
  );
});

test("extractBreakingChanges supports ### Breaking Change: and ignores headings inside code fences", () => {
  const body = [
    "## Notes",
    "```markdown",
    "## Breaking Changes",
    "- Not a real heading",
    "```",
    "",
    "### Breaking Change:",
    "- Renamed `/v1/spl/transfer` field `dest` to `destination`.",
    "",
    "### Bug Fixes",
    "- Fixed retry backoff",
  ].join("\n");

  assert.equal(
    extractBreakingChanges(body),
    "- Renamed `/v1/spl/transfer` field `dest` to `destination`."
  );
});

test("extractBreakingChanges ignores empty sections, comments, and None placeholders", () => {
  assert.equal(
    extractBreakingChanges("## Breaking Changes\n<!-- none -->\n\n## Changes\n- fix"),
    null
  );
  assert.equal(extractBreakingChanges("## Breaking Changes\n\nNone.\n"), null);
  assert.equal(extractBreakingChanges("## Breaking Changes\n- N/A"), null);
});

test("markdownToTelegramHtml escapes HTML safely and converts inline formatting", () => {
  const md = [
    "- Removed `Vec<AccountMeta>` helper in **v0.20.0**",
    "  - Update callers per [migration guide](https://docs.magicblock.gg/migration?a=1&b=2)",
    "```rust",
    "let x: Vec<u8> = vec![];",
    "```",
  ].join("\n");

  const html = markdownToTelegramHtml(md);
  assert.equal(
    html,
    [
      "• Removed <code>Vec&lt;AccountMeta&gt;</code> helper in <b>v0.20.0</b>",
      '  ◦ Update callers per <a href="https://docs.magicblock.gg/migration?a=1&amp;b=2">migration guide</a>',
      "<pre>let x: Vec&lt;u8&gt; = vec![];</pre>",
    ].join("\n")
  );
});

test("formatTelegramMessage renders header, body, and link and enforces maxLength", () => {
  const shortMsg = formatTelegramMessage({
    productName: "Private Payment API",
    tag: "spl-tokens-api@v0.2.0",
    releaseUrl: "https://github.com/magicblock-labs/ephemeral-spl-token/releases/tag/spl-tokens-api%40v0.2.0",
    breakingMarkdown: "- Removed `POST /v1/spl/legacy-send`.",
  });

  assert.match(shortMsg, /^<b>Breaking Change: Private Payment API spl-tokens-api@v0\.2\.0<\/b>/);
  assert.match(shortMsg, /• Removed <code>POST \/v1\/spl\/legacy-send<\/code>\./);
  assert.match(shortMsg, /View full release notes<\/a>$/);

  const hugeBullets = Array.from(
    { length: 200 },
    (_, i) => `- Breaking item #${i}: replaced \`method_${i}<T>\` with \`new_method_${i}<T>\``
  ).join("\n");

  const truncated = formatTelegramMessage({
    productName: "MagicBlock Validator",
    tag: "v3.0.0",
    releaseUrl: "https://github.com/magicblock-labs/magicblock-validator/releases/tag/v3.0.0",
    breakingMarkdown: hugeBullets,
    maxLength: 500,
  });

  assert.ok(truncated.length <= 500, `expected <= 500, got ${truncated.length}`);
  assert.match(truncated, /\.\.\.truncated\. See full release notes\./);
  const openCode = (truncated.match(/<code>/g) || []).length;
  const closeCode = (truncated.match(/<\/code>/g) || []).length;
  assert.equal(openCode, closeCode);
});

test("notify.mjs dry-run and skip modes write expected GitHub outputs", () => {
  const dir = mkdtempSync(join(tmpdir(), "notify-test-"));
  try {
    const outSkip = join(dir, "out-skip.txt");
    execFileSync(process.execPath, [NOTIFY_SCRIPT], {
      env: {
        ...process.env,
        PRODUCT_NAME: "Hydra",
        RELEASE_TAG: "v0.2.2",
        RELEASE_URL: "https://github.com/magicblock-labs/hydra/releases/tag/v0.2.2",
        RELEASE_BODY: "## What's Changed\n* feat: raise MAX_ACCOUNTS",
        RELEASE_DRAFT: "false",
        RELEASE_PRERELEASE: "false",
        DRY_RUN: "false",
        GITHUB_OUTPUT: outSkip,
      },
      encoding: "utf8",
    });
    const skipOutputs = readFileSync(outSkip, "utf8");
    assert.match(skipOutputs, /posted=false/);
    assert.match(skipOutputs, /reason=no-breaking-changes/);

    const outPrerelease = join(dir, "out-pre.txt");
    execFileSync(process.execPath, [NOTIFY_SCRIPT], {
      env: {
        ...process.env,
        PRODUCT_NAME: "Ephemeral Rollups SDK",
        RELEASE_TAG: "v0.20.0-alpha.3",
        RELEASE_URL: "https://github.com/magicblock-labs/ephemeral-rollups-sdk/releases/tag/v0.20.0-alpha.3",
        RELEASE_BODY: "## Breaking Changes\n- New API",
        RELEASE_DRAFT: "false",
        RELEASE_PRERELEASE: "true",
        DRY_RUN: "false",
        GITHUB_OUTPUT: outPrerelease,
      },
      encoding: "utf8",
    });
    assert.match(readFileSync(outPrerelease, "utf8"), /reason=prerelease/);

    const outDry = join(dir, "out-dry.txt");
    const stdout = execFileSync(process.execPath, [NOTIFY_SCRIPT], {
      env: {
        ...process.env,
        PRODUCT_NAME: "Magic Router",
        RELEASE_TAG: "v0.3.0",
        RELEASE_URL: "https://github.com/magicblock-labs/magic-router/releases/tag/v0.3.0",
        RELEASE_BODY: "## Breaking Changes\n- Removed `getLegacyRoutes` RPC method.",
        RELEASE_DRAFT: "false",
        RELEASE_PRERELEASE: "false",
        DRY_RUN: "true",
        GITHUB_OUTPUT: outDry,
      },
      encoding: "utf8",
    });
    assert.match(stdout, /Breaking Change: Magic Router v0\.3\.0/);
    assert.match(readFileSync(outDry, "utf8"), /reason=dry-run/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("notify.mjs fails clearly when live breaking release is missing Telegram secrets", () => {
  assert.throws(
    () =>
      execFileSync(process.execPath, [NOTIFY_SCRIPT], {
        env: {
          ...process.env,
          PRODUCT_NAME: "Hydra",
          RELEASE_TAG: "v0.3.0",
          RELEASE_URL: "https://github.com/magicblock-labs/hydra/releases/tag/v0.3.0",
          RELEASE_BODY: "## Breaking Changes\n- Changed crank PDA seeds.",
          RELEASE_DRAFT: "false",
          RELEASE_PRERELEASE: "false",
          DRY_RUN: "false",
          TELEGRAM_BOT_TOKEN: "",
          TELEGRAM_CHAT_ID: "",
        },
        encoding: "utf8",
        stdio: "pipe",
      }),
    /TELEGRAM_BOT_TOKEN is required/
  );
});

test("notify.mjs posts expected Telegram JSON payload and handles thread ID and API errors", async () => {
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
    const outFile = join(dir, "out.txt");
    await execFileAsync(process.execPath, [NOTIFY_SCRIPT], {
      env: {
        ...process.env,
        PRODUCT_NAME: "MagicBlock Validator",
        RELEASE_TAG: "v3.0.0",
        RELEASE_URL: "https://github.com/magicblock-labs/magicblock-validator/releases/tag/v3.0.0",
        RELEASE_BODY: "## Breaking Changes\n- Superblock v2 requires clean shutdown.",
        RELEASE_DRAFT: "false",
        RELEASE_PRERELEASE: "false",
        DRY_RUN: "false",
        TELEGRAM_API_BASE: apiBase,
        TELEGRAM_BOT_TOKEN: "test-token",
        TELEGRAM_CHAT_ID: "-1001234567890",
        TELEGRAM_MESSAGE_THREAD_ID: "77",
        GITHUB_OUTPUT: outFile,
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

    const outputs = readFileSync(outFile, "utf8");
    assert.match(outputs, /posted=true/);
    assert.match(outputs, /reason=sent/);
    assert.match(outputs, /message_id=42/);

    nextResponse = { status: 400, body: { ok: false, description: "Bad Request: chat not found" } };
    await assert.rejects(
      () =>
        execFileAsync(process.execPath, [NOTIFY_SCRIPT], {
          env: {
            ...process.env,
            PRODUCT_NAME: "MagicBlock Validator",
            RELEASE_TAG: "v3.0.0",
            RELEASE_URL: "https://github.com/magicblock-labs/magicblock-validator/releases/tag/v3.0.0",
            RELEASE_BODY: "## Breaking Changes\n- Superblock v2.",
            RELEASE_DRAFT: "false",
            RELEASE_PRERELEASE: "false",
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
