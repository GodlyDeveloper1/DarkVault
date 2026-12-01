// Onchain lots: where the contracts are, which chains take lots, and the
// address that signs results (VaultOutcomes is deployed with it as its
// reporter). All public. Null when onchain lots are not set up here.
import { publicOnchain, reporterAddress } from "@/lib/evm";
import { ok } from "@/lib/http";

export const dynamic = "force-dynamic";

export async function GET() {
  // The reporter is shown even before the contracts exist: deploying VaultOutcomes needs it.
  return ok({ onchain: await publicOnchain(), reporter: await reporterAddress() });
}
