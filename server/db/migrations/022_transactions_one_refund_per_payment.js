export async function up(pgm) {
  // The anti-double-refund guarantee, mirroring 015's one-payment-per-order
  // index: a payment can be reversed once and only once, regardless of double
  // clicks, retries, or concurrent Admin requests. 015 already requires every
  // refund to name the payment it reverses (transactions_refund_link_check),
  // so uniqueness on that link is exactly "at most one refund per payment".
  //
  // PARTIAL REFUNDS: this index encodes the current full-refund-only rule and
  // must be dropped when partial refunds are introduced. A unique index cannot
  // express "the refunds against a payment sum to no more than it" -- only "at
  // most one row" -- so the future guard is a different mechanism, not a wider
  // version of this one. Dropping it then is additive and needs no data change.
  pgm.createIndex("transactions", "related_transaction_id", {
    name: "transactions_one_refund_per_payment",
    unique: true,
    where: "type='refund'",
  });
}

export async function down(pgm) {
  pgm.dropIndex("transactions", "related_transaction_id", {
    name: "transactions_one_refund_per_payment",
  });
}
