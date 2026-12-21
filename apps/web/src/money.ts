const dollars = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

/** An amount in cents, as dollars. */
export const money = (cents: number) => dollars.format(cents / 100);

/**
 * The cents of an amount typed in dollars, such as "80", "$1250.5" or "1,250.50": plain digits, or thousands grouped
 * by commas in threes, and at most two decimals. Nothing when it is not one, such as "12,50" or "1,2,3".
 */
export function centsFromDollars(text: string): number | undefined {
  const match = /^\$?(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?$/.exec(text.trim());
  if (!match) return undefined;
  const [, grouped = "", fraction = ""] = match;
  const whole = grouped.replaceAll(",", "");
  if (whole.length > 9) return undefined;
  return Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
}
