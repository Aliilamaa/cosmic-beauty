import { useEffect, useState } from "react";
import FormField from "../components/FormField.jsx";
import {
  getStoreDetails,
  saveStoreDetails,
} from "../services/storeDetailsApi.js";
import { centsToDollars, dollarsToCents } from "../utils/money.js";

const emptyForm = {
  supportEmail: "",
  businessPhone: "",
  instagramUrl: "",
  orderNotificationEmail: "",
  beirutFee: "",
  outsideFee: "",
};
export default function StoreDetailsPage() {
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
    } catch (requestError) {
      setError(requestError.message);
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
