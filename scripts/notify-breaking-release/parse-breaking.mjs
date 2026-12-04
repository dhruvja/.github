/**
 * Strip HTML comments from a single line outside a fenced code block while
 * tracking multi-line comment state across lines.
 */
function stripHtmlCommentsFromLine(line, inComment) {
  let out = "";
  let i = 0;
  let inside = inComment;

  while (i < line.length) {
    if (inside) {
      const closeIdx = line.indexOf("-->", i);
      if (closeIdx === -1) {
        return { text: out, inComment: true };
      }
      inside = false;
      i = closeIdx + 3;
    } else {
      const openIdx = line.indexOf("<!--", i);
      if (openIdx === -1) {
        out += line.slice(i);
        return { text: out, inComment: false };
      }
      out += line.slice(i, openIdx);
      inside = true;
      i = openIdx + 4;
    }
  }

  return { text: out, inComment: inside };
}

/**
 * Extract the content of an explicit `## Breaking Changes` (or `### Breaking Changes`)
 * section from GitHub Release markdown.
 *
 * Rules:
 * - Ignores headings and HTML comments inside fenced code blocks (``` or ~~~).
 * - Ignores headings inside HTML comments (<!-- ... -->) outside code blocks.
 * - Stops at the next heading of equal or higher level, or at GitHub's
 *   `**Full Changelog**:` footer line.
 * - Returns null if no breaking section exists or if it is empty / a "None" placeholder.
 */
export function extractBreakingChanges(body) {
  if (typeof body !== "string" || body.trim() === "") {
    return null;
  }

  const lines = body.replace(/\r\n/g, "\n").split("\n");
  let fence = null; // { char: '`' | '~', length: number }
  let inComment = false;
  let sectionLevel = null;
  const collected = [];

  for (const line of lines) {
    if (fence) {
      const fenceMatch = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
      if (
        fenceMatch &&
        fenceMatch[1][0] === fence.char &&
        fenceMatch[1].length >= fence.length &&
        fenceMatch[2].trim() === ""
      ) {
        fence = null;
      }
      if (sectionLevel !== null) {
        collected.push(line);
      }
      continue;
    }

    const hadComment = inComment || line.includes("<!--");
    const stripped = stripHtmlCommentsFromLine(line, inComment);
    inComment = stripped.inComment;
    const effectiveLine = stripped.text;

    // Skip lines that were entirely inside an HTML comment so they neither
    // trigger headings nor inject blank noise into the collected excerpt.
    if (hadComment && effectiveLine.trim() === "") {
      continue;
    }

    const fenceMatch = effectiveLine.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
    if (fenceMatch) {
      const marker = fenceMatch[1];
      const rest = fenceMatch[2];
      if (marker[0] !== "`" || !rest.includes("`")) {
        fence = { char: marker[0], length: marker.length };
        if (sectionLevel !== null) {
          collected.push(effectiveLine);
        }
        continue;
      }
    }

    if (sectionLevel !== null && /^ {0,3}\*\*Full Changelog\*\*\s*:/i.test(effectiveLine)) {
      break;
    }

    const headingMatch = effectiveLine.match(/^ {0,3}(#{1,6})[ \t]+(.+?)[ \t]*#*$/);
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

    if (sectionLevel !== null) {
      collected.push(effectiveLine);
    }
  }

  if (sectionLevel === null) {
    return null;
  }

  const cleaned = collected.join("\n").replace(/\n{3,}/g, "\n\n").trim();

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

/**
 * Render a Telegram HTML announcement with a bold title, plain escaped excerpt,
 * and release link, staying within Telegram's 4096-character limit.
 */
export function formatTelegramMessage({
  productName,
  tag,
  releaseUrl,
  breakingText,
  maxLength = 4096,
}) {
  const header = `<b>Breaking Change: ${escapeHtml(productName)} ${escapeHtml(tag)}</b>`;
  const footer = `<a href="${escapeAttr(releaseUrl)}">View full release notes</a>`;
  const truncationNotice = "<i>...truncated. See full release notes.</i>";

  const normalized = String(breakingText ?? "")
    .replace(/\r\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  const fullMessage = `${header}\n\n${escapeHtml(normalized)}\n\n${footer}`;
  if (fullMessage.length <= maxLength) {
    return fullMessage;
  }

  const lines = normalized.split("\n");
  let kept = [];
  let best = null;

  for (const line of lines) {
    const candidateLines = [...kept, line];
    const candidateBody = escapeHtml(candidateLines.join("\n").trimEnd());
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

  // Fallback when even the first line exceeds the budget: trim by code points
  // before escaping so surrogate pairs and HTML entities are never split.
  const chars = Array.from(normalized);
  let lo = 0;
  let hi = chars.length;
  let charBest = `${header}\n\n${truncationNotice}\n\n${footer}`;

  while (lo <= hi) {
    const mid = Math.floor((lo + hi) / 2);
    const slice = chars.slice(0, mid).join("").trimEnd();
    const candidateMsg = slice
      ? `${header}\n\n${escapeHtml(slice)}\n\n${truncationNotice}\n\n${footer}`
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
