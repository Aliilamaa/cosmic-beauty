const INTEGER_MIN = -2_147_483_648;
const INTEGER_MAX = 2_147_483_647;

export async function up(pgm) {
  pgm.sql(`
    ALTER TABLE transactions
      ALTER COLUMN amount_cents TYPE bigint USING amount_cents::bigint,
      ALTER COLUMN subtotal_cents TYPE bigint USING subtotal_cents::bigint,
      ALTER COLUMN delivery_fee_cents TYPE bigint USING delivery_fee_cents::bigint
  `);
}

export async function down(pgm) {
  pgm.sql(`
    DO $$ BEGIN
      IF EXISTS (
        SELECT 1 FROM transactions
         WHERE amount_cents NOT BETWEEN ${INTEGER_MIN} AND ${INTEGER_MAX}
            OR subtotal_cents NOT BETWEEN ${INTEGER_MIN} AND ${INTEGER_MAX}
            OR delivery_fee_cents NOT BETWEEN ${INTEGER_MIN} AND ${INTEGER_MAX}
      ) THEN
        RAISE EXCEPTION 'Migration 016 rollback would narrow Transaction money outside the integer range'
          USING ERRCODE='22003';
      END IF;
    END; $$;
    ALTER TABLE transactions
      ALTER COLUMN amount_cents TYPE integer USING amount_cents::integer,
      ALTER COLUMN subtotal_cents TYPE integer USING subtotal_cents::integer,
      ALTER COLUMN delivery_fee_cents TYPE integer USING delivery_fee_cents::integer
  `);
}
