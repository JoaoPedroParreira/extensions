const exportButton = document.getElementById("export-button");
const titleEl = document.getElementById("conversation-title");
const statusMessage = document.getElementById("status-message");
const progressBar = document.getElementById("progress-bar");
const includeTimestampsEl = document.getElementById("include-timestamps");
const formatSelect = document.getElementById("format-select");

const setStatus = (message, progress) => {
  statusMessage.textContent = message;
  if (typeof progress === "number") {
    progressBar.style.width = `${Math.min(100, Math.max(0, progress))}%`;
  }
};

const withActiveTab = async (callback) => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab) {
    throw new Error("Nenhum separador ativo.");
  }
  return callback(tab);
};

const requestConversationTitle = async () => {
  try {
    await withActiveTab((tab) =>
      chrome.tabs.sendMessage(tab.id, { type: "GET_TITLE" })
    );
  } catch (error) {
    setStatus("Não foi possível comunicar com o separador.");
  }
};

chrome.runtime.onMessage.addListener((message) => {
  if (message?.type === "TITLE_RESULT") {
    titleEl.textContent = message.title || "Chat_Export_Data";
  }
  if (message?.type === "EXPORT_PROGRESS") {
    setStatus(message.message, message.progress);
  }
  if (message?.type === "EXPORT_DONE") {
    setStatus("Concluído. Download iniciado.", 100);
    exportButton.disabled = false;
  }
  if (message?.type === "EXPORT_ERROR") {
    setStatus(message.message || "Falha ao exportar.", 0);
    exportButton.disabled = false;
  }
});

exportButton.addEventListener("click", async () => {
  exportButton.disabled = true;
  setStatus("A iniciar exportação...", 5);
  try {
    await withActiveTab((tab) =>
      chrome.tabs.sendMessage(tab.id, {
        type: "START_EXPORT",
        includeTimestamps: includeTimestampsEl.checked,
        format: formatSelect.value,
      })
    );
  } catch (error) {
    setStatus("Falha ao contactar a página.", 0);
    exportButton.disabled = false;
  }
});

requestConversationTitle();
