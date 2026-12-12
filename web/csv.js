export function serializeCsv(rows) {
  const quote = (value) => {
    const text = String(value ?? '').trim();
    return /[;"\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
  };
  return `\ufeff${rows.map((row) => row.map(quote).join(';')).join('\r\n')}`;
}
