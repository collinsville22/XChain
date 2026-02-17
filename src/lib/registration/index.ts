import type { Chain, Order } from "@/types";
import { executeSwap } from "@/lib/swap/defuse";
import { getIntentsBalance } from "@/lib/swap/intents";
import { getEvmAddress } from "@/lib/wallets/evm";
import { getNearAccountId } from "@/lib/wallets/near";
import { getSolPriceUsd } from "@/lib/hotpay/client";
import { registerENS } from "./ens";
import { registerBasename } from "./base-names";
import { registerSolanaSNS } from "./solana-sns";
import { registerNearAccount } from "./near-account";
import { registerArbitrum } from "./arbitrum-arb";

interface RegistrationResult {
  txHash: string;
  swapTxHash?: string;
}

type ProgressCallback = (step: string) => void;

const SOL_DECIMALS = 9;

export async function registerOnChain(
  order: Order,
  onProgress?: ProgressCallback,
): Promise<RegistrationResult> {
  const label = order.domain.split(".")[0];
  const ownerAddress = order.owner_address!;
  const chain = order.chain;

  let swapTxHash: string | undefined;

  if (chain !== "solana") {
    onProgress?.(`Swapping SOL to ${chain} tokens...`);
    const wsolLamports = await estimateWsolForSwap(order.price_usd, chain);
    const destAddress = await getDestinationWalletAddress(chain);

    const wsolBalance = await getIntentsBalance("nep141:sol.omft.near");
    const available = BigInt(wsolBalance);
    const needed = BigInt(wsolLamports);

    if (available < needed) {
      throw new Error(
        `Insufficient wSOL on intents.near: have ${wsolBalance}, need ${wsolLamports}`,
      );
    }

    const swapResult = await executeSwap(chain, wsolLamports, destAddress);
    swapTxHash = swapResult.txHash;
    onProgress?.("Swap complete");
  }

  let result: { txHash: string };

  switch (chain) {
    case "ethereum":
      result = await registerENS(label, ownerAddress, onProgress);
      break;
    case "base":
      result = await registerBasename(label, ownerAddress, onProgress);
      break;
    case "solana":
      result = await registerSolanaSNS(label, ownerAddress, onProgress);
      break;
    case "near":
      result = await registerNearAccount(label, onProgress);
      break;
    case "arbitrum":
      result = await registerArbitrum(label, ownerAddress, onProgress);
      break;
  }

  return { txHash: result.txHash, swapTxHash };
}

async function getDestinationWalletAddress(
  chain: Exclude<Chain, "solana">,
): Promise<string> {
  switch (chain) {
    case "ethereum":
    case "base":
    case "arbitrum":
      return getEvmAddress();
    case "near":
      return getNearAccountId();
  }
}

async function estimateWsolForSwap(priceUsd: number, chain: Chain): Promise<string> {
  const solPrice = await getSolPriceUsd();
  const gasBudgetUsd = chain === "ethereum" ? 5 : chain === "base" ? 0.5 : chain === "arbitrum" ? 0.5 : 1;
  const totalUsd = (priceUsd + gasBudgetUsd) * 1.2;
  const solAmount = totalUsd / solPrice;
  const lamports = Math.ceil(solAmount * 10 ** SOL_DECIMALS);
  return lamports.toString();
}
