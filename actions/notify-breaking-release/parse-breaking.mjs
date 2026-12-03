/**
 * Extract the content of an explicit `## Breaking Changes` (or `### Breaking Changes`)
 * section from GitHub Release markdown, ignoring headings inside fenced code blocks.
 * Returns null if no breaking section exists or if it is empty / a "none" placeholder.
 */
export function extractBreakingChanges(body) {
  if (typeof body !== "string" || body.trim() === "") {
    return null;
  }

  const lines = body.replace(/\r\n/g, "\n").split("\n");
  let fence = null; // { char: '`' | '~', length: number }
  let sectionLevel = null;
  const collected = [];

  for (const line of lines) {
    const fenceMatch = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
    if (fenceMatch) {
      const marker = fenceMatch[1];
      const rest = fenceMatch[2];
      if (!fence) {
        if (marker[0] !== "`" || !rest.includes("`")) {
          fence = { char: marker[0], length: marker.length };
        }
      } else if (
        marker[0] === fence.char &&
        marker.length >= fence.length &&
        rest.trim() === ""
      ) {
        fence = null;
      }

      if (sectionLevel !== null) {
        collected.push(line);
      }
      continue;
    }

    if (!fence) {
      const headingMatch = line.match(/^ {0,3}(#{1,6})[ \t]+(.+?)[ \t]*#*$/);
      if (headingMatch) {
        const level = headingMatch[1].length;
        const rawTitle = headingMatch[2]
          .replace(/\*\*/g, "")
          .replace(/__/g, "")
          .replace(/:+\s*$/, "")
          .trim();

        if (sectionLevel === null) {
          if ((level === 2 || level === 3) && /^breaking changes?$/i.test(rawTitle)) {
            sectionLevel = level;
          }
          continue;
        }

        if (level <= sectionLevel) {
          break;
        }
      }
    }

    if (sectionLevel !== null) {
      collected.push(line);
    }
  }

  if (sectionLevel === null) {
    return null;
  }

  const cleaned = collected
    .join("\n")
    .replace(/<!--[\s\S]*?-->/g, "")
    .trim();

  if (
    cleaned === "" ||
    /^[-*+]?\s*(none|n\/a|nil|no breaking changes)\.?$/i.test(cleaned)
  ) {
    return null;
  }

  return cleaned;
}

export function escapeHtml(text) {
  return String(text ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function escapeAttr(url) {
  return escapeHtml(url).replace(/"/g, "&quot;");
}

function formatInlineMarkdown(text) {
  const segments = [];
  let i = 0;
  let plain = "";

  while (i < text.length) {
    if (text[i] === "`") {
      const end = text.indexOf("`", i + 1);
      if (end !== -1) {
        if (plain) {
          segments.push({ type: "text", value: plain });
          plain = "";
        }
        segments.push({ type: "code", value: text.slice(i + 1, end) });
        i = end + 1;
        continue;
      }
    }
    plain += text[i];
    i += 1;
  }
  if (plain) {
    segments.push({ type: "text", value: plain });
  }

  return segments
    .map((seg) => {
      if (seg.type === "code") {
        return `<code>${escapeHtml(seg.value)}</code>`;
      }
      return formatInlineText(seg.value);
    })
    .join("");
}

function formatInlineText(text) {
  const linkRegex = /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g;
  const parts = [];
  let lastIndex = 0;
  let match;

  while ((match = linkRegex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parts.push({ type: "plain", value: text.slice(lastIndex, match.index) });
    }
    parts.push({ type: "link", label: match[1], url: match[2] });
    lastIndex = match.index + match[0].length;
  }
  if (lastIndex < text.length) {
    parts.push({ type: "plain", value: text.slice(lastIndex) });
  }

  return parts
    .map((part) => {
      if (part.type === "link") {
        return `<a href="${escapeAttr(part.url)}">${formatInlineEmphasis(part.label)}</a>`;
      }
      return formatInlineEmphasis(part.value);
    })
    .join("");
}

function formatInlineEmphasis(text) {
  let out = escapeHtml(text);
  out = out.replace(/\*\*([^*\n]+?)\*\*/g, "<b>$1</b>");
  out = out.replace(/(^|[\s(])\*([^*\s][^*\n]*?)\*(?=[\s).,;:!?]|$)/g, "$1<i>$2</i>");
  return out;
}

/**
 * Convert a subset of GitHub-flavored markdown into Telegram-safe HTML.
 */
export function markdownToTelegramHtml(md) {
  const lines = md.replace(/\r\n/g, "\n").split("\n");
  const output = [];
  let fence = null;
  let codeLines = [];

  for (const line of lines) {
    const fenceMatch = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
    if (fenceMatch) {
      const marker = fenceMatch[1];
      const rest = fenceMatch[2];
      if (!fence) {
        if (marker[0] !== "`" || !rest.includes("`")) {
          fence = { char: marker[0], length: marker.length };
          codeLines = [];
          continue;
        }
      } else if (
        marker[0] === fence.char &&
        marker.length >= fence.length &&
        rest.trim() === ""
      ) {
        output.push(`<pre>${escapeHtml(codeLines.join("\n"))}</pre>`);
        fence = null;
        codeLines = [];
        continue;
      }
    }

    if (fence) {
      codeLines.push(line);
      continue;
    }

    const headingMatch = line.match(/^ {0,3}#{1,6}[ \t]+(.+?)[ \t]*#*$/);
    if (headingMatch) {
      output.push(`<b>${formatInlineMarkdown(headingMatch[1].trim())}</b>`);
      continue;
    }

    const bulletMatch = line.match(/^( *)([-*+])[ \t]+(.*)$/);
    if (bulletMatch) {
      const indent = bulletMatch[1].length;
      const prefix = indent >= 2 ? "  ◦ " : "• ";
      output.push(`${prefix}${formatInlineMarkdown(bulletMatch[3])}`);
      continue;
    }

    const blockquoteMatch = line.match(/^ {0,3}>[ \t]?(.*)$/);
    if (blockquoteMatch) {
      output.push(`<i>${formatInlineMarkdown(blockquoteMatch[1])}</i>`);
      continue;
    }

    output.push(formatInlineMarkdown(line));
  }

  if (fence && codeLines.length > 0) {
    output.push(`<pre>${escapeHtml(codeLines.join("\n"))}</pre>`);
  }

  return output.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

/**
 * Render the final Telegram HTML announcement, guaranteeing the result
 * stays within Telegram's 4096-character limit without splitting HTML tags.
 */
export function formatTelegramMessage({
  productName,
  tag,
  releaseUrl,
  breakingMarkdown,
  maxLength = 4096,
}) {
  const header = `<b>Breaking Change: ${escapeHtml(productName)} ${escapeHtml(tag)}</b>`;
  const footer = `<a href="${escapeAttr(releaseUrl)}">View full release notes</a>`;
  const truncationNotice = "<i>...truncated. See full release notes.</i>";

  const fullBody = markdownToTelegramHtml(breakingMarkdown);
  const fullMessage = `${header}\n\n${fullBody}\n\n${footer}`;
  if (fullMessage.length <= maxLength) {
    return fullMessage;
  }

  const lines = breakingMarkdown.replace(/\r\n/g, "\n").split("\n");
  let kept = [];
  let best = null;

  for (const line of lines) {
    const candidateLines = [...kept, line];
    const candidateBody = markdownToTelegramHtml(candidateLines.join("\n"));
    const candidateMsg = `${header}\n\n${candidateBody}\n\n${truncationNotice}\n\n${footer}`;
    if (candidateMsg.length <= maxLength) {
      kept = candidateLines;
      best = candidateMsg;
    } else {
      break;
    }
  }

  if (best) {
    return best;
  }

  const firstLine = breakingMarkdown.trim();
  let lo = 0;
  let hi = firstLine.length;
  let charBest = `${header}\n\n${truncationNotice}\n\n${footer}`;

  while (lo <= hi) {
    const mid = Math.floor((lo + hi) / 2);
    const slice = firstLine.slice(0, mid).trimEnd();
    const candidateBody = slice ? markdownToTelegramHtml(slice) : "";
    const candidateMsg = candidateBody
      ? `${header}\n\n${candidateBody}\n\n${truncationNotice}\n\n${footer}`
      : `${header}\n\n${truncationNotice}\n\n${footer}`;
    if (candidateMsg.length <= maxLength) {
      charBest = candidateMsg;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }

  return charBest;
}
