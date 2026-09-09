export async function up(pgm) {
  pgm.sql(`
    CREATE SEQUENCE orders_order_number_seq AS bigint START WITH 1;
    ALTER TABLE orders ADD COLUMN order_number bigint;

    WITH numbered AS (
      SELECT id,row_number() OVER (ORDER BY placed_at,id)::bigint order_number
      FROM orders
    )
    UPDATE orders
       SET order_number=numbered.order_number
      FROM numbered
     WHERE orders.id=numbered.id;

    SELECT setval(
      'orders_order_number_seq',
      COALESCE((SELECT max(order_number) FROM orders),0)+1,
      false
    );

    ALTER TABLE orders
      ALTER COLUMN order_number SET DEFAULT nextval('orders_order_number_seq'),
      ALTER COLUMN order_number SET NOT NULL;
    ALTER SEQUENCE orders_order_number_seq OWNED BY orders.order_number;
    ALTER TABLE orders
      ADD CONSTRAINT orders_order_number_positive CHECK(order_number>0),
      ADD CONSTRAINT orders_order_number_unique UNIQUE(order_number);
  `);
}

export async function down(pgm) {
  pgm.sql(`
    ALTER TABLE orders DROP CONSTRAINT orders_order_number_unique;
    ALTER TABLE orders DROP CONSTRAINT orders_order_number_positive;
    ALTER TABLE orders DROP COLUMN order_number;
  `);
}
