import { useContext, useEffect, useState } from "react";
import FormField from "../components/FormField.jsx";
import {
  getStoreDetails,
  saveStoreDetails,
} from "../services/storeDetailsApi.js";
import { centsToDollars, dollarsToCents } from "../utils/money.js";
import { ToastContext } from "../hooks/useToast.js";
import { mutationErrorToast, successToast } from "../utils/mutationFeedback.js";

const emptyForm = {
  supportEmail: "",
  businessPhone: "",
  instagramUrl: "",
  orderNotificationEmail: "",
  beirutFee: "",
  outsideFee: "",
};
export default function StoreDetailsPage() {
  /* Read through the context so the page still renders without a provider,
     matching the other Admin surfaces. */
  const toast = useContext(ToastContext);
  const [form, setForm] = useState(emptyForm);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    void getStoreDetails()
      .then(({ details }) => {
        if (details)
          setForm({
            supportEmail: details.supportEmail,
            businessPhone: details.businessPhone,
            instagramUrl: details.instagramUrl || "",
            orderNotificationEmail: details.orderNotificationEmail,
            beirutFee: centsToDollars(details.beirutDeliveryFeeCents),
            outsideFee: centsToDollars(details.outsideBeirutDeliveryFeeCents),
          });
      })
      .catch((requestError) => setError(requestError.message));
  }, []);
  function field(key) {
    return {
      value: form[key],
      onChange: (event) => setForm({ ...form, [key]: event.target.value }),
    };
  }
  async function submit(event) {
    event.preventDefault();
    setError("");
    setMessage("");
    try {
      await saveStoreDetails({
        supportEmail: form.supportEmail,
        businessPhone: form.businessPhone,
        instagramUrl: form.instagramUrl || null,
        orderNotificationEmail: form.orderNotificationEmail,
        beirutDeliveryFeeCents: dollarsToCents(form.beirutFee),
        outsideBeirutDeliveryFeeCents: dollarsToCents(form.outsideFee),
      });
      setMessage("Store Details saved.");
      /* The success line above is a plain paragraph, not a live region, so
         unlike the other surfaces this toast is the only announcement of the
         outcome and is left to announce. There is no reload in this flow to
         make the success conditional on, and no partial outcome: the save is
         a single request that either commits or does not. */
      toast?.showToast?.(
        successToast("Store Details saved.", { key: "store-details:save" })
      );
    } catch (requestError) {
      setError(requestError.message);
      toast?.showToast?.(
        mutationErrorToast("save Store Details", requestError, {
          key: "store-details:save",
          announce: false,
        })
      );
    }
  }
  return (
    <section className="panel form-panel">
      <h2>Store Details</h2>
      <p>These values are stored for later customer and order phases.</p>
      {message ? <p className="success-message">{message}</p> : null}
      {error ? (
        <p className="form-error" role="alert">
          {error}
        </p>
      ) : null}
      <form className="stack-form" onSubmit={submit}>
        <FormField label="Customer-support email">
          <input type="email" required {...field("supportEmail")} />
        </FormField>
        <FormField label="Business phone (E.164)">
          <input
            type="tel"
            placeholder="+961…"
            required
            {...field("businessPhone")}
          />
        </FormField>
        <FormField label="Instagram link (optional)">
          <input type="url" {...field("instagramUrl")} />
        </FormField>
        <FormField label="New-order notification email">
          <input type="email" required {...field("orderNotificationEmail")} />
        </FormField>
        <FormField label="Beirut delivery fee (USD)">
          <input inputMode="decimal" required {...field("beirutFee")} />
        </FormField>
        <FormField label="Outside Beirut delivery fee (USD)">
          <input inputMode="decimal" required {...field("outsideFee")} />
        </FormField>
        <button type="submit">Save Store Details</button>
      </form>
    </section>
  );
}
