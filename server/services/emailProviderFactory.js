import { safeEmailAddress } from "../utils/validation.js";
import {
  assertEmailProviderAdapter,
  EmailProviderError,
} from "./emailProviderAdapter.js";
import { createConsoleEmailProvider } from "./consoleEmailProvider.js";
import { createResendEmailProvider } from "./resendEmailProvider.js";

/* Reuses the provider error class emailDeliveryService already recognises, so a
   policy block is classified by the existing failure path -- terminal, never on
   the retry ladder -- while keeping the fixed sanitized message. */
function blockedRecipientFailure() {
  return new EmailProviderError({
    category: "recipient_blocked",
    code: "staging_recipient_not_allowlisted",
    retryable: false,
  });
}

/* Staging-only guard, applied at the provider boundary so it runs at send time:
   a delivery queued under an older, looser policy is still checked against the
   policy the running process holds now. A blocked recipient reaches the
   underlying provider zero times. */
export function createAllowlistedEmailProvider({
  provider,
  allowedRecipients,
}) {
  assertEmailProviderAdapter(provider);
  if (!Array.isArray(allowedRecipients) || allowedRecipients.length === 0) {
    throw new TypeError("At least one approved staging recipient is required");
  }
  /* Copied once into a private Set that is never exposed: a caller mutating its
     own array afterwards cannot change the policy this provider enforces. */
  const allowed = new Set(
    allowedRecipients.map((recipient) => {
      const approved = safeEmailAddress(recipient);
      if (approved === null) {
        throw new TypeError(
          "Approved staging recipients must be email addresses"
        );
      }
      return approved;
    })
  );

  const adapter = {
    async send(message) {
      /* The raw value is validated before membership, not merely normalised:
         trim() strips \t \n \v \f and \r, so a bare normalise-then-match would
         let "\nqa@example.test" be approved and then hand the underlying
         provider the untouched control characters. Every unusable shape --
         missing, null, non-string, malformed, control characters -- lands on
         the same fixed policy failure with no provider call. */
      const recipient = safeEmailAddress(message?.to);
      if (recipient === null || !allowed.has(recipient)) {
        throw blockedRecipientFailure();
      }
      /* Deliver to exactly the address the policy approved, without mutating
         the caller's object. Normalisation only -- never substitution. */
      return provider.send({ ...message, to: recipient });
    },

    verifyWebhook(input) {
      return provider.verifyWebhook(input);
    },
  };

  return assertEmailProviderAdapter(adapter);
}

/* The single place a transactional email provider is built. Exhaustive on
   purpose: an unrecognised mode must never fall through to Resend. */
export function createEmailProvider(
  emailConfig,
  {
    createConsole = createConsoleEmailProvider,
    createResend = createResendEmailProvider,
  } = {}
) {
  switch (emailConfig?.provider) {
    case "disabled":
      /* Callers gate on config.email.enabled and never build a provider in this
         mode; arriving here is a wiring error, and it must not reach Resend. */
      throw new TypeError(
        "Transactional email is disabled; no provider can be built"
      );
    case "console":
      return createConsole();
    case "resend": {
      const provider = createResend({
        apiKey: emailConfig.apiKey,
        fromName: emailConfig.fromName,
        fromAddress: emailConfig.fromAddress,
        replyToAddress: emailConfig.replyToAddress,
        webhookSigningSecret: emailConfig.webhookSigningSecret,
        timeoutMilliseconds: emailConfig.providerTimeoutMilliseconds,
      });
      return emailConfig.recipientAllowlist
        ? createAllowlistedEmailProvider({
            provider,
            allowedRecipients: emailConfig.recipientAllowlist,
          })
        : provider;
    }
    default:
      throw new TypeError("Unsupported transactional email provider");
  }
}
