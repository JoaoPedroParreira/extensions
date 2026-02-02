const LOG_PREFIX = "[AI-Exporter]";

chrome.runtime.onMessage.addListener((message) => {
  if (message?.type === "DOWNLOAD_CONVERSATION") {
    const { filename, format, content } = message.payload || {};
    const safeName = filename || "Chat_Export_Data";
    const extension = format === "txt" ? "txt" : "md";
    const blob = new Blob([content], { type: "text/plain" });
    const url = URL.createObjectURL(blob);

    console.log(LOG_PREFIX, "Initiating download", safeName);

    chrome.downloads.download(
      {
        url,
        filename: `${safeName}.${extension}`,
        saveAs: true,
      },
      () => {
        URL.revokeObjectURL(url);
      }
    );
  }
});
