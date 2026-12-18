/**
 * Hands a small text file to the browser. The Jira frame decides whether a download is allowed, so
 * this reports only that it asked; the caller never claims the file arrived.
 */
export function downloadText(
  filename: string,
  text: string,
  mime = 'text/csv;charset=utf-8',
): boolean {
  try {
    const url = URL.createObjectURL(new Blob([`\uFEFF${text}`], { type: mime }));
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    a.remove();
    // Revoke on the next turn so the browser has started reading it.
    setTimeout(() => {
      URL.revokeObjectURL(url);
    }, 1000);
    return true;
  } catch {
    return false;
  }
}
