import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import { errorHandler } from "../middleware/errorHandler.js";
import { AppError } from "../utils/appError.js";

function respond(error) {
  const app = express();
  app.get("/boom", (_request, _response, next) => next(error));
  app.use(errorHandler);
  return new Promise((resolve, reject) => {
    const server = app.listen(0, "127.0.0.1", async () => {
      try {
        const res = await fetch(
          `http://127.0.0.1:${server.address().port}/boom`
        );
        resolve({ status: res.status, body: await res.json() });
      } catch (requestError) {
        reject(requestError);
      } finally {
        server.close();
      }
    });
  });
}

/* An AppError's message is written for the client -- that is what `expose`
   means. A 503 is the case that matters: "temporarily unavailable" is a true,
   actionable sentence, and reporting it as "Internal server error" tells the
   customer nothing and implies a fault where there is a configuration gap. */
test("a deliberate 503 keeps its own message and code", async () => {
  const result = await respond(
    new AppError(
      503,
      "Order confirmation is temporarily unavailable.",
      "ORDER_EMAIL_UNAVAILABLE"
    )
  );
  assert.equal(result.status, 503);
  assert.deepEqual(result.body, {
    status: "error",
    message: "Order confirmation is temporarily unavailable.",
    code: "ORDER_EMAIL_UNAVAILABLE",
  });
});

test("authored 4xx messages are unchanged", async () => {
  const result = await respond(
    new AppError(409, "Whish payment is not available yet.", "PAYMENT_METHOD_UNAVAILABLE")
  );
  assert.equal(result.status, 409);
  assert.equal(result.body.message, "Whish payment is not available yet.");
  assert.equal(result.body.code, "PAYMENT_METHOD_UNAVAILABLE");
});

/* The other half of the contract: anything thrown rather than authored is
   still generic. A pg error, a TypeError or a storage error carries no
   `expose`, so its text -- which can name columns, constraints or paths --
   never reaches the client. */
test("an unauthored throw stays generic and leaks nothing", async () => {
  const pgError = Object.assign(
    new Error(
      'insert or update on table "orders" violates foreign key constraint "orders_customer_fk"'
    ),
    { code: "23503" }
  );
  const result = await respond(pgError);
  assert.equal(result.status, 500);
  assert.equal(result.body.message, "Internal server error");
  assert.equal(result.body.code, undefined);
  assert.ok(!JSON.stringify(result.body).includes("orders_customer_fk"));
});

test("a storage error keeps its internals hidden", async () => {
  // ImageStorageError is deliberately not an AppError, so it must not expose.
  const storageError = Object.assign(
    new Error("Catalog image storage operation failed"),
    { name: "ImageStorageError", code: "IMAGE_STORAGE_DELETE_FAILED" }
  );
  const result = await respond(storageError);
  assert.equal(result.status, 500);
  assert.equal(result.body.message, "Internal server error");
  assert.equal(result.body.code, undefined);
});
