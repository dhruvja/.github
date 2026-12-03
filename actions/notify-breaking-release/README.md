# Notify Breaking Release on Telegram

Shared GitHub Action and reusable workflow for announcing breaking releases in Telegram.

## Trigger contract

A Telegram message is sent **only** when all of the following hold:

1. The GitHub Release is published (`draft: false`) and stable (`prerelease: false`).
2. The release notes contain an explicit `## Breaking Changes` (or `### Breaking Changes`) heading with non-empty content (excluding HTML comments and placeholders like `None` or `N/A`).

Everything inside the `## Breaking Changes` section (up to the next heading of equal or higher level) is converted to Telegram HTML and posted with a link back to the full GitHub Release. Non-breaking releases exit cleanly without posting.

## Setup

Configure org-level (or repo-level) Actions secrets:

- `TELEGRAM_BOT_TOKEN` (required for live sends)
- `TELEGRAM_CHAT_ID` (required for live sends)
- `TELEGRAM_MESSAGE_THREAD_ID` (optional; set when posting to a specific topic in a supergroup)

## Caller workflow example

```yaml
name: Notify Breaking Release on Telegram

on:
  release:
    types: [published]
  workflow_dispatch:
    inputs:
      tag:
        description: Release tag to announce (for example v0.20.0)
        required: true
        type: string
      dry_run:
        description: Render the Telegram message without posting
        required: false
        type: boolean
        default: true

jobs:
  notify:
    uses: magicblock-labs/.github/.github/workflows/notify-breaking-release.yml@main
    with:
      product_name: Ephemeral Rollups SDK
      tag: ${{ inputs.tag || github.event.release.tag_name }}
      dry_run: ${{ github.event_name == 'workflow_dispatch' && inputs.dry_run || false }}
    secrets: inherit
```

## Testing locally

```bash
node --test actions/notify-breaking-release/parse-breaking.test.mjs
```
