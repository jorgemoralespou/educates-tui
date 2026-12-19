function twoDigits(value: number) {
  return String(value).padStart(2, "0")
}

/** A time of day, in the local time zone, to the second. */
export function clock(time: number) {
  const date = new Date(time)
  return `${twoDigits(date.getHours())}:${twoDigits(date.getMinutes())}:${twoDigits(date.getSeconds())}`
}
