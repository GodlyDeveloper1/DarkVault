"use client";

// A date and time in the reader's own language and time zone.
//
// The server can't know either, so formatting during the server render gives
// text the browser then formats differently ("2 Dec, 10:43" against
// "Dec 2, 10:43 AM"), which React reports as a hydration mismatch. Here the
// server and the browser's first render both write the same UTC time, and
// the browser switches to local time right after.
import { useEffect, useState } from "react";

const SHORT: Intl.DateTimeFormatOptions = { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" };

export const WITH_SECONDS: Intl.DateTimeFormatOptions = { ...SHORT, second: "2-digit" };
export const FULL: Intl.DateTimeFormatOptions = { year: "numeric", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" };

export default function LocalTime({ ms, options = SHORT }: { ms: number; options?: Intl.DateTimeFormatOptions }) {
  const [local, setLocal] = useState<string | null>(null);
  const key = JSON.stringify(options);
  useEffect(() => {
    setLocal(new Date(ms).toLocaleString(undefined, options));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ms, key]);
  const iso = new Date(ms).toISOString();
  return <time dateTime={iso}>{local ?? `${new Date(ms).toLocaleString("en-GB", { ...options, timeZone: "UTC" })} UTC`}</time>;
}
