const HOTPAY_BASE_URL = "https://pay.hot-labs.org";
const HOTPAY_API_URL = "https://api.hot-labs.org";

let cachedSolPrice: { price: number; ts: number } | null = null;

export async function getSolPriceUsd(): Promise<number> {
  if (cachedSolPrice && Date.now() - cachedSolPrice.ts < 60_000) {
    return cachedSolPrice.price;
  }
  try {
    const res = await fetch(
      "https://api.coingecko.com/api/v3/simple/price?ids=solana&vs_currencies=usd",
      { signal: AbortSignal.timeout(5000) },
    );
    const data = await res.json();
    const price = data.solana?.usd ?? 170;
    cachedSolPrice = { price, ts: Date.now() };
    return price;
  } catch {
    return cachedSolPrice?.price ?? 170;
  }
}

export async function buildPaymentUrl(amountUsd: number, memo: string): Promise<string> {
  const solPrice = await getSolPriceUsd();
  const solAmount = amountUsd / solPrice;

  const itemId = process.env.HOTPAY_ITEM_ID || "";
  const appUrl = process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000";
  const params = new URLSearchParams({
    item_id: itemId,
    amount: solAmount.toFixed(6),
    memo,
    redirect_url: `${appUrl}/payment/callback?memo=${memo}`,
  });

  return `${HOTPAY_BASE_URL}/payment?${params.toString()}`;
}

export async function verifyPayment(
  memo: string,
): Promise<{ verified: boolean; amount: number; trxHash: string | null }> {
  const jwt = process.env.HOTPAY_JWT_TOKEN || "";

  const response = await fetch(
    `${HOTPAY_API_URL}/partners/processed_payments?memo=${encodeURIComponent(memo)}`,
    {
      headers: {
        Authorization: jwt,
        Accept: "application/json",
      },
      signal: AbortSignal.timeout(5000),
    },
  );

  if (!response.ok) {
    return { verified: false, amount: 0, trxHash: null };
  }

  const data = await response.json();
  const payments = Array.isArray(data) ? data : data.payments || [];

  const match = payments.find(
    (p: { memo: string; status: string }) =>
      p.memo === memo && p.status === "SUCCESS",
  );

  if (!match) {
    return { verified: false, amount: 0, trxHash: null };
  }

  return {
    verified: true,
    amount: match.amount_float ?? parseFloat(match.amount) / 1e6,
    trxHash: match.near_trx || null,
  };
}
