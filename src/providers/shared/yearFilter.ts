export interface YearRange {
  from: string;
  to: string;
}

export function parseYearRange(value: string | undefined): YearRange | null {
  const match = value?.trim().match(/^(\d{4})(?:-(\d{4}))?$/);
  if (!match) return null;
  return {
    from: match[1],
    to: match[2] ?? match[1],
  };
}

export function formatNcbiPublicationYear(value: string): string {
  const range = parseYearRange(value);
  if (!range || range.from === range.to) return value.trim();
  return `${range.from}:${range.to}`;
}
