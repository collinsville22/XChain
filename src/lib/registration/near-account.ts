import { Account } from "@near-js/accounts";
import { actionCreators } from "@near-js/transactions";
import { KeyPair } from "@near-js/crypto";
import { NEAR } from "@near-js/tokens";
import { getNearWallet, getDeps } from "@/lib/wallets/near";

const NEAR_REGISTRAR = "near";
const STORAGE_DEPOSIT = NEAR.toUnits("0.1");

if (typeof BigInt !== "undefined" && !("toJSON" in BigInt.prototype)) {
  Object.defineProperty(BigInt.prototype, "toJSON", {
    value: function () { return this.toString(); },
    configurable: true,
    writable: true,
  });
}

export async function registerNearAccount(
  label: string,
  onProgress?: (step: string) => void,
): Promise<{ txHash: string }> {
  const { accountId, keyPair } = await getNearWallet();
  const newAccountId = `${label}.near`;

  onProgress?.("Creating NEAR account...");

  const newKeyPair = KeyPair.fromRandom("ed25519");
  const { rpcProvider, signer } = getDeps(keyPair);

  const account = new Account(accountId, rpcProvider, signer);

  try {
    const result = await account.signAndSendTransactionLegacy({
      receiverId: NEAR_REGISTRAR,
      actions: [
        actionCreators.functionCall(
          "create_account",
          {
            new_account_id: newAccountId,
            new_public_key: newKeyPair.getPublicKey().toString(),
          },
          BigInt("300000000000000"),
          STORAGE_DEPOSIT,
        ),
      ],
    });

    const txHash =
      result?.transaction_outcome?.id ??
      result?.transaction?.hash ??
      "";

    return { txHash: String(txHash) };
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : String(error);

    if (msg.includes("AccountAlreadyExists") || msg.includes("already exists")) {
      throw new Error(`Account ${newAccountId} already exists`);
    }

    throw new Error(`NEAR account creation failed: ${msg}`);
  }
}
