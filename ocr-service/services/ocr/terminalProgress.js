/** Render OCR activity in the server terminal without printing extracted document text. */
export function createTerminalProgress() {
  const tty = Boolean(process.stdout.isTTY);
  let frame = 0;
  return (event) => {
    const elapsed = Math.floor((event.elapsedMs ?? 0) / 1000);
    const pageLabel = event.pageCount ? `page ${event.page}/${event.pageCount} ` : "";
    const label = `${pageLabel}${event.stage}`;
    if (!tty) {
      if (["started", "completed", "failed", "page-complete"].includes(event.status)) {
        console.log(`[OCR] ${label} ${event.status}${elapsed ? ` (${elapsed}s)` : ""}`);
      }
      return;
    }

    const width = 18;
    let bar;
    let percent = null;
    if (event.pageCount) {
      const completed = event.status === "page-complete" ? event.page : Math.max(0, event.page - 1);
      percent = Math.floor((completed / event.pageCount) * 100);
      const filled = Math.floor((percent / 100) * width);
      bar = `${"█".repeat(filled)}${"░".repeat(width - filled)}`;
    } else if (event.status === "completed") {
      percent = 100;
      bar = "█".repeat(width);
    } else {
      const position = frame++ % (width * 2 - 2);
      const marker = position < width ? position : width * 2 - 2 - position;
      bar = `${"░".repeat(marker)}█${"░".repeat(width - marker - 1)}`;
    }
    const percentLabel = percent === null ? "working" : `${percent}%`;
    process.stdout.write(`\r\x1b[2K[${bar}] ${percentLabel} ${label} ${elapsed}s`);
    if (["completed", "failed", "page-complete"].includes(event.status)) process.stdout.write("\n");
  };
}
