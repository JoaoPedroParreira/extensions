const LOG_PREFIX = "[AI-Exporter]";

const log = (...args) => console.log(LOG_PREFIX, ...args);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const sendProgress = (message, progress) => {
  chrome.runtime.sendMessage({
    type: "EXPORT_PROGRESS",
    message,
    progress,
  });
};

const sendError = (message) => {
  chrome.runtime.sendMessage({
    type: "EXPORT_ERROR",
    message,
  });
};

const sanitizeFilename = (name) => {
  const trimmed = name?.trim() || "Chat_Export_Data";
  return trimmed
    .replace(/\s+/g, "_")
    .replace(/[^a-zA-Z0-9_\-]+/g, "")
    .slice(0, 80) || "Chat_Export_Data";
};

const getSidebarTitle = () => {
  const candidates = [
    "nav a[aria-current='page']",
    "nav [aria-selected='true']",
    "nav a.active",
    "aside a[aria-current='page']",
    "aside [aria-selected='true']",
    "[role='treeitem'][aria-selected='true']",
  ];

  for (const selector of candidates) {
    const el = document.querySelector(selector);
    if (el && el.textContent.trim()) {
      log("Sidebar title found:", el.textContent.trim());
      return el.textContent.trim();
    }
  }

  if (document.title) {
    log("Fallback to document.title:", document.title);
    return document.title.replace(/\s*-\s*ChatGPT/i, "").trim();
  }

  log("No sidebar title found, using fallback.");
  return "Chat_Export_Data";
};

const findScrollableContainer = () => {
  const main = document.querySelector("main") || document.body;
  const candidates = Array.from(
    main.querySelectorAll("div, section, article")
  ).filter((el) => el.scrollHeight - el.clientHeight > 200);

  if (candidates.length === 0) {
    return main;
  }

  const sorted = candidates.sort(
    (a, b) => b.scrollHeight - b.clientHeight - (a.scrollHeight - a.clientHeight)
  );
  return sorted[0];
};

const waitForDomIdle = (element, idleMs = 700, timeoutMs = 5000) =>
  new Promise((resolve) => {
    let timeoutId;
    let idleId;

    const finish = () => {
      observer.disconnect();
      clearTimeout(timeoutId);
      clearTimeout(idleId);
      resolve();
    };

    const observer = new MutationObserver(() => {
      clearTimeout(idleId);
      idleId = setTimeout(finish, idleMs);
    });

    observer.observe(element, { childList: true, subtree: true });

    idleId = setTimeout(finish, idleMs);
    timeoutId = setTimeout(finish, timeoutMs);
  });

const autoScrollToTop = async (container) => {
  let previousHeight = container.scrollHeight;
  const maxSteps = 40;

  for (let step = 1; step <= maxSteps; step += 1) {
    log(`Scrolling step ${step}...`);
    sendProgress(`A carregar histórico: ${Math.min(95, step * 2)}%...`, step * 2);
    container.scrollTo({ top: 0, behavior: "smooth" });
    await sleep(600);
    await waitForDomIdle(container);

    const newHeight = container.scrollHeight;
    if (container.scrollTop === 0 && newHeight === previousHeight) {
      log("Reached top of conversation.");
      break;
    }
    previousHeight = newHeight;
  }

  container.scrollTo({ top: container.scrollHeight, behavior: "smooth" });
  await sleep(300);
};

const shouldSkipNode = (node) => {
  if (!(node instanceof HTMLElement)) {
    return false;
  }

  const tag = node.tagName.toLowerCase();
  if (["button", "svg", "path", "textarea", "select", "nav"].includes(tag)) {
    return true;
  }

  const ariaLabel = node.getAttribute("aria-label") || "";
  if (/copy|copiar|editar|edit/i.test(ariaLabel)) {
    return true;
  }

  if (node.className && /copy|edit|icon/i.test(node.className.toString())) {
    return true;
  }

  return false;
};

const serializeNode = (node, parts) => {
  if (node.nodeType === Node.TEXT_NODE) {
    parts.push(node.textContent);
    return;
  }

  if (!(node instanceof HTMLElement)) {
    return;
  }

  if (shouldSkipNode(node)) {
    return;
  }

  if (node.tagName === "PRE") {
    const codeEl = node.querySelector("code") || node;
    const codeText = codeEl.textContent.replace(/\n+$/g, "");
    parts.push(`\n\n\`\`\`\n${codeText}\n\`\`\`\n`);
    return;
  }

  if (node.tagName === "CODE") {
    parts.push(`\`${node.textContent}\``);
    return;
  }

  const isBlock = ["P", "DIV", "SECTION", "ARTICLE", "LI"].includes(
    node.tagName
  );

  for (const child of Array.from(node.childNodes)) {
    serializeNode(child, parts);
  }

  if (isBlock) {
    parts.push("\n");
  }
};

const extractMessageText = (element) => {
  const parts = [];
  serializeNode(element, parts);
  return parts
    .join("")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
};

const guessRole = (element) => {
  const role =
    element.getAttribute("data-message-author-role") ||
    element.getAttribute("data-role");
  if (role) {
    return role;
  }

  const className = element.className?.toString() || "";
  if (/user|usuario|prompt/i.test(className)) {
    return "user";
  }
  if (/assistant|ai|bot/i.test(className)) {
    return "assistant";
  }
  return "assistant";
};

const collectMessages = () => {
  const selectors = [
    "div[data-message-author-role]",
    "article[data-message-author-role]",
    "[data-role='assistant'], [data-role='user']",
    "article",
  ];

  for (const selector of selectors) {
    const elements = Array.from(document.querySelectorAll(selector)).filter(
      (el) => el.textContent.trim().length > 0
    );
    if (elements.length > 0) {
      log(`Found ${elements.length} messages using ${selector}`);
      return elements;
    }
  }

  log("No structured messages found, falling back to main text.");
  const main = document.querySelector("main");
  return main ? [main] : [];
};

const buildExport = ({ includeTimestamps, format }) => {
  const messages = collectMessages();
  const output = [];

  messages.forEach((messageEl) => {
    const role = guessRole(messageEl);
    const label = role === "user" ? "User" : "AI";
    const timestampEl = messageEl.querySelector("time");
    const timestamp = includeTimestamps
      ? timestampEl?.getAttribute("datetime") || timestampEl?.textContent
      : null;

    output.push(`### ${label}${timestamp ? ` (${timestamp.trim()})` : ""}`);
    output.push("");
    output.push(extractMessageText(messageEl));
    output.push("");
  });

  const content = output.join("\n").trim();
  if (format === "txt") {
    return content.replace(/^### /gm, "");
  }
  return content;
};

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === "GET_TITLE") {
    const title = getSidebarTitle();
    chrome.runtime.sendMessage({ type: "TITLE_RESULT", title });
    sendResponse?.({ ok: true });
    return;
  }

  if (message?.type === "START_EXPORT") {
    (async () => {
      try {
        log("Export initiated.");
        sendProgress("A carregar histórico: 5%...", 5);
        const container = findScrollableContainer();
        await autoScrollToTop(container);
        sendProgress("A processar texto...", 90);

        const title = getSidebarTitle();
        const filename = sanitizeFilename(title);
        const content = buildExport({
          includeTimestamps: message.includeTimestamps,
          format: message.format,
        });

        chrome.runtime.sendMessage({
          type: "DOWNLOAD_CONVERSATION",
          payload: {
            filename,
            format: message.format,
            content,
          },
        });

        chrome.runtime.sendMessage({ type: "EXPORT_DONE" });
      } catch (error) {
        log("Export error", error);
        sendError("Erro ao exportar a conversa.");
      }
    })();
  }
});
