function pad(value: number): string {
  return value.toString().padStart(2, "0");
}

/** Today as `YYYY/MM/DD` (the `start` / `created` frontmatter format). */
export function todaySlash(): string {
  const now = new Date();
  return `${now.getFullYear()}/${pad(now.getMonth() + 1)}/${pad(now.getDate())}`;
}

/** `YYYY-MM-DD-HH-mm-ss`, used in excerpt filenames (摘抄_...). */
export function timestampForFilename(date = new Date()): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}-${pad(date.getHours())}-${pad(date.getMinutes())}-${pad(date.getSeconds())}`;
}

/** `YYYY/MM/DD` from any parseable date string (returns input if unparseable). */
export function formatSlashDate(value: string | undefined): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return `${date.getFullYear()}/${pad(date.getMonth() + 1)}/${pad(date.getDate())}`;
}
