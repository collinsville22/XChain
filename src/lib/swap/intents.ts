import type {
  DefusePayloadFor_DefuseIntents,
  Intent,
  MultiPayloadRawEd25519,
} from "@defuse-protocol/contract-types";
import { getMerchantSolKeypair } from "@/lib/wallets/solana";
import nacl from "tweetnacl";
import bs58 from "bs58";
import crypto from "crypto";

const SOLVER_RELAY = "https://solver-relay-v2.chaindefuser.com/rpc";
const INTENTS_CONTRACT = "intents.near";
const NEAR_RPC = "https://rpc.mainnet.fastnear.com";

export function getImplicitNearAccountId(): string {
  const kp = getMerchantSolKeypair();
  return Buffer.from(kp.publicKey.toBytes()).toString("hex");
}

function signIntent(intents: Intent[]): MultiPayloadRawEd25519 {
  const kp = getMerchantSolKeypair();
  const nonce = crypto.randomBytes(32).toString("base64");
  const deadline = new Date(Date.now() + 10 * 60 * 1000).toISOString();

  const payload: DefusePayloadFor_DefuseIntents = {
    signer_id: getImplicitNearAccountId(),
    verifying_contract: INTENTS_CONTRACT,
    deadline,
    nonce,
    intents,
  };

  const payloadJson = JSON.stringify(payload);
  const msgBytes = Buffer.from(payloadJson, "utf-8");
  const sig = nacl.sign.detached(msgBytes, kp.secretKey);

  return {
    standard: "raw_ed25519",
    payload: payloadJson,
    public_key: `ed25519:${kp.publicKey.toBase58()}`,
    signature: `ed25519:${bs58.encode(sig)}`,
  };
}

async function publishToSolverRelay(
  signedData: MultiPayloadRawEd25519,
): Promise<{ status: string; intent_hash?: string; reason?: string }> {
  const res = await fetch(SOLVER_RELAY, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: "1",
      method: "publish_intent",
      params: [{ signed_data: signedData, quote_hashes: [] }],
    }),
    signal: AbortSignal.timeout(30000),
  });

  const data = await res.json();
  if (data.error) {
    throw new Error(`Solver relay error: ${JSON.stringify(data.error)}`);
  }
  return data.result;
}

export async function transferToDepositAddress(
  depositAddress: string,
  tokenId: string,
  amount: string,
): Promise<string> {
  const signed = signIntent([
    {
      intent: "transfer",
      receiver_id: depositAddress,
      tokens: { [tokenId]: amount },
    },
  ]);

  const result = await publishToSolverRelay(signed);

  if (result.status !== "OK") {
    throw new Error(
      `Intent publish failed: ${result.reason || result.status}`,
    );
  }

  return result.intent_hash!;
}

export async function getIntentsBalance(tokenId: string): Promise<string> {
  const accountId = getImplicitNearAccountId();
  const res = await fetch(NEAR_RPC, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "query",
      params: {
        request_type: "call_function",
        finality: "final",
        account_id: INTENTS_CONTRACT,
        method_name: "mt_batch_balance_of",
        args_base64: Buffer.from(
          JSON.stringify({
            account_id: accountId,
            token_ids: [tokenId],
          }),
        ).toString("base64"),
      },
    }),
    signal: AbortSignal.timeout(10000),
  });

  const data = await res.json();
  if (data.error) throw new Error(JSON.stringify(data.error));
  const result = JSON.parse(Buffer.from(data.result.result).toString());
  return result[0] || "0";
}
