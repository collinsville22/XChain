import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { verifyPayment } from "@/lib/hotpay/client";
import { registerOnChain } from "@/lib/registration";
import { HotPayWebhookSchema } from "@/lib/utils/validation";
import type { Order } from "@/types";

function insertEvent(orderId: string, eventType: string, payload?: unknown) {
  const db = getDb();
  db.prepare(
    "INSERT INTO order_events (order_id, event_type, payload) VALUES (?, ?, ?)",
  ).run(orderId, eventType, payload ? JSON.stringify(payload) : null);
}

function updateOrderStatus(
  orderId: string,
  status: string,
  extra?: Record<string, unknown>,
) {
  const db = getDb();
  const sets = ["status = ?", "updated_at = datetime('now')"];
  const values: unknown[] = [status];

  if (extra) {
    for (const [key, value] of Object.entries(extra)) {
      sets.push(`${key} = ?`);
      values.push(value);
    }
  }

  values.push(orderId);
  db.prepare(`UPDATE orders SET ${sets.join(", ")} WHERE id = ?`).run(
    ...values,
  );
}

async function processRegistration(order: Order) {
  try {
    if (order.chain !== "solana") {
      updateOrderStatus(order.id, "SWAPPING");
      insertEvent(order.id, "SWAPPING", { chain: order.chain });
    }

    updateOrderStatus(order.id, "REGISTERING");
    insertEvent(order.id, "REGISTERING", { chain: order.chain });

    const result = await registerOnChain(order, (step) => {
      insertEvent(order.id, "PROGRESS", { step });
    });

    updateOrderStatus(order.id, "REGISTERED", {
      registered_at: new Date().toISOString(),
      registration_tx: result.txHash,
      swap_tx: result.swapTxHash || null,
    });
    insertEvent(order.id, "REGISTERED", {
      chain: order.chain,
      txHash: result.txHash,
      swapTxHash: result.swapTxHash,
    });
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : String(error);
    updateOrderStatus(order.id, "REGISTRATION_FAILED", {
      registration_error: msg,
    });
    insertEvent(order.id, "REGISTRATION_FAILED", { error: msg });
  }
}

export async function POST(req: Request) {
  try {
    const body = await req.json();
    const parsed = HotPayWebhookSchema.safeParse(body);

    if (!parsed.success) {
      return NextResponse.json({ received: true });
    }

    const { status, memo, amount_float, near_trx } = parsed.data;
    const db = getDb();

    const order = db
      .prepare("SELECT * FROM orders WHERE id = ?")
      .get(memo) as Order | undefined;

    if (!order) {
      return NextResponse.json({ received: true });
    }

    insertEvent(order.id, "WEBHOOK_RECEIVED", parsed.data);

    if (status !== "SUCCESS") {
      return NextResponse.json({ received: true });
    }

    const terminalStatuses = [
      "PAYMENT_CONFIRMED",
      "SWAPPING",
      "REGISTERING",
      "REGISTERED",
      "REGISTRATION_FAILED",
    ];
    if (terminalStatuses.includes(order.status)) {
      return NextResponse.json({ received: true });
    }

    const verification = await verifyPayment(memo);

    if (!verification.verified) {
      insertEvent(order.id, "PAYMENT_UNVERIFIED", { amount_float, near_trx });
      return NextResponse.json({ received: true });
    }

    updateOrderStatus(order.id, "PAYMENT_CONFIRMED", {
      hotpay_trx_hash: near_trx || verification.trxHash,
      payment_amount: amount_float,
      paid_at: new Date().toISOString(),
    });
    insertEvent(order.id, "PAYMENT_CONFIRMED", {
      amount: amount_float,
      trx: near_trx,
      verified: true,
    });

    const updatedOrder = db
      .prepare("SELECT * FROM orders WHERE id = ?")
      .get(memo) as Order;

    processRegistration(updatedOrder).catch((err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      insertEvent(order.id, "REGISTRATION_UNHANDLED_ERROR", { error: msg });
    });

    return NextResponse.json({ received: true });
  } catch {
    return NextResponse.json({ received: true });
  }
}
