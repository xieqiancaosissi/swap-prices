import { toBaseUnits, tokenOf } from "./config";
import { quoteBungee } from "./providers/bungee";
import { quoteKyber } from "./providers/kyber";
import { quoteLifi } from "./providers/lifi";
import { quoteRango } from "./providers/rango";
import { quoteRhea } from "./providers/rhea";
import { quoteSwapkit } from "./providers/swapkit";
import type { CompareResult, ProviderKey, ProviderQuote, QuoteRequest, RouteDef } from "./types";

export const PROVIDERS: Record<ProviderKey, (req: QuoteRequest) => Promise<ProviderQuote>> = {
  rhea: quoteRhea,
  lifi: quoteLifi,
  bungee: quoteBungee,
  rango: quoteRango,
  swapkit: quoteSwapkit,
  kyber: quoteKyber,
};

export const PROVIDER_ORDER: ProviderKey[] = [
  "rhea",
  "lifi",
  // "swapkit" and "rango" are disabled for now (adapters kept in providers/):
  // re-add them here and to ALL_COLS in pages/index.tsx to bring them back
  "bungee",
  "kyber",
];

/** Bungee stays hidden until a Socket key is configured (its keyless endpoint just 429s) */
export const bungeeEnabled = () => !!process.env.SOCKET_API_KEY;

export function activeProviders(): ProviderKey[] {
  // rhea is quoted client-side (see providers/rhea.ts) — its Cloudflare
  // blocks server egress from Vercel, so the API route skips it
  return PROVIDER_ORDER.filter((k) => k !== "rhea" && (k !== "bungee" || bungeeEnabled()));
}

export async function runCompare(route: RouteDef, amountInHuman: string): Promise<CompareResult> {
  const req: QuoteRequest = {
    route,
    amountInHuman,
    amountIn: toBaseUnits(amountInHuman, tokenOf(route.from).decimals),
  };

  const quotes = await Promise.all(
    activeProviders().map(async (key): Promise<ProviderQuote> => {
      try {
        return await PROVIDERS[key](req);
      } catch (e) {
        return {
          provider: key,
          status: "error",
          error: e instanceof Error ? e.message : String(e),
        };
      }
    }),
  );

  return {
    routeId: route.id,
    amountInHuman,
    quotes,
    fetchedAt: new Date().toISOString(),
  };
}
