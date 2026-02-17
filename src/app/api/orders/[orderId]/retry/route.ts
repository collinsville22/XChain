import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { registerOnChain } from "@/lib/registration";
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
      insertEvent(order.id, "SWAPPING", { chain: order.chain, retry: true });
    }

    updateOrderStatus(order.id, "REGISTERING");
    insertEvent(order.id, "REGISTERING", { chain: order.chain, retry: true });

    const result = await registerOnChain(order, (step) => {
      insertEvent(order.id, "PROGRESS", { step });
    });

    updateOrderStatus(order.id, "REGISTERED", {
      registered_at: new Date().toISOString(),
      registration_tx: result.txHash,
      swap_tx: result.swapTxHash || null,
      registration_error: null,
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
    insertEvent(order.id, "REGISTRATION_FAILED", { error: msg, retry: true });
  }
}

export async function POST(
  _req: Request,
  { params }: { params: Promise<{ orderId: string }> },
) {
  const { orderId } = await params;
  const db = getDb();

  const order = db
    .prepare("SELECT * FROM orders WHERE id = ?")
    .get(orderId) as Order | undefined;

  if (!order) {
    return NextResponse.json({ error: "Order not found" }, { status: 404 });
  }

  if (order.status !== "REGISTRATION_FAILED") {
    return NextResponse.json({ error: "Can only retry failed registrations" }, { status: 400 });
  }

  insertEvent(order.id, "RETRY_REQUESTED");
  processRegistration(order).catch((err: unknown) => {
    const msg = err instanceof Error ? err.message : String(err);
    insertEvent(order.id, "REGISTRATION_UNHANDLED_ERROR", { error: msg });
  });

  return NextResponse.json({ status: "retrying" });
}
