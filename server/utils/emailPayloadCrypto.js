import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  randomBytes,
} from "node:crypto";

const ALGORITHM = "aes-256-gcm";
const PAYLOAD_VERSION = 1;

function decodeKey(value) {
  if (typeof value !== "string") {
    throw new TypeError("Email payload encryption key is invalid");
  }
  const key = Buffer.from(value, "base64");
  if (key.length !== 32 || key.toString("base64") !== value) {
    throw new TypeError("Email payload encryption key is invalid");
  }
  return key;
}

function additionalData({ deliveryId, templateKey, payloadVersion }) {
  return Buffer.from(
    JSON.stringify({ deliveryId, templateKey, payloadVersion }),
    "utf8"
  );
}

export function createEmailPayloadCrypto(encryptionKey) {
  const key = decodeKey(encryptionKey);

  return Object.freeze({
    encrypt(payload, { deliveryId, templateKey }) {
      const iv = randomBytes(12);
      const cipher = createCipheriv(ALGORITHM, key, iv);
      cipher.setAAD(
        additionalData({
          deliveryId,
          templateKey,
          payloadVersion: PAYLOAD_VERSION,
        })
      );
      const ciphertext = Buffer.concat([
        cipher.update(JSON.stringify(payload), "utf8"),
        cipher.final(),
      ]);
      return {
        ciphertext,
        iv,
        authTag: cipher.getAuthTag(),
        payloadVersion: PAYLOAD_VERSION,
      };
    },

    decrypt(
      { ciphertext, iv, authTag, payloadVersion },
      { deliveryId, templateKey }
    ) {
      if (payloadVersion !== PAYLOAD_VERSION) {
        throw new Error("Unsupported encrypted email payload version");
      }
      const decipher = createDecipheriv(ALGORITHM, key, iv);
      decipher.setAAD(
        additionalData({ deliveryId, templateKey, payloadVersion })
      );
      decipher.setAuthTag(authTag);
      const plaintext = Buffer.concat([
        decipher.update(ciphertext),
        decipher.final(),
      ]).toString("utf8");
      return JSON.parse(plaintext);
    },

    fingerprint(value) {
      return createHmac("sha256", key)
        .update(`recipient:${String(value).toLowerCase()}`)
        .digest("hex");
    },

    deduplicationKey(value) {
      return createHmac("sha256", key)
        .update(`delivery:${String(value)}`)
        .digest("hex");
    },
  });
}
