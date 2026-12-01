import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import type { Listing } from "@/lib/market-api/v1/search/types";

export const listingAssetClasses = [
  { value: "stock", label: "Stocks", recordLabel: "Stock" },
  { value: "etf", label: "ETFs", recordLabel: "ETF" },
  { value: "indice", label: "Indices", recordLabel: "Index" },
  { value: "mutualfund", label: "Mutual funds", recordLabel: "Mutual fund" },
  { value: "future", label: "Futures", recordLabel: "Future" },
];

type CardListing = Pick<Listing, "base" | "quote" | "name" | "iconUrl" | "assetClass" | "primaryMicCode">;

export function ListingCard({ listing, showMic = true }: { listing: CardListing; showMic?: boolean }) {
  const { base, quote, name, iconUrl, assetClass, primaryMicCode } = listing;
  return (
    <span className="flex min-w-0 flex-1 items-center gap-2 text-left">
      <Avatar aria-hidden="true" className={`m-1 size-6 rounded-sm ${iconUrl ? "bg-white" : "bg-secondary/60"}`}>
        {iconUrl && <AvatarImage src={iconUrl} alt="" className="object-contain" />}
        <AvatarFallback className="rounded-none text-xs text-accent-foreground">{base.slice(0, 2).toUpperCase()}</AvatarFallback>
      </Avatar>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5 leading-none">
        <span title={quote ? `${base}/${quote}` : base} className="truncate text-sm font-semibold">
          {base}{quote && <span className="text-muted-foreground">/{quote}</span>}
        </span>
        {name?.trim() && name.trim().toLowerCase() !== base.trim().toLowerCase() && (
          <span title={name} className="truncate text-xs font-normal text-muted-foreground">{name}</span>
        )}
      </span>
      <span className="flex shrink-0 flex-col items-end gap-0.5 text-xs text-muted-foreground">
        <span className="font-semibold">{listingAssetClasses.find(item => item.value === assetClass)?.recordLabel ?? assetClass}</span>
        {showMic && primaryMicCode && <span className="font-normal">{primaryMicCode}</span>}
      </span>
    </span>
  );
}
