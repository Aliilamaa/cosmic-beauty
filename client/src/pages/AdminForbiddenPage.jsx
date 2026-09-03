import PageTitle from "../components/PageTitle.jsx";

export default function AdminForbiddenPage() {
  return (
    <>
      <PageTitle section="Access denied" admin />
      <section className="panel empty-panel">
        <h2>Access denied</h2>
        <p>Your role does not have access to this section.</p>
      </section>
    </>
  );
}
