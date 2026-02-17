import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { verifyPayment } from "@/lib/hotpay/client";
import { registerOnChain } from "@/lib/registration";
import { OrderNotFoundError, toErrorResponse, toStatusCode } from "@/lib/utils/errors";
import type { Order, OrderEvent } from "@/types";

const lastVerifyCheck = new Map<string, number>();
const VERIFY_INTERVAL_MS = 10_000;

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

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ orderId: string }> },
) {
  try {
    const { orderId } = await params;
    const db = getDb();

    let order = db
      .prepare("SELECT * FROM orders WHERE id = ?")
      .get(orderId) as Order | undefined;

    if (!order) {
      throw new OrderNotFoundError(orderId);
    }

    if (order.status === "PENDING_PAYMENT" || order.status === "PAYMENT_PROCESSING") {
      const now = Date.now();
      const lastCheck = lastVerifyCheck.get(orderId) ?? 0;

      if (now - lastCheck >= VERIFY_INTERVAL_MS) {
        lastVerifyCheck.set(orderId, now);
        try {
          const verification = await verifyPayment(orderId);

          if (verification.verified) {
            lastVerifyCheck.delete(orderId);
            updateOrderStatus(order.id, "PAYMENT_CONFIRMED", {
              hotpay_trx_hash: verification.trxHash,
              payment_amount: verification.amount,
              paid_at: new Date().toISOString(),
            });
            insertEvent(order.id, "PAYMENT_CONFIRMED", {
              amount: verification.amount,
              trx: verification.trxHash,
              source: "polling",
            });

            order = db
              .prepare("SELECT * FROM orders WHERE id = ?")
              .get(orderId) as Order;

            processRegistration(order).catch((err: unknown) => {
              const msg = err instanceof Error ? err.message : String(err);
              insertEvent(orderId, "REGISTRATION_UNHANDLED_ERROR", { error: msg });
            });
          }
        } catch {}
      }
    }

    const events = db
      .prepare(
        "SELECT * FROM order_events WHERE order_id = ? ORDER BY created_at ASC",
      )
      .all(orderId) as OrderEvent[];

    return NextResponse.json({ order, events });
  } catch (error) {
    return NextResponse.json(
      { error: toErrorResponse(error) },
      { status: toStatusCode(error) },
    );
  }
}
