import moment from "moment";
import { z } from "zod";

export const assetClassSchema = z.enum(["stock", "etf", "indice", "mutualfund", "future", "crypto", "currency"]);
export const sessionStateSchema = z.enum(["premarket", "market", "postmarket"]);
export const weekdayKeys = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"] as const;
export const exceptionDateFormat = "M/D/YYYY";

const exceptionDate = z.string().describe("Calendar date in M/D/YYYY format, e.g. 12/25/2026.").refine(value => {
  const date = moment.utc(value, exceptionDateFormat, true);
  return date.isValid() && `${date.month() + 1}/${date.date()}/${date.year()}` === value;
}, "Expected a valid calendar date in M/D/YYYY format.");
export const localClock = z.string().regex(/^(?:(?:[01]?\d|2[0-3]):[0-5]\d(?::[0-5]\d)?|24:00(?::00)?)$/, "Invalid local time.");
export const sessionRangeMessage = "The end must be later than the start on the same weekday. For overnight hours, end one session at 24:00 and start another at 00:00 the next day.";
export const sessionSchema = z.object({ start: localClock, end: localClock, state: sessionStateSchema }).refine(
  ({ start, end }) => moment.duration(end).asSeconds() > moment.duration(start).asSeconds(),
  { path: ["end"], message: sessionRangeMessage }
);
const sessions = z.array(sessionSchema);
const hoursSchema = z.object({
  sessions: z.object({
    sunday: sessions, monday: sessions, tuesday: sessions, wednesday: sessions,
    thursday: sessions, friday: sessions, saturday: sessions
  }).strict(),
  holidays: z.array(exceptionDate),
  earlyCloses: z.record(exceptionDate, localClock)
});

const optionalId = z.string().trim().min(1).nullish();
export const createMarketHoursSchema = z.object({
  exchId: optionalId,
  marketId: optionalId,
  countryId: optionalId,
  listingId: optionalId,
  assetClass: assetClassSchema.nullish(),
  timeZoneId: z.string().trim().min(1),
  hours: hoursSchema
}).strict();
export const updateMarketHoursSchema = createMarketHoursSchema.partial().refine(
  value => Object.keys(value).length > 0, "At least one field must be provided."
);

export type MarketHoursInput = z.infer<typeof createMarketHoursSchema>;
export type Schedule = z.infer<typeof hoursSchema>;
