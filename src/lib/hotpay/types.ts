export interface HotPayWebhookPayload {
  type: "PAYMENT_STATUS_UPDATE";
  item_id: string;
  status: string;
  memo: string;
  amount: string;
  amount_float: number;
  amount_usd: number;
  near_trx: string;
}

export interface HotPayPayment {
  memo: string;
  item_id: string;
  timestamp: number;
  amount: string;
  token_id: string;
  sender_id: string;
  near_trx: string;
  status: string;
}

export interface HotPayProcessedPaymentsResponse {
  payments: HotPayPayment[];
}
